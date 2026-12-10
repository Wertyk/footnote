import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import {
  createArenaHasher,
  createBaseMainnetReadClient,
  createChainlinkFeed,
  createVaultReader,
} from "@footnote/infrastructure";
import { z } from "zod";
import type { AgentBook, JournalDecision, PriceMark } from "../view/agent.ts";
import { chainReads, readSepoliaBlock } from "./chain.ts";

const journalLine = z.object({
  key: z.string(),
  run: z.object({
    modelId: z.string().min(1),
    promptId: z.string().min(1),
    transcript: z.string().min(1),
  }),
});
const journalAnswer = z.object({ decision: z.enum(["BUY", "PASS"]), reason: z.string().min(1) });
const journalKey = z.tuple([
  z.int().positive(),
  z.string().regex(/^\d{10}-\d{2}-\d{6}$/),
  z.uint32().min(1),
  z.string().min(1),
]);
const { text: hashText } = createArenaHasher();

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function parseJournal(text: string): JournalDecision[] {
  const journal: JournalDecision[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const record = journalLine.safeParse(parseJson(line));
    if (!record.success) continue;
    const key = journalKey.safeParse(parseJson(record.data.key));
    if (!key.success) continue;
    const [cik, accession, version, note] = key.data;
    const { modelId, promptId, transcript } = record.data.run;
    // Как адаптер модели: ответ может прийти в блоке ```json.
    const content = transcript.trim();
    const fenced = /^```(?:json)?([\s\S]*)```$/i.exec(content);
    const answer = journalAnswer.safeParse(parseJson(fenced?.[1] ?? content));
    if (!answer.success) continue;
    journal.push({
      cik,
      accession,
      version,
      note,
      ...answer.data,
      modelId,
      hashes: {
        modelHash: hashText(modelId),
        promptHash: hashText(promptId),
        transcriptHash: hashText(transcript),
      },
    });
  }
  return journal;
}

type ChainReads = Pick<typeof chainReads, "getChainId" | "readContract">;

export function createAgentBookReader({
  sepolia,
  mainnet,
  fetchJournal,
}: {
  sepolia: ChainReads;
  mainnet: ChainReads;
  fetchJournal: () => Promise<string>;
}) {
  const feed = createChainlinkFeed(mainnet);
  const vault = BASE_SEPOLIA.footnoteVault;
  const replayVault = BASE_SEPOLIA.replay.vault;

  return {
    async read(): Promise<AgentBook> {
      const block = await readSepoliaBlock(sepolia.readContract);
      const reads: ChainReads = {
        getChainId: sepolia.getChainId,
        readContract: (request) => sepolia.readContract({ ...request, blockNumber: block }),
      };
      const live = createVaultReader({ ...reads, address: vault });
      const replay = createVaultReader({ ...reads, address: replayVault });
      const [liveIsReplay, replayIsReplay] = await Promise.all([live.isReplay(), replay.isReplay()]);
      if (liveIsReplay || !replayIsReplay) throw new Error("Unexpected FootnoteVault replay flags");

      const journal = Promise.resolve()
        .then(fetchJournal)
        .then(parseJournal)
        .catch(() => null);
      const [cash, positions, replayPositions] = await Promise.all([
        live.cash(),
        live.positions(),
        replay.positions(),
      ]);
      const marks = new Map<number, PriceMark>();
      const openCiks = new Set(positions.filter(({ status }) => status === "OPEN").map(({ cik }) => cik));
      const quotes = await Promise.all(
        [...openCiks].map(async (cik) => ({ cik, mark: await feed.latest(cik).catch(() => null) })),
      );
      for (const { cik, mark } of quotes) if (mark) marks.set(cik, mark);

      return {
        block,
        vault,
        cash,
        positions,
        marks,
        journal: await journal,
        replay: { vault: replayVault, positions: replayPositions },
      };
    },
  };
}

export const agentBookReader = createAgentBookReader({
  sepolia: chainReads,
  mainnet: createBaseMainnetReadClient(["https://base-rpc.publicnode.com", "https://mainnet.base.org"]),
  async fetchJournal() {
    const response = await fetch("/agent-decisions.jsonl", { signal: AbortSignal.timeout(6_000) });
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!response.ok || contentType === "text/html") throw new Error("Agent journal unavailable");
    return response.text();
  },
});
