import { useEffect, useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "./Modal";
import { ModalDismissButton, useModalEmbedState } from "./modal-embed";
import { getSettings, saveSettings, getPermissionsStatus, type PermissionsStatus } from "./agent";
import { toast } from "./toast";
import { formatBuildIdentity } from "./build-info";
import { AzureConnectionSettings } from "./AzureConnectionSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { EditGatesRow, EffectsSection, FullDiskAccessRow, PowerSection } from "./GeneralPage";
import { useSettingsPageReady } from "./settings-ready";
import {
  Field,
  FormActions,
  Pill,
  SetActions,
  SetRow,
  SetSection,
  SetWide,
  SettingsManualProvider,
} from "./settings-ui";

const FOLDER_COPY =
  "New projects are created inside this folder. Choose Save folder to keep a change.";

interface Props {
  onClose: () => void;
  /** Called with the saved projects root so callers can refresh. */
  onSaved?: (projectsRoot: string) => void;
}

/**
 * Settings → General, and the same panel as a dialog (tray, chat view).
 * Local Fork: the Settings screen shows this panel instead of upstream's
 * GeneralPage, so the page keeps the fork's explicit Save folder (with inline
 * confirmation and Retry), the reading controls, Azure and the build identity.
 */
export function SettingsModal({ onClose, onSaved }: Props): React.ReactElement {
  const embedded = useModalEmbedState() === "embed";
  // Only the project folder is an explicitly saved field; Effects and
  // Appearance persist themselves the moment they change.
  const [projectsRoot, setProjectsRoot] = useState("");
  const [savedRoot, setSavedRoot] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [permissions, setPermissions] = useState<PermissionsStatus | null>(null);
  const buildIdentity = formatBuildIdentity();
  const folderHintId = useId();
  const folderErrorId = useId();
  const folderPendingId = useId();
  const folderId = useId();
  const [settingsRead, setSettingsRead] = useState(false);
  // On the Settings page, wait for the folder and the Permissions row so the
  // page doesn't paint without them and then shift.
  useSettingsPageReady(settingsRead && permissions !== null);

  useEffect(() => {
    let active = true;
    // Native (Rust) read — no sidecar wait needed. `null` means the read failed.
    void getSettings()
      .then((s) => {
        if (!active) return;
        if (s) {
          // An unconfigured app shows a suggested default that hasn't been saved
          // yet, so Save folder must stay available to accept it.
          setSavedRoot(s.configured ? s.projectsRoot : "");
          // Don't clobber anything typed before the read returned.
          setProjectsRoot((typed) => typed || s.projectsRoot);
        } else {
          setLoadError(true);
        }
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      // Settings page: paint once the folder read settles (see settings-ready).
      .finally(() => {
        if (active) setSettingsRead(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // The permission is granted OUTSIDE the app (System Settings), so re-check
  // whenever the window regains focus — the common flow is: click "Grant",
  // flip it in System Settings, alt-tab back. Not applicable on platforms with
  // nothing to grant (Windows/Linux) — the section hides itself in that case.
  useEffect(() => {
    const refresh = (): void => void getPermissionsStatus().then(setPermissions);
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  async function browse(): Promise<void> {
    const picked = await open({ directory: true, multiple: false, title: "Projects folder" });
    if (typeof picked === "string") editFolder(picked);
  }

  function editFolder(value: string): void {
    setProjectsRoot(value);
    setSaveError(null);
    setSavedNotice(false);
  }

  const trimmedRoot = projectsRoot.trim();
  const folderChanged = trimmedRoot !== "" && trimmedRoot !== savedRoot;

  async function save(fromRetry = false): Promise<void> {
    if (!folderChanged || busy) return;
    setBusy(true);
    // The error (and its Retry) stays until the outcome is known, so a retry
    // does not pull the focused button out from under the user.
    setSavedNotice(false);
    try {
      // Saved natively in Rust (writes ~/.gg/gg-app.json) — no sidecar round-trip,
      // so this works even while the sidecar is still booting or has crashed.
      await saveSettings(trimmedRoot);
      // Page and dialog both stay open after saving: re-baseline Save folder
      // and confirm inline.
      setSavedRoot(trimmedRoot);
      setSaveError(null);
      setSavedNotice(true);
      onSaved?.(trimmedRoot);
      // Retry is about to disappear; keep focus in the folder section.
      if (fromRetry) document.getElementById(folderId)?.focus();
    } catch (e) {
      // Keep the typed folder so the user can retry or close.
      const reason = e instanceof Error ? e.message : String(e);
      setSaveError(`Couldn't save the project folder: ${reason}`);
      toast(`Couldn't save: ${reason}`, "error");
    } finally {
      setBusy(false);
    }
  }

  const pending = folderChanged && !busy && !saveError;
  const describedBy = [folderHintId, pending && folderPendingId, saveError && folderErrorId]
    .filter(Boolean)
    .join(" ");

  const page = (
    <>
      {permissions?.applicable && (
        <SetSection title="Permissions" lede="What the app may reach on this Mac.">
          <FullDiskAccessRow granted={permissions.granted} />
        </SetSection>
      )}
      {/* Sheet 07's order: the short switch groups, then Appearance and reading. */}
      <EffectsSection />
      <PowerSection />
      {/* Local Fork: one theme setting (appearance.ts) plus the reading
          controls, in place of upstream's Light/Dark/Auto thumbnails. */}
      <AppearanceSettings />
      <SetSection title="Files" lede="Where your new projects go.">
        <SetRow name="Project folder" desc={<span id={folderHintId}>{FOLDER_COPY}</span>} stack>
          <Pill onClick={() => void browse()}>{"Choose…"}</Pill>
          {/* Local Fork: an explicit save, beside the field, on the page and
              in the dialog. */}
          <Pill primary disabled={busy || !folderChanged} onClick={() => void save()}>
            {busy ? "Saving…" : "Save folder"}
          </Pill>
        </SetRow>
        <SetWide>
          <Field
            id={folderId}
            wide
            aria-label="Project folder"
            aria-describedby={describedBy}
            aria-invalid={saveError ? true : undefined}
            value={projectsRoot}
            placeholder="/Users/you/gg-projects"
            onChange={(e) => editFolder(e.target.value)}
          />
        </SetWide>
        {pending && (
          <p id={folderPendingId} className="cs-note">
            Not saved yet.
          </p>
        )}
        {/* Always mounted so the confirmation is announced when it appears. */}
        <p role="status" aria-live="polite" className={savedNotice ? "cs-note" : undefined}>
          {savedNotice ? "Folder saved." : ""}
        </p>
        {loadError && (
          <p className="cs-note">
            {"Couldn’t read the saved folder. Enter one and choose Save folder."}
          </p>
        )}
        {saveError && (
          <>
            <p id={folderErrorId} className="cs-note" data-tone="bad" role="alert">
              {saveError}
            </p>
            <SetActions>
              <Pill disabled={busy} onClick={() => void save(true)}>
                {busy ? "Retrying\u2026" : "Retry"}
              </Pill>
            </SetActions>
          </>
        )}
        <EditGatesRow />
      </SetSection>
      <AzureConnectionSettings />
      {buildIdentity && <p className="cs-note">{buildIdentity}</p>}
      {/* The page has Back instead; Close discards an unsaved folder edit,
          which the "Not saved yet." hint warns about. */}
      {!embedded && (
        <FormActions>
          <ModalDismissButton className="clk-cancel-key" onClick={onClose}>
            Close
          </ModalDismissButton>
        </FormActions>
      )}
    </>
  );

  return (
    <Modal title={embedded ? "General" : "Settings"} onClose={onClose} className="settings-modal">
      <SettingsManualProvider>
        {/* On the page the screen's own paper holds this; the dialog writes on its own sheet. */}
        {embedded ? (
          page
        ) : (
          <div className="settings-manual settings-dialog-page clk-paper">{page}</div>
        )}
      </SettingsManualProvider>
    </Modal>
  );
}
