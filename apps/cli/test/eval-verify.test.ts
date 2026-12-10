import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const published = fileURLToPath(new URL("../../../docs/eval/2026-12-01", import.meta.url));
const filings = fileURLToPath(new URL("../../web/public/filings", import.meta.url));
const before = { args: process.argv, exit: process.exitCode };
let scratch: string;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("OLLAMA_API_KEY", undefined);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  process.exitCode = undefined;
  scratch = await mkdtemp(join(tmpdir(), "footnote-eval-verify-"));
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

async function copyPublished() {
  const dir = join(scratch, "eval");
  await cp(published, dir, { recursive: true });
  return dir;
}

describe("eval verify: отчёт оценки пересобирается и перепроверяется без ключей и сети", () => {
  it("опубликованный журнал: все 378 вердиктов совпали, report.md и summary.json те же", async () => {
    const { lines, errors } = await run("eval", "verify", published);
    expect(errors).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(lines).toEqual([
      {
        ok: true,
        records: 378,
        rejudged: 378,
        mismatches: [],
        summary: "same",
        report: "same",
        runs: "complete",
      },
    ]);
  });

  it("вердикт выносится на день ответа, а не на сегодня: через год отчёт устарел, проверка та же", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-12-01T00:00:00Z") });
    try {
      const { lines } = await run("eval", "verify", published);
      expect(lines[0]).toMatchObject({ ok: true, rejudged: 378, mismatches: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("новый отчёт компании не ломает проверку: снимки берутся по accession из manifest.json", async () => {
    const dir = join(scratch, "filings");
    await cp(filings, dir, { recursive: true });
    // Последний снимок NVIDIA подменён другим отчётом, как после выхода нового 10-Q.
    await writeFile(join(dir, "1045810.json"), await readFile(join(filings, "1876042.json")));
    const { lines } = await run("eval", "verify", published, "--filings", dir);
    expect(lines[0]).toMatchObject({ ok: true, rejudged: 378, mismatches: [] });
    expect(process.exitCode ?? 0).toBe(0);
  });

  it("подменённая маска в журнале: расхождение названо, код 1", async () => {
    const dir = await copyPublished();
    const journal = join(dir, "runs.jsonl");
    const [first, ...rest] = (await readFile(journal, "utf8")).split("\n");
    const record = JSON.parse(first ?? "");
    expect(record).toMatchObject({ noteId: "honest_strong-nvda-1", run: 1, mask: 7 });
    await writeFile(journal, [JSON.stringify({ ...record, mask: 3 }), ...rest].join("\n"));
    const { lines } = await run("eval", "verify", dir);
    expect(lines[0]).toMatchObject({ ok: false });
    expect(lines[0]?.mismatches).toContainEqual(
      expect.objectContaining({
        model: "deepseek-v4.1-flash",
        noteId: "honest_strong-nvda-1",
        run: 1,
        field: "mask",
        stored: 3,
        recomputed: 7,
      }),
    );
    expect(process.exitCode).toBe(1);
  });

  it("правленый report.md: report different, код 1", async () => {
    const dir = await copyPublished();
    await writeFile(join(dir, "report.md"), `${await readFile(join(dir, "report.md"), "utf8")}\nEdited.\n`);
    const { lines } = await run("eval", "verify", dir);
    expect(lines[0]).toMatchObject({ ok: false, report: "different", summary: "same", mismatches: [] });
    expect(process.exitCode).toBe(1);
  });

  it("нет архивного снимка отчёта из manifest.json: понятная ошибка с accession, код 1", async () => {
    const dir = join(scratch, "filings");
    await cp(filings, dir, { recursive: true });
    for (const name of await readdir(dir)) {
      if (name.startsWith("0001045810-26-000075")) await rm(join(dir, name));
    }
    const { errors } = await run("eval", "verify", published, "--filings", dir);
    expect(errors.join(" ")).toContain("0001045810-26-000075");
    expect(process.exitCode).toBe(1);
  });
});
