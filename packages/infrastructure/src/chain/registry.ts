import type {
  ComputedFiling,
  PublishedFiling,
  RegistryAttestor,
  RegistryHistory,
  RegistryPublisher,
  RegistryReader,
  RegistryState,
} from "@footnote/application";
import { factRegistryAbi } from "@footnote/contracts-abi";
import type { PinnedTags } from "@footnote/domain";
import {
  type Address,
  createPublicClient,
  type Hex,
  hexToString,
  http,
  isAddress,
  keccak256,
  stringToHex,
  zeroHash,
} from "viem";
import { baseSepolia } from "viem/chains";
import { z } from "zod";
import type { SendContract } from "./sender.ts";

type LatestCall = {
  functionName: "latest";
  args: readonly [bigint];
};
type FilingAtCall = { functionName: "filingAt"; args: readonly [Hex, number] };
type StateCall =
  | LatestCall
  | { functionName: "pendingOf"; args: readonly [Hex] }
  | { functionName: "tagsOf"; args: readonly [bigint] };

type RegistryReadOptions<Call extends StateCall | FilingAtCall> = {
  address: string;
  readContract: (request: { address: Address; abi: typeof factRegistryAbi } & Call) => Promise<unknown>;
  getChainId: () => Promise<number>;
  expectedChainId?: number;
};

type RegistryWriteOptions = { address: string; send: SendContract };

const addressSchema = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value),
  "FACT_REGISTRY_ADDRESS must be a valid Ethereum address",
);
const bytes32Schema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value),
  "Expected a 0x-prefixed 32-byte hexadecimal value",
);
const accessionSchema = z.string().regex(/^\d{10}-\d{2}-\d{6}$/, "Invalid SEC accession");
const filingSchema = z.object({
  cik: z.bigint().positive().max(BigInt(Number.MAX_SAFE_INTEGER)).transform(Number),
  accession: bytes32Schema.transform((value) => hexToString(value, { size: 32 })).pipe(accessionSchema),
  form: z.literal([1, 2, 3, 4]),
  periodEndDay: z.uint32(),
  filedDay: z.uint32(),
  version: z.uint32().min(1),
  root: bytes32Schema,
  sourceHash: bytes32Schema,
});
const rootSchema = filingSchema.pick({ root: true });
const cikSchema = z.int().positive();
const tagHashesSchema = z.tuple([bytes32Schema, bytes32Schema]);
const nonzeroHashSchema = bytes32Schema.refine((value) => value !== zeroHash, "Expected a nonzero hash");
const filingWriteSchema = filingSchema
  .omit({ version: true })
  .extend({
    cik: cikSchema,
    accession: accessionSchema,
    periodEndDay: z.uint32().min(1),
    root: nonzeroHashSchema,
    sourceHash: nonzeroHashSchema,
  })
  .refine(({ filedDay, periodEndDay }) => filedDay >= periodEndDay, {
    path: ["filedDay"],
    message: "Filing date must be on or after the period end",
  });
const tagSchema = z.string().regex(/^\S+$/, "Expected a nonempty tag without whitespace");
const tagsSchema = z.object({ revenue: tagSchema, operatingIncome: tagSchema });

function createRegistryRead<Call extends StateCall | FilingAtCall>({
  address,
  readContract,
  getChainId,
  expectedChainId = baseSepolia.id,
}: RegistryReadOptions<Call>) {
  const contractAddress = addressSchema.parse(address);
  return async (call: Call): Promise<unknown> => {
    const chainId = await getChainId();
    if (chainId !== expectedChainId) {
      throw new Error(`Unexpected chain ID: expected ${expectedChainId}, received ${chainId}`);
    }
    return readContract({ address: contractAddress, abi: factRegistryAbi, ...call });
  };
}

function parseFiling(raw: unknown): PublishedFiling | null {
  if (rootSchema.parse(raw).root === zeroHash) return null;
  return filingSchema.parse(raw);
}

function latestReader(read: (call: LatestCall) => Promise<unknown>): RegistryReader {
  return {
    async latest(cik) {
      const requestedCik = BigInt(cikSchema.parse(cik));
      return parseFiling(await read({ functionName: "latest", args: [requestedCik] }));
    },
  };
}

export function createRegistryReader(options: RegistryReadOptions<LatestCall>): RegistryReader {
  return latestReader(createRegistryRead(options));
}

export function createRegistryHistory(options: RegistryReadOptions<FilingAtCall>): RegistryHistory {
  const read = createRegistryRead(options);
  return {
    async filingAt(accession, version) {
      const encoded = stringToHex(accessionSchema.parse(accession), { size: 32 });
      return parseFiling(
        await read({ functionName: "filingAt", args: [encoded, z.uint32().parse(version)] }),
      );
    },
  };
}

export function createRegistryState(options: RegistryReadOptions<StateCall>): RegistryState {
  const read = createRegistryRead(options);
  return {
    ...latestReader(read),
    async pending(accession) {
      const encoded = stringToHex(accessionSchema.parse(accession), { size: 32 });
      return parseFiling(await read({ functionName: "pendingOf", args: [encoded] }));
    },
    async tagHashes(cik) {
      const requestedCik = BigInt(cikSchema.parse(cik));
      const [revenue, operatingIncome] = tagHashesSchema.parse(
        await read({ functionName: "tagsOf", args: [requestedCik] }),
      );
      if (revenue === zeroHash && operatingIncome === zeroHash) return null;
      if (revenue === zeroHash || operatingIncome === zeroHash)
        throw new Error("FactRegistry returned incomplete tag hashes");
      return { revenue, operatingIncome };
    },
  };
}

export function createBaseSepoliaRegistryReader({
  address,
  rpcUrl,
}: {
  address: string;
  rpcUrl: string;
}): RegistryReader {
  const client = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl) });
  return createRegistryReader({
    address,
    readContract: (request) => client.readContract(request),
    getChainId: () => client.getChainId(),
  });
}

function createRegistryWriter({ address, send }: RegistryWriteOptions) {
  const contractAddress = addressSchema.parse(address);
  return {
    async filing(functionName: "propose" | "confirm", filing: ComputedFiling) {
      const input = filingWriteSchema.parse(filing);
      const tuple = {
        ...input,
        cik: BigInt(input.cik),
        accession: stringToHex(input.accession, { size: 32 }),
        version: 0,
      };
      return send({ address: contractAddress, abi: factRegistryAbi, functionName, args: [tuple] });
    },
    async tags(functionName: "proposeTags" | "confirmTags", cik: number, tags: PinnedTags) {
      const companyCik = BigInt(cikSchema.parse(cik));
      const { revenue, operatingIncome } = tagsSchema.parse(tags);
      return send({
        address: contractAddress,
        abi: factRegistryAbi,
        functionName,
        args: [companyCik, keccak256(stringToHex(revenue)), keccak256(stringToHex(operatingIncome))],
      });
    },
  };
}

export function createRegistryPublisher(options: RegistryWriteOptions): RegistryPublisher {
  const writer = createRegistryWriter(options);
  return {
    propose: (filing) => writer.filing("propose", filing),
    proposeTags: (cik, tags) => writer.tags("proposeTags", cik, tags),
  };
}

export function createRegistryAttestor(options: RegistryWriteOptions): RegistryAttestor {
  const writer = createRegistryWriter(options);
  return {
    confirm: (filing) => writer.filing("confirm", filing),
    confirmTags: (cik, tags) => writer.tags("confirmTags", cik, tags),
  };
}
