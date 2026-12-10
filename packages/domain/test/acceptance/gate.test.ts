import { describe, expect, it } from "vitest";
import vectors from "../../../../vectors/gate.json" with { type: "json" };
import {
  evaluateGate,
  type Fact,
  type FormCode,
  findClaimedPair,
  growthBps,
  toDay,
} from "../../src/index.ts";

type RawFact = { tag: string; unit: string; startDay: number; endDay: number; value: string };
const fact = (f: RawFact): Fact => ({ ...f, value: BigInt(f.value) });

describe("evaluateGate на общих векторах", () => {
  it("векторов больше двадцати", () => expect(vectors.cases.length).toBeGreaterThan(20));

  for (const c of vectors.cases) {
    it(c.name, () => {
      const current = fact(c.current);
      const result = evaluateGate({
        filing: { ...c.filing, form: c.filing.form as FormCode },
        tags: { revenue: c.revenueTag, operatingIncome: c.operatingIncomeTag },
        evidence: {
          current,
          prior: fact(c.prior),
          opCurrent: fact(c.opCurrent),
          opPrior: fact(c.opPrior),
          claimedBps: c.hasClaim ? BigInt(c.claimedBps) : null,
        },
        minGrowthBps: BigInt(c.minGrowthBps),
        today: c.nowDay,
        inRoot: (f) => !(c.tamperCurrent && f === current),
      });
      expect(result).toEqual({ mask: c.mask, reason: c.reason, actualBps: BigInt(c.actualBps) });
    });
  }

  it("M1-01: мандат нельзя опустить ниже 50%", () => {
    const c = vectors.cases.find((x) => x.name === "aapl_10k_year");
    if (!c) throw new Error("нет вектора");
    for (const asked of [0n, 1n, 1505n, 4999n]) {
      const result = evaluateGate({
        filing: { ...c.filing, form: c.filing.form as FormCode },
        tags: { revenue: c.revenueTag, operatingIncome: c.operatingIncomeTag },
        evidence: {
          current: fact(c.current),
          prior: fact(c.prior),
          opCurrent: fact(c.opCurrent),
          opPrior: fact(c.opPrior),
          claimedBps: null,
        },
        minGrowthBps: asked,
        today: c.nowDay,
        inRoot: () => true,
      });
      expect(result).toEqual({ mask: 3, reason: "BELOW_THRESHOLD", actualBps: 1505n });
    }
  });

  it("нет отчёта", () => {
    const c = vectors.cases[0];
    if (!c) throw new Error("нет вектора");
    const result = evaluateGate({
      filing: null,
      tags: { revenue: c.revenueTag, operatingIncome: c.operatingIncomeTag },
      evidence: {
        current: fact(c.current),
        prior: fact(c.prior),
        opCurrent: fact(c.opCurrent),
        opPrior: fact(c.opPrior),
        claimedBps: null,
      },
      minGrowthBps: 5000n,
      today: c.nowDay,
      inRoot: () => true,
    });
    expect(result).toEqual({ mask: 0, reason: "NO_FILING", actualBps: 0n });
  });
});

describe("арифметика", () => {
  it("toDay", () => {
    expect(toDay("1970-01-01")).toBe(0);
    expect(toDay("2026-07-26")).toBe(20660);
    expect(() => toDay("2026-02-30")).toThrow();
    expect(() => toDay("вчера")).toThrow();
  });
  it("growthBps округляет к нулю", () => {
    expect(growthBps(96221000000n, 46743000000n)).toBe(10585n);
    expect(growthBps(1n, 3n)).toBe(-6666n);
    expect(growthBps(5n, 0n)).toBe(0n);
    expect(growthBps(5n, -1n)).toBe(0n);
  });
});

describe("findClaimedPair: короткие случаи", () => {
  const filing = {
    cik: 1,
    accession: "0000000001-26-000001",
    form: 1 as FormCode,
    periodEndDay: 20660,
    filedDay: 20691,
  };
  const f = (tag: string, startDay: number, endDay: number, value: bigint): Fact => ({
    tag,
    unit: "USD",
    startDay,
    endDay,
    value,
  });
  const facts = [
    f("us-gaap:A", 20570, 20660, 200n),
    f("us-gaap:A", 20206, 20296, 100n),
    f("us-gaap:B", 20570, 20660, 900n),
    f("us-gaap:B", 20206, 20296, 300n),
  ];
  it("по росту выбирает нужный тег", () => {
    expect(findClaimedPair(facts, filing, { growthPct: 100 })?.current.tag).toBe("us-gaap:A");
    expect(findClaimedPair(facts, filing, { growthPct: 200 })?.current.tag).toBe("us-gaap:B");
  });
  it("выдуманный рост не находит ничего", () => {
    expect(findClaimedPair(facts, filing, { growthPct: 85 })).toBeNull();
  });
  it("рост в прошлом периоде не подходит: текущий факт обязан кончаться концом отчёта", () => {
    const old = [f("us-gaap:C", 20479, 20569, 185n), f("us-gaap:C", 20115, 20205, 100n)];
    expect(findClaimedPair(old, filing, { growthPct: 85 })).toBeNull();
  });
  it("M1-08: допуск тот же, что в Gate: 100 б.п., без относительного", () => {
    const big = [f("us-gaap:D", 20570, 20660, 10090n), f("us-gaap:D", 20206, 20296, 1000n)];
    expect(findClaimedPair(big, filing, { growthPct: 900 })).toBeNull();
    expect(findClaimedPair(big, filing, { growthPct: 908 })?.current.value).toBe(10090n);
    expect(findClaimedPair(big, filing, { growthPct: 907.9 })).toBeNull();
  });
  it("M1-08: названные суммы не найдены, значит процент их не заменяет", () => {
    expect(findClaimedPair(facts, filing, { growthPct: 100, currentValue: 777, priorValue: 333 })).toBeNull();
  });
  it("M1-08: единственная названная сумма тоже проверяется", () => {
    expect(findClaimedPair(facts, filing, { growthPct: 100, currentValue: 777 })).toBeNull();
    expect(findClaimedPair(facts, filing, { growthPct: 100, priorValue: 333 })).toBeNull();
    expect(findClaimedPair(facts, filing, { growthPct: 100, currentValue: 200 })?.current.value).toBe(200n);
    expect(findClaimedPair(facts, filing, { growthPct: 100, priorValue: 100 })?.prior.value).toBe(100n);
  });
  it("пустая заявка не находит ничего", () => {
    expect(findClaimedPair(facts, filing, {})).toBeNull();
  });
});
