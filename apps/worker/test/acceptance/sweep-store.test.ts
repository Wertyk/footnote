import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createSweepStore, type Sql } from "../../src/stores.ts";

it("курсор уборки обновляется и переживает перезапуск", () => {
  const db = new DatabaseSync(":memory:");
  const sql: Sql = {
    exec: (query, ...bindings) => {
      const rows = db.prepare(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
  const store = createSweepStore(sql);
  expect(store.load()).toEqual({ cursor: 1n, lastSweepAt: undefined });
  store.save(5n, 100);
  store.save(2n ** 70n, 700);
  expect(createSweepStore(sql).load()).toEqual({ cursor: 2n ** 70n, lastSweepAt: 700 });
});
