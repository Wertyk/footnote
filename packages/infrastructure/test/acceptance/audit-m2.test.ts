import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { evaluateGate, findClaimedPair, findCompany, toDay } from "@footnote/domain";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createEdgarSource, createSnapshotSource } from "../../src/index.ts";

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8"));

describe("M2-12: названные суммы встречаются в нескольких периодах", () => {
  it("Alphabet, 375 и 129 млн: берёт сопоставимые кварталы, отказ по метрике, а не по периоду", async () => {
    const cik = 1652044;
    const source = createSnapshotSource({ load: async (id) => read(`apps/web/public/filings/${id}.json`) });
    const filing = await source.latestFiling(cik);
    const facts = await source.facts(filing);
    const pair = findClaimedPair(facts, filing, { currentValue: 375_000_000, priorValue: 129_000_000 });
    const company = findCompany(cik);
    if (!pair || !company) throw new Error("нет пары");
    expect(pair.current.endDay).toBe(filing.periodEndDay);
    const op = (p: { startDay: number; endDay: number }) => {
      const f = facts.find(
        (x) => x.tag === company.tags.operatingIncome && x.startDay === p.startDay && x.endDay === p.endDay,
      );
      if (!f) throw new Error("нет операционной прибыли");
      return f;
    };
    expect(
      evaluateGate({
        filing,
        tags: company.tags,
        evidence: { ...pair, opCurrent: op(pair.current), opPrior: op(pair.prior) },
        minGrowthBps: 5000n,
        today: 20788,
        inRoot: () => true,
      }),
    ).toMatchObject({ mask: 3, reason: "WRONG_METRIC" });
  });
  it("точность сумм важнее сопоставимости: точная пара не уступает приблизительной", () => {
    const filing = {
      cik: 1,
      accession: "0000000001-26-000001",
      form: 1,
      periodEndDay: 20_000,
      filedDay: 20_030,
    } as const;
    const fact = (tag: string, value: bigint, endDay: number, days: number) => ({
      tag,
      unit: "USD",
      startDay: endDay - days + 1,
      endDay,
      value,
    });
    const exact = [fact("A", 200_000n, 20_000, 182), fact("A", 100_000n, 19_635, 91)];
    const close = [fact("B", 200_500n, 20_000, 91), fact("B", 100_200n, 19_635, 91)];
    expect(
      findClaimedPair([...close, ...exact], filing, { currentValue: 200_000, priorValue: 100_000 })?.current
        .tag,
    ).toBe("A");
  });
});

describe("M2-17: поправка к старому периоду не блокирует уже поданный новый отчёт", () => {
  const raw = read("vectors/sec/CRCL.json");
  const withAmendment = (filed: string, report: string) => {
    const recent = structuredClone(raw.submissions.filings.recent) as Record<string, unknown[]>;
    const row: Record<string, unknown> = {
      accessionNumber: "0001876042-26-000999",
      form: "10-Q/A",
      filingDate: filed,
      reportDate: report,
    };
    for (const [key, list] of Object.entries(recent))
      if (Array.isArray(list)) list.unshift(row[key] ?? list[0]);
    return { ...raw.submissions, filings: { ...raw.submissions.filings, recent } };
  };
  const source = (submissions: unknown, today: string) =>
    createEdgarSource({
      fetchJson: async (url) => (url.includes("submissions") ? submissions : raw.companyfacts),
      today: () => toDay(today),
    });
  const filed = new Date(20761 * 86_400_000).toISOString().slice(0, 10);
  const dayBefore = new Date(20760 * 86_400_000).toISOString().slice(0, 10);
  const dayAfter = new Date(20762 * 86_400_000).toISOString().slice(0, 10);
  it("поправка к прошлому кварталу подана за день до нового 10-Q: берём новый 10-Q", async () => {
    expect(
      (await source(withAmendment(dayBefore, "2026-06-30"), dayAfter).latestFiling(1876042)).accession,
    ).toBe("0001876042-26-000311");
  });
  it("поправка к самому новому периоду без фактов по-прежнему останавливает публикацию", async () => {
    const period = new Date(20726 * 86_400_000).toISOString().slice(0, 10);
    await expect(source(withAmendment(filed, period), dayAfter).latestFiling(1876042)).rejects.toThrow(
      /amendment/,
    );
  });
});

describe("M2b-16: две поправки к одному периоду", () => {
  const raw = read("vectors/sec/CRCL.json");
  const day = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
  const period = day(20726);
  const early = "0001876042-26-000011";
  const late = "0001876042-26-000012";
  const world = (ready: string[], rows: [accession: string, filed: number][]) => {
    const recent = structuredClone(raw.submissions.filings.recent) as Record<string, unknown[]>;
    for (const [accession, filed] of rows) {
      const row: Record<string, unknown> = {
        accessionNumber: accession,
        form: "10-Q/A",
        filingDate: day(filed),
        reportDate: period,
      };
      for (const [key, list] of Object.entries(recent))
        if (Array.isArray(list)) list.unshift(row[key] ?? list[0]);
    }
    const facts = structuredClone(raw.companyfacts);
    for (const accession of ready) {
      for (const { units } of Object.values(facts.facts["us-gaap"]) as {
        units: { USD?: { accn: string }[] };
      }[]) {
        const rows = units.USD ?? [];
        rows.push(
          ...rows.filter((r) => r.accn === "0001876042-26-000311").map((r) => ({ ...r, accn: accession })),
        );
      }
    }
    const submissions = { ...raw.submissions, filings: { ...raw.submissions.filings, recent } };
    return createEdgarSource({
      fetchJson: async (url) => (url.includes("submissions") ? submissions : facts),
      today: () => 20764,
    }).latestFiling(1876042);
  };
  it("ранняя ещё без фактов, поздняя готова: берём позднюю", async () => {
    const filing = await world(
      [late],
      [
        [early, 20762],
        [late, 20763],
      ],
    );
    expect(filing.accession).toBe(late);
  });
  it("поздняя ещё без фактов: публикация ждёт", async () => {
    await expect(
      world(
        [early],
        [
          [early, 20762],
          [late, 20763],
        ],
      ),
    ).rejects.toThrow(/amendment/);
  });
  it("обе в один день: порядок SEC решает, поздняя готова, берём её", async () => {
    const filing = await world(
      [late],
      [
        [early, 20763],
        [late, 20763],
      ],
    );
    expect(filing.accession).toBe(late);
  });
});

describe("M2-19: адрес RPC с ключом не попадает в вывод команд", () => {
  for (const args of [
    ["verify-published", "1876042"],
    ["propose", "CRCL"],
    ["confirm", "CRCL"],
    ["snapshot", "CRCL", "/tmp/footnote-never-written"],
  ]) {
    it(args.join(" "), () => {
      const key = generatePrivateKey();
      const result = spawnSync(process.execPath, ["apps/cli/src/index.ts", ...args], {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          PATH: process.env.PATH ?? "",
          BASE_SEPOLIA_RPC_URL: "http://127.0.0.1:1/SAMPLE_CREDENTIAL?apikey=SAMPLE_CREDENTIAL",
          FACT_REGISTRY_ADDRESS: "0x1111111111111111111111111111111111111111",
          SEC_USER_AGENT: "Footnote tests SAMPLE_CONTACT",
          PUBLISHER_PRIVATE_KEY: key,
          ATTESTOR_PRIVATE_KEY: key,
        },
      });
      const output = `${result.stdout}${result.stderr}`;
      expect(result.status).toBe(1);
      expect(output).not.toContain("SAMPLE_CREDENTIAL");
      expect(output).not.toContain("SAMPLE_CONTACT");
      expect(output).not.toContain(key.slice(2));
      expect(output).toMatch(/HttpRequestError|RpcRequestError|TimeoutError/);
    }, 40_000);
  }
});
