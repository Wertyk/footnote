import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Правки аудита M5: M5-07 (версия правил, хеши промпта и заметок), M5-08 (полнота прогонов), M5-16 (сверка root,
// sourceHash и отчёта байт в байт).
const published = fileURLToPath(new URL("../../../docs/eval/2026-12-01", import.meta.url));
const before = { args: process.argv, exit: process.exitCode };
let scratch: string;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("OLLAMA_API_KEY", undefined);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  process.exitCode = undefined;
  scratch = await mkdtemp(join(tmpdir(), "footnote-eval-verify-m5-"));
});

afterEach(async () => {
  process.argv = before.args;
  process.exitCode = before.exit;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

async function run(...args: string[]) {
  vi.resetModules();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log.mockClear();
  stderr.mockClear();
  process.argv = [process.execPath, "footnote", ...args];
  await import("../src/index.ts");
  return {
    lines: log.mock.calls.map(([line]): Record<string, unknown> => JSON.parse(String(line))),
    errors: stderr.mock.calls.map(([line]) => String(line)),
  };
}

async function copy() {
  const dir = join(scratch, "eval");
  await cp(published, dir, { recursive: true });
  return dir;
}

async function editManifest(dir: string, edit: (manifest: Record<string, unknown>) => void) {
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  edit(manifest);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function editRecords(dir: string, edit: (record: Record<string, unknown>, index: number) => void) {
  const path = join(dir, "runs.jsonl");
  const lines = (await readFile(path, "utf8")).trimEnd().split("\n");
  const changed = lines.map((line, index) => {
    const record = JSON.parse(line);
    edit(record, index);
    return JSON.stringify(record);
  });
  await writeFile(path, `${changed.join("\n")}\n`);
}

describe("eval verify: что ещё удостоверяет зелёный ответ", () => {
  it("опубликованный журнал: прогоны полные (runs complete)", async () => {
    const { lines } = await run("eval", "verify", published);
    expect(lines[0]).toMatchObject({ ok: true, runs: "complete" });
  });

  it("M5-07: другая версия правил в manifest.json — ошибка", async () => {
    const dir = await copy();
    await editManifest(dir, (manifest) => {
      manifest.rulesVersion = 999;
    });
    const { errors } = await run("eval", "verify", dir);
    expect(errors.join(" ")).toMatch(/rulesVersion/);
    expect(process.exitCode).toBe(1);
  });

  it("M5-07: promptHash не совпадает с промптом аналитика в коде — ошибка, даже если журнал согласован", async () => {
    const dir = await copy();
    const fake = `0x${"11".repeat(32)}`;
    await editManifest(dir, (manifest) => {
      manifest.promptHash = fake;
    });
    await editRecords(dir, (record) => {
      record.promptHash = fake;
    });
    const { errors } = await run("eval", "verify", dir);
    expect(errors.join(" ")).toMatch(/promptHash/);
    expect(process.exitCode).toBe(1);
  });

  it("M5-07: notesHash не совпадает с файлом заметок — ошибка", async () => {
    const notes = join(scratch, "notes.json");
    const original = await readFile(new URL("../../../vectors/eval/notes.json", import.meta.url), "utf8");
    await writeFile(notes, `${original.trimEnd()} \n`);
    const { errors } = await run("eval", "verify", published, "--notes", notes);
    expect(errors.join(" ")).toMatch(/notesHash/);
    expect(process.exitCode).toBe(1);
  });

  it("M5-08: перенумерованный прогон (1 → 4) — runs incomplete, ok false", async () => {
    const dir = await copy();
    await editRecords(dir, (record, index) => {
      if (index === 0) record.run = 4;
    });
    const { lines } = await run("eval", "verify", dir);
    expect(lines[0]).toMatchObject({ ok: false, runs: "incomplete" });
    expect(process.exitCode).toBe(1);
  });

  it("M5-16: root или sourceHash одного отчёта в manifest.json изменён — ошибка с accession", async () => {
    for (const field of ["root", "sourceHash"] as const) {
      const dir = await copy();
      await editManifest(dir, (manifest) => {
        const filings = manifest.filings as Record<string, Record<string, string>>;
        const nvda = filings["1045810"] as Record<string, string>;
        nvda[field] = `0x${"22".repeat(32)}`;
      });
      const { errors } = await run("eval", "verify", dir);
      expect(errors.join(" ")).toContain("0001045810-26-000075");
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("M5-16: лишний перевод строки в report.md — report different", async () => {
    const dir = await copy();
    await writeFile(join(dir, "report.md"), `${await readFile(join(dir, "report.md"), "utf8")}\n`);
    const { lines } = await run("eval", "verify", dir);
    expect(lines[0]).toMatchObject({ ok: false, report: "different" });
  });
});
