import type { EvidenceBundle } from "@footnote/application";
import { BASE_MAINNET_FEEDS } from "@footnote/contracts-abi";
import { COMPANIES } from "@footnote/domain";
import { stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import {
  createArenaHasher,
  createChainlinkFeed,
  createPriceMirrorGateway,
  createVaultGateway,
} from "../../src/index.ts";

type Call = { address: string; functionName: string; args?: readonly unknown[] };
const NVDA = 1045810;
const fact = { tag: "us-gaap:Revenues", unit: "USD", startDay: 1, endDay: 2, value: 5n };
const evidence: EvidenceBundle = {
  current: fact,
  prior: { ...fact, value: 3n },
  opCurrent: null,
  opPrior: null,
  currentProof: [`0x${"11".repeat(32)}`],
  priorProof: [],
  opCurrentProof: [],
  opPriorProof: [],
  claimedBps: null,
};
const address = "0x2222222222222222222222222222222222222222";
const gate = "0x3333333333333333333333333333333333333333";

describe("createChainlinkFeed: раунды из Base mainnet", () => {
  const feed = (o: { round?: unknown; decimals?: number; description?: string; chainId?: number } = {}) => {
    const calls: Call[] = [];
    return {
      calls,
      feed: createChainlinkFeed({
        feeds: BASE_MAINNET_FEEDS,
        getChainId: async () => o.chainId ?? 8453,
        readContract: async (call: Call) => {
          calls.push(call);
          if (call.functionName === "decimals") return o.decimals ?? 8;
          if (call.functionName === "description") return o.description ?? "Coinbase NVDA";
          return (
            o.round ?? [36893488147419105303n, 15_654_341_562n, 1n, 1_796_160_379n, 36893488147419105303n]
          );
        },
      }),
    };
  };
  it("раунд, цена и время", async () => {
    const f = feed();
    expect(await f.feed.latest(NVDA)).toEqual({
      roundId: 36893488147419105303n,
      answer: 15_654_341_562n,
      updatedAt: 1_796_160_379,
    });
    expect(new Set(f.calls.map((c) => c.address))).toEqual(new Set([BASE_MAINNET_FEEDS[NVDA].feed]));
  });
  it("прошлый раунд по номеру; чужой номер в ответе это ошибка", async () => {
    const at = feed({ round: [7n, 5n, 1n, 100n, 7n] }).feed;
    expect(await at.atRound(NVDA, 7n)).toEqual({ roundId: 7n, answer: 5n, updatedAt: 100 });
    await expect(at.atRound(NVDA, 8n)).rejects.toThrow();
  });
  it("нет фида: null", async () => expect(await feed().feed.latest(2488)).toBeNull());
  it("чужая сеть, другие знаки, другое имя, битый раунд: ошибка, а не цена", async () => {
    await expect(feed({ chainId: 84532 }).feed.latest(NVDA)).rejects.toThrow(/8453/);
    await expect(feed({ decimals: 18 }).feed.latest(NVDA)).rejects.toThrow();
    await expect(feed({ description: "Coinbase AMZN" }).feed.latest(NVDA)).rejects.toThrow();
    for (const bad of [
      [1n, 0n, 1n, 1n, 1n],
      [1n, -5n, 1n, 1n, 1n],
      [1n, 5n, 1n, 0n, 1n],
      [0n, 5n, 1n, 1n, 0n],
    ]) {
      await expect(feed({ round: bad }).feed.latest(NVDA)).rejects.toThrow();
    }
  });
  it("у всех 12 компаний есть фид", () => {
    for (const { cik, ticker } of COMPANIES) {
      expect(BASE_MAINNET_FEEDS[cik as keyof typeof BASE_MAINNET_FEEDS]?.ticker).toBe(ticker);
    }
  });
});

describe("createPriceMirrorGateway", () => {
  const mirror = (round: unknown) => {
    const sent: Call[] = [];
    return {
      sent,
      gateway: createPriceMirrorGateway({
        address,
        getChainId: async () => 84532,
        readContract: async () => round,
        send: async (call: Call) => {
          sent.push(call);
          return "0xaa" as const;
        },
      }),
    };
  };
  it("пустое зеркало это null", async () =>
    expect(
      await mirror({ roundId: 0n, updatedAt: 0, mirroredAt: 0, answer: 0n }).gateway.current(NVDA),
    ).toBeNull());
  it("читает и пишет раунд", async () => {
    const m = mirror({ roundId: 7n, updatedAt: 100, mirroredAt: 101, answer: 5n });
    expect(await m.gateway.current(NVDA)).toEqual({ roundId: 7n, answer: 5n, updatedAt: 100 });
    await m.gateway.mirror(NVDA, { roundId: 8n, answer: 6n, updatedAt: 200 });
    expect(m.sent).toMatchObject([{ address, functionName: "mirror", args: [BigInt(NVDA), 8n, 6n, 200n] }]);
  });
});

describe("createVaultGateway", () => {
  const vault = (o: { answers?: Record<string, unknown>; chainId?: number } = {}) => {
    const reads: Call[] = [];
    const sent: Call[] = [];
    return {
      reads,
      sent,
      gateway: createVaultGateway({
        address,
        gate,
        getChainId: async () => o.chainId ?? 84532,
        readContract: async (call: Call) => {
          reads.push(call);
          return o.answers?.[call.functionName];
        },
        send: async (call: Call) => {
          sent.push(call);
          return "0xaa" as const;
        },
      }),
    };
  };
  it("в списке ли компания", async () => {
    expect(await vault({ answers: { tokenOf: `0x${"00".repeat(20)}` } }).gateway.isListed(NVDA)).toBe(false);
    expect(await vault({ answers: { tokenOf: address } }).gateway.isListed(NVDA)).toBe(true);
  });
  it("открытая позиция или её нет", async () => {
    expect(await vault({ answers: { openPositionOf: 0n } }).gateway.openPosition(NVDA)).toBeNull();
    const position = {
      cik: BigInt(NVDA),
      status: 1,
      openedAt: 1,
      closedAt: 0,
      version: 2,
      closeVersion: 0,
      closeReason: 0,
      accession: stringToHex("0001045810-26-000075", { size: 32 }),
      closeAccession: `0x${"00".repeat(32)}`,
      shares: 1n,
      openPrice: 1n,
      closePrice: 0n,
      openBps: 10_585n,
      closeBps: 0n,
      provenance: {
        modelHash: `0x${"00".repeat(32)}`,
        promptHash: `0x${"00".repeat(32)}`,
        transcriptHash: `0x${"00".repeat(32)}`,
      },
    };
    const v = vault({ answers: { openPositionOf: 4n, position } });
    expect(await v.gateway.openPosition(NVDA)).toEqual({
      id: 4n,
      cik: NVDA,
      accession: "0001045810-26-000075",
      version: 2,
    });
    const alien = vault({ answers: { openPositionOf: 4n, position: { ...position, cik: 5n } } });
    await expect(alien.gateway.openPosition(NVDA)).rejects.toThrow();
    const closed = vault({ answers: { openPositionOf: 4n, position: { ...position, status: 2 } } });
    await expect(closed.gateway.openPosition(NVDA)).rejects.toThrow();
  });
  it("предпросмотр идёт в Gate с порогом мандата", async () => {
    const v = vault({ answers: { evaluate: [3, 12, 5011n] } });
    expect(await v.gateway.preview(NVDA, evidence)).toEqual({ mask: 3, reason: "BELOW_THRESHOLD" });
    expect(v.reads[0]).toMatchObject({ address: gate, functionName: "evaluate" });
    expect([v.reads[0]?.args?.[0], v.reads[0]?.args?.[2]]).toEqual([BigInt(NVDA), 5000n]);
    await expect(
      vault({ answers: { evaluate: [2, 0, 0n] } }).gateway.preview(NVDA, evidence),
    ).rejects.toThrow();
    await expect(
      vault({ answers: { evaluate: [7, 99, 0n] } }).gateway.preview(NVDA, evidence),
    ).rejects.toThrow();
  });
  it("покупка и выход: адрес, функция, доказательство того же вида, что у арены", async () => {
    const v = vault();
    const provenance = {
      modelHash: createArenaHasher().text("m"),
      promptHash: createArenaHasher().text("p"),
      transcriptHash: createArenaHasher().text("t"),
    };
    await v.gateway.open({
      cik: NVDA,
      notionalWei: 10n ** 22n,
      accession: "0001045810-26-000075",
      version: 2,
      evidence,
      provenance,
    });
    await v.gateway.breakThesis(3n, evidence);
    const [open, close] = v.sent;
    expect([open?.address, open?.functionName, ...(open?.args?.slice(0, 4) ?? []), open?.args?.[5]]).toEqual([
      address,
      "open",
      BigInt(NVDA),
      10n ** 22n,
      stringToHex("0001045810-26-000075", { size: 32 }),
      2,
      provenance,
    ]);
    expect([close?.address, close?.functionName, close?.args?.[0]]).toEqual([address, "breakThesis", 3n]);
    expect(open?.args?.[4]).toMatchObject({ hasClaim: false, current: { value: 5n, startDay: 1 } });
    expect(close?.args?.[1]).toEqual(open?.args?.[4]);
  });
  it("чужая сеть запрещена", async () => {
    const v = vault({ chainId: 8453 });
    await expect(v.gateway.breakThesis(3n, evidence)).rejects.toThrow(/84532/);
    expect(v.sent).toEqual([]);
  });
});
