import {
  type AttemptRecord,
  type MandateTruth,
  readArenaStats,
  type TruthPorts,
} from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import {
  createArenaMandateReader,
  createArenaReader,
  createPlayerRegistryReader,
  createReadClient,
  createRegistryHistory,
  createRegistryReader,
  readSepoliaBlock,
} from "@footnote/infrastructure";
import { clock } from "./browser.ts";
import {
  createFilingReader,
  createRevenueReader,
  createTruthMemory,
  createTruthReader,
  needsAttemptTruth,
} from "./truth.ts";

export { readSepoliaBlock };

export const chainReads = createReadClient({ rpcUrl: BASE_SEPOLIA.publicRpcUrls });
const arenaOptions = { ...chainReads, address: BASE_SEPOLIA.arena };
const registryOptions = { ...chainReads, address: BASE_SEPOLIA.factRegistry };
export const arenaReader = createArenaReader(arenaOptions);
export const registryReader = createRegistryReader(registryOptions);

function filingPorts(readContract: typeof chainReads.readContract): TruthPorts {
  return {
    ...createRegistryHistory({ ...registryOptions, readContract }),
    ...createArenaMandateReader({ ...arenaOptions, readContract }),
    readFilingSnapshot: async (accession, version) =>
      (await import("./snapshot.ts")).readFilingSnapshot(accession, version),
    clock,
  };
}

const liveFilingPorts = filingPorts(chainReads.readContract);
const readTruth = createTruthReader(liveFilingPorts);
const rememberTruth = createTruthMemory();
export const readAttemptRevenue = createRevenueReader(liveFilingPorts);
export const readAttemptFiling = createFilingReader(liveFilingPorts);
export async function readAttemptTruth(record: AttemptRecord): Promise<MandateTruth> {
  return readTruth(record);
}

export async function readRecentAttempts() {
  const count = await arenaReader.attemptCount();
  if (count === 0n) return [];
  const size = count < 10n ? count : 10n;
  const records = await arenaReader.range(count - size + 1n, size);
  return Promise.all(
    records
      .filter(({ status }) => status !== "NONE")
      .reverse()
      .map(async (record) => ({
        record,
        truth: needsAttemptTruth(record) ? await readAttemptTruth(record) : "unknown",
      })),
  );
}

export async function readStats() {
  const block = await readSepoliaBlock(chainReads.readContract);
  const readAtBlock: typeof chainReads.readContract = (request) =>
    chainReads.readContract({ ...request, blockNumber: block });
  const result = await readArenaStats({
    arena: createArenaReader({ ...arenaOptions, readContract: readAtBlock }),
    players: createPlayerRegistryReader({ address: BASE_SEPOLIA.playerRegistry, readContract: readAtBlock }),
    truth: filingPorts(readAtBlock),
    excluded: BASE_SEPOLIA.ownWallets,
    remember: rememberTruth,
  });
  return { block, ...result };
}
