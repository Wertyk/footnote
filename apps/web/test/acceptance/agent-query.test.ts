import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { agentBookReader } from "../../src/adapters/agent.ts";
import { agentBookQuery } from "../../src/containers/AgentPage.tsx";
import type { AgentBook } from "../../src/view/agent.ts";

vi.mock("../../src/adapters/agent.ts", () => ({ agentBookReader: { read: vi.fn() } }));

const book = (block: bigint): AgentBook => ({
  block,
  vault: "0x6d34AE5ADef133faD82C61C0493BC12AfE474581",
  cash: block,
  positions: [],
  marks: new Map(),
  journal: [],
  replay: { vault: "0x94D65894B11d98bDDdaBE7fD8d00018ceEEa4403", positions: [] },
});

it("M4-08: обновление с более старого блока не заменяет показанный портфель", async () => {
  const client = new QueryClient();
  vi.mocked(agentBookReader.read)
    .mockResolvedValueOnce(book(51n))
    .mockResolvedValueOnce(book(50n))
    .mockResolvedValueOnce(book(52n));
  expect((await client.fetchQuery(agentBookQuery)).block).toBe(51n);
  expect((await client.fetchQuery(agentBookQuery)).block).toBe(51n);
  expect((await client.fetchQuery(agentBookQuery)).block).toBe(52n);
  client.clear();
});
