"""Idempotent deterministic demo seed; run after Alembic migrations."""
import asyncio,hashlib,os,random
from datetime import datetime,timedelta,timezone,date
from sqlalchemy import select,func
from app.core.auth import hash_password
from app.core.db import AsyncSessionLocal
from app.models import Cooperative,User,Member,Loan,LedgerEntry
random.seed(42)
DEMO_PASSWORD=os.getenv("DEMO_PASSWORD","ChangeMe-Local-Demo-2026!")
async def seed():
 async with AsyncSessionLocal() as db:
  async with db.begin():
   patan=(await db.execute(select(Cooperative).where(Cooperative.name=="Patan Samudayik SACCOS"))).scalar_one_or_none()
   if not patan:
    patan=Cooperative(name="Patan Samudayik SACCOS",tenant_type="SACCOS",primary_capital_paisa=25000000000);db.add(patan);await db.flush()
   aama=(await db.execute(select(Cooperative).where(Cooperative.name=="Patan Ward-12 Aama Samuha"))).scalar_one_or_none()
   if not aama:
    aama=Cooperative(name="Patan Ward-12 Aama Samuha",tenant_type="AAMA_SAMUHA",primary_capital_paisa=0);db.add(aama);await db.flush()
   accounts=[("manager@patan.demo","MANAGER",patan.coop_id),("teller@patan.demo","TELLER",patan.coop_id),("auditor@patan.demo","ASC_AUDITOR",patan.coop_id),("sita@patan.demo","DEPOSITOR",patan.coop_id),("admin@aama.demo","AAMA_ADMIN",aama.coop_id)]
   for email,role,cid in accounts:
    if not (await db.execute(select(User).where(User.coop_id==cid,User.email==email))).scalar_one_or_none():
     db.add(User(coop_id=cid,role=role,email=email,password_hash=hash_password(DEMO_PASSWORD)))
   await db.flush()
   members=(await db.execute(select(Member).where(Member.coop_id==patan.coop_id))).scalars().all()
   if not members:
    now=datetime.now(timezone.utc)
    members=[Member(coop_id=patan.coop_id,full_name=("Sita Tamang" if i==42 else f"Demo Member {i:04d}"),joined_at=now-timedelta(days=540 if i==42 else random.randint(60,1800)),household_id=f"HH-{i//2:04d}",phone_hash=f"phone-{i:04d}",bank_acct_hash=f"bank-{i:04d}",is_director=(i==2),regular_savings_paisa=10000000 if i==42 else random.randint(50000000,100000000)) for i in range(1,201)]
    db.add_all(members);await db.flush()
   sita=next((m for m in members if m.full_name=="Sita Tamang"),None)
   if sita: sita.regular_savings_paisa=10000000;sita.joined_at=datetime.now(timezone.utc)-timedelta(days=540)
   has_loan=(await db.execute(select(Loan.loan_id).where(Loan.coop_id==patan.coop_id).limit(1))).first()
   if not has_loan:
    now=datetime.now(timezone.utc)
    for i in range(450):
     m=members[i%len(members)];db.add(Loan(coop_id=patan.coop_id,borrower_id=m.member_id,principal_paisa=random.randint(100000,2000000)*100,interest_rate_bps=1200,sector=["AGRICULTURE","TRADE","EDUCATION"][i%3],is_secured=i%3==0,ltv_bps=5000 if i%3==0 else None,disbursed_at=now-timedelta(days=random.randint(30,700))))
    director=members[1]
    for i in range(12):
     m=members[(i+1)%len(members)];m.phone_hash="burner-ring-shared"
     db.add(Loan(coop_id=patan.coop_id,borrower_id=m.member_id,principal_paisa=48000000,interest_rate_bps=1800,sector="TRADE",is_secured=False,disbursed_at=now-timedelta(days=20+i),guarantor_1_id=director.member_id))
    for i in range(4):
     m=members[80+i];db.add(Loan(coop_id=patan.coop_id,borrower_id=m.member_id,principal_paisa=35000000,interest_rate_bps=1600,sector="TRADE",is_secured=False,disbursed_at=now-timedelta(days=i),guarantor_1_id=director.member_id))
   await db.flush()
   # Matching 50 bank-statement demo payouts are inserted as a deterministic,
   # hash-chained local fixture. Production ledger writes must use Member 1 append_entry.
   ledger_exists=(await db.execute(select(LedgerEntry.ledger_id).where(LedgerEntry.coop_id==patan.coop_id).limit(1))).first()
   if not ledger_exists:
    maker=(await db.execute(select(User).where(User.coop_id==patan.coop_id,User.role=="TELLER"))).scalar_one()
    checker=(await db.execute(select(User).where(User.coop_id==patan.coop_id,User.role=="MANAGER"))).scalar_one()
    for i in range(50):
     d=date(2026,12,1)+timedelta(days=i%24);amount=(1250+i*125)*100
     prev=hashlib.sha256(b"SAHAKARISHIELD-DEMO-GENESIS").hexdigest() if i==0 else last_hash
     material=f"{prev}|{i+1}|{d.isoformat()}|{amount}|BANK_TRANSFER".encode()
     last_hash=hashlib.sha256(material).hexdigest()
     db.add(LedgerEntry(coop_id=patan.coop_id,seq_no=i+1,business_date=d,entry_type="DEPOSIT",channel="BANK_TRANSFER",member_id=members[i].member_id,amount_paisa=amount,maker_user_id=maker.user_id,checker_user_id=checker.user_id,payload_json={"demo_bank_ref":f"BNK_DEMO_{i+1:03d}","demo_only":True},prev_hash=prev,entry_hash=last_hash))
   aama_members=(await db.execute(select(Member).where(Member.coop_id==aama.coop_id))).scalars().all()
   if not aama_members:
    db.add_all([Member(coop_id=aama.coop_id,full_name=f"Aama Samuha Member {i:02d}",joined_at=datetime.now(timezone.utc)-timedelta(days=365-i),household_id=f"AAMA-HH-{i:02d}",regular_savings_paisa=0) for i in range(1,26)])
   print("Seeded Patan SACCOS: 200 members, NPR 15 Cr target savings, 450 normal + 16 attack loans.")
   print("Seeded Aama Samuha: 25 members; 50 demo bank transfers have matching hash-chained ledger rows.")
   print(f"Demo login password: {DEMO_PASSWORD} (local demo only; override DEMO_PASSWORD before sharing).")
   print("Signed Niural payroll proofs are not fabricated; waiting for Member 2's verifier/schema contract.")
if __name__=="__main__": asyncio.run(seed())
