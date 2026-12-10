import { computeFilingSnapshot } from "@footnote/infrastructure";

async function loadSnapshot(filename: string) {
  const response = await fetch(`/filings/${filename}.json`, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw new Error("The filing snapshot is unavailable");
  return computeFilingSnapshot(await response.json());
}

export function readSnapshot(cik: number) {
  return loadSnapshot(String(cik));
}

export function readFilingSnapshot(accession: string, version: number) {
  return loadSnapshot(`${accession}-v${version}`);
}
