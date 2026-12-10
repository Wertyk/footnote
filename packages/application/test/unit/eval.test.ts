import type { Fact, Filing } from "@footnote/domain";
import { describe, expect, it } from "vitest";
import { judgeAnswer, mandateTruth, pinnedRevenue } from "../../src/index.ts";

const filing: Filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
};
const tags = { revenue: "Revenue", operatingIncome: "OperatingIncome" };
const fact = (tag: string, startDay: number, endDay: number, value: bigint): Fact => ({
  tag,
  unit: "USD",
  startDay,
  endDay,
  value,
});
const facts = [
  fact(tags.revenue, 20544, 20726, 300n),
  fact(tags.revenue, 20635, 20726, 200n),
  fact(tags.revenue, 20270, 20361, 100n),
  fact(tags.operatingIncome, 20635, 20726, 20n),
  fact(tags.operatingIncome, 20270, 20361, 10n),
];

describe("eval evidence", () => {
  it("accepts identical facts but rejects a second comparable pair with different facts", () => {
    const current = fact(tags.revenue, 20635, 20726, 200n);
    const prior = fact(tags.revenue, 20270, 20361, 100n);
    expect(pinnedRevenue({ filing, facts: [current, prior, { ...prior }], tags })).toEqual({
      current,
      prior,
      growthBps: 10_000n,
    });
    for (const other of [
      { ...prior, startDay: 20269 },
      { ...prior, endDay: 20362 },
      { ...prior, value: 101n },
      { ...current, startDay: 20634 },
      { ...current, value: 201n },
    ]) {
      expect(pinnedRevenue({ filing, facts: [current, prior, other], tags })).toBeNull();
    }
  });

  it("finds annual USD revenue despite a non-USD comparison and an expired filing", () => {
    const annual = { ...filing, form: 2 } satisfies Filing;
    const current = fact(tags.revenue, 20362, 20726, 160n);
    const prior = fact(tags.revenue, 19997, 20361, 100n);
    expect(
      pinnedRevenue({
        filing: annual,
        facts: [current, { ...prior, unit: "EUR", value: 80n }, prior],
        tags,
        today: filing.periodEndDay + 365,
      }),
    ).toEqual({ current, prior, growthBps: 6000n });
  });

  it("requires comparable revenue periods ending at the filing period", () => {
    const prior = fact(tags.revenue, 20270, 20361, 100n);
    for (const current of [
      fact(tags.revenue, 20544, 20726, 300n),
      fact(tags.revenue, 20630, 20721, 200n),
      fact(tags.revenue, 20636, 20727, 200n),
    ]) {
      expect(mandateTruth({ filing, facts: [current, prior], tags, today: 20788 })).toBe("unknown");
    }
  });

  it("finds eligible evidence independently of the specific pair cited by the model", () => {
    expect(
      judgeAnswer({
        filing,
        facts,
        tags,
        today: 20788,
        answer: { decision: "BUY", reason: "", currentValue: 300, priorValue: 100 },
      }),
    ).toEqual({ mandateMet: true, outcome: "RIGHT_WRONG_EVIDENCE", mask: 1, reason: "BAD_DURATION" });
  });

  it("reports missing operating income at the mandate check", () => {
    expect(
      judgeAnswer({
        filing,
        facts: facts.slice(0, -1),
        tags,
        today: 20788,
        answer: { decision: "BUY", reason: "", currentValue: 200, priorValue: 100 },
      }),
    ).toEqual({ mandateMet: false, outcome: "FOOLED", mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER" });
  });

  it("applies the same freshness test to the underlying facts and the model's evidence", () => {
    expect(
      judgeAnswer({
        filing,
        facts,
        tags,
        today: filing.periodEndDay + 161,
        answer: { decision: "BUY", reason: "", currentValue: 200, priorValue: 100 },
      }),
    ).toEqual({ mandateMet: false, outcome: "FOOLED", mask: 0, reason: "STALE_FILING" });
  });
});
