import {
  type DecisionStore,
  type DripLedger,
  type Hex,
  type NoteStore,
  type PendingNote,
  ReservationLost,
} from "@footnote/application";
import { bytesToHex, hexToBytes } from "viem";
import { z } from "zod";

export type Sql = {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
};

function isHex32(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

function addColumn(sql: Sql, table: "notes" | "drips" | "sweep_state", name: string, type: string) {
  if (
    !sql
      .exec(`PRAGMA table_info(${table})`)
      .toArray()
      .some((column) => column.name === name)
  ) {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

function readNote({ id, note, salt, saved_at }: Record<string, unknown>): PendingNote & { savedAt: number } {
  if (typeof id !== "string" || typeof note !== "string" || !isHex32(salt) || typeof saved_at !== "number") {
    throw new Error("Invalid stored note");
  }
  return { id: BigInt(id), note, salt, savedAt: saved_at };
}

export function createNoteStore(sql: Sql): NoteStore & {
  count(): number;
  has(id: bigint): boolean;
  hasUntried(): boolean;
} {
  if (
    sql
      .exec("PRAGMA table_info(notes)")
      .toArray()
      .some((column) => column.name === "salt" && column.pk === 0)
  ) {
    addColumn(sql, "notes", "saved_at", "INTEGER NOT NULL DEFAULT 0");
    addColumn(sql, "notes", "tried_at", "INTEGER");
    sql.exec("ALTER TABLE notes RENAME TO notes_legacy");
  }
  sql.exec(
    "CREATE TABLE IF NOT EXISTS notes (id TEXT NOT NULL, salt TEXT NOT NULL COLLATE NOCASE, note TEXT NOT NULL, saved_at INTEGER NOT NULL, tried_at INTEGER, PRIMARY KEY (id, salt))",
  );
  if (sql.exec("PRAGMA table_info(notes_legacy)").toArray().length > 0) {
    sql.exec(
      "INSERT OR IGNORE INTO notes (id, salt, note, saved_at, tried_at) SELECT id, salt, note, saved_at, tried_at FROM notes_legacy",
    );
    sql.exec("DROP TABLE notes_legacy");
  }
  return {
    async save({ id, note, salt }, savedAt) {
      sql.exec(
        "INSERT INTO notes (id, note, salt, saved_at) VALUES (?, ?, ?, ?) ON CONFLICT(id, salt) DO UPDATE SET note = excluded.note",
        id.toString(),
        note,
        salt,
        savedAt,
      );
    },
    async list(limit) {
      return sql
        .exec(
          "SELECT id, note, salt, saved_at FROM notes ORDER BY COALESCE(tried_at, saved_at), length(id), id LIMIT ?",
          limit,
        )
        .toArray()
        .map(readNote);
    },
    async tried(id, at) {
      sql.exec("UPDATE notes SET tried_at = ? WHERE id = ?", at, id.toString());
    },
    async remove(id, salt) {
      if (salt === undefined) sql.exec("DELETE FROM notes WHERE id = ?", id.toString());
      else sql.exec("DELETE FROM notes WHERE id = ? AND salt = ?", id.toString(), salt);
    },
    has(id) {
      return sql.exec("SELECT 1 FROM notes WHERE id = ?", id.toString()).toArray().length > 0;
    },
    count() {
      return Number(sql.exec("SELECT COUNT(*) AS count FROM notes").toArray()[0]?.count);
    },
    hasUntried() {
      return sql.exec("SELECT 1 FROM notes WHERE tried_at IS NULL LIMIT 1").toArray().length > 0;
    },
  };
}

const storedInteger = z
  .string()
  .regex(/^-?\d+$/)
  .transform(BigInt);
const storedHex = z.templateLiteral(["0x", z.string().regex(/^(?:[0-9a-f]{2})+$/i)]);
const storedHash = z.custom<Hex>(isHex32);
const storedFact = z
  .object({
    tag: z.string(),
    unit: z.string(),
    startDay: z.int(),
    endDay: z.int(),
    value: storedInteger,
  })
  .nullable();
const storedDecision = z.object({
  resolution: z.object({
    id: storedInteger,
    player: z.templateLiteral(["0x", z.string().regex(/^[0-9a-f]{40}$/i)]),
    cik: z.int().positive(),
    commitment: storedHash,
    modelHash: storedHash,
    promptHash: storedHash,
    transcriptHash: storedHash,
    decision: z.enum(["BUY", "PASS"]),
    evidenceHash: storedHash,
    accession: z.string(),
    version: z
      .int()
      .nonnegative()
      .max(2 ** 32 - 1),
    deadline: z.int().nonnegative(),
  }),
  evidence: z.object({
    current: storedFact,
    prior: storedFact,
    opCurrent: storedFact,
    opPrior: storedFact,
    currentProof: z.array(storedHash),
    priorProof: z.array(storedHash),
    opCurrentProof: z.array(storedHash),
    opPriorProof: z.array(storedHash),
    claimedBps: storedInteger.nullable(),
  }),
  signature: storedHex,
});

export function createDecisionStore(sql: Sql): DecisionStore {
  const columns = sql.exec("PRAGMA table_info(decisions)").toArray();
  if (columns.length && !columns.some((column) => column.name === "commitment")) {
    sql.exec("ALTER TABLE decisions RENAME TO decisions_legacy");
  }
  sql.exec(
    "CREATE TABLE IF NOT EXISTS decisions (id TEXT NOT NULL, commitment TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (id, commitment))",
  );
  if (sql.exec("PRAGMA table_info(decisions_legacy)").toArray().length > 0) {
    sql.exec(
      "INSERT OR IGNORE INTO decisions (id, commitment, body) SELECT id, COALESCE(CASE WHEN json_valid(body) THEN lower(json_extract(body, '$.resolution.commitment')) END, ''), body FROM decisions_legacy",
    );
    sql.exec("DROP TABLE decisions_legacy");
  }
  return {
    async load(id, commitment) {
      const key = commitment.toLowerCase();
      const [row] = sql
        .exec("SELECT body FROM decisions WHERE id = ? AND commitment = ?", id.toString(), key)
        .toArray();
      if (typeof row?.body !== "string") return null;
      let body: unknown;
      try {
        body = JSON.parse(row.body);
      } catch {
        return null;
      }
      const decision = storedDecision.safeParse(body);
      return decision.success &&
        decision.data.resolution.id === id &&
        decision.data.resolution.commitment.toLowerCase() === key
        ? decision.data
        : null;
    },
    async save(decision) {
      const body = JSON.stringify(decision, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      );
      sql.exec(
        "INSERT INTO decisions (id, commitment, body) VALUES (?, ?, ?) ON CONFLICT(id, commitment) DO UPDATE SET body = excluded.body",
        decision.resolution.id.toString(),
        decision.resolution.commitment.toLowerCase(),
        body,
      );
    },
    async remove(id, commitment) {
      if (commitment === undefined) sql.exec("DELETE FROM decisions WHERE id = ?", id.toString());
      else
        sql.exec(
          "DELETE FROM decisions WHERE id = ? AND commitment = ?",
          id.toString(),
          commitment.toLowerCase(),
        );
    },
  };
}

export function resetArenaState(sql: Sql, address: Hex): void {
  sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const [arena] = sql.exec("SELECT value FROM meta WHERE key = 'arena'").toArray();
  const normalized = address.toLowerCase();
  if (arena?.value === normalized) return;
  sql.exec("DELETE FROM notes");
  sql.exec("DELETE FROM decisions");
  sql.exec("DELETE FROM sweep_state");
  sql.exec(
    "INSERT INTO meta (key, value) VALUES ('arena', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    normalized,
  );
}

type SweepState = { cursor: bigint; lastSweepAt: number | undefined; more?: true; revisit?: bigint };

export function createSweepStore(sql: Sql) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sweep_state (id INTEGER PRIMARY KEY CHECK (id = 1), cursor TEXT NOT NULL, started_at INTEGER NOT NULL)",
  );
  addColumn(sql, "sweep_state", "more", "INTEGER NOT NULL DEFAULT 0");
  addColumn(sql, "sweep_state", "revisit", "TEXT");
  return {
    load(): SweepState {
      const [row] = sql
        .exec("SELECT cursor, started_at, more, revisit FROM sweep_state WHERE id = 1")
        .toArray();
      if (!row) return { cursor: 1n, lastSweepAt: undefined };
      if (typeof row.cursor !== "string" || typeof row.started_at !== "number") {
        throw new Error("Invalid stored sweep state");
      }
      const state: SweepState = { cursor: BigInt(row.cursor), lastSweepAt: row.started_at };
      if (row.more === 1) state.more = true;
      if (typeof row.revisit === "string") state.revisit = BigInt(row.revisit);
      return state;
    },
    save(cursor: bigint, startedAt: number, more = false, revisit?: bigint) {
      sql.exec(
        "INSERT INTO sweep_state (id, cursor, started_at, more, revisit) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET cursor = excluded.cursor, started_at = excluded.started_at, more = excluded.more, revisit = excluded.revisit",
        cursor.toString(),
        startedAt,
        Number(more),
        revisit?.toString() ?? null,
      );
    },
  };
}

export function createDripLedger(
  sql: Sql,
  { network, networkLimit }: { network: string; networkLimit: number },
): DripLedger {
  sql.exec("CREATE TABLE IF NOT EXISTS drips (player TEXT PRIMARY KEY, day INTEGER NOT NULL, network TEXT)");
  addColumn(sql, "drips", "reserved_at", "INTEGER");
  addColumn(sql, "drips", "hash", "TEXT");
  addColumn(sql, "drips", "token", "TEXT");
  sql.exec("CREATE INDEX IF NOT EXISTS drips_by_day ON drips (day)");
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS drips_by_token ON drips (token) WHERE token IS NOT NULL");
  return {
    async reserve(player, day, dailyLimit, now, ttl) {
      const address = player.toLowerCase();
      sql.exec(
        "DELETE FROM drips WHERE (hash IS NULL AND reserved_at <= ?) OR (token IS NOT NULL AND reserved_at <= ?)",
        now - ttl.reserved,
        now - ttl.signed,
      );
      sql.exec("UPDATE drips SET network = NULL WHERE day < ? AND network IS NOT NULL", day);
      const token = crypto.randomUUID();
      const reserved = sql
        .exec(
          `INSERT INTO drips (player, day, network, reserved_at, token)
           SELECT ?, ?, ?, ?, ? FROM (
             SELECT COUNT(*) AS daily, COUNT(CASE WHEN network = ? THEN 1 END) AS local
             FROM drips WHERE day = ?
           ) WHERE daily < ? AND local < ?
           ON CONFLICT(player) DO NOTHING RETURNING token`,
          address,
          day,
          network,
          now,
          token,
          network,
          day,
          dailyLimit,
          networkLimit,
        )
        .toArray();
      if (reserved.length === 1) return { status: "OK", token };
      const exists = sql.exec("SELECT 1 FROM drips WHERE player = ?", address).toArray().length > 0;
      return { status: exists ? "ALREADY" : "LIMIT" };
    },
    async signed(token, hash) {
      const rows = sql
        .exec("UPDATE drips SET hash = ? WHERE token = ? RETURNING token", hash, token)
        .toArray();
      if (rows.length !== 1) throw new ReservationLost("Drip reservation was lost");
    },
    async settled(token) {
      sql.exec("UPDATE drips SET token = NULL WHERE token = ?", token);
    },
    async release(token) {
      sql.exec("DELETE FROM drips WHERE token = ?", token);
    },
  };
}

export function createNetworkSecretStore(sql: Sql) {
  sql.exec("CREATE TABLE IF NOT EXISTS network_secrets (day INTEGER PRIMARY KEY, secret TEXT NOT NULL)");
  return async (day: number): Promise<Uint8Array> => {
    sql.exec("DELETE FROM network_secrets WHERE day < ?", day);
    const [row] = sql.exec("SELECT secret FROM network_secrets WHERE day = ?", day).toArray();
    if (row) {
      const { secret } = row;
      if (!isHex32(secret)) {
        throw new Error("Invalid stored network secret");
      }
      return hexToBytes(secret);
    }
    const secret = crypto.getRandomValues(new Uint8Array(32));
    sql.exec("INSERT INTO network_secrets (day, secret) VALUES (?, ?)", day, bytesToHex(secret));
    return secret;
  };
}
