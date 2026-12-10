import { abs, CLAIM_TOLERANCE_BPS, growthBps } from "./growth.ts";
import { hasFilingDuration, isYearOverYear, samePeriod } from "./period.ts";
import type { Fact, Filing } from "./types.ts";

export type Claim = {
  growthPct?: number;
  currentValue?: number;
  priorValue?: number;
};

export type ClaimedPair = { current: Fact; prior: Fact; claimedBps: bigint };

type Ratio = { numerator: bigint; denominator: bigint };
type Score = { error: Ratio; comparable: boolean };

// Keep the decimal claim and the SEC integers exact at the tolerance boundaries.
function decimalRatio(value: number | undefined): Ratio | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  const [coefficient = "", exponent = "0"] = value.toString().split("e");
  const [integer = "", fraction = ""] = coefficient.split(".");
  const numerator = BigInt(integer + fraction);
  const power = Number(exponent) - fraction.length;
  const scale = 10n ** BigInt(Math.abs(power));
  return power >= 0 ? { numerator: numerator * scale, denominator: 1n } : { numerator, denominator: scale };
}

function percentageBps({ numerator, denominator }: Ratio): bigint {
  const scaled = numerator * 100n;
  const truncated = scaled / denominator;
  if (abs(scaled % denominator) * 2n < denominator) return truncated;
  return truncated + (scaled < 0n ? -1n : 1n);
}

function amountError(value: bigint, { numerator, denominator }: Ratio): bigint | null {
  const error = abs(value * denominator - numerator);
  return error * 200n <= abs(numerator) ? error : null;
}

function compareFacts(a: Fact, b: Fact): number {
  if (a.tag !== b.tag) return a.tag < b.tag ? -1 : 1;
  if (a.unit !== b.unit) return a.unit < b.unit ? -1 : 1;
  if (a.startDay !== b.startDay) return a.startDay - b.startDay;
  if (a.endDay !== b.endDay) return a.endDay - b.endDay;
  if (a.value === b.value) return 0;
  return a.value < b.value ? -1 : 1;
}

function comparablePeriods(current: Fact, prior: Fact, filing: Filing): boolean {
  return (
    current.endDay === filing.periodEndDay &&
    hasFilingDuration(current, filing.form) &&
    hasFilingDuration(prior, filing.form) &&
    isYearOverYear(current, prior)
  );
}

function isBetterScore(next: Score, best: Score, basis: "amounts" | "percentage"): boolean {
  const difference =
    next.error.numerator * best.error.denominator - best.error.numerator * next.error.denominator;
  if (basis === "amounts" && difference !== 0n) return difference < 0n;
  if (next.comparable !== best.comparable) return next.comparable;
  return difference < 0n;
}

function selectPair(
  byTag: ReadonlyMap<string, readonly Fact[]>,
  claimedBps: bigint,
  basis: "amounts" | "percentage",
  measure: (current: Fact, prior: Fact) => Score | null,
): ClaimedPair | null {
  let best: { pair: ClaimedPair; score: Score } | null = null;
  for (const facts of byTag.values()) {
    for (const current of facts) {
      for (const prior of facts) {
        if (samePeriod(current, prior)) continue;
        const score = measure(current, prior);
        if (!score) continue;
        if (!best || isBetterScore(score, best.score, basis)) {
          best = { pair: { current, prior, claimedBps }, score };
        }
      }
    }
  }
  return best?.pair ?? null;
}

export function findClaimedPair(facts: readonly Fact[], filing: Filing, claim: Claim): ClaimedPair | null {
  const percentage = decimalRatio(claim.growthPct);
  const currentAmount = decimalRatio(claim.currentValue);
  const priorAmount = decimalRatio(claim.priorValue);
  if (
    (claim.currentValue !== undefined && !currentAmount) ||
    (claim.priorValue !== undefined && !priorAmount)
  ) {
    return null;
  }
  if (!percentage && (!currentAmount || !priorAmount)) return null;

  const byTag = Map.groupBy([...facts].sort(compareFacts), (fact) => fact.tag);
  const claimedBps = percentage ? percentageBps(percentage) : null;
  if (currentAmount && priorAmount) {
    const currentMagnitude = abs(currentAmount.numerator);
    const priorMagnitude = abs(priorAmount.numerator);
    const fromAmounts =
      claimedBps ??
      growthBps(
        currentAmount.numerator * priorAmount.denominator,
        priorAmount.numerator * currentAmount.denominator,
      );
    return selectPair(byTag, fromAmounts, "amounts", (current, prior) => {
      const currentError = amountError(current.value, currentAmount);
      const priorError = amountError(prior.value, priorAmount);
      if (currentError === null || priorError === null) return null;

      const combinedError = currentError * (priorMagnitude || 1n) + priorError * (currentMagnitude || 1n);
      return {
        error: { numerator: combinedError, denominator: 1n },
        comparable: comparablePeriods(current, prior, filing),
      };
    });
  }

  if (!percentage || claimedBps === null) return null;
  return selectPair(byTag, claimedBps, "percentage", (current, prior) => {
    if (current.endDay !== filing.periodEndDay || prior.endDay >= current.endDay || prior.value <= 0n) {
      return null;
    }
    if (abs(claimedBps - growthBps(current.value, prior.value)) > CLAIM_TOLERANCE_BPS) return null;
    if (currentAmount && amountError(current.value, currentAmount) === null) return null;
    if (priorAmount && amountError(prior.value, priorAmount) === null) return null;

    const denominator = prior.value * percentage.denominator;
    const error = abs(
      100n * (current.value - prior.value) * percentage.denominator - percentage.numerator * prior.value,
    );
    return {
      error: { numerator: error, denominator },
      comparable: comparablePeriods(current, prior, filing),
    };
  });
}
