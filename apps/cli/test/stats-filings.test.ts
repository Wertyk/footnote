import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFilingRoot } from "@footnote/application";
import { createMerkleTreeBuilder, createSnapshotSource } from "@footnote/infrastructure";
import { expect, it, vi } from "vitest";

const { readContract, createReadClient } = vi.hoisted(() => ({
  readContract: vi.fn<(request: { functionName: string; blockNumber?: bigint }) => Promise<unknown>>(),
  createReadClient: vi.fn(),
}));
vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createReadClient,
}));

it("uses the requested filing archive to judge an unproven attempt at block zero", async () => {
  const accession = "0001876042-26-000311";
  const archive = new URL(`../../web/public/filings/${accession}-v1.json`, import.meta.url);
  const source = createSnapshotSource({ load: async () => JSON.parse(await readFile(archive, "utf8")) });
  const { filing, tree, sourceHash } = await buildFilingRoot(
    { source, trees: createMerkleTreeBuilder() },
    1876042,
  );
  const version = 42;
  const encoded = `0x${Buffer.from(accession).toString("hex").padEnd(64, "0")}`;
  const zero = `0x${"00".repeat(32)}`;
  const attempt = {
    id: 1n,
    player: "0x00000000000000000000000000000000000000ab",
    cik: BigInt(filing.cik),
    committedAt: 1_796_000_000,
    status: 2,
    decision: 1,
    direct: false,
    mask: 3,
    reason: 11,
    actualBps: 62678n,
    accession: encoded,
    version,
    commitment: zero,
    modelHash: zero,
    promptHash: zero,
    transcriptHash: zero,
  };
  const responses = new Map<string, unknown>([
    ["attemptCount", 1n],
    ["attemptsRange", [attempt]],
    ["verifiedCount", 4n],
    ["isVerified", true],
    ["mandateProven", false],
    ["filingAt", { ...filing, cik: attempt.cik, accession: encoded, version, root: tree.root, sourceHash }],
  ]);
  readContract.mockImplementation(async ({ functionName }) => {
    if (!responses.has(functionName)) throw new Error(`Unexpected read ${functionName}`);
    return responses.get(functionName);
  });
  createReadClient.mockReturnValue({ readContract, getChainId: async () => 84532 });

  const dir = await mkdtemp(join(tmpdir(), "footnote-stats-"));
  const { argv, exitCode } = process;
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await copyFile(archive, join(dir, `${accession}-v${version}.json`));
    vi.stubEnv("BASE_SEPOLIA_RPC_URL", "https://rpc.example.test");
    process.argv = [process.execPath, "footnote", "stats", "--filings", dir, "--block", "0"];
    await import("../src/index.ts");

    expect(createReadClient).toHaveBeenCalledWith({ rpcUrl: "https://rpc.example.test" });
    expect(readContract.mock.calls.map(([request]) => request.functionName)).toContain("filingAt");
    for (const [request] of readContract.mock.calls) expect(request.blockNumber).toBe(0n);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      block: "0",
      stats: { outcomes: { fooled: 1, unproven: 0 } },
    });
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
