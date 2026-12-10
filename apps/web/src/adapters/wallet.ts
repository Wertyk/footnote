import { CommitRejected, type PlayerWallet } from "@footnote/application";
import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { BaseError, decodeEventLog, type Hex, UserRejectedRequestError } from "viem";

type CommitRequest = {
  address: typeof BASE_SEPOLIA.arena;
  abi: typeof arenaAbi;
  functionName: "commit";
  args: readonly [bigint, Hex];
  chainId: typeof BASE_SEPOLIA.chainId;
  dataSuffix?: Hex;
};

type Receipt = {
  status: "success" | "reverted";
  logs: readonly {
    address: Hex;
    data: Hex;
    topics: readonly (Hex | Hex[] | null)[];
  }[];
};

export type WalletPorts = {
  address: Hex;
  chainId(): Promise<number>;
  switchChain(chainId: number): Promise<unknown>;
  write(request: CommitRequest): Promise<Hex>;
  receipt(tx: Hex): Promise<Receipt>;
  onBroadcast?(): void;
  dataSuffix?: Hex;
};

export function isWalletRejection(error: unknown): boolean {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error)) {
    if (error instanceof UserRejectedRequestError || ("code" in error && error.code === 4001)) return true;
    seen.add(error);
    error = error.cause;
  }
  return false;
}

export function createPlayerWallet({
  address,
  chainId,
  switchChain,
  write,
  receipt,
  onBroadcast,
  dataSuffix,
}: WalletPorts): PlayerWallet {
  return {
    address,
    async commit(cik, commitment) {
      const company = BigInt(cik);
      let tx: Hex;
      try {
        if ((await chainId()) !== BASE_SEPOLIA.chainId) await switchChain(BASE_SEPOLIA.chainId);
        tx = await write({
          address: BASE_SEPOLIA.arena,
          abi: arenaAbi,
          functionName: "commit",
          args: [company, commitment],
          chainId: BASE_SEPOLIA.chainId,
          ...(dataSuffix === undefined ? {} : { dataSuffix }),
        });
      } catch (error) {
        if (isWalletRejection(error))
          throw new CommitRejected("The wallet request was declined", { cause: error });
        throw error;
      }

      onBroadcast?.();
      const result = await receipt(tx);
      if (result.status !== "success") throw new Error("The commit transaction reverted");
      for (const log of result.logs) {
        if (log.address.toLowerCase() !== BASE_SEPOLIA.arena.toLowerCase()) continue;
        const [topic, ...rest] = log.topics;
        if (typeof topic !== "string" || !rest.every((item) => typeof item === "string")) continue;
        try {
          const { args } = decodeEventLog({
            abi: arenaAbi,
            eventName: "Committed",
            data: log.data,
            topics: [topic, ...rest],
          });
          if (
            args.player.toLowerCase() === address.toLowerCase() &&
            args.cik === company &&
            args.commitment.toLowerCase() === commitment.toLowerCase()
          ) {
            return { id: args.id, tx };
          }
        } catch (error) {
          if (!(error instanceof BaseError)) throw error;
        }
      }
      throw new Error("The transaction has no matching Arena commit");
    },
  };
}
