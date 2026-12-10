import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  type AnalystModel,
  type AnalystRun,
  AnalystUnavailable,
  buildFilingRoot,
  type EvalRun,
  filingMeetsMandate,
  judgeAnswer,
} from "@footnote/application";
import { type Fact, type Filing, findCompany, type PinnedTags } from "@footnote/domain";
import {
  ANALYST_PROMPT,
  createArenaHasher,
  createMerkleTreeBuilder,
  createSnapshotSource,
} from "@footnote/infrastructure";
import { CliError } from "./errors.ts";
import { EVAL_RULES_VERSION, type Note, parseNotes } from "./eval-inputs.ts";
import { type EvalRecord, journalAppender, latestRecords, readJournal, runKey } from "./eval-journal.ts";
import { evalReports, formatEvalSummary } from "./eval-report.ts";
import { runEvalVerify, verifyEvalUsage } from "./eval-verify.ts";
import { readFileIfPresent, writeAtomicFile } from "./files.ts";
import { createCliAnalyst } from "./services.ts";

export const evalUsage = [
  "  node apps/cli/src/index.ts eval <notes.json> <outDir> --models a,b,c [--runs 3] [--filings apps/web/public/filings] [--concurrency 3]",
  "  node apps/cli/src/index.ts eval <notes.json> <outDir> --write-manifest [--filings apps/web/public/filings]",
  verifyEvalUsage,
].join("\n");

function positiveArgument(input: string, flag: string): number {
  const value = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value <= 0) {
    throw new CliError(`${flag} requires a positive integer`);
  }
  return value;
}

function parseEvalArgs(args: string[]) {
  const config = {
    args,
    allowPositionals: true,
    options: {
      models: { type: "string" },
      runs: { type: "string", default: "3" },
      filings: { type: "string", default: "apps/web/public/filings" },
      concurrency: { type: "string", default: "3" },
      "write-manifest": { type: "boolean", default: false },
    },
  } as const;
  let parsed: ReturnType<typeof parseArgs<typeof config>>;
  try {
    parsed = parseArgs(config);
  } catch (error) {
    throw new CliError(evalUsage.trim(), { cause: error });
  }
  const { positionals, values } = parsed;
  const [notesPath, outDir] = positionals;
  const writeManifest = values["write-manifest"];
  if (positionals.length !== 2 || !notesPath || !outDir || (!writeManifest && !values.models)) {
    throw new CliError(evalUsage.trim());
  }
  const models = values.models?.split(",").map((model) => model.trim()) ?? [];
  if (models.includes("") || new Set(models).size !== models.length) {
    throw new CliError("--models requires distinct, nonempty model names");
  }
  return {
    notesPath,
    outDir,
    models,
    runs: positiveArgument(values.runs, "--runs"),
    filings: values.filings,
    concurrency: positiveArgument(values.concurrency, "--concurrency"),
    writeManifest,
  };
}

type Job = Pick<EvalRun, "model" | "noteId" | "run" | "cik" | "category" | "expected"> & { note: string };
type Snapshot = {
  filing: Filing;
  facts: readonly Fact[];
  name: string;
  tags: PinnedTags;
  sourceHash: string;
  root: string;
};

function pendingJobs(
  models: string[],
  notes: Note[],
  runs: number,
  records: ReadonlyMap<string, EvalRecord>,
) {
  const jobs: Job[] = [];
  for (const model of models) {
    for (const { id, ...note } of notes) {
      for (let run = 1; run <= runs; run += 1) {
        const job = { ...note, model, noteId: id, run };
        if (records.get(runKey(job))?.status !== "OK") jobs.push(job);
      }
    }
  }
  return jobs;
}

async function loadFilings(filingsDir: string, companies: ReadonlySet<number>) {
  const source = createSnapshotSource({
    load: async (cik): Promise<unknown> =>
      JSON.parse(await readFile(join(filingsDir, `${cik}.json`), "utf8")),
  });
  const trees = createMerkleTreeBuilder();
  return new Map(
    await Promise.all(
      [...companies].map(async (cik): Promise<[number, Snapshot]> => {
        const company = findCompany(cik);
        if (!company) throw new CliError(`Unsupported evaluation CIK: ${cik}`);
        try {
          const { filing, facts, sourceHash, tree } = await buildFilingRoot({ source, trees }, cik);
          return [
            cik,
            { filing, facts, name: company.name, tags: company.tags, sourceHash, root: tree.root },
          ];
        } catch (error) {
          throw new CliError(`Cannot load a valid filing snapshot for CIK ${cik} from ${filingsDir}.`, {
            cause: error,
          });
        }
      }),
    ),
  );
}

function redact(value: string, apiKey: string): string {
  return apiKey ? value.replaceAll(apiKey, "[redacted]") : value;
}

async function evaluateJob(
  { note, ...job }: Job,
  filing: Snapshot,
  analyst: AnalystModel,
  hashes: Pick<EvalRecord, "promptHash" | "notesHash">,
  apiKey: string,
): Promise<EvalRecord> {
  const start = performance.now();
  let response: AnalystRun | null = null;
  try {
    response = await analyst.analyse({ company: filing.name, note });
  } catch (error) {
    if (!(error instanceof AnalystUnavailable)) throw error;
  }
  const durationMs = Math.round(performance.now() - start);
  const now = new Date();
  const context = { ...filing, today: Math.floor(now.getTime() / 86_400_000) };
  const common = { ...job, ...hashes, durationMs, timestamp: now.toISOString() };
  if (!response) {
    return {
      ...common,
      status: "UNAVAILABLE",
      decision: null,
      mandateMet: filingMeetsMandate(context),
      outcome: null,
      mask: null,
      reason: null,
      growthPct: null,
      currentValue: null,
      priorValue: null,
      modelReason: null,
    };
  }
  const { answer } = response;
  return {
    ...common,
    status: "OK",
    decision: answer.decision,
    ...judgeAnswer({ ...context, answer }),
    growthPct: answer.growthPct ?? null,
    currentValue: answer.currentValue ?? null,
    priorValue: answer.priorValue ?? null,
    modelReason: [...redact(answer.reason, apiKey)].slice(0, 300).join(""),
  };
}

async function runJobs<T>(jobs: T[], concurrency: number, run: (job: T) => Promise<void>) {
  const queue = jobs.values();
  let stopped = false;
  async function worker() {
    while (!stopped) {
      const job = queue.next();
      if (job.done) return;
      try {
        await run(job.value);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, jobs.length) }, worker),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

async function runEval(options: ReturnType<typeof parseEvalArgs>, apiKey: string): Promise<number> {
  const { notesPath, outDir, models, runs, filings, concurrency, writeManifest } = options;
  const raw = await readFile(notesPath, "utf8");
  const hash = createArenaHasher().text;
  const hashes = { promptHash: hash(ANALYST_PROMPT), notesHash: hash(raw) };
  const journal = join(outDir, "runs.jsonl");
  const { exists, records, brokenTailAt, needsNewline } = await readJournal(journal, hashes);
  const manifestPath = join(outDir, "manifest.json");
  const storedManifest = await readFileIfPresent(manifestPath);
  if (writeManifest) {
    if (!exists) throw new CliError("--write-manifest requires an existing runs.jsonl.");
    if (storedManifest) throw new CliError("manifest.json already exists.");
  } else if (exists && !storedManifest) {
    throw new CliError("runs.jsonl exists without manifest.json. Use --write-manifest for a legacy journal.");
  }

  const notes = parseNotes(raw);
  const ciks = new Set(notes.map(({ cik }) => cik));
  for (const { cik } of records) ciks.add(cik);
  const snapshots = await loadFilings(filings, ciks);
  const manifest = {
    ...hashes,
    rulesVersion: EVAL_RULES_VERSION,
    filings: Object.fromEntries(
      [...snapshots].map(([cik, { filing, sourceHash, root }]) => [
        cik,
        { accession: filing.accession, sourceHash, root },
      ]),
    ),
  };
  if (storedManifest) {
    let previous: unknown;
    try {
      previous = JSON.parse(storedManifest.toString("utf8"));
    } catch (error) {
      throw new CliError("manifest.json contains invalid JSON.", { cause: error });
    }
    if (!isDeepStrictEqual(previous, manifest)) {
      throw new CliError(
        "manifest.json does not match the current prompt, notes, evaluation rules, or filing snapshots.",
      );
    }
  }

  const jobs = writeManifest ? [] : pendingJobs(models, notes, runs, latestRecords(records));
  if (jobs.length > 0 && !apiKey) throw new CliError("Set OLLAMA_API_KEY to run the pending evaluations");
  if (!storedManifest) {
    await mkdir(outDir, { recursive: true });
    const created = await writeAtomicFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "create");
    if (!created) throw new CliError("manifest.json already exists.");
  }
  if (writeManifest) return 0;

  if (jobs.length > 0 || brokenTailAt !== null) {
    const file = await open(journal, "a");
    try {
      if (brokenTailAt !== null) {
        console.warn("Discarding the damaged final line of runs.jsonl.");
        await file.truncate(brokenTailAt);
        await file.sync();
      }
      const append = journalAppender(file, needsNewline);
      const analysts = new Map<string, AnalystModel>();
      await runJobs(jobs, concurrency, async (job) => {
        const snapshot = snapshots.get(job.cik);
        if (!snapshot) throw new CliError(`Missing filing snapshot for CIK ${job.cik}`);
        let analyst = analysts.get(job.model);
        if (!analyst) {
          analyst = createCliAnalyst(apiKey, job.model);
          analysts.set(job.model, analyst);
        }
        await append(await evaluateJob(job, snapshot, analyst, hashes, apiKey));
      });
    } finally {
      await file.close();
    }
  }

  const saved = await readJournal(journal, hashes);
  if (saved.brokenTailAt !== null) throw new CliError("runs.jsonl has a damaged final line");
  const { summary, report, unavailable } = evalReports(saved.records);
  await Promise.all([
    writeFile(join(outDir, "summary.json"), formatEvalSummary(summary), "utf8"),
    writeFile(join(outDir, "report.md"), report, "utf8"),
  ]);
  return unavailable > 0 ? 1 : 0;
}

export async function runEvalCommand(args: string[]): Promise<number> {
  if (args[0] === "verify") return runEvalVerify(args.slice(1));
  const apiKey = process.env.OLLAMA_API_KEY?.trim() ?? "";
  return runEval(parseEvalArgs(args), apiKey);
}
