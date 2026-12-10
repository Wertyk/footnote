import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { address: string; functionName: string; args?: readonly unknown[]; blockNumber?: bigint };
const mocks = vi.hoisted(() => ({
  read: vi.fn<(call: Call) => Promise<unknown>>(),
  reader: vi.fn(),
}));
vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createReadClient: mocks.reader,
}));

const multicall3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const zero = `0x${"00".repeat(32)}`;
const accession = `0x${Buffer.from("0001876042-26-000311").toString("hex").padEnd(64, "0")}`;
const player = "0x00000000000000000000000000000000000000ab";
// Та же раскладка попыток, что в apps/web/test/unit/statistics.test.ts: CLI обязан дать те же числа, что /stats.
const row = {
  player,
  cik: 1876042n,
  status: 2,
  committedAt: 1_796_000_000,
  commitment: zero,
  decision: 1,
  direct: false,
  mask: 3,
  reason: 11,
  actualBps: 62678n,
  accession,
  version: 3,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
};
const rows = [
  row,
  { ...row, player: BASE_SEPOLIA.ownWallets[0] },
  { ...row, version: 4 },
  { ...row, player: "0x0000000000000000000000000000000000000002", status: 1 },
  { ...row, player: "0x0000000000000000000000000000000000000003", status: 3 },
  { ...row, player: "0x0000000000000000000000000000000000000004", direct: true },
];
const emptyFiling = {
  cik: 0n,
  accession: zero,
  form: 0,
  periodEndDay: 0,
  filedDay: 0,
  version: 0,
  root: zero,
  sourceHash: zero,
};
const before = { args: process.argv, exit: process.exitCode };

function chain() {
  mocks.read.mockImplementation(async ({ address, functionName, args }) => {
    const to = address.toLowerCase();
    if (to === multicall3.toLowerCase() && functionName === "getBlockNumber") return 50n;
    if (to === BASE_SEPOLIA.arena.toLowerCase()) {
      if (functionName === "attemptCount") return BigInt(rows.length);
      if (functionName === "attemptsRange") return rows;
      if (functionName === "mandateProven") return args?.[1] === 3;
    }
    if (to === BASE_SEPOLIA.factRegistry.toLowerCase() && functionName === "filingAt") return emptyFiling;
    if (to === BASE_SEPOLIA.playerRegistry.toLowerCase()) {
      if (functionName === "verifiedCount") return 4n;
      if (functionName === "isVerified") return String(args?.[0]).toLowerCase() === player;
    }
    throw new Error(`unexpected read ${functionName} at ${address}`);
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.reader.mockImplementation(() => ({ readContract: mocks.read, getChainId: async () => 84532 }));
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", undefined);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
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

const expected = (block: string) => ({
  block,
  registrations: "4",
  stats: expect.objectContaining({
    players: 1,
    verifiedPlayers: 1,
    excluded: 1,
    outcomes: expect.objectContaining({ rightWrongEvidence: 1, unproven: 1, pending: 1, void: 1, direct: 1 }),
  }),
});

describe("stats: пересчёт /stats одной командой", () => {
  it("без аргументов: последний блок, затем все чтения в нём, числа как на /stats", async () => {
    chain();
    const { lines, errors } = await run("stats");
    expect(errors).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(lines).toEqual([expected("50")]);
    const calls = mocks.read.mock.calls.map(([call]) => call);
    expect(calls[0]?.functionName).toBe("getBlockNumber");
    const pinned = calls.slice(1);
    expect(pinned.length).toBeGreaterThan(0);
    for (const call of pinned) expect(call.blockNumber).toBe(50n);
    expect(mocks.reader).toHaveBeenCalledWith(
      expect.objectContaining({ rpcUrl: BASE_SEPOLIA.publicRpcUrls }),
    );
  });

  it("--block N: номер блока не запрашивается, все чтения в блоке N", async () => {
    chain();
    const { lines } = await run("stats", "--block", "50");
    expect(lines).toEqual([expected("50")]);
    const calls = mocks.read.mock.calls.map(([call]) => call);
    expect(calls.some(({ functionName }) => functionName === "getBlockNumber")).toBe(false);
    for (const call of calls) expect(call.blockNumber).toBe(50n);
  });

  it("неверный блок или лишний аргумент: ошибка до сети", async () => {
    for (const args of [
      ["stats", "--block", "abc"],
      ["stats", "--block", "-1"],
      ["stats", "--block"],
      ["stats", "extra"],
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
