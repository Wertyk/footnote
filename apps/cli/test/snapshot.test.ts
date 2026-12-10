import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFilingRoot } from "@footnote/application";
import { createEdgarSource, createMerkleTreeBuilder, serializeSnapshot } from "@footnote/infrastructure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { latest } = vi.hoisted(() => ({ latest: vi.fn() }));
vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createBaseSepoliaRegistryReader: () => ({ latest }),
}));

const cik = 1876042;
const fixture = JSON.parse(
  await readFile(new URL("../../../vectors/sec/CRCL.json", import.meta.url), "utf8"),
);
const sec = (url: string): unknown =>
  url.includes("submissions") ? fixture.submissions : fixture.companyfacts;
const built = await buildFilingRoot(
  {
    source: createEdgarSource({ fetchJson: async (url) => sec(url), today: () => 20788 }),
    trees: createMerkleTreeBuilder(),
  },
  cik,
);
const published = { ...built.filing, version: 1, root: built.tree.root, sourceHash: built.sourceHash };
const contents = serializeSnapshot(built.filing, built.facts);
const originalArgs = process.argv;
const originalExitCode = process.exitCode;
let directory: string;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("SEC_USER_AGENT", "Footnote tests test@example.test");
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", "https://rpc.invalid");
  vi.stubEnv("FACT_REGISTRY_ADDRESS", "0x1111111111111111111111111111111111111111");
  process.exitCode = undefined;
  directory = await mkdtemp(join(tmpdir(), "footnote-snapshot-"));
});

afterEach(async () => {
  process.argv = originalArgs;
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

async function run(identifier: string) {
  const fetch = vi.fn(async (url: string) => Response.json(sec(url)));
  vi.stubGlobal("fetch", fetch);
  const stdout = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.argv = [process.execPath, "footnote", "snapshot", identifier, directory];
  await import("../src/index.ts");
  expect(stderr).not.toHaveBeenCalled();
  expect(stdout).toHaveBeenCalledTimes(1);
  const line: unknown = JSON.parse(String(stdout.mock.calls[0]?.[0]));
  return { fetch, line };
}

describe("snapshot CLI", () => {
  it("writes the verified snapshot using one submissions and one companyfacts response", async () => {
    latest.mockResolvedValue({ ...published, version: 2 });
    const { fetch, line } = await run("crcl");
    expect(line).toMatchObject({ ticker: "CRCL", ok: true, version: 2 });
    const archive = `${built.filing.accession}-v2.json`;
    expect((await readdir(directory)).sort()).toEqual([archive, `${cik}.json`]);
    expect(await readFile(join(directory, archive), "utf8")).toBe(contents);
    expect(await readFile(join(directory, `${cik}.json`), "utf8")).toBe(contents);
    await writeFile(join(directory, `${cik}.json`), "new latest snapshot");
    expect(await readFile(join(directory, archive), "utf8")).toBe(contents);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://data.sec.gov/submissions/CIK0001876042.json",
      "https://data.sec.gov/api/xbrl/companyfacts/CIK0001876042.json",
    ]);
  });

  it("updates the CIK snapshot when the archive already contains identical bytes", async () => {
    latest.mockResolvedValue(published);
    const file = join(directory, `${cik}.json`);
    const archive = join(directory, `${built.filing.accession}-v1.json`);
    await writeFile(file, "previous snapshot");
    await writeFile(archive, contents);
    const { line } = await run("crcl");
    expect(line).toMatchObject({ ok: true });
    expect(await readFile(file, "utf8")).toBe(contents);
    expect(await readFile(archive, "utf8")).toBe(contents);
  });

  it("preserves both files if the verified version already has a different archive", async () => {
    latest.mockResolvedValue(published);
    const file = join(directory, `${cik}.json`);
    const archive = `${built.filing.accession}-v1.json`;
    await writeFile(file, "previous snapshot");
    await writeFile(join(directory, archive), "different archived snapshot");
    const { line } = await run("crcl");
    expect(line).toMatchObject({ ok: false, error: expect.stringContaining(archive) });
    expect(process.exitCode).toBe(1);
    expect(await readFile(file, "utf8")).toBe("previous snapshot");
    expect(await readFile(join(directory, archive), "utf8")).toBe("different archived snapshot");
    expect((await readdir(directory)).sort()).toEqual([archive, `${cik}.json`]);
  });

  it("keeps the existing file when the source hash disagrees", async () => {
    latest.mockResolvedValue({ ...published, sourceHash: `0x${"00".repeat(32)}` });
    const file = join(directory, `${cik}.json`);
    await writeFile(file, "previous snapshot");
    const { line } = await run(String(cik));
    expect(line).toMatchObject({ cik, ok: false, reason: "SOURCE_MISMATCH" });
    expect(process.exitCode).toBe(1);
    expect(await readFile(file, "utf8")).toBe("previous snapshot");
    expect(await readdir(directory)).toEqual([`${cik}.json`]);
  });
});
