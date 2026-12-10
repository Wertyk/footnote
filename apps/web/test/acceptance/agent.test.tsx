import { readFileSync } from "node:fs";
import { BASE_MAINNET_FEEDS, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringToHex } from "viem";
import { baseSepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { createAgentBookReader, parseJournal } from "../../src/adapters/agent.ts";
import { AgentView } from "../../src/view/AgentView.tsx";
import {
  type AgentBook,
  type AgentPosition,
  bookValue,
  formatPrice,
  formatUsd,
  matchDecision,
  positionValue,
} from "../../src/view/agent.ts";
import { Page } from "../../src/view/Page.tsx";
import { matchRoute } from "../../src/view/route.ts";
import { reasonText } from "../../src/view/verdict.ts";

// Первые две строки журнала: решения по NVDA и SNDK, по ним открыты позиции 1 и 2.
const journalText = `${readFileSync(
  new URL("../../../../docs/agent/decisions.jsonl", import.meta.url),
  "utf8",
)
  .split("\n")
  .slice(0, 2)
  .join("\n")}\n`;
const zero = `0x${"00".repeat(32)}` as const;

// Хеши провенанса позиций 1 и 2 живого хранилища, прочитаны из Base Sepolia 2.12.2026.
const modelHash = "0x56d9d0a7851c976ac5c8d4a39750385e15d9e8ce7d8e227136041bb5c1f1fe2b";
const promptHash = "0x69bd42c522657b46e47303908dbff1719c7c62cd14f38d8dad733062ed89af1c";
const nvdaTranscript = "0xb62d69685d32508ce8dea6ff562b4813ccf3ecf2e7fa7cf56e47192f320233aa";
const sndkTranscript = "0x673fe46aeb614342627c112c23449f5c5e1d595811aa6b6d23831fb7d180e61e";
const replayHash = "0x706f77484a116797aa85a8cd429509d18b8f4b13dcf5ca337548de5ef1ff2427";

const tokens = {
  nvda: "0xB200000000000000000000fE6cADa54A0a338732",
  sndk: "0xB200000000000000000000696e0171A0A3676f46",
  amd: "0xB20000000000000000000080dA064366a30A305f",
} as const;

const nvda: AgentPosition = {
  id: 1n,
  cik: 1045810,
  symbol: "fpNVDA",
  token: tokens.nvda,
  status: "OPEN",
  accession: "0001045810-26-000075",
  version: 1,
  openedAt: 1796165899,
  openBps: 10585n,
  shares: 64265840384887459982n,
  openPrice: 15560366036n,
  closedAt: 0,
  closeAccession: null,
  closeVersion: 0,
  closeReason: "OK",
  closePrice: 0n,
  closeBps: 0n,
  provenance: { modelHash, promptHash, transcriptHash: nvdaTranscript },
};
const sndk: AgentPosition = {
  ...nvda,
  id: 2n,
  cik: 2023554,
  symbol: "fpSNDK",
  token: tokens.sndk,
  accession: "0001628280-26-068601",
  openedAt: 1796165905,
  openBps: 37794n,
  shares: 13835085777531820697n,
  openPrice: 72280000000n,
  provenance: { modelHash, promptHash, transcriptHash: sndkTranscript },
};
const amd: AgentPosition = {
  id: 1n,
  cik: 2488,
  symbol: "fpAMD",
  token: tokens.amd,
  status: "CLOSED",
  accession: "0000002488-26-000123",
  version: 1,
  openedAt: 1796165949,
  openBps: 5011n,
  shares: 100000000000000000000n,
  openPrice: 10000000000n,
  closedAt: 1796165962,
  closeAccession: "0000002488-26-000191",
  closeVersion: 1,
  closeReason: "BELOW_THRESHOLD",
  closePrice: 10000000000n,
  closeBps: 4467n,
  provenance: { modelHash: replayHash, promptHash: replayHash, transcriptHash: replayHash },
};

const nvdaMark = { roundId: 7n, answer: 17000000000n, updatedAt: 1796200000 };
const book = (change: Partial<AgentBook> = {}): AgentBook => ({
  block: 123n,
  vault: BASE_SEPOLIA.footnoteVault,
  cash: 80000000000000000000347n,
  positions: [nvda, sndk],
  marks: new Map([[1045810, nvdaMark]]),
  journal: parseJournal(journalText),
  replay: { vault: BASE_SEPOLIA.replay.vault, positions: [amd] },
  ...change,
});
const html = (b: AgentBook) => renderToStaticMarkup(createElement(AgentView, { book: b }));

describe("маршрут и навигация", () => {
  it("/agent и /agent/ ведут на страницу агента, лишний сегмент нет", () => {
    expect(matchRoute("/agent")).toEqual({ page: "agent" });
    expect(matchRoute("/agent/")).toEqual({ page: "agent" });
    expect(matchRoute("/agent/1")).toEqual({ page: "not-found" });
  });
  it("в шапке есть ссылка Agent, на своей странице она текущая", () => {
    const out = renderToStaticMarkup(createElement(Page, { page: "agent", children: null }));
    expect(out).toMatch(/<a[^>]*href="\/agent"[^>]*aria-current="page"[^>]*>Agent<\/a>/);
    const arena = renderToStaticMarkup(createElement(Page, { page: "arena", children: null }));
    expect(arena).toMatch(/<a[^>]*href="\/agent"[^>]*>Agent<\/a>/);
    expect(arena).not.toMatch(/href="\/agent"[^>]*aria-current/);
  });
});

describe("журнал решений модели", () => {
  it("хеши строк журнала равны провенансу позиций в сети", () => {
    const journal = parseJournal(journalText);
    expect(journal).toHaveLength(2);
    expect(journal[0]).toMatchObject({
      cik: 1045810,
      accession: "0001045810-26-000075",
      version: 1,
      decision: "BUY",
      modelId: "deepseek-v4.1-flash",
      reason: "Revenue grew 105.9% year over year, exceeding the 50% threshold.",
      hashes: { modelHash, promptHash, transcriptHash: nvdaTranscript },
    });
    expect(journal[0]?.note).toMatch(/^NVIDIA Corporation filed a 10-Q/);
    expect(journal[1]?.hashes.transcriptHash).toBe(sndkTranscript);
  });
  it("битые и чужие строки пропущены, пустой текст даёт пустой журнал", () => {
    expect(parseJournal("")).toEqual([]);
    const lines = journalText.trim().split("\n");
    const noisy = ["{не json", '{"key":"[1]","run":{}}', lines[0], "", '{"key":5}', lines[1]].join("\n");
    expect(parseJournal(noisy).map((d) => d.cik)).toEqual([1045810, 2023554]);
  });
  it("решение сопоставлено с позицией только при совпадении всех трёх хешей", () => {
    const journal = parseJournal(journalText);
    expect(matchDecision(nvda, journal)?.cik).toBe(1045810);
    expect(matchDecision(sndk, journal)?.cik).toBe(2023554);
    for (const key of ["modelHash", "promptHash", "transcriptHash"] as const) {
      const changed = { ...nvda, provenance: { ...nvda.provenance, [key]: zero } };
      expect(matchDecision(changed, journal)).toBeNull();
    }
  });
});

describe("деньги", () => {
  it("стоимость позиции: доли 18 знаков × цена 8 знаков, вниз", () => {
    expect(positionValue(64265840384887459982n, 15560366036n)).toBe(9999999999999999999862n);
    expect(positionValue(64265840384887459982n, 17000000000n)).toBe(10925192865430868196940n);
  });
  it("суммы до цента по правилам округления, цена из 8 знаков", () => {
    expect(formatUsd(80000000000000000000347n)).toBe("$80,000.00");
    expect(formatUsd(9999999999999999999862n)).toBe("$10,000.00");
    expect(formatUsd(10925192865430868196940n)).toBe("$10,925.19");
    expect(formatUsd(-1_005_000_000_000_000_000n)).toBe("-$1.01");
    expect(formatUsd(0n)).toBe("$0.00");
    expect(formatPrice(15560366036n)).toBe("$155.60");
    expect(formatPrice(72280000000n)).toBe("$722.80");
    expect(formatPrice(10000000000n)).toBe("$100.00");
  });
  it("стоимость портфеля: кэш и открытые позиции по оценке, без оценки по цене входа", () => {
    expect(bookValue(book())).toEqual({ value: 100925192865430868197078n, marked: false });
    expect(bookValue(book({ marks: new Map() }))).toEqual({
      value: 100000000000000000000000n,
      marked: false,
    });
    const both = new Map([
      [1045810, nvdaMark],
      [2023554, { roundId: 3n, answer: 72280000000n, updatedAt: 1796200000 }],
    ]);
    expect(bookValue(book({ marks: both }))).toEqual({ value: 100925192865430868197078n, marked: true });
    const closed = { ...nvda, status: "CLOSED" as const };
    expect(bookValue(book({ positions: [closed], marks: new Map() }))).toEqual({
      value: 80000000000000000000347n,
      marked: true,
    });
  });
});

describe("страница агента", () => {
  it("заголовок, кэш, стоимость, раскрытия", () => {
    const out = html(book());
    expect(out).toMatch(/The agent(&#x27;|')s book/);
    for (const part of ["Paper cash", "$80,000.00", "Book value", "$100,925.19", "at entry price"]) {
      expect(out).toContain(part);
    }
    expect(out).toMatch(/test tokens/i);
    expect(out).toMatch(/one key/i);
    expect(out).toMatch(/anyone can close/i);
    expect(out).toMatch(/once a day/i);
    expect(out).toContain(`href="${BASE_SEPOLIA.explorer}/address/${BASE_SEPOLIA.footnoteVault}"`);
    expect(out).toMatch(/block\D{0,40}123/);
  });
  it("открытые позиции: токен, отчёт, рост, вход, оценка, результат", () => {
    const out = html(book());
    for (const part of [
      "fpNVDA",
      "fpSNDK",
      "+105.85%",
      "+377.94%",
      "$155.60",
      "$722.80",
      "$170.00",
      "$10,925.19",
      "+$925.19",
      "2026-12-01",
      "2026-12-02 08:26 UTC",
      "Mark unavailable",
      `href="${BASE_SEPOLIA.explorer}/address/${tokens.nvda}"`,
    ]) {
      expect(out).toContain(part);
    }
    expect(out).toMatch(
      /<a(?=[^>]*data-route)(?=[^>]*href="\/facts\/1045810\/0001045810-26-000075\/1")[^>]*>/,
    );
    expect(out).toMatch(
      /<a(?=[^>]*data-route)(?=[^>]*href="\/facts\/2023554\/0001628280-26-068601\/1")[^>]*>/,
    );
  });
  it("все позиции оценены: нет пометки о цене входа", () => {
    const marks = new Map([
      [1045810, nvdaMark],
      [2023554, { roundId: 3n, answer: 70000000000n, updatedAt: 1796200000 }],
    ]);
    const out = html(book({ marks }));
    expect(out).not.toContain("at entry price");
    expect(out).not.toContain("Mark unavailable");
    expect(out).toContain("-$315.44");
    expect(out).toContain("$100,609.75");
  });
  it("провенанс: совпал, не опубликован, журнал не загрузился", () => {
    expect(html(book())).toContain("Transcript matches the on-chain hash");
    const other = { ...nvda, provenance: { ...nvda.provenance, transcriptHash: zero } };
    const missing = html(book({ positions: [other] }));
    expect(missing).toContain("Transcript not published");
    expect(missing).not.toContain("Transcript matches the on-chain hash");
    const failed = html(book({ journal: null }));
    expect(failed).toContain("Journal could not be loaded");
    expect(failed).not.toContain("Transcript matches the on-chain hash");
  });
  it("решения модели из журнала: BUY или PASS, компания, отчёт, довод модели", () => {
    const journal = parseJournal(journalText);
    const pass = { ...journal[0], decision: "PASS" as const, reason: "Growth is not proven." };
    const out = html(book({ journal: [...journal, pass as (typeof journal)[number]] }));
    expect(out).toContain("Model decisions");
    expect(out).toContain("BUY");
    expect(out).toContain("PASS");
    expect(out).toContain("Growth is not proven.");
    expect(out).toContain("Revenue grew 105.9% year over year, exceeding the 50% threshold.");
    expect(out).toContain("0001628280-26-068601");
  });
  it("replay AMD отдельно: архивные отчёты SEC, фиксированная цена, выход ниже порога", () => {
    const out = html(book());
    const replay = out.slice(out.search(/<h2[^>]*>[^<]*Replay/));
    expect(replay.length).toBeLessThan(out.length);
    for (const part of [
      "fpAMD",
      "+50.11%",
      "+44.67%",
      "$100.00",
      reasonText("BELOW_THRESHOLD"),
      "0000002488-26-000123-index.htm",
      "0000002488-26-000191-index.htm",
      `href="${BASE_SEPOLIA.explorer}/address/${BASE_SEPOLIA.replay.vault}"`,
    ]) {
      expect(replay).toContain(part);
    }
    expect(replay).toMatch(/fixed replay price/i);
    expect(replay).toMatch(/model did not take part/i);
    expect(replay).not.toContain('href="/facts/2488');
  });
  it("пустой портфель", () => {
    const out = html(book({ positions: [], marks: new Map(), cash: 100000000000000000000000n }));
    expect(out).toContain("No open positions.");
    expect(out).toContain("$100,000.00");
  });
});

const closedSndk = {
  status: "CLOSED" as const,
  closedAt: 1796170000,
  closeAccession: "0001628280-26-070000",
  closeVersion: 1,
  closeReason: "BELOW_THRESHOLD" as const,
  closePrice: 70000000000n,
  closeBps: 4000n,
};

// Подделка узлов: отвечает по адресу и имени функции, записывает каждый вызов.
type Call = { address: string; functionName: string; args?: readonly unknown[]; blockNumber?: bigint };
const struct = (p: AgentPosition) => ({
  cik: BigInt(p.cik),
  status: p.status === "OPEN" ? 1 : 2,
  openedAt: p.openedAt,
  closedAt: p.closedAt,
  version: p.version,
  closeVersion: p.closeVersion,
  closeReason: p.closeReason === "BELOW_THRESHOLD" ? 12 : 0,
  accession: stringToHex(p.accession, { size: 32 }),
  closeAccession: p.closeAccession ? stringToHex(p.closeAccession, { size: 32 }) : zero,
  shares: p.shares,
  openPrice: p.openPrice,
  closePrice: p.closePrice,
  openBps: p.openBps,
  closeBps: p.closeBps,
  provenance: p.provenance,
});

function fakeChains({
  sndkFeedFails = false,
  liveIsReplay = false,
  sndkClosed = false,
  replayIsReplay = true,
} = {}) {
  const sepoliaCalls: Call[] = [];
  const mainnetCalls: Call[] = [];
  const live = BASE_SEPOLIA.footnoteVault.toLowerCase();
  const replay = BASE_SEPOLIA.replay.vault.toLowerCase();
  const symbols: Record<string, string> = {
    [tokens.nvda.toLowerCase()]: "fpNVDA",
    [tokens.sndk.toLowerCase()]: "fpSNDK",
    [tokens.amd.toLowerCase()]: "fpAMD",
  };
  const sepolia = {
    getChainId: async () => 84532,
    async readContract(call: Call): Promise<unknown> {
      sepoliaCalls.push(call);
      const address = call.address.toLowerCase();
      const arg = call.args?.[0];
      if (address === baseSepolia.contracts.multicall3.address.toLowerCase()) return 123n;
      if (symbols[address] && call.functionName === "symbol") return symbols[address];
      if (address === live) {
        if (call.functionName === "isReplay") return liveIsReplay;
        if (call.functionName === "cash") return 80000000000000000000347n;
        if (call.functionName === "positionCount") return 2n;
        if (call.functionName === "position")
          return struct(arg === 1n ? nvda : sndkClosed ? { ...sndk, ...closedSndk } : sndk);
        if (call.functionName === "tokenOf") return arg === 1045810n ? tokens.nvda : tokens.sndk;
      }
      if (address === replay) {
        if (call.functionName === "isReplay") return replayIsReplay;
        if (call.functionName === "cash") return 100000000000000000000000n;
        if (call.functionName === "positionCount") return 1n;
        if (call.functionName === "position") return struct(amd);
        if (call.functionName === "tokenOf") return tokens.amd;
      }
      throw new Error(`unexpected Sepolia call ${call.functionName} at ${call.address}`);
    },
  };
  const nvdaFeed = BASE_MAINNET_FEEDS[1045810].feed.toLowerCase();
  const sndkFeed = BASE_MAINNET_FEEDS[2023554].feed.toLowerCase();
  const mainnet = {
    getChainId: async () => 8453,
    async readContract(call: Call): Promise<unknown> {
      mainnetCalls.push(call);
      const address = call.address.toLowerCase();
      if (address === sndkFeed && sndkFeedFails) throw new Error("rpc down");
      const ticker = address === nvdaFeed ? "NVDA" : address === sndkFeed ? "SNDK" : null;
      if (!ticker) throw new Error(`unexpected mainnet call ${call.functionName} at ${call.address}`);
      if (call.functionName === "decimals") return 8;
      if (call.functionName === "description") return `Coinbase ${ticker}`;
      if (call.functionName === "latestRoundData") {
        return ticker === "NVDA"
          ? [7n, 17000000000n, 0n, 1796200000n, 7n]
          : [3n, 70000000000n, 0n, 1796200000n, 3n];
      }
      throw new Error(`unexpected mainnet call ${call.functionName}`);
    },
  };
  return { sepolia, mainnet, sepoliaCalls, mainnetCalls };
}

describe("чтение портфеля из сети", () => {
  it("живое хранилище и replay в одном блоке, оценка только открытых позиций", async () => {
    const chains = fakeChains();
    const reader = createAgentBookReader({ ...chains, fetchJournal: async () => journalText });
    const result = await reader.read();
    expect(result.block).toBe(123n);
    expect(result.vault).toBe(BASE_SEPOLIA.footnoteVault);
    expect(result.cash).toBe(80000000000000000000347n);
    expect(result.positions).toEqual([nvda, sndk]);
    expect(result.replay).toEqual({ vault: BASE_SEPOLIA.replay.vault, positions: [amd] });
    expect([...result.marks]).toEqual([
      [1045810, nvdaMark],
      [2023554, { roundId: 3n, answer: 70000000000n, updatedAt: 1796200000 }],
    ]);
    expect(result.journal).toEqual(parseJournal(journalText));
    const pinned = chains.sepoliaCalls.filter(({ functionName }) => functionName !== "getBlockNumber");
    expect(pinned.length).toBeGreaterThan(0);
    for (const call of pinned) expect(call.blockNumber).toBe(123n);
  });
  it("сбой фида mainnet и журнала не роняет страницу", async () => {
    const chains = fakeChains({ sndkFeedFails: true });
    const reader = createAgentBookReader({
      ...chains,
      fetchJournal: () => Promise.reject(new Error("404")),
    });
    const result = await reader.read();
    expect([...result.marks]).toEqual([[1045810, nvdaMark]]);
    expect(result.journal).toBeNull();
    expect(result.positions).toHaveLength(2);
  });
  it("закрытую позицию не оценивают по mainnet", async () => {
    const chains = fakeChains({ sndkClosed: true });
    const reader = createAgentBookReader({ ...chains, fetchJournal: async () => journalText });
    const result = await reader.read();
    expect(result.positions[1]).toEqual({ ...sndk, ...closedSndk });
    expect([...result.marks]).toEqual([[1045810, nvdaMark]]);
    const sndkFeed = BASE_MAINNET_FEEDS[2023554].feed.toLowerCase();
    expect(chains.mainnetCalls.some(({ address }) => address.toLowerCase() === sndkFeed)).toBe(false);
  });
  it("живое хранилище с isReplay=true не показывается как живой портфель", async () => {
    const chains = fakeChains({ liveIsReplay: true });
    const reader = createAgentBookReader({ ...chains, fetchJournal: async () => journalText });
    await expect(reader.read()).rejects.toThrow();
  });
});

describe("M4: правки по аудиту", () => {
  const lines = journalText.trim().split("\n");
  const first = JSON.parse(lines[0] ?? "");
  it("M4-01: решение и довод берутся из сырого ответа модели, а не из поля answer журнала", () => {
    const tampered = {
      ...first,
      run: { ...first.run, answer: { ...first.run.answer, decision: "PASS", reason: "Edited." } },
    };
    const [decision] = parseJournal(JSON.stringify(tampered));
    expect(decision?.decision).toBe("BUY");
    expect(decision?.reason).toBe("Revenue grew 105.9% year over year, exceeding the 50% threshold.");
    expect(decision?.hashes.transcriptHash).toBe(nvdaTranscript);
    const broken = { ...first, run: { ...first.run, transcript: "not json" } };
    const noDecision = { ...first, run: { ...first.run, transcript: JSON.stringify({ reason: "x" }) } };
    expect(parseJournal([JSON.stringify(broken), JSON.stringify(noDecision)].join("\n"))).toEqual([]);
    const fenced = {
      ...first,
      run: { ...first.run, transcript: `\`\`\`json\n${first.run.transcript}\n\`\`\`` },
    };
    expect(parseJournal(JSON.stringify(fenced))[0]?.decision).toBe("BUY");
  });
  it("M4-01: строка с теми же хешами, но другим отчётом или компанией не подтверждает позицию", () => {
    const journal = parseJournal(journalText);
    const [nvdaDecision] = journal;
    if (!nvdaDecision) throw new Error("fixture");
    expect(matchDecision(nvda, [{ ...nvdaDecision, accession: "0001045810-26-000099" }])).toBeNull();
    expect(matchDecision(nvda, [{ ...nvdaDecision, version: 2 }])).toBeNull();
    expect(matchDecision(nvda, [{ ...nvdaDecision, cik: 2023554 }])).toBeNull();
    expect(matchDecision(nvda, journal)?.cik).toBe(1045810);
  });
  it("M4-02: закрыть может любой, но при свежей цене в зеркале, и страница это говорит", () => {
    expect(html(book())).toMatch(/Anyone can close[^<]*price/);
  });
  it("M4-10: PASS не проверяется по сети, и это сказано; закрытая позиция показывает сверку", () => {
    const out = html(book());
    expect(out).toMatch(/Only decisions that opened a position have hashes on-chain/i);
    const closed = { ...nvda, ...closedSndk, id: 1n };
    const withClosed = html(book({ positions: [closed, sndk] }));
    const section = withClosed.slice(withClosed.indexOf("Closed positions"));
    expect(section).toContain(reasonText("BELOW_THRESHOLD"));
    expect(section).toContain("Transcript matches the on-chain hash");
  });
  it("M4-16: хранилище replay с isReplay=false не показывается как replay", async () => {
    const chains = fakeChains({ replayIsReplay: false });
    const reader = createAgentBookReader({ ...chains, fetchJournal: async () => journalText });
    await expect(reader.read()).rejects.toThrow();
  });
});
