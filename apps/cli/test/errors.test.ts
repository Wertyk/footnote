import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalArgs = process.argv;
const originalExitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("SEC_USER_AGENT", "Footnote tests secret-contact@example.test");
  process.exitCode = undefined;
});

afterEach(() => {
  process.argv = originalArgs;
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function run(...args: string[]) {
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.argv = [process.execPath, "footnote", ...args];
  await import("../src/index.ts");
  expect(process.exitCode).toBe(1);
  expect(stderr).toHaveBeenCalledTimes(1);
  return stderr.mock.calls[0]?.[0];
}

describe("CLI errors", () => {
  it("includes the unconfirmed transaction hash without the RPC cause", async () => {
    const { UnconfirmedTransaction } = await import("@footnote/application");
    const { formatCliError } = await import("../src/errors.ts");
    const error = new UnconfirmedTransaction("0xfeed", { cause: new Error("https://rpc.invalid/sensitive") });
    expect(formatCliError(error)).toBe("No receipt for transaction 0xfeed");
  });

  it("prints usage for an unknown command", async () => {
    expect(await run("unknown")).toMatch(/^Usage:/);
  });

  it("names the missing variable", async () => {
    vi.stubEnv("SEC_USER_AGENT", undefined);
    expect(await run("build-root", "1")).toBe(
      "Set SEC_USER_AGENT to your SEC User-Agent (name and contact email).",
    );
  });

  it("explains an invalid accession without echoing the argument", async () => {
    expect(await run("verify-root", "1", "https://rpc.invalid/sensitive", "0x0", "0x0")).toBe(
      "Invalid SEC accession",
    );
  });

  it("explains an invalid publication target without echoing the argument", async () => {
    expect(await run("propose", "https://rpc.invalid/sensitive")).toBe("Invalid ticker or CIK");
  });

  it("prints SEC HTTP errors without the URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
    expect(await run("build-root", "1")).toBe("SEC request failed (HTTP 403)");
  });

  it("prints an actionable SEC data error", async () => {
    const data = {
      cik: "0000000001",
      filings: { recent: { form: [], accessionNumber: [], reportDate: [], filingDate: [] } },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(data)));
    expect(await run("build-root", "1")).toBe("No 10-Q or 10-K filing for CIK 1");
  });
});
