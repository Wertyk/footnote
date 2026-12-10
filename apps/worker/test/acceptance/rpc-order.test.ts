import { describe, expect, it } from "vitest";
import { rpcUrls } from "../../src/runtime.ts";

describe("порядок узлов", () => {
  it("свой узел первым, публичные следом", () => {
    expect(rpcUrls("https://rpc.example/key")).toEqual([
      "https://rpc.example/key",
      "https://base-sepolia-rpc.publicnode.com",
      "https://base-sepolia.gateway.tenderly.co",
      "https://sepolia.base.org",
    ]);
  });
  it("sepolia.base.org остаётся последним, даже если задан в настройке", () => {
    expect(rpcUrls("https://sepolia.base.org").at(-1)).toBe("https://sepolia.base.org");
    expect(rpcUrls("https://sepolia.base.org")).toHaveLength(3);
  });
});
