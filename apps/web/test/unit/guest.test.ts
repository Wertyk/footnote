import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { type Hex, isHex, parseTransaction } from "viem";
import { expect, it } from "vitest";
import { createGuestProvider } from "../../src/adapters/guest.ts";

const key: Hex = `0x${"12".repeat(32)}`;
const hash: Hex = `0x${"34".repeat(32)}`;

function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => {
      values.set(name, value);
    },
    removeItem: (name: string) => {
      values.delete(name);
    },
  };
  const transactions: ReturnType<typeof parseTransaction>[] = [];
  let time = 0;
  let rejectBroadcast = false;
  const makeProvider = () =>
    createGuestProvider({
      storage,
      generateKey: () => key,
      clock: { now: () => time },
      async rpc({ method, params }) {
        switch (method) {
          case "eth_chainId":
            return "0x14a34";
          case "eth_getTransactionCount":
            expect(params).toEqual([expect.any(String), "pending"]);
            return "0x7";
          case "eth_estimateGas":
            return "0x520b";
          case "eth_gasPrice":
            return "0x123";
          case "eth_sendRawTransaction": {
            const raw = Array.isArray(params) ? params[0] : undefined;
            if (!isHex(raw)) throw new Error("Expected a signed transaction");
            if (rejectBroadcast) throw new Error(`Sensitive node error: ${key}`);
            transactions.push(parseTransaction(raw));
            return hash;
          }
          default:
            throw new Error(`Unexpected RPC method: ${method}`);
        }
      },
    });
  return {
    makeProvider,
    storage,
    transactions,
    advanceTime: (seconds: number) => {
      time += seconds;
    },
    rejectNextBroadcasts: (reject: boolean) => {
      rejectBroadcast = reject;
    },
  };
}

it("keeps consent across reloads and preserves only the key after revoking it", async () => {
  const { makeProvider, storage } = setup();
  storage.setItem("footnote:guest", key);
  const provider = makeProvider();
  const changes: Hex[][] = [];
  provider.on("accountsChanged", (accounts) => changes.push(accounts));
  expect(await provider.request({ method: "eth_accounts" })).toEqual([]);
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  expect(await makeProvider().request({ method: "eth_accounts" })).toEqual(accounts);
  await provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
  expect(changes).toEqual([accounts, []]);
  expect(await makeProvider().request({ method: "eth_accounts" })).toEqual([]);
  expect(storage.getItem("footnote:guest")).toBe(key);
});

it("uses distinct nonces with a stale pending count and takes fee and gas from the node", async () => {
  const { makeProvider, transactions } = setup();
  const provider = makeProvider();
  const [from] = await provider.request({ method: "eth_requestAccounts" });
  const send = () =>
    provider.request({
      method: "eth_sendTransaction",
      params: [{ from, to: BASE_SEPOLIA.arena, data: "0x12", nonce: "0x42", gas: "0x1", gasPrice: "0x1" }],
    });

  await expect(Promise.all([send(), send(), send()])).resolves.toEqual([hash, hash, hash]);
  expect(transactions.map(({ nonce }) => nonce)).toEqual([7, 8, 9]);
  for (const transaction of transactions) {
    expect(transaction).toMatchObject({ gasPrice: 0x123n, data: "0x12" });
    expect(transaction.gas).toBeGreaterThan(0x520bn);
  }
});

it("redacts a broadcast failure and lets the next request use the pending nonce", async () => {
  const { makeProvider, transactions, rejectNextBroadcasts } = setup();
  const provider = makeProvider();
  const [from] = await provider.request({ method: "eth_requestAccounts" });
  const send = () =>
    provider.request({ method: "eth_sendTransaction", params: [{ from, to: BASE_SEPOLIA.arena }] });

  rejectNextBroadcasts(true);
  await expect(send()).rejects.toMatchObject({ message: "Could not broadcast the test transaction." });
  rejectNextBroadcasts(false);
  await expect(send()).resolves.toBe(hash);
  expect(transactions[0]?.nonce).toBe(7);
});

it("shares the next nonce across tabs and lets the node take over if a broadcast has aged out", async () => {
  const { makeProvider, transactions, advanceTime } = setup();
  const first = makeProvider();
  const second = makeProvider();
  const [from] = await first.request({ method: "eth_requestAccounts" });
  const send = (provider: typeof first) =>
    provider.request({ method: "eth_sendTransaction", params: [{ from, to: BASE_SEPOLIA.arena }] });

  await Promise.all([send(first), send(second)]);
  advanceTime(600);
  await send(second);
  expect(transactions.map(({ nonce }) => nonce)).toEqual([7, 8, 7]);
});
