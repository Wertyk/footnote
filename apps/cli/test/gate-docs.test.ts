import { readFileSync } from "node:fs";
import { thesisGateAbi } from "@footnote/contracts-abi";
import { expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

it("ABI в docs/gate совпадает с ABI ThesisGate, по которому работает код", () => {
  expect(JSON.parse(read("docs/gate/IThesisGate.abi.json"))).toEqual(
    JSON.parse(JSON.stringify(thesisGateAbi)),
  );
});
