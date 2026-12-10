import type { Hex } from "./arena-ports.ts";
import { computeStats, hasAnalystVerdict, type MandateTruth, readAllAttempts } from "./attempts.ts";
import type { AttemptRecord } from "./play-ports.ts";
import type { ArenaStatsPorts } from "./stats-ports.ts";
import { createTruthReader, needsAttemptTruth } from "./truth.ts";

export async function readArenaStats(ports: ArenaStatsPorts) {
  const { arena, players, excluded, remember } = ports;
  const [records, registrations] = await Promise.all([readAllAttempts(arena), players.verifiedCount()]);

  const excludedPlayers = new Set(excluded.map((player) => player.toLowerCase()));
  const verdicts = records.filter(
    (record) => hasAnalystVerdict(record) && !excludedPlayers.has(record.player.toLowerCase()),
  );
  const verdictPlayers = new Set(verdicts.map(({ player }): Hex => `0x${player.slice(2).toLowerCase()}`));
  const verified = new Set<string>();
  const truth = new Map<AttemptRecord, MandateTruth>();
  const readTruth = createTruthReader(ports.truth);
  await Promise.all([
    ...[...verdictPlayers].map(async (player) => {
      if (await players.isVerified(player)) verified.add(player);
    }),
    ...verdicts.filter(needsAttemptTruth).map(async (record) => {
      truth.set(record, await (remember ? remember(record, readTruth) : readTruth(record)));
    }),
  ]);

  return {
    registrations,
    stats: computeStats(records, { excluded, truth: (record) => truth.get(record) ?? "unknown", verified }),
  };
}
