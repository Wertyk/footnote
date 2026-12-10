import { describe, expect, it } from "vitest";
import { COMPANIES, findCompany } from "../../src/index.ts";

const R = "us-gaap:Revenues";
const C = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";
const expected: [string, number, string][] = [
  ["NVDA", 1045810, R],
  ["AAPL", 320193, C],
  ["MSFT", 789019, C],
  ["GOOGL", 1652044, R],
  ["AMZN", 1018724, C],
  ["META", 1326801, C],
  ["TSLA", 1318605, R],
  ["INTC", 50863, C],
  ["COIN", 1679788, R],
  ["MSTR", 1050446, C],
  ["CRCL", 1876042, R],
  ["SNDK", 2023554, C],
];

describe("компании и закреплённые теги", () => {
  it("ровно двенадцать, по порядку", () =>
    expect(COMPANIES.map((c) => [c.ticker, c.cik, c.tags.revenue])).toEqual(expected));
  it("операционная прибыль одна для всех, имена непустые", () => {
    for (const c of COMPANIES) {
      expect(c.tags.operatingIncome).toBe("us-gaap:OperatingIncomeLoss");
      expect(c.name.trim().length).toBeGreaterThan(2);
    }
  });
  it("findCompany", () => {
    expect(findCompany(1876042)?.ticker).toBe("CRCL");
    expect(findCompany(1)).toBeNull();
  });
});
