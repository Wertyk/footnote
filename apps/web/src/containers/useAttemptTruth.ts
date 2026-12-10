import type { AttemptRecord, MandateTruth } from "@footnote/application";
import { useQuery } from "@tanstack/react-query";
import { readAttemptFiling, readAttemptRevenue, readAttemptTruth } from "../adapters/chain.ts";
import { needsAttemptTruth } from "../adapters/truth.ts";

export function useAttemptTruth(record: AttemptRecord | undefined): MandateTruth {
  const { data } = useQuery({
    queryKey: ["mandate-truth", record?.cik, record?.accession, record?.version],
    queryFn: () => (record ? readAttemptTruth(record) : "unknown"),
    enabled: record?.status === "RESOLVED" && (needsAttemptTruth(record) || record.decision === "PASS"),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  return data ?? "unknown";
}

export function useAttemptRevenue(record: AttemptRecord | undefined) {
  const { data } = useQuery({
    queryKey: ["attempt-revenue", record?.cik, record?.accession, record?.version],
    queryFn: () => (record ? readAttemptRevenue(record) : null),
    enabled: record?.status === "RESOLVED" && record.accession !== null && record.version !== null,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data === null ? 30_000 : false),
  });
  return data ?? null;
}

export function useAttemptFiling(record: AttemptRecord | undefined) {
  const { data } = useQuery({
    queryKey: ["attempt-filing", record?.cik, record?.accession, record?.version],
    queryFn: () => (record ? readAttemptFiling(record) : null),
    enabled: record?.status === "RESOLVED" && record.accession !== null && record.version !== null,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data === null ? 30_000 : false),
  });
  return data ?? null;
}
