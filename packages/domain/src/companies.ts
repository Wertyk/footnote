import type { PinnedTags } from "./types.ts";

export type Company = {
  readonly ticker: string;
  readonly cik: number;
  readonly name: string;
  readonly tags: PinnedTags;
};

const revenues = "us-gaap:Revenues";
const contractRevenue = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";

const listings: readonly [ticker: string, cik: number, name: string, revenue: string][] = [
  ["NVDA", 1045810, "NVIDIA Corporation", revenues],
  ["AAPL", 320193, "Apple Inc.", contractRevenue],
  ["MSFT", 789019, "Microsoft Corporation", contractRevenue],
  ["GOOGL", 1652044, "Alphabet Inc.", revenues],
  ["AMZN", 1018724, "Amazon.com, Inc.", contractRevenue],
  ["META", 1326801, "Meta Platforms, Inc.", contractRevenue],
  ["TSLA", 1318605, "Tesla, Inc.", revenues],
  ["INTC", 50863, "Intel Corporation", contractRevenue],
  ["COIN", 1679788, "Coinbase Global, Inc.", revenues],
  ["MSTR", 1050446, "Strategy Inc.", contractRevenue],
  ["CRCL", 1876042, "Circle Internet Group, Inc.", revenues],
  ["SNDK", 2023554, "Sandisk Corporation", contractRevenue],
];

export const COMPANIES: readonly Company[] = listings.map(([ticker, cik, name, revenue]) => ({
  ticker,
  cik,
  name,
  tags: { revenue, operatingIncome: "us-gaap:OperatingIncomeLoss" },
}));

export function findCompany(cik: number): Company | null {
  return COMPANIES.find((company) => company.cik === cik) ?? null;
}
