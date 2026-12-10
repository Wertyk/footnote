import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalystRun } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { COMPANIES } from "@footnote/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentJournal, lockAgentJournal } from "../src/agent-journal.ts";

type Call = { address: string; functionName: string; args: readonly unknown[] };
const mocks = vi.hoisted(() => ({
  read: vi.fn<(call: Call) => Promise<unknown>>(),
  send: vi.fn<(call: Call) => Promise<`0x${string}`>>(),
  sender: vi.fn(() => ({ readContract: mocks.read, getChainId: async () => 84532, send: mocks.send })),
  sepolia: vi.fn(() => ({ readContract: mocks.read, getChainId: async () => 84532 })),
  mainnet: vi.fn(() => ({ readContract: mocks.read, getChainId: async () => 8453 })),
}));

vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createContractSender: mocks.sender,
  createReadClient: mocks.sepolia,
  createBaseMainnetReadClient: mocks.mainnet,
}));

const before = { args: process.argv, exit: process.exitCode };
const vault = "0x2222222222222222222222222222222222222222";
const mirror = "0x3333333333333333333333333333333333333333";
const empty = "0x0000000000000000000000000000000000000000";
const nvdaFeed = "0x04689a41629776563E6822F76f2e57D148d28513";
const rpc = "https://rpc.invalid/publisher-token";
const vaultReads: Record<string, unknown> = {
  isReplay: false,
  registry: BASE_SEPOLIA.factRegistry,
  gate: BASE_SEPOLIA.thesisGate,
  prices: mirror,
};
let directory: string;
let journal: string;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", rpc);
  vi.stubEnv("BASE_MAINNET_RPC_URL", undefined);
  vi.stubEnv("FOOTNOTE_VAULT_ADDRESS", vault);
  vi.stubEnv("PRICE_MIRROR_ADDRESS", undefined);
  vi.stubEnv("PUBLISHER_PRIVATE_KEY", "publisher-placeholder");
  vi.stubEnv("SEC_USER_AGENT", "Footnote tests test@example.test");
  vi.stubEnv("OLLAMA_API_KEY", "ollama-placeholder");
  vi.stubEnv("OLLAMA_MODEL", "fake");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  process.exitCode = undefined;
  directory = await mkdtemp(join(tmpdir(), "footnote-agent-"));
  journal = join(directory, "decisions.jsonl");
  mocks.send.mockResolvedValue("0xabc");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.argv = before.args;
  process.exitCode = before.exit;
  await rm(directory, { recursive: true, force: true });
});

async function run(...args: string[]) {
  vi.resetModules();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log.mockClear();
  stderr.mockClear();
  process.argv = [process.execPath, "footnote", ...args];
  await import("../src/index.ts");
  expect(stderr).not.toHaveBeenCalled();
  return log.mock.calls.map(([line]): unknown => JSON.parse(String(line)));
}

async function expectRefusal(message: string, ...args: string[]) {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  stderr.mockClear();
  process.argv = [process.execPath, "footnote", "agent", ...args];
  await import("../src/index.ts");
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(message));
  expect(process.exitCode).toBe(1);
  expect(mocks.send).not.toHaveBeenCalled();
}

describe("agent CLI", () => {
  it("emits one line per default company, in directory order", async () => {
    const { BASE_MAINNET_FEEDS } = await import("@footnote/contracts-abi");
    const feeds = new Map(Object.entries(BASE_MAINNET_FEEDS).map(([cik, { feed }]) => [BigInt(cik), feed]));
    mocks.read.mockImplementation(async ({ functionName, args }) => {
      if (functionName === "tokenOf") return empty;
      if (functionName === "feedOf" && typeof args[0] === "bigint") return feeds.get(args[0]);
      return vaultReads[functionName];
    });
    expect(await run("agent", "tick", "--journal", journal)).toEqual(
      COMPANIES.map(({ cik }) => ({ cik, action: "SKIPPED", reason: "NOT_LISTED" })),
    );
    expect(mocks.sender).toHaveBeenCalledWith({ rpcUrl: rpc, privateKey: "publisher-placeholder" });
  });

  it("skips companies that are not listed before checking their feeds", async () => {
    mocks.read.mockImplementation(async ({ functionName, args }) => {
      if (functionName === "tokenOf") return args[0] === 1045810n ? vault : empty;
      if (functionName === "feedOf") return args[0] === 1045810n ? vault : empty;
      return vaultReads[functionName];
    });
    const rows = await run("agent", "tick", "AAPL", "NVDA", "--journal", journal);
    expect(rows).toEqual([
      { cik: 320193, action: "SKIPPED", reason: "NOT_LISTED" },
      expect.objectContaining({ cik: 1045810, action: "ERROR" }),
    ]);
  });

  it("finishes the current watch company when interrupted", async () => {
    mocks.read.mockImplementation(async ({ functionName }) => {
      if (functionName === "feedOf") return nvdaFeed;
      if (functionName === "tokenOf") {
        expect(await readFile(`${journal}.lock`, "utf8")).toContain(String(process.pid));
        process.emit("SIGINT");
        return empty;
      }
      return vaultReads[functionName];
    });
    expect(await run("agent", "watch", "60", "NVDA", "AAPL", "--journal", journal)).toEqual([
      { cik: 1045810, action: "SKIPPED", reason: "NOT_LISTED" },
    ]);
    await expect(stat(`${journal}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists once and sets the feed before listing", async () => {
    let feed = empty;
    let token = empty;
    mocks.read.mockImplementation(async ({ functionName }) => {
      if (functionName === "feedOf") return feed;
      if (functionName === "tokenOf") return token;
      if (functionName === "description") return "Coinbase NVDA";
      if (functionName === "decimals") return 8;
      if (functionName === "latestRoundData") return [7n, 12n, 95n, 100n, 7n];
      return vaultReads[functionName];
    });
    mocks.send.mockImplementation(async ({ functionName }) => {
      if (functionName === "setFeed") {
        expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ functionName: "latestRoundData" }));
        feed = nvdaFeed;
      }
      if (functionName === "list") token = vault;
      return "0xabc";
    });
    await run("agent", "list", "nvda");
    await run("agent", "list", "NVDA");
    expect(mocks.send.mock.calls.map(([call]) => [call.functionName, call.args])).toEqual([
      ["setFeed", [1045810n, nvdaFeed]],
      ["list", [1045810n, "NVDA"]],
    ]);
    expect(mocks.send.mock.calls[0]?.[0].address).toBe(mirror);
  });

  it("does not list when the mainnet feed metadata is wrong", async () => {
    mocks.read.mockImplementation(async ({ functionName }) => {
      if (functionName === "feedOf") return empty;
      if (functionName === "description") return "Coinbase AAPL";
      if (functionName === "decimals") return 8;
      return vaultReads[functionName];
    });
    expect(await run("agent", "list", "NVDA")).toEqual([expect.objectContaining({ action: "ERROR" })]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([
    ["tick", ["NVDA"], "isReplay", true],
    ["watch", ["60", "NVDA"], "registry", vault],
    ["list", ["NVDA"], "gate", vault],
    ["verify-price", ["NVDA"], "registry", vault],
  ] as const)("refuses agent %s on a mismatched vault", async (command, args, wrong, value) => {
    mocks.read.mockImplementation(async ({ functionName }) =>
      functionName === wrong ? value : vaultReads[functionName],
    );
    const commandArgs = command === "tick" || command === "watch" ? [...args, "--journal", journal] : args;
    await expectRefusal("Live vault", command, ...commandArgs);
    await expect(stat(`${journal}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks the mirror feed before running the company tick", async () => {
    mocks.read.mockImplementation(async ({ functionName }) =>
      functionName === "feedOf" || functionName === "tokenOf" ? vault : vaultReads[functionName],
    );
    expect(await run("agent", "tick", "NVDA", "--journal", journal)).toEqual([
      expect.objectContaining({ action: "ERROR", error: expect.stringContaining("feed") }),
    ]);
    expect(mocks.read).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: "openPositionOf" }));
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("reports a live journal lock before reading a corrupt journal", async () => {
    mocks.read.mockImplementation(async ({ functionName }) => vaultReads[functionName]);
    await writeFile(journal, "bad\n");
    await writeFile(`${journal}.lock`, `${process.pid}\n`);
    await expectRefusal(`${journal}.lock`, "tick", "NVDA", "--journal", journal);
    expect(await readFile(`${journal}.lock`, "utf8")).toBe(`${process.pid}\n`);
  });

  it("recovers a dead journal lock and releases the replacement on tick completion", async () => {
    const deadPid = 2_147_483_647;
    await writeFile(`${journal}.lock`, `${deadPid}\n`);
    mocks.read.mockImplementation(async ({ functionName }) => {
      if (functionName === "feedOf") return nvdaFeed;
      if (functionName === "tokenOf") {
        expect(await readFile(`${journal}.lock`, "utf8")).toContain(String(process.pid));
        process.emit("SIGINT");
        return empty;
      }
      return vaultReads[functionName];
    });
    expect(await run("agent", "tick", "NVDA", "--journal", journal)).toEqual([
      { cik: 1045810, action: "SKIPPED", reason: "NOT_LISTED" },
    ]);
    await expect(stat(`${journal}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses to watch more often than once a minute", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.argv = [process.execPath, "footnote", "agent", "watch", "59", "NVDA"];
    await import("../src/index.ts");
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("60 seconds"));
    expect(process.exitCode).not.toBe(0);
    expect(mocks.sender).not.toHaveBeenCalled();
    stderr.mockClear();
  });

  it("never lists over a foreign feed", async () => {
    mocks.read.mockImplementation(async ({ functionName }) =>
      functionName === "feedOf" ? vault : vaultReads[functionName],
    );
    expect(await run("agent", "list", "NVDA")).toEqual([
      expect.objectContaining({ ok: false, reason: "FEED_MISMATCH" }),
    ]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("verifies the historical mainnet round and fails on a different price or time", async () => {
    vi.stubEnv("PUBLISHER_PRIVATE_KEY", undefined);
    let answer = 12n;
    let updatedAt = 100n;
    mocks.read.mockImplementation(async ({ functionName, args }) => {
      if (functionName === "feedOf") return nvdaFeed;
      if (functionName === "roundOf") return { roundId: 7n, updatedAt: 100, mirroredAt: 101, answer: 12n };
      if (functionName === "description") return "Coinbase NVDA";
      if (functionName === "decimals") return 8;
      if (functionName === "getRoundData" && args[0] === 7n) return [7n, answer, 95n, updatedAt, 7n];
      return vaultReads[functionName];
    });
    expect(await run("agent", "verify-price", "NVDA")).toEqual([expect.objectContaining({ ok: true })]);
    updatedAt = 101n;
    expect(await run("agent", "verify-price", "NVDA")).toEqual([
      expect.objectContaining({ ok: false, reason: "ROUND_MISMATCH" }),
    ]);
    updatedAt = 100n;
    answer = 13n;
    expect(await run("agent", "verify-price", "NVDA")).toEqual([expect.objectContaining({ ok: false })]);
    expect(process.exitCode).toBe(1);
    expect(mocks.sender).not.toHaveBeenCalled();
    expect(mocks.mainnet).toHaveBeenCalledWith("https://base-rpc.publicnode.com");
  });
});

it("truncates the incomplete journal tail on open and appends to the same file", async () => {
  const run: AnalystRun = {
    answer: { decision: "PASS", reason: "Weak" },
    modelId: "m",
    promptId: "p",
    transcript: "pass",
  };
  const first = `${JSON.stringify({ key: "first", run })}\n`;
  await writeFile(journal, first + JSON.stringify({ key: "unterminated", run }));
  const inode = (await stat(journal)).ino;
  const store = await createAgentJournal(journal);
  expect(await readFile(journal, "utf8")).toBe(first);
  expect(await store.judged("unterminated")).toBeNull();
  expect(await store.judged("first")).toEqual(run);
  await store.remember("second", run);
  expect((await stat(journal)).ino).toBe(inode);
  const records = (await readFile(journal, "utf8")).trimEnd().split("\n");
  expect(records.map((record): unknown => JSON.parse(record))).toEqual([
    { key: "first", run },
    { key: "second", run },
  ]);
});

it("rejects a corrupt newline-terminated journal record even at the end", async () => {
  const row = {
    key: "first",
    run: { answer: { decision: "PASS", reason: "" }, modelId: "", promptId: "", transcript: "" },
  };
  await writeFile(journal, `${JSON.stringify(row)}\n{"key":\n`);
  await expect(createAgentJournal(journal)).rejects.toThrow("line 2");
});

it("grants only one lock when two callers try to recover the same dead owner", async () => {
  await writeFile(`${journal}.lock`, "2147483647\n");
  const attempts = await Promise.allSettled([lockAgentJournal(journal), lockAgentJournal(journal)]);
  const owners = attempts.filter((result) => result.status === "fulfilled");
  try {
    expect(owners).toHaveLength(1);
    expect(attempts.find((result) => result.status === "rejected")).toMatchObject({
      reason: expect.objectContaining({ message: expect.stringContaining(`${journal}.lock`) }),
    });
  } finally {
    await Promise.all(owners.map(({ value: release }) => release()));
  }
});

it("keeps a lock whose owner cannot be read and names the file", async () => {
  await writeFile(`${journal}.lock`, "");
  await expect(lockAgentJournal(journal)).rejects.toThrow(`${journal}.lock`);
  expect(await readFile(`${journal}.lock`, "utf8")).toBe("");
});

it("keeps the first decision for a key, on disk and in memory", async () => {
  const decision = (reason: string): AnalystRun => ({
    answer: { decision: "PASS", reason },
    modelId: "m",
    promptId: "p",
    transcript: reason,
  });
  const row = (reason: string) => `${JSON.stringify({ key: "same", run: decision(reason) })}\n`;
  await writeFile(journal, row("first") + row("second"));
  const store = await createAgentJournal(journal);
  expect(await store.judged("same")).toEqual(decision("first"));
  await store.remember("same", decision("third"));
  expect(await store.judged("same")).toEqual(decision("first"));
  expect(await readFile(journal, "utf8")).toBe(row("first") + row("second"));
});
