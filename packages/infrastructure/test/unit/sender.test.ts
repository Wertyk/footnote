import { ReserveTooLow, TransactionReverted } from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import { encodeErrorResult, type Hex, isHex, keccak256, parseAbi, parseTransaction } from "viem";
import { base } from "viem/chains";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContractSender, TransactionUnconfirmed } from "../../src/chain/sender.ts";
import { createReadClient } from "../../src/index.ts";

const primary = "https://primary.invalid/";
const backup = "https://backup.invalid/";
const privateKey = `0x${"01".repeat(32)}`;
const address: Hex = "0x1111111111111111111111111111111111111111";
const call = { address, abi: arenaAbi, functionName: "expire", args: [1n] };
const transfer = { to: address, value: 42n, keepWei: 0n };

type Rpc = { id: number; method: string; params?: unknown[] };
type ResponseOverride = (url: string, rpc: Rpc, signal: AbortSignal | undefined) => unknown;

function stubRpc(override: ResponseOverride = () => undefined) {
  const requests: { url: string; method: string }[] = [];
  const raw: Hex[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (typeof init?.body !== "string") throw new Error("Missing RPC body");
    const batch: Rpc[] = JSON.parse(init.body);
    expect(Array.isArray(batch)).toBe(true);
    const responses = await Promise.all(
      batch.map(async (rpc) => {
        requests.push({ url, method: rpc.method });
        if (rpc.method === "eth_sendRawTransaction") {
          const tx = rpc.params?.[0];
          if (!isHex(tx)) throw new Error("Invalid raw transaction");
          raw.push(tx);
        }
        const result = await override(url, rpc, init.signal ?? undefined);
        if (result !== undefined) return { jsonrpc: "2.0", id: rpc.id, ...rpcResult(result) };
        return { jsonrpc: "2.0", id: rpc.id, ...rpcResult(defaultResult(rpc)) };
      }),
    );
    return Response.json(responses);
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, raw, requests };
}

function rpcResult(result: unknown) {
  if (typeof result === "object" && result !== null && "code" in result) return { error: result };
  return { result };
}

function defaultResult({ method, params }: Rpc): unknown {
  switch (method) {
    case "eth_chainId":
      return "0x14a34";
    case "eth_call":
      return "0x";
    case "eth_getBalance":
      return "0xde0b6b3a7640000";
    case "eth_getTransactionCount":
      return "0x5";
    case "eth_getBlockByNumber":
      return { number: "0x10", baseFeePerGas: "0x64", transactions: [] };
    case "eth_maxPriorityFeePerGas":
    case "eth_gasPrice":
      return "0x64";
    case "eth_estimateGas":
      return "0x5208";
    case "eth_sendRawTransaction": {
      const tx = params?.[0];
      if (!isHex(tx)) throw new Error("Invalid raw transaction");
      return keccak256(tx);
    }
    case "eth_getTransactionReceipt":
      return { transactionHash: params?.[0], status: "0x1", logs: [] };
    default:
      return { code: -32601, message: "method not found" };
  }
}

const sender = (rpcUrl: string | readonly string[] = primary, receiptTimeoutMs = 1_000) =>
  createContractSender({ rpcUrl, privateKey, receiptPollMs: 10, receiptTimeoutMs });

afterEach(() => vi.unstubAllGlobals());

it("reads the status and logs for a transaction hash without sending a transaction", async () => {
  const hash: Hex = `0x${"ab".repeat(32)}`;
  const log = { address, topics: [hash], data: "0x" };
  const rpc = stubRpc((_url, { method, params }) => {
    if (method === "eth_getTransactionReceipt") {
      expect(params).toEqual([hash]);
      return { transactionHash: hash, status: "0x1", logs: [log] };
    }
  });
  await expect(sender().getTransactionReceipt(hash)).resolves.toMatchObject({
    status: "success",
    logs: [log],
  });
  expect(rpc.raw).toEqual([]);
});

it("shares the checked fallback for read-only access on a configured chain", async () => {
  const rpc = stubRpc((url, { method }) => {
    if (method === "eth_chainId" && url === backup) return `0x${base.id.toString(16)}`;
    if (method === "eth_call") return `0x${"0".repeat(63)}5`;
  });
  const urls = [primary, backup, backup] as const;
  const client = createReadClient({ rpcUrl: urls, chain: base });
  const abi = parseAbi(["function totalSupply() view returns (uint256)"]);

  await expect(client.getChainId()).resolves.toBe(base.id);
  await expect(client.readContract({ address, abi, functionName: "totalSupply", args: [] })).resolves.toBe(
    5n,
  );
  await expect(client.getBalance({ address })).resolves.toBe(10n ** 18n);
  expect(rpc.requests.filter(({ url }) => url === primary).map(({ method }) => method)).toEqual([
    "eth_chainId",
    "eth_chainId",
    "eth_chainId",
  ]);
  expect(rpc.requests.filter(({ url }) => url === backup).map(({ method }) => method)).toEqual([
    "eth_chainId",
    "eth_call",
    "eth_getBalance",
  ]);
});

describe("createContractSender", () => {
  it("checks every fallback node before use and caches successful checks for reads and sends", async () => {
    let chainId = "0x1";
    const rpc = stubRpc((url, { method }) =>
      url === primary && method === "eth_chainId" ? chainId : undefined,
    );
    const s = sender([primary, backup]);
    await expect(s.getChainId()).resolves.toBe(84532);
    await expect(s.getChainId()).resolves.toBe(84532);
    expect(rpc.requests).toEqual([
      { url: primary, method: "eth_chainId" },
      { url: backup, method: "eth_chainId" },
    ]);
    await expect(s.getBalance({ address })).resolves.toBe(10n ** 18n);
    expect(
      rpc.requests.filter(({ url }) => url === primary).every(({ method }) => method === "eth_chainId"),
    ).toBe(true);
    chainId = "0x14a34";
    expect(await s.send(call)).toBe(keccak256(rpc.raw.at(-1) ?? "0x"));
    await expect(s.sendValue(transfer)).resolves.toMatch(/^0x/);
    expect(rpc.requests.filter(({ url, method }) => url === backup && method === "eth_chainId")).toHaveLength(
      1,
    );
    expect(
      rpc.requests.filter(({ url, method }) => url === primary && method === "eth_chainId"),
    ).toHaveLength(3);
  });

  it("never reaches a foreign fallback node with a raw transaction", async () => {
    const busy = { code: 429, message: "busy" };
    const rpc = stubRpc((url, { method }) => {
      if (url === backup && method === "eth_chainId") return `0x${base.id.toString(16)}`;
      if (url === primary && method === "eth_sendRawTransaction") return busy;
    });
    const hash = await sender([primary, backup]).sendValue(transfer);
    expect(hash).toBe(keccak256(rpc.raw[0] ?? "0x"));
    const backupMethods = rpc.requests.filter(({ url }) => url === backup).map(({ method }) => method);
    expect(backupMethods.length).toBeGreaterThan(0);
    expect(new Set(backupMethods)).toEqual(new Set(["eth_chainId"]));
  });

  it("moves reads and receipt polling to the next node on HTTP 429", async () => {
    const abi = parseAbi(["function totalSupply() view returns (uint256)"]);
    const rpc = stubRpc((_url, { method }) => {
      if (method === "eth_call") return `0x${"0".repeat(63)}5`;
    });
    const dispatch = rpc.fetch.getMockImplementation();
    rpc.fetch.mockImplementation(async (url, init) => {
      if (url === primary && /eth_call|eth_getTransactionReceipt/.test(String(init?.body))) {
        return new Response('{"error":"rate"}', {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "60" },
        });
      }
      if (!dispatch) throw new Error("Missing RPC stub");
      return dispatch(url, init);
    });
    const s = sender([primary, backup]);
    await expect(s.readContract({ address, abi, functionName: "totalSupply", args: [] })).resolves.toBe(5n);
    await expect(s.sendValue(transfer)).resolves.toMatch(/^0x/);
    expect(rpc.requests).toContainEqual({ url: backup, method: "eth_getTransactionReceipt" });
  });

  it("retries a single node briefly even when Retry-After requests a long wait", async () => {
    const rpc = stubRpc();
    const busy = async () => new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    rpc.fetch.mockImplementationOnce(busy).mockImplementationOnce(busy);
    await expect(sender().sendValue(transfer)).resolves.toMatch(/^0x/);
  });

  it("uses at most six HTTP batches for a warm send including its receipt", async () => {
    const rpc = stubRpc();
    const s = sender();
    await s.send(call);
    const before = rpc.fetch.mock.calls.length;
    await s.send(call);
    expect(rpc.fetch.mock.calls.length - before).toBeLessThanOrEqual(6);
  });

  it("preserves a contract revert and skips the fallback", async () => {
    const data = encodeErrorResult({ abi: arenaAbi, errorName: "NotPending" });
    const rpc = stubRpc((_url, { method }) => {
      if (method === "eth_call") return { code: 3, message: "execution reverted", data };
    });
    await expect(sender([primary, backup]).send(call)).rejects.toThrow(/NotPending/);
    expect(rpc.requests.some(({ url }) => url === backup)).toBe(false);
    expect(rpc.raw).toEqual([]);
  });

  it("reuses the next nonce after preparation fails on the same sender", async () => {
    let revert = false;
    const rpc = stubRpc((_url, { method }) => {
      if (revert && method === "eth_estimateGas") return { code: 3, message: "execution reverted" };
    });
    const s = sender();
    await s.sendValue(transfer);
    revert = true;
    await expect(s.sendValue(transfer)).rejects.toThrow(/execution reverted/i);
    revert = false;
    await s.sendValue(transfer);
    expect(rpc.raw.map((raw) => parseTransaction(raw).nonce)).toEqual([5, 6]);
  });

  it.each(["already known", "nonce too low"])(
    "reuses the signed hash after a retry returns %s",
    async (message) => {
      let sends = 0;
      const rpc = stubRpc((_url, { method }) => {
        if (method !== "eth_sendRawTransaction") return;
        return ++sends === 1 ? { code: 429, message: "busy" } : { code: -32000, message };
      });
      await expect(sender().sendValue(transfer)).resolves.toMatch(/^0x/);
      expect(rpc.raw).toHaveLength(2);
      expect(new Set(rpc.raw).size).toBe(1);
    },
  );

  it("resynchronizes pending nonce after a failed broadcast and keeps receipt waits out of the queue", async () => {
    let sends = 0;
    let nonce = "0x5";
    const rpc = stubRpc((_url, { method, params }) => {
      if (method === "eth_getTransactionCount") return nonce;
      if (method === "eth_getTransactionReceipt" && params?.[0] === keccak256(rpc.raw[0] ?? "0x"))
        return null;
      if (method === "eth_sendRawTransaction" && ++sends === 2) {
        nonce = "0x9";
        return { code: -32000, message: "nonce too low" };
      }
    });
    const s = sender(primary, 500);
    const unconfirmed = s.send(call).catch((error: unknown) => error);
    const failed = s.sendValue(transfer).catch((error: unknown) => error);
    await expect(s.sendValue(transfer)).resolves.toMatch(/^0x/);
    expect(await failed).toBeInstanceOf(Error);
    expect(rpc.raw.map((raw) => parseTransaction(raw).nonce)).toEqual([5, 6, 9]);
    expect(rpc.requests.filter(({ method }) => method === "eth_getTransactionCount")).toHaveLength(2);
    expect(await unconfirmed).toMatchObject({ hash: keccak256(rpc.raw[0] ?? "0x") });
  });

  it("bounds even an in-flight receipt request and reports the hash", async () => {
    const rpc = stubRpc((_url, { method }, signal) => {
      if (method !== "eth_getTransactionReceipt") return;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const started = Date.now();
    const error = await sender(primary, 50)
      .sendValue(transfer)
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(TransactionUnconfirmed);
    expect(error).toMatchObject({ hash: keccak256(rpc.raw[0] ?? "0x") });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it.each([false, true])(
    "recovers pending nonce after an unconfirmed broadcast (still pending: %s)",
    async (stillPending) => {
      let pending: unknown = "0x5";
      let firstHash: Hex | undefined;
      const rpc = stubRpc((_url, { method, params }) => {
        if (method === "eth_getTransactionCount") {
          expect(params?.[1]).toBe("pending");
          return pending;
        }
        if (method === "eth_sendRawTransaction" && rpc.raw.length === 1) {
          firstHash = keccak256(rpc.raw[0] ?? "0x");
        }
        if (method === "eth_getTransactionReceipt" && params?.[0] === firstHash) return null;
      });
      const s = sender(primary, 150);
      await expect(s.sendValue(transfer)).rejects.toBeInstanceOf(TransactionUnconfirmed);
      pending = { code: -32000, message: "pending nonce unavailable" };
      await expect(s.sendValue({ ...transfer, value: 43n })).rejects.toThrow();
      expect(rpc.raw).toHaveLength(1);

      pending = stillPending ? "0x6" : "0x5";
      await expect(s.sendValue({ ...transfer, value: 43n })).resolves.toMatch(/^0x/);
      expect(rpc.raw.map((raw) => parseTransaction(raw).nonce)).toEqual([5, stillPending ? 6 : 5]);
    },
  );

  it("keeps resynchronization pending when an intervening broadcast completes", async () => {
    let nodeNonce = "0x5";
    let firstHash: Hex | undefined;
    let secondHash: Hex | undefined;
    const secondBroadcast = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    const rpc = stubRpc(async (_url, { method, params }) => {
      if (method === "eth_getTransactionCount") return nodeNonce;
      if (method === "eth_sendRawTransaction") {
        if (rpc.raw.length === 1) firstHash = keccak256(rpc.raw[0] ?? "0x");
        if (rpc.raw.length === 2) {
          secondHash = keccak256(rpc.raw[1] ?? "0x");
          secondBroadcast.resolve();
          await releaseSecond.promise;
        }
        if (rpc.raw.length === 3) nodeNonce = "0x7";
      }
      if (method === "eth_getTransactionReceipt") {
        if (params?.[0] === firstHash || (params?.[0] === secondHash && nodeNonce === "0x5")) return null;
      }
    });
    const s = sender(primary, 200);
    const first = s.sendValue(transfer).catch((error: unknown) => error);
    const second = s.sendValue({ ...transfer, value: 43n });
    try {
      await secondBroadcast.promise;
      expect(await first).toBeInstanceOf(TransactionUnconfirmed);
    } finally {
      releaseSecond.resolve();
    }
    await s.sendValue({ ...transfer, value: 44n });
    await second;
    await s.sendValue({ ...transfer, value: 45n });
    expect(rpc.raw.map((raw) => parseTransaction(raw).nonce)).toEqual([5, 6, 5, 7]);
  });

  it("fails when a mined transaction reverts", async () => {
    const rpc = stubRpc((_url, { method, params }) =>
      method === "eth_getTransactionReceipt"
        ? { transactionHash: params?.[0], status: "0x0", logs: [] }
        : undefined,
    );
    const error = await sender()
      .sendValue(transfer)
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(TransactionReverted);
    expect(error).toMatchObject({ hash: keccak256(rpc.raw[0] ?? "0x") });
  });

  it("counts a pending contract call against a transfer and releases the cost on a reverted receipt", async () => {
    const firstPoll = Promise.withResolvers<void>();
    let mined = false;
    const rpc = stubRpc((_url, { method, params }) => {
      if (method === "eth_getBalance") return "0x989680";
      if (method === "eth_getTransactionReceipt" && params?.[0] === keccak256(rpc.raw[0] ?? "0x")) {
        firstPoll.resolve();
        return mined ? { transactionHash: params?.[0], status: "0x0" } : null;
      }
    });
    const s = sender();
    const callResult = s.send(call).catch((error: unknown) => error);
    await firstPoll.promise;
    const request = { ...transfer, keepWei: 5_000_000n };
    await expect(s.sendValue(request)).rejects.toBeInstanceOf(ReserveTooLow);
    expect(rpc.raw).toHaveLength(1);
    mined = true;
    expect(await callResult).toBeInstanceOf(TransactionReverted);
    await expect(s.sendValue(request)).resolves.toMatch(/^0x/);
  });

  it("keeps an unknown expense for at least ten minutes after broadcast", async () => {
    const now = Date.now.bind(Date);
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
    try {
      let firstHash: Hex | undefined;
      const rpc = stubRpc((_url, { method, params }) => {
        if (method === "eth_getBalance") return "0x989680";
        if (method === "eth_sendRawTransaction" && rpc.raw.length === 1) {
          firstHash = keccak256(rpc.raw[0] ?? "0x");
        }
        if (method === "eth_getTransactionReceipt" && params?.[0] === firstHash) return null;
      });
      const s = sender(primary, 100);
      await expect(s.sendValue(transfer)).rejects.toBeInstanceOf(TransactionUnconfirmed);
      elapsed += 598_000;
      const request = { ...transfer, value: 43n, keepWei: 5_000_000n };
      await expect(s.sendValue(request)).rejects.toBeInstanceOf(ReserveTooLow);
      expect(rpc.raw).toHaveLength(1);
      elapsed += 2_000;
      await expect(s.sendValue(request)).resolves.toMatch(/^0x/);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps the next nonce available when onSigned rejects", async () => {
    const rpc = stubRpc();
    const error = new Error("storage");
    const s = sender();
    await expect(
      s.sendValue({
        ...transfer,
        onSigned: async () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(rpc.raw).toEqual([]);
    await s.sendValue(transfer);
    expect(parseTransaction(rpc.raw[0] ?? "0x").nonce).toBe(5);
  });

  it("persists the signed hash before sending and checks receipts after transient broadcast failures", async () => {
    let signedHash: Hex | undefined;
    const rpc = stubRpc((_url, { method, params }) => {
      if (method === "eth_sendRawTransaction") {
        expect(signedHash).toBe(keccak256(rpc.raw[0] ?? "0x"));
        return { code: 429, message: "busy" };
      }
      if (method === "eth_getTransactionReceipt") {
        expect(params?.[0]).toBe(signedHash);
        return null;
      }
    });
    const onSigned = vi.fn(async (hash: Hex) => {
      signedHash = hash;
    });
    const sent = sender(primary, 150).sendValue({ ...transfer, onSigned });
    await expect(sent).rejects.toBeInstanceOf(TransactionUnconfirmed);
    await expect(sent).rejects.toMatchObject({ hash: signedHash });
    expect(onSigned).toHaveBeenCalledOnce();
    expect(rpc.requests.some(({ method }) => method === "eth_getTransactionReceipt")).toBe(true);
  });

  it.each(["0x0", "0x1"])("ignores a foreign receipt with status %s", async (status) => {
    stubRpc((_url, { method }) =>
      method === "eth_getTransactionReceipt"
        ? { transactionHash: `0x${"22".repeat(32)}`, status }
        : undefined,
    );
    await expect(sender(primary, 100).sendValue(transfer)).rejects.toBeInstanceOf(TransactionUnconfirmed);
  });

  it("rejects a transfer above the gas limit before signing or broadcasting", async () => {
    const rpc = stubRpc((_url, { method }) => (method === "eth_estimateGas" ? "0x186a1" : undefined));
    const onSigned = vi.fn(async () => {});
    await expect(sender().sendValue({ ...transfer, onSigned })).rejects.toThrow(/gas limit/i);
    expect(onSigned).not.toHaveBeenCalled();
    expect(rpc.raw).toEqual([]);
  });

  it("checks estimated gas and max fee against the separate configured cost limits", async () => {
    const rpc = stubRpc();
    const s = createContractSender({ rpcUrl: primary, privateKey, maxCallCostWei: 1n });
    await expect(s.send(call)).rejects.toMatchObject({
      name: "FeeLimitExceeded",
      message: expect.stringMatching(/fee/i),
    });
    await expect(s.sendValue(transfer)).resolves.toMatch(/^0x/);
    const t = createContractSender({ rpcUrl: primary, privateKey, maxTransferCostWei: 1n });
    await expect(t.sendValue(transfer)).rejects.toThrow(/fee limit/i);
    await expect(t.send(call)).resolves.toMatch(/^0x/);
    expect(rpc.raw).toHaveLength(2);
  });

  it.each(["invalid-key-placeholder", `0x${"00".repeat(32)}`])(
    "reports a malformed or invalid private key without its value",
    (invalid) => {
      expect(() => createContractSender({ rpcUrl: primary, privateKey: invalid })).toThrow(
        /^Invalid private key$/,
      );
    },
  );
});
