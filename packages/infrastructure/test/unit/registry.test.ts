import { factRegistryAbi } from "@footnote/contracts-abi";
import { stringToHex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createRegistryHistory, createRegistryReader } from "../../src/index.ts";

const address = "0x1111111111111111111111111111111111111111";
const zero = `0x${"00".repeat(32)}`;

it("reads the requested immutable filing by padded accession and uint32 version", async () => {
  const accession = "0000000002-26-000001";
  const encoded = stringToHex(accession, { size: 32 });
  const recorded = {
    cik: 2n,
    accession: encoded,
    form: 1,
    periodEndDay: 20_660,
    filedDay: 20_691,
    version: 3,
    root: `0x${"11".repeat(32)}`,
    sourceHash: `0x${"22".repeat(32)}`,
  };
  const readContract = vi.fn(async () => recorded);
  readContract.mockResolvedValueOnce({ ...recorded, root: zero });
  const history = createRegistryHistory({ address, readContract, getChainId: async () => 84532 });
  expect(await history.filingAt(accession, 2)).toBeNull();
  expect(await history.filingAt(accession, 3)).toEqual({ ...recorded, cik: 2, accession });
  expect(readContract.mock.calls).toEqual([
    [{ address, abi: factRegistryAbi, functionName: "filingAt", args: [encoded, 2] }],
    [{ address, abi: factRegistryAbi, functionName: "filingAt", args: [encoded, 3] }],
  ]);
});

describe("createRegistryReader", () => {
  it("читает latest(uint64) и принимает нулевой ответ контракта", async () => {
    const readContract = vi.fn(async () => ({
      cik: 0n,
      accession: zero,
      form: 0,
      periodEndDay: 0,
      filedDay: 0,
      version: 0,
      root: zero,
      sourceHash: zero,
    }));
    const reader = createRegistryReader({ address, readContract, getChainId: async () => 84532 });
    expect(await reader.latest(1)).toBeNull();
    expect(readContract).toHaveBeenCalledExactlyOnceWith({
      address,
      abi: factRegistryAbi,
      functionName: "latest",
      args: [1n],
    });
  });

  it("проверяет сеть перед каждым чтением контракта", async () => {
    const readContract = vi.fn(async () => ({ root: zero }));
    const getChainId = vi.fn(async () => 8453).mockResolvedValueOnce(84532);
    const reader = createRegistryReader({ address, readContract, getChainId });
    expect(await reader.latest(1)).toBeNull();
    await expect(reader.latest(1)).rejects.toThrow(/84532/);
    expect(readContract).toHaveBeenCalledTimes(1);
  });

  it("отклоняет ненулевое заполнение bytes32 после accession", async () => {
    const accession = `0x${Buffer.from("0000000002-26-000001").toString("hex").padEnd(62, "0")}01`;
    const reader = createRegistryReader({
      address,
      getChainId: async () => 84532,
      readContract: async () => ({
        cik: 1n,
        accession,
        form: 1,
        periodEndDay: 20_660,
        filedDay: 20_691,
        version: 1,
        root: `0x${"11".repeat(32)}`,
        sourceHash: `0x${"22".repeat(32)}`,
      }),
    });
    await expect(reader.latest(1)).rejects.toThrow(/accession/i);
  });
});
