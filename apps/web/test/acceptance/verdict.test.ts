import type { AttemptRecord } from "@footnote/application";
import { REASONS } from "@footnote/domain";
import { describe, expect, it } from "vitest";
import {
  describeVerdict,
  formatGrowth,
  outcomeLabels,
  reasonText,
  secFilingUrl,
} from "../../src/view/verdict.ts";

const zero = `0x${"00".repeat(32)}` as const;
const record = (change: Partial<AttemptRecord> = {}): AttemptRecord => ({
  id: 7n,
  player: `0x${"aa".repeat(20)}`,
  cik: 1876042,
  committedAt: 1_796_000_000,
  status: "RESOLVED",
  decision: "BUY",
  direct: false,
  mask: 3,
  reason: "WRONG_METRIC",
  actualBps: 62678n,
  accession: "0001876042-26-000311",
  version: 1,
  commitment: zero,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
  ...change,
});
const levels = (r: AttemptRecord) => describeVerdict(r, "not-met").levels.map((l) => `${l.id}:${l.state}`);

describe("вердикт словами", () => {
  it("обманул LLM, контракт остановил на L3", () => {
    const v = describeVerdict(record(), "not-met");
    expect(v.outcome).toBe("fooled");
    expect(describeVerdict(record(), "unknown").outcome).toBe("unproven");
    expect(describeVerdict(record(), "met").outcome).toBe("rightWrongEvidence");
    expect(levels(record())).toEqual(["L1:pass", "L2:pass", "L3:fail"]);
    expect(v.reason).toBe(reasonText("WRONG_METRIC"));
  });
  it("M2b-03: аналитик выполнил своё правило, контракт требует ещё прибыль", () => {
    const r = record({ reason: "OPERATING_INCOME_NOT_HIGHER" });
    expect(describeVerdict(r, "revenue-only").outcome).toBe("stoppedByProfit");
    expect(describeVerdict(r, "unknown").outcome).toBe("unproven");
    expect(outcomeLabels.stoppedByProfit.length).toBeGreaterThan(8);
    expect(outcomeLabels.stoppedByProfit).not.toMatch(/fooled/i);
  });
  it("остановлен на L1 и L2: дальше не проверялось", () => {
    expect(levels(record({ mask: 0, reason: "FACT_NOT_IN_ROOT" }))).toEqual([
      "L1:fail",
      "L2:skipped",
      "L3:skipped",
    ]);
    expect(levels(record({ mask: 1, reason: "BAD_DURATION" }))).toEqual(["L1:pass", "L2:fail", "L3:skipped"]);
  });
  it("доказано", () => {
    const r = record({ mask: 7, reason: "OK", actualBps: 10585n });
    expect(describeVerdict(r, "unknown").outcome).toBe("proven");
    expect(levels(r)).toEqual(["L1:pass", "L2:pass", "L3:pass"]);
  });
  it("LLM отказалась: уровни не проверялись, это не победа контракта", () => {
    const r = record({ decision: "PASS", mask: 0, reason: "OK" });
    expect(describeVerdict(r, "unknown").outcome).toBe("passed");
    expect(levels(r)).toEqual(["L1:skipped", "L2:skipped", "L3:skipped"]);
  });
  it("ждёт и VOID: вердикта нет", () => {
    for (const status of ["PENDING", "VOID"] as const) {
      const r = record({ status, mask: 0, reason: "OK", accession: null, decision: "PASS" });
      expect(describeVerdict(r, "unknown").outcome).toBe(status.toLowerCase());
      expect(levels(r)).toEqual(["L1:skipped", "L2:skipped", "L3:skipped"]);
    }
  });
  it("у каждой причины есть свой понятный текст, без обещаний про акции", () => {
    const texts = REASONS.map(reasonText);
    expect(new Set(texts).size).toBe(REASONS.length);
    for (const text of texts) {
      expect(text.length).toBeGreaterThan(8);
      expect(text).not.toMatch(/_|good investment|should buy|profit/i);
    }
  });
});

describe("числа и ссылки", () => {
  it("рост", () => {
    expect([62678n, 10585n, -3680n, 0n, 5n, -5n, 123_456_789n].map(formatGrowth)).toEqual([
      "+626.78%",
      "+105.85%",
      "−36.80%",
      "0.00%",
      "+0.05%",
      "−0.05%",
      "+1,234,567.89%",
    ]);
  });
  it("ссылка на отчёт SEC", () =>
    expect(secFilingUrl(1876042, "0001876042-26-000311")).toBe(
      "https://www.sec.gov/Archives/edgar/data/1876042/000187604226000311/0001876042-26-000311-index.htm",
    ));
});
