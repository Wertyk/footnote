import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Call = { functionName: string; args: readonly unknown[] };
const mocks = vi.hoisted(() => ({
  read: vi.fn<(call: Call) => Promise<unknown>>(),
  send: vi.fn<(call: Call) => Promise<`0x${string}`>>(),
  analyst: vi.fn(),
  sender: vi.fn(() => ({ readContract: mocks.read, getChainId: async () => 84532, send: mocks.send })),
}));

vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createContractSender: mocks.sender,
  createReadClient: () => ({ readContract: mocks.read, getChainId: async () => 84532 }),
  createOllamaAnalyst: mocks.analyst,
}));

const first = "0000002488-26-000123";
const second = "0000002488-26-000191";
const firstPeriodEnd = Date.parse("2026-06-30");
const registry = "0x1111111111111111111111111111111111111111";
const gate = "0x2222222222222222222222222222222222222222";
const vault = "0x3333333333333333333333333333333333333333";
const emptyAddress = "0x0000000000000000000000000000000000000000";
const zeroHash = `0x${"00".repeat(32)}`;
const encodeAccession = (accession: string) => `0x${Buffer.from(accession).toString("hex").padEnd(64, "0")}`;
const original = { args: process.argv, exit: process.exitCode };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("REPLAY_REGISTRY_ADDRESS", registry);
  vi.stubEnv("REPLAY_GATE_ADDRESS", gate);
  vi.stubEnv("REPLAY_VAULT_ADDRESS", vault);
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", "https://rpc.invalid/secret");
  vi.stubEnv("PUBLISHER_PRIVATE_KEY", "publisher-placeholder");
  vi.stubEnv("ATTESTOR_PRIVATE_KEY", "attestor-placeholder");
  vi.stubEnv("SEC_USER_AGENT", "Footnote tests test@example.test");
  vi.spyOn(Date, "now").mockReturnValue(firstPeriodEnd + 160 * 86_400_000);
});

afterEach(() => {
  process.argv = original.args;
  process.exitCode = original.exit;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function run(...args: string[]): Promise<unknown> {
  vi.resetModules();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log.mockClear();
  stderr.mockClear();
  process.exitCode = undefined;
  process.argv = [process.execPath, "footnote", "replay", ...args];
  await import("../src/index.ts");
  expect(stderr).not.toHaveBeenCalled();
  expect(process.exitCode).toBeUndefined();
  expect(log).toHaveBeenCalledTimes(1);
  const row: unknown = JSON.parse(String(log.mock.calls[0]?.[0]));
  expect(row).toMatchObject({ replay: true, chainId: 84532, vault, price: "fixed replay price" });
  return row;
}

async function refuse(message: string, ...args: string[]) {
  vi.resetModules();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log.mockClear();
  stderr.mockClear();
  process.argv = [process.execPath, "footnote", "replay", ...args];
  await import("../src/index.ts");
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(message));
  expect(process.exitCode).toBe(1);
  expect(log).not.toHaveBeenCalled();
}

it("publishes, opens, breaks, and reports AMD without repeating completed writes", async () => {
  const quarter = (accn: string, start: string, end: string, val: number) => ({ accn, start, end, val });
  const series = (values: number[]) => ({
    units: {
      USD: [
        quarter(first, "2026-04-01", "2026-06-30", values[0] ?? 0),
        quarter(first, "2025-04-01", "2025-06-30", values[1] ?? 0),
        quarter(second, "2026-07-01", "2026-09-30", values[2] ?? 0),
        quarter(second, "2025-07-01", "2025-09-30", values[3] ?? 0),
      ],
    },
  });
  const fetchSec = vi.fn(async (url: string) =>
    Response.json(
      url.includes("/submissions/")
        ? {
            cik: "0000002488",
            filings: {
              recent: {
                accessionNumber: [second, first],
                form: ["10-Q", "10-Q"],
                reportDate: ["2026-09-30", "2026-06-30"],
                filingDate: ["2026-11-01", "2026-08-01"],
              },
            },
          }
        : {
            cik: 2488,
            facts: {
              "us-gaap": {
                RevenueFromContractWithCustomerExcludingAssessedTax: series([200, 100, 110, 100]),
                OperatingIncomeLoss: series([20, 10, 30, 20]),
              },
            },
          },
    ),
  );
  vi.stubGlobal("fetch", fetchSec);
  const factRequests = () => fetchSec.mock.calls.filter(([url]) => !url.includes("/submissions/")).length;

  const writes: string[] = [];
  const pending = new Map<unknown, object>();
  const confirmed = new Map<unknown, object>();
  let latest: object = { root: zeroHash };
  let listed = false;
  let tags: readonly unknown[] = [zeroHash, zeroHash];
  let pendingTags: readonly unknown[] | undefined;
  let position: { status: 1 | 2; [field: string]: unknown } | null = null;
  mocks.read.mockImplementation(async ({ functionName, args }) => {
    switch (functionName) {
      case "isReplay":
        return true;
      case "gate":
        return gate;
      case "registry":
        return registry;
      case "latest":
        return latest;
      case "filingAt":
        return (args[1] === 1 ? confirmed.get(args[0]) : undefined) ?? { root: zeroHash };
      case "pendingOf":
        return pending.get(args[0]) ?? { root: zeroHash };
      case "tagsOf":
        return tags;
      case "tokenOf":
        return listed ? vault : emptyAddress;
      case "positionCount":
        return position ? 1n : 0n;
      case "position":
        return position;
      case "openPositionOf":
        return position?.status === 1 ? 1n : 0n;
      case "evaluate":
        return confirmed.has(encodeAccession(second)) ? [3, 12, 1000n] : [7, 0, 10000n];
      default:
        throw new Error("Unexpected RPC read");
    }
  });
  mocks.send.mockImplementation(async ({ functionName, args }) => {
    if (functionName === "confirmTags" && !pendingTags) {
      throw Object.assign(new Error("No tag proposal"), { data: { errorName: "NothingProposed" } });
    }
    writes.push(functionName);
    if (functionName === "proposeTags") pendingTags = args.slice(1);
    if (functionName === "confirmTags" && pendingTags) {
      tags = pendingTags;
      pendingTags = undefined;
    }
    if (functionName === "propose" || functionName === "confirm") {
      const row = args[0];
      if (!row || typeof row !== "object" || !("accession" in row)) throw new Error("Bad filing row");
      if (functionName === "propose") pending.set(row.accession, { ...row, version: 1 });
      else {
        latest = { ...row, version: 1 };
        confirmed.set(row.accession, latest);
        pending.delete(row.accession);
      }
    }
    if (functionName === "list") listed = true;
    if (functionName === "open") {
      expect(args.slice(0, 5)).toEqual([
        2488n,
        10n ** 22n,
        encodeAccession(first),
        1,
        expect.objectContaining({ hasClaim: false }),
      ]);
      const { createArenaHasher } = await import("@footnote/infrastructure");
      const hash = createArenaHasher().text("replay");
      expect(args[5]).toEqual({ modelHash: hash, promptHash: hash, transcriptHash: hash });
      position = {
        status: 1,
        cik: 2488n,
        accession: encodeAccession(first),
        version: 1,
        openedAt: 1,
        closedAt: 0,
        closeAccession: zeroHash,
        closeVersion: 0,
        closeReason: 0,
        shares: 1n,
        openPrice: 1n,
        closePrice: 0n,
        openBps: 10000n,
        closeBps: 0n,
        provenance: args[5],
      };
    }
    if (functionName === "breakThesis" && position) {
      expect(args).toEqual([1n, expect.objectContaining({ hasClaim: false })]);
      position = {
        ...position,
        status: 2,
        closedAt: 2,
        closeAccession: encodeAccession(second),
        closeVersion: 1,
        closeReason: 12,
        closePrice: 1n,
        closeBps: 1000n,
      };
    }
    return "0xabc";
  });

  await refuse("Open the AMD position on the first replay filing", "publish", second);
  vi.mocked(Date.now).mockReturnValue(firstPeriodEnd + 161 * 86_400_000);
  await refuse("stale", "publish", first);
  await refuse("stale", "open");
  expect(mocks.send).not.toHaveBeenCalled();
  vi.mocked(Date.now).mockReturnValue(firstPeriodEnd + 160 * 86_400_000);
  await run("publish", first);
  expect(factRequests()).toBeGreaterThanOrEqual(2);
  await run("open");
  vi.mocked(Date.now).mockReturnValue(firstPeriodEnd + 161 * 86_400_000);
  fetchSec.mockClear();
  expect(await run("open")).toMatchObject({ action: "ALREADY_OPENED" });
  expect(fetchSec).not.toHaveBeenCalled();
  await run("publish", second);
  vi.mocked(Date.now).mockReturnValue(firstPeriodEnd + 160 * 86_400_000);
  await run("publish", first);
  await run("break");
  await run("publish", second);
  await run("break");
  await run("open");
  vi.stubEnv("PUBLISHER_PRIVATE_KEY", undefined);
  expect(await run("status")).toMatchObject({
    position: { id: "1", status: "CLOSED", accession: first, closeAccession: second },
  });
  expect(writes).toEqual([
    "proposeTags",
    "confirmTags",
    "propose",
    "confirm",
    "list",
    "open",
    "propose",
    "confirm",
    "breakThesis",
  ]);
  expect(mocks.analyst).not.toHaveBeenCalled();
}, 10_000);

it("refuses a vault that is not a replay or is bound to other contracts", async () => {
  for (const wrong of ["isReplay", "registry", "gate"]) {
    mocks.read.mockImplementation(async ({ functionName }) => {
      if (functionName === "isReplay") return wrong !== "isReplay";
      if (functionName === "registry") return wrong === "registry" ? vault : registry;
      if (functionName === "gate") return wrong === "gate" ? vault : gate;
      throw new Error(`Unexpected read ${functionName}`);
    });
    vi.resetModules();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stderr.mockClear();
    process.argv = [process.execPath, "footnote", "replay", "open"];
    await import("../src/index.ts");
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("do not match"));
    expect(mocks.send).not.toHaveBeenCalled();
  }
});

it.each([
  ["registry", "REPLAY_REGISTRY_ADDRESS", BASE_SEPOLIA.factRegistry],
  ["gate", "REPLAY_GATE_ADDRESS", BASE_SEPOLIA.thesisGate],
] as const)("refuses a replay vault bound to the live %s", async (contract, env, live) => {
  vi.stubEnv(env, live);
  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === "isReplay") return true;
    if (functionName === contract) return live.toLowerCase();
    return functionName === "registry" ? registry : gate;
  });
  await refuse("live", "status");
  expect(mocks.send).not.toHaveBeenCalled();
});

it("refuses to publish the second filing when the position was closed on another one", async () => {
  mocks.read.mockImplementation(async ({ functionName }) => {
    if (functionName === "isReplay") return true;
    if (functionName === "registry") return registry;
    if (functionName === "gate") return gate;
    if (functionName === "positionCount") return 1n;
    if (functionName === "position") {
      return {
        status: 2,
        cik: 2488n,
        accession: encodeAccession(first),
        version: 1,
        closeAccession: encodeAccession(first),
        closeVersion: 2,
        openedAt: 1,
        closedAt: 2,
        closeReason: 11,
        notional: 1n,
        shares: 1n,
        openPrice: 1n,
        closePrice: 1n,
        openBps: 1n,
        closeBps: 0n,
        provenance: { modelHash: zeroHash, promptHash: zeroHash, transcriptHash: zeroHash },
      };
    }
    throw new Error(`Unexpected read ${functionName}`);
  });
  await refuse("Open the AMD position on the first replay filing", "publish", second);
  expect(mocks.send).not.toHaveBeenCalled();
});
