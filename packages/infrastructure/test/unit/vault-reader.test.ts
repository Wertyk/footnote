import { footnoteVaultAbi } from "@footnote/contracts-abi";
import { stringToHex, zeroHash } from "viem";
import { expect, it, vi } from "vitest";
import { createVaultReader } from "../../src/index.ts";

const address = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const accession = "0000002488-26-000123";
const exit = "0000002488-26-000191";
const open = {
  cik: 2488n,
  status: 1,
  accession: stringToHex(accession, { size: 32 }),
  version: 1,
  openedAt: 1796165949,
  closedAt: 0,
  closeAccession: zeroHash,
  closeVersion: 0,
  closeReason: 0,
  shares: 100n * 10n ** 18n,
  openPrice: 100n * 10n ** 8n,
  closePrice: 0n,
  openBps: 5011n,
  closeBps: 0n,
  provenance: { modelHash: zeroHash, promptHash: zeroHash, transcriptHash: zeroHash },
};
const closed = {
  ...open,
  status: 2,
  closedAt: 1796165962,
  closeAccession: stringToHex(exit, { size: 32 }),
  closeVersion: 2,
  closeReason: 12,
  closePrice: open.openPrice,
  closeBps: 4467n,
};

it("reads vault metadata and decodes each position with its token symbol", async () => {
  const readContract = vi.fn(
    async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      switch (functionName) {
        case "isReplay":
          return true;
        case "cash":
          return 90_000n * 10n ** 18n;
        case "positionCount":
          return 2n;
        case "position":
          return args[0] === 1n ? closed : open;
        case "tokenOf":
          return token;
        case "symbol":
          return "fpAMD";
        default:
          throw new Error(`Unexpected contract read: ${functionName}`);
      }
    },
  );
  const reader = createVaultReader({ address, getChainId: async () => 84532, readContract });
  expect(await reader.isReplay()).toBe(true);
  expect(await reader.cash()).toBe(90_000n * 10n ** 18n);
  expect(await reader.positions()).toEqual([
    {
      ...closed,
      id: 1n,
      cik: 2488,
      status: "CLOSED",
      accession,
      closeAccession: exit,
      closeReason: "BELOW_THRESHOLD",
      token,
      symbol: "fpAMD",
    },
    {
      ...open,
      id: 2n,
      cik: 2488,
      status: "OPEN",
      accession,
      closeAccession: null,
      closeReason: "OK",
      token,
      symbol: "fpAMD",
    },
  ]);
  expect(readContract).toHaveBeenCalledWith({
    address,
    abi: footnoteVaultAbi,
    functionName: "tokenOf",
    args: [2488n],
  });
  expect(readContract).toHaveBeenCalledWith(
    expect.objectContaining({ address: token, functionName: "symbol", args: [] }),
  );
});

it("rejects reads on the wrong chain before calling the vault", async () => {
  const readContract = vi.fn();
  const reader = createVaultReader({ address, getChainId: async () => 8453, readContract });
  await expect(reader.positions()).rejects.toThrow("Unexpected chain ID");
  expect(readContract).not.toHaveBeenCalled();
});

it("rejects a missing position instead of rendering it as part of the book", async () => {
  const readContract = vi
    .fn()
    .mockResolvedValueOnce(1n)
    .mockResolvedValueOnce({ ...open, status: 0 });
  const reader = createVaultReader({ address, getChainId: async () => 84532, readContract });
  await expect(reader.positions()).rejects.toThrow();
  expect(readContract).toHaveBeenCalledTimes(2);
});
