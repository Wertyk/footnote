import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { filingMeetsMandate, judgeAnswer } from "@footnote/application";
import { findCompany } from "@footnote/domain";
import { ANALYST_PROMPT, computeFilingSnapshot, createArenaHasher } from "@footnote/infrastructure";
import { CliError } from "./errors.ts";
import { EVAL_RULES_VERSION, parseNotes } from "./eval-inputs.ts";
import { type EvalRecord, hasCompleteRuns, isObject, latestRecords, readJournal } from "./eval-journal.ts";
import { evalReports, formatEvalSummary } from "./eval-report.ts";
import { readFileIfPresent } from "./files.ts";
import { printJson } from "./services.ts";

export const verifyEvalUsage =
  "  node apps/cli/src/index.ts eval verify <dir> [--filings <dir>] [--notes <path>]";
const defaultFilings = fileURLToPath(new URL("../../web/public/filings", import.meta.url));
const defaultNotes = fileURLToPath(new URL("../../../vectors/eval/notes.json", import.meta.url));

function parseVerifyArgs(args: string[]) {
  try {
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        filings: { type: "string", default: defaultFilings },
        notes: { type: "string", default: defaultNotes },
      },
    });
    const [dir] = positionals;
    if (positionals.length === 1 && dir?.trim() && values.filings.trim() && values.notes.trim()) {
      return { dir, filingsDir: values.filings, notesPath: values.notes };
    }
  } catch (error) {
    throw new CliError(verifyEvalUsage.trim(), { cause: error });
  }
  throw new CliError(verifyEvalUsage.trim());
}

async function readManifest(dir: string) {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  } catch (error) {
    throw new CliError("Cannot read a valid manifest.json.", { cause: error });
  }
  if (
    !isObject(manifest) ||
    typeof manifest.promptHash !== "string" ||
    typeof manifest.notesHash !== "string" ||
    !isObject(manifest.filings)
  ) {
    throw new CliError("manifest.json must contain promptHash, notesHash and filings.");
  }
  const filings = Object.entries(manifest.filings).map(([key, pin]) => {
    const cik = Number(key);
    if (
      !Number.isSafeInteger(cik) ||
      cik <= 0 ||
      String(cik) !== key ||
      !isObject(pin) ||
      typeof pin.accession !== "string" ||
      !/^\d{10}-\d{2}-\d{6}$/.test(pin.accession)
    ) {
      throw new CliError(`Invalid manifest.json filing for CIK ${key}.`);
    }
    const { accession, root, sourceHash } = pin;
    if (typeof root !== "string" || typeof sourceHash !== "string") {
      throw new CliError(`Invalid root or sourceHash in manifest.json for accession ${accession}.`);
    }
    return { cik, accession, root, sourceHash };
  });
  return {
    promptHash: manifest.promptHash,
    notesHash: manifest.notesHash,
    rulesVersion: manifest.rulesVersion,
    filings,
  };
}

type FilingPin = Awaited<ReturnType<typeof readManifest>>["filings"][number];

async function loadFiling({ cik, accession, root, sourceHash }: FilingPin, dir: string, names: string[]) {
  const company = findCompany(cik);
  if (!company) throw new CliError(`Unsupported evaluation CIK ${cik} for accession ${accession}.`);
  const prefix = `${accession}-v`;
  let cause: unknown;
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^\d+\.json$/.test(name.slice(prefix.length))) continue;
    try {
      const snapshot = await computeFilingSnapshot(JSON.parse(await readFile(join(dir, name), "utf8")));
      if (
        snapshot.filing.cik === cik &&
        snapshot.filing.accession === accession &&
        snapshot.root === root &&
        snapshot.sourceHash === sourceHash
      ) {
        return { ...snapshot, tags: company.tags };
      }
    } catch (error) {
      cause = error;
    }
  }
  throw new CliError(`No filing archive matches manifest.json for accession ${accession} in ${dir}.`, {
    cause,
  });
}

type Judgment = ReturnType<typeof judgeAnswer>;

function rejudge(record: EvalRecord, snapshot: Awaited<ReturnType<typeof loadFiling>>): Partial<Judgment> {
  const context = { ...snapshot, today: Math.floor(Date.parse(record.timestamp) / 86_400_000) };
  if (record.status === "UNAVAILABLE") return { mandateMet: filingMeetsMandate(context) };
  const { decision, modelReason, growthPct, currentValue, priorValue } = record;
  return judgeAnswer({
    ...context,
    answer: {
      decision,
      reason: modelReason,
      ...(growthPct === null ? {} : { growthPct }),
      ...(currentValue === null ? {} : { currentValue }),
      ...(priorValue === null ? {} : { priorValue }),
    },
  });
}

const judgmentFields = ["mandateMet", "outcome", "mask", "reason"] as const;
type JudgmentField = (typeof judgmentFields)[number];
type Mismatch = Pick<EvalRecord, "model" | "noteId" | "run"> & {
  field: JudgmentField;
  stored: EvalRecord[JudgmentField];
  recomputed: Judgment[JudgmentField];
};

export async function runEvalVerify(args: string[]): Promise<number> {
  const { dir, filingsDir, notesPath } = parseVerifyArgs(args);
  const manifest = await readManifest(dir);
  if (manifest.rulesVersion !== EVAL_RULES_VERSION) {
    throw new CliError(`manifest.json rulesVersion must be ${EVAL_RULES_VERSION}.`);
  }
  const hash = createArenaHasher().text;
  if (manifest.promptHash !== hash(ANALYST_PROMPT)) {
    throw new CliError("manifest.json promptHash does not match the current analyst prompt.");
  }
  const notesText = await readFile(notesPath, "utf8").catch((cause: unknown) => {
    throw new CliError(`Cannot read ${notesPath} to verify notesHash.`, { cause });
  });
  if (manifest.notesHash !== hash(notesText)) {
    throw new CliError("manifest.json notesHash does not match the notes file.");
  }
  const noteIds = new Set(parseNotes(notesText).map(({ id }) => id));
  const { exists, records, brokenTailAt } = await readJournal(join(dir, "runs.jsonl"), manifest);
  if (!exists) throw new CliError("runs.jsonl does not exist.");
  if (brokenTailAt !== null) throw new CliError("runs.jsonl has a damaged final line.");

  const names = await readdir(filingsDir).catch((cause: unknown) => {
    const accessions = manifest.filings.map(({ accession }) => accession).join(", ");
    throw new CliError(`Cannot read filing archives for ${accessions} from ${filingsDir}.`, { cause });
  });
  const snapshots = new Map(
    await Promise.all(
      manifest.filings.map(async (pin) => [pin.cik, await loadFiling(pin, filingsDir, names)] as const),
    ),
  );
  const latest = latestRecords(records);
  const mismatches: Mismatch[] = [];
  for (const record of latest.values()) {
    const { cik, model, noteId, run } = record;
    const snapshot = snapshots.get(cik);
    if (!snapshot) throw new CliError(`Missing filing in manifest.json for CIK ${cik}.`);
    const judgment = rejudge(record, snapshot);
    for (const field of judgmentFields) {
      const stored = record[field];
      const recomputed = judgment[field];
      if (recomputed !== undefined && stored !== recomputed && mismatches.length < 20) {
        mismatches.push({ model, noteId, run, field, stored, recomputed });
      }
    }
  }

  const reports = evalReports(records);
  const [storedSummary, storedReport] = await Promise.all([
    readFileIfPresent(join(dir, "summary.json")),
    readFileIfPresent(join(dir, "report.md")),
  ]);
  const summary = storedSummary?.equals(Buffer.from(formatEvalSummary(reports.summary)))
    ? "same"
    : "different";
  const report = storedReport?.equals(Buffer.from(reports.report)) ? "same" : "different";
  const runs = hasCompleteRuns(latest, noteIds) ? "complete" : "incomplete";
  const ok = mismatches.length === 0 && summary === "same" && report === "same" && runs === "complete";
  printJson({ ok, records: records.length, rejudged: latest.size, mismatches, summary, report, runs });
  return ok ? 0 : 1;
}
