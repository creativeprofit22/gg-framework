import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { error as logError, info as logInfo } from "@tauri-apps/plugin-log";
import {
  checkLocalPatchedUpdate,
  listenLocalPatchedUpdate,
  startLocalPatchedUpdate,
  type LocalPatchedUpdateEvent,
} from "./agent";
import type { SafeTauriUnlisten } from "./tauri-listener";
import { appBuildInfo } from "./build-info";
import { installUpdateForBuild } from "./update-policy";
import { playSound } from "./sounds";
import { announceUpdate } from "./update-announce";
import { BLOCKED_INSTALL_MESSAGE, installUpdate, isBlockedInstallError } from "./update-install";
import { claimUpdateCheck, recordUpdateCheck, versionFromStorageEvent } from "./update-schedule";
import { recordPendingUpdate, unappliedUpdate } from "./update-verify";

export type UpdatePhase = "idle" | "checking" | "available" | "installing" | "completed" | "error";

/** What a check asked for by hand found. */
export type UpdateCheckResult = "available" | "latest" | "failed";

export interface UpdateInfo {
  update: Update | null;
  version: string | null;
  phase: UpdatePhase;
  /** Official download progress 0–100 while installing (null otherwise). */
  progress: number | null;
  localPatched: boolean;
  installLabel: string;
  installTitle: string;
  installCommand: string | null;
  statusMessage: string | null;
  progressLines: string[];
  installerPath: string | null;
  /** Why the last official install failed (null unless phase is "error"). */
  error: string | null;
  /** Local Fork: starts the protected source merge; official builds download → install → relaunch. */
  install: (options?: { summarizeDecisions?: boolean }) => Promise<void>;
  /** Check now, skipping the shared hourly lease (Settings › General). */
  checkNow: () => Promise<UpdateCheckResult>;
}

const POLL_INTERVAL_MS = 60 * 60 * 1000;
const MAX_PROGRESS_LINES = 8;
/** In-window signal: one hook's check found an update the others should load. */
const UPDATE_FOUND_EVENT = "gg-update-found";

function storageOrNull(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // Registration can fail before install is requested; the effect owns the UI error.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** Development-only fake update flow. */
const DEV_FAKE_UPDATE = false;
const devFakeEnabled = import.meta.env.DEV && DEV_FAKE_UPDATE;
const LOCAL_UPDATE_COMMAND = "pnpm --filter gg-app update:local-fixes -- --check";
const FAKE_VERSION = "9.9.9";

function appendProgress(lines: string[], line: string): string[] {
  const trimmed = line.trimEnd();
  return trimmed ? [...lines, trimmed].slice(-MAX_PROGRESS_LINES) : lines;
}

function describeLocalProgress(line: string): string | null {
  if (line.includes("git fetch")) return "Fetching upstream source…";
  if (line.includes("git merge")) return "Merging upstream into local customizations…";
  if (line.includes("git stash apply")) return "Restoring your local work…";
  if (line.includes(" gg-app check") || line.includes("@kenkaiiii/ggcoder check")) {
    return "Checking the patched source…";
  }
  if (line.includes("build:local-patched") || line.includes("tauri build")) {
    return "Building a new local-patched installer…";
  }
  if (/conflict|failed/i.test(line)) return line;
  return null;
}

const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;
let launchLogged = false;

/** The update-ready sound, once per version across every window. */
function announce(version: string): void {
  announceUpdate(version, storageOrNull(), () => playSound("updateReady"));
}

export function useAppUpdate(): UpdateInfo {
  const [update, setUpdate] = useState<Update | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fakeVersion, setFakeVersion] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressLines, setProgressLines] = useState<string[]>([]);
  const [installerPath, setInstallerPath] = useState<string | null>(null);
  const localListenerReady = useRef<Deferred | null>(null);
  /** An install that relaunched into the old version (macOS can refuse it quietly). */
  const [unapplied, setUnapplied] = useState<string | null>(null);

  const hasUpdateRef = useRef(false);

  const runCheck = useCallback(async (force = false): Promise<UpdateCheckResult | null> => {
    // Local Fork builds use the reviewed source-merge flow and must never contact
    // the production updater endpoint.
    if (appBuildInfo.localPatched) {
      setUpdate(null);
      setPhase((current) =>
        current === "installing" || current === "completed" ? current : "checking",
      );
      try {
        const status = await checkLocalPatchedUpdate(
          appBuildInfo.sourceRoot ?? "",
          appBuildInfo.sourceRevision,
        );
        logInfo(`Local update status: ${status.origin}`);
        setPhase((current) =>
          current === "installing" || current === "completed"
            ? current
            : status.available
              ? "available"
              : "idle",
        );
        return status.available ? "available" : "latest";
      } catch (error) {
        setPhase((current) =>
          current === "installing" || current === "completed" ? current : "idle",
        );
        logError(`Local update check failed: ${String(error)}`);
        return "failed";
      }
    }
    if (devFakeEnabled) {
      setFakeVersion(FAKE_VERSION);
      setPhase((p) => (p === "installing" ? p : "available"));
      announce(FAKE_VERSION);
      return "available";
    }
    // One check per lease across all windows/hooks (update-schedule.ts).
    const storage = storageOrNull();
    const decision = force ? { kind: "check" as const } : claimUpdateCheck(storage, Date.now());
    if (decision.kind === "skip") return null;
    // Don't interrupt an in-flight install with a re-check.
    setPhase((p) => (p === "installing" || p === "error" ? p : "checking"));
    try {
      const found = await check();
      hasUpdateRef.current = Boolean(found?.available);
      if (decision.kind === "check") {
        recordUpdateCheck(storage, Date.now(), found?.available ? found.version : null);
        // storage events skip the writing window; tell this window's other hook.
        if (found?.available) window.dispatchEvent(new Event(UPDATE_FOUND_EVENT));
      }
      if (found?.available) {
        setUpdate(found);
        setPhase((p) => (p === "installing" || p === "error" ? p : "available"));
        announce(found.version);
        logInfo(`Update available: ${found.version}`);
        return "available";
      }
      setUpdate(null);
      setPhase((p) => (p === "installing" || p === "error" ? p : "idle"));
      return "latest";
    } catch (e) {
      // No endpoint / no release yet / offline — stay quiet, just no banner.
      setPhase((p) => (p === "installing" || p === "error" ? p : "idle"));
      logError(`Update check failed: ${String(e)}`);
      return "failed";
    }
  }, []);

  const checkNow = useCallback(
    async (): Promise<UpdateCheckResult> => (await runCheck(true)) ?? "latest",
    [runCheck],
  );

  useEffect(() => {
    if (devFakeEnabled) return;
    let live = true;
    void getVersion()
      .then((running) => {
        if (!launchLogged) {
          launchLogged = true;
          logInfo(`Running v${running}`);
        }
        const promised = unappliedUpdate(storageOrNull(), running);
        if (!live || !promised) return;
        setUnapplied(promised);
        setPhase("error");
        setError(`The update to v${promised} didn't install. This is still v${running}.`);
        logError(`Update to ${promised} didn't apply: still running ${running}`);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    void runCheck();
    const id = setInterval(() => void runCheck(), POLL_INTERVAL_MS);
    // Another window's check found an update: fetch this window's own handle.
    const onStorage = (e: StorageEvent): void => {
      if (!hasUpdateRef.current && versionFromStorageEvent(e.key, e.newValue)) void runCheck(true);
    };
    const onFound = (): void => {
      if (!hasUpdateRef.current) void runCheck(true);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(UPDATE_FOUND_EVENT, onFound);
    return () => {
      clearInterval(id);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(UPDATE_FOUND_EVENT, onFound);
    };
  }, [runCheck]);

  useEffect(() => {
    if (!appBuildInfo.localPatched) return undefined;
    const listenerReady = createDeferred();
    localListenerReady.current = listenerReady;
    let cancelled = false;
    let unlisten: SafeTauriUnlisten | undefined;
    void listenLocalPatchedUpdate((payload: LocalPatchedUpdateEvent) => {
      if (cancelled) return;
      if (payload.type === "started") {
        setPhase("installing");
        setInstallerPath(null);
        setProgressLines([]);
        setStatusMessage("Starting protected source merge…");
      } else if (payload.type === "line" && payload.line) {
        const prefix = payload.stream === "stderr" ? "! " : "";
        setProgressLines((lines) => appendProgress(lines, `${prefix}${payload.line}`));
        const progress = describeLocalProgress(payload.line);
        if (progress) setStatusMessage(progress);
      } else if (payload.type === "completed") {
        setPhase("completed");
        setInstallerPath(payload.installerPath ?? null);
        setStatusMessage(payload.message ?? "Patched installer built.");
      } else if (payload.type === "error") {
        setPhase("error");
        setStatusMessage(payload.message ?? "Local-patched update failed.");
      }
    })
      .then((cleanup) => {
        if (cancelled) void cleanup();
        else {
          unlisten = cleanup;
          listenerReady.resolve();
        }
      })
      .catch((error) => {
        if (cancelled) return;
        listenerReady.reject(error);
        setPhase("error");
        setStatusMessage(`Could not listen for update progress: ${String(error)}`);
      });
    return () => {
      cancelled = true;
      if (localListenerReady.current === listenerReady) localListenerReady.current = null;
      void unlisten?.();
    };
  }, []);

  const install = useCallback(
    async ({
      summarizeDecisions = false,
    }: { summarizeDecisions?: boolean } = {}): Promise<void> => {
      if (devFakeEnabled) {
        setPhase("installing");
        setProgress(0);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        setProgress(null);
        setPhase("available");
        return;
      }
      if (appBuildInfo.localPatched) {
        setPhase("installing");
        setProgressLines([]);
        setInstallerPath(null);
        setStatusMessage(
          "Starting protected local merge — the official binary will not be installed.",
        );
        try {
          await localListenerReady.current?.promise;
        } catch (error) {
          setPhase("error");
          setStatusMessage(`Could not listen for update progress: ${String(error)}`);
          return;
        }
        try {
          await installUpdateForBuild({
            localPatched: true,
            sourceRoot: appBuildInfo.sourceRoot,
            update: null,
            summarizeDecisions,
            startLocalPatchedUpdate,
            relaunch,
          });
        } catch (error) {
          setPhase("error");
          setStatusMessage(`Local-patched update failed: ${String(error)}`);
          logError(`Local-patched update failed: ${String(error)}`);
        }
        return;
      }
      if (!update) return;
      setPhase("installing");
      setProgress(0);
      setError(null);
      const run = async (pending: Update): Promise<void> => {
        let total = 0;
        let downloaded = 0;
        const started = Date.now();
        logInfo(`Update ${pending.version}: download started`);
        await installUpdate(pending, (event) => {
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
            logInfo(`Update ${pending.version}: downloading ${mb(total)}`);
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            // Cap at 99 until Finished: the install + relaunch tail isn't download time.
            if (total > 0) setProgress(Math.min(99, Math.round((downloaded / total) * 100)));
          } else {
            setProgress(100);
            // Recorded before installing: on Windows the installer quits this app.
            recordPendingUpdate(storageOrNull(), pending.version);
            const secs = ((Date.now() - started) / 1000).toFixed(1);
            logInfo(
              `Update ${pending.version}: downloaded ${mb(downloaded)} in ${secs}s, running installer`,
            );
          }
        });
      };
      try {
        try {
          await run(update);
        } catch (e) {
          if (!isBlockedInstallError(String(e))) throw e;
          // A locked or quarantined download can pass on a fresh copy.
          logError(`Update install blocked, retrying once: ${String(e)}`);
          const fresh = await check();
          if (!fresh?.available) throw e;
          setUpdate(fresh);
          setProgress(0);
          await run(fresh);
        }
        logInfo("Update installed, relaunching");
        await relaunch();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const shown = isBlockedInstallError(message) ? BLOCKED_INSTALL_MESSAGE : message;
        setPhase("error");
        setProgress(null);
        setStatusMessage(`Update install failed: ${shown}`);
        setError(shown);
        logError(`Update install failed: ${message}`);
      }
    },
    [update],
  );

  const version = update?.version ?? fakeVersion;
  const installLabel = useMemo(() => {
    if (appBuildInfo.localPatched && phase === "installing") return "Building patched installer…";
    if (appBuildInfo.localPatched && phase === "completed") return "Patched installer built";
    if (appBuildInfo.localPatched && phase === "error") return "Local update failed";
    if (appBuildInfo.localPatched) {
      return version ? `Update v${version} (local fixes)` : "Update (local fixes)";
    }
    if (phase === "installing") return "Installing…";
    // A failed official install must say so (the home key adds "Retry").
    if (phase === "error") return "Update failed";
    return version ? `Update to ${version}` : "Update";
  }, [phase, version]);
  const installTitle = appBuildInfo.localPatched
    ? `Runs ${LOCAL_UPDATE_COMMAND} and builds a patched installer without installing the official binary.`
    : version
      ? `Update to ${version} — installs and restarts the app`
      : "Install update and restart the app";

  return {
    update,
    version: update?.version ?? unapplied ?? fakeVersion,
    phase,
    progress,
    localPatched: appBuildInfo.localPatched,
    installLabel,
    installTitle,
    installCommand: appBuildInfo.localPatched ? LOCAL_UPDATE_COMMAND : null,
    statusMessage,
    progressLines,
    installerPath,
    error,
    install,
    checkNow,
  };
}
