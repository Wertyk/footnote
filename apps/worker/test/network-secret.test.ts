import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createNetworkSecretStore } from "../src/stores.ts";

describe("daily HMAC secret", () => {
  it("persists 32 random bytes across runtime restarts and removes the preceding day", async () => {
    using db = new DatabaseSync(":memory:");
    const sql = {
      exec(query: string, ...bindings: (string | number | null)[]) {
        const rows = db.prepare(query).all(...bindings);
        return { toArray: () => rows };
      },
    };
    const yesterday = await createNetworkSecretStore(sql)(10);
    expect(yesterday.byteLength).toBe(32);
    expect(await createNetworkSecretStore(sql)(10)).toEqual(yesterday);
    expect(await createNetworkSecretStore(sql)(11)).not.toEqual(yesterday);
    expect(db.prepare("SELECT day FROM network_secrets").all()).toEqual([{ day: 11 }]);
  });
});
