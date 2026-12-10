import { computeStats } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { StatsView } from "../../src/view/StatsView.tsx";

vi.mock("@footnote/contracts-abi", async (importOriginal) => {
  const original = await importOriginal<typeof import("@footnote/contracts-abi")>();
  const { publisher, attestor, analyst } = original.BASE_SEPOLIA.roles;
  return {
    ...original,
    BASE_SEPOLIA: {
      ...original.BASE_SEPOLIA,
      roles: {
        publisher: publisher.toLowerCase(),
        attestor: attestor.toLowerCase(),
        analyst: analyst.toLowerCase(),
      },
    },
  };
});

it("links full addresses and labels wallet roles regardless of address casing", () => {
  const stats = computeStats([], { excluded: [], truth: () => "unknown", verified: new Set() });
  const html = renderToStaticMarkup(<StatsView stats={stats} registrations={0} block={1n} />);
  const { publisher, attestor, analyst } = BASE_SEPOLIA.roles;
  const labels = new Map<string, string>([
    [publisher, "publisher (also the agent and price keeper)"],
    [attestor, "attestor"],
    [analyst, "analyst"],
  ]);

  for (const wallet of BASE_SEPOLIA.ownWallets) {
    const role = labels.get(wallet.toLowerCase()) ?? "test wallet";
    expect(html).toContain(
      `<a class="num" href="${BASE_SEPOLIA.explorer}/address/${wallet}">${wallet}</a></dt><dd>${role}</dd>`,
    );
  }
});
