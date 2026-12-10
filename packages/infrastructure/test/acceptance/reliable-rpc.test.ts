import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ReserveTooLow, TransactionReverted } from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import { encodeErrorResult, type Hex, keccak256, parseTransaction } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { createContractSender, TransactionUnconfirmed } from "../../src/index.ts";

const arena = "0x2222222222222222222222222222222222222222";
const call = { address: arena, abi: arenaAbi, functionName: "expire", args: [7n] } as const;
type Rpc = { method: string; params: unknown[]; id: number };
type Options = {
  chainId?: number;
  /** Сколько первых HTTP-запросов получат 429. */
  busy?: number;
  /** Методы, на которых узел всегда отвечает 429. */
  busyMethods?: string[];
  /** Сколько раз квитанции ещё нет. */
  receiptAfter?: number;
  receiptStatus?: "0x1" | "0x0";
  revert?: boolean;
  alwaysNonce?: number;
  balance?: bigint;
  gas?: bigint;
  baseFee?: bigint;
};
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function node(o: Options = {}) {
  const state = { http: 0, methods: [] as string[], raw: [] as Hex[], receipts: 0, inFlight: 0 };
  const block = {
    number: "0x10",
    hash: `0x${"11".repeat(32)}`,
    baseFeePerGas: `0x${(o.baseFee ?? 100n).toString(16)}`,
    timestamp: "0x1",
    gasLimit: "0x1c9c380",
    gasUsed: "0x0",
    transactions: [],
  };
  const answer = ({ method, params }: Rpc): unknown => {
    state.methods.push(method);
    switch (method) {
      case "eth_chainId":
        return `0x${(o.chainId ?? 84532).toString(16)}`;
      case "eth_blockNumber":
        return "0x10";
      case "eth_getBlockByNumber":
        return block;
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return "0x64";
      case "eth_getTransactionCount":
        return `0x${(o.alwaysNonce ?? 5).toString(16)}`;
      case "eth_call":
      case "eth_estimateGas":
        if (o.revert) {
          throw {
            code: 3,
            message: "execution reverted",
            data: encodeErrorResult({ abi: arenaAbi, errorName: "NotPending" }),
          };
        }
        return method === "eth_call" ? "0x" : `0x${(o.gas ?? 21_000n).toString(16)}`;
      case "eth_getBalance":
        return `0x${(o.balance ?? 10n ** 18n).toString(16)}`;
      case "eth_sendRawTransaction":
        state.raw.push(params[0] as Hex);
        return keccak256(params[0] as Hex);
      case "eth_getTransactionReceipt":
        state.receipts += 1;
        if (state.receipts <= (o.receiptAfter ?? 0)) return null;
        return {
          transactionHash: params[0],
          blockNumber: "0x10",
          blockHash: block.hash,
          status: o.receiptStatus ?? "0x1",
          logs: [],
          gasUsed: "0x1",
          cumulativeGasUsed: "0x1",
          effectiveGasPrice: "0x1",
          from: arena,
          to: arena,
          transactionIndex: "0x0",
          type: "0x2",
          contractAddress: null,
          logsBloom: "0x",
        };
      case "eth_getTransactionByHash":
        return null;
      default:
        throw { code: -32601, message: `method not found: ${method}` };
    }
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      state.http += 1;
      const parsed = JSON.parse(body) as Rpc | Rpc[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      if (state.http <= (o.busy ?? 0) || list.some((r) => o.busyMethods?.includes(r.method))) {
        res.writeHead(429, { "content-type": "application/json" }).end('{"error":"rate"}');
        return;
      }
      const out = list.map((r) => {
        try {
          return { jsonrpc: "2.0", id: r.id, result: answer(r) };
        } catch (error) {
          return { jsonrpc: "2.0", id: r.id, error };
        }
      });
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(Array.isArray(parsed) ? out : out[0]));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state };
}
const sender = (rpcUrl: string | string[], o: { receiptTimeoutMs?: number; receiptPollMs?: number } = {}) =>
  createContractSender({ rpcUrl, privateKey: generatePrivateKey(), receiptPollMs: 20, ...o });

describe("отправка переживает перегруженный узел", () => {
  it("первый узел отвечает 429: берёт второй", async () => {
    const bad = await node({ busy: 9_999 });
    const good = await node();
    const hash = await sender([bad.url, good.url]).send(call);
    expect(hash).toBe(keccak256(good.state.raw[0] ?? "0x"));
    expect(good.state.raw).toHaveLength(1);
  });
  it("единственный узел занят ненадолго: повторяет и доходит", async () => {
    const n = await node({ busy: 2 });
    expect(await sender(n.url).send(call)).toMatch(/^0x/);
  });
  it("429 при ожидании квитанции не ошибка: ждёт дальше, второй узел помогает", async () => {
    const first = await node({ busyMethods: ["eth_getTransactionReceipt"] });
    const second = await node();
    expect(await sender([first.url, second.url]).send(call)).toMatch(/^0x/);
  });
  it("все узлы заняты: ошибка, а не вечное ожидание", async () => {
    const n = await node({ busy: 9_999 });
    const t = Date.now();
    await expect(sender(n.url).send(call)).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(8_000);
  }, 15_000);
  it("отказ контракта не повторяется на других узлах и остаётся понятным", async () => {
    const a = await node({ revert: true });
    const b = await node();
    await expect(sender([a.url, b.url]).send(call)).rejects.toThrow(/NotPending/);
    expect(b.state.raw).toEqual([]);
    expect(a.state.raw).toEqual([]);
  });
  it("чужая сеть на запасном узле тоже запрещена", async () => {
    const bad = await node({ busy: 9_999 });
    const foreign = await node({ chainId: 8453 });
    await expect(sender([bad.url, foreign.url]).send(call)).rejects.toThrow(/84532/);
    expect(foreign.state.raw).toEqual([]);
  });
});

describe("запросов к узлу мало", () => {
  it("прогретая отправка укладывается в 6 HTTP-запросов вместе с квитанцией", async () => {
    const n = await node();
    const s = sender(n.url);
    await s.send(call);
    const before = n.state.http;
    await s.send(call);
    expect(n.state.http - before).toBeLessThanOrEqual(6);
  });
  it("сеть сверяется один раз, а не в каждом вызове", async () => {
    const n = await node();
    const s = sender(n.url);
    await s.getChainId();
    await s.getChainId();
    await s.send(call);
    await s.send(call);
    expect(n.state.methods.filter((m) => m === "eth_chainId").length).toBeLessThanOrEqual(2);
  });
  it("неудачная сверка сети не запоминается", async () => {
    const n = await node({ busy: 9_999 });
    const s = sender(n.url);
    await expect(s.getChainId()).rejects.toThrow();
    const good = await node();
    expect(await sender(good.url).getChainId()).toBe(84532);
  }, 15_000);
});

describe("квитанция", () => {
  it("появилась не сразу: дожидается", async () => {
    const n = await node({ receiptAfter: 4 });
    expect(await sender(n.url).send(call)).toMatch(/^0x/);
    expect(n.state.receipts).toBe(5);
  });
  it("не появилась: TransactionUnconfirmed с хешем, в отведённое время", async () => {
    const n = await node({ receiptAfter: 9_999 });
    const t = Date.now();
    const error = await sender(n.url, { receiptTimeoutMs: 300 })
      .send(call)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransactionUnconfirmed);
    expect((error as TransactionUnconfirmed).hash).toBe(keccak256(n.state.raw[0] ?? "0x"));
    expect(Date.now() - t).toBeLessThan(2_000);
  });
  it("транзакция откатилась: ошибка", async () => {
    const n = await node({ receiptStatus: "0x0" });
    const error = await sender(n.url)
      .send(call)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransactionReverted);
    expect((error as TransactionReverted).hash).toBe(keccak256(n.state.raw[0] ?? "0x"));
  });
  it("sendValue ведёт себя так же", async () => {
    const n = await node({ receiptAfter: 9_999 });
    await expect(
      sender(n.url, { receiptTimeoutMs: 200 }).sendValue({ to: arena, value: 1n, keepWei: 0n }),
    ).rejects.toBeInstanceOf(TransactionUnconfirmed);
  });
});

describe("отправки с одного ключа", () => {
  it("зависшая квитанция не держит следующую отправку, nonce не повторяются", async () => {
    const n = await node({ receiptAfter: 9_999 });
    const s = sender(n.url, { receiptTimeoutMs: 1_500 });
    const all = [s.send(call), s.send(call), s.sendValue({ to: arena, value: 1n, keepWei: 0n })].map((p) =>
      p.catch((e: unknown) => e),
    );
    while (n.state.raw.length < 3) await new Promise((r) => setTimeout(r, 20));
    expect(n.state.raw.map((raw) => parseTransaction(raw).nonce).sort()).toEqual([5, 6, 7]);
    await Promise.all(all);
  });
  it("сорвавшаяся отправка не оставляет дыру в nonce", async () => {
    const n = await node({ revert: true });
    const key = generatePrivateKey();
    const bad = createContractSender({ rpcUrl: n.url, privateKey: key, receiptPollMs: 20 });
    await expect(bad.send(call)).rejects.toThrow();
    const good = await node();
    const s = createContractSender({ rpcUrl: good.url, privateKey: key, receiptPollMs: 20 });
    await s.send(call);
    expect(parseTransaction(good.state.raw[0] ?? "0x").nonce).toBe(5);
    expect(s.address).toBe(privateKeyToAccount(key).address);
  });
});

describe("M2b-01: запас на решения", () => {
  const keepWei = 6_000_000_000_000_000n;
  const value = 20_000_000_000_000n;
  const transfer = { to: arena, value, keepWei } as const;
  it("номинал и полная комиссия помещаются над запасом: уходит", async () => {
    const n = await node({ balance: keepWei + value + 21_000n * 1_000n });
    expect(await sender(n.url).sendValue(transfer)).toMatch(/^0x/);
  });
  it("остаётся ровно запас: уходит, на wei меньше нет", async () => {
    const rich = await node();
    await sender(rich.url).sendValue(transfer);
    const tx = parseTransaction(rich.state.raw[0] ?? "0x");
    const exact = keepWei + value + (tx.gas ?? 0n) * (tx.maxFeePerGas ?? tx.gasPrice ?? 0n);
    const enough = await node({ balance: exact });
    expect(await sender(enough.url).sendValue(transfer)).toMatch(/^0x/);
    const short = await node({ balance: exact - 1n });
    await expect(sender(short.url).sendValue(transfer)).rejects.toBeInstanceOf(ReserveTooLow);
  });
  it("на комиссию не хватает: ReserveTooLow до подписи и рассылки", async () => {
    const n = await node({ balance: keepWei + value + 1n });
    const signed: string[] = [];
    await expect(
      sender(n.url).sendValue({
        ...transfer,
        onSigned: async (hash) => {
          signed.push(hash);
        },
      }),
    ).rejects.toBeInstanceOf(ReserveTooLow);
    expect([signed, n.state.raw]).toEqual([[], []]);
  });
  it("две выдачи подряд, первая ещё не в блоке: вторая видит её расход", async () => {
    const n = await node({ balance: keepWei + value + value / 2n, receiptAfter: 9_999 });
    const s = sender(n.url, { receiptTimeoutMs: 400 });
    const [first, second] = await Promise.all(
      [s.sendValue(transfer), s.sendValue(transfer)].map((p) => p.catch((e: unknown) => e)),
    );
    expect(first).toBeInstanceOf(TransactionUnconfirmed);
    expect(second).toBeInstanceOf(ReserveTooLow);
    expect(n.state.raw).toHaveLength(1);
  });
  it("решение попытки запасом не ограничено: для него запас и нужен", async () => {
    const n = await node({ balance: keepWei / 2n });
    expect(await sender(n.url).send(call)).toMatch(/^0x/);
  });
  it("onSigned бросил: рассылки нет", async () => {
    const n = await node();
    await expect(
      sender(n.url).sendValue({
        ...transfer,
        onSigned: async () => {
          throw new Error("lost");
        },
      }),
    ).rejects.toThrow("lost");
    expect(n.state.raw).toEqual([]);
  });
});

describe("M2b-06: у выдачи и решения разные пределы комиссии", () => {
  it("решение на 300 000 газа при 2 gwei уходит, выдача за те же деньги нет", async () => {
    const n = await node({ gas: 300_000n, baseFee: 2_000_000_000n });
    expect(await sender(n.url).send(call)).toMatch(/^0x/);
    const t = await node({ gas: 90_000n, baseFee: 2_000_000_000n });
    await expect(sender(t.url).sendValue({ to: arena, value: 1n, keepWei: 0n })).rejects.toThrow(/fee/i);
    expect(t.state.raw).toEqual([]);
  });
  it("предел решения тоже есть", async () => {
    const n = await node({ gas: 300_000n, baseFee: 50_000_000_000n });
    await expect(sender(n.url).send(call)).rejects.toThrow(/fee/i);
    expect(n.state.raw).toEqual([]);
  });
});
