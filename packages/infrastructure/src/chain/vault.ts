import { type Hex, MANDATE_BPS, type Vault } from "@footnote/application";
import { footnoteVaultAbi } from "@footnote/contracts-abi";
import { hexToString, parseAbi, stringToHex, zeroAddress, zeroHash } from "viem";
import { baseSepolia } from "viem/chains";
import { z } from "zod";
import { addressSchema, type ContractReads, checkChain } from "./contract-access.ts";
import { toContractEvidence } from "./evidence.ts";
import { createThesisGateReader, gateReasonSchema } from "./gate.ts";
import type { SendContract } from "./sender.ts";

const idSchema = z.bigint().nonnegative();
const hashSchema = z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value));
const accessionSchema = z.string().regex(/^\d{10}-\d{2}-\d{6}$/);
const parseAccession = (value: Hex) => accessionSchema.parse(hexToString(value, { size: 32 }));
const positionSchema = z.object({
  cik: z.bigint().positive().max(BigInt(Number.MAX_SAFE_INTEGER)).transform(Number),
  status: z.literal([1, 2]).transform((status) => (status === 1 ? "OPEN" : "CLOSED")),
  accession: hashSchema.transform(parseAccession),
  version: z.uint32().min(1),
});
const positionDetailsSchema = positionSchema.extend({
  openedAt: z.int().positive(),
  closedAt: z.int().nonnegative(),
  closeVersion: z.uint32(),
  closeAccession: hashSchema.transform((value) => (value === zeroHash ? null : parseAccession(value))),
  closeReason: gateReasonSchema,
  shares: z.bigint().positive(),
  openPrice: z.bigint().positive(),
  closePrice: z.bigint().nonnegative(),
  openBps: z.bigint(),
  closeBps: z.bigint(),
  provenance: z.object({ modelHash: hashSchema, promptHash: hashSchema, transcriptHash: hashSchema }),
});
const tokenAbi = parseAbi(["function symbol() view returns (string)"]);

export function createVaultReader({
  address,
  getChainId,
  readContract,
}: ContractReads & { address: string }) {
  const contract = { address: addressSchema.parse(address), abi: footnoteVaultAbi };

  async function read(
    functionName: "isReplay" | "cash" | "positionCount" | "position" | "tokenOf",
    args: readonly bigint[] = [],
  ) {
    await checkChain(getChainId, baseSepolia.id);
    return readContract({ ...contract, functionName, args });
  }

  async function readPosition(id: bigint) {
    const position = positionDetailsSchema.parse(await read("position", [id]));
    const token = addressSchema.parse(await read("tokenOf", [BigInt(position.cik)]));
    if (token === zeroAddress) throw new Error("FootnoteVault position has no listed token");
    await checkChain(getChainId, baseSepolia.id);
    const symbol = z
      .string()
      .min(1)
      .parse(await readContract({ address: token, abi: tokenAbi, functionName: "symbol", args: [] }));
    return { id, ...position, token, symbol };
  }

  return {
    isReplay: async () => z.boolean().parse(await read("isReplay")),
    cash: async () => idSchema.parse(await read("cash")),
    async positions() {
      const count = idSchema.parse(await read("positionCount"));
      const positions: ReturnType<typeof readPosition>[] = [];
      for (let id = 1n; id <= count; id++) positions.push(readPosition(id));
      return Promise.all(positions);
    },
  };
}

export function createVaultGateway({
  address,
  gate,
  getChainId,
  readContract,
  send,
}: ContractReads & { address: string; gate?: string; send?: SendContract }) {
  const contract = { address: addressSchema.parse(address), abi: footnoteVaultAbi };
  const gateAddress = gate === undefined ? undefined : addressSchema.parse(gate);

  async function read(
    functionName:
      | "tokenOf"
      | "openPositionOf"
      | "position"
      | "positionCount"
      | "registry"
      | "gate"
      | "prices"
      | "isReplay",
    args: readonly bigint[] = [],
  ) {
    await checkChain(getChainId, baseSepolia.id);
    return readContract({ ...contract, functionName, args });
  }

  async function write(functionName: "list" | "open" | "breakThesis", args: readonly unknown[]) {
    await checkChain(getChainId, baseSepolia.id);
    if (!send) throw new Error("FootnoteVault requires a transaction sender");
    return send({ ...contract, functionName, args });
  }

  return {
    async isListed(cik) {
      return addressSchema.parse(await read("tokenOf", [BigInt(cik)])) !== zeroAddress;
    },
    async openPosition(cik) {
      const id = idSchema.parse(await read("openPositionOf", [BigInt(cik)]));
      if (id === 0n) return null;
      const position = positionSchema.parse(await read("position", [id]));
      if (position.cik !== cik || position.status !== "OPEN") {
        throw new Error("FootnoteVault returned an inconsistent open position");
      }
      return { id, cik, accession: position.accession, version: position.version };
    },
    async preview(cik, evidence) {
      const address = gateAddress ?? addressSchema.parse(await read("gate"));
      const reader = createThesisGateReader({ address, getChainId, readContract });
      const { mask, reason } = await reader.evaluate(cik, evidence, MANDATE_BPS);
      return { mask, reason };
    },
    open: ({ cik, notionalWei, accession, version, evidence, provenance }) =>
      write("open", [
        BigInt(cik),
        notionalWei,
        stringToHex(accessionSchema.parse(accession), { size: 32 }),
        version,
        toContractEvidence(evidence),
        provenance,
      ]),
    breakThesis: (id, evidence) => write("breakThesis", [id, toContractEvidence(evidence)]),
    list: (cik: number, ticker: string) => write("list", [BigInt(cik), ticker]),
    registryAddress: async () => addressSchema.parse(await read("registry")),
    gateAddress: async () => addressSchema.parse(await read("gate")),
    pricesAddress: async () => addressSchema.parse(await read("prices")),
    isReplay: async () => z.boolean().parse(await read("isReplay")),
    async latestPosition(cik: number) {
      const count = idSchema.parse(await read("positionCount"));
      for (let id = count; id > 0n; id--) {
        const raw = await read("position", [id]);
        if (positionSchema.parse(raw).cik === cik) return { id, ...positionDetailsSchema.parse(raw) };
      }
      return null;
    },
  } satisfies Vault & {
    list(cik: number, ticker: string): Promise<Hex>;
    registryAddress(): Promise<Hex>;
    gateAddress(): Promise<Hex>;
    pricesAddress(): Promise<Hex>;
    isReplay(): Promise<boolean>;
    latestPosition(cik: number): Promise<(z.infer<typeof positionDetailsSchema> & { id: bigint }) | null>;
  };
}
