import type { PinnedRevenue } from "@footnote/application";
import { findCompany } from "@footnote/domain";

export const formatNumber = new Intl.NumberFormat("en-US").format;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function revenueDetail({ current, prior }: PinnedRevenue) {
  return `${usd.format(current.value)} against ${usd.format(prior.value)}`;
}

export function companyName(cik: number): string {
  return findCompany(cik)?.name ?? `CIK ${cik}`;
}

export function isoDay(day: number): string {
  const date = new Date(day * 86_400_000);
  return Number.isNaN(date.getTime()) ? String(day) : (date.toISOString().split("T")[0] ?? String(day));
}
