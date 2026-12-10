import { describe, expect, it, vi } from "vitest";
import { type AgentPorts, type AnalystRun, runAgentTick, UnconfirmedTransaction } from "../../src/index.ts";

const cik = 2488;
const tags = { revenue: "revenue", operatingIncome: "income" };
const filing = {
  cik,
  accession: "0000002488-26-000123",
  form: 2,
  periodEndDay: 20_454,
  filedDay: 20_490,
} as const;

function setup() {
  const prior = { tag: tags.revenue, unit: "USD", startDay: 19_725, endDay: 20_089, value: 100n };
  const current = { ...prior, startDay: 20_090, endDay: 20_454, value: 80n };
  const root = "0xaa";
  const sourceHash = "0xbb";
  const facts = vi.fn(async () => [current, prior]);
  const analyse = vi.fn(
    async (): Promise<AnalystRun> => ({
      answer: { decision: "PASS", reason: "Revenue fell" },
      modelId: "m",
      promptId: "p",
      transcript: "pass",
    }),
  );
  const proof = vi.fn(() => []);
  const build = vi.fn(() => ({ root, proof, has: () => true }) as const);
  const positions = vi.fn<AgentPorts["vault"]["openPosition"]>().mockResolvedValue(null);
  const preview = vi.fn<AgentPorts["vault"]["preview"]>().mockResolvedValue({
    mask: 3,
    reason: "OPERATING_INCOME_NOT_HIGHER",
  });
  const ports: AgentPorts = {
    unconfirmed: new Map<number, number>(),
    companies: { find: () => ({ name: "AMD", tags }) },
    source: { latestFiling: async () => filing, facts },
    trees: { build, digest: () => sourceHash, leaf: () => "0xcc" },
    registry: { latest: async () => ({ ...filing, version: 1, root, sourceHash }) },
    analyst: { analyse },
    hasher: { text: () => "0xdd" },
    journal: { judged: async () => null, remember: async () => {} },
    clock: { now: () => 0 },
    feed: { latest: async () => null },
    mirror: { current: async () => null, mirror: async () => "0x00" },
    vault: {
      isListed: async () => true,
      openPosition: positions,
      preview,
      open: async () => "0x01",
      breakThesis: async () => "0x02",
    },
  };
  return { ports, facts, analyse, build, positions, preview };
}

describe("agent evidence and notes", () => {
  it("writes an annual note with a decline using a single SEC snapshot", async () => {
    const { ports, facts, analyse, build, preview } = setup();
    expect(await runAgentTick(ports, [cik])).toEqual([{ cik, action: "SKIPPED", reason: "ANALYST_PASS" }]);
    expect(analyse).toHaveBeenCalledWith({
      company: "AMD",
      note: "AMD filed a 10-K for the year ended 2026-01-01. Revenue was $80, against $100 a year earlier, down 20.0% year over year.",
    });
    expect(facts).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
  });

  it("does not read the position when the report metadata disagrees", async () => {
    const { ports, positions } = setup();
    const latest = ports.registry.latest;
    ports.registry.latest = async (cik) => {
      const row = await latest(cik);
      return row && { ...row, filedDay: row.filedDay + 1 };
    };
    expect(await runAgentTick(ports, [cik])).toEqual([{ cik, action: "SKIPPED", reason: "UNVERIFIED" }]);
    expect(positions).not.toHaveBeenCalled();
  });

  it("does not treat missing operating income facts as a proven break", async () => {
    const { ports, positions, preview } = setup();
    positions.mockResolvedValue({ id: 1n, cik, accession: filing.accession, version: 0 });
    expect(await runAgentTick(ports, [cik])).toEqual([{ cik, action: "HELD", reason: "BREAK_NOT_PROVEN" }]);
    expect(preview).toHaveBeenCalledWith(cik, expect.objectContaining({ opCurrent: null, opPrior: null }));
  });

  it.each(["mirror", "breakThesis"])("backs off through second 600 after %s", async (step) => {
    const { ports, positions, preview } = setup();
    positions.mockResolvedValue({ id: 1n, cik, accession: filing.accession, version: 0 });
    preview.mockResolvedValue({ mask: 3, reason: "BELOW_THRESHOLD" });
    let now = 0;
    ports.clock.now = () => now;
    ports.feed.latest = async () => ({ roundId: 7n, answer: 42n, updatedAt: now });
    const readMirror = vi.spyOn(ports.mirror, "current");
    const send = step === "mirror" ? vi.spyOn(ports.mirror, "mirror") : vi.spyOn(ports.vault, "breakThesis");
    const error = new UnconfirmedTransaction("0xfeed");
    send.mockRejectedValueOnce(error);
    const onFailure = vi.fn();
    expect(await runAgentTick(ports, [cik], onFailure)).toEqual([]);
    expect(onFailure).toHaveBeenCalledWith(cik, error);
    now = 600;
    expect(await runAgentTick(ports, [cik])).toEqual([{ cik, action: "SKIPPED", reason: "UNCONFIRMED" }]);
    expect(readMirror).toHaveBeenCalledTimes(1);
    now = 601;
    expect(await runAgentTick(ports, [cik])).toMatchObject([{ action: "BROKEN" }]);
  });

  it("retries at once after a failure whose outcome is known", async () => {
    const { ports, positions, preview } = setup();
    positions.mockResolvedValue({ id: 1n, cik, accession: filing.accession, version: 0 });
    preview.mockResolvedValue({ mask: 3, reason: "BELOW_THRESHOLD" });
    ports.feed.latest = async () => ({ roundId: 7n, answer: 42n, updatedAt: 0 });
    vi.spyOn(ports.vault, "breakThesis").mockRejectedValueOnce(new Error("reverted"));
    expect(await runAgentTick(ports, [cik], vi.fn())).toEqual([]);
    expect(await runAgentTick(ports, [cik])).toMatchObject([{ action: "BROKEN" }]);
  });

  it("passes the verified filing to open once and reports a stale filing as a failure", async () => {
    const { ports, analyse, preview } = setup();
    analyse.mockImplementation(async () => ({
      answer: { decision: "BUY", reason: "", currentValue: 80, priorValue: 100 },
      modelId: "m",
      promptId: "p",
      transcript: "buy",
    }));
    preview.mockResolvedValue({ mask: 7, reason: "OK" });
    ports.feed.latest = async () => ({ roundId: 7n, answer: 42n, updatedAt: 0 });
    const latest = vi.spyOn(ports.registry, "latest");
    const error = new Error("StaleFiling");
    const open = vi.spyOn(ports.vault, "open").mockRejectedValue(error);
    const onFailure = vi.fn();
    expect(await runAgentTick(ports, [cik], onFailure)).toEqual([]);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ accession: filing.accession, version: 1 }));
    expect(latest).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(cik, error);
  });
});
