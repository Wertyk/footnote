import { buildFilingRoot, type FilingSnapshotRoot, type FilingSource } from "@footnote/application";
import type { Fact, Filing } from "@footnote/domain";
import { z } from "zod";
import { createMerkleTreeBuilder } from "../merkle/tree.ts";

const filingSchema = z.strictObject({
  cik: z.int().positive(),
  accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/),
  form: z.literal([1, 2, 3, 4]),
  periodEndDay: z.uint32(),
  filedDay: z.uint32(),
});
const factSchema = z
  .strictObject({
    tag: z.string().min(1),
    unit: z.literal("USD"),
    startDay: z.uint32(),
    endDay: z.uint32(),
    value: z
      .string()
      .max(40)
      .regex(/^-?\d+$/)
      .transform((value) => BigInt(value))
      .pipe(
        z
          .bigint()
          .min(-(2n ** 127n))
          .max(2n ** 127n - 1n),
      ),
  })
  .refine(({ startDay, endDay }) => startDay <= endDay, { path: ["endDay"] });
const snapshotSchema = z.strictObject({ filing: filingSchema, facts: z.array(factSchema).min(1) });
const snapshotIdentity = z.object({ filing: z.object({ cik: filingSchema.shape.cik }) });
const trees = createMerkleTreeBuilder();

export async function computeFilingSnapshot(json: unknown): Promise<FilingSnapshotRoot> {
  // Use the snapshot's own metadata to compute its hashes and report any CIK mismatch.
  const { filing: identity } = snapshotIdentity.parse(json);
  const source = createSnapshotSource({ load: async () => json });
  const { filing, facts, tree, sourceHash } = await buildFilingRoot({ source, trees }, identity.cik);
  return { filing, facts, root: tree.root, sourceHash };
}

export function serializeSnapshot(filing: Filing, facts: readonly Fact[]): string {
  const { cik, accession, form, periodEndDay, filedDay } = filing;
  return JSON.stringify({
    filing: { cik, accession, form, periodEndDay, filedDay },
    facts: facts.map(({ tag, unit, startDay, endDay, value }) => ({
      tag,
      unit,
      startDay,
      endDay,
      value: value.toString(),
    })),
  });
}

export function createSnapshotSource({ load }: { load: (cik: number) => Promise<unknown> }): FilingSource {
  const selectedFacts = new WeakMap<Filing, readonly Fact[]>();

  async function read(cik: number) {
    const snapshot = snapshotSchema.parse(await load(cik));
    if (snapshot.filing.cik !== cik) throw new Error("Snapshot CIK mismatch");
    return snapshot;
  }

  return {
    async latestFiling(cik) {
      const { filing, facts } = await read(cik);
      selectedFacts.set(filing, facts);
      return filing;
    },
    async facts(filing) {
      const selected = selectedFacts.get(filing);
      if (selected) return selected;

      const snapshot = await read(filing.cik);
      if (
        snapshot.filing.accession !== filing.accession ||
        snapshot.filing.form !== filing.form ||
        snapshot.filing.periodEndDay !== filing.periodEndDay ||
        snapshot.filing.filedDay !== filing.filedDay
      ) {
        throw new Error("Snapshot filing mismatch");
      }
      selectedFacts.set(filing, snapshot.facts);
      return snapshot.facts;
    },
  };
}
