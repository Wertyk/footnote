import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { readAttemptFiling, registryReader } from "../adapters/chain.ts";
import { readFilingSnapshot, readSnapshot } from "../adapters/snapshot.ts";
import { FactsView } from "../view/FactsView.tsx";
import { ReadMessage } from "../view/Page.tsx";
import type { FilingVersion } from "../view/route.ts";

export default function FactsPage({
  cik,
  archived,
  onCompany,
}: {
  cik: number;
  archived: FilingVersion | undefined;
  onCompany(cik: number): void;
}) {
  const [search, setSearch] = useState("revenue");
  const snapshot = useQuery({
    queryKey: ["snapshot", cik, archived],
    queryFn: () => (archived ? readFilingSnapshot(archived.accession, archived.version) : readSnapshot(cik)),
    staleTime: Infinity,
  });
  const registry = useQuery({
    queryKey: ["registered-filing", cik, archived],
    queryFn: () => (archived ? readAttemptFiling({ cik, ...archived }) : registryReader.latest(cik)),
  });
  if (!snapshot.data) {
    return (
      <ReadMessage title="Filing facts" retry={snapshot.isError ? () => void snapshot.refetch() : undefined}>
        {snapshot.isError
          ? "Could not read this filing snapshot. Try again or choose another company from the arena."
          : "Reading the filing snapshot…"}
      </ReadMessage>
    );
  }
  return (
    <FactsView
      {...snapshot.data}
      cik={cik}
      registered={registry.data}
      registryError={registry.isError}
      archived={archived !== undefined}
      retryRegistry={() => void registry.refetch()}
      search={search}
      onSearch={setSearch}
      onCompany={onCompany}
    />
  );
}
