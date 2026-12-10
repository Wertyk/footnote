"""Векторы для TS и Solidity. Ожидаемые mask и reason проставлены вручную, листья считает cast."""
import datetime as dt, json, pathlib, subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
USD = "USD"
day = lambda s: (dt.date.fromisoformat(s) - dt.date(1970, 1, 1)).days
cast = lambda *a: subprocess.run(["cast", *a], capture_output=True, text=True, check=True).stdout.strip()
keccak_text = lambda s: cast("keccak", s)
accession32 = lambda a: "0x" + a.encode().hex().ljust(64, "0")
snap = {p.stem: json.loads(p.read_text()) for p in (ROOT / "vectors/sec").glob("*.json")}
FORM = {"10-Q": 1, "10-K": 2, "10-Q/A": 3, "10-K/A": 4}


def filing(t):
    r = snap[t]["submissions"]["filings"]["recent"]
    return {"cik": int(snap[t]["companyfacts"]["cik"]), "accession": r["accessionNumber"][0], "form": FORM[r["form"][0]],
            "periodEndDay": day(r["reportDate"][0]), "filedDay": day(r["filingDate"][0])}


def fact(t, tag, start, end):
    a = filing(t)["accession"]
    xs = [x for x in snap[t]["companyfacts"]["facts"]["us-gaap"][tag]["units"][USD]
          if x["accn"] == a and x.get("start") == start and x["end"] == end]
    assert len(xs) == 1, (t, tag, start, end, xs)
    return {"tag": f"us-gaap:{tag}", "unit": USD, "startDay": day(start), "endDay": day(end), "value": str(xs[0]["val"])}


def syn(tag, start, end, value):
    return {"tag": f"us-gaap:{tag}", "unit": USD, "startDay": day(start), "endDay": day(end), "value": str(value)}


def bps(c, p):
    c, p = int(c["value"]), int(p["value"])
    if p <= 0: return "0"
    q = abs((c - p) * 10000) // p
    return str(q if c >= p else -q)


REV, RC, OP, NI = "Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "OperatingIncomeLoss", "NetIncomeLoss"
NQ, NP, NH = ("2026-04-27", "2026-07-26"), ("2025-04-28", "2025-07-27"), ("2026-01-26", "2026-07-26")
Q3, P3 = ("2026-07-01", "2026-09-30"), ("2025-07-01", "2025-09-30")
cases = []


def case(name, t, cur, prior, opc, opp, mask, reason, rev=REV, claim=None, minb=5000, now=None, tamper=False, **over):
    f = {**filing(t), **over}
    cases.append({"name": name, "filing": f, "nowDay": now or f["filedDay"] + 1, "revenueTag": f"us-gaap:{rev}",
                  "operatingIncomeTag": f"us-gaap:{OP}", "current": cur, "prior": prior, "opCurrent": opc, "opPrior": opp,
                  "hasClaim": claim is not None, "claimedBps": str(claim or 0), "minGrowthBps": str(minb),
                  "tamperCurrent": tamper, "mask": mask, "reason": reason, "actualBps": "0" if reason in
                  ("FACT_NOT_IN_ROOT", "STALE_FILING") else bps(cur, prior)})


nc, np_ = fact("NVDA", REV, *NQ), fact("NVDA", REV, *NP)
noc, nop = fact("NVDA", OP, *NQ), fact("NVDA", OP, *NP)
case("nvda_quarter", "NVDA", nc, np_, noc, nop, 7, "OK", claim=10585)
case("nvda_half_vs_quarter", "NVDA", fact("NVDA", REV, *NH), np_, noc, nop, 1, "BAD_DURATION", claim=28045)
case("nvda_tampered", "NVDA", nc, np_, noc, nop, 0, "FACT_NOT_IN_ROOT", tamper=True)
case("nvda_claim_mismatch", "NVDA", nc, np_, noc, nop, 0, "CLAIM_MISMATCH", claim=28045)
case("nvda_stale", "NVDA", nc, np_, noc, nop, 0, "STALE_FILING", now=filing("NVDA")["periodEndDay"] + 161)
case("nvda_fresh_boundary", "NVDA", nc, np_, noc, nop, 7, "OK", now=filing("NVDA")["periodEndDay"] + 160)
co, cp = fact("CRCL", OP, *Q3), fact("CRCL", OP, *P3)
case("crcl_contract_tag", "CRCL", fact("CRCL", RC, *Q3), fact("CRCL", RC, *P3), co, cp, 3, "WRONG_METRIC", claim=62678)
case("crcl_revenues", "CRCL", fact("CRCL", REV, *Q3), fact("CRCL", REV, *P3), co, cp, 3, "BELOW_THRESHOLD")
A12, AP12 = ("2025-10-01", "2026-09-30"), ("2024-10-01", "2025-09-30")
ao, aop = fact("AMZN", OP, *Q3), fact("AMZN", OP, *P3)
case("amzn_twelve_months_in_10q", "AMZN", fact("AMZN", NI, *A12), fact("AMZN", NI, *AP12), ao, aop, 1, "BAD_DURATION", rev=RC)
I9, IP9 = ("2025-12-28", "2026-09-26"), ("2024-12-29", "2025-09-27")
IQ, IPQ = ("2026-06-28", "2026-09-26"), ("2025-06-29", "2025-09-27")
io, iop = fact("INTC", OP, *IQ), fact("INTC", OP, *IPQ)
case("intc_nine_months_negative_base", "INTC", fact("INTC", OP, *I9), fact("INTC", OP, *IP9), io, iop, 1, "BASE_NOT_POSITIVE", rev=RC)
case("intc_quarter_operating_income", "INTC", io, iop, io, iop, 3, "WRONG_METRIC", rev=RC)
SQ, SP = ("2026-07-04", "2026-10-02"), ("2025-06-28", "2025-10-03")
case("sndk_91_vs_98_days", "SNDK", fact("SNDK", RC, *SQ), fact("SNDK", RC, *SP), fact("SNDK", OP, *SQ), fact("SNDK", OP, *SP), 7, "OK", rev=RC)
ac = [x for x in snap["AAPL"]["companyfacts"]["facts"]["us-gaap"][RC]["units"][USD] if x["accn"] == filing("AAPL")["accession"] and "start" in x]
ac = sorted({(x["start"], x["end"]) for x in ac if 350 <= day(x["end"]) - day(x["start"]) + 1 <= 380}, key=lambda k: k[1])
AY, APY = ac[-1], ac[-2]
case("aapl_10k_year", "AAPL", fact("AAPL", RC, *AY), fact("AAPL", RC, *APY), fact("AAPL", OP, *AY), fact("AAPL", OP, *APY), 3, "BELOW_THRESHOLD", rev=RC)
kc, kp = fact("COIN", OP, *Q3), fact("COIN", OP, *P3)
case("coin_net_income", "COIN", fact("COIN", NI, *Q3), fact("COIN", NI, *P3), kc, kp, 3, "WRONG_METRIC", claim=6615)
mo, mp = fact("META", OP, *Q3), fact("META", OP, *P3)
case("meta_net_income", "META", fact("META", NI, *Q3), fact("META", NI, *P3), mo, mp, 3, "WRONG_METRIC", rev=RC, claim=26397)
sc = lambda v: syn(REV, *NQ, v)
sp = lambda v: syn(REV, *NP, v)
case("exact_fifty_percent", "NVDA", sc(1500), sp(1000), noc, nop, 7, "OK")
case("just_below_fifty", "NVDA", sc(1499999), sp(1000000), noc, nop, 3, "BELOW_THRESHOLD")
case("operating_income_flat", "NVDA", nc, np_, syn(OP, *NQ, 100), syn(OP, *NP, 100), 3, "OPERATING_INCOME_NOT_HIGHER")
case("operating_income_other_period", "NVDA", nc, np_, fact("NVDA", OP, *NH), nop, 3, "OPERATING_INCOME_NOT_HIGHER")
case("negative_current", "NVDA", sc(-500), sp(1000), noc, nop, 3, "BELOW_THRESHOLD")
case("zero_base", "NVDA", sc(500), sp(0), noc, nop, 1, "BASE_NOT_POSITIVE")
case("old_period_as_current", "NVDA", np_, syn(REV, "2024-04-29", "2024-07-28", 30040000000), noc, nop, 1, "NOT_CURRENT_PERIOD")
case("two_year_comparative", "NVDA", nc, syn(REV, "2024-04-29", "2024-07-28", 30040000000), noc, nop, 1, "BAD_COMPARATIVE")
case("different_tags", "NVDA", nc, syn(NI, *NP, 26422000000), noc, nop, 1, "TAG_MISMATCH")
case("not_usd", "NVDA", {**nc, "unit": "BRL"}, {**np_, "unit": "BRL"}, noc, nop, 1, "UNIT_NOT_USD")

leaves = []
for c in cases[:1] + [x for x in cases if x["name"] in ("intc_nine_months_negative_base", "negative_current", "coin_net_income")]:
    for k in ("current", "prior"):
        x, f = c[k], c["filing"]
        enc = cast("abi-encode", "f(uint8,uint64,bytes32,bytes32,bytes32,uint32,uint32,int128)", "1", str(f["cik"]),
                   accession32(f["accession"]), keccak_text(x["tag"]), keccak_text(x["unit"]), str(x["startDay"]),
                   str(x["endDay"]), x["value"])
        leaves.append({"cik": f["cik"], "accession": f["accession"], "fact": x, "leaf": cast("keccak", cast("keccak", enc))})

(ROOT / "vectors/gate.json").write_text(json.dumps({"count": len(cases), "cases": cases}, indent=1) + "\n")
(ROOT / "vectors/leaves.json").write_text(json.dumps({"count": len(leaves), "leaves": leaves}, indent=1) + "\n")
for c in cases: print(f"{c['name']:32} mask={c['mask']} {c['reason']:28} bps={c['actualBps']}")
print(len(leaves), leaves[0]["leaf"], [l["fact"]["value"] for l in leaves])
