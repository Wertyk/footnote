import { ReserveTooLow, TransactionReverted, UnconfirmedTransaction } from "@footnote/application";
import { type Address, type Chain, encodeFunctionData, type Hex, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { alreadyKnown, type ContractCall, createCheckedClient, rpcError } from "./read-client.ts";

type Transfer = { to: Address; value: bigint; keepWei: bigint; onSigned?: (hash: Hex) => Promise<void> };
type TransactionInput = { to: Address; data?: Hex; value?: bigint };

export type SendContract = (request: ContractCall) => Promise<Hex>;

export type TransactionReceipt = {
  status: "success" | "reverted";
  logs: { address: Address; topics: Hex[]; data: Hex }[];
};

export class TransactionUnconfirmed extends UnconfirmedTransaction {
  override readonly name = "TransactionUnconfirmed";
}

class FeeLimitExceeded extends Error {
  override readonly name = "FeeLimitExceeded";
}

const pendingSpendLifetimeMs = 600_000;

function isPrivateKey(value: string): value is Hex {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

function signingAccount(privateKey: string) {
  if (!isPrivateKey(privateKey)) throw new Error("Invalid private key");
  try {
    return privateKeyToAccount(privateKey);
  } catch {
    throw new Error("Invalid private key");
  }
}

export function createContractSender({
  rpcUrl,
  privateKey,
  chain = baseSepolia,
  receiptTimeoutMs = 20_000,
  receiptPollMs = 700,
  maxCallCostWei = 2_000_000_000_000_000n,
  maxTransferCostWei = 100_000_000_000_000n,
}: {
  rpcUrl: string | readonly string[];
  privateKey: string;
  chain?: Chain;
  receiptTimeoutMs?: number;
  receiptPollMs?: number;
  maxCallCostWei?: bigint;
  maxTransferCostWei?: bigint;
}) {
  const account = signingAccount(privateKey);
  // Only the serialized broadcast below can issue eth_sendRawTransaction.
  let broadcastUncertain = false;
  const { client, reads } = createCheckedClient({ rpcUrl, chain }, () => {
    broadcastUncertain = true;
  });

  let tail = Promise.resolve();
  let nextNonce: number | undefined;
  let nonceGeneration = 0;
  let highestBroadcastNonce = -1;
  const pendingSpend = new Map<Hex, { cost: bigint; until: number }>();

  function invalidateNonce() {
    nextNonce = undefined;
    nonceGeneration++;
  }

  async function pendingNonce(): Promise<number> {
    const raw = await client.request({
      method: "eth_getTransactionCount",
      params: [account.address, "pending"],
    });
    const nonce = Number(raw);
    if (typeof raw !== "string" || !/^0x[0-9a-f]+$/i.test(raw) || !Number.isSafeInteger(nonce)) {
      throw new Error("Invalid pending nonce");
    }
    return nonce;
  }

  function broadcast(
    prepare: () => Promise<TransactionInput>,
    transfer?: Pick<Transfer, "keepWei" | "onSigned">,
  ): Promise<{ hash: Hex; cause?: unknown }> {
    const sent = tail.then(async () => {
      const input = await prepare();
      const generation = nonceGeneration;
      const nonce = nextNonce ?? (await pendingNonce());
      const request = await client.prepareTransactionRequest({ ...input, account, chainId: chain.id, nonce });
      const { to, value, data, gas, gasPrice, maxFeePerGas, maxPriorityFeePerGas } = request;
      const maxFee = gasPrice ?? maxFeePerGas;
      const maxCost = transfer ? maxTransferCostWei : maxCallCostWei;
      if (gas === undefined || maxFee === undefined || gas * maxFee > maxCost) {
        throw new FeeLimitExceeded("Transaction exceeds fee limit");
      }
      if (transfer && gas > 100_000n) throw new Error("Transfer exceeds gas limit");
      const cost = (value ?? 0n) + gas * maxFee;
      let outstanding = 0n;
      const now = Date.now();
      for (const [hash, spend] of pendingSpend) {
        if (spend.until <= now) pendingSpend.delete(hash);
        else outstanding += spend.cost;
      }
      if (transfer) {
        const balance = await reads.getBalance({ address: account.address });
        if (balance - outstanding - cost < transfer.keepWei) {
          throw new ReserveTooLow("Transfer would leave too little ETH for contract calls");
        }
      }
      const transaction = { to, value, data, gas, nonce, chainId: chain.id };
      const fees = typeof gasPrice === "bigint" ? { gasPrice } : { maxFeePerGas, maxPriorityFeePerGas };
      const serialized = await account.signTransaction(
        { ...transaction, ...fees },
        {
          serializer: chain.serializers?.transaction,
        },
      );
      const hash = keccak256(serialized);
      await transfer?.onSigned?.(hash);
      broadcastUncertain = false;
      let cause: unknown;
      try {
        await client.sendRawTransaction({ serializedTransaction: serialized });
      } catch (error) {
        const details = rpcError(error)?.details ?? "";
        if (!alreadyKnown.test(details) && !broadcastUncertain) {
          invalidateNonce();
          throw error;
        }
        cause = error;
      }
      pendingSpend.set(hash, { cost, until: Date.now() + pendingSpendLifetimeMs });
      highestBroadcastNonce = Math.max(highestBroadcastNonce, nonce);
      // Receipt timeouts can invalidate the cache while another transaction is being broadcast.
      // Keep reading pending while filling a gap below a nonce already submitted by this process.
      if (generation === nonceGeneration && nonce === highestBroadcastNonce) nextNonce = nonce + 1;
      return { hash, cause };
    });
    tail = sent.then(
      () => undefined,
      () => undefined,
    );
    return sent;
  }

  async function waitForReceipt({ hash, cause }: { hash: Hex; cause?: unknown }): Promise<Hex> {
    const deadline = Date.now() + receiptTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), receiptTimeoutMs);
    try {
      while (Date.now() < deadline && !controller.signal.aborted) {
        const receipt = await client
          .request({ method: "eth_getTransactionReceipt", params: [hash] }, { signal: controller.signal })
          .catch((error: unknown) => {
            if (!controller.signal.aborted) cause = error;
            return null;
          });
        const remaining = deadline - Date.now();
        if (remaining <= 0 || controller.signal.aborted) break;
        if (
          typeof receipt?.transactionHash === "string" &&
          receipt.transactionHash.toLowerCase() === hash.toLowerCase()
        ) {
          if (receipt.status === "0x0" || receipt.status === "0x1") {
            pendingSpend.delete(hash);
            if (receipt.status === "0x0") throw new TransactionReverted(hash);
            return hash;
          }
        }
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(remaining, receiptPollMs)));
      }
      invalidateNonce();
      throw new TransactionUnconfirmed(hash, { cause });
    } finally {
      clearTimeout(timer);
    }
  }

  const send: SendContract = (call) =>
    broadcast(async () => {
      await client.simulateContract({ ...call, account });
      return { to: call.address, data: encodeFunctionData(call) };
    }).then(waitForReceipt);

  return {
    address: account.address,
    ...reads,
    async getTransactionReceipt(hash: Hex): Promise<TransactionReceipt> {
      const { transactionHash, status, logs } = await client.getTransactionReceipt({ hash });
      if (
        transactionHash?.toLowerCase() !== hash.toLowerCase() ||
        (status !== "success" && status !== "reverted") ||
        !Array.isArray(logs)
      ) {
        throw new Error(`Invalid receipt for transaction ${hash}`);
      }
      return { status, logs };
    },
    send,
    sendValue: (transfer: Transfer) =>
      broadcast(async () => ({ to: transfer.to, value: transfer.value }), transfer).then(waitForReceipt),
  };
}
