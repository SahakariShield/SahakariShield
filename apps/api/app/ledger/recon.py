"""CSV bank reconciliation; all currency is integer paisa."""
import csv,io
from datetime import datetime,timedelta,date
from decimal import Decimal,InvalidOperation,ROUND_HALF_UP
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import BankStatementRow,ComplianceAlert,LedgerEntry
MATCHABLE={"BANK_TRANSFER","CONNECTIPS","CHEQUE"}
THRESHOLD_PAISA=1_000_000
def npr_to_paisa(value:str)->int:
 try: amount=Decimal(value.replace(",","").strip())
 except (InvalidOperation,AttributeError): raise ValueError(f"Invalid NPR amount: {value!r}")
 if amount<0: raise ValueError("Amount cannot be negative; use direction separately")
 return int((amount*100).quantize(Decimal("1"),rounding=ROUND_HALF_UP))
def business_day_window(day:date)->list[date]:
 dates=[day]
 for direction in (-1,1):
  cursor=day; found=0
  while found<2:
   cursor+=timedelta(days=direction)
   if cursor.weekday()<5: dates.append(cursor);found+=1
 return dates
def parse_bank_csv(content:bytes)->list[dict]:
 try: data=content.decode("utf-8-sig")
 except UnicodeDecodeError as e: raise ValueError("CSV must be UTF-8") from e
 reader=csv.DictReader(io.StringIO(data));required={"txn_date","bank_ref","direction","amount_npr"}
 if not reader.fieldnames or not required.issubset(reader.fieldnames): raise ValueError("Required CSV columns: txn_date, bank_ref, direction, amount_npr")
 rows=[]
 for n,r in enumerate(reader,2):
  direction=r["direction"].strip().upper()
  if direction not in {"DEBIT","CREDIT"}: raise ValueError(f"Line {n}: direction must be DEBIT or CREDIT")
  rows.append({"txn_date":datetime.strptime(r["txn_date"].strip(),"%Y-%m-%d").date(),"bank_ref":r["bank_ref"].strip(),"direction":direction,"amount_paisa":npr_to_paisa(r["amount_npr"])})
 return rows
async def reconcile_rows(db:AsyncSession,coop_id,rows:list[dict])->dict:
 matched=0;unmatched=[];alert_count=0;leaks=[];total_leak_paisa=0
 used=set((await db.execute(select(BankStatementRow.matched_ledger_id).where(BankStatementRow.coop_id==coop_id,BankStatementRow.matched_ledger_id.is_not(None)))).scalars().all())
 for row in rows:
  exists=(await db.execute(select(BankStatementRow.row_id).where(BankStatementRow.coop_id==coop_id,BankStatementRow.bank_ref==row["bank_ref"]))).scalar_one_or_none()
  if exists: continue
  candidates=(await db.execute(select(LedgerEntry).where(LedgerEntry.coop_id==coop_id,LedgerEntry.channel.in_(MATCHABLE),LedgerEntry.amount_paisa==row["amount_paisa"],LedgerEntry.business_date.in_(business_day_window(row["txn_date"]))).order_by(LedgerEntry.business_date,LedgerEntry.seq_no))).scalars().all()
  entry=next((e for e in candidates if e.ledger_id not in used),None)
  db.add(BankStatementRow(coop_id=coop_id,txn_date=row["txn_date"],bank_ref=row["bank_ref"],direction=row["direction"],amount_paisa=row["amount_paisa"],matched_ledger_id=entry.ledger_id if entry else None))
  if entry: used.add(entry.ledger_id);matched+=1
  else:
   unmatched.append(row["bank_ref"])
   if row["direction"]=="DEBIT" and row["amount_paisa"]>THRESHOLD_PAISA:
    db.add(ComplianceAlert(coop_id=coop_id,source_tier="BANK_RECON",risk_score=Decimal("1.00000"),triage_band="CRITICAL",explanation_jsonb={"alert_code":"CRITICAL_OFF_LEDGER_CASH_LEAK","bank_ref":row["bank_ref"],"amount_paisa":row["amount_paisa"],"txn_date":row["txn_date"].isoformat()}));alert_count+=1
    leaks.append({"bank_ref":row["bank_ref"],"date":row["txn_date"].isoformat(),"narration":f"Off-Ledger Bank Debit ({row['bank_ref']})","amount_paisa":row["amount_paisa"],"issue":"Bank debit missing in SACCOS internal ledger — escalated to ASC Audit"})
    total_leak_paisa+=row["amount_paisa"]
 await db.flush()
 return {"processed":len(rows),"matched":matched,"unmatched":unmatched,"critical_alerts":alert_count,"matched_count":matched,"leak_count":len(leaks),"total_leak_paisa":total_leak_paisa,"leaks":leaks}
