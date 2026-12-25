import csv,io,json
from datetime import date
SUPPORTED_PORTALS={"fcrs","copomis","cic","goaml"}
def build_regulatory_pack(portal:str,records:list[dict])->tuple[str,bytes,str]:
    portal=portal.lower()
    if portal not in SUPPORTED_PORTALS: raise ValueError("Unsupported regulatory portal")
    rows=[dict(x) for x in records]
    if portal=="copomis":
        out=io.StringIO(); fields=sorted({k for row in rows for k in row})
        writer=csv.DictWriter(out,fieldnames=fields or ["record"]); writer.writeheader(); writer.writerows(rows)
        return f"copomis-{date.today().isoformat()}.csv",out.getvalue().encode("utf-8-sig"),"text/csv"
    payload={"portal":portal.upper(),"generated_on":date.today().isoformat(),"record_count":len(rows),"records":rows}
    return f"{portal}-{date.today().isoformat()}.json",json.dumps(payload,default=str,ensure_ascii=False,indent=2).encode(),"application/json"
