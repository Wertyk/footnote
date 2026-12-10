import { readFile } from "node:fs/promises";
import { buildFilingRoot } from "@footnote/application";
import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { createMerkleTreeBuilder, createSnapshotSource } from "@footnote/infrastructure";
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Правки аудита M5: M5-02 (точность сумм в ответе), M5-04/05 (номер и вердикт записанной попытки из события
// Resolved), M5-16 (hasClaim при --growth).
type Call = { address: string; functionName: string; args: readonly unknown[] };
const player = "0x7777777777777777777777777777777777777777" as const;
const mocks = vi.hoisted(() => ({
  read: vi.fn<(call: Call) => Promise<unknown>>(),
  send: vi.fn<(call: Call) => Promise<`0x${string}`>>(),
  receipt: vi.fn(),
  sender: vi.fn(),
  reader: vi.fn(),
}));
vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createContractSender: mocks.sender,
  createReadClient: mocks.reader,
}));

const cik = 1876042;
const accession = "0001876042-26-000311";
const site = "https://play.nofootnote.workers.dev";
const snapshotText = await readFile(
  new URL("../../web/public/filings/1876042.json", import.meta.url),
  "utf8",
);
const built = await buildFilingRoot(
  {
    source: createSnapshotSource({ load: async () => JSON.parse(snapshotText) }),
    trees: createMerkleTreeBuilder(),
  },
  cik,
);
const bytes32 = (text: string) => `0x${Buffer.from(text).toString("hex").padEnd(64, "0")}`;
const zero = `0x${"00".repeat(32)}`;
const tx = `0x${"ab".repeat(32)}` as const;
const before = { args: process.argv, exit: process.exitCode };

function resolvedLog(id: bigint, mask: number, reason: number) {
  return {
    address: BASE_SEPOLIA.arena,
    topics: encodeEventTopics({ abi: arenaAbi, eventName: "Resolved", args: { id, player } }),
    data: encodeAbiParameters(parseAbiParameters("uint8, uint8, uint8"), [1, mask, reason]),
  };
}

function chain() {
  mocks.read.mockImplementation(async ({ address, functionName, args }) => {
    const to = address.toLowerCase();
    if (to === BASE_SEPOLIA.factRegistry.toLowerCase() && functionName === "latest") {
      return {
        cik: BigInt(cik),
        accession: bytes32(accession),
        form: 1,
        periodEndDay: 20726,
        filedDay: 20761,
        version: 1,
        root: built.tree.root,
        sourceHash: built.sourceHash,
      };
    }
    if (to === BASE_SEPOLIA.thesisGate.toLowerCase() && functionName === "evaluate") return [3, 12, 1691n];
    if (to === BASE_SEPOLIA.arena.toLowerCase() && functionName === "attempt" && args[0] === 32n) {
      // Пока транзакция ждала включения, вышла версия 2: Arena проверила доказательство заново.
      return {
        player,
        cik: BigInt(cik),
        committedAt: 1796200000,
        status: 2,
        decision: 1,
        direct: true,
        mask: 0,
        reason: 2,
        actualBps: 0n,
        accession: bytes32(accession),
        version: 2,
        commitment: zero,
        modelHash: zero,
        promptHash: zero,
        transcriptHash: zero,
      };
    }
    throw new Error(`unexpected read ${functionName} at ${address}`);
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.reader.mockImplementation(() => ({ readContract: mocks.read, getChainId: async () => 84532 }));
  mocks.sender.mockImplementation(() => ({
    address: player,
    readContract: mocks.read,
    getChainId: async () => 84532,
    send: mocks.send,
    getTransactionReceipt: mocks.receipt,
  }));
  mocks.send.mockResolvedValue(tx);
  mocks.receipt.mockResolvedValue({ status: "success", logs: [resolvedLog(32n, 0, 2)] });
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", undefined);
  vi.stubEnv("PLAYER_PRIVATE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) =>
      String(url) === `${site}/filings/${cik}.json`
        ? new Response(snapshotText, { headers: { "content-type": "application/json" } })
        : Promise.reject(new Error(`Unexpected network request ${String(url)}`)),
    ),
  );
  process.exitCode = undefined;
});

afterEach(() => {
  process.argv = before.args;
  process.exitCode = before.exit;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

const gateEvidence = () =>
  mocks.read.mock.calls.map(([call]) => call).find(({ functionName }) => functionName === "evaluate")
    ?.args[1] as { hasClaim: boolean; claimedBps: bigint } | undefined;

describe("gate check", () => {
  it("M5-02: exact показывает, совпали ли суммы с фактами точно", async () => {
    chain();
    const exact = await run("gate", "check", "CRCL", "864888000", "739759000");
    expect(exact.lines[0]).toMatchObject({ ok: true, exact: { current: true, prior: true } });
    const rounded = await run("gate", "check", "CRCL", "864000000", "739759000");
    expect(rounded.lines[0]).toMatchObject({
      ok: true,
      exact: { current: false, prior: true },
      current: { value: "864888000" },
    });
  });

  it("M5-16: --growth включает hasClaim, без него hasClaim false", async () => {
    chain();
    await run("gate", "check", "CRCL", "864888000", "739759000", "--growth", "16.9");
    expect(gateEvidence()).toMatchObject({ hasClaim: true, claimedBps: 1690n });
    mocks.read.mockClear();
    await run("gate", "check", "CRCL", "864888000", "739759000");
    expect(gateEvidence()?.hasClaim).toBe(false);
  });
});

describe("gate submit", () => {
  it("M5-04/05: номер попытки из события Resolved, вердикт — записанный в Arena, проверка до отправки отдельно", async () => {
    chain();
    vi.stubEnv("PLAYER_PRIVATE_KEY", `0x${"11".repeat(32)}`);
    const { lines, errors } = await run("gate", "submit", "CRCL", "864888000", "739759000");
    expect(errors).toEqual([]);
    expect(mocks.receipt).toHaveBeenCalledWith(tx);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      ok: true,
      ticker: "CRCL",
      tx,
      attempt: "32",
      receipt: `${site}/a/32`,
      mask: 0,
      reason: "STALE_FILING",
      actualBps: "0",
      accession,
      version: 2,
      checked: { mask: 3, reason: "BELOW_THRESHOLD", actualBps: "1691", accession, version: 1 },
    });
    const scanned = mocks.read.mock.calls.some(([{ functionName }]) => functionName === "attemptCount");
    expect(scanned).toBe(false);
  });

  it("в квитанции нет события Resolved от Arena: tx показан, попытка не названа, код 1", async () => {
    chain();
    vi.stubEnv("PLAYER_PRIVATE_KEY", `0x${"11".repeat(32)}`);
    mocks.receipt.mockResolvedValue({
      status: "success",
      logs: [{ ...resolvedLog(33n, 0, 2), address: "0x0000000000000000000000000000000000000001" }],
    });
    const { lines } = await run("gate", "submit", "CRCL", "864888000", "739759000");
    expect(lines.at(-1)).toMatchObject({ ok: false, tx, attempt: null, receipt: null });
    expect(process.exitCode).toBe(1);
  });

  it("квитанция не читается: tx всё равно показан, код 1, повторной отправки нет", async () => {
    chain();
    vi.stubEnv("PLAYER_PRIVATE_KEY", `0x${"11".repeat(32)}`);
    mocks.receipt.mockRejectedValue(new Error("rpc down"));
    const { lines } = await run("gate", "submit", "CRCL", "864888000", "739759000");
    expect(lines.at(-1)).toMatchObject({ ok: false, tx, attempt: null });
    expect(process.exitCode).toBe(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});
