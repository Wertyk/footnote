import type { Fact, Filing } from "@footnote/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type AnalystModel,
  type AnalystRun,
  AnalystUnavailable,
  type ArenaExpirer,
  type ArenaGateway,
  type AttemptView,
  type DecisionStore,
  type NoteStore,
  type PendingNote,
  type PublishedFiling,
  type ResolutionSigner,
  resolveAttempt,
  retryPending,
  submitNote,
  UnconfirmedTransaction,
} from "../../src/index.ts";

const committedAt = 1_796_000_000;
const input = { id: 1n, note: "  Revenue grew 100%.", salt: "0x01" } as const;
const filing: Filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20_660,
  filedDay: 20_691,
};
const attempt: AttemptView = {
  id: input.id,
  player: "0x01",
  commitment: "0xAA",
  cik: filing.cik,
  status: "PENDING",
  committedAt,
};
const published: PublishedFiling = { ...filing, version: 1, root: "0xBB", sourceHash: "0xCC" };
const tags = { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" };
const current: Fact = { tag: tags.revenue, unit: "USD", startDay: 20_570, endDay: 20_660, value: 200n };
const prior: Fact = { ...current, startDay: 20_205, endDay: 20_295, value: 100n };
const opCurrent: Fact = { ...current, tag: tags.operatingIncome, value: -50n };
const wrongOpPrior: Fact = { ...prior, tag: tags.operatingIncome, startDay: 20_206, value: -60n };
const facts = [current, prior, opCurrent, wrongOpPrior];
const analystRun: AnalystRun = {
  answer: { decision: "BUY", reason: "growth", growthPct: 100 },
  modelId: "model",
  promptId: "prompt",
  transcript: "raw",
};

function setup() {
  return {
    arena: {
      attempt: vi.fn<ArenaGateway["attempt"]>().mockResolvedValue(attempt),
      resolve: vi.fn<ArenaGateway["resolve"]>().mockResolvedValue("0x02"),
    },
    source: { latestFiling: vi.fn(async () => filing), facts: vi.fn(async () => facts) },
    trees: {
      build: () => ({ root: "0xbb" as const, has: () => true, proof: () => ["0x03" as const] }),
      digest: () => "0xcc" as const,
      leaf: () => "0x03" as const,
    },
    registry: { latest: vi.fn(async (): Promise<PublishedFiling | null> => published) },
    hasher: {
      commitment: vi.fn(() => "0xaa" as const),
      text: () => "0x04" as const,
      evidence: () => "0x05" as const,
    },
    companies: { find: () => ({ name: "Company", tags }) },
    clock: { now: vi.fn(() => committedAt) },
    pause: vi.fn(async (_ms: number) => {}),
    analyst: {
      analyse: vi.fn<AnalystModel["analyse"]>().mockResolvedValue(analystRun),
    },
    signer: { sign: vi.fn<ResolutionSigner["sign"]>().mockResolvedValue("0x06") },
    decisions: {
      load: vi.fn<DecisionStore["load"]>().mockResolvedValue(null),
      save: vi.fn<DecisionStore["save"]>(),
      remove: vi.fn<DecisionStore["remove"]>(),
    },
  };
}

describe("resolveAttempt", () => {
  it("обрабатывает ровно 60 секунд до конца и ищет операционную прибыль по обоим дням", async () => {
    const deps = setup();
    deps.clock.now.mockReturnValue(committedAt + 3540);

    expect(await resolveAttempt(deps, input)).toEqual({ status: "RESOLVED", tx: "0x02" });
    expect(deps.hasher.commitment).toHaveBeenCalledWith(attempt.player, input.salt, input.note);
    expect(deps.analyst.analyse).toHaveBeenCalledWith({ company: "Company", note: input.note });
    expect(deps.arena.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ deadline: committedAt + 3600 }),
      expect.objectContaining({ opCurrent, opCurrentProof: ["0x03"], opPrior: null, opPriorProof: [] }),
      "0x06",
    );
  });

  it("повторяет чтение NONE пять раз с суммарной паузой не больше четырёх секунд", async () => {
    const deps = setup();
    deps.arena.attempt.mockResolvedValue({ ...attempt, status: "NONE" });
    expect(await resolveAttempt(deps, input)).toEqual({ status: "NOT_PENDING" });
    expect(deps.arena.attempt).toHaveBeenCalledTimes(6);
    expect(deps.pause).toHaveBeenCalledTimes(5);
    expect(deps.pause.mock.calls.reduce((total, [ms]) => total + ms, 0)).toBeLessThanOrEqual(4_000);
  });

  it("ограничивает срок подписи десятью минутами", async () => {
    const deps = setup();
    deps.analyst.analyse.mockImplementationOnce(async () => {
      deps.clock.now.mockReturnValue(committedAt + 30);
      return analystRun;
    });
    await resolveAttempt(deps, input);
    expect(deps.signer.sign).toHaveBeenCalledWith(expect.objectContaining({ deadline: committedAt + 630 }));
  });

  it("доставляет подписанное решение без чтения реестра, пока подпись действительна", async () => {
    const deps = setup();
    deps.arena.resolve.mockRejectedValueOnce(new UnconfirmedTransaction("0x01"));
    await expect(resolveAttempt(deps, input)).rejects.toBeInstanceOf(UnconfirmedTransaction);
    const saved = deps.decisions.save.mock.calls[0]?.[0];
    if (!saved) throw new Error("Missing signed decision");
    deps.decisions.load.mockResolvedValue(saved);
    deps.registry.latest.mockRejectedValue(new Error("registry unavailable"));
    deps.clock.now.mockReturnValue(saved.resolution.deadline - 1);
    await expect(resolveAttempt(deps, input)).resolves.toEqual({ status: "RESOLVED", tx: "0x02" });
    expect(deps.registry.latest).toHaveBeenCalledOnce();
    expect(deps.arena.resolve).toHaveBeenLastCalledWith(saved.resolution, saved.evidence, saved.signature);
    expect(deps.signer.sign).toHaveBeenCalledOnce();
  });

  it("при завершённой попытке удаляет решение только для совпавшей заметки", async () => {
    const deps = setup();
    deps.arena.attempt.mockResolvedValue({ ...attempt, status: "RESOLVED" });
    deps.hasher.commitment.mockReturnValueOnce("0xaa");
    await expect(resolveAttempt(deps, input)).resolves.toEqual({ status: "NOT_PENDING" });
    expect(deps.decisions.remove).toHaveBeenCalledExactlyOnceWith(input.id, attempt.commitment);

    deps.decisions.remove.mockClear();
    deps.arena.attempt.mockResolvedValue({ ...attempt, status: "VOID", commitment: "0xbb" });
    await expect(resolveAttempt(deps, input)).resolves.toEqual({ status: "NOT_PENDING" });
    expect(deps.decisions.remove).not.toHaveBeenCalled();
  });

  it("проверяет статус и срок до проверки заметки", async () => {
    const deps = setup();
    deps.clock.now.mockReturnValue(committedAt + 3541);
    deps.arena.attempt.mockResolvedValueOnce({ ...attempt, status: "VOID" });
    const invalid = { ...input, note: "" };
    expect(await resolveAttempt(deps, invalid)).toEqual({ status: "NOT_PENDING" });
    expect(deps.clock.now).not.toHaveBeenCalled();
    expect(await resolveAttempt(deps, invalid)).toEqual({ status: "TOO_LATE" });
    expect(deps.hasher.commitment).not.toHaveBeenCalled();
  });

  it("отклоняет чужой accession до получения фактов", async () => {
    const deps = setup();
    deps.registry.latest.mockResolvedValue({ ...published, accession: "0000000001-26-000002" });
    expect(await resolveAttempt(deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(deps.source.facts).not.toHaveBeenCalled();
    expect(deps.analyst.analyse).not.toHaveBeenCalled();
  });

  it("отклоняет sourceHash даже при совпавшем корне", async () => {
    const deps = setup();
    deps.registry.latest.mockResolvedValue({ ...published, sourceHash: "0xdd" });
    expect(await resolveAttempt(deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(deps.analyst.analyse).not.toHaveBeenCalled();
  });

  it("не подписывает запрос, если окно истекло за время анализа", async () => {
    const deps = setup();
    deps.clock.now.mockReturnValue(committedAt + 3540);
    deps.analyst.analyse.mockImplementationOnce(async () => {
      deps.clock.now.mockReturnValue(committedAt + 3601);
      return analystRun;
    });
    expect(await resolveAttempt(deps, input)).toEqual({ status: "TOO_LATE" });
    expect(deps.analyst.analyse).toHaveBeenCalledOnce();
    expect(deps.signer.sign).not.toHaveBeenCalled();
  });

  it("не запускает модель, если после сверки отчёта осталось меньше минуты", async () => {
    const deps = setup();
    deps.clock.now.mockReturnValue(committedAt + 3540);
    deps.source.facts.mockImplementationOnce(async () => {
      deps.clock.now.mockReturnValue(committedAt + 3541);
      return facts;
    });
    expect(await resolveAttempt(deps, input)).toEqual({ status: "TOO_LATE" });
    expect(deps.analyst.analyse).not.toHaveBeenCalled();
  });

  it("пробрасывает неожиданную ошибку модели и ошибку подписанта", async () => {
    const deps = setup();
    const modelError = new Error("unexpected");
    deps.analyst.analyse.mockRejectedValueOnce(modelError);
    await expect(resolveAttempt(deps, input)).rejects.toBe(modelError);
    const signerError = new AnalystUnavailable("signer failure");
    deps.signer.sign.mockRejectedValueOnce(signerError);
    await expect(resolveAttempt(deps, input)).rejects.toBe(signerError);
    expect(deps.arena.resolve).not.toHaveBeenCalled();
  });
});

describe("submitNote", () => {
  it("после успеха удаляет только отправленный вариант заметки", async () => {
    const deps = setup();
    const remove = vi.fn<NoteStore["remove"]>();
    const notes: NoteStore = { save: async () => {}, list: async () => [], tried: async () => {}, remove };
    await expect(submitNote({ ...deps, notes }, input)).resolves.toMatchObject({ status: "RESOLVED" });
    expect(remove).toHaveBeenCalledExactlyOnceWith(input.id, input.salt);
    expect(deps.decisions.remove).toHaveBeenCalledExactlyOnceWith(input.id, attempt.commitment);
  });

  it("ставит в очередь при расхождении источника и опубликованного отчёта", async () => {
    const deps = setup();
    deps.registry.latest.mockResolvedValue({ ...published, sourceHash: "0xdd" });
    const save = vi.fn<NoteStore["save"]>().mockResolvedValue(undefined);
    const notes: NoteStore = { save, list: async () => [], tried: async () => {}, remove: async () => {} };

    await expect(submitNote({ ...deps, notes }, input)).resolves.toEqual({
      status: "QUEUED",
      reason: "SOURCE_MISMATCH",
    });
    expect(save).toHaveBeenCalledExactlyOnceWith(input, committedAt);
  });
});

describe("retryPending", () => {
  it.each(["NONE", "PENDING", "RESOLVED", "VOID"] as const)(
    "%s с чужим commitment сохраняется до истечения двух часов",
    async (status) => {
      const deps = setup();
      const expire = vi.fn<ArenaExpirer["expire"]>();
      const remove = vi.fn<NoteStore["remove"]>();
      const notes: NoteStore = {
        save: async () => {},
        tried: async () => {},
        list: async () => [{ ...input, savedAt: committedAt }],
        remove,
      };
      const ports = { ...deps, arena: { ...deps.arena, expire }, notes };
      deps.arena.attempt.mockResolvedValue({ ...attempt, status, commitment: "0xbb" });

      deps.clock.now.mockReturnValue(committedAt + 7_199);
      expect(await retryPending(ports)).toMatchObject({ kept: 1 });
      expect(remove).not.toHaveBeenCalled();
      expect(deps.decisions.remove).not.toHaveBeenCalled();

      deps.clock.now.mockReturnValue(committedAt + 7_200);
      expect(await retryPending(ports)).toMatchObject({ dropped: 1 });
      expect(remove).toHaveBeenCalledExactlyOnceWith(input.id, input.salt);
      expect(deps.decisions.remove).not.toHaveBeenCalled();
      expect(expire).not.toHaveBeenCalled();
    },
  );

  it("обрабатывает id по одному в порядке возрастания и учитывает ошибку удаления", async () => {
    const deps = setup();
    deps.clock.now.mockReturnValue(committedAt + 3601);
    const stored = new Map<bigint, PendingNote & { savedAt: number }>([
      [2n, { ...input, id: 2n, savedAt: committedAt }],
      [10n, { ...input, id: 10n, savedAt: committedAt }],
    ]);
    const events: string[] = [];
    deps.arena.attempt.mockImplementation(async (id) => {
      events.push(`attempt ${id}`);
      return { ...attempt, id };
    });
    const expire: ArenaExpirer["expire"] = async (id) => {
      events.push(`expire ${id}`);
      return "0x07";
    };
    const notes: NoteStore = {
      save: async (note, savedAt) => {
        stored.set(note.id, { ...note, savedAt });
      },
      list: async (limit) => [...stored.values()].slice(0, limit),
      tried: async (id) => void events.push(`tried ${id}`),
      remove: async (id) => {
        events.push(`remove ${id}`);
        if (id === 2n) throw new Error("storage");
        stored.delete(id);
      },
    };

    expect(await retryPending({ ...deps, arena: { ...deps.arena, expire }, notes })).toEqual({
      resolved: 0,
      voided: 1,
      dropped: 0,
      kept: 0,
      failed: 1,
    });
    expect(events).toEqual([
      "tried 2",
      "attempt 2",
      "expire 2",
      "remove 2",
      "tried 10",
      "attempt 10",
      "expire 10",
      "remove 10",
    ]);
    expect([...stored.keys()]).toEqual([2n]);
  });
});
