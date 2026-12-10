import type { DraftStore, Hex, PlayerDraft, SaltSource } from "@footnote/application";
import { bytesToHex } from "viem";
import { z } from "zod";

const hexSchema = (size: number) =>
  z.custom<Hex>(
    (value) => typeof value === "string" && value.length === 2 + size * 2 && /^0x[0-9a-f]+$/i.test(value),
  );
const draftSchema = z.object({
  player: hexSchema(20),
  cik: z.int().positive(),
  note: z.string().max(1_000),
  salt: hexSchema(32),
  commitment: hexSchema(32),
  createdAt: z.int().nonnegative(),
  id: z
    .string()
    .max(78)
    .regex(/^\d+$/)
    .transform(BigInt)
    .pipe(
      z
        .bigint()
        .positive()
        .max(2n ** 256n - 1n),
    )
    .nullable(),
});
const recordsSchema = z.array(z.unknown());

export function createDraftStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  { chainId, arena }: { chainId: number; arena: string },
): DraftStore {
  const storageKey = `footnote:draft:records:${chainId}:${arena.toLowerCase()}`;

  function read(): PlayerDraft[] {
    const raw = storage.getItem(storageKey);
    if (raw === null) return [];
    try {
      const records = recordsSchema.safeParse(JSON.parse(raw));
      if (!records.success) return [];
      return records.data.flatMap((data) => {
        const draft = draftSchema.safeParse(data);
        return draft.success ? [draft.data] : [];
      });
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  }

  function write(drafts: readonly PlayerDraft[]) {
    if (drafts.length === 0) storage.removeItem(storageKey);
    else
      storage.setItem(
        storageKey,
        JSON.stringify(
          drafts.map((draft) => ({
            ...draft,
            id: draft.id?.toString() ?? null,
          })),
        ),
      );
  }

  // Serialize read-modify-write updates across tabs when browser locks are available.
  function update(mutate: () => void) {
    return globalThis.navigator?.locks?.request(storageKey, mutate) ?? Promise.resolve().then(mutate);
  }

  return {
    async save(draft) {
      const commitment = draft.commitment.toLowerCase();
      await update(() =>
        write([...read().filter((entry) => entry.commitment.toLowerCase() !== commitment), draft]),
      );
    },
    async list(player) {
      return read().filter((entry) => entry.player.toLowerCase() === player.toLowerCase());
    },
    async remove(commitment) {
      await update(() =>
        write(read().filter((entry) => entry.commitment.toLowerCase() !== commitment.toLowerCase())),
      );
    },
  };
}

export const randomSalts: SaltSource = {
  salt: () => bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
};
