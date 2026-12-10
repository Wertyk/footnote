import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildFilingRoot,
  confirmFiling,
  proposeFiling,
  verifyPublished,
  verifyPublishedSnapshot,
  verifyRoot,
} from "@footnote/application";
import { COMPANIES, findCompany } from "@footnote/domain";
import {
  createArenaHasher,
  createBaseSepoliaRegistryReader,
  createContractSender,
  createEdgarSource,
  createMerkleTreeBuilder,
  createRegistryAttestor,
  createRegistryPublisher,
  createRegistryState,
  resolveCik,
  serializeSnapshot,
} from "@footnote/infrastructure";
import { agentUsage, runAgentCommand } from "./agent.ts";
import { CliError, formatCliError } from "./errors.ts";
import { evalUsage, runEvalCommand } from "./eval.ts";
import { writeAtomicFile } from "./files.ts";
import { gateUsage, runGateCommand } from "./gate.ts";
import { replayUsage, runReplayCommand } from "./replay.ts";
import { createSecFetch, secUserAgent } from "./services.ts";
import { runStatsCommand, statsUsage } from "./stats.ts";

const usage = [
  "Usage:",
  "  node apps/cli/src/index.ts build-root <TICKER|CIK>",
  "  node apps/cli/src/index.ts verify-root <TICKER|CIK> <accession> <root> <sourceHash>",
  "  node apps/cli/src/index.ts verify-published <TICKER|CIK>",
  "  node apps/cli/src/index.ts snapshot <TICKER|CIK|all> <outDir>",
  "  node apps/cli/src/index.ts propose <TICKER|CIK|all>",
  "  node apps/cli/src/index.ts confirm <TICKER|CIK|all>",
  evalUsage,
  agentUsage,
  gateUsage,
  replayUsage,
  statsUsage,
].join("\n");

function registryConfig() {
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL?.trim();
  if (!rpcUrl) throw new CliError("Set BASE_SEPOLIA_RPC_URL to your Base Sepolia RPC URL.");
  const address = process.env.FACT_REGISTRY_ADDRESS?.trim();
  if (!address) throw new CliError("Set FACT_REGISTRY_ADDRESS to the FactRegistry address on Base Sepolia.");
  return { address, rpcUrl };
}

type PublicationCommand = "propose" | "confirm";

function createPublication(command: PublicationCommand) {
  const { address, rpcUrl } = registryConfig();
  const keyName = command === "propose" ? "PUBLISHER_PRIVATE_KEY" : "ATTESTOR_PRIVATE_KEY";
  const privateKey = process.env[keyName]?.trim();
  if (!privateKey) throw new CliError(`Set ${keyName} to the private key for ${command}.`);

  const fetchJson = createSecFetch(secUserAgent());
  const { send, readContract, getChainId } = createContractSender({ rpcUrl, privateKey });
  const ports = {
    source: createEdgarSource({ fetchJson, today: () => Math.floor(Date.now() / 86_400_000) }),
    trees: createMerkleTreeBuilder(),
    companies: { find: findCompany },
    hasher: createArenaHasher(),
    registry: createRegistryState({ address, readContract, getChainId }),
  };

  if (command === "propose") {
    const publisher = createRegistryPublisher({ address, send });
    return (cik: number) => proposeFiling({ ...ports, publisher }, cik);
  }
  const attestor = createRegistryAttestor({ address, send });
  return (cik: number) => confirmFiling({ ...ports, attestor }, cik);
}

type PublicationTarget = { label: { ticker: string } | { cik: number | string }; cik: number | null };

function publicationTargets(identifier: string): PublicationTarget[] {
  const ticker = identifier.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]*$/.test(ticker)) throw new CliError("Invalid ticker or CIK");
  if (ticker === "ALL") return COMPANIES.map(({ ticker, cik }) => ({ label: { ticker }, cik }));
  if (/^\d+$/.test(ticker)) {
    const cik = Number(ticker);
    return [{ label: { cik: Number.isSafeInteger(cik) ? cik : ticker }, cik: findCompany(cik)?.cik ?? null }];
  }
  return [{ label: { ticker }, cik: COMPANIES.find((company) => company.ticker === ticker)?.cik ?? null }];
}

async function publishCompanies(command: PublicationCommand, identifier: string): Promise<void> {
  let publish: ReturnType<typeof createPublication> | undefined;
  for (const { label, cik } of publicationTargets(identifier)) {
    if (cik === null) {
      console.log(JSON.stringify({ ...label, ok: false, reason: "UNKNOWN_COMPANY" }));
      process.exitCode = 1;
      continue;
    }
    await reportCompany(label, async () => {
      publish ??= createPublication(command);
      return publish(cik);
    });
  }
}

async function reportCompany(label: PublicationTarget["label"], run: () => Promise<{ ok: boolean }>) {
  try {
    const result = await run();
    console.log(JSON.stringify({ ...label, ...result }));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.log(
      JSON.stringify({
        ...label,
        ok: false,
        error: formatCliError(error),
      }),
    );
    process.exitCode = 1;
  }
}

function createSnapshotPorts() {
  const registry = createBaseSepoliaRegistryReader(registryConfig());
  const fetchJson = createSecFetch(secUserAgent());
  return {
    fetchJson,
    registry,
    source: createEdgarSource({ fetchJson, today: () => Math.floor(Date.now() / 86_400_000) }),
    trees: createMerkleTreeBuilder(),
  };
}

async function snapshotCompanies(identifier: string, outDir: string): Promise<void> {
  let ports: ReturnType<typeof createSnapshotPorts> | undefined;
  for (const { label, cik } of publicationTargets(identifier)) {
    await reportCompany(label, async () => {
      ports ??= createSnapshotPorts();
      const company = cik ?? (await resolveCik(identifier, ports.fetchJson));
      const result = await verifyPublishedSnapshot(ports, company);
      if (!result.ok) return result;
      const contents = serializeSnapshot(result.filing, result.facts);
      const archive = `${result.filing.accession}-v${result.version}.json`;
      const archivePath = join(outDir, archive);
      await mkdir(outDir, { recursive: true });
      const created = await writeAtomicFile(archivePath, contents, "create");
      if (!created && !(await readFile(archivePath)).equals(Buffer.from(contents))) {
        throw new CliError(`Snapshot archive ${archive} already exists with different contents.`);
      }
      const file = join(outDir, `${company}.json`);
      await writeAtomicFile(file, contents, "replace");
      return { ok: true, version: result.version, file };
    });
  }
}

async function run(args: string[]): Promise<void> {
  const [command, identifier, accession, root, sourceHash] = args;
  if (command === "replay") {
    await runReplayCommand(args.slice(1));
    return;
  }
  if (command === "stats") {
    await runStatsCommand(args.slice(1));
    return;
  }
  if (command === "gate") {
    const code = await runGateCommand(args.slice(1));
    if (code !== 0) process.exitCode = code;
    return;
  }
  if (command === "eval" || command === "agent") {
    const runCommand = command === "eval" ? runEvalCommand : runAgentCommand;
    const code = await runCommand(args.slice(1));
    if (code !== 0) process.exitCode = code;
    return;
  }
  if ((command === "propose" || command === "confirm") && identifier && args.length === 2) {
    await publishCompanies(command, identifier);
    return;
  }
  if (command === "snapshot" && identifier && accession && args.length === 3) {
    await snapshotCompanies(identifier, accession);
    return;
  }
  const build = command === "build-root" && identifier && args.length === 2;
  const verify =
    command === "verify-root" && identifier && accession && root && sourceHash && args.length === 5;
  const verifyOnChain = command === "verify-published" && args.length === 2;
  if (!identifier || (!build && !verify && !verifyOnChain)) throw new CliError(usage);
  if (verify) {
    if (!/^\d{10}-\d{2}-\d{6}$/.test(accession)) throw new CliError("Invalid SEC accession");
    if (!/^0x[0-9a-f]{64}$/i.test(root) || !/^0x[0-9a-f]{64}$/i.test(sourceHash)) {
      throw new CliError("root and sourceHash must each be a 0x-prefixed 32-byte hexadecimal value");
    }
  }

  const registry = verifyOnChain ? createBaseSepoliaRegistryReader(registryConfig()) : null;
  const fetchJson = createSecFetch(secUserAgent());
  const deps = {
    source: createEdgarSource({ fetchJson, today: () => Math.floor(Date.now() / 86_400_000) }),
    trees: createMerkleTreeBuilder(),
  };
  const cik = await resolveCik(identifier, fetchJson);
  const verification = verify
    ? await verifyRoot(deps, { cik, accession, root, sourceHash })
    : registry && (await verifyPublished({ ...deps, registry }, cik));
  if (verification) {
    console.log(JSON.stringify(verification));
    if (!verification.ok) process.exitCode = 1;
    return;
  }

  const result = await buildFilingRoot(deps, cik);
  console.log(
    JSON.stringify({
      filing: result.filing,
      root: result.tree.root,
      sourceHash: result.sourceHash,
      factCount: result.facts.length,
    }),
  );
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  console.error(formatCliError(error));
  process.exitCode = 1;
}
