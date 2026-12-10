import { queryOptions, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { copyReceiptLink, knownAttemptNote } from "../adapters/browser.ts";
import { arenaReader, readStats } from "../adapters/chain.ts";
import { EvaluationView } from "../view/EvaluationView.tsx";
import { ReadMessage } from "../view/Page.tsx";
import { Receipt } from "../view/Receipt.tsx";
import { StatsView } from "../view/StatsView.tsx";
import { useAttemptFiling, useAttemptRevenue, useAttemptTruth } from "./useAttemptTruth.ts";

export function AttemptPage({ id }: { id: bigint }) {
  const [copyStatus, setCopyStatus] = useState("");
  const attempt = useQuery({
    queryKey: ["attempt", id.toString()],
    queryFn: () => arenaReader.attempt(id),
    refetchInterval: (query) => (query.state.data?.status === "PENDING" ? 10_000 : false),
  });
  const truth = useAttemptTruth(attempt.data);
  const revenue = useAttemptRevenue(attempt.data);
  const filing = useAttemptFiling(attempt.data);
  async function copy() {
    try {
      await copyReceiptLink(id);
      setCopyStatus("Link copied.");
    } catch {
      setCopyStatus("Could not copy. Copy the address from your browser.");
    }
  }
  if (attempt.data?.status === "NONE") {
    return (
      <ReadMessage title="Attempt not found">No attempt with this number exists on Base Sepolia.</ReadMessage>
    );
  }
  if (attempt.data) {
    return (
      <Receipt
        record={attempt.data}
        truth={truth}
        note={knownAttemptNote(attempt.data.commitment)}
        revenue={revenue}
        filing={filing}
        copyStatus={copyStatus}
        onCopy={() => void copy()}
        showNotice={false}
      />
    );
  }
  return (
    <ReadMessage title="Attempt receipt" retry={attempt.isError ? () => void attempt.refetch() : undefined}>
      {attempt.isError
        ? "Could not read Base Sepolia. Try again to load the receipt."
        : "Reading Base Sepolia…"}
    </ReadMessage>
  );
}

export const statsQuery = queryOptions({
  queryKey: ["stats"],
  queryFn: async ({ client, queryKey }) => {
    const next = await readStats();
    const displayed = client.getQueryData<typeof next>(queryKey);
    return displayed && next.block < displayed.block ? displayed : next;
  },
  refetchInterval: 30_000,
  refetchIntervalInBackground: false,
});

export function StatsPage() {
  const report = useQuery(statsQuery);
  return (
    <>
      {report.isRefetchError && (
        <p className="status-message" role="status">
          Could not refresh statistics. Showing the last available block.
        </p>
      )}
      {report.data ? (
        <StatsView {...report.data} />
      ) : (
        <ReadMessage
          title="Arena statistics"
          retry={report.isError ? () => void report.refetch() : undefined}
        >
          {report.isError
            ? "Could not read the latest block. Try again to load statistics."
            : "Reading arena storage…"}
        </ReadMessage>
      )}
      <EvaluationView />
    </>
  );
}
