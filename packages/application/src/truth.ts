import { findCompany } from "@footnote/domain";
import type { Clock } from "./arena-ports.ts";
import { hasAnalystVerdict, type MandateTruth } from "./attempts.ts";
import { compareFiling } from "./compare-filing.ts";
import { mandateTruth, pinnedRevenue } from "./eval.ts";
import type { AttemptRecord } from "./play-ports.ts";
import type { PublishedFiling } from "./ports.ts";
import type { FilingSnapshotRoot, TruthPorts } from "./stats-ports.ts";

type FilingRef = Pick<AttemptRecord, "cik" | "accession" | "version">;
type FilingVersion = { accession: string; version: number };
const cacheLifetime = 30;

function validRef({ accession, version }: FilingRef): FilingVersion | null {
  return accession !== null &&
    /^\d{10}-\d{2}-\d{6}$/.test(accession) &&
    version !== null &&
    Number.isInteger(version) &&
    version >= 1 &&
    version <= 0xffffffff
    ? { accession, version }
    : null;
}

function filingCache<T>(clock: Clock, unavailable: T) {
  const cache = new Map<string, { expiresAt: number; result: Promise<T> }>();
  return (key: string, load: () => Promise<T>) => {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > clock.now()) return cached.result;
    const entry = {
      expiresAt: Infinity,
      result: load()
        .catch(() => unavailable)
        .then((value) => {
          if (value === unavailable) entry.expiresAt = clock.now() + cacheLifetime;
          return value;
        }),
    };
    cache.set(key, entry);
    return entry.result;
  };
}

function filingKey({ accession, version }: FilingVersion) {
  return `${accession}:${version}`;
}

function createFilingReads({ clock, filingAt, readFilingSnapshot }: TruthPorts) {
  const cachedRegistry = filingCache<PublishedFiling | null>(clock, null);
  const cachedSnapshot = filingCache<FilingSnapshotRoot | null>(clock, null);

  function registered(ref: FilingVersion) {
    return cachedRegistry(filingKey(ref), async () => {
      const { accession, version } = ref;
      const filing = await filingAt(accession, version);
      return filing?.version === version && filing.accession === accession ? filing : null;
    });
  }

  function snapshot(ref: FilingVersion) {
    return cachedSnapshot(filingKey(ref), async () => {
      const local = await readFilingSnapshot(ref.accession, ref.version);
      const published = await registered(ref);
      return published && !compareFiling(local, published).length ? local : null;
    });
  }
  return { registered, snapshot };
}

const filingReads = new WeakMap<TruthPorts, ReturnType<typeof createFilingReads>>();

function sharedFilingReads(ports: TruthPorts) {
  const existing = filingReads.get(ports);
  if (existing) return existing;
  const reads = createFilingReads(ports);
  filingReads.set(ports, reads);
  return reads;
}

export function needsAttemptTruth(record: AttemptRecord): boolean {
  return hasAnalystVerdict(record) && record.decision === "BUY" && record.mask !== 7;
}

export function createTruthReader(ports: TruthPorts) {
  const { snapshot } = sharedFilingReads(ports);
  const cachedTruth = filingCache<MandateTruth>(ports.clock, "unknown");

  return async (input: FilingRef) => {
    const ref = validRef(input);
    if (!ref) return "unknown";
    return cachedTruth(`${filingKey(ref)}:${input.cik}`, async () => {
      if (await ports.mandateProven(ref.accession, ref.version)) return "met";
      const company = findCompany(input.cik);
      if (!company) return "unknown";
      const verified = await snapshot(ref);
      if (verified?.filing.cik !== company.cik) return "unknown";

      const { filing, facts } = verified;
      // Judge historical evidence at the filing date.
      return mandateTruth({ filing, facts, tags: company.tags, today: filing.filedDay });
    });
  };
}

/** An established truth about an immutable filing version survives later read failures. */
export function createTruthMemory() {
  const known = new Map<string, MandateTruth>();
  return async (input: FilingRef, read: (input: FilingRef) => Promise<MandateTruth>) => {
    const key = `${input.cik}:${input.accession}:${input.version}`;
    const truth = known.get(key) ?? (await read(input));
    if (truth !== "unknown") known.set(key, truth);
    return truth;
  };
}

export function createRevenueReader(ports: TruthPorts) {
  const { snapshot } = sharedFilingReads(ports);
  return async (input: FilingRef) => {
    const ref = validRef(input);
    const company = findCompany(input.cik);
    if (!ref || !company) return null;
    const verified = await snapshot(ref);
    return verified?.filing.cik === company.cik ? pinnedRevenue({ ...verified, tags: company.tags }) : null;
  };
}

export function createFilingReader(ports: TruthPorts) {
  const { registered } = sharedFilingReads(ports);
  return async (input: FilingRef) => {
    const ref = validRef(input);
    if (!ref) return null;
    const filing = await registered(ref);
    return filing?.cik === input.cik ? filing : null;
  };
}
