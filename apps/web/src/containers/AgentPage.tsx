import { queryOptions, useQuery } from "@tanstack/react-query";
import { agentBookReader } from "../adapters/agent.ts";
import { AgentView } from "../view/AgentView.tsx";
import { ReadMessage } from "../view/Page.tsx";

export const agentBookQuery = queryOptions({
  queryKey: ["agent-book"],
  queryFn: async ({ client, queryKey }) => {
    const next = await agentBookReader.read();
    const displayed = client.getQueryData<typeof next>(queryKey);
    return displayed && next.block < displayed.block ? displayed : next;
  },
  refetchInterval: 60_000,
  refetchIntervalInBackground: false,
});

export function AgentPage() {
  const report = useQuery(agentBookQuery);
  if (!report.data) {
    return (
      <ReadMessage title="The agent's book" retry={report.isError ? () => void report.refetch() : undefined}>
        {report.isError
          ? "Could not read the agent's book. Try again to load the latest block."
          : "Reading Base Sepolia…"}
      </ReadMessage>
    );
  }
  return (
    <>
      {report.isRefetchError && (
        <p className="status-message" role="status">
          Could not refresh the book. Showing the last available block.
        </p>
      )}
      <AgentView book={report.data} />
    </>
  );
}
