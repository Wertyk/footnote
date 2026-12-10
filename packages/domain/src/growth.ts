export const BPS_SCALE = 10_000n;
export const CLAIM_TOLERANCE_BPS = 100n;

export function growthBps(cur: bigint, prior: bigint): bigint {
  return prior > 0n ? ((cur - prior) * BPS_SCALE) / prior : 0n;
}

export function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}
