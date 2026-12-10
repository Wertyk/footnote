import {
  AGENT_NOTIONAL_WEI,
  buildEvidence,
  confirmFiling,
  type Hex,
  isProvenBreak,
  pinnedRevenue,
  proposeFiling,
  type RegistryReader,
  verifyPublishedRoot,
} from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import type { Company } from "@footnote/domain";
import {
  createArchivedFilingSource,
  createArenaHasher,
  createContractSender,
  createMerkleTreeBuilder,
  createReadClient,
  createRegistryAttestor,
  createRegistryHistory,
  createRegistryPublisher,
  createRegistryState,
  createVaultGateway,
  describeError,
  type SendContract,
} from "@footnote/infrastructure";
import { CliError } from "./errors.ts";
import { createSecFetch, printJson, requiredEnv, secUserAgent } from "./services.ts";

const first = "0000002488-26-000123";
const second = "0000002488-26-000191";
const amd: Company = {
  cik: 2488,
  ticker: "AMD",
  name: "Advanced Micro Devices, Inc.",
  tags: {
    revenue: "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
    operatingIncome: "us-gaap:OperatingIncomeLoss",
  },
};

export const replayUsage = [
  `  node apps/cli/src/index.ts replay publish <${first}|${second}>`,
  "  node apps/cli/src/index.ts replay <open|break|status>",
].join("\n");

type ArchivedAccession = typeof first | typeof second;

function replaySender(rpcUrl: string, key: "PUBLISHER_PRIVATE_KEY" | "ATTESTOR_PRIVATE_KEY"): SendContract {
  let sender: SendContract | undefined;
  return (call) => {
    sender ??= createContractSender({ rpcUrl, privateKey: requiredEnv(key) }).send;
    return sender(call);
  };
}

function archivedFiling(accession: ArchivedAccession) {
  return {
    accession,
    source: createArchivedFilingSource({ fetchJson: createSecFetch(secUserAgent()), accession }),
    trees: createMerkleTreeBuilder(),
  };
}

async function firstReplayFiling() {
  const archived = archivedFiling(first);
  const { periodEndDay } = await archived.source.latestFiling(amd.cik);
  if (Math.floor(Date.now() / 86_400_000) > periodEndDay + 160) {
    throw new CliError(`Replay filing ${first} is stale (more than 160 days after period end).`);
  }
  return archived;
}

async function replayEvidence(registry: RegistryReader, filing: ReturnType<typeof archivedFiling>) {
  const { accession } = filing;
  const verified = await verifyPublishedRoot({ ...filing, registry }, amd.cik);
  if (!verified.ok)
    throw new CliError(`Replay filing ${accession} could not be verified (${verified.reason}).`);
  const { built } = verified;
  const pair = pinnedRevenue({ ...built, tags: amd.tags });
  if (!pair) throw new CliError(`Replay filing ${accession} has no comparable pinned revenue.`);
  return {
    accession: built.filing.accession,
    version: verified.version,
    evidence: buildEvidence(built, { ...pair, claimedBps: null }, amd.tags.operatingIncome),
  };
}

async function publishReplay(
  rpcUrl: string,
  address: string,
  reads: ReturnType<typeof createReadClient>,
  accession: ArchivedAccession,
  send: SendContract,
) {
  const registry = createRegistryState({ ...reads, address });
  const history = createRegistryHistory({ ...reads, address });
  const publisher = createRegistryPublisher({ address, send });
  const attestor = createRegistryAttestor({ address, send: replaySender(rpcUrl, "ATTESTOR_PRIVATE_KEY") });
  const filing = accession === first ? await firstReplayFiling() : archivedFiling(accession);
  const txs: Hex[] = [];

  if (!(await registry.tagHashes(amd.cik))) {
    // tagsOf hides pending tags. A retry can confirm an earlier proposal without sending it again.
    try {
      txs.push(await attestor.confirmTags(amd.cik, amd.tags));
    } catch (error) {
      if (describeError(error).revert !== "NothingProposed") throw error;
      txs.push(await publisher.proposeTags(amd.cik, amd.tags));
      txs.push(await attestor.confirmTags(amd.cik, amd.tags));
    }
  }

  const publication = {
    ...filing,
    companies: { find: (cik: number) => (cik === amd.cik ? amd : null) },
    hasher: createArenaHasher(),
    registry: {
      ...registry,
      async latest(cik: number) {
        const latest = await registry.latest(cik);
        if (latest?.accession === accession) return latest;

        // After the second report moves latest, the first report is still confirmed in history.
        let confirmed = null;
        for (let version = 1; ; version++) {
          const row = await history.filingAt(accession, version);
          if (!row) return confirmed ?? latest;
          confirmed = row;
        }
      },
    },
  };
  const proposal = await proposeFiling({ ...publication, publisher }, amd.cik);
  if (!proposal.ok) throw new CliError(`Replay publication refused (${proposal.reason}).`);
  if (proposal.filing === "ALREADY_CONFIRMED") {
    return { accession, filing: proposal.filing, txs };
  }
  const confirmation = await confirmFiling({ ...publication, attestor }, amd.cik);
  if (!confirmation.ok) throw new CliError(`Replay confirmation refused (${confirmation.reason}).`);
  return { accession, filing: confirmation.filing, txs: [...txs, ...proposal.txs, ...confirmation.txs] };
}

export async function runReplayCommand(args: string[]): Promise<void> {
  const [command, accession] = args;
  const publishing =
    command === "publish" && args.length === 2 && (accession === first || accession === second);
  if (
    !publishing &&
    !(args.length === 1 && (command === "open" || command === "break" || command === "status"))
  ) {
    throw new CliError(replayUsage.trim());
  }

  const rpcUrl = requiredEnv("BASE_SEPOLIA_RPC_URL");
  const address = requiredEnv("REPLAY_REGISTRY_ADDRESS");
  const gate = requiredEnv("REPLAY_GATE_ADDRESS");
  const vaultAddress = requiredEnv("REPLAY_VAULT_ADDRESS");
  const replay = {
    cik: amd.cik,
    replay: true,
    chainId: BASE_SEPOLIA.chainId,
    vault: vaultAddress,
    price: "fixed replay price",
  };
  const printReplay = (result: object) => printJson({ ...replay, ...result });
  const reads = createReadClient({ rpcUrl });
  const send = replaySender(rpcUrl, "PUBLISHER_PRIVATE_KEY");
  const vault = createVaultGateway({ ...reads, send, gate, address: vaultAddress });
  const [isReplay, boundRegistry, boundGate] = await Promise.all([
    vault.isReplay(),
    vault.registryAddress(),
    vault.gateAddress(),
  ]);
  if (
    boundRegistry.toLowerCase() === BASE_SEPOLIA.factRegistry.toLowerCase() ||
    boundGate.toLowerCase() === BASE_SEPOLIA.thesisGate.toLowerCase()
  ) {
    throw new CliError("Replay vault uses the live Base Sepolia FactRegistry or ThesisGate.");
  }
  if (
    !isReplay ||
    boundRegistry.toLowerCase() !== address.toLowerCase() ||
    boundGate.toLowerCase() !== gate.toLowerCase()
  ) {
    throw new CliError("Replay vault, registry and Gate configuration do not match.");
  }

  if (publishing) {
    if (accession === second) {
      const position = await vault.latestPosition(amd.cik);
      if (
        position?.accession !== first ||
        (position.status === "CLOSED" && position.closeAccession !== second)
      ) {
        throw new CliError("Open the AMD position on the first replay filing before publishing the second.");
      }
    }
    printReplay(await publishReplay(rpcUrl, address, reads, accession, send));
    return;
  }

  const position = await vault.latestPosition(amd.cik);
  if (command === "status") {
    printReplay({ position });
    return;
  }
  const registry = createRegistryState({ ...reads, address });
  if (command === "open") {
    if (position) {
      if (position.accession !== first) throw new CliError("AMD was opened on an unexpected replay filing.");
      printReplay({ action: "ALREADY_OPENED", position });
      return;
    }
    const verified = await replayEvidence(registry, await firstReplayFiling());
    const { evidence } = verified;
    const verdict = await vault.preview(amd.cik, evidence);
    if (verdict.mask !== 7) throw new CliError(`Replay opening proof rejected (${verdict.reason}).`);
    if (!(await vault.isListed(amd.cik))) await vault.list(amd.cik, amd.ticker);

    const hash = createArenaHasher().text("replay");
    const tx = await vault.open({
      cik: amd.cik,
      notionalWei: AGENT_NOTIONAL_WEI,
      ...verified,
      provenance: { modelHash: hash, promptHash: hash, transcriptHash: hash },
    });
    printReplay({ action: "OPENED", tx });
    return;
  }

  if (position?.accession !== first) throw new CliError("Open the AMD position on the first replay filing.");
  if (position.status === "CLOSED") {
    if (position.closeAccession !== second)
      throw new CliError("AMD was closed on an unexpected replay filing.");
    printReplay({ action: "ALREADY_BROKEN", position });
    return;
  }
  const { evidence } = await replayEvidence(registry, archivedFiling(second));
  const verdict = await vault.preview(amd.cik, evidence);
  if (!isProvenBreak(verdict, evidence))
    throw new CliError(`Replay break proof rejected (${verdict.reason}).`);
  const tx = await vault.breakThesis(position.id, evidence);
  printReplay({ action: "BROKEN", reason: verdict.reason, tx });
}
