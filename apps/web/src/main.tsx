import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { WagmiProvider } from "wagmi";
import { walletConfig } from "./adapters/wagmi.ts";
import { App } from "./containers/App.tsx";
import "./style.css";
import "./stage.css";

const element = document.getElementById("root");
if (!element) throw new Error("Missing application root");

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
createRoot(element).render(
  <WagmiProvider config={walletConfig}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </WagmiProvider>,
);
