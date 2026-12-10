import { stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import { createArenaReader } from "../../src/index.ts";

const address = "0x2222222222222222222222222222222222222222";
const player = "0x1111111111111111111111111111111111111111";
const h = (b: string) => `0x${b.repeat(32)}` as const;
const raw = {
  player,
  cik: 1876042n,
  committedAt: 1_796_000_000,
  status: 2,
  decision: 1,
  direct: false,
  mask: 3,
  reason: 11,
  actualBps: -5n,
  accession: stringToHex("0001876042-26-000311", { size: 32 }),
  version: 3,
  commitment: h("cc"),
  modelHash: h("01"),
  promptHash: h("02"),
  transcriptHash: h("03"),
};
const reader = (value: unknown, chainId = 84532) => {
  const calls: [string, readonly unknown[]][] = [];
  return {
    calls,
    r: createArenaReader({
      address,
      readContract: async (c) => {
        calls.push([c.functionName, c.args]);
        return value;
      },
      getChainId: async () => chainId,
    }),
  };
};

describe("createArenaReader", () => {
  it("запись целиком", async () => {
    const { r, calls } = reader(raw);
    expect(await r.attempt(7n)).toEqual({
      id: 7n,
      player,
      cik: 1876042,
      committedAt: 1_796_000_000,
      status: "RESOLVED",
      decision: "BUY",
      direct: false,
      mask: 3,
      reason: "WRONG_METRIC",
      actualBps: -5n,
      accession: "0001876042-26-000311",
      version: 3,
      commitment: h("cc"),
      modelHash: h("01"),
      promptHash: h("02"),
      transcriptHash: h("03"),
    });
    expect(calls).toEqual([["attempt", [7n]]]);
  });
  it("нерешённая попытка: accession null", async () => {
    expect(await reader({ ...raw, status: 1, accession: h("00") }).r.attempt(7n)).toMatchObject({
      status: "PENDING",
      accession: null,
      version: null,
    });
  });
  it("range: номера по порядку от from", async () => {
    const { r, calls } = reader([raw, raw]);
    expect((await r.range(5n, 50n)).map((x) => x.id)).toEqual([5n, 6n]);
    expect(calls).toEqual([["attemptsRange", [5n, 50n]]]);
  });
  it("attemptCount", async () => {
    const { r, calls } = reader(52n);
    expect(await r.attemptCount()).toBe(52n);
    expect(calls).toEqual([["attemptCount", []]]);
  });
  it("мусор и чужая сеть это ошибка", async () => {
    await expect(reader({ ...raw, reason: 99 }).r.attempt(7n)).rejects.toThrow();
    await expect(reader({ ...raw, mask: 8 }).r.attempt(7n)).rejects.toThrow();
    await expect(reader(raw, 8453).r.attempt(7n)).rejects.toThrow(/84532/);
    await expect(reader([raw], 8453).r.range(1n, 1n)).rejects.toThrow(/84532/);
  });
});
