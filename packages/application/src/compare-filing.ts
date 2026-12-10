import type { Filing } from "@footnote/domain";
import type { PublishedFiling } from "./ports.ts";

type OwnFiling = { filing: Filing; root: string; sourceHash: string };
const metadata = ["cik", "accession", "form", "periodEndDay", "filedDay"] as const;
const hashes = ["root", "sourceHash"] as const;
type FilingField = (typeof metadata)[number] | (typeof hashes)[number];

export function compareFiling(own: OwnFiling, published: PublishedFiling): FilingField[] {
  return [
    ...metadata.filter((field) => own.filing[field] !== published[field]),
    ...hashes.filter((field) => own[field].toLowerCase() !== published[field].toLowerCase()),
  ];
}
