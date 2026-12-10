import { type Filing, toDay } from "@footnote/domain";
import { describe, expect, it } from "vitest";
import { createEdgarSource, resolveCik } from "../../src/index.ts";

const filing: Filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20_660,
  filedDay: 20_691,
};
const today = () => toDay("2026-12-01");

function withUsd(values: unknown[]) {
  return createEdgarSource({
    fetchJson: async () => companyfacts(values),
    today,
  });
}

const row = { accn: filing.accession, start: "2026-04-27", end: "2026-07-26" };
const amendment = "0000000002-26-000004";

function companyfacts(USD: unknown[], cik = filing.cik) {
  return { cik, facts: { "us-gaap": { Revenues: { units: { USD, EUR: [{ ...row, accn: amendment }] } } } } };
}

function submissions(
  ...entries: { form: string; accession: string; reportDate: string; filingDate: string }[]
) {
  return {
    cik: "0000000001",
    filings: {
      recent: {
        form: entries.map((entry) => entry.form),
        accessionNumber: entries.map((entry) => entry.accession),
        reportDate: entries.map((entry) => entry.reportDate),
        filingDate: entries.map((entry) => entry.filingDate),
      },
    },
  };
}

const regular = { form: "10-Q", accession: filing.accession, reportDate: row.end, filingDate: "2026-08-26" };
const amended = { ...regular, form: "10-Q/A", accession: amendment, filingDate: "2026-09-09" };

describe("createEdgarSource", () => {
  it("выбирает поправку к последнему периоду, даже если поправка к старому подана позднее", async () => {
    const old = { ...regular, form: "10-K", accession: "0000000001-26-000002", reportDate: "2025-12-31" };
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions")
          ? submissions(
              { ...old, form: "10-K/A", accession: "0000000001-26-000005", filingDate: "2026-09-10" },
              amended,
              regular,
              { ...regular, form: "8-K", accession: "0000000001-26-000003", reportDate: "" },
              { ...old, filingDate: "2026-02-26" },
            )
          : companyfacts([{ ...row, accn: amendment, val: 100 }]),
      today,
    });
    const latest = await source.latestFiling(1);
    expect(latest).toMatchObject({
      cik: 1,
      accession: amendment,
      form: 3,
      periodEndDay: 20_660,
    });
    expect(await source.facts(latest)).toHaveLength(1);
  });

  it("через четыре дня пропускает поправку с мгновенным USD-фактом", async () => {
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions")
          ? submissions(amended, regular)
          : companyfacts([
              { accn: amendment, end: row.end, val: 100 },
              { ...row, val: 200 },
            ]),
      today: () => toDay(amended.filingDate) + 4,
    });
    expect(await source.latestFiling(1)).toEqual(filing);
  });

  it("на третий день отклоняет поправку с мгновенным USD-фактом", async () => {
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions")
          ? submissions(amended, regular)
          : companyfacts([
              { accn: amendment, end: row.end, val: 100 },
              { ...row, val: 200 },
            ]),
      today: () => toDay(amended.filingDate) + 3,
    });
    await expect(source.latestFiling(1)).rejects.toThrow(amendment);
  });

  it("ждёт поправку выше в списке SEC при одинаковой дате и обратном порядке accession", async () => {
    const ready = { ...amended, accession: "0000000002-26-000005" };
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions")
          ? submissions(amended, ready, regular)
          : companyfacts([{ ...row, accn: ready.accession, val: 100 }]),
      today: () => toDay(amended.filingDate),
    });
    await expect(source.latestFiling(1)).rejects.toThrow(amendment);
  });

  it("не ждёт фактов старой поправки, если после неё подан отчёт за более новый период", async () => {
    const old = {
      ...amended,
      reportDate: "2026-03-31",
      filingDate: "2026-08-25",
    };
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions") ? submissions(regular, old) : companyfacts([{ ...row, val: 200 }]),
      today: () => toDay(regular.filingDate),
    });
    expect(await source.latestFiling(1)).toEqual(filing);
  });

  it("ждёт фактов поправки за период новее последнего основного отчёта", async () => {
    const fresh = { ...amended, reportDate: "2026-08-09" };
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions") ? submissions(fresh, regular) : companyfacts([{ ...row, val: 200 }]),
      today: () => toDay(fresh.filingDate) + 3,
    });
    await expect(source.latestFiling(1)).rejects.toThrow(amendment);
  });

  it("выдаёт снимок только при первом чтении фактов выбранного отчёта", async () => {
    let value = 100;
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions") ? submissions(regular) : companyfacts([{ ...row, val: value }]),
      today,
    });
    const latest = await source.latestFiling(1);
    value = 200;
    expect(await source.facts(latest)).toMatchObject([{ value: 100n }]);
    expect(await source.facts(latest)).toMatchObject([{ value: 200n }]);
    value = 300;
    expect(await source.facts(latest)).toMatchObject([{ value: 300n }]);
  });

  it("отклоняет новый основной отчёт без фактов при выборе последнего", async () => {
    const fresh = {
      form: "10-K",
      accession: "0000000001-26-000006",
      reportDate: "2026-10-25",
      filingDate: "2026-11-25",
    };
    const source = createEdgarSource({
      fetchJson: async (url) =>
        url.includes("submissions") ? submissions(fresh, regular) : companyfacts([{ ...row, val: 200 }]),
      today,
    });
    await expect(source.latestFiling(1)).rejects.toThrow(fresh.accession);
  });

  it("отклоняет чужой CIK при прямом чтении фактов", async () => {
    const source = createEdgarSource({
      fetchJson: async () => companyfacts([{ ...row, val: 100 }], 2),
      today,
    });
    await expect(source.facts(filing)).rejects.toThrow(/CIK/);
  });

  it.each([Number.MAX_SAFE_INTEGER + 1, 1.25, "100"])("отклоняет значение %s без округления", async (val) => {
    await expect(withUsd([{ ...row, val }]).facts(filing)).rejects.toThrow();
  });

  it("схлопывает одинаковые факты и сохраняет безопасную целочисленную границу", async () => {
    const val = Number.MAX_SAFE_INTEGER;
    expect(
      await withUsd([
        { ...row, val },
        { ...row, val },
      ]).facts(filing),
    ).toEqual([
      { tag: "us-gaap:Revenues", unit: "USD", startDay: 20_570, endDay: 20_660, value: BigInt(val) },
    ]);
  });
});

describe("resolveCik", () => {
  it("резолвит CIK без сети и тикер по справочнику SEC", async () => {
    expect(
      await resolveCik("0000000001", async () => {
        throw new Error("Для CIK запрос избыточен");
      }),
    ).toBe(1);
    expect(
      await resolveCik("aapl", async (url) => {
        expect(url).toBe("https://www.sec.gov/files/company_tickers.json");
        return { 0: { cik_str: 320193, ticker: "AAPL" } };
      }),
    ).toBe(320193);
  });
});
