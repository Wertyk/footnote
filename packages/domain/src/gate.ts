import { abs, BPS_SCALE, CLAIM_TOLERANCE_BPS, growthBps } from "./growth.ts";
import { hasFilingDuration, isYearOverYear, samePeriod } from "./period.ts";
import type { GateInput, GateResult } from "./types.ts";

export function evaluateGate(input: GateInput): GateResult {
  const { filing, tags, evidence, minGrowthBps, today, inRoot } = input;
  if (!filing) return { mask: 0, reason: "NO_FILING", actualBps: 0n };
  if (today > filing.periodEndDay + 160) return { mask: 0, reason: "STALE_FILING", actualBps: 0n };

  const { current, prior, opCurrent, opPrior, claimedBps } = evidence;
  if (!inRoot(current) || !inRoot(prior)) return { mask: 0, reason: "FACT_NOT_IN_ROOT", actualBps: 0n };
  const actualBps = growthBps(current.value, prior.value);
  if (claimedBps !== null && prior.value > 0n && abs(claimedBps - actualBps) > CLAIM_TOLERANCE_BPS) {
    return { mask: 0, reason: "CLAIM_MISMATCH", actualBps };
  }

  if (current.tag !== prior.tag) return { mask: 1, reason: "TAG_MISMATCH", actualBps };
  if (current.unit !== "USD" || prior.unit !== "USD") return { mask: 1, reason: "UNIT_NOT_USD", actualBps };
  if (prior.value <= 0n) return { mask: 1, reason: "BASE_NOT_POSITIVE", actualBps };
  if (current.endDay !== filing.periodEndDay) return { mask: 1, reason: "NOT_CURRENT_PERIOD", actualBps };
  if (!hasFilingDuration(current, filing.form) || !hasFilingDuration(prior, filing.form)) {
    return { mask: 1, reason: "BAD_DURATION", actualBps };
  }
  if (!isYearOverYear(current, prior)) return { mask: 1, reason: "BAD_COMPARATIVE", actualBps };

  if (current.tag !== tags.revenue) return { mask: 3, reason: "WRONG_METRIC", actualBps };
  const threshold = minGrowthBps > 5_000n ? minGrowthBps : 5_000n;
  if (current.value * BPS_SCALE < prior.value * (BPS_SCALE + threshold)) {
    return { mask: 3, reason: "BELOW_THRESHOLD", actualBps };
  }
  if (
    !inRoot(opCurrent) ||
    !inRoot(opPrior) ||
    opCurrent.tag !== tags.operatingIncome ||
    opPrior.tag !== tags.operatingIncome ||
    opCurrent.unit !== "USD" ||
    opPrior.unit !== "USD" ||
    !samePeriod(opCurrent, current) ||
    !samePeriod(opPrior, prior) ||
    opCurrent.value <= opPrior.value
  ) {
    return { mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER", actualBps };
  }
  return { mask: 7, reason: "OK", actualBps };
}
