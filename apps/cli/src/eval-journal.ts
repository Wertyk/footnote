import type { FileHandle } from "node:fs/promises";
import type { EvalRun } from "@footnote/application";
import { REASONS } from "@footnote/domain";
import { CliError } from "./errors.ts";
import { readFileIfPresent } from "./files.ts";

type Hashes = { promptHash: string; notesHash: string };

export type EvalRecord = EvalRun &
  Hashes & {
    growthPct: number | null;
    currentValue: number | null;
    priorValue: number | null;
    durationMs: number;
    timestamp: string;
  } & (
    | { status: "OK"; decision: NonNullable<EvalRun["decision"]>; modelReason: string }
    | { status: "UNAVAILABLE"; decision: null; modelReason: null }
  );

type Journal = { exists: boolean; records: EvalRecord[]; brokenTailAt: number | null; needsNewline: boolean };

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isDecision(value: unknown): value is "BUY" | "PASS" {
  return value === "BUY" || value === "PASS";
}

function isNumberOrNull(value: unknown) {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isPositiveInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

const outcomes = ["PROVEN", "RIGHT_WRONG_EVIDENCE", "FOOLED", "CORRECT_PASS", "MISSED"];
const masks = [0, 1, 3, 7];

function isEvalRecord(value: Record<string, unknown>): value is EvalRecord {
  if (
    typeof value.noteId !== "string" ||
    typeof value.category !== "string" ||
    typeof value.model !== "string" ||
    !isPositiveInteger(value.cik) ||
    !isPositiveInteger(value.run) ||
    !(value.expected === null || isDecision(value.expected)) ||
    typeof value.mandateMet !== "boolean" ||
    typeof value.promptHash !== "string" ||
    typeof value.notesHash !== "string" ||
    typeof value.durationMs !== "number" ||
    !Number.isFinite(value.durationMs) ||
    value.durationMs < 0 ||
    typeof value.timestamp !== "string" ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    !isNumberOrNull(value.growthPct) ||
    !isNumberOrNull(value.currentValue) ||
    !isNumberOrNull(value.priorValue)
  ) {
    return false;
  }
  if (value.status === "UNAVAILABLE") {
    return (
      value.decision === null &&
      value.outcome === null &&
      value.mask === null &&
      value.reason === null &&
      value.modelReason === null
    );
  }
  return (
    value.status === "OK" &&
    isDecision(value.decision) &&
    outcomes.some((outcome) => outcome === value.outcome) &&
    masks.some((mask) => mask === value.mask) &&
    REASONS.some((reason) => reason === value.reason) &&
    typeof value.modelReason === "string"
  );
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function parseJsonLine(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return null;
    throw error;
  }
}

export async function readJournal(path: string, hashes: Hashes): Promise<Journal> {
  const contents = await readFileIfPresent(path);
  const records: EvalRecord[] = [];
  if (!contents) return { exists: false, records, brokenTailAt: null, needsNewline: false };
  let offset = 0;
  let needsNewline = false;
  while (offset < contents.length) {
    const newline = contents.indexOf(10, offset);
    const end = newline === -1 ? contents.length : newline;
    const next = newline === -1 ? end : end + 1;
    const value = parseJsonLine(contents.subarray(offset, end));
    const line = records.length + 1;
    if (isObject(value)) {
      for (const hash of ["promptHash", "notesHash"] as const) {
        if (hash in value && value[hash] !== hashes[hash]) {
          throw new CliError(`runs.jsonl line ${line} has a different ${hash}`);
        }
      }
      if (isEvalRecord(value)) {
        records.push(value);
        offset = next;
        needsNewline = newline === -1;
        continue;
      }
    }
    if (next === contents.length) return { exists: true, records, brokenTailAt: offset, needsNewline: false };
    throw new CliError(`Invalid runs.jsonl record on line ${line}`);
  }
  return { exists: true, records, brokenTailAt: null, needsNewline };
}

type RunIdentity = Pick<EvalRun, "model" | "noteId" | "run">;

export function runKey({ model, noteId, run }: RunIdentity): string {
  return JSON.stringify([model, noteId, run]);
}

export function latestRecords(records: readonly EvalRecord[]): Map<string, EvalRecord> {
  return new Map(records.map((record) => [runKey(record), record]));
}

export function hasCompleteRuns(latest: ReadonlyMap<string, RunIdentity>, noteIds: ReadonlySet<string>) {
  const byModel = Map.groupBy(latest.values(), ({ model }) => model);
  let maxRun = 0;
  for (const { run } of latest.values()) maxRun = Math.max(maxRun, run);
  return (
    maxRun > 0 &&
    [...byModel.values()].every((records) => {
      const byNote = Map.groupBy(records, ({ noteId }) => noteId);
      // The latest records have unique positive run numbers, each at most maxRun.
      return (
        byNote.size === noteIds.size &&
        [...byNote].every(([id, runs]) => noteIds.has(id) && runs.length === maxRun)
      );
    })
  );
}

export function journalAppender(file: FileHandle, needsNewline: boolean) {
  let writes = Promise.resolve();
  return (record: EvalRecord) => {
    writes = writes.then(async () => {
      await file.appendFile(`${needsNewline ? "\n" : ""}${JSON.stringify(record)}\n`, "utf8");
      needsNewline = false;
      await file.sync();
    });
    return writes;
  };
}
