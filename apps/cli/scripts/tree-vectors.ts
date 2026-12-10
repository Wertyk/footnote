import { readFileSync, writeFileSync } from "node:fs";
import { buildFilingRoot } from "@footnote/application";
import { type Fact, toDay } from "@footnote/domain";
import { createEdgarSource, createMerkleTreeBuilder } from "@footnote/infrastructure";

const gate = JSON.parse(readFileSync("vectors/gate.json", "utf8"));
const snapshotDay = toDay("2026-12-01");
const out: unknown[] = [];
for (const [name, t] of [
  ["nvda_quarter", "NVDA"],
  ["crcl_contract_tag", "CRCL"],
  ["sndk_91_vs_98_days", "SNDK"],
  ["aapl_10k_year", "AAPL"],
  ["nvda_half_vs_quarter", "NVDA"],
] as const) {
  const c = gate.cases.find((x: { name: string }) => x.name === name);
  const s = JSON.parse(readFileSync(`vectors/sec/${t}.json`, "utf8"));
  const r = await buildFilingRoot(
    {
      source: createEdgarSource({
        fetchJson: async (u) => (u.includes("submissions") ? s.submissions : s.companyfacts),
        today: () => snapshotDay,
      }),
      trees: createMerkleTreeBuilder(),
    },
    c.filing.cik,
  );
  const pr = (k: string) => {
    const f = { ...c[k], value: BigInt(c[k].value) } as Fact;
    return r.tree.proof(f);
  };
  out.push({
    ...c,
    root: r.tree.root,
    sourceHash: r.sourceHash,
    factCount: r.facts.length,
    currentProof: pr("current"),
    priorProof: pr("prior"),
    opCurrentProof: pr("opCurrent"),
    opPriorProof: pr("opPrior"),
  });
}
writeFileSync("vectors/trees.json", `${JSON.stringify({ count: out.length, cases: out }, null, 1)}\n`);
console.log(out.length);
