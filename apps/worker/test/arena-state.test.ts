import { DatabaseSync } from "node:sqlite";
import type { SignedDecision } from "@footnote/application";
import { expect, it } from "vitest";
import {
  createDecisionStore,
  createDripLedger,
  createNoteStore,
  createSweepStore,
  resetArenaState,
  type Sql,
} from "../src/stores.ts";

const firstArena = "0x111111111111111111111111111111111111111a";
const secondArena = "0x222222222222222222222222222222222222222b";
const player = "0xaaaaaa0000000000000000000000000000000000";
const salt: `0x${string}` = `0x${"ab".repeat(32)}`;
const other: `0x${string}` = `0x${"cd".repeat(32)}`;
const decision: SignedDecision = {
  resolution: {
    id: 7n,
    player,
    cik: 1,
    commitment: salt,
    decision: "PASS",
    modelHash: salt,
    promptHash: salt,
    transcriptHash: salt,
    evidenceHash: salt,
    accession: "0000000001-26-000001",
    version: 1,
    deadline: 100,
  },
  evidence: {
    current: null,
    prior: null,
    opCurrent: null,
    opPrior: null,
    currentProof: [],
    priorProof: [],
    opCurrentProof: [],
    opPriorProof: [],
    claimedBps: null,
  },
  signature: "0x01",
};

it("привязывает очередь и курсор к Arena, сохраняя историю выдач", async () => {
  using db = new DatabaseSync(":memory:");
  const sql: Sql = {
    exec(query, ...bindings) {
      const rows = db.prepare(query).all(...bindings);
      return { toArray: () => rows };
    },
  };
  const notes = createNoteStore(sql);
  const decisions = createDecisionStore(sql);
  const sweep = createSweepStore(sql);
  const ledger = createDripLedger(sql, { network: "n", networkLimit: 2 });
  const seed = async () => {
    await notes.save({ id: 7n, note: "Circle", salt }, 100);
    await notes.save({ id: 7n, note: "Other", salt: other }, 100);
    await decisions.save(decision);
    await decisions.save({ ...decision, resolution: { ...decision.resolution, commitment: other } });
    sweep.save(51n, 100);
  };
  await seed();
  const ttl = { reserved: 600, signed: 3_600 };
  const reservation = await ledger.reserve(player, 1, 150, 100, ttl);
  if (reservation.status !== "OK") throw new Error(reservation.status);
  await ledger.signed(reservation.token, "0x01");
  await ledger.settled(reservation.token);

  resetArenaState(sql, firstArena);
  expect(notes.count()).toBe(0);
  expect(sweep.load()).toMatchObject({ cursor: 1n, lastSweepAt: undefined });
  expect(await decisions.load(7n, salt)).toBeNull();
  expect(await decisions.load(7n, other)).toBeNull();
  await seed();

  resetArenaState(sql, "0x111111111111111111111111111111111111111A");
  expect(notes.count()).toBe(2);
  expect(sweep.load()).toMatchObject({ cursor: 51n, lastSweepAt: 100 });
  expect(await decisions.load(7n, salt)).not.toBeNull();
  expect(await decisions.load(7n, other)).not.toBeNull();

  resetArenaState(sql, secondArena);
  expect(notes.count()).toBe(0);
  expect(sweep.load()).toMatchObject({ cursor: 1n, lastSweepAt: undefined });
  expect(await decisions.load(7n, salt)).toBeNull();
  expect(await decisions.load(7n, other)).toBeNull();
  expect(await ledger.reserve(player, 2, 150, 100_000, ttl)).toEqual({ status: "ALREADY" });
});
