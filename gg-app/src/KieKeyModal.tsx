import { useEffect, useRef, useState } from "react";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import { theme } from "./theme";
import { Modal } from "./Modal";
import { ModalDismissButton } from "./modal-embed";
import { removeKieKey, saveKieKey, type KieKeySaveResult } from "./kie-key";
import { CostGuardSection } from "./CostGuardSection";
import { useKieBalance } from "./KieCreditsRow";

interface Props {
  /** Whether a key is saved; null while the daemon hasn't answered yet. */
  saved: boolean | null;
  onClose: () => void;
  onChanged: (saved: boolean) => void;
}

type Notice = { tone: "ok" | "muted" | "error"; text: string };

export const KIE_KEY_COPY = {
  intro:
    "kie.ai makes images and videos for GG Coder. It's not a chat model, so it won't show up in your model list.",
  billing: "Pay-per-use from your kie.ai credits.",
  checking: "Checking the key with kie.ai…",
  rejected: "kie.ai didn't accept this key, so it wasn't saved. Check it and paste it again.",
  unchecked:
    "Key saved. kie.ai couldn't report the balance right now, so the key isn't checked yet.",
  removed: "Key removed.",
  saved: "A kie.ai key is saved.",
  saveFailed: "Couldn't save the key right now. Try again in a moment.",
  removeFailed: "Couldn't remove the key right now. Try again in a moment.",
} as const;

function creditsText(credits: number): string {
  const amount = credits.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${amount} ${credits === 1 ? "credit" : "credits"}`;
}

function workingBalance(snapshot: MediaBalanceSnapshot): number | null {
  return snapshot.status === "ok" && snapshot.credits !== null ? snapshot.credits : null;
}

/** What the user sees right after a save; later opens show the last known balance instead. */
export function saveNotice(result: KieKeySaveResult): Notice {
  if (!result.saved) return { tone: "error", text: KIE_KEY_COPY.rejected };
  const credits = result.problem === undefined ? workingBalance(result.snapshot) : null;
  if (credits === null) return { tone: "muted", text: KIE_KEY_COPY.unchecked };
  return { tone: "ok", text: `Key saved and working. Balance: ${creditsText(credits)}.` };
}

/** kie.ai's key window: paste, check and save the key, or remove it. */
export function KieKeyModal({ saved, onClose, onChanged }: Props): React.ReactElement {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const balance = useKieBalance();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const submit = async (): Promise<void> => {
    const value = key.trim();
    if (!value || busy) return;
    setBusy("save");
    setNotice({ tone: "muted", text: KIE_KEY_COPY.checking });
    try {
      const result = await saveKieKey(value);
      if (!mounted.current) return;
      setNotice(saveNotice(result));
      if (result.saved) onChanged(true);
    } catch {
      // The daemon's text never reaches this window; ours is fixed.
      if (mounted.current) setNotice({ tone: "error", text: KIE_KEY_COPY.saveFailed });
    } finally {
      if (mounted.current) {
        setKey("");
        setBusy(null);
      }
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) return;
    setBusy("remove");
    try {
      await removeKieKey();
      if (!mounted.current) return;
      setNotice({ tone: "muted", text: KIE_KEY_COPY.removed });
      onChanged(false);
    } catch {
      if (mounted.current) setNotice({ tone: "error", text: KIE_KEY_COPY.removeFailed });
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const shown = notice ?? (saved ? { tone: "muted" as const, text: KIE_KEY_COPY.saved } : null);
  const lastKnown = !notice && saved && balance ? workingBalance(balance) : null;
  const toneColor = {
    ok: theme.success,
    muted: theme.textMuted,
    error: theme.error,
  } as const;

  return (
    <Modal title="kie.ai" onClose={onClose}>
      <div className="login-modal-desc">{KIE_KEY_COPY.intro}</div>
      <div className="login-method-note">{KIE_KEY_COPY.billing}</div>
      <label>
        <div className="modal-label" style={{ color: theme.textMuted }}>
          kie.ai API key
        </div>
        <input
          className="modal-input"
          style={{ color: theme.text, background: theme.inputBackground }}
          value={key}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your API key"
          disabled={busy !== null}
          autoFocus
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
      </label>
      {shown && (
        <div
          className="login-status"
          role={shown.tone === "error" ? "alert" : "status"}
          style={{ color: toneColor[shown.tone] }}
        >
          {shown.text}
          {lastKnown !== null && <div>Balance: {creditsText(lastKnown)}.</div>}
        </div>
      )}
      <CostGuardSection />
      <div className="modal-actions">
        {saved && (
          <button
            className="modal-btn"
            style={{ color: theme.error, marginRight: "auto" }}
            disabled={busy !== null}
            onClick={() => void remove()}
          >
            {busy === "remove" ? "Removing…" : "Remove key"}
          </button>
        )}
        <ModalDismissButton onClick={onClose}>Close</ModalDismissButton>
        <button
          className="modal-btn primary"
          disabled={!key.trim() || busy !== null}
          onClick={() => void submit()}
        >
          {busy === "save" ? "Checking…" : "Save key"}
        </button>
      </div>
    </Modal>
  );
}
