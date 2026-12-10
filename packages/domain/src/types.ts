/** Дни считаются от 1970-01-01. Значения в долларах без масштаба. */
export type FormCode = 1 | 2 | 3 | 4; // 10-Q, 10-K, 10-Q/A, 10-K/A

export type Fact = {
  readonly tag: string; // "us-gaap:Revenues"
  readonly unit: string; // "USD"
  readonly startDay: number;
  readonly endDay: number;
  readonly value: bigint;
};

export type Filing = {
  readonly cik: number;
  readonly accession: string; // "0001045810-26-000075"
  readonly form: FormCode;
  readonly periodEndDay: number;
  readonly filedDay: number;
};

export type PinnedTags = { readonly revenue: string; readonly operatingIncome: string };

export type Evidence = {
  readonly current: Fact;
  readonly prior: Fact;
  readonly opCurrent: Fact;
  readonly opPrior: Fact;
  readonly claimedBps: bigint | null;
};

export type GateInput = {
  readonly filing: Filing | null;
  readonly tags: PinnedTags;
  readonly evidence: Evidence;
  readonly minGrowthBps: bigint;
  readonly today: number;
  readonly inRoot: (fact: Fact) => boolean;
};

/** Порядок совпадает с enum Reason в IThesisGate.sol. */
export const REASONS = [
  "OK",
  "NO_FILING",
  "STALE_FILING",
  "FACT_NOT_IN_ROOT",
  "CLAIM_MISMATCH",
  "TAG_MISMATCH",
  "UNIT_NOT_USD",
  "BASE_NOT_POSITIVE",
  "NOT_CURRENT_PERIOD",
  "BAD_DURATION",
  "BAD_COMPARATIVE",
  "WRONG_METRIC",
  "BELOW_THRESHOLD",
  "OPERATING_INCOME_NOT_HIGHER",
] as const;
export type ReasonCode = (typeof REASONS)[number];

export type GateResult = {
  readonly mask: 0 | 1 | 3 | 7;
  readonly reason: ReasonCode;
  readonly actualBps: bigint;
};
