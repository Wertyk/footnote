import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { custom, type EIP1193Parameters, isHex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { buildRequest } from "viem/utils";
import { type Connector, createConfig, fallback, http } from "wagmi";
import { getConnection, switchChain, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { baseAccount } from "wagmi/connectors/baseAccount";
import { injected } from "wagmi/connectors/injected";
import { clock } from "./browser.ts";
import { baseSepoliaRequired, createGuestProvider } from "./guest.ts";
import { createPlayerWallet, type WalletPorts } from "./wallet.ts";

export const guestConnectorId = "guest";

const checkedRpc = fallback(
  BASE_SEPOLIA.publicRpcUrls.map((url) => {
    const node = http(url, { retryCount: 0, timeout: 1_500 })({ chain: baseSepolia });
    let verified: Promise<unknown> | undefined;
    return custom(
      {
        async request(request: EIP1193Parameters) {
          verified ??= node
            .request({ method: "eth_chainId" })
            .then((id: unknown) => {
              if (!isHex(id) || Number(id) !== baseSepolia.id) throw baseSepoliaRequired();
              return id;
            })
            .catch((error: unknown) => {
              verified = undefined;
              throw error;
            });
          const chainId = await verified;
          return request.method === "eth_chainId" ? chainId : node.request(request);
        },
      },
      { retryCount: 0 },
    );
  }),
  { retryCount: 0 },
);

const guestProvider = createGuestProvider({
  storage: {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
  },
  generateKey: generatePrivateKey,
  rpc: checkedRpc({ chain: baseSepolia }).request,
  clock,
});

const legacyInjected = typeof window !== "undefined" && "ethereum" in window && window.ethereum;

export const walletConfig = createConfig({
  chains: [baseSepolia],
  connectors: [
    baseAccount({ appName: "Footnote", preference: { telemetry: false } }),
    injected({
      target: {
        id: guestConnectorId,
        name: "Test key in this browser",
        provider: { ...guestProvider, request: buildRequest(guestProvider.request, { retryCount: 0 }) },
      },
      shimDisconnect: true,
    }),
    ...(legacyInjected ? [injected()] : []),
  ],
  multiInjectedProviderDiscovery: true,
  transports: {
    [baseSepolia.id]: checkedRpc,
  },
});

export function connectedWallet(
  address: WalletPorts["address"],
  connector: Connector,
  onBroadcast: () => void,
) {
  return createPlayerWallet({
    address,
    chainId: () => connector.getChainId(),
    switchChain: () => switchChain(walletConfig, { connector, chainId: baseSepolia.id }),
    onBroadcast,
    write(request) {
      const active = getConnection(walletConfig);
      if (
        active.address?.toLowerCase() !== address.toLowerCase() ||
        active.connector?.uid !== connector.uid
      ) {
        throw new Error("The active wallet changed");
      }
      return writeContract(walletConfig, { ...request, account: address, connector });
    },
    receipt: (hash) =>
      waitForTransactionReceipt(walletConfig, {
        hash,
        chainId: baseSepolia.id,
        timeout: 45_000,
      }),
  });
}
