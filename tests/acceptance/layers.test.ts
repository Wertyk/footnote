import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = new URL("../..", import.meta.url).pathname;

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const manifest = (dir: string): Manifest => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
const deps = (dir: string): string[] => Object.keys(manifest(dir).dependencies ?? {}).sort();

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules") return [];
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
const imports = (dir: string): string[] =>
  files(join(root, dir, "src")).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)].map(
      (m) => m[1] ?? "",
    ),
  );
const external = (dir: string): string[] => imports(dir).filter((i) => !i.startsWith("."));

describe("границы слоёв", () => {
  it("domain не имеет зависимостей и не импортирует ничего внешнего", () => {
    expect(deps("packages/domain")).toEqual([]);
    expect(external("packages/domain")).toEqual([]);
  });

  it("application зависит только от domain", () => {
    expect(deps("packages/application")).toEqual(["@footnote/domain"]);
    expect(external("packages/application").filter((i) => i !== "@footnote/domain")).toEqual([]);
  });

  it("infrastructure не зависит от apps", () => {
    expect(deps("packages/infrastructure").filter((d) => /worker|web|cli/.test(d))).toEqual([]);
  });

  it("никто не лезет внутрь чужого пакета", () => {
    const dirs = [
      "packages/domain",
      "packages/application",
      "packages/infrastructure",
      "apps/worker",
      "apps/web",
      "apps/cli",
    ];
    for (const dir of dirs) {
      expect(
        imports(dir).filter((i) => /^@footnote\/[^/]+\/.+/.test(i) || /\.\.\/.*packages\//.test(i)),
      ).toEqual([]);
    }
  });

  it("domain и application не трогают сеть, время и случайность напрямую", () => {
    const banned = /\b(fetch\(|Date\.now\(|new Date\(\)|Math\.random\(|process\.|crypto\.)/;
    for (const dir of ["packages/domain", "packages/application"]) {
      for (const file of files(join(root, dir, "src"))) {
        expect(banned.test(readFileSync(file, "utf8")), file).toBe(false);
      }
    }
  });
});
