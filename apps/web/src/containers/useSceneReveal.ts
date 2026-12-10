import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { type Reveal, revealSteps, type Scene } from "../view/scene.ts";

const motionQuery = "(prefers-reduced-motion: reduce)";

function subscribeMotion(listener: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

export function useSceneReveal(scene: Scene, liveAttempt: bigint | undefined) {
  const reduced = useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(motionQuery).matches,
    () => false,
  );
  const [shown, setShown] = useState<{ id: bigint; steps: Reveal[] }>();
  const currentSteps = useEffectEvent(() => revealSteps(scene));

  useEffect(() => {
    if (liveAttempt === undefined || reduced) return;
    const steps = currentSteps();
    setShown({ id: liveAttempt, steps: steps.filter(({ at }) => at === 0).map(({ show }) => show) });
    const timers = steps
      .filter(({ at }) => at > 0)
      .map(({ show, at }) =>
        window.setTimeout(() => {
          setShown((current) =>
            current?.id === liveAttempt ? { id: liveAttempt, steps: [...current.steps, show] } : current,
          );
        }, at),
      );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [liveAttempt, reduced]);

  if (reduced || liveAttempt === undefined) return undefined;
  return shown?.id === liveAttempt ? shown.steps : [];
}
