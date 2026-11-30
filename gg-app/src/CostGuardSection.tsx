import { useEffect, useId, useRef, useState } from "react";
import { theme } from "./theme";
import { MEDIA_COST_GUARD_UNREADABLE_MESSAGE } from "@kenkaiiii/gg-core/media";
import {
  getCostGuard,
  saveCostGuard,
  type MediaCostGuardLimits,
  type MediaCostGuardView,
} from "./cost-guard";

export const COST_GUARD_COPY = {
  heading: "Spending limits",
  toggle: "Limit kie.ai spending",
  dailyLabel: "Daily credit limit",
  dailyHint: "Leave blank for no daily limit. Resets at local midnight.",
  dailyError: "Enter a number above 0, or leave it blank.",
  floorLabel: "Minimum balance",
  floorHint: "New requests stop when your balance is below this. Leave blank for none.",
  floorError: "Enter 0 or more, or leave it blank.",
  invalidSaved:
    "The saved limits have a problem, so kie.ai requests are stopped. Saving here replaces them.",
  loadFailed: "Couldn't load the spending limits right now.",
  savedOn: "Limits saved. They apply to the next kie.ai request.",
  savedOff: "Spending limits are off.",
  saveFailed: "Couldn't save the spending limits right now. Try again in a moment.",
  settingsUnreadable:
    "Your settings file can't be read, so the limits weren't saved. Fix or remove the file, then try again.",
  save: "Save limits",
  saving: "Saving…",
} as const;

/** The save was refused because the settings file can't be read, so retrying won't help. */
function isSettingsUnreadable(error: unknown): boolean {
  const text = error instanceof Error ? error.message : error;
  return text === MEDIA_COST_GUARD_UNREADABLE_MESSAGE;
}

type Notice = { tone: "ok" | "error"; text: string };

interface Draft {
  enabled: boolean;
  daily: string;
  floor: string;
}

const NUMBER = /^(\d+\.?\d*|\.\d+)$/;

/** Blank means no limit; null means the text isn't a usable number. */
function parseLimit(text: string, allowZero: boolean): number | undefined | null {
  const value = text.trim();
  if (value === "") return undefined;
  if (!NUMBER.test(value)) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || (!allowZero && n <= 0)) return null;
  return n;
}

function toDraft(settings: MediaCostGuardLimits): Draft {
  return {
    enabled: settings.enabled,
    daily: settings.dailyCreditLimit === undefined ? "" : String(settings.dailyCreditLimit),
    floor: settings.minBalance === undefined ? "" : String(settings.minBalance),
  };
}

function creditsText(credits: number): string {
  const amount = credits.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${amount} ${credits === 1 ? "credit" : "credits"}`;
}

/** Opt-in kie.ai spending limits; when off it is one quiet line that never blocks the key flow. */
export function CostGuardSection(): React.ReactElement {
  const [view, setView] = useState<MediaCostGuardView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft>({ enabled: false, daily: "", floor: "" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const mounted = useRef(true);
  const id = useId();

  useEffect(() => {
    mounted.current = true;
    getCostGuard()
      .then((loaded) => {
        if (!mounted.current) return;
        setView(loaded);
        setDraft(toDraft(loaded.settings));
      })
      .catch(() => {
        if (mounted.current) setLoadFailed(true);
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  const daily = parseLimit(draft.daily, false);
  const floor = parseLimit(draft.floor, true);
  // Hidden fields never block: turning the guard off drops a limit that isn't a number.
  const blocked = draft.enabled && (daily === null || floor === null);
  const limits: MediaCostGuardLimits = {
    enabled: draft.enabled,
    ...(typeof daily === "number" ? { dailyCreditLimit: daily } : {}),
    ...(typeof floor === "number" ? { minBalance: floor } : {}),
  };
  const saved = view?.settings;
  const changed =
    view !== null &&
    (view.invalid ||
      saved?.enabled !== limits.enabled ||
      saved?.dailyCreditLimit !== limits.dailyCreditLimit ||
      saved?.minBalance !== limits.minBalance);

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setNotice(null);
  };

  const save = async (): Promise<void> => {
    if (saving || blocked || !changed) return;
    setSaving(true);
    try {
      const result = await saveCostGuard(limits);
      if (!mounted.current) return;
      setView(result);
      setDraft(toDraft(result.settings));
      setNotice({
        tone: "ok",
        text: result.settings.enabled ? COST_GUARD_COPY.savedOn : COST_GUARD_COPY.savedOff,
      });
    } catch (error) {
      // The daemon's text never reaches this window; ours is fixed.
      const text = isSettingsUnreadable(error)
        ? COST_GUARD_COPY.settingsUnreadable
        : COST_GUARD_COPY.saveFailed;
      if (mounted.current) setNotice({ tone: "error", text });
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const field = (
    key: "daily" | "floor",
    label: string,
    hint: string,
    error: string,
    invalid: boolean,
  ) => (
    <div>
      <label className="modal-label" htmlFor={`${id}-${key}`} style={{ color: theme.textMuted }}>
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        className="modal-input"
        style={{ color: theme.text, background: theme.inputBackground }}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        placeholder="No limit"
        value={draft[key]}
        disabled={saving}
        aria-invalid={invalid}
        aria-describedby={`${id}-${key}-note`}
        onChange={(e) => update({ [key]: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
        }}
      />
      <div
        id={`${id}-${key}-note`}
        className={invalid ? "modal-error" : "modal-hint"}
        style={{ color: invalid ? theme.error : theme.textMuted }}
      >
        {invalid ? error : hint}
      </div>
    </div>
  );

  return (
    <section aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className="modal-label" style={{ color: theme.textMuted }}>
        {COST_GUARD_COPY.heading}
      </h3>
      {loadFailed ? (
        <div className="login-method-note" role="alert" style={{ color: theme.error }}>
          {COST_GUARD_COPY.loadFailed}
        </div>
      ) : (
        <>
          <label className="modal-radio" style={{ color: theme.text }}>
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={view === null || saving}
              onChange={(e) => update({ enabled: e.currentTarget.checked })}
            />
            <span>{COST_GUARD_COPY.toggle}</span>
          </label>
          {view?.invalid && (
            <div className="login-status" role="alert" style={{ color: theme.error }}>
              {COST_GUARD_COPY.invalidSaved}
            </div>
          )}
          {draft.enabled && (
            <>
              {field(
                "daily",
                COST_GUARD_COPY.dailyLabel,
                COST_GUARD_COPY.dailyHint,
                COST_GUARD_COPY.dailyError,
                daily === null,
              )}
              {field(
                "floor",
                COST_GUARD_COPY.floorLabel,
                COST_GUARD_COPY.floorHint,
                COST_GUARD_COPY.floorError,
                floor === null,
              )}
            </>
          )}
          {view !== null && (
            <div className="login-method-note">Used today: {creditsText(view.spentToday)}.</div>
          )}
          {notice && (
            <div
              className="login-status"
              role={notice.tone === "error" ? "alert" : "status"}
              style={{ color: notice.tone === "error" ? theme.error : theme.success }}
            >
              {notice.text}
            </div>
          )}
          {(changed || draft.enabled) && (
            <div className="modal-actions">
              <button
                className="modal-btn"
                disabled={!changed || blocked || saving}
                onClick={() => void save()}
              >
                {saving ? COST_GUARD_COPY.saving : COST_GUARD_COPY.save}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
