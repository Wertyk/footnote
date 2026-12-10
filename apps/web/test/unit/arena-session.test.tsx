import type { PlayResult } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ArenaPage } from "../../src/containers/ArenaPage.tsx";

const player = "0x0000000000000000000000000000000000000001";

vi.mock("wagmi", () => ({
  useConnection: () => ({ address: player, chainId: BASE_SEPOLIA.chainId, isConnected: true }),
  useConnections: () => [],
  useConnectors: () => [],
  useConnect: vi.fn(),
  useDisconnect: vi.fn(),
  useSwitchChain: vi.fn(),
}));
vi.mock("../../src/adapters/wagmi.ts", () => ({ guestConnectorId: "guest", connectedWallet: vi.fn() }));

it("uses the current deployment's attempt session", () => {
  const client = new QueryClient();
  const session: PlayResult[] = [{ status: "WAITING", id: 7n }];
  const render = () =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ArenaPage />
      </QueryClientProvider>,
    );
  client.setQueryData(["arena-session", player], session);
  client.setQueryData(["arena-session", BASE_SEPOLIA.chainId, player, player], session);
  expect(render()).not.toContain("Attempt #7");

  client.setQueryData(
    ["arena-session", BASE_SEPOLIA.chainId, BASE_SEPOLIA.arena.toLowerCase(), player],
    session,
  );
  expect(render()).toContain("Attempt #7");
  client.clear();
});
