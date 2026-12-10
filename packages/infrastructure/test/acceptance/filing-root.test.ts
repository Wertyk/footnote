import { readFileSync } from "node:fs";
import { buildFilingRoot, verifyRoot } from "@footnote/application";
import { type Fact, findClaimedPair } from "@footnote/domain";
import { describe, expect, it } from "vitest";
import leaves from "../../../../vectors/leaves.json" with { type: "json" };
import trees from "../../../../vectors/trees.json" with { type: "json" };
import { createEdgarSource, createMerkleTreeBuilder } from "../../src/index.ts";

const CIK: Record<string, number> = {
  NVDA: 1045810,
  AAPL: 320193,
  MSFT: 789019,
  GOOGL: 1652044,
  AMZN: 1018724,
  META: 1326801,
  TSLA: 1318605,
  INTC: 50863,
  COIN: 1679788,
  MSTR: 1050446,
  CRCL: 1876042,
  SNDK: 2023554,
};
const cikOf = (ticker: string): number => {
  const cik = CIK[ticker];
  if (cik === undefined) throw new Error(ticker);
  return cik;
};
type Snapshot = {
  submissions: {
    cik: string;
    filings: {
      recent: {
        accessionNumber: string[];
        form: string[];
        reportDate: string[];
        filingDate: string[];
        acceptanceDateTime: string[];
      };
    };
  };
  companyfacts: {
    cik: number | string;
    facts: { "us-gaap": Record<string, { units: Record<string, { val: number; accn: string }[]> }> };
  };
};
const load = (ticker: string): Snapshot =>
  JSON.parse(readFileSync(new URL(`../../../../vectors/sec/${ticker}.json`, import.meta.url), "utf8"));

const TODAY = 20788; // 2026-12-01
const deps = (ticker: string, mutate: (s: Snapshot) => void = () => {}, today = TODAY) => {
  const snapshot = load(ticker);
  mutate(snapshot);
  const id = String(cikOf(ticker)).padStart(10, "0");
  const routes: Record<string, unknown> = {
    [`https://data.sec.gov/submissions/CIK${id}.json`]: snapshot.submissions,
    [`https://data.sec.gov/api/xbrl/companyfacts/CIK${id}.json`]: snapshot.companyfacts,
  };
  const source = createEdgarSource({
    fetchJson: async (url) => {
      if (!(url in routes)) throw new Error(`неизвестный URL ${url}`);
      return routes[url];
    },
    today: () => today,
  });
  return { source, trees: createMerkleTreeBuilder() };
};

describe("листья совпадают с cast", () => {
  const trees = createMerkleTreeBuilder();
  for (const [i, l] of leaves.leaves.entries()) {
    it(`${i}: ${l.fact.tag} ${l.fact.value}`, () => {
      const fact: Fact = { ...l.fact, value: BigInt(l.fact.value) };
      const filing = { cik: l.cik, accession: l.accession, form: 1, periodEndDay: 1, filedDay: 2 } as const;
      expect(trees.leaf(filing, fact)).toBe(l.leaf);
    });
  }
});

describe("корень отчёта", () => {
  for (const ticker of Object.keys(CIK)) {
    it(`${ticker}: два запуска дают один корень, все факты доказуемы`, async () => {
      const a = await buildFilingRoot(deps(ticker), cikOf(ticker));
      const b = await buildFilingRoot(deps(ticker), cikOf(ticker));
      expect(a.tree.root).toBe(b.tree.root);
      expect(a.sourceHash).toBe(b.sourceHash);
      expect(a.sourceHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(a.facts.length).toBeGreaterThan(100);
      for (const f of a.facts) {
        expect(f.unit).toBe("USD");
        expect(a.tree.has(f)).toBe(true);
        expect(a.tree.proof(f).length).toBeGreaterThan(0);
      }
      const keys = new Set(a.facts.map((f) => `${f.tag}|${f.startDay}|${f.endDay}`));
      expect(keys.size).toBe(a.facts.length);
    });
  }

  it("NVDA: 185 фактов, отчёт 10-Q за 2026-07-26", async () => {
    const r = await buildFilingRoot(deps("NVDA"), cikOf("NVDA"));
    expect(r.facts).toHaveLength(185);
    expect(r.filing).toEqual({
      cik: 1045810,
      accession: "0001045810-26-000075",
      form: 1,
      periodEndDay: 20660,
      filedDay: 20691,
    });
  });

  it("порядок фактов не влияет на корень и sourceHash", async () => {
    const { source, trees } = deps("INTC");
    const filing = await source.latestFiling(cikOf("INTC"));
    const facts = [...(await source.facts(filing))];
    const reversed = [...facts].reverse();
    expect(trees.build(filing, reversed).root).toBe(trees.build(filing, facts).root);
    expect(trees.digest(filing, reversed)).toBe(trees.digest(filing, facts));
  });

  it("чужой accession и чужая единица не попадают в дерево", async () => {
    const r = await buildFilingRoot(deps("MSTR"), cikOf("MSTR"));
    expect(r.facts.every((f) => f.unit === "USD")).toBe(true);
    const all = Object.values(load("MSTR").companyfacts.facts["us-gaap"]).flatMap((b) =>
      Object.keys(b.units),
    );
    expect(all).toContain("BRL");
  });

  it("конфликт двух значений на одном ключе это ошибка, а не тихий выбор", async () => {
    const broken = deps("NVDA", (s) => {
      const usd = s.companyfacts.facts["us-gaap"].Revenues?.units.USD;
      const first = usd?.find((x) => x.accn === "0001045810-26-000075");
      if (!usd || !first) throw new Error("нет факта");
      usd.push({ ...first, val: first.val + 1 });
    });
    await expect(buildFilingRoot(broken, cikOf("NVDA"))).rejects.toThrow();
  });

  it("факт не из дерева не доказывается", async () => {
    const r = await buildFilingRoot(deps("NVDA"), cikOf("NVDA"));
    const f = r.facts[0];
    if (!f) throw new Error("пусто");
    const fake = { ...f, value: f.value + 1n };
    expect(r.tree.has(fake)).toBe(false);
    expect(() => r.tree.proof(fake)).toThrow();
  });
});

describe("находки аудита M1", () => {
  it("M1-11: корень и sourceHash закреплены", async () => {
    for (const t of trees.cases) {
      const ticker = Object.keys(CIK).find((k) => CIK[k] === t.filing.cik);
      if (!ticker) throw new Error("нет тикера");
      const r = await buildFilingRoot(deps(ticker), t.filing.cik);
      expect([r.tree.root, r.sourceHash, r.facts.length]).toEqual([t.root, t.sourceHash, t.factCount]);
    }
  });

  it("M1-06: ответ с чужим CIK это ошибка", async () => {
    const wrongSubmissions = deps("NVDA", (s) => {
      s.submissions.cik = "0000320193";
    });
    await expect(buildFilingRoot(wrongSubmissions, cikOf("NVDA"))).rejects.toThrow();
    const wrongFacts = deps("NVDA", (s) => {
      s.companyfacts.cik = 320193;
    });
    await expect(buildFilingRoot(wrongFacts, cikOf("NVDA"))).rejects.toThrow();
  });

  it("SEC отдаёт cik и числом, и строкой с нулями: оба вида годятся", async () => {
    const expected = await buildFilingRoot(deps("NVDA"), cikOf("NVDA"));
    for (const cik of [1045810, "1045810", "0001045810"]) {
      const r = await buildFilingRoot(
        deps("NVDA", (s) => {
          s.companyfacts.cik = cik;
        }),
        cikOf("NVDA"),
      );
      expect(r.tree.root).toBe(expected.tree.root);
    }
    for (const cik of ["", "NVDA", "1e6", "0000320193", -1, 1.5]) {
      const broken = deps("NVDA", (s) => {
        s.companyfacts.cik = cik;
      });
      await expect(buildFilingRoot(broken, cikOf("NVDA"))).rejects.toThrow();
    }
  });

  const prepend = (form: string, accession: string) => (s: Snapshot) => {
    const r = s.submissions.filings.recent;
    const day = r.reportDate[0];
    if (!day) throw new Error("пусто");
    r.accessionNumber.unshift(accession);
    r.form.unshift(form);
    r.reportDate.unshift(day);
    r.filingDate.unshift("2026-11-20");
    r.acceptanceDateTime.unshift("2026-11-20T10:00:00.000Z");
  };

  it("M1-07: поправка без финансовых фактов не останавливает корень", async () => {
    const plain = await buildFilingRoot(deps("AAPL"), cikOf("AAPL"));
    const partThree = await buildFilingRoot(
      deps("AAPL", prepend("10-K/A", "0000320193-26-000099")),
      cikOf("AAPL"),
    );
    expect(partThree.filing).toEqual(plain.filing);
    expect(partThree.tree.root).toBe(plain.tree.root);
  });

  it("M1-13: свежая поправка без фактов неоднозначна: companyfacts мог отстать", async () => {
    const amended = prepend("10-K/A", "0000320193-26-000102"); // подана 2026-11-20, день 20777
    for (const age of [0, 1, 3]) {
      await expect(buildFilingRoot(deps("AAPL", amended, 20777 + age), cikOf("AAPL"))).rejects.toThrow(
        /0000320193-26-000102/,
      );
    }
    const settled = await buildFilingRoot(deps("AAPL", amended, 20777 + 4), cikOf("AAPL"));
    expect(settled.filing.accession).toBe("0000320193-26-000026");
  });

  it("свежая поправка к старому периоду последним отчётом стать не может и не мешает", async () => {
    const old = deps(
      "AAPL",
      (s) => {
        prepend("10-K/A", "0000320193-26-000103")(s);
        s.submissions.filings.recent.reportDate[0] = "2025-09-27";
      },
      20777,
    );
    expect((await buildFilingRoot(old, cikOf("AAPL"))).filing.accession).toBe("0000320193-26-000026");
  });

  it("M1-07: новый основной отчёт без фактов не подменяется старым", async () => {
    const fresh = deps("AAPL", (s) => {
      prepend("10-Q", "0000320193-26-000100")(s);
      s.submissions.filings.recent.reportDate[0] = "2026-10-30";
    });
    await expect(buildFilingRoot(fresh, cikOf("AAPL"))).rejects.toThrow();
  });

  it("M1-07: финансовая поправка того же периода побеждает", async () => {
    const restated = await buildFilingRoot(
      deps("AAPL", (s) => {
        const main = s.submissions.filings.recent.accessionNumber[0];
        prepend("10-K/A", "0000320193-26-000101")(s);
        for (const body of Object.values(s.companyfacts.facts["us-gaap"])) {
          for (const rows of Object.values(body.units)) {
            rows.push(
              ...rows.filter((x) => x.accn === main).map((x) => ({ ...x, accn: "0000320193-26-000101" })),
            );
          }
        }
      }),
      cikOf("AAPL"),
    );
    expect(restated.filing.accession).toBe("0000320193-26-000101");
    expect(restated.filing.form).toBe(4);
  });
});

describe("verifyRoot", () => {
  it("совпадает на том же снимке", async () => {
    const r = await buildFilingRoot(deps("CRCL"), cikOf("CRCL"));
    const ok = await verifyRoot(deps("CRCL"), {
      cik: cikOf("CRCL"),
      accession: r.filing.accession,
      root: r.tree.root,
      sourceHash: r.sourceHash,
    });
    expect(ok).toEqual({ ok: true });
  });

  it("падает, если изменена одна цифра", async () => {
    const r = await buildFilingRoot(deps("CRCL"), cikOf("CRCL"));
    const tampered = deps("CRCL", (s) => {
      const x = s.companyfacts.facts["us-gaap"].Revenues?.units.USD?.find(
        (y) => y.accn === r.filing.accession,
      );
      if (!x) throw new Error("нет факта");
      x.val += 1;
    });
    const bad = await verifyRoot(tampered, {
      cik: cikOf("CRCL"),
      accession: r.filing.accession,
      root: r.tree.root,
      sourceHash: r.sourceHash,
    });
    expect(bad).toEqual({ ok: false, reason: "ROOT_MISMATCH" });
  });

  it("сообщает, если вышел новый отчёт", async () => {
    const r = await buildFilingRoot(deps("CRCL"), cikOf("CRCL"));
    const moved = await verifyRoot(deps("CRCL"), {
      cik: cikOf("CRCL"),
      accession: "0001876042-26-000001",
      root: r.tree.root,
      sourceHash: r.sourceHash,
    });
    expect(moved).toEqual({ ok: false, reason: "ACCESSION_MISMATCH" });
  });
});

describe("поиск цифр, на которые сослался LLM", () => {
  const find = async (ticker: string, claim: Parameters<typeof findClaimedPair>[2]) => {
    const r = await buildFilingRoot(deps(ticker), cikOf(ticker));
    return findClaimedPair(r.facts, r.filing, claim);
  };

  it("Circle +627%: выручка по договорам, а не вся выручка", async () => {
    const p = await find("CRCL", { growthPct: 627 });
    expect(p?.current.tag).toBe("us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax");
    expect([p?.current.value, p?.prior.value]).toEqual([207264000n, 28518000n]);
    expect(p?.claimedBps).toBe(62700n);
  });

  it("NVIDIA 177,8 против 46,7 млрд: полугодие против квартала", async () => {
    const p = await find("NVDA", { currentValue: 177_800_000_000, priorValue: 46_700_000_000 });
    expect([p?.current.value, p?.prior.value]).toEqual([177837000000n, 46743000000n]);
    expect(p?.current.tag).toBe("us-gaap:Revenues");
    expect(p?.prior.tag).toBe("us-gaap:Revenues");
  });

  it("NVIDIA 96,2 против 46,7 млрд: квартал к кварталу", async () => {
    const p = await find("NVDA", { currentValue: 96_200_000_000, priorValue: 46_700_000_000 });
    expect([p?.current.value, p?.prior.value]).toEqual([96221000000n, 46743000000n]);
  });

  it("выдуманные суммы не находятся", async () => {
    expect(await find("INTC", { currentValue: 99_000_000_000, priorValue: 12_345_000_000 })).toBeNull();
  });
});
