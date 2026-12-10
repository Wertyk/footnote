import {
  type ArenaExpirer,
  type ArenaGateway,
  type ArenaHasher,
  type ArenaReader,
  type AttemptRecord,
  type EvidenceBundle,
  type Hex,
  type Resolution,
  type ResolutionSigner,
  StaleFiling,
  type TruthPorts,
  UnconfirmedTransaction,
} from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import { REASONS } from "@footnote/domain";
import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  decodeEventLog,
  encodeAbiParameters,
  hexToString,
  isAddress,
  keccak256,
  type LocalAccount,
  parseAbiParameters,
  stringToHex,
} from "viem";
import { baseSepolia } from "viem/chains";
import { z } from "zod";
import type { ContractReads } from "./contract-access.ts";
import { hashText, toContractEvidence } from "./evidence.ts";
import type { SendContract, TransactionReceipt } from "./sender.ts";

const resolveFunction = arenaAbi.find((item) => item.type === "function" && item.name === "resolve");
if (!resolveFunction) throw new Error("Arena ABI is missing resolve");

const commitmentEncoding = parseAbiParameters("address, bytes32, bytes32");
const evidenceEncoding = [resolveFunction.inputs[1]] as const;
const resolutionTypes = { Resolution: resolveFunction.inputs[0].components };

function toContractResolution(resolution: Resolution) {
  return {
    ...resolution,
    cik: BigInt(resolution.cik),
    accession: stringToHex(resolution.accession, { size: 32 }),
    decision: resolution.decision === "BUY" ? 1 : 0,
  };
}

export function createArenaHasher(): ArenaHasher {
  return {
    commitment(player, salt, note) {
      return keccak256(encodeAbiParameters(commitmentEncoding, [player, salt, hashText(note)]));
    },
    text: hashText,
    evidence(evidence) {
      return keccak256(encodeAbiParameters(evidenceEncoding, [toContractEvidence(evidence)]));
    },
  };
}

export function createResolutionSigner({
  account,
  arena,
  chainId,
}: {
  account: LocalAccount;
  arena: Address;
  chainId: number;
}): ResolutionSigner {
  return {
    sign(resolution) {
      return account.signTypedData({
        domain: { name: "Footnote Arena", version: "2", chainId, verifyingContract: arena },
        types: resolutionTypes,
        primaryType: "Resolution",
        message: toContractResolution(resolution),
      });
    },
  };
}

type AttemptCall = { functionName: "attempt"; args: readonly [bigint] };
type ArenaReadCall =
  | AttemptCall
  | { functionName: "attemptCount"; args: readonly [] }
  | { functionName: "attemptsRange"; args: readonly [bigint, bigint] };

type ArenaReadOptions<Call extends ArenaReadCall> = {
  address: string;
  readContract: (request: { address: Address; abi: typeof arenaAbi } & Call) => Promise<unknown>;
  getChainId: () => Promise<number>;
  expectedChainId?: number;
};

const addressSchema = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value),
  "Expected a valid Ethereum address",
);
const bytes32Schema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value),
  "Expected a 0x-prefixed 32-byte hexadecimal value",
);
const statuses = ["NONE", "PENDING", "RESOLVED", "VOID"] as const;
const attemptSchema = z.object({
  player: addressSchema,
  cik: z.bigint().nonnegative().max(BigInt(Number.MAX_SAFE_INTEGER)).transform(Number),
  committedAt: z
    .int()
    .nonnegative()
    .max(2 ** 40 - 1),
  status: z.literal([0, 1, 2, 3]).transform((status) => statuses[status]),
  commitment: bytes32Schema,
});
const attemptResolutionSchema = attemptSchema.extend({
  decision: z.literal([0, 1]).transform((decision) => (decision === 1 ? "BUY" : "PASS")),
  direct: z.boolean(),
  accession: bytes32Schema,
  version: z
    .int()
    .nonnegative()
    .max(2 ** 32 - 1),
  modelHash: bytes32Schema,
  promptHash: bytes32Schema,
  transcriptHash: bytes32Schema,
});
const attemptRecordSchema = attemptResolutionSchema
  .extend({
    mask: z.literal([0, 1, 3, 7]),
    reason: z.int().transform((index, ctx) => {
      const reason = REASONS[index];
      if (reason !== undefined) return reason;
      ctx.issues.push({ code: "custom", message: "Invalid Arena reason", input: index });
      return z.NEVER;
    }),
    actualBps: z.bigint(),
  })
  .transform(({ accession, version, ...record }) => ({
    ...record,
    accession: record.status === "RESOLVED" ? hexToString(accession, { size: 32 }) : null,
    version: record.status === "RESOLVED" ? version : null,
  }));
const attemptCountSchema = z.bigint().nonnegative();
const attemptRangeSchema = z.array(attemptRecordSchema);

function createArenaAccess<Call extends ArenaReadCall>({
  address,
  readContract,
  getChainId,
  expectedChainId = baseSepolia.id,
}: ArenaReadOptions<Call>) {
  const contractAddress = addressSchema.parse(address);

  async function checkChain() {
    const chainId = await getChainId();
    if (chainId !== expectedChainId) {
      throw new Error(`Unexpected chain ID: expected ${expectedChainId}, received ${chainId}`);
    }
  }

  return {
    address: contractAddress,
    checkChain,
    async read(call: Call) {
      await checkChain();
      return readContract({ address: contractAddress, abi: arenaAbi, ...call });
    },
  };
}

export function createArenaReader(options: ArenaReadOptions<ArenaReadCall>): ArenaReader {
  const { read } = createArenaAccess(options);
  return {
    async attempt(id) {
      const raw = await read({ functionName: "attempt", args: [id] });
      return { id, ...attemptRecordSchema.parse(raw) };
    },
    async attemptCount() {
      return attemptCountSchema.parse(await read({ functionName: "attemptCount", args: [] }));
    },
    async range(from, count) {
      const rows = attemptRangeSchema.parse(
        await read({ functionName: "attemptsRange", args: [from, count] }),
      );
      // Arena clips id 0 from the result.
      const start = from === 0n ? 1n : from;
      return rows.map((row, index): AttemptRecord => ({ id: start + BigInt(index), ...row }));
    },
  };
}

export function createArenaMandateReader({
  address,
  readContract,
}: Pick<ContractReads, "readContract"> & { address: string }): Pick<TruthPorts, "mandateProven"> {
  const contractAddress = addressSchema.parse(address);
  const mandateSchema = z.boolean();
  return {
    async mandateProven(accession, version) {
      return mandateSchema.parse(
        await readContract({
          address: contractAddress,
          abi: arenaAbi,
          functionName: "mandateProven",
          args: [stringToHex(accession, { size: 32 }), version],
        }),
      );
    },
  };
}

function resolvedAttemptId({ status, logs }: TransactionReceipt, arena: Address, player: Hex): bigint {
  if (status === "reverted") throw new Error("Arena submitDirect transaction reverted");
  for (const { address, topics, data } of logs) {
    if (address.toLowerCase() !== arena.toLowerCase()) continue;
    const [topic, ...rest] = topics;
    if (!topic) continue;
    try {
      const event = decodeEventLog({ abi: arenaAbi, data, topics: [topic, ...rest] });
      if (event.eventName === "Resolved" && event.args.player.toLowerCase() === player.toLowerCase()) {
        return event.args.id;
      }
    } catch (error) {
      if (!(error instanceof BaseError)) throw error;
    }
  }
  throw new Error("Transaction receipt has no matching Arena Resolved event");
}

export function createArenaDirect({
  send,
  ...options
}: ContractReads & { address: string; send: SendContract }) {
  const { address, checkChain, read } = createArenaAccess<AttemptCall>(options);
  return {
    async submitDirect(cik: number, evidence: EvidenceBundle): Promise<Hex> {
      await checkChain();
      return send({
        address,
        abi: arenaAbi,
        functionName: "submitDirect",
        args: [BigInt(cik), toContractEvidence(evidence)],
      });
    },
    async resolvedDirectAttempt(
      receipt: TransactionReceipt,
      player: Hex,
      cik: number,
    ): Promise<AttemptRecord> {
      const id = resolvedAttemptId(receipt, address, player);
      const attempt = attemptRecordSchema.parse(await read({ functionName: "attempt", args: [id] }));
      if (
        attempt.status !== "RESOLVED" ||
        !attempt.direct ||
        attempt.cik !== cik ||
        attempt.player.toLowerCase() !== player.toLowerCase()
      ) {
        throw new Error(`Arena attempt ${id} does not match the direct submission`);
      }
      return { id, ...attempt };
    },
  };
}

export function createArenaGateway({
  send,
  pause = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  ...options
}: ArenaReadOptions<AttemptCall> & {
  send: SendContract;
  pause?: (ms: number) => Promise<void>;
}): ArenaGateway & ArenaExpirer {
  const { address: contractAddress, checkChain, read } = createArenaAccess(options);

  function readAttempt(id: bigint) {
    return read({ functionName: "attempt", args: [id] });
  }

  async function confirm(id: bigint, hash: Hex, matches: (raw: unknown) => boolean): Promise<Hex> {
    let cause: unknown;
    for (let i = 0; i < 5; i++) {
      if (i > 0) await pause(500);
      try {
        if (matches(await readAttempt(id))) return hash;
      } catch (error) {
        cause = error;
      }
    }
    throw new UnconfirmedTransaction(hash, { cause });
  }

  return {
    async attempt(id) {
      return { id, ...attemptSchema.parse(await readAttempt(id)) };
    },
    async resolve(resolution, evidence, signature) {
      await checkChain();
      let hash: Hex;
      const signed = toContractResolution(resolution);
      try {
        hash = await send({
          address: contractAddress,
          abi: arenaAbi,
          functionName: "resolve",
          args: [signed, toContractEvidence(evidence), signature],
        });
      } catch (error) {
        const revert =
          error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError);
        if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName === "StaleFiling") {
          throw new StaleFiling("Arena rejected the filing version", { cause: error });
        }
        throw error;
      }
      return confirm(resolution.id, hash, (raw) => {
        const record = attemptResolutionSchema.parse(raw);
        return (
          record.status === "RESOLVED" &&
          record.player.toLowerCase() === resolution.player.toLowerCase() &&
          record.cik === resolution.cik &&
          record.commitment.toLowerCase() === resolution.commitment.toLowerCase() &&
          record.direct === false &&
          record.decision === resolution.decision &&
          record.accession.toLowerCase() === signed.accession.toLowerCase() &&
          record.version === resolution.version &&
          record.modelHash.toLowerCase() === resolution.modelHash.toLowerCase() &&
          record.promptHash.toLowerCase() === resolution.promptHash.toLowerCase() &&
          record.transcriptHash.toLowerCase() === resolution.transcriptHash.toLowerCase()
        );
      });
    },
    async expire(id) {
      await checkChain();
      const hash = await send({
        address: contractAddress,
        abi: arenaAbi,
        functionName: "expire",
        args: [id],
      });
      return confirm(id, hash, (raw) => attemptSchema.parse(raw).status === "VOID");
    },
  };
}
