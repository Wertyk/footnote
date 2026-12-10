import { describe, expect, it } from "vitest";
import { findClaimedPair } from "../../src/index.ts";

const filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
} as const;
const fact = (startDay: number, endDay: number, value: bigint) => ({
  tag: "us-gaap:Revenues",
  unit: "USD",
  startDay,
  endDay,
  value,
});

describe("M2b-12: одинаковые суммы в двух сопоставимых парах", () => {
  const old = [fact(20270 - 365, 20361 - 365, 100n), fact(20270, 20361, 200n)];
  const now = [fact(20270, 20361, 100n), fact(20635, 20726, 200n)];
  const claim = { growthPct: 100, currentValue: 200, priorValue: 100 };
  it("берём пару, которая кончается на период отчёта", () => {
    const facts = [...old, ...now].filter(
      (f, i, all) => all.findIndex((x) => x.startDay === f.startDay && x.value === f.value) === i,
    );
    expect(findClaimedPair(facts, filing, claim)?.current).toEqual(now[1]);
    expect(findClaimedPair([...facts].reverse(), filing, claim)?.current).toEqual(now[1]);
  });
  it("точность сумм по-прежнему важнее периода", () => {
    const near = [fact(20270, 20361, 10_000n), fact(20635, 20726, 20_001n)];
    const exact = [fact(19900, 19990, 10_000n), fact(19991, 20081, 20_000n)];
    const pair = findClaimedPair([...near, ...exact], filing, {
      currentValue: 20_000,
      priorValue: 10_000,
    });
    expect(pair?.current).toEqual(exact[1]);
  });
});
