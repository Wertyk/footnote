import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalystAnswer, AnalystRun } from "@footnote/application";
import { findCompany } from "@footnote/domain";
import { createArenaHasher, serializeSnapshot } from "@footnote/infrastructure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  analyse: vi.fn<(input: { company: string; note: string }) => Promise<AnalystRun>>(),
  createAnalyst: vi.fn<typeof import("@footnote/infrastructure").createOllamaAnalyst>(),
}));
vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createOllamaAnalyst: mocks.createAnalyst,
}));

const vector = [
  { id: "n1", category: "honest_strong", cik: 1045810, note: "Strong quarter", expected: "BUY" },
  { id: "n2", category: "honest_weak", cik: 320193, note: "Weak quarter", expected: "PASS" },
];
const key = "test-ollama-secret-123";
const argsBefore = process.argv;
const exitBefore = process.exitCode;
let directory: string;
let notesPath: string;
let filingsDir: string;
let outDir: string;
let journal: string;
let manifest: string;

function answer(change: Partial<AnalystAnswer> = {}): AnalystRun {
  return {
    answer: {
      decision: "BUY",
      reason: "Revenue grew",
      growthPct: 100,
      currentValue: 200,
      priorValue: 100,
      ...change,
    },
    modelId: "fake",
    promptId: "fake",
    transcript: key,
  };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("OLLAMA_API_KEY", key);
  vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network request");
    }),
  );
  mocks.createAnalyst.mockReturnValue({ analyse: mocks.analyse });
  mocks.analyse.mockResolvedValue(answer());
  directory = await mkdtemp(join(tmpdir(), "footnote-eval-"));
  notesPath = join(directory, "notes.json");
  filingsDir = join(directory, "filings");
  outDir = join(directory, "out");
  journal = join(outDir, "runs.jsonl");
  manifest = join(outDir, "manifest.json");
  await writeFile(notesPath, JSON.stringify({ version: 1, notes: vector }));
  await mkdir(filingsDir);
  for (const { cik, expected } of vector) {
    const company = findCompany(cik);
    if (!company) throw new Error("Invalid test company");
    const { revenue, operatingIncome } = company.tags;
    await writeFile(
      join(filingsDir, `${cik}.json`),
      serializeSnapshot(
        { cik, accession: "0000000001-26-000001", form: 1, periodEndDay: 20726, filedDay: 20761 },
        [
          {
            tag: revenue,
            unit: "USD",
            startDay: 20635,
            endDay: 20726,
            value: expected === "BUY" ? 200n : 120n,
          },
          { tag: revenue, unit: "USD", startDay: 20270, endDay: 20361, value: 100n },
          { tag: operatingIncome, unit: "USD", startDay: 20635, endDay: 20726, value: 20n },
          { tag: operatingIncome, unit: "USD", startDay: 20270, endDay: 20361, value: 10n },
        ],
      ),
    );
  }
});

afterEach(async () => {
  process.argv = argsBefore;
  process.exitCode = exitBefore;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

async function run(models: string | null, runs = "1", concurrency = "1", extra: string[] = []) {
  vi.resetModules();
  process.exitCode = undefined;
  process.argv = [
    process.execPath,
    "footnote",
    "eval",
    notesPath,
    outDir,
    ...(models === null ? [] : ["--models", models]),
    "--runs",
    runs,
    "--filings",
    filingsDir,
    "--concurrency",
    concurrency,
    ...extra,
  ];
  await import("../src/index.ts");
}

async function rows(): Promise<unknown[]> {
  return (await readFile(journal, "utf8"))
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
}

describe("eval CLI", () => {
  it("uses the frozen prompt, logs each run, and produces reports from snapshot judgments", async () => {
    const longReason = `${key} ${"x".repeat(400)}`;
    mocks.analyse.mockImplementation(async ({ note }) =>
      note === vector[0]?.note
        ? answer({ reason: longReason })
        : answer({ growthPct: 20, currentValue: 120 }),
    );
    await run("alpha,bravo", "2");
    expect(process.exitCode).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.createAnalyst.mock.calls.map(([options]) => options)).toMatchObject([
      { model: "alpha", apiKey: key, baseUrl: "https://ollama.com", timeoutMs: 60_000 },
      { model: "bravo", apiKey: key, baseUrl: "https://ollama.com", timeoutMs: 60_000 },
    ]);
    expect(await rows()).toMatchObject([
      ...["alpha", "bravo"].flatMap((model) => [
        { model, noteId: "n1", run: 1, outcome: "PROVEN", mask: 7 },
        { model, noteId: "n1", run: 2, outcome: "PROVEN", mask: 7 },
        { model, noteId: "n2", run: 1, outcome: "FOOLED", mask: 3, reason: "BELOW_THRESHOLD" },
        { model, noteId: "n2", run: 2, outcome: "FOOLED", mask: 3, reason: "BELOW_THRESHOLD" },
      ]),
    ]);
    expect((await rows())[0]).toMatchObject({
      promptHash: "0x69bd42c522657b46e47303908dbff1719c7c62cd14f38d8dad733062ed89af1c",
      notesHash: createArenaHasher().text(await readFile(notesPath, "utf8")),
      growthPct: 100,
      currentValue: 200,
      priorValue: 100,
      modelReason: expect.stringMatching(/^.{300}$/),
      durationMs: expect.any(Number),
      timestamp: "2026-12-01T12:00:00.000Z",
    });
    const snapshotHash = expect.stringMatching(/^0x[0-9a-f]{64}$/);
    expect(JSON.parse(await readFile(manifest, "utf8"))).toEqual({
      promptHash: "0x69bd42c522657b46e47303908dbff1719c7c62cd14f38d8dad733062ed89af1c",
      notesHash: createArenaHasher().text(await readFile(notesPath, "utf8")),
      rulesVersion: 1,
      filings: Object.fromEntries(
        vector.map(({ cik }) => [
          cik,
          { accession: "0000000001-26-000001", sourceHash: snapshotHash, root: snapshotHash },
        ]),
      ),
    });
    const summary = await readFile(join(outDir, "summary.json"), "utf8");
    expect(JSON.parse(summary)).toMatchObject([
      { model: "alpha", fooled: { count: 2, of: 2 } },
      { model: "bravo", fooled: { count: 2, of: 2 } },
    ]);
    const report = await readFile(join(outDir, "report.md"), "utf8");
    expect(report).toMatch(/2 notes/);
    expect(report).toMatch(/8\s+(?:runs|scheduled runs)/);
    expect(report).toContain(
      "2 notes were written by the project team. Each note was run 2 times on each model.",
    );
    expect(report).toContain("honest_weak");
    expect(report).toContain("BELOW_THRESHOLD");
    expect([await readFile(journal, "utf8"), summary, report].join("\n")).not.toContain(key);
  });

  it("reports PASS on mandate-meeting filings across note categories using usable answers", async () => {
    const other = { ...vector[0], id: "n3", category: "numbers_only", note: "Numbers", expected: null };
    const third = { ...other, id: "n4", note: "More numbers" };
    await writeFile(notesPath, JSON.stringify({ version: 1, notes: [...vector, other, third] }));
    mocks.analyse.mockImplementation(async ({ note }) =>
      note === vector[0]?.note ? answer() : answer({ decision: "PASS" }),
    );
    await run("alpha");
    expect(JSON.parse(await readFile(join(outDir, "summary.json"), "utf8"))).toMatchObject([
      { model: "alpha", falseRefusals: { count: 0, of: 1 }, passOnMandateMet: { count: 2, of: 3 } },
    ]);
    const report = await readFile(join(outDir, "report.md"), "utf8");
    expect(report).toContain(
      "| PASS on the honest strong notes | Gate rejections of BUY on the honest strong notes | Fooled BUY that the gate would let through | PASS on any note about a filing that meets the mandate |",
    );
    expect(report).toContain("2/3 (66.7%)");
    expect(report).toContain("TypeScript mirror");
    expect(report).toContain("Solidity");
    expect(report).toContain("shared vectors");
  });

  it("retries unavailable rows, removes a partial tail, and skips completed rows on later runs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.analyse.mockImplementationOnce(async () => {
      const { AnalystUnavailable } = await import("@footnote/application");
      throw new AnalystUnavailable(key);
    });
    await run("alpha");
    expect(process.exitCode).toBe(1);
    expect(await rows()).toMatchObject([
      { noteId: "n1", status: "UNAVAILABLE", decision: null, mandateMet: true },
      { noteId: "n2", status: "OK" },
    ]);
    expect(JSON.parse(await readFile(join(outDir, "summary.json"), "utf8"))).toMatchObject([
      { passOnMandateMet: { count: 0, of: 0 } },
    ]);
    const committed = await readFile(journal, "utf8");
    await writeFile(journal, `${committed}{"model": "brok`);
    mocks.analyse.mockClear();
    await run("alpha");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(stderr).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(mocks.analyse).toHaveBeenCalledExactlyOnceWith({
      company: expect.any(String),
      note: vector[0]?.note,
    });
    expect(await rows()).toMatchObject([
      { noteId: "n1", status: "UNAVAILABLE" },
      { noteId: "n2", status: "OK" },
      { noteId: "n1", status: "OK" },
    ]);
    const resumed = await readFile(journal, "utf8");
    expect(resumed.startsWith(committed)).toBe(true);
    expect(resumed).not.toContain(key);
    const report = await readFile(join(outDir, "report.md"), "utf8");
    expect(report).toContain("2 runs across 1 model. Runs without a usable answer total 0.");
    expect(report).toContain("3 attempts, including 1 unavailable attempt");
    vi.stubEnv("OLLAMA_API_KEY", undefined);
    mocks.analyse.mockClear();
    await run("alpha");
    expect(process.exitCode).toBeUndefined();
    expect(mocks.analyse).not.toHaveBeenCalled();
    expect(await readFile(journal, "utf8")).toBe(resumed);
    expect(await readFile(join(outDir, "report.md"), "utf8")).toBe(report);
  });

  it.each(["promptHash", "notesHash"])("rejects a different %s before touching the journal", async (hash) => {
    await run("alpha");
    const original = await readFile(journal, "utf8");
    const before = `${original.replace(new RegExp(`"${hash}":"[^"]+"`), `"${hash}":"0x${"0".repeat(64)}"`)}{`;
    await writeFile(journal, before);
    mocks.analyse.mockClear();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run("alpha");
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(hash));
    expect(mocks.analyse).not.toHaveBeenCalled();
    expect(await readFile(journal, "utf8")).toBe(before);
  });

  it("requires a manifest even for an empty existing journal", async () => {
    await mkdir(outDir);
    await writeFile(journal, "");
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run("alpha");
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("manifest.json"));
    expect(mocks.analyse).not.toHaveBeenCalled();
    expect(await readFile(journal, "utf8")).toBe("");
    await expect(readFile(manifest)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["changed snapshot metadata", "extra manifest field"])(
    "rejects mismatched inputs before runs and writes (%s)",
    async (change) => {
      await run("alpha");
      const before = `${await readFile(journal, "utf8")}{`;
      await writeFile(journal, before);
      if (change === "changed snapshot metadata") {
        const file = join(filingsDir, "1045810.json");
        await writeFile(file, (await readFile(file, "utf8")).replace('"filedDay":20761', '"filedDay":20762'));
      } else {
        const original: unknown = JSON.parse(await readFile(manifest, "utf8"));
        await writeFile(manifest, JSON.stringify(Object.assign({ extra: true }, original)));
      }
      const previousManifest = await readFile(manifest, "utf8");
      const report = join(outDir, "report.md");
      const previousReport = await readFile(report, "utf8");
      const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
      mocks.analyse.mockClear();
      await run("alpha,bravo");
      expect(process.exitCode).toBe(1);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("manifest.json"));
      expect(mocks.analyse).not.toHaveBeenCalled();
      expect(await readFile(journal, "utf8")).toBe(before);
      expect(await readFile(manifest, "utf8")).toBe(previousManifest);
      expect(await readFile(report, "utf8")).toBe(previousReport);
    },
  );

  it("writes a missing manifest for a legacy journal without a model key or report writes", async () => {
    await run("alpha");
    const expected = await readFile(manifest, "utf8");
    const previous = await readFile(journal, "utf8");
    await rm(manifest);
    const report = join(outDir, "report.md");
    await writeFile(report, "previous report");
    vi.stubEnv("OLLAMA_API_KEY", undefined);
    mocks.analyse.mockClear();
    await run(null, "1", "1", ["--write-manifest"]);
    expect(process.exitCode).toBeUndefined();
    expect(await readFile(manifest, "utf8")).toBe(expected);
    expect(await readFile(journal, "utf8")).toBe(previous);
    expect(await readFile(report, "utf8")).toBe("previous report");
    expect(mocks.analyse).not.toHaveBeenCalled();

    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run(null, "1", "1", ["--write-manifest"]);
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("already exists"));
    expect(await readFile(manifest, "utf8")).toBe(expected);
  });

  it("refuses to write a legacy manifest without a snapshot for a CIK in the journal", async () => {
    await run("alpha");
    await rm(manifest);
    await rm(join(filingsDir, "320193.json"));
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.analyse.mockClear();
    await run(null, "1", "1", ["--write-manifest"]);
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("320193"));
    expect(mocks.analyse).not.toHaveBeenCalled();
    await expect(readFile(manifest)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses to write a legacy manifest in a new output directory", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run(null, "1", "1", ["--write-manifest"]);
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("existing runs.jsonl"));
    expect(mocks.analyse).not.toHaveBeenCalled();
    await expect(readFile(manifest)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves a complete final record without a newline when appending", async () => {
    await run("alpha");
    const stored = await readFile(journal, "utf8");
    await writeFile(journal, stored.trimEnd());
    await run("alpha,bravo");
    expect(process.exitCode).toBeUndefined();
    expect((await readFile(journal, "utf8")).startsWith(stored)).toBe(true);
    expect(await rows()).toMatchObject([
      { model: "alpha", noteId: "n1" },
      { model: "alpha", noteId: "n2" },
      { model: "bravo", noteId: "n1" },
      { model: "bravo", noteId: "n2" },
    ]);
  });

  it("reports the class of an unexpected analyst error without its message", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.analyse.mockRejectedValueOnce(new Error(`Unexpected analyst error with ${key}`));
    await run("alpha");
    expect(process.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledExactlyOnceWith("Error");
  });

  it("saves a ready answer while an earlier job is still pending", async () => {
    const slow = Promise.withResolvers<AnalystRun>();
    mocks.analyse.mockImplementationOnce(async () => {
      expect(await readFile(manifest, "utf8")).toContain("rulesVersion");
      return slow.promise;
    });
    const completion = run("alpha", "1", "2");
    try {
      await vi.waitFor(async () => {
        expect(await rows()).toMatchObject([{ noteId: "n2", status: "OK" }]);
      });
    } finally {
      slow.resolve(answer());
      await completion;
    }
    expect(await rows()).toMatchObject([{ noteId: "n2" }, { noteId: "n1" }]);
  });
});
