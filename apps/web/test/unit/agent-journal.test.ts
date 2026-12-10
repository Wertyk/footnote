import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { afterEach, expect, it, vi } from "vitest";
import { agentBookReader, parseJournal } from "../../src/adapters/agent.ts";
import { chainReads } from "../../src/adapters/chain.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("parses a transcript without a normalized answer", () => {
  const record = {
    key: JSON.stringify([1045810, "0001045810-26-000075", 1, "Filing note"]),
    run: {
      modelId: "analyst",
      promptId: "prompt",
      transcript: JSON.stringify({ decision: "PASS", reason: "Growth is below the threshold." }),
    },
  };

  expect(parseJournal(JSON.stringify(record))).toMatchObject([
    { decision: "PASS", reason: "Growth is below the threshold." },
  ]);
});

it("skips a transcript with an empty reason even if the normalized answer is valid", () => {
  const record = {
    key: JSON.stringify([1045810, "0001045810-26-000075", 1, "Filing note"]),
    run: {
      modelId: "analyst",
      promptId: "prompt",
      transcript: JSON.stringify({ decision: "BUY", reason: "" }),
      answer: { decision: "BUY", reason: "Growth exceeds the threshold." },
    },
  };

  expect(parseJournal(JSON.stringify(record))).toEqual([]);
});

it("treats a successful HTML response at the journal URL as a missing journal", async () => {
  vi.spyOn(chainReads, "getChainId").mockResolvedValue(BASE_SEPOLIA.chainId);
  vi.spyOn(chainReads, "readContract").mockImplementation(async ({ address, functionName }) => {
    if (functionName === "isReplay") return address === BASE_SEPOLIA.replay.vault;
    if (functionName === "cash" || functionName === "positionCount") return 0n;
    if (functionName === "getBlockNumber") return 1n;
    throw new Error(`Unexpected contract read: ${functionName}`);
  });
  const fetch = vi.fn(
    async () => new Response("<html></html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
  );
  vi.stubGlobal("fetch", fetch);

  expect((await agentBookReader.read()).journal).toBeNull();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/agent-decisions.jsonl", {
    signal: expect.any(AbortSignal),
  });
});
