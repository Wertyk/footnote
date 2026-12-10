import type { EvidenceBundle, Resolution } from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import { stringToHex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createArenaGateway, createGasTank } from "../../src/index.ts";

const address = "0x2222222222222222222222222222222222222222";
const player = "0x1111111111111111111111111111111111111111";
const hash = `0x${"11".repeat(32)}` as const;
const attempt = { player, commitment: hash, cik: 1n, committedAt: 1_796_000_000, status: 1 };
const resolution: Resolution = {
  id: 1n,
  player,
  cik: 1,
  commitment: hash,
  modelHash: hash,
  promptHash: hash,
  transcriptHash: hash,
  decision: "PASS",
  evidenceHash: hash,
  accession: "0001876042-26-000311",
  version: 3,
  deadline: attempt.committedAt + 600,
};
const evidence: EvidenceBundle = {
  current: null,
  prior: null,
  opCurrent: null,
  opPrior: null,
  currentProof: [],
  priorProof: [],
  opCurrentProof: [],
  opPriorProof: [],
  claimedBps: null,
};

describe("createArenaGateway", () => {
  it.each([{ player: "0x1234" }, { commitment: "0x1234" }, { cik: 2n ** 53n }, { committedAt: 2 ** 40 }])(
    "отклоняет некорректное поле попытки %o",
    async (invalid) => {
      const gateway = createArenaGateway({
        address,
        readContract: async () => ({ ...attempt, ...invalid }),
        getChainId: async () => 84532,
        send: async () => "0xaa",
      });

      await expect(gateway.attempt(1n)).rejects.toThrow();
    },
  );

  it("сверяет сеть с заданным id перед каждым вызовом контракта", async () => {
    const expectedChainId = 123;
    const getChainId = vi.fn(async () => 8453).mockResolvedValueOnce(expectedChainId);
    const readContract = vi.fn(async () => attempt);
    const send = vi.fn(async (): Promise<`0x${string}`> => "0xaa");
    const gateway = createArenaGateway({ address, readContract, getChainId, send, expectedChainId });
    await expect(gateway.attempt(1n)).resolves.toMatchObject({ status: "PENDING" });
    await expect(gateway.attempt(1n)).rejects.toThrow(/123/);
    await expect(gateway.resolve(resolution, evidence, "0x12")).rejects.toThrow(/123/);
    await expect(gateway.expire(1n)).rejects.toThrow(/123/);
    expect(getChainId).toHaveBeenCalledTimes(4);
    expect(readContract).toHaveBeenCalledExactlyOnceWith({
      address,
      abi: arenaAbi,
      functionName: "attempt",
      args: [1n],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("подтверждает BUY по полному совпадению с подписанным решением", async () => {
    const resolveBuy: Resolution = { ...resolution, decision: "BUY" };
    const gateway = createArenaGateway({
      address,
      getChainId: async () => 84532,
      send: async () => "0xaa",
      pause: async () => {},
      readContract: async () => ({
        ...attempt,
        status: 2,
        decision: 1,
        direct: false,
        accession: stringToHex(resolveBuy.accession, { size: 32 }),
        version: resolveBuy.version,
        modelHash: resolveBuy.modelHash,
        promptHash: resolveBuy.promptHash,
        transcriptHash: resolveBuy.transcriptHash,
      }),
    });
    await expect(gateway.resolve(resolveBuy, evidence, "0x12")).resolves.toBe("0xaa");
  });
});

describe("createGasTank", () => {
  it("передаёт адрес и сумму в функции клиента", async () => {
    const getBalance = vi.fn(async () => 7n);
    const sendTransaction = vi.fn(async (): Promise<`0x${string}`> => "0xaa");
    const tank = createGasTank({ address, getBalance, sendTransaction });
    const onSigned = vi.fn(async () => {});

    await expect(tank.balanceOf(player)).resolves.toBe(7n);
    expect(getBalance).toHaveBeenCalledExactlyOnceWith({ address: player });
    await expect(tank.ownBalance()).resolves.toBe(7n);
    expect(getBalance).toHaveBeenLastCalledWith({ address });
    await expect(tank.send(player, { amountWei: 5n, keepWei: 10n }, onSigned)).resolves.toBe("0xaa");
    expect(sendTransaction).toHaveBeenCalledExactlyOnceWith({
      to: player,
      value: 5n,
      keepWei: 10n,
      onSigned,
    });
  });
});
