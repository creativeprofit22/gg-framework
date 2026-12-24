import { useSyncExternalStore } from "react";

const isOn = (): boolean => document.documentElement.classList.contains("world-clockwork");

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/** Whether the clockwork world is on (the dark theme; see appearance.ts). */
export function useClockwork(): boolean {
  return useSyncExternalStore(subscribe, isOn);
}
