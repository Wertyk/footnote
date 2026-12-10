import { describe, expect, it } from "vitest";
import { durationDays, evaluateGate, type Fact, type Filing, findClaimedPair } from "../../src/index.ts";

const filing: Filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20_000,
  filedDay: 20_030,
};

function fact(tag: string, value: bigint, endDay = filing.periodEndDay, days = 91): Fact {
  return { tag, unit: "USD", startDay: endDay - days + 1, endDay, value };
}

describe("findClaimedPair", () => {
  it("матчит суммы с допуском 0,5% и считает рост из сумм заявки", () => {
    const current = fact("A", 201n);
    const prior = fact("A", 100n, 19_635);
    expect(findClaimedPair([current, prior], filing, { currentValue: 200, priorValue: 100 })).toEqual({
      current,
      prior,
      claimedBps: 10_000n,
    });
  });

  it("выбирает пару по суммам и сохраняет заявленный процент", () => {
    const current = fact("A", 200n, filing.periodEndDay, 182);
    const prior = fact("A", 100n, 19_635);
    const byGrowth = [fact("B", 300n), fact("B", 100n, 19_635)];
    expect(
      findClaimedPair([...byGrowth, current, prior], filing, {
        growthPct: 200,
        currentValue: 200,
        priorValue: 100,
      }),
    ).toEqual({ current, prior, claimedBps: 20_000n });
  });

  it("предпочитает сопоставимые периоды среди пар в допуске роста", () => {
    const comparable = fact("B", 10_010n);
    const prior = fact("B", 1_000n, 19_635);
    const exact = [fact("A", 10_000n, filing.periodEndDay, 182), fact("A", 1_000n, 19_635)];
    expect(findClaimedPair([...exact, comparable, prior], filing, { growthPct: 900 })).toEqual({
      current: comparable,
      prior,
      claimedBps: 90_000n,
    });
  });

  it("при равной погрешности сумм выбирает сопоставимую пару и сохраняет порядок тегов", () => {
    const current = fact("B", 201n);
    const prior = fact("B", 100n, 19_635);
    const facts = [
      fact("A", 201n, filing.periodEndDay, 182),
      fact("A", 100n, 19_635),
      current,
      prior,
      fact("C", 201n),
      fact("C", 100n, 19_635),
    ];
    const claim = { currentValue: 200, priorValue: 100 };
    const expected = { current, prior, claimedBps: 10_000n };
    expect(findClaimedPair(facts, filing, claim)).toEqual(expected);
    expect(findClaimedPair([...facts].reverse(), filing, claim)).toEqual(expected);
  });

  it("при разных погрешностях сумм выбирает более точную пару", () => {
    const current = fact("B", 200n, filing.periodEndDay, 182);
    const prior = fact("B", 100n, 19_635);
    const comparable = [fact("A", 201n), fact("A", 100n, 19_635)];
    expect(
      findClaimedPair([...comparable, current, prior], filing, { currentValue: 200, priorValue: 100 }),
    ).toEqual({ current, prior, claimedBps: 10_000n });
  });

  it("сохраняет историческую пару по суммам для вердикта шлюза", () => {
    const current = fact("A", 200n, 19_635);
    const prior = fact("A", 100n, 19_270);
    expect(findClaimedPair([current, prior], filing, { currentValue: 200, priorValue: 100 })).toEqual({
      current,
      prior,
      claimedBps: 10_000n,
    });
  });

  it("допускает 1 процентный пункт на границе", () => {
    const current = fact("A", 1_490n);
    const prior = fact("A", 1_000n, 19_635);
    expect(findClaimedPair([current, prior], filing, { growthPct: 50 })?.current).toBe(current);
  });

  it("проверяет допуск по целым базисным пунктам, как Gate", () => {
    const current = fact("A", 15_202n);
    const prior = fact("A", 10_001n, 19_635);
    expect(findClaimedPair([current, prior], filing, { growthPct: 51 })?.current).toBe(current);
    expect(findClaimedPair([current, prior], filing, { growthPct: 50.99 })).toBeNull();
  });

  it("проверяет допуск 0,5% для каждой суммы при поиске по росту", () => {
    const current = fact("A", 201n);
    const prior = fact("A", 201n, 19_635);
    const facts = [current, prior];
    expect(findClaimedPair(facts, filing, { growthPct: 0, currentValue: 200 })?.current).toBe(current);
    expect(findClaimedPair(facts, filing, { growthPct: 0, priorValue: 200 })?.prior).toBe(prior);
    expect(findClaimedPair(facts, filing, { growthPct: 0, currentValue: 199 })).toBeNull();
    expect(findClaimedPair(facts, filing, { growthPct: 0, priorValue: 199 })).toBeNull();
    expect(findClaimedPair(facts, filing, { growthPct: 0, currentValue: Number.NaN })).toBeNull();
  });

  it("разрешает ничью одинаково при перестановке фактов", () => {
    const facts = [fact("B", 200n), fact("B", 100n, 19_635), fact("A", 200n), fact("A", 100n, 19_635)];
    expect(findClaimedPair(facts, filing, { growthPct: 100 })).toEqual(
      findClaimedPair([...facts].reverse(), filing, { growthPct: 100 }),
    );
    expect(durationDays(fact("A", 1n))).toBe(91);
  });
});

describe("evaluateGate", () => {
  it.each([
    { value: 149n, minGrowthBps: 0n, reason: "BELOW_THRESHOLD" },
    { value: 150n, minGrowthBps: 0n, reason: "OK" },
    { value: 150n, minGrowthBps: 5_001n, reason: "BELOW_THRESHOLD" },
  ])("проверяет порог для $value при запросе $minGrowthBps", ({ value, minGrowthBps, reason }) => {
    const result = evaluateGate({
      filing,
      tags: { revenue: "Revenue", operatingIncome: "Income" },
      evidence: {
        current: fact("Revenue", value),
        prior: fact("Revenue", 100n, 19_635),
        opCurrent: fact("Income", 2n),
        opPrior: fact("Income", 1n, 19_635),
        claimedBps: null,
      },
      minGrowthBps,
      today: filing.filedDay,
      inRoot: () => true,
    });
    expect(result.reason).toBe(reason);
  });
});
