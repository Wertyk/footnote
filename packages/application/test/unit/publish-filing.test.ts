import { describe, expect, it, vi } from "vitest";
import {
  type ComputedFiling,
  type ConfirmFilingPorts,
  confirmFiling,
  type RegistryState,
} from "../../src/index.ts";

const own: ComputedFiling = {
  cik: 1876042,
  accession: "0001876042-26-000311",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
  root: "0xaa",
  sourceHash: "0xbb",
};

function setup() {
  return {
    companies: { find: vi.fn<ConfirmFilingPorts["companies"]["find"]>() },
    hasher: { text: vi.fn(() => "0xcc" as const) },
    source: { latestFiling: vi.fn(async () => own), facts: vi.fn(async () => []) },
    trees: {
      build: () => ({ root: own.root, has: () => false, proof: () => [] }),
      digest: () => own.sourceHash,
      leaf: () => "0x",
    },
    registry: {
      latest: vi.fn<RegistryState["latest"]>().mockResolvedValue(null),
      pending: vi.fn<RegistryState["pending"]>().mockResolvedValue(null),
      tagHashes: vi.fn<RegistryState["tagHashes"]>().mockResolvedValue(null),
    },
    attestor: {
      confirm: vi.fn(async () => "0x01" as const),
      confirmTags: vi.fn(async () => "0x02" as const),
    },
  } satisfies ConfirmFilingPorts;
}

const company = {
  name: "Circle Internet Group",
  tags: { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" },
};

describe("confirmFiling preflight", () => {
  it("rejects an unknown company before reading SEC or the registry", async () => {
    const ports = setup();
    ports.companies.find.mockReturnValue(null);
    expect(await confirmFiling(ports, own.cik)).toEqual({ ok: false, reason: "UNKNOWN_COMPANY" });
    expect(ports.registry.tagHashes).not.toHaveBeenCalled();
    expect(ports.source.latestFiling).not.toHaveBeenCalled();
  });

  it("detects a tag conflict before building the root or checking the proposal", async () => {
    const ports = setup();
    ports.companies.find.mockReturnValue(company);
    ports.registry.tagHashes.mockResolvedValue({ revenue: "0xcc", operatingIncome: "0xdd" });
    expect(await confirmFiling(ports, own.cik)).toEqual({ ok: false, reason: "TAGS_CONFLICT" });
    expect(ports.registry.pending).not.toHaveBeenCalled();
    expect(ports.source.latestFiling).not.toHaveBeenCalled();
    expect(ports.attestor.confirm).not.toHaveBeenCalled();
    expect(ports.attestor.confirmTags).not.toHaveBeenCalled();
  });

  it("lists all differing fields in contract order, ignoring version", async () => {
    const ports = setup();
    ports.companies.find.mockReturnValue(company);
    ports.registry.pending.mockResolvedValue({
      sourceHash: "0x22",
      root: "0x11",
      filedDay: 20760,
      periodEndDay: 20720,
      form: 2,
      accession: "0001876042-26-000312",
      cik: 1,
      version: 3,
    });
    expect(await confirmFiling(ports, own.cik)).toEqual({
      ok: false,
      reason: "PENDING_MISMATCH",
      fields: ["cik", "accession", "form", "periodEndDay", "filedDay", "root", "sourceHash"],
    });
    expect(ports.attestor.confirm).not.toHaveBeenCalled();
    expect(ports.attestor.confirmTags).not.toHaveBeenCalled();
  });

  it("accepts differently cased hashes and sends the locally computed filing", async () => {
    const ports = setup();
    ports.companies.find.mockReturnValue(company);
    ports.registry.tagHashes.mockResolvedValue({ revenue: "0xCC", operatingIncome: "0xCC" });
    ports.registry.pending.mockResolvedValue({ ...own, root: "0xAA", sourceHash: "0xBB", version: 2 });
    expect(await confirmFiling(ports, own.cik)).toEqual({
      ok: true,
      filing: "CONFIRMED",
      tags: "ALREADY_PINNED",
      txs: ["0x01"],
    });
    expect(ports.attestor.confirm).toHaveBeenCalledExactlyOnceWith(own);
    expect(ports.attestor.confirmTags).not.toHaveBeenCalled();
  });
});
