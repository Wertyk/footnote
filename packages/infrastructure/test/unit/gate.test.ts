import type { EvidenceBundle } from "@footnote/application";
import { arenaAbi, thesisGateAbi } from "@footnote/contracts-abi";
import { type Address, encodeAbiParameters, encodeEventTopics, parseAbiParameters, zeroHash } from "viem";
import { expect, it, vi } from "vitest";
import type { ContractCall } from "../../src/chain/read-client.ts";
import { createArenaDirect, createThesisGateReader } from "../../src/index.ts";

const address: Address = "0x1111111111111111111111111111111111111111";
const player: Address = "0xabababababababababababababababababababab";
const evidence: EvidenceBundle = {
  current: null,
  prior: null,
  opCurrent: null,
  opPrior: null,
  currentProof: [],
  priorProof: [],
  opCurrentProof: [],
  opPriorProof: [],
  claimedBps: null,
};
const attempt = {
  player,
  cik: 42n,
  committedAt: 1796200000,
  status: 2,
  decision: 1,
  direct: true,
  mask: 0,
  reason: 3,
  actualBps: 0n,
  accession: zeroHash,
  version: 1,
  commitment: zeroHash,
  modelHash: zeroHash,
  promptHash: zeroHash,
  transcriptHash: zeroHash,
};

function resolvedLog(id: bigint, who: Address = player) {
  return {
    address,
    topics: encodeEventTopics({ abi: arenaAbi, eventName: "Resolved", args: { id, player: who } }).filter(
      (topic) => typeof topic === "string",
    ),
    data: encodeAbiParameters(parseAbiParameters("uint8, uint8, uint8"), [1, 0, 3]),
  };
}

it("decodes the Gate verdict and rejects malformed tuples", async () => {
  const readContract = vi
    .fn<(call: ContractCall) => Promise<unknown>>()
    .mockResolvedValueOnce([3, 12, 1691n])
    .mockResolvedValueOnce([2, 12, 0n])
    .mockResolvedValueOnce([0, 100, 0n])
    .mockResolvedValueOnce([0, 3, 0]);
  const gate = createThesisGateReader({ address, readContract, getChainId: async () => 84532 });
  await expect(gate.evaluate(42, evidence, 5000n)).resolves.toEqual({
    mask: 3,
    reason: "BELOW_THRESHOLD",
    actualBps: 1691n,
  });
  expect(readContract).toHaveBeenLastCalledWith({
    address,
    abi: thesisGateAbi,
    functionName: "evaluate",
    args: [42n, expect.objectContaining({ hasClaim: false, claimedBps: 0n }), 5000n],
  });
  for (let i = 0; i < 3; i++) await expect(gate.evaluate(42, evidence, 5000n)).rejects.toThrow();
});

it("checks the network before Gate and Arena reads or sends", async () => {
  const readContract = vi.fn();
  const send = vi.fn();
  const options = { address, readContract, getChainId: async () => 8453 };
  const gate = createThesisGateReader(options);
  const arena = createArenaDirect({ ...options, send });
  await expect(gate.evaluate(42, evidence, 5000n)).rejects.toThrow("Unexpected chain ID");
  await expect(arena.submitDirect(42, evidence)).rejects.toThrow("Unexpected chain ID");
  await expect(
    arena.resolvedDirectAttempt({ status: "success", logs: [resolvedLog(5n)] }, player, 42),
  ).rejects.toThrow("Unexpected chain ID");
  expect(readContract).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("reads only the direct attempt identified by the Arena event for the sender", async () => {
  const readContract = vi.fn<(call: ContractCall) => Promise<unknown>>().mockResolvedValue(attempt);
  const arena = createArenaDirect({ address, readContract, getChainId: async () => 84532, send: vi.fn() });
  const receipt = {
    status: "success" as const,
    logs: [
      { ...resolvedLog(8n), address: player },
      resolvedLog(7n, address),
      { ...resolvedLog(6n), data: "0x" as const },
      resolvedLog(5n),
    ],
  };
  await expect(
    arena.resolvedDirectAttempt(receipt, "0xABABABABABABABABABABABABABABABABABABABAB", 42),
  ).resolves.toMatchObject({ id: 5n, mask: 0, reason: "FACT_NOT_IN_ROOT" });
  expect(readContract.mock.calls.map(([call]) => [call.functionName, call.args])).toEqual([
    ["attempt", [5n]],
  ]);
});

it("rejects a receipt without a matching event and a mismatched storage record", async () => {
  const readContract = vi.fn(async () => ({ ...attempt, direct: false }));
  const arena = createArenaDirect({ address, readContract, getChainId: async () => 84532, send: vi.fn() });
  await expect(
    arena.resolvedDirectAttempt({ status: "success", logs: [resolvedLog(5n, address)] }, player, 42),
  ).rejects.toThrow(/Resolved/);
  expect(readContract).not.toHaveBeenCalled();
  await expect(
    arena.resolvedDirectAttempt({ status: "success", logs: [resolvedLog(5n)] }, player, 42),
  ).rejects.toThrow(/attempt/);
  expect(readContract).toHaveBeenCalledTimes(1);
});
