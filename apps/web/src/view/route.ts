export type FilingVersion = { accession: string; version: number };

export type Route =
  | { page: "arena" }
  | { page: "agent" }
  | { page: "attempt"; id: bigint }
  | { page: "facts"; cik: number; archived?: FilingVersion }
  | { page: "stats" }
  | { page: "not-found" };

const maxId = 2n ** 256n - 1n;

export function matchRoute(path: string): Route {
  if (path === "/") return { page: "arena" };
  if (/^\/agent\/?$/.test(path)) return { page: "agent" };
  if (/^\/stats\/?$/.test(path)) return { page: "stats" };

  const attempt = /^\/a\/(\d{1,78})\/?$/.exec(path)?.[1];
  if (attempt !== undefined) {
    const id = BigInt(attempt);
    if (id > 0n && id <= maxId) return { page: "attempt", id };
  }

  const [, company, accession, versionText] =
    /^\/facts\/(\d{1,16})(?:\/(\d{10}-\d{2}-\d{6})\/(\d{1,10}))?\/?$/.exec(path) ?? [];
  if (company !== undefined) {
    const cik = Number(company);
    if (cik > 0 && Number.isSafeInteger(cik)) {
      if (accession === undefined) return { page: "facts", cik };
      const version = Number(versionText);
      if (version >= 1 && version <= 0xffffffff)
        return { page: "facts", cik, archived: { accession, version } };
    }
  }
  return { page: "not-found" };
}
