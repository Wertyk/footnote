import { readFile } from "node:fs/promises";
import { buildFilingRoot } from "@footnote/application";
import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { createMerkleTreeBuilder, createSnapshotSource } from "@footnote/infrastructure";
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { address: string; functionName: string; args: readonly unknown[] };
const player = "0x7777777777777777777777777777777777777777";
const mocks = vi.hoisted(() => ({
  read: vi.fn<(call: Call) => Promise<unknown>>(),
  send: vi.fn<(call: Call) => Promise<`0x${string}`>>(),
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
const snapshot: unknown = JSON.parse(snapshotText);
const built = await buildFilingRoot(
  { source: createSnapshotSource({ load: async () => snapshot }), trees: createMerkleTreeBuilder() },
  cik,
);
const bytes32 = (text: string) => `0x${Buffer.from(text).toString("hex").padEnd(64, "0")}`;
const latest = (root: string = built.tree.root) => ({
  cik: BigInt(cik),
  accession: bytes32(accession),
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
  version: 1,
  root,
  sourceHash: built.sourceHash,
});
const tx = `0x${"ab".repeat(32)}` as const;
const before = { args: process.argv, exit: process.exitCode };

function chain({ root }: { root?: string } = {}) {
  mocks.read.mockImplementation(async ({ address, functionName, args }) => {
    const to = address.toLowerCase();
    if (to === BASE_SEPOLIA.factRegistry.toLowerCase() && functionName === "latest") {
      return args[0] === BigInt(cik) ? latest(root) : latest();
    }
    if (to === BASE_SEPOLIA.thesisGate.toLowerCase() && functionName === "evaluate") return [3, 12, 1691n];
    if (to === BASE_SEPOLIA.arena.toLowerCase() && functionName === "attemptCount") return 31n;
    if (to === BASE_SEPOLIA.arena.toLowerCase() && functionName === "attempt") {
      const id = args[0];
      return {
        player: id === 30n ? player : `0x${"88".repeat(20)}`,
        cik: BigInt(cik),
        committedAt: 1796200000,
        status: 2,
        decision: 1,
        direct: true,
        mask: 3,
        reason: 12,
        actualBps: 1691n,
        accession: bytes32(accession),
        version: 1,
        commitment: `0x${"00".repeat(32)}`,
        modelHash: `0x${"00".repeat(32)}`,
        promptHash: `0x${"00".repeat(32)}`,
        transcriptHash: `0x${"00".repeat(32)}`,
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
    // Квитанция submitDirect: событие Resolved попытки 30 этого игрока (M5-04).
    getTransactionReceipt: async () => ({
      status: "success",
      logs: [
        {
          address: BASE_SEPOLIA.arena,
          topics: encodeEventTopics({ abi: arenaAbi, eventName: "Resolved", args: { id: 30n, player } }),
          data: encodeAbiParameters(parseAbiParameters("uint8, uint8, uint8"), [1, 3, 12]),
        },
      ],
    }),
  }));
  mocks.send.mockResolvedValue(tx);
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", undefined);
  vi.stubEnv("SEC_USER_AGENT", undefined);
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

const gateCalls = () =>
  mocks.read.mock.calls
    .map(([call]) => call)
    .filter(
      ({ address, functionName }) => address === BASE_SEPOLIA.thesisGate && functionName === "evaluate",
    );

describe("gate check", () => {
  it("без ключей и SEC: снимок с сайта сверяется с корнем в сети, затем ThesisGate.evaluate с порогом 5000", async () => {
    chain();
    const { lines, errors } = await run("gate", "check", "crcl", "864888000", "739759000");
    expect(errors).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      ok: true,
      ticker: "CRCL",
      cik,
      accession,
      version: 1,
      mask: 3,
      reason: "BELOW_THRESHOLD",
      actualBps: "1691",
      gate: BASE_SEPOLIA.thesisGate,
    });
    expect(lines[0]?.current).toMatchObject({ tag: "us-gaap:Revenues", value: "864888000" });
    expect(lines[0]?.prior).toMatchObject({ tag: "us-gaap:Revenues", value: "739759000" });
    const [call] = gateCalls();
    expect(call?.args[0]).toBe(BigInt(cik));
    expect(call?.args[2]).toBe(5000n);
    const evidence = call?.args[1] as { current: { value: bigint } } | undefined;
    expect(evidence?.current.value).toBe(864888000n);
    expect(mocks.sender).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.reader).toHaveBeenCalledWith(
      expect.objectContaining({ rpcUrl: BASE_SEPOLIA.publicRpcUrls }),
    );
  });

  it("--growth передаёт процент заявки в доказательство", async () => {
    chain();
    await run("gate", "check", "CRCL", "864888000", "739759000", "--growth", "16.9");
    const evidence = gateCalls()[0]?.args[1] as { hasClaim: boolean; claimedBps: bigint } | undefined;
    expect(evidence?.claimedBps).toBe(1690n);
  });

  it("корень снимка не совпал с сетью: ok false, код 1, Gate не вызывается", async () => {
    chain({ root: `0x${"dd".repeat(32)}` });
    const { lines } = await run("gate", "check", "CRCL", "864888000", "739759000");
    expect(lines).toEqual([{ ok: false, ticker: "CRCL", cik, reason: "ROOT_MISMATCH" }]);
    expect(process.exitCode).toBe(1);
    expect(gateCalls()).toHaveLength(0);
  });

  it("неверный ввод: понятная ошибка и код 1 до сети", async () => {
    for (const args of [
      ["gate", "check", "ZZZZ", "1", "2"],
      ["gate", "check", "CRCL", "abc", "2"],
      ["gate", "check", "CRCL", "1"],
      ["gate", "check", "CRCL", "-5", "2"],
      ["gate", "check", "CRCL", "1e9", "2"],
      ["gate", "check", "CRCL", "0x10", "2"],
      ["gate", "check", "CRCL", "1", "2", "--growth", "1e9"],
    ]) {
      chain();
      const { errors } = await run(...args);
      expect(errors.length).toBeGreaterThan(0);
      expect(process.exitCode).toBe(1);
      expect(mocks.read).not.toHaveBeenCalled();
      process.exitCode = undefined;
      mocks.read.mockClear();
    }
  });
});

describe("gate submit", () => {
  it("отправляет то же доказательство в Arena.submitDirect от ключа игрока и называет номер попытки", async () => {
    chain();
    vi.stubEnv("PLAYER_PRIVATE_KEY", `0x${"11".repeat(32)}`);
    const { lines, errors } = await run("gate", "submit", "CRCL", "864888000", "739759000");
    expect(errors).toEqual([]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const [sent] = mocks.send.mock.calls[0] ?? [];
    expect(sent?.address).toBe(BASE_SEPOLIA.arena);
    expect(sent?.functionName).toBe("submitDirect");
    expect(sent?.args[0]).toBe(BigInt(cik));
    const evidence = sent?.args[1] as { current: { value: bigint } } | undefined;
    expect(evidence?.current.value).toBe(864888000n);
    expect(lines.at(-1)).toMatchObject({
      ok: true,
      ticker: "CRCL",
      tx,
      attempt: "30",
      receipt: `${site}/a/30`,
      mask: 3,
      reason: "BELOW_THRESHOLD",
    });
  });

  it("без PLAYER_PRIVATE_KEY отказ до сети и без транзакции", async () => {
    chain();
    const { errors } = await run("gate", "submit", "CRCL", "864888000", "739759000");
    expect(errors.join(" ")).toMatch(/PLAYER_PRIVATE_KEY/);
    expect(process.exitCode).toBe(1);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
