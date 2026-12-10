import type { Clock } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { createArenaHasher } from "@footnote/infrastructure";
import { createArenaApi } from "./api.ts";
import { createDraftStore } from "./drafts.ts";

export const arenaApi = createArenaApi({ fetch: (input, init) => fetch(input, init) });
export const arenaHasher = createArenaHasher();
export const draftStore = createDraftStore(
  {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
  },
  BASE_SEPOLIA,
);
export const clock: Clock = { now: () => Math.floor(Date.now() / 1_000) };
export const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const attemptNotes = new Map<string, string>();

export function rememberAttemptNote(commitment: string, note: string) {
  attemptNotes.set(commitment.toLowerCase(), note);
}

export function knownAttemptNote(commitment: string) {
  return attemptNotes.get(commitment.toLowerCase());
}

export function recentReceiptIds(player: string): bigint[] {
  try {
    const raw = window.sessionStorage.getItem(receiptKey(player));
    return (
      raw
        ?.split(",")
        .filter((id) => /^[1-9]\d{0,77}$/.test(id))
        .map(BigInt)
        .slice(0, 10) ?? []
    );
  } catch {
    return [];
  }
}

function receiptKey(player: string) {
  return `footnote:receipts:${BASE_SEPOLIA.chainId}:${BASE_SEPOLIA.arena.toLowerCase()}:${player.toLowerCase()}`;
}

export function rememberReceipt(player: string, id: bigint) {
  try {
    const ids = [...new Set([id, ...recentReceiptIds(player)])].slice(0, 10);
    window.sessionStorage.setItem(receiptKey(player), ids.join(","));
  } catch {
    // The current receipt remains available in the query cache.
    return;
  }
}

export function copyReceiptLink(id: bigint) {
  return navigator.clipboard.writeText(new URL(`/a/${id}`, window.location.origin).href);
}
