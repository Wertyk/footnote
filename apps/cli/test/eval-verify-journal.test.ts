import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runEvalCommand } from "../src/eval.ts";
import { type EvalRecord, readJournal } from "../src/eval-journal.ts";
import { evalReports } from "../src/eval-report.ts";

const published = fileURLToPath(new URL("../../../docs/eval/2026-12-01", import.meta.url));
const filings = fileURLToPath(new URL("../../web/public/filings", import.meta.url));
const accession = "0001045810-26-000075";
let dir: string;
let archiveDir: string;
let journal: string;
let first: EvalRecord;

beforeEach(async () => {
  vi.stubEnv("OLLAMA_API_KEY", undefined);
  dir = await mkdtemp(join(tmpdir(), "footnote-eval-verify-journal-"));
  archiveDir = join(dir, "filings");
  journal = join(dir, "runs.jsonl");
  await mkdir(archiveDir);
  const manifest: { promptHash: string; notesHash: string; filings: Record<string, unknown> } = JSON.parse(
    await readFile(join(published, "manifest.json"), "utf8"),
  );
  const publishedJournal = await readJournal(join(published, "runs.jsonl"), manifest);
  const record = publishedJournal.records[0];
  if (!record) throw new Error("Missing evaluation fixture");
  first = record;
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({ ...manifest, filings: { [first.cik]: manifest.filings[first.cik] } }),
  );
  await copyFile(join(filings, "0001876042-26-000311-v1.json"), join(archiveDir, `${accession}-v1.json`));
  await copyFile(join(filings, `${accession}-v1.json`), join(archiveDir, `${accession}-v2.json`));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function saveEval(records: EvalRecord[]) {
  const { summary, report } = evalReports(records);
  const contents = records.map((record) => `${JSON.stringify(record)}\n`).join("");
  await writeFile(journal, contents);
  await writeFile(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(dir, "report.md"), report);
  return contents;
}

it("rejudges latest attempts only, checking the mandate for unavailable runs on their UTC day", async () => {
  const unavailable: EvalRecord = {
    ...first,
    noteId: "unavailable",
    timestamp: "2027-01-03T00:15:00+01:00",
    status: "UNAVAILABLE",
    decision: null,
    mandateMet: true,
    outcome: null,
    mask: null,
    reason: null,
    growthPct: null,
    currentValue: null,
    priorValue: null,
    modelReason: null,
  };
  const contents = await saveEval([{ ...first, mask: 3 }, first, unavailable]);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  // Журнал из двух заметок неполон относительно notes.json (M5-08), но вердикты и отчёты совпадают.
  expect(await runEvalCommand(["verify", dir, "--filings", archiveDir])).toBe(1);
  expect(log.mock.calls).toHaveLength(1);
  expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
    ok: false,
    records: 3,
    rejudged: 2,
    mismatches: [],
    summary: "same",
    report: "same",
    runs: "incomplete",
  });
  expect(await readFile(journal, "utf8")).toBe(contents);

  await saveEval([{ ...unavailable, mandateMet: false }]);
  log.mockClear();
  expect(await runEvalCommand(["verify", dir, "--filings", archiveDir])).toBe(1);
  expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
    mismatches: [{ noteId: unavailable.noteId, field: "mandateMet", stored: false, recomputed: true }],
  });
});

it("rejects a damaged final line without truncating the journal", async () => {
  const contents = `${await saveEval([first])}{`;
  await writeFile(journal, contents);
  await expect(runEvalCommand(["verify", dir, "--filings", archiveDir])).rejects.toThrow(
    /damaged final line/,
  );
  expect(await readFile(journal, "utf8")).toBe(contents);
});
