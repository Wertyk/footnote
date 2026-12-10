import type { Clock } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import {
  type Address,
  type EIP1193EventMap,
  type EIP1193Parameters,
  type Hex,
  isHex,
  numberToHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const keyName = "footnote:guest";
const consentName = `${keyName}:authorized`;
const chainId = BASE_SEPOLIA.chainId;
const nonceLifetime = 120;
const destinations = new Set([BASE_SEPOLIA.arena.toLowerCase(), BASE_SEPOLIA.playerRegistry.toLowerCase()]);
const readMethods = new Set([
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
]);

type GuestPorts = {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  generateKey(): Hex;
  rpc(request: EIP1193Parameters): Promise<unknown>;
  clock?: Clock;
};

function quantity(value: unknown) {
  if (typeof value === "string" && /^0x[\da-f]+$/i.test(value)) return BigInt(value);
  return undefined;
}

function providerError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

export function baseSepoliaRequired() {
  return providerError(4902, `The guest wallet requires Base Sepolia (${chainId}).`);
}

function unauthorized() {
  return providerError(
    4100,
    "The guest wallet only sends zero-value Footnote transactions from its own address on Base Sepolia.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function accountFromKey(key: unknown) {
  if (!isHex(key) || key.length !== 66) return undefined;
  try {
    return privateKeyToAccount(key);
  } catch {
    return undefined;
  }
}

function withBrowserLock<T>(name: string, task: () => T | Promise<T>): Promise<T> {
  return globalThis.navigator?.locks?.request(name, async () => task()) ?? Promise.resolve().then(task);
}

export function createGuestProvider({ storage, generateKey, rpc, clock }: GuestPorts) {
  const listeners: { [Event in keyof EIP1193EventMap]: Set<EIP1193EventMap[Event]> } = {
    accountsChanged: new Set(),
    chainChanged: new Set(),
    connect: new Set(),
    disconnect: new Set(),
    message: new Set(),
  };
  const nextNonces = new Map<Address, { nonce: bigint; expires: number }>();
  let queued = Promise.resolve();

  function readSession() {
    try {
      return {
        account: accountFromKey(storage.getItem(keyName)),
        authorized: storage.getItem(consentName) === "true",
      };
    } catch {
      throw providerError(4100, "Could not read the test key. Allow browser storage and try again.");
    }
  }

  async function requestAccounts() {
    return withBrowserLock(keyName, () => {
      const { account: saved, authorized } = readSession();
      if (saved && authorized) return [saved.address];

      let account = saved;
      if (!account) {
        try {
          const key = generateKey();
          account = privateKeyToAccount(key);
          storage.setItem(keyName, key);
        } catch {
          throw providerError(
            4100,
            "Could not create or save the test key. Check browser storage and quota.",
          );
        }
      }
      try {
        storage.setItem(consentName, "true");
      } catch {
        throw providerError(4100, "Could not save your consent. Check browser storage and quota.");
      }
      for (const listener of listeners.accountsChanged) listener([account.address]);
      return [account.address];
    });
  }

  async function revokeAccounts() {
    return withBrowserLock(keyName, () => {
      const { authorized } = readSession();
      try {
        storage.removeItem(consentName);
      } catch {
        throw providerError(4100, "Could not disconnect the test key. Allow browser storage and try again.");
      }
      if (authorized) for (const listener of listeners.accountsChanged) listener([]);
      return null;
    });
  }

  async function callRpc(request: EIP1193Parameters, errorMessage = "The Base Sepolia RPC request failed.") {
    try {
      return await rpc(request);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 4902) {
        throw baseSepoliaRequired();
      }
      throw providerError(-32603, errorMessage);
    }
  }

  async function send(tx: unknown) {
    const { account, authorized } = readSession();
    if (!authorized || !account || !isRecord(tx)) throw unauthorized();

    const { from, to, data = "0x" } = tx;
    if (
      typeof from !== "string" ||
      from.toLowerCase() !== account.address.toLowerCase() ||
      !isHex(to) ||
      !destinations.has(to.toLowerCase()) ||
      !isHex(data, { even: true }) ||
      (tx.value !== undefined && quantity(tx.value) !== 0n) ||
      (tx.chainId !== undefined && quantity(tx.chainId) !== BigInt(chainId))
    ) {
      throw unauthorized();
    }

    const nodeChain = await callRpc({ method: "eth_chainId" });
    if (quantity(nodeChain) !== BigInt(chainId)) throw baseSepoliaRequired();

    const [count, estimated, price] = await Promise.all([
      callRpc({ method: "eth_getTransactionCount", params: [account.address, "pending"] }),
      callRpc({ method: "eth_estimateGas", params: [{ from: account.address, to, data, value: "0x0" }] }),
      callRpc({ method: "eth_gasPrice" }),
    ]);
    const pending = quantity(count);
    const estimate = quantity(estimated);
    const gasPrice = quantity(price);
    if (pending === undefined || !estimate || gasPrice === undefined) {
      throw providerError(-32603, "The Base Sepolia node returned invalid transaction parameters.");
    }

    const nonceName = `${keyName}:nonce:${account.address}`;
    const now = clock?.now() ?? 0;
    let nonce = pending;
    const local = nextNonces.get(account.address);
    if (local && local.expires > now && local.nonce > nonce) nonce = local.nonce;
    try {
      if (globalThis.navigator?.locks) {
        const [raw, until] = storage.getItem(nonceName)?.split(":") ?? [];
        const sharedNonce = quantity(raw);
        if (sharedNonce !== undefined && Number(until) > now && sharedNonce > nonce) nonce = sharedNonce;
      }
    } catch {
      throw providerError(4100, "Could not read the test wallet nonce. Allow browser storage and try again.");
    }
    if (!Number.isSafeInteger(Number(nonce))) {
      throw providerError(-32603, "The Base Sepolia node returned an invalid nonce.");
    }

    // Permission may have been revoked while the RPC was preparing the transaction.
    const session = readSession();
    if (!session.authorized || session.account?.address !== account.address) throw unauthorized();

    let signed: Hex;
    try {
      signed = await account.signTransaction({
        chainId,
        to,
        data,
        nonce: Number(nonce),
        value: 0n,
        gas: (estimate * 6n + 4n) / 5n,
        gasPrice,
        type: "legacy",
      });
    } catch {
      throw providerError(-32603, "Could not sign the test transaction.");
    }
    const hash = await callRpc(
      { method: "eth_sendRawTransaction", params: [signed] },
      "Could not broadcast the test transaction.",
    );
    if (!isHex(hash) || hash.length !== 66) {
      throw providerError(-32603, "The Base Sepolia node returned an invalid transaction hash.");
    }
    // A briefly stale pending count cannot reuse a nonce, and a dropped transaction cannot block the key forever.
    const expires = (clock?.now() ?? 0) + nonceLifetime;
    nextNonces.set(account.address, { nonce: nonce + 1n, expires });
    try {
      if (globalThis.navigator?.locks) storage.setItem(nonceName, `${numberToHex(nonce + 1n)}:${expires}`);
    } catch {
      // The transaction was broadcast. The in-memory nonce still protects sends from this tab.
      return hash;
    }
    return hash;
  }

  function request(args: { method: "eth_accounts" | "eth_requestAccounts" }): Promise<Address[]>;
  function request(args: EIP1193Parameters): Promise<unknown>;
  async function request(args: EIP1193Parameters): Promise<unknown> {
    const first: unknown = Array.isArray(args.params) ? args.params[0] : undefined;
    switch (args.method) {
      case "eth_chainId":
        return numberToHex(chainId);
      case "eth_accounts": {
        const { account, authorized } = readSession();
        return authorized && account ? [account.address] : [];
      }
      case "eth_requestAccounts":
        return requestAccounts();
      case "wallet_revokePermissions":
        return revokeAccounts();
      case "wallet_switchEthereumChain":
        if (
          typeof first === "object" &&
          first !== null &&
          "chainId" in first &&
          quantity(first.chainId) === BigInt(chainId)
        )
          return null;
        throw baseSepoliaRequired();
      case "eth_sendTransaction": {
        const sent = queued.then(() => withBrowserLock(`${keyName}:send`, () => send(first)));
        queued = sent.then(
          () => undefined,
          () => undefined,
        );
        return sent;
      }
      default:
        if (readMethods.has(args.method)) return callRpc(args);
        throw providerError(4200, "This method is not supported by the guest wallet.");
    }
  }

  return {
    request,
    on<Event extends keyof EIP1193EventMap>(event: Event, listener: EIP1193EventMap[Event]) {
      listeners[event].add(listener);
    },
    removeListener<Event extends keyof EIP1193EventMap>(event: Event, listener: EIP1193EventMap[Event]) {
      listeners[event].delete(listener);
    },
  };
}
