import { CommitRejected, type PlayerDraft } from "@footnote/application";
import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { encodeEventTopics, type Hex, UserRejectedRequestError } from "viem";
import { describe, expect, it } from "vitest";
import { createArenaApi, ensureGas } from "../../src/adapters/api.ts";
import { createDraftStore } from "../../src/adapters/drafts.ts";
import { createPlayerWallet } from "../../src/adapters/wallet.ts";

const player = `0x${"aa".repeat(20)}` as const;
const other = `0x${"bb".repeat(20)}` as const;
const commitment = `0x${"cc".repeat(32)}` as const;
const salt = `0x${"ab".repeat(32)}` as const;
const draft = (change: Partial<PlayerDraft> = {}): PlayerDraft => ({
  player,
  cik: 1,
  note: "заметка",
  salt,
  commitment,
  createdAt: 5,
  id: null,
  ...change,
});

const scope = { chainId: 84532, arena: `0x${"a1".repeat(20)}` } as const;

describe("черновики в браузере", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  };
  it("сохраняет, обновляет, переживает перезагрузку, большие номера целы", async () => {
    const storage = memory();
    await createDraftStore(storage, scope).save(draft());
    await createDraftStore(storage, scope).save(draft({ id: 2n ** 70n }));
    expect(await createDraftStore(storage, scope).list(player)).toEqual([draft({ id: 2n ** 70n })]);
  });
  it("игроки не видят чужие, регистр адреса не важен", async () => {
    const s = createDraftStore(memory(), scope);
    await s.save(draft());
    await s.save(draft({ player: other, commitment: salt }));
    expect(await s.list(player.toUpperCase().replace("0X", "0x") as Hex)).toEqual([draft()]);
    await s.remove(commitment);
    expect(await s.list(player)).toEqual([]);
    expect(await s.list(other)).toHaveLength(1);
  });
  it("испорченное хранилище не ломает страницу и не теряет новые черновики", async () => {
    const storage = memory();
    const s = createDraftStore(storage, scope);
    await s.save(draft());
    for (const key of storage.map.keys()) storage.map.set(key, '{"не":"то"');
    expect(await s.list(player)).toEqual([]);
    await s.save(draft());
    expect(await s.list(player)).toEqual([draft()]);
  });
  it("M2b-14: черновики другой Arena, другой сети и прежнего формата не видны и не тронуты", async () => {
    const storage = memory();
    storage.map.set("footnote:draft:records", '[{"прежний":"формат"}]');
    const others = [
      { ...scope, arena: `0x${"a2".repeat(20)}` },
      { ...scope, chainId: 8453 },
    ] as const;
    for (const other of others) await createDraftStore(storage, other).save(draft({ id: 5n }));
    const mine = createDraftStore(storage, { ...scope, arena: `0x${"A1".repeat(20)}` });
    expect(await mine.list(player)).toEqual([]);
    await mine.save(draft());
    expect(await createDraftStore(storage, scope).list(player)).toEqual([draft()]);
    await mine.remove(commitment);
    for (const other of others) {
      expect(await createDraftStore(storage, other).list(player)).toEqual([draft({ id: 5n })]);
    }
    expect(storage.map.get("footnote:draft:records")).toBe('[{"прежний":"формат"}]');
  });
  it("запись не удалась: ошибка наружу, иначе соль потеряется молча", async () => {
    const storage = {
      ...memory(),
      setItem: () => {
        throw new Error("quota");
      },
    };
    await expect(createDraftStore(storage, scope).save(draft())).rejects.toThrow("quota");
  });
});

describe("сервер арены", () => {
  const api = (status: number, body: unknown) => {
    const calls: [string, RequestInit | undefined][] = [];
    const server = createArenaApi({
      fetch: async (url, init) => {
        calls.push([String(url), init]);
        return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
      },
    });
    return { server, calls };
  };
  const input = { id: 7n, note: "n", salt };
  it("номер уходит строкой", async () => {
    const { server, calls } = api(200, { status: "RESOLVED", tx: "0x1" });
    expect(await server.submit(input)).toBe("RESOLVED");
    expect(calls[0]?.[0]).toBe("/api/attempts");
    expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual({ id: "7", note: "n", salt });
  });
  for (const status of [
    "QUEUED",
    "NOT_PENDING",
    "TOO_LATE",
    "BAD_NOTE",
    "COMMITMENT_MISMATCH",
    "UNKNOWN_COMPANY",
    "REGION",
    "INVALID",
    "ERROR",
  ] as const) {
    it(status, async () => expect(await api(400, { status }).server.submit(input)).toBe(status));
  }
  it("непонятный ответ это ERROR, а не успех", async () => {
    for (const body of ["<html>", { status: "WHAT" }, {}, null]) {
      expect(await api(200, body).server.submit(input)).toBe("ERROR");
    }
    expect(await api(500, { status: "RESOLVED" }).server.submit(input)).toBe("ERROR");
    expect(await api(502, { status: "QUEUED" }).server.submit(input)).toBe("ERROR");
    expect(await api(409, { status: "RESOLVED" }).server.submit(input)).toBe("ERROR");
  });
  it("M2-18: доступ: разрешено, запрещено или неизвестно; неизвестно это не разрешение", async () => {
    expect(await api(200, { actions: false }).server.access()).toBe("blocked");
    expect(await api(200, { actions: true }).server.access()).toBe("allowed");
    for (const [status, body] of [
      [500, "x"],
      [503, { actions: true }],
      [200, { actions: "no" }],
      [200, "<html>"],
      [404, {}],
    ] as const) {
      expect(await api(status, body).server.access()).toBe("unknown");
    }
    const down = createArenaApi({
      fetch: async () => {
        throw new TypeError("net");
      },
    });
    expect(await down.access()).toBe("unknown");
  });
});

describe("газ новому игроку", () => {
  const setup = (balances: bigint[], drip: string | Error = "SENT") => {
    const log: string[] = [];
    const queue = [...balances];
    return {
      log,
      deps: {
        balanceOf: async () => (queue.length > 1 ? queue.shift() : queue[0]) ?? 0n,
        drip: async () => {
          log.push("drip");
          if (drip instanceof Error) throw drip;
          return drip as "SENT";
        },
        pause: async () => {
          log.push("pause");
        },
      },
    };
  };
  it("хватает: не просит", async () => {
    const s = setup([5_000_000_000_000n]);
    expect(await ensureGas(s.deps, player)).toBe("ENOUGH");
    expect(s.log).toEqual([]);
  });
  it("пусто: просит и ждёт зачисления", async () => {
    const s = setup([0n, 0n, 20_000_000_000_000n]);
    expect(await ensureGas(s.deps, player)).toBe("SENT");
    expect(s.log.filter((l) => l === "drip")).toHaveLength(1);
  });
  for (const status of ["ALREADY", "LIMIT", "REGION", "ERROR"] as const) {
    it(`${status}: говорит, что газа нет`, async () =>
      expect(await ensureGas(setup([0n], status).deps, player)).toBe(status));
  }
  it("сеть упала: ERROR, страница не падает", async () =>
    expect(await ensureGas(setup([0n], new Error("net")).deps, player)).toBe("ERROR"));
  it("мало, но на попытку есть: LIMIT не мешает играть", async () =>
    expect(await ensureGas(setup([2_000_000_000_000n], "LIMIT").deps, player)).toBe("ENOUGH"));
});

describe("кошелёк", () => {
  const log = (c: Hex, id: bigint, address: Hex = BASE_SEPOLIA.arena) => ({
    address,
    topics: encodeEventTopics({
      abi: arenaAbi,
      eventName: "Committed",
      args: { id, player, cik: 1876042n },
    }) as [Hex, ...Hex[]],
    data: c,
  });
  const setup = (
    o: {
      logs?: ReturnType<typeof log>[];
      write?: Error;
      status?: "success" | "reverted";
      chainId?: number;
    } = {},
  ) => {
    const writes: unknown[] = [];
    const switches: number[] = [];
    const wallet = createPlayerWallet({
      address: player,
      chainId: async () => o.chainId ?? 84532,
      switchChain: async (id) => {
        switches.push(id);
      },
      write: async (request) => {
        writes.push(request);
        if (o.write) throw o.write;
        return "0x01";
      },
      receipt: async () => ({ status: o.status ?? "success", logs: o.logs ?? [log(commitment, 9n)] }),
    });
    return { wallet, writes, switches };
  };
  it("commit: свой контракт, свои аргументы, номер из события", async () => {
    const s = setup();
    expect(await s.wallet.commit(1876042, commitment)).toEqual({ id: 9n, tx: "0x01" });
    expect(s.writes).toEqual([
      {
        address: BASE_SEPOLIA.arena,
        abi: arenaAbi,
        functionName: "commit",
        args: [1876042n, commitment],
        chainId: 84532,
      },
    ]);
    expect(s.switches).toEqual([]);
  });
  it("чужие события и чужой контракт не путают", async () => {
    const s = setup({ logs: [log(commitment, 1n, other), log(salt, 2n), log(commitment, 9n)] });
    expect((await s.wallet.commit(1876042, commitment)).id).toBe(9n);
  });
  it("не та сеть: сначала переключает", async () => {
    const s = setup({ chainId: 1 });
    await s.wallet.commit(1876042, commitment);
    expect(s.switches).toEqual([84532]);
  });
  it("игрок отказался: CommitRejected", async () => {
    const s = setup({ write: new UserRejectedRequestError(new Error("no")) });
    await expect(s.wallet.commit(1876042, commitment)).rejects.toBeInstanceOf(CommitRejected);
  });
  it("обёрнутый отказ тоже узнаёт", async () => {
    const s = setup({ write: new Error("x", { cause: new UserRejectedRequestError(new Error("no")) }) });
    await expect(s.wallet.commit(1876042, commitment)).rejects.toBeInstanceOf(CommitRejected);
  });
  it("транзакция откатилась или события нет: ошибка, но не отказ", async () => {
    for (const o of [{ status: "reverted" as const }, { logs: [] }]) {
      const error = await setup(o)
        .wallet.commit(1876042, commitment)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(CommitRejected);
    }
  });
});
