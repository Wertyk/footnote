import type { TreeBuilder } from "@footnote/application";
import type { Fact, Filing } from "@footnote/domain";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { type Hex, isHex, keccak256, padHex, sha256, stringToHex } from "viem";

const leafEncoding = ["uint8", "uint64", "bytes32", "bytes32", "bytes32", "uint32", "uint32", "int128"];

function leafValues(filing: Filing, fact: Fact) {
  return [
    1,
    filing.cik,
    padHex(stringToHex(filing.accession), { dir: "right", size: 32 }),
    keccak256(stringToHex(fact.tag)),
    keccak256(stringToHex(fact.unit)),
    fact.startDay,
    fact.endDay,
    fact.value,
  ];
}

function requireHash(value: string): Hex {
  if (!isHex(value, { strict: true }) || value.length !== 66) {
    throw new Error(`Expected a bytes32 Merkle hash, received ${value}`);
  }
  return value;
}

function canonicalFact(fact: Fact) {
  return {
    endDay: fact.endDay,
    startDay: fact.startDay,
    tag: fact.tag,
    unit: fact.unit,
    value: fact.value.toString(),
  };
}

function factKey(fact: Fact): string {
  return JSON.stringify(canonicalFact(fact));
}

export function createMerkleTreeBuilder(): TreeBuilder {
  return {
    build(filing, facts) {
      if (facts.length === 0) throw new Error(`No USD duration facts for SEC filing ${filing.accession}`);

      const tree = StandardMerkleTree.of(
        facts.map((fact) => leafValues(filing, fact)),
        leafEncoding,
        { sortLeaves: true },
      );
      const indexes = new Map(facts.map((fact, index) => [factKey(fact), index]));
      return {
        root: requireHash(tree.root),
        has: (fact) => indexes.has(factKey(fact)),
        proof(fact) {
          const index = indexes.get(factKey(fact));
          if (index === undefined) throw new Error("Fact is not in the Merkle tree");
          return tree.getProof(index).map(requireHash);
        },
      };
    },
    digest(filing, facts) {
      const orderedFacts = facts
        .map(canonicalFact)
        .map((value) => ({ key: JSON.stringify(value), value }))
        .sort((a, b) => (a.key < b.key ? -1 : Number(a.key > b.key)))
        .map(({ value }) => value);
      const { accession, cik, filedDay, form, periodEndDay } = filing;
      const canonical = { facts: orderedFacts, filing: { accession, cik, filedDay, form, periodEndDay } };
      return sha256(stringToHex(JSON.stringify(canonical)));
    },
    leaf(filing, fact) {
      return requireHash(StandardMerkleTree.of([leafValues(filing, fact)], leafEncoding).root);
    },
  };
}
