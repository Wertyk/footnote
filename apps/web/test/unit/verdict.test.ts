import { type AttemptRecord, computeStats } from "@footnote/application";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { zeroHash } from "viem";
import { describe, expect, it } from "vitest";
import { Feed } from "../../src/view/Feed.tsx";
import { StatsView } from "../../src/view/StatsView.tsx";
import { describeVerdict, reportGrowth } from "../../src/view/verdict.ts";

const record: AttemptRecord = {
  id: 1n,
  cik: 1876042,
  committedAt: 0,
  player: "0x0000000000000000000000000000000000000001",
  status: "RESOLVED",
  direct: false,
  decision: "BUY",
  mask: 0,
  reason: "CLAIM_MISMATCH",
  actualBps: 0n,
  accession: null,
  version: null,
  commitment: zeroHash,
  modelHash: zeroHash,
  promptHash: zeroHash,
  transcriptHash: zeroHash,
};

describe("receipt edge cases", () => {
  it("shows a computed zero for a mismatched claim but omits missing and undefined growth", () => {
    expect(reportGrowth(record)).toBe("0.00%");
    expect(reportGrowth({ ...record, reason: "FACT_NOT_IN_ROOT" })).toBeUndefined();
    expect(reportGrowth({ ...record, mask: 1, reason: "BASE_NOT_POSITIVE" })).toBeUndefined();
    expect(reportGrowth({ ...record, decision: "PASS" })).toBeUndefined();
  });

  it("does not claim zero growth when an earlier error hid the base check", () => {
    expect(reportGrowth({ ...record, mask: 1, reason: "TAG_MISMATCH" })).toBeUndefined();
    expect(reportGrowth({ ...record, mask: 1, reason: "TAG_MISMATCH", actualBps: 275n })).toBe("+2.75%");
  });

  it("distinguishes direct proof checks from player victories", () => {
    expect(describeVerdict({ ...record, direct: true }, "unknown").outcome).toBe("direct");
  });
});

it("labels profit stops in the feed and counts them beside unknown truth in statistics", () => {
  const stopped: AttemptRecord = { ...record, mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER" };
  const feed = renderToStaticMarkup(
    createElement(Feed, {
      records: [{ record: stopped, truth: "revenue-only" }],
      loading: false,
      unavailable: false,
    }),
  );
  expect(feed).toContain("Stopped by the profit condition");

  const stats = computeStats([stopped, { ...record, id: 2n }], {
    excluded: [],
    truth: ({ id }) => (id === stopped.id ? "revenue-only" : "unknown"),
    verified: new Set(),
  });
  const report = renderToStaticMarkup(createElement(StatsView, { stats, block: 1n, registrations: 0n }));
  expect(report).toContain("<dt>Stopped by the profit condition</dt><dd>1</dd>");
  expect(report).toContain("<dt>Mandate truth not established</dt><dd>1</dd>");
});
