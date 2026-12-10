import type { PriceFeed, PriceMirrorGateway, PriceRound } from "@footnote/application";
import { BASE_MAINNET_FEEDS, priceMirrorAbi } from "@footnote/contracts-abi";
import { type Address, parseAbi, zeroAddress } from "viem";
import { base, baseSepolia } from "viem/chains";
import { z } from "zod";
import { addressSchema, type ContractReads, checkChain } from "./contract-access.ts";
import type { SendContract } from "./sender.ts";

const roundOutputs = "returns (uint80, int256, uint256, uint256, uint80)";
const chainlinkAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  `function latestRoundData() view ${roundOutputs}`,
  `function getRoundData(uint80 roundId) view ${roundOutputs}`,
]);

const maxRoundId = 2n ** 80n - 1n;
const maxMirrorAnswer = 2n ** 96n - 1n;
const maxTimestamp = 2 ** 40 - 1;
const answerSchema = z.bigint().positive().max(maxMirrorAnswer);
const mainnetRoundSchema = z.tuple([
  z.bigint().positive().max(maxRoundId),
  answerSchema,
  z.bigint().nonnegative(),
  z.bigint().positive().max(BigInt(maxTimestamp)).transform(Number),
  z.bigint().nonnegative().max(maxRoundId),
]);
const mirrorRoundSchema = z.object({
  roundId: z.bigint().nonnegative().max(maxRoundId),
  updatedAt: z.int().nonnegative().max(maxTimestamp),
  answer: z.bigint().nonnegative().max(maxMirrorAnswer),
});
const validPrice = z.object({ updatedAt: z.int().positive().max(maxTimestamp), answer: answerSchema });

type FeedDirectory = Readonly<Partial<Record<number, { ticker: string; feed: Address }>>>;

type ChainlinkFeed = PriceFeed & {
  feedAddress(cik: number): Address | null;
  atRound(cik: number, roundId: bigint): Promise<PriceRound | null>;
};

export function createChainlinkFeed({
  feeds = BASE_MAINNET_FEEDS,
  getChainId,
  readContract,
}: ContractReads & { feeds?: FeedDirectory }): ChainlinkFeed {
  async function readRound(cik: number, requestedId?: bigint): Promise<PriceRound | null> {
    const feed = feeds[cik];
    if (!feed) return null;
    await checkChain(getChainId, base.id);
    const contract = { address: addressSchema.parse(feed.feed), abi: chainlinkAbi };
    const [decimals, description] = await Promise.all([
      readContract({ ...contract, functionName: "decimals", args: [] }),
      readContract({ ...contract, functionName: "description", args: [] }),
    ]);
    if (decimals !== 8 || description !== `Coinbase ${feed.ticker}`) {
      throw new Error(`Unexpected Chainlink feed metadata for ${feed.ticker}`);
    }

    const [roundId, answer, , updatedAt] = mainnetRoundSchema.parse(
      await readContract(
        requestedId === undefined
          ? { ...contract, functionName: "latestRoundData", args: [] }
          : { ...contract, functionName: "getRoundData", args: [requestedId] },
      ),
    );
    if (requestedId !== undefined && roundId !== requestedId) {
      throw new Error("Chainlink returned a different round ID");
    }
    return { roundId, answer, updatedAt };
  }

  return {
    feedAddress: (cik) => feeds[cik]?.feed ?? null,
    latest: readRound,
    atRound: readRound,
  };
}

type MirrorGateway = PriceMirrorGateway & {
  feedOf(cik: number): Promise<Address | null>;
  setFeed(cik: number, feed: Address): ReturnType<SendContract>;
};

export function createPriceMirrorGateway({
  address,
  getChainId,
  readContract,
  send,
}: ContractReads & { address: string; send?: SendContract }): MirrorGateway {
  const contract = { address: addressSchema.parse(address), abi: priceMirrorAbi };

  async function read(functionName: "roundOf" | "feedOf", cik: number): Promise<unknown> {
    await checkChain(getChainId, baseSepolia.id);
    return readContract({ ...contract, functionName, args: [BigInt(cik)] });
  }

  async function write(functionName: "mirror" | "setFeed", args: readonly unknown[]) {
    await checkChain(getChainId, baseSepolia.id);
    if (!send) throw new Error("PriceMirror requires a transaction sender");
    return send({ ...contract, functionName, args });
  }

  return {
    async current(cik) {
      const round = mirrorRoundSchema.parse(await read("roundOf", cik));
      if (round.roundId === 0n) return null;
      validPrice.parse(round);
      return round;
    },
    mirror: (cik, { roundId, answer, updatedAt }) =>
      write("mirror", [BigInt(cik), roundId, answer, BigInt(updatedAt)]),
    async feedOf(cik) {
      const feed = addressSchema.parse(await read("feedOf", cik));
      return feed === zeroAddress ? null : feed;
    },
    setFeed: (cik, feed) => write("setFeed", [BigInt(cik), addressSchema.parse(feed)]),
  };
}
