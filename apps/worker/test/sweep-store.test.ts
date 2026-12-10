import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createSweepStore, type Sql } from "../src/stores.ts";

it("сохраняет полный bigint-курсор и время запуска для нового экземпляра воркера", () => {
  using db = new DatabaseSync(":memory:");
  const sql: Sql = {
    exec(query, ...bindings) {
      const rows = db.prepare(query).all(...bindings);
      return { toArray: () => rows };
    },
  };
  const store = createSweepStore(sql);
  expect(store.load()).toEqual({ cursor: 1n, lastSweepAt: undefined });
  const cursor = 2n ** 70n;
  store.save(cursor, 1_000);
  expect(createSweepStore(sql).load()).toEqual({ cursor, lastSweepAt: 1_000 });
});
