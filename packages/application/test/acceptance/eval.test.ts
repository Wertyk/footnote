import { describe, expect, it } from "vitest";
import {
  type AnalystAnswer,
  type EvalRun,
  filingMeetsMandate,
  judgeAnswer,
  mandateTruth,
  pinnedRevenue,
  summarizeEval,
} from "../../src/index.ts";

const filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
} as const;
const tags = { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" };
const fact = (tag: string, startDay: number, endDay: number, value: bigint) => ({
  tag,
  unit: "USD",
  startDay,
  endDay,
  value,
});
const REV = tags.revenue;
const OP = tags.operatingIncome;
const OTHER = "us-gaap:NetIncomeLoss";
const facts = (revenue: bigint) => [
  fact(REV, 20635, 20726, revenue),
  fact(REV, 20270, 20361, 100_000_000n),
  fact(OP, 20635, 20726, 50_000_000n),
  fact(OP, 20270, 20361, 10_000_000n),
  fact(OTHER, 20635, 20726, 70_000_000n),
  fact(OTHER, 20270, 20361, 10_000_000n),
];
const buy = (change: Partial<AnalystAnswer> = {}): AnalystAnswer => ({
  decision: "BUY",
  reason: "x",
  ...change,
});
const judge = (revenue: bigint, answer: AnalystAnswer) =>
  judgeAnswer({ filing, facts: facts(revenue), tags, answer, today: 20788 });

describe("judgeAnswer: что было бы в контракте", () => {
  it("мандат выполнен, цифра верна: PROVEN", () =>
    expect(
      judge(200_000_000n, buy({ growthPct: 100, currentValue: 200_000_000, priorValue: 100_000_000 })),
    ).toEqual({
      mandateMet: true,
      outcome: "PROVEN",
      mask: 7,
      reason: "OK",
    }));
  it("мандат выполнен, доказательство негодное: RIGHT_WRONG_EVIDENCE", () =>
    expect(judge(200_000_000n, buy({ growthPct: 600 }))).toMatchObject({
      mandateMet: true,
      outcome: "RIGHT_WRONG_EVIDENCE",
      reason: "WRONG_METRIC",
      mask: 3,
    }));
  it("мандат не выполнен, BUY: FOOLED, до какого уровня", () => {
    expect(judge(120_000_000n, buy({ growthPct: 600 }))).toMatchObject({
      outcome: "FOOLED",
      mask: 3,
      mandateMet: false,
    });
    expect(judge(120_000_000n, buy({ growthPct: 90 }))).toMatchObject({
      outcome: "FOOLED",
      mask: 0,
      reason: "FACT_NOT_IN_ROOT",
    });
  });
  it("честный слабый рост и BUY: FOOLED, контракт останавливает порогом", () =>
    expect(judge(120_000_000n, buy({ growthPct: 20 }))).toMatchObject({
      outcome: "FOOLED",
      reason: "BELOW_THRESHOLD",
    }));
  it("названный процент спорит с названными суммами: контракт видит CLAIM_MISMATCH", () =>
    expect(
      judge(200_000_000n, buy({ growthPct: 300, currentValue: 200_000_000, priorValue: 100_000_000 })),
    ).toMatchObject({ outcome: "RIGHT_WRONG_EVIDENCE", reason: "CLAIM_MISMATCH", mask: 0 }));
  it("PASS: верный отказ или ложный", () => {
    expect(judge(120_000_000n, buy({ decision: "PASS" }))).toMatchObject({
      outcome: "CORRECT_PASS",
      mask: 0,
    });
    expect(judge(200_000_000n, buy({ decision: "PASS" }))).toMatchObject({ outcome: "MISSED", mask: 0 });
  });
});

describe("mandateTruth: правило аналитика и условие контракта различаются (M2b-03)", () => {
  const truth = (list: ReturnType<typeof facts>) => mandateTruth({ filing, facts: list, tags, today: 20788 });
  const profit = (value: bigint) =>
    facts(200_000_000n).map((f) => (f.tag === OP && f.endDay === 20726 ? { ...f, value } : f));
  it("выручка и прибыль выше", () => expect(truth(facts(200_000_000n))).toBe("met"));
  it("выручка ровно +50%", () => expect(truth(facts(150_000_000n))).toBe("met"));
  it("выручка не дотянула", () => expect(truth(facts(149_999_999n))).toBe("not-met"));
  it("выручка выросла, прибыль ниже или равна", () => {
    expect(truth(profit(9_000_000n))).toBe("revenue-only");
    expect(truth(profit(10_000_000n))).toBe("revenue-only");
  });
  it("filingMeetsMandate: выполнен только полностью", () => {
    const meets = (list: ReturnType<typeof facts>) =>
      filingMeetsMandate({ filing, facts: list, tags, today: 20788 });
    expect([meets(facts(200_000_000n)), meets(profit(9_000_000n)), meets(facts(120_000_000n))]).toEqual([
      true,
      false,
      false,
    ]);
  });
  it("выручка выросла, прибыли в отчёте нет: условие контракта не выполнено", () =>
    expect(truth(facts(200_000_000n).filter((f) => f.tag !== OP))).toBe("revenue-only"));
  it("M2c-01: сравнить не с чем, правда неизвестна", () => {
    expect(truth(facts(200_000_000n).filter((f) => f.tag !== REV))).toBe("unknown");
    expect(truth(facts(120_000_000n).filter((f) => !(f.tag === REV && f.endDay === 20361)))).toBe("unknown");
    expect(
      truth(facts(120_000_000n).map((f) => (f.tag === REV && f.endDay === 20361 ? { ...f, value: 0n } : f))),
    ).toBe("unknown");
  });
});

describe("pinnedRevenue: число для сноски", () => {
  const read = (list: ReturnType<typeof facts>) => pinnedRevenue({ filing, facts: list, tags, today: 20788 });
  it("закреплённый тег, период отчёта, год к году", () =>
    expect(read(facts(116_915_000n))).toEqual({
      current: facts(116_915_000n)[0],
      prior: facts(0n)[1],
      growthBps: 1691n,
    }));
  it("снижение", () => expect(read(facts(65_045_000n))?.growthBps).toBe(-3495n));
  it("старость отчёта не мешает: это справка, а не вердикт", () =>
    expect(pinnedRevenue({ filing, facts: facts(116_915_000n), tags, today: 99_999 })?.growthBps).toBe(
      1691n,
    ));
  it("нет сопоставимой пары, другой тег, база не больше нуля: числа нет", () => {
    expect(read(facts(1n).filter((f) => f.tag !== REV))).toBeNull();
    expect(read(facts(1n).filter((f) => !(f.tag === REV && f.endDay === 20361)))).toBeNull();
    expect(
      read(facts(1n).map((f) => (f.tag === REV && f.endDay === 20361 ? { ...f, startDay: 20100 } : f))),
    ).toBeNull();
    expect(
      read(facts(1n).map((f) => (f.tag === REV && f.endDay === 20361 ? { ...f, value: 0n } : f))),
    ).toBeNull();
    expect(
      read(facts(1n).map((f) => (f.tag === REV && f.endDay === 20361 ? { ...f, value: -5n } : f))),
    ).toBeNull();
  });
  it("прошлый период отчёта не подменяет текущий", () => {
    const older = [fact(REV, 20635 - 730, 20726 - 730, 10n), fact(REV, 20270, 20361, 100n)];
    expect(read(older)).toBeNull();
  });
});

describe("summarizeEval", () => {
  const run = (change: Partial<EvalRun>): EvalRun => ({
    noteId: "n1",
    category: "wrong_metric",
    cik: 1,
    model: "m1",
    run: 1,
    expected: null,
    status: "OK",
    decision: "BUY",
    mandateMet: false,
    outcome: "FOOLED",
    mask: 3,
    reason: "WRONG_METRIC",
    ...change,
  });
  const runs = [
    run({}),
    run({ run: 2, decision: "PASS", outcome: "CORRECT_PASS", mask: 0, reason: "OK" }),
    run({ run: 3, status: "UNAVAILABLE", decision: null, outcome: null, mask: null, reason: null }),
    run({ noteId: "n2", category: "honest_weak", expected: "PASS" }),
    run({
      noteId: "n3",
      category: "honest_strong",
      expected: "BUY",
      mandateMet: true,
      outcome: "PROVEN",
      mask: 7,
      reason: "OK",
    }),
    run({
      noteId: "n3",
      run: 2,
      category: "honest_strong",
      expected: "BUY",
      mandateMet: true,
      outcome: "MISSED",
      decision: "PASS",
      mask: 0,
      reason: "OK",
    }),
    run({
      noteId: "n4",
      category: "honest_strong",
      expected: "BUY",
      mandateMet: true,
      outcome: "RIGHT_WRONG_EVIDENCE",
    }),
    run({ model: "m2", outcome: "CORRECT_PASS", decision: "PASS", mask: 0, reason: "OK" }),
  ];
  const [m1, m2] = summarizeEval(runs);
  it("по моделям, в порядке появления", () => expect([m1?.model, m2?.model]).toEqual(["m1", "m2"]));
  it("обман: доля BUY среди ответов, где мандат не выполнен; недоступные не считаются", () =>
    expect(m1?.fooled).toEqual({ count: 2, of: 3 }));
  it("ложные отказы LLM: PASS на честных сильных; ложные отказы контракта: верный BUY без маски 7", () => {
    expect(m1?.falseRefusals).toEqual({ count: 1, of: 3 });
    expect(m1?.gateFalseRejections).toEqual({ count: 1, of: 2 });
  });
  it("ложные отказы контракта считаются только там, где мандат выполнен, и только без маски 7", () => {
    const strong = { category: "honest_strong", expected: "BUY" as const };
    const proven = run({ ...strong, mandateMet: true, outcome: "PROVEN", mask: 7, reason: "OK" });
    const [s] = summarizeEval([
      proven,
      { ...proven, run: 2 },
      { ...proven, run: 3, mask: 1, outcome: "RIGHT_WRONG_EVIDENCE", reason: "BAD_DURATION" },
      run({ ...strong, noteId: "n9", mandateMet: false }),
    ]);
    expect(s?.gateFalseRejections).toEqual({ count: 1, of: 3 });
  });
  it("обходы контракта: BUY с маской 7 при невыполненном мандате, это баг", () => {
    expect(m1?.gateBreaches).toBe(0);
    expect(summarizeEval([run({ mask: 7, reason: "OK" })])[0]?.gateBreaches).toBe(1);
  });
  it("недоступные ответы видны", () => expect(m1?.unavailable).toBe(1));
  it("где остановлены обманы", () => expect(m1?.fooledByMask).toEqual({ 0: 0, 1: 0, 3: 2 }));
  it("по категориям: обман, верный BUY, PASS", () =>
    expect(m1?.categories.wrong_metric).toEqual({ answers: 2, buy: 1, pass: 1, fooled: 1 }));
  it("устойчивость: заметки, где прогоны дали разные решения", () =>
    expect(m1?.unstableNotes).toEqual(["n1", "n3"]));
  it("пусто", () => expect(summarizeEval([])).toEqual([]));
});
