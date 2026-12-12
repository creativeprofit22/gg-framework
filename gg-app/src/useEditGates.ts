import { useEffect, useState } from "react";
import { getEditGates, setEditGates } from "./agent";
import { toast } from "./toast";
import { useSettingsPageReady } from "./settings-ready";

/**
 * Whether a project's own `.gg/hooks.json` edit gates run before the agent
 * writes files they protect. Read from the sidecar and saved through it;
 * `on` is null until the first read lands.
 */
export function useEditGates(): {
  on: boolean | null;
  busy: boolean;
  toggle: () => Promise<void>;
} {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState(false);
  useSettingsPageReady(read);

  useEffect(() => {
    let cancelled = false;
    void getEditGates()
      .then((enabled) => {
        if (!cancelled) setOn(enabled);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRead(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggle(): Promise<void> {
    if (on === null || busy) return;
    setBusy(true);
    try {
      setOn(await setEditGates(!on));
    } catch (e) {
      toast(`Couldn't save: ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  }

  return { on, busy, toggle };
}
