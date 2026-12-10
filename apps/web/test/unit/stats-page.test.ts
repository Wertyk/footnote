import { computeStats } from "@footnote/application";
import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { readStats } from "../../src/adapters/chain.ts";
import { statsQuery } from "../../src/containers/ReadPages.tsx";

vi.mock("../../src/adapters/chain.ts", () => ({ readStats: vi.fn() }));

it("keeps the displayed report when the next block is older", async () => {
  const client = new QueryClient();
  const stats = computeStats([], { excluded: [], truth: () => "unknown", verified: new Set() });
  const displayed = { block: 50n, registrations: 4n, stats };
  const older = { block: 49n, registrations: 3n, stats };
  const newer = { block: 51n, registrations: 5n, stats };
  vi.mocked(readStats)
    .mockResolvedValueOnce(displayed)
    .mockResolvedValueOnce(older)
    .mockResolvedValueOnce(newer);

  expect(await client.fetchQuery(statsQuery)).toEqual(displayed);
  expect(await client.fetchQuery(statsQuery)).toEqual(displayed);
  expect(await client.fetchQuery(statsQuery)).toEqual(newer);
  client.clear();
});
