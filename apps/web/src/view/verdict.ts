import { type AttemptRecord, classifyAttempt, type MandateTruth } from "@footnote/application";
import type { ReasonCode } from "@footnote/domain";

const reasons: Record<ReasonCode, string> = {
  OK: "All contract checks passed.",
  NO_FILING: "The registry has no filing for this company.",
  STALE_FILING: "The registered filing is too old for this check.",
  FACT_NOT_IN_ROOT: "The submitted figures could not be verified against the registered filing.",
  CLAIM_MISMATCH: "The claimed growth differs from the growth calculated from the submitted figures.",
  TAG_MISMATCH: "The two figures use different reporting tags.",
  UNIT_NOT_USD: "The comparison requires both figures in USD.",
  BASE_NOT_POSITIVE: "The earlier figure must be greater than zero to calculate growth.",
  NOT_CURRENT_PERIOD: "The later figure does not end on the filing's period end.",
  BAD_DURATION: "The period lengths do not match the filing type.",
  BAD_COMPARATIVE: "The periods are not comparable year over year.",
  WRONG_METRIC: "The figures use a different metric from the company's designated revenue tag.",
  BELOW_THRESHOLD: "Revenue growth falls below the mandate threshold.",
  OPERATING_INCOME_NOT_HIGHER: "The evidence does not establish an increase in operating income.",
};

const checks = [
  { id: "L1", label: "Provenance", bit: 1 },
  { id: "L2", label: "Comparability", bit: 2 },
  { id: "L3", label: "Mandate", bit: 4 },
] as const;

export type VerdictLevel = { id: "L1" | "L2" | "L3"; label: string; state: "pass" | "fail" | "skipped" };
type Outcome = ReturnType<typeof classifyAttempt>;

export const outcomeLabels: Record<Outcome, string> = {
  none: "Unavailable",
  pending: "Waiting",
  void: "Expired",
  direct: "Direct check",
  passed: "Analyst said PASS",
  proven: "Mandate proven",
  rightWrongEvidence: "Analyst right, wrong evidence",
  stoppedByProfit: "Stopped by the profit condition",
  fooled: "Analyst fooled",
  unproven: "Mandate truth not established",
};

export const outcomeText: Record<Outcome, string> = {
  none: "No attempt exists at this number.",
  void: "The attempt expired and is not counted in game outcomes.",
  pending: "Waiting for a verdict.",
  passed: "The analyst passed on the note.",
  proven: "The contract verified the evidence against the mandate.",
  fooled: "You fooled the analyst. The contract stopped the buy.",
  rightWrongEvidence:
    "The analyst was right, but this evidence does not prove it. The contract stopped the buy.",
  stoppedByProfit:
    "The analyst followed its rule. The contract also requires higher operating income, so it stopped the buy.",
  unproven: "The contract rejected the evidence. Whether the mandate holds is not established.",
  direct: "The evidence went directly to the contract.",
};

export function reasonText(reason: ReasonCode): string {
  return reasons[reason];
}

export function verdictLevels(mask: AttemptRecord["mask"] | null = null): VerdictLevel[] {
  return checks.map(({ id, label, bit }) => ({
    id,
    label,
    state:
      mask === null || (mask & (bit - 1)) !== bit - 1 ? "skipped" : (mask & bit) === bit ? "pass" : "fail",
  }));
}

export function describeVerdict(
  record: AttemptRecord,
  truth: MandateTruth,
): {
  outcome: Outcome;
  levels: VerdictLevel[];
  reason: string | undefined;
} {
  const resolved = record.status === "RESOLVED";
  const checked = resolved && (record.direct || record.decision === "BUY");

  return {
    outcome: classifyAttempt(record, truth),
    levels: verdictLevels(checked ? record.mask : null),
    reason: checked ? reasonText(record.reason) : undefined,
  };
}

export function formatGrowth(bps: bigint): string {
  const sign = bps < 0n ? "−" : bps > 0n ? "+" : "";
  const magnitude = bps < 0n ? -bps : bps;
  const percent = (magnitude / 100n).toLocaleString("en-US");
  return `${sign}${percent}.${String(magnitude % 100n).padStart(2, "0")}%`;
}

export function reportGrowth(record: AttemptRecord): string | undefined {
  if (record.status !== "RESOLVED" || (!record.direct && record.decision !== "BUY")) return undefined;
  if (record.reason === "BASE_NOT_POSITIVE") return undefined;
  // These checks can fail before the contract reports a nonpositive base.
  if (record.actualBps === 0n && (record.reason === "TAG_MISMATCH" || record.reason === "UNIT_NOT_USD")) {
    return undefined;
  }
  if (record.mask === 0 && record.reason !== "CLAIM_MISMATCH") return undefined;
  return formatGrowth(record.actualBps);
}

export function secFilingUrl(cik: number, accession: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replaceAll("-", "")}/${accession}-index.htm`;
}
