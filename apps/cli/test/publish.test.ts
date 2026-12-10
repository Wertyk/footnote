import type { confirmFiling, proposeFiling } from "@footnote/application";
import { COMPANIES } from "@footnote/domain";
import { SecError } from "@footnote/infrastructure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createContractSender: vi.fn(() => ({ send: vi.fn(), readContract: vi.fn(), getChainId: vi.fn() })),
  propose: vi.fn<typeof proposeFiling>(),
  confirm: vi.fn<typeof confirmFiling>(),
}));

vi.mock("@footnote/infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/infrastructure")>()),
  createContractSender: mocks.createContractSender,
}));

vi.mock("@footnote/application", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@footnote/application")>()),
  proposeFiling: mocks.propose,
  confirmFiling: mocks.confirm,
}));

const rpcUrl = "http://unused.invalid";
const address = "0x1111111111111111111111111111111111111111";
const originalArgs = process.argv;
const originalExitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv("SEC_USER_AGENT", "Footnote tests test@example.test");
  vi.stubEnv("BASE_SEPOLIA_RPC_URL", rpcUrl);
  vi.stubEnv("FACT_REGISTRY_ADDRESS", address);
  vi.stubEnv("PUBLISHER_PRIVATE_KEY", undefined);
  vi.stubEnv("ATTESTOR_PRIVATE_KEY", undefined);
  process.exitCode = undefined;
  mocks.propose.mockResolvedValue({ ok: true, filing: "PROPOSED", tags: "PROPOSED", txs: ["0x01"] });
  mocks.confirm.mockResolvedValue({ ok: true, filing: "CONFIRMED", tags: "CONFIRMED", txs: ["0x02"] });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.argv = originalArgs;
  process.exitCode = originalExitCode;
});

async function run(command: string, identifier: string) {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.argv = [process.execPath, "footnote", command, identifier];
  await import("../src/index.ts");
  expect(stderr).not.toHaveBeenCalled();
  return log.mock.calls.map(([line]) => {
    expect(typeof line).toBe("string");
    const result: unknown = JSON.parse(String(line));
    return result;
  });
}

describe("publication CLI", () => {
  it("proposes by ticker with the publisher key", async () => {
    vi.stubEnv("PUBLISHER_PRIVATE_KEY", "publisher-placeholder");
    expect(await run("propose", "crcl")).toEqual([
      { ticker: "CRCL", ok: true, filing: "PROPOSED", tags: "PROPOSED", txs: ["0x01"] },
    ]);
    expect(mocks.createContractSender).toHaveBeenCalledExactlyOnceWith({
      rpcUrl,
      privateKey: "publisher-placeholder",
    });
    expect(mocks.propose).toHaveBeenCalledExactlyOnceWith(expect.anything(), 1876042);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("confirms by CIK with the attestor key", async () => {
    vi.stubEnv("ATTESTOR_PRIVATE_KEY", "attestor-placeholder");
    expect(await run("confirm", "0001876042")).toEqual([
      { cik: 1876042, ok: true, filing: "CONFIRMED", tags: "CONFIRMED", txs: ["0x02"] },
    ]);
    expect(mocks.createContractSender).toHaveBeenCalledExactlyOnceWith({
      rpcUrl,
      privateKey: "attestor-placeholder",
    });
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(expect.anything(), 1876042);
    expect(mocks.propose).not.toHaveBeenCalled();
  });

  it("exits with 1 when the only result is a refusal, with 0 on success", async () => {
    vi.stubEnv("ATTESTOR_PRIVATE_KEY", "attestor-placeholder");
    mocks.confirm.mockResolvedValue({ ok: false, reason: "NOTHING_PROPOSED" });
    await run("confirm", "CRCL");
    expect(process.exitCode).toBe(1);

    vi.resetModules();
    process.exitCode = undefined;
    mocks.confirm.mockResolvedValue({ ok: true, filing: "CONFIRMED", tags: "CONFIRMED", txs: [] });
    await run("confirm", "CRCL");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports only error metadata when the registry request fails", async () => {
    vi.stubEnv("PUBLISHER_PRIVATE_KEY", "publisher-placeholder");
    const transport = Object.assign(new TypeError(`Request failed at ${rpcUrl}`), { status: 429 });
    const failure = Object.assign(new Error("publisher-placeholder", { cause: transport }), {
      data: { errorName: "NotPending" },
    });
    mocks.propose.mockRejectedValueOnce(failure);
    expect(await run("propose", "CRCL")).toEqual([
      { ticker: "CRCL", ok: false, error: "Error -> TypeError (HTTP 429) (NotPending)" },
    ]);
    expect(process.exitCode).toBe(1);
  });

  it("runs all companies sequentially and reports failures without stopping", async () => {
    vi.stubEnv("ATTESTOR_PRIVATE_KEY", "attestor-placeholder");
    const order: string[] = [];
    mocks.confirm.mockImplementation(async (_ports, cik) => {
      order.push(`start:${cik}`);
      await Promise.resolve();
      order.push(`end:${cik}`);
      if (cik === 1045810) throw new SecError("SEC unavailable");
      if (cik === 320193) return { ok: false, reason: "NOTHING_PROPOSED" };
      return { ok: true, filing: "ALREADY_CONFIRMED", tags: "ALREADY_PINNED", txs: [] };
    });
    expect(await run("confirm", "all")).toEqual([
      { ticker: "NVDA", ok: false, error: "SEC unavailable" },
      { ticker: "AAPL", ok: false, reason: "NOTHING_PROPOSED" },
      ...COMPANIES.slice(2).map(({ ticker }) => ({
        ticker,
        ok: true,
        filing: "ALREADY_CONFIRMED",
        tags: "ALREADY_PINNED",
        txs: [],
      })),
    ]);
    expect(order).toEqual(COMPANIES.flatMap(({ cik }) => [`start:${cik}`, `end:${cik}`]));
    expect(mocks.createContractSender).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
  });
});
