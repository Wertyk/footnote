import type { FilingSource } from "@footnote/application";
import { type Fact, type Filing, type FormCode, toDay } from "@footnote/domain";
import { z } from "zod";
import { SecError } from "../errors.ts";

export type FetchJson = (url: string) => Promise<unknown>;

const secData = "https://data.sec.gov";
const cikSchema = z.int().positive().max(9_999_999_999);
const usdValueSchema = z.int();
const accessionSchema = z.string().regex(/^\d{10}-\d{2}-\d{6}$/);
const formCodes = new Map<string, FormCode>([
  ["10-Q", 1],
  ["10-K", 2],
  ["10-Q/A", 3],
  ["10-K/A", 4],
]);
const submissionsRowsSchema = z
  .object({
    form: z.array(z.string()),
    accessionNumber: z.array(z.string()),
    reportDate: z.array(z.string()),
    filingDate: z.array(z.string()),
  })
  .refine(
    ({ form, accessionNumber, reportDate, filingDate }) =>
      [accessionNumber, reportDate, filingDate].every((column) => column.length === form.length),
    "SEC submissions columns have different lengths",
  );
const submissionsSchema = z.object({
  cik: z.string().regex(/^\d{10}$/),
  filings: z.object({
    recent: submissionsRowsSchema,
    files: z.array(z.object({ name: z.string() })).optional(),
  }),
});
const filingRowSchema = z.object({
  accession: accessionSchema,
  reportDate: z.string(),
  filingDate: z.string(),
});
const usdRowSchema = z.object({
  accn: z.string(),
  start: z.string().optional(),
  end: z.string(),
  val: z.unknown(),
});
// SEC returns a number for most companies and a zero-padded string for some recent ones.
const companyFactsCikSchema = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\d{1,10}$/)
      .transform(Number),
  ])
  .pipe(cikSchema);
const companyFactsSchema = z.object({
  cik: companyFactsCikSchema,
  facts: z.object({
    "us-gaap": z
      .record(z.string(), z.object({ units: z.object({ USD: z.array(usdRowSchema).optional() }) }))
      .optional(),
  }),
});
const companyTickersSchema = z.record(z.string(), z.object({ cik_str: cikSchema, ticker: z.string() }));
type GaapFacts = NonNullable<z.infer<typeof companyFactsSchema>["facts"]["us-gaap"]>;

function cikFile(cik: number): string {
  return `CIK${String(parseSecData(cikSchema, cik, "Invalid CIK")).padStart(10, "0")}.json`;
}

function parseSecData<T>(schema: z.ZodType<T>, input: unknown, message: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SecError(message, { cause: result.error });
  return result.data;
}

function secDay(date: string): number {
  try {
    return toDay(date);
  } catch (error) {
    throw new SecError("Invalid ISO date in SEC data", { cause: error });
  }
}

export async function resolveCik(identifier: string, fetchJson: FetchJson): Promise<number> {
  const ticker = identifier.trim().toUpperCase();
  if (/^\d+$/.test(ticker)) return parseSecData(cikSchema, Number(ticker), "Invalid ticker or CIK");
  if (!/^[A-Z0-9][A-Z0-9.-]*$/.test(ticker)) throw new SecError("Invalid ticker or CIK");

  const directory = parseSecData(
    companyTickersSchema,
    await fetchJson("https://www.sec.gov/files/company_tickers.json"),
    "Invalid SEC ticker directory",
  );
  const company = Object.values(directory).find((entry) => entry.ticker === ticker.replaceAll(".", "-"));
  if (!company) throw new SecError(`Ticker not found in SEC directory: ${ticker}`);
  return company.cik_str;
}

type SubmissionsRows = z.infer<typeof submissionsRowsSchema>;

function submissionsOf(data: unknown, cik: number) {
  const submissions = parseSecData(submissionsSchema, data, "Invalid SEC submissions");
  if (Number(submissions.cik) !== cik) {
    throw new SecError(`SEC submissions CIK mismatch: requested ${cik}, received ${submissions.cik}`);
  }
  return submissions.filings;
}

function filingAt(rows: SubmissionsRows, index: number, cik: number): Filing | null {
  const form = formCodes.get(rows.form[index] ?? "");
  if (form === undefined) return null;
  const { accession, reportDate, filingDate } = parseSecData(
    filingRowSchema,
    {
      accession: rows.accessionNumber[index],
      reportDate: rows.reportDate[index],
      filingDate: rows.filingDate[index],
    },
    "Invalid SEC filing metadata",
  );
  const periodEndDay = secDay(reportDate);
  const filedDay = secDay(filingDate);
  if (filedDay < periodEndDay) throw new SecError(`SEC filing predates its reporting period: ${accession}`);
  return { cik, accession, form, periodEndDay, filedDay };
}

function filingsOf(recent: SubmissionsRows, cik: number): Filing[] {
  const candidates = recent.form
    .map((_, index) => filingAt(recent, index, cik))
    .filter((row) => row !== null);
  if (candidates.length === 0) throw new SecError(`No 10-Q or 10-K filing for CIK ${cik}`);
  // Process oldest first, including entries EDGAR lists newest first on the same day.
  return candidates.reverse().sort((a, b) => a.filedDay - b.filedDay);
}

function latestFilingOf(candidates: readonly Filing[], gaap: GaapFacts, cik: number, today: number): Filing {
  const withDurationFacts = new Set<string>();
  for (const { units } of Object.values(gaap)) {
    for (const row of units.USD ?? []) {
      if (row.start !== undefined) withDurationFacts.add(row.accn);
    }
  }

  let latest: Filing | undefined;
  let latestIndex = -1;
  const pendingAmendments: { filing: Filing; index: number }[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const amendment = candidate.form === 3 || candidate.form === 4;
    if (amendment && !withDurationFacts.has(candidate.accession)) {
      if (today - candidate.filedDay <= 3) pendingAmendments.push({ filing: candidate, index });
      continue;
    }
    if (
      !latest ||
      candidate.periodEndDay > latest.periodEndDay ||
      (candidate.periodEndDay === latest.periodEndDay && amendment)
    ) {
      latest = candidate;
      latestIndex = index;
    }
  }
  const blockingAmendment = pendingAmendments.find(
    ({ filing, index }) =>
      !latest ||
      filing.periodEndDay > latest.periodEndDay ||
      (filing.periodEndDay === latest.periodEndDay && index > latestIndex),
  );
  if (blockingAmendment) {
    throw new SecError(
      `No USD duration facts yet for recent SEC amendment ${blockingAmendment.filing.accession}`,
    );
  }
  if (!latest) throw new SecError(`No 10-Q or 10-K filing with USD duration facts for CIK ${cik}`);
  return latest;
}

function factsOf(gaap: GaapFacts, filing: Filing): readonly Fact[] {
  const byPeriod = new Map<string, Fact>();
  for (const [name, { units }] of Object.entries(gaap)) {
    const tag = `us-gaap:${name}`;
    const displayTag = /^[\w.-]+$/.test(name) ? tag : "SEC tag";
    for (const row of units.USD ?? []) {
      if (row.accn !== filing.accession || row.start === undefined) continue;
      const startDay = secDay(row.start);
      const endDay = secDay(row.end);
      if (startDay < 0 || endDay < startDay)
        throw new SecError(`Invalid SEC period for ${displayTag}: ${row.start} to ${row.end}`);

      const safeValue = usdValueSchema.safeParse(row.val);
      if (!safeValue.success) {
        throw new SecError(`Expected a safe integer USD value for ${displayTag} in ${filing.accession}`, {
          cause: safeValue.error,
        });
      }

      const value = BigInt(safeValue.data);
      const key = JSON.stringify([tag, startDay, endDay]);
      const existing = byPeriod.get(key);
      if (existing && existing.value !== value) {
        throw new SecError(
          `Conflicting SEC USD values for ${displayTag}, ${row.start} to ${row.end}, in ${filing.accession}`,
        );
      }
      if (!existing) byPeriod.set(key, { tag, unit: "USD", startDay, endDay, value });
    }
  }
  if (byPeriod.size === 0 && (filing.form === 1 || filing.form === 2)) {
    throw new SecError(`No USD duration facts for SEC filing ${filing.accession}`);
  }
  return [...byPeriod.entries()].sort(([a], [b]) => (a < b ? -1 : Number(a > b))).map(([, fact]) => fact);
}

function createSource(
  fetchJson: FetchJson,
  select: (
    submissions: ReturnType<typeof submissionsOf>,
    loadGaap: () => Promise<GaapFacts>,
    cik: number,
  ) => Filing | Promise<Filing>,
): FilingSource {
  // Use one Company Facts response to select the filing and supply its first facts read.
  const selectedFacts = new WeakMap<Filing, readonly Fact[]>();

  async function fetchGaap(cik: number): Promise<GaapFacts> {
    const data = await fetchJson(`${secData}/api/xbrl/companyfacts/${cikFile(cik)}`);
    const companyFacts = parseSecData(companyFactsSchema, data, "Invalid SEC companyfacts");
    if (companyFacts.cik !== cik) {
      throw new SecError(`SEC companyfacts CIK mismatch: requested ${cik}, received ${companyFacts.cik}`);
    }
    return companyFacts.facts["us-gaap"] ?? {};
  }

  return {
    async latestFiling(cik) {
      const submissions = submissionsOf(await fetchJson(`${secData}/submissions/${cikFile(cik)}`), cik);
      let gaap: Promise<GaapFacts> | undefined;
      const loadGaap = () => (gaap ??= fetchGaap(cik));
      const filing = await select(submissions, loadGaap, cik);
      selectedFacts.set(filing, factsOf(await loadGaap(), filing));
      return filing;
    },
    async facts(filing) {
      const snapshot = selectedFacts.get(filing);
      if (snapshot) {
        selectedFacts.delete(filing);
        return snapshot;
      }
      return factsOf(await fetchGaap(filing.cik), filing);
    },
  };
}

export function createEdgarSource({
  fetchJson,
  today,
}: {
  fetchJson: FetchJson;
  today: () => number;
}): FilingSource {
  return createSource(fetchJson, async ({ recent }, loadGaap, cik) =>
    latestFilingOf(filingsOf(recent, cik), await loadGaap(), cik, today()),
  );
}

export function createArchivedFilingSource({
  fetchJson,
  accession,
}: {
  fetchJson: FetchJson;
  accession: string;
}): FilingSource {
  const source = createSource(fetchJson, async ({ recent, files }, _gaap, cik) => {
    const index = recent.accessionNumber.indexOf(accession);
    if (index >= 0) {
      const filing = filingAt(recent, index, cik);
      if (filing) return filing;
    } else {
      const prefix = cikFile(cik).slice(0, -5);
      for (const { name } of files ?? []) {
        if (!new RegExp(`^${prefix}-submissions-\\d+\\.json$`).test(name)) {
          throw new SecError("Invalid SEC submissions archive name");
        }
        const rows = parseSecData(
          submissionsRowsSchema,
          await fetchJson(`${secData}/submissions/${name}`),
          "Invalid SEC submissions archive",
        );
        const filing = filingAt(rows, rows.accessionNumber.indexOf(accession), cik);
        if (filing) return filing;
      }
    }
    throw new SecError(`No 10-Q or 10-K filing ${accession} for CIK ${cik}`);
  });
  return {
    ...source,
    async latestFiling(cik) {
      parseSecData(accessionSchema, accession, "Invalid SEC accession");
      return source.latestFiling(cik);
    },
  };
}
