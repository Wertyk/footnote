import {
  type Abi,
  type Address,
  BaseError,
  type Chain,
  createPublicClient,
  custom,
  type EIP1193Parameters,
  type EIP1193RequestOptions,
  ExecutionRevertedError,
  fallback,
  type Hex,
  HttpRequestError,
  http,
  isHex,
  parseAbi,
  RpcRequestError,
  TimeoutError,
  type Transport,
  withRetry,
} from "viem";
import { base, baseSepolia } from "viem/chains";
import { z } from "zod";

export type ContractCall = {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  blockNumber?: bigint;
};

type ReadClientOptions = { rpcUrl: string | readonly string[]; chain?: Chain };

export function rpcError(error: unknown) {
  const cause = error instanceof BaseError && error.walk((entry) => entry instanceof RpcRequestError);
  return cause instanceof RpcRequestError ? cause : undefined;
}

export const alreadyKnown = /already known|transaction already imported/i;
export const nonceTooLow = /nonce too low/i;

function isTerminal(error: Error): boolean {
  const rpc = rpcError(error);
  if (!rpc) return false;
  const details = rpc.details.toLowerCase();
  return (
    rpc.code === ExecutionRevertedError.code ||
    ExecutionRevertedError.nodeMessage.test(details) ||
    alreadyKnown.test(details) ||
    nonceTooLow.test(details)
  );
}

function isTransient(error: unknown): boolean {
  if (!(error instanceof BaseError) || isTerminal(error)) return false;
  const cause = error.walk((entry) => entry instanceof HttpRequestError || entry instanceof TimeoutError);
  if (cause instanceof TimeoutError) return true;
  const rpc = rpcError(error);
  const status = cause instanceof HttpRequestError ? cause.status : rpc?.status;
  if (status !== undefined) return status === 408 || status === 429 || status >= 500;
  return (
    cause instanceof HttpRequestError ||
    (rpc !== undefined &&
      ([429, -32603, -32002, -32005, -32007].includes(rpc.code) ||
        /rate limit|too many requests|temporarily unavailable|overloaded/i.test(rpc.details)))
  );
}

function checkedHttp(
  url: string,
  expectedChainId: number,
  onVerified: () => void,
  onUncertainBroadcast?: () => void,
): Transport {
  const createHttp = http(url, { batch: true, retryCount: 0, timeout: 1_500 });
  let check: Promise<Hex> | undefined;
  return (config) => {
    const node = createHttp(config);
    return custom(
      {
        async request(request: EIP1193Parameters, options?: EIP1193RequestOptions) {
          options?.signal?.throwIfAborted();
          check ??= node
            .request({ method: "eth_chainId" })
            .then((id) => {
              if (!isHex(id)) throw new BaseError("Invalid RPC chain ID");
              const actual = Number(id);
              if (actual !== expectedChainId) {
                throw new BaseError(`Unexpected chain ID: expected ${expectedChainId}, received ${actual}`);
              }
              onVerified();
              return id;
            })
            .catch((error: unknown) => {
              check = undefined;
              throw error;
            });
          const chainId = await check;
          if (request.method === "eth_chainId") return chainId;
          try {
            return await node.request(request, options);
          } catch (error) {
            if (onUncertainBroadcast && request.method === "eth_sendRawTransaction" && isTransient(error)) {
              onUncertainBroadcast();
            }
            throw error;
          }
        },
      },
      { retryCount: 0 },
    )(config);
  };
}

export function createCheckedClient(
  { rpcUrl, chain = baseSepolia }: ReadClientOptions,
  onUncertainBroadcast?: () => void,
) {
  const urls = [...new Set(typeof rpcUrl === "string" ? [rpcUrl] : rpcUrl)];
  if (urls.length === 0) throw new Error("At least one RPC URL is required");

  let chainVerified = false;
  const nodes = urls.map((url) =>
    checkedHttp(
      url,
      chain.id,
      () => {
        chainVerified = true;
      },
      onUncertainBroadcast,
    ),
  );
  const orderedFallback = fallback(nodes, { retryCount: 0, shouldThrow: isTerminal });
  const client = createPublicClient({
    chain,
    transport(config) {
      const transport = orderedFallback(config);
      return custom(
        {
          request: (request: EIP1193Parameters, options?: EIP1193RequestOptions) =>
            // A node's Retry-After header can exceed the server's request budget.
            withRetry(() => transport.request(request, options), {
              retryCount: 2,
              delay: 80,
              shouldRetry: ({ error }) => isTransient(error),
              signal: options?.signal,
            }),
        },
        { retryCount: 0 },
      )(config);
    },
  });

  const reads = {
    getChainId: async () => (chainVerified ? chain.id : client.getChainId()),
    readContract: (request: ContractCall): Promise<unknown> => client.readContract(request),
    getBalance: (request: { address: Address }) => client.getBalance(request),
  };
  return { client, reads };
}

export function createReadClient(options: ReadClientOptions) {
  return createCheckedClient(options).reads;
}

export function createBaseMainnetReadClient(rpcUrl: ReadClientOptions["rpcUrl"]) {
  return createReadClient({ rpcUrl, chain: base });
}

const blockAbi = parseAbi(["function getBlockNumber() view returns (uint256)"]);
const blockSchema = z.bigint().nonnegative();

export async function readSepoliaBlock(readContract: (request: ContractCall) => Promise<unknown>) {
  return blockSchema.parse(
    await readContract({
      address: baseSepolia.contracts.multicall3.address,
      abi: blockAbi,
      functionName: "getBlockNumber",
      args: [],
    }),
  );
}
