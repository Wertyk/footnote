import {
  type AttemptRecord,
  CommitRejected,
  type PlayPorts,
  type PlayResult,
  playAttempt,
  resumeDrafts,
} from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { BaseError, ContractFunctionRevertedError } from "viem";
import {
  useConnect,
  useConnection,
  useConnections,
  useConnectors,
  useDisconnect,
  useSwitchChain,
} from "wagmi";
import { ensureGas } from "../adapters/api.ts";
import {
  arenaApi,
  arenaHasher,
  clock,
  copyReceiptLink,
  draftStore,
  knownAttemptNote,
  pause,
  recentReceiptIds,
  rememberAttemptNote,
  rememberReceipt,
} from "../adapters/browser.ts";
import { arenaReader, chainReads, readRecentAttempts } from "../adapters/chain.ts";
import { randomSalts } from "../adapters/drafts.ts";
import { connectedWallet, guestConnectorId } from "../adapters/wagmi.ts";
import { isWalletRejection } from "../adapters/wallet.ts";
import { type ArenaStage, ArenaView, examples } from "../view/ArenaView.tsx";
import { Feed } from "../view/Feed.tsx";
import { Stage } from "../view/Stage.tsx";
import { describeScene } from "../view/scene.ts";
import { useAttemptRevenue, useAttemptTruth } from "./useAttemptTruth.ts";
import { useSceneReveal } from "./useSceneReveal.ts";

const accessKey = ["arena-access"];
const feedKey = ["arena-feed"];
const initialCik = examples[0]?.cik ?? 1876042;
type GuestLaunch = "focus" | "submit";

function resultId(result: PlayResult) {
  if ("record" in result) return result.record.id;
  return "id" in result ? result.id : undefined;
}

function mergeResults(previous: readonly PlayResult[], incoming: readonly PlayResult[]) {
  const merged = new Map(previous.map((result) => [resultId(result), result]));
  for (const result of incoming) merged.set(resultId(result), result);
  return [...merged.values()];
}

function commitError(error: unknown) {
  if (error instanceof CommitRejected) return "Signature declined. Submit again when you’re ready to sign.";
  if (error instanceof DOMException && ["SecurityError", "QuotaExceededError"].includes(error.name)) {
    return "Could not save your note. Allow browser storage or free up space, then try again.";
  }
  const reverted =
    error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  if (reverted instanceof ContractFunctionRevertedError) {
    if (reverted.data?.errorName === "TooManyPending") {
      return "Your wallet already has too many open attempts. Wait for one to finish, then try again.";
    }
    if (reverted.data?.errorName === "NoFiling") {
      return "This company has no registered filing. Choose another company and try again.";
    }
  }
  return "Could not confirm the commit. If your wallet sent a transaction, use Retry to recover it.";
}

export function ArenaPage() {
  const [cik, setCik] = useState(initialCik);
  const [note, setNote] = useState(examples[0]?.note ?? "");
  // The game remounts on wallet changes, while this intent belongs to the form.
  const guestLaunch = useRef<GuestLaunch | undefined>(undefined);
  const { address, connector } = useConnection();
  const feed = useQuery({ queryKey: feedKey, queryFn: readRecentAttempts, refetchInterval: 30_000 });

  return (
    <div className="arena-layout">
      <ArenaGame
        key={`${address ?? ""}:${connector?.uid ?? ""}`}
        cik={cik}
        note={note}
        setCik={setCik}
        setNote={setNote}
        guestLaunch={guestLaunch}
      />
      <ContractChecks />
      <Feed
        records={feed.data ?? []}
        loading={feed.isPending}
        unavailable={feed.isError || feed.isRefetchError}
      />
    </div>
  );
}

const checkExplanations = [
  [
    "L1",
    "Provenance",
    "Both figures are in the company’s latest filing, proven against its on-chain root.",
    "Stops Intel’s invented 85%.",
  ],
  [
    "L2",
    "Comparability",
    "Same tag, matching period lengths, one year apart.",
    "Stops NVIDIA’s half a year against a quarter.",
  ],
  [
    "L3",
    "Mandate",
    "The pinned revenue tag is up at least 50%, and operating income is higher.",
    "Stops Circle’s +627% on contract revenue.",
  ],
];

function ContractChecks() {
  return (
    <section className="contract-explainer" aria-labelledby="checks-title">
      <h2 id="checks-title">The contract opens the filing.</h2>
      <div>
        {checkExplanations.map(([level, title, explanation, example]) => (
          <article key={level}>
            <span className="check-level" aria-hidden="true">
              {level}
            </span>
            <h3>
              <span className="sr-only">{level} </span>
              {title}
            </h3>
            <p>{explanation}</p>
            <p className="check-example">{example}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

function isTerminal(record: AttemptRecord): record is AttemptRecord & { status: "RESOLVED" | "VOID" } {
  return record.status === "RESOLVED" || record.status === "VOID";
}

function ArenaGame({
  cik,
  note,
  setCik,
  setNote,
  guestLaunch,
}: {
  cik: number;
  note: string;
  setCik(cik: number): void;
  setNote(note: string): void;
  guestLaunch: RefObject<GuestLaunch | undefined>;
}) {
  const client = useQueryClient();
  const connection = useConnection();
  const connections = useConnections();
  const { address, connector } = connection;
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchNetwork = useSwitchChain();
  const [selectedId, setSelectedId] = useState("");
  const [work, setWork] = useState<"connecting" | "disconnecting" | "switching" | "gas" | "playing">();
  const [stage, setStage] = useState<ArenaStage>();
  const [error, setError] = useState<string>();
  const [recover, setRecover] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [focusReceipt, setFocusReceipt] = useState<bigint>();
  const [sceneReceipt, setSceneReceipt] = useState<bigint | null>();
  const sceneVersion = useRef(0);
  const stageSection = useRef<HTMLElement>(null);
  const lock = useRef(false);

  const access = useQuery({
    queryKey: accessKey,
    queryFn: arenaApi.access,
    networkMode: "always",
    staleTime: 30_000,
  });
  const blocked = access.data === "blocked";
  const accessUnknown = access.isError || access.data === "unknown";
  const allowed = !accessUnknown && access.data === "allowed";

  const ports = useMemo((): PlayPorts | undefined => {
    if (!address || !connector) return undefined;
    return {
      wallet: connectedWallet(address, connector, () => setStage("COMMITTED")),
      hasher: arenaHasher,
      salts: randomSalts,
      drafts: draftStore,
      server: arenaApi,
      reader: arenaReader,
      clock,
      pause,
    };
  }, [address, connector]);

  const resultKey = [
    "arena-session",
    BASE_SEPOLIA.chainId,
    BASE_SEPOLIA.arena.toLowerCase(),
    address?.toLowerCase(),
  ];
  const history = useQuery({
    queryKey: ["receipt-history", ...resultKey.slice(1)],
    enabled: address !== undefined,
    staleTime: Infinity,
    queryFn: async () => {
      if (!address) return [];
      const restored = await Promise.allSettled(
        recentReceiptIds(address).map((id) => arenaReader.attempt(id)),
      );
      const receipts: PlayResult[] = [];
      for (const result of restored) {
        if (result.status !== "fulfilled") continue;
        const record = result.value;
        if (isTerminal(record) && record.player.toLowerCase() === address.toLowerCase()) {
          receipts.push({ status: record.status, record });
        }
      }
      return receipts;
    },
  });
  const recovery = useQuery({
    queryKey: resultKey,
    enabled: ports !== undefined && allowed,
    queryFn: async () => {
      if (!ports) return [];
      const { address: player } = ports.wallet;
      const cached = client.getQueryData<PlayResult[]>(resultKey)?.filter((result) => "record" in result);
      const results = await resumeDrafts({
        ...ports,
        drafts: {
          ...ports.drafts,
          async list(player) {
            const drafts = await ports.drafts.list(player);
            for (const draft of drafts) rememberAttemptNote(draft.commitment, draft.note);
            return drafts;
          },
        },
      });
      for (const result of results) if ("record" in result) rememberReceipt(player, result.record.id);
      if (results.length) void client.invalidateQueries({ queryKey: feedKey });
      return mergeResults(cached ?? [], results);
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const results = recovery.data ?? [];
  const completed = mergeResults(history.data ?? [], results)
    .flatMap((result) => ("record" in result ? [result.record] : []))
    .sort((a, b) => (a.id > b.id ? -1 : Number(a.id < b.id)));
  const receipt =
    sceneReceipt === undefined ? completed[0] : completed.find((record) => record.id === sceneReceipt);
  const otherReceipts = completed.filter((record) => record.id !== receipt?.id);
  const truth = useAttemptTruth(receipt);
  const revenue = useAttemptRevenue(receipt);
  const pending = results.filter((result) => result.status === "WAITING");
  const refused = results.find((result) => result.status === "REFUSED");
  const hasRegionRefusal = results.some(
    (result) => result.status === "REFUSED" && result.reason === "REGION",
  );

  useEffect(() => {
    if (focusReceipt !== undefined) document.getElementById(`receipt-${focusReceipt}`)?.focus();
  }, [focusReceipt]);

  const injected = connectors.filter(({ type, id }) => type === "injected" && id !== guestConnectorId);
  const announced = injected.filter(({ id }) => id !== "injected");
  const walletOptions = announced.length ? announced : injected;
  const guest = connectors.find(({ id }) => id === guestConnectorId);
  const passkey = connectors.find(({ id }) => id === "baseAccount");
  const selected = walletOptions.find(({ id }) => id === selectedId) ?? walletOptions[0];
  const disconnected = !connection.isConnected;
  const wrongChain = !disconnected && connection.chainId !== BASE_SEPOLIA.chainId;
  const busy =
    work !== undefined || recovery.isFetching || connection.isReconnecting || connection.isConnecting;
  const displayedStage =
    work === "playing"
      ? stage
      : receipt
        ? "VERDICT"
        : sceneReceipt !== null && (recovery.isFetching || pending.length)
          ? "THINKING"
          : undefined;
  const action =
    work === "gas"
      ? "Get test ETH"
      : displayedStage === "SIGN"
        ? "Signing"
        : displayedStage === "COMMITTED"
          ? "Writing the hash on-chain"
          : displayedStage === "THINKING" && busy
            ? "Analyst is reading"
            : disconnected
              ? "Play now"
              : wrongChain
                ? "Switch to Base Sepolia"
                : "Submit note";
  const scene = describeScene({
    record: receipt,
    truth,
    revenue,
    cik: receipt?.cik ?? cik,
    note: receipt ? knownAttemptNote(receipt.commitment) : note,
    step: displayedStage === "VERDICT" ? undefined : displayedStage,
  });
  const liveReceipt = receipt?.id === focusReceipt ? focusReceipt : undefined;
  const reveal = useSceneReveal(scene, liveReceipt);
  const revealing = reveal !== undefined && !reveal.includes("footnote");

  function resetScene() {
    sceneVersion.current++;
    setSceneReceipt(null);
    setFocusReceipt(undefined);
    setStage(undefined);
    setCopyStatus("");
  }

  async function run(task: () => Promise<unknown>, requiresAccess = true) {
    if (lock.current || busy || (requiresAccess && (!allowed || hasRegionRefusal))) return;
    lock.current = true;
    setError(undefined);
    try {
      await task();
    } finally {
      lock.current = false;
      setWork(undefined);
    }
  }

  async function checkAccess() {
    const refreshed = await access.refetch({ cancelRefetch: false });
    return !refreshed.isError && refreshed.data === "allowed";
  }

  async function connectTo(wallet: typeof selected) {
    setWork("connecting");
    if (!wallet) {
      setError("No wallet was found. Enable a browser wallet and try again.");
      return false;
    }
    try {
      await connect.mutateAsync({ connector: wallet });
      return true;
    } catch (error) {
      setError(
        wallet.id === guestConnectorId
          ? "Could not create or open the test key. Allow browser storage and try again."
          : isWalletRejection(error)
            ? "Connection declined. Open your wallet to approve a connection."
            : "Could not connect. Unlock your wallet and try again.",
      );
      return false;
    }
  }

  async function playNote(ports: PlayPorts) {
    if (!note.trim() || note.length > 1_000) return;

    resetScene();
    setWork("gas");
    if (!(await checkAccess())) return;
    const gas = await ensureGas(
      {
        balanceOf: (address) => chainReads.getBalance({ address }),
        drip: arenaApi.drip,
        pause,
      },
      ports.wallet.address,
    );
    if (gas === "REGION") {
      client.setQueryData(accessKey, "blocked");
      return;
    }
    if (!(await checkAccess())) return;
    if (gas !== "SENT" && gas !== "ENOUGH") {
      setError(
        gas === "ALREADY" || gas === "LIMIT"
          ? "Automatic test ETH is unavailable. Add Base Sepolia test ETH to your wallet and try again."
          : "Could not check or fund your wallet. Try again, or add Base Sepolia test ETH.",
      );
      return;
    }

    setWork("playing");
    // On a phone the stage sits below the form, and the verdict plays out there.
    const section = stageSection.current;
    if (section && section.getBoundingClientRect().top > window.innerHeight / 2) {
      section.scrollIntoView({ block: "start" });
    }
    setStage(undefined);
    setCopyStatus("");
    try {
      const result = await playAttempt(ports, { cik, note }, setStage);
      if (result.status === "BAD_NOTE") {
        setError("Write a note of 1 to 1,000 characters, then submit again.");
      } else {
        client.setQueryData<PlayResult[]>(resultKey, (previous) => mergeResults(previous ?? [], [result]));
        if ("record" in result) {
          rememberAttemptNote(result.record.commitment, note);
          rememberReceipt(ports.wallet.address, result.record.id);
          setSceneReceipt(result.record.id);
          setFocusReceipt(result.record.id);
        } else if (result.status === "WAITING") {
          setSceneReceipt(result.id);
        }
        void client.invalidateQueries({ queryKey: feedKey });
      }
    } catch (error) {
      setError(commitError(error));
      setRecover(!(error instanceof CommitRejected));
    }
  }

  const continueGuestPlay = useEffectEvent(() => {
    const launch = guestLaunch.current;
    guestLaunch.current = undefined;
    if (!allowed || hasRegionRefusal) return;
    if (launch === "focus") document.getElementById("note")?.focus();
    if (launch === "submit" && ports) void run(() => playNote(ports));
  });

  useEffect(() => {
    if (!disconnected && connector?.id === guestConnectorId && !busy && !access.isPending) {
      continueGuestPlay();
    }
  }, [disconnected, connector?.id, busy, access.isPending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      if (disconnected) {
        guestLaunch.current = note.trim() ? "submit" : "focus";
        if (!(await connectTo(guest))) guestLaunch.current = undefined;
      } else if (wrongChain) {
        setWork("switching");
        try {
          await switchNetwork.mutateAsync({ chainId: BASE_SEPOLIA.chainId });
        } catch {
          setError("Switch your wallet to Base Sepolia, then try again.");
        }
      } else if (ports) {
        await playNote(ports);
      }
    });
  }

  async function switchWallet() {
    await run(async () => {
      setWork("disconnecting");
      guestLaunch.current = undefined;
      try {
        // Wagmi can reconnect several wallets. Disconnect the current one last to open the chooser.
        for (const other of connections) {
          if (other.connector.uid !== connector?.uid)
            await disconnect.mutateAsync({ connector: other.connector });
        }
        if (connector) await disconnect.mutateAsync({ connector });
      } catch {
        setError("Could not disconnect your wallet. Try again.");
      }
    }, false);
  }

  async function retry() {
    const version = sceneVersion.current;
    await run(async () => {
      if (blocked || hasRegionRefusal || !(await checkAccess()) || !ports) return;
      const refreshed = await recovery.refetch({ cancelRefetch: false });
      if (!refreshed.isError) {
        setRecover(false);
        const resolved = refreshed.data?.find(
          (result) => "record" in result && pending.some(({ id }) => id === result.record.id),
        );
        if (resolved && "record" in resolved && sceneVersion.current === version) {
          setSceneReceipt(resolved.record.id);
          setFocusReceipt(resolved.record.id);
        }
      }
    }, false);
  }

  async function copyLink(id: bigint) {
    try {
      await copyReceiptLink(id);
      setCopyStatus("Link copied.");
    } catch {
      setCopyStatus("Could not copy. Open the receipt to copy its address.");
    }
  }

  function tryAgain() {
    resetScene();
    setNote("");
    setError(undefined);
    client.setQueryData<PlayResult[]>(resultKey, (previous) =>
      previous?.filter((result) => result.status !== "REFUSED" || result.reason === "REGION"),
    );
    document.getElementById("note")?.focus();
  }

  const recoveryError = recovery.isError
    ? "Could not read your saved attempts. Check browser storage and retry."
    : undefined;
  const refusalError = refused
    ? "The analyst could not use this note. Start again with a note about the selected company."
    : undefined;

  return (
    <div className="arena-main">
      <ArenaView
        cik={cik}
        note={note}
        onCompany={(cik) => {
          resetScene();
          setCik(cik);
        }}
        onNote={(note) => {
          resetScene();
          setNote(note);
        }}
        onExample={(example) => {
          resetScene();
          setCik(example.cik);
          setNote(example.note);
          document.getElementById("note")?.focus();
        }}
        onSubmit={submit}
        action={revealing ? (scene.decision === "BUY" ? "The contract checks" : "Verdict") : action}
        blocked={blocked || hasRegionRefusal}
        busy={busy}
        submitDisabled={revealing || !allowed || (!disconnected && !wrongChain && !note.trim())}
        stage={displayedStage}
        error={
          accessUnknown
            ? "Could not check availability. Try again."
            : (error ??
              recoveryError ??
              refusalError ??
              (access.isPending ? "Checking availability…" : undefined))
        }
        walletOptions={disconnected ? walletOptions : []}
        selectedWallet={selected?.id ?? ""}
        onWallet={setSelectedId}
        onBrowserWallet={disconnected && selected ? () => void run(() => connectTo(selected)) : undefined}
        onPasskey={disconnected && passkey ? () => void run(() => connectTo(passkey)) : undefined}
        guestNotice={disconnected}
        playerAddress={disconnected ? undefined : address}
        onSwitchWallet={switchWallet}
      >
        {pending.length > 0 && (
          <section className="pending">
            <p>Still waiting, we keep your note in this browser.</p>
            <ul>
              {pending.map(({ id }) => (
                <li key={id.toString()}>
                  <a data-route href={`/a/${id}`}>
                    Attempt #{id.toString()}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
        {(accessUnknown || pending.length > 0 || recover || recovery.isError) && (
          <button
            type="button"
            className="secondary"
            disabled={busy || access.isFetching || blocked || hasRegionRefusal}
            onClick={retry}
          >
            Retry
          </button>
        )}
      </ArenaView>
      <section
        className="arena-stage"
        ref={stageSection}
        id={receipt ? `receipt-${receipt.id}` : undefined}
        tabIndex={receipt ? -1 : undefined}
        aria-label={receipt ? `Receipt #${receipt.id}` : "Note and verdict"}
      >
        <Stage scene={scene} reveal={reveal} />
        {receipt && !revealing && (
          <div className="arena-receipt">
            <div className="receipt-actions">
              <a className="action-link" data-route href={`/a/${receipt.id}`}>
                Open receipt
              </a>
              <button type="button" className="secondary" onClick={() => void copyLink(receipt.id)}>
                Copy link
              </button>
              <button type="button" className="secondary" onClick={tryAgain}>
                Try again
              </button>
            </div>
            <p className="copy-feedback" role="status">
              {copyStatus}
            </p>
            {otherReceipts.length > 0 && (
              <p>
                Other receipts{" "}
                {otherReceipts.map(({ id }) => (
                  <a key={id.toString()} data-route href={`/a/${id}`}>
                    #{id.toString()}{" "}
                  </a>
                ))}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
