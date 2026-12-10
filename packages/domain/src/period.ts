import type { Fact, FormCode } from "./types.ts";

export function toDay(iso: string): number {
  const timestamp = Date.parse(iso);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(iso) ||
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== iso
  ) {
    throw new Error(`Invalid ISO date: ${iso}`);
  }
  return timestamp / 86_400_000;
}

export function durationDays(fact: Fact): number {
  return fact.endDay - fact.startDay + 1;
}

export function hasFilingDuration(fact: Fact, form: FormCode): boolean {
  const days = durationDays(fact);
  if (form === 1 || form === 3) return days >= 80 && days <= 100;
  if (form === 2 || form === 4) return days >= 350 && days <= 380;
  return false;
}

export function isYearOverYear(current: Fact, prior: Fact): boolean {
  const endGap = current.endDay - prior.endDay;
  return endGap >= 357 && endGap <= 372 && Math.abs(durationDays(current) - durationDays(prior)) <= 8;
}

export function samePeriod(first: Fact, second: Fact): boolean {
  return first.startDay === second.startDay && first.endDay === second.endDay;
}
