"""Снимок SEC в форме ответов companyfacts и submissions, только два последних отчёта компании."""
import json, pathlib, subprocess, sys, time

COMPANIES = {"NVDA": 1045810, "AAPL": 320193, "MSFT": 789019, "GOOGL": 1652044, "AMZN": 1018724, "META": 1326801,
             "TSLA": 1318605, "INTC": 50863, "COIN": 1679788, "MSTR": 1050446, "CRCL": 1876042, "SNDK": 2023554}
FORMS = ("10-Q", "10-K", "10-Q/A", "10-K/A")
OUT = pathlib.Path(__file__).resolve().parent.parent / "vectors" / "sec"


def get(url):
    time.sleep(0.25)
    r = subprocess.run(["curl", "-sf", "-m", "60", "--compressed", "-A", "ResearchClient/1.0", url], capture_output=True)
    if r.returncode:
        sys.exit(f"{url}: curl {r.returncode}")
    return json.loads(r.stdout)


for ticker, cik in COMPANIES.items():
    submissions = get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json")
    recent = submissions["filings"]["recent"]
    idx = [i for i, f in enumerate(recent["form"]) if f in FORMS][:5]
    cols = ("accessionNumber", "filingDate", "reportDate", "acceptanceDateTime", "form")
    keep = {recent["accessionNumber"][i] for i in idx[:2]}
    facts = get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json")
    gaap = {}
    for tag, body in facts["facts"].get("us-gaap", {}).items():
        units = {u: [x for x in xs if x["accn"] in keep] for u, xs in body["units"].items()}
        units = {u: xs for u, xs in units.items() if xs}
        if units:
            gaap[tag] = {"units": units}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{ticker}.json").write_text(json.dumps({
        "submissions": {"cik": submissions["cik"], "filings": {"recent": {c: [recent[c][i] for i in idx] for c in cols}}},
        "companyfacts": {"cik": facts["cik"], "facts": {"us-gaap": gaap}},
    }, sort_keys=True, separators=(",", ":")) + "\n")
    print(ticker, recent["form"][idx[0]], recent["accessionNumber"][idx[0]], recent["reportDate"][idx[0]], len(gaap))
