import { randomUUID } from "node:crypto";
import { link, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export async function readFileIfPresent(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function writeAtomicFile(path: string, contents: string, mode: "create" | "replace") {
  const temp = join(dirname(path), `.${basename(path)}-${randomUUID()}.tmp`);
  const handle = await open(temp, "wx");
  try {
    try {
      await handle.writeFile(contents, "utf8");
    } finally {
      await handle.close();
    }
    if (mode === "replace") {
      await rename(temp, path);
    } else {
      await link(temp, path);
    }
    return true;
  } catch (error) {
    if (mode === "create" && error instanceof Error && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    await rm(temp, { force: true });
  }
}
