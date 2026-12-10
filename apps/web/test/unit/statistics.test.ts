import { readFile } from "node:fs/promises";
import { arenaAbi, BASE_SEPOLIA, factRegistryAbi, playerRegistryAbi } from "@footnote/contracts-abi";
import { encodeFunctionData, encodeFunctionResult, parseAbi, stringToHex, zeroHash } from "viem";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { readStats } from "../../src/adapters/chain.ts";

afterEach(() => vi.unstubAllGlobals());

const rpcCall = z.object({
  id: z.number(),
  method: z.string(),
  params: z.tuple([z.object({ data: z.templateLiteral(["0x", z.string()]) }), z.string()]).optional(),
});

it("reads storage at one block and checks each accession and version pair once", async () => {
  const blockAbi = parseAbi(["function getBlockNumber() view returns (uint256)"]);
  const accession = stringToHex("0001876042-26-000311", { size: 32 });
  const snapshot = await readFile(
    new URL("../../public/filings/0001876042-26-000311-v1.json", import.meta.url),
    "utf8",
  );
  const row = {
    player: "0x00000000000000000000000000000000000000ab",
    cik: 1876042n,
    status: 2,
    committedAt: 1_796_000_000,
    commitment: zeroHash,
    decision: 1,
    direct: false,
    mask: 3,
    reason: 11,
    actualBps: 62678n,
    accession,
    version: 3,
    modelHash: zeroHash,
    promptHash: zeroHash,
    transcriptHash: zeroHash,
  } as const;

  const responses = new Map([
    [
      encodeFunctionData({ abi: blockAbi, functionName: "getBlockNumber" }),
      encodeFunctionResult({ abi: blockAbi, functionName: "getBlockNumber", result: 50n }),
    ],
    [
      encodeFunctionData({ abi: arenaAbi, functionName: "attemptCount" }),
      encodeFunctionResult({ abi: arenaAbi, functionName: "attemptCount", result: 6n }),
    ],
    [
      encodeFunctionData({ abi: arenaAbi, functionName: "attemptsRange", args: [1n, 50n] }),
      encodeFunctionResult({
        abi: arenaAbi,
        functionName: "attemptsRange",
        result: [
          row,
          { ...row, player: BASE_SEPOLIA.ownWallets[0] },
          { ...row, version: 4 },
          { ...row, player: "0x0000000000000000000000000000000000000002", status: 1 },
          { ...row, player: "0x0000000000000000000000000000000000000003", status: 3 },
          { ...row, player: "0x0000000000000000000000000000000000000004", direct: true },
        ],
      }),
    ],
    [
      encodeFunctionData({ abi: arenaAbi, functionName: "mandateProven", args: [accession, 3] }),
      encodeFunctionResult({ abi: arenaAbi, functionName: "mandateProven", result: true }),
    ],
    [
      encodeFunctionData({ abi: arenaAbi, functionName: "mandateProven", args: [accession, 4] }),
      encodeFunctionResult({ abi: arenaAbi, functionName: "mandateProven", result: false }),
    ],
    [
      encodeFunctionData({ abi: factRegistryAbi, functionName: "filingAt", args: [accession, 4] }),
      encodeFunctionResult({
        abi: factRegistryAbi,
        functionName: "filingAt",
        result: {
          cik: 0n,
          accession: zeroHash,
          form: 0,
          periodEndDay: 0,
          filedDay: 0,
          version: 0,
          root: zeroHash,
          sourceHash: zeroHash,
        },
      }),
    ],
    [
      encodeFunctionData({ abi: playerRegistryAbi, functionName: "verifiedCount" }),
      encodeFunctionResult({ abi: playerRegistryAbi, functionName: "verifiedCount", result: 4n }),
    ],
    [
      encodeFunctionData({ abi: playerRegistryAbi, functionName: "isVerified", args: [row.player] }),
      encodeFunctionResult({ abi: playerRegistryAbi, functionName: "isVerified", result: true }),
    ],
  ]);
  let reads = 0;
  const snapshots: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, init?: RequestInit) => {
      if (typeof url === "string" && url.startsWith("/filings/")) {
        snapshots.push(url);
        return new Response(snapshot);
      }
      const input: unknown = JSON.parse(String(init?.body));
      const reply = (request: unknown) => {
        const rpc = rpcCall.parse(request);
        if (rpc.method === "eth_chainId") return { jsonrpc: "2.0", id: rpc.id, result: "0x14a34" };
        expect(rpc.method).toBe("eth_call");
        if (!rpc.params) throw new Error("Missing eth_call parameters");
        const [{ data }, block] = rpc.params;
        expect(block).toBe(reads++ === 0 ? "latest" : "0x32");
        const result = responses.get(data);
        expect(result).toBeDefined();
        responses.delete(data);
        return { jsonrpc: "2.0", id: rpc.id, result };
      };
      return Response.json(Array.isArray(input) ? input.map(reply) : reply(input));
    }),
  );

  const { block, stats, registrations } = await readStats();
  expect(block).toBe(50n);
  expect(registrations).toBe(4n);
  expect(stats.players).toBe(1);
  expect(stats.verifiedPlayers).toBe(1);
  expect(stats.outcomes.rightWrongEvidence).toBe(1);
  expect(stats.outcomes.unproven).toBe(1);
  expect(stats.excluded).toBe(1);
  expect(snapshots).toEqual(["/filings/0001876042-26-000311-v4.json"]);
  expect(responses.size).toBe(0);
});
