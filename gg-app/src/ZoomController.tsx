import { useEffect, useRef, useState } from "react";

// Per-app UI zoom. Cmd/Ctrl + "+" / "-" scales the whole webview text up/down
// in 5% steps; Cmd/Ctrl + "0" resets to the screen's default (100%, or a little
// larger on big monitors, see screenZoom). A centered overlay flashes the
// current level on each change, then fades out.
//
// Cmd is used on macOS, Ctrl on Windows/Linux (we accept either modifier).
//
// Why CSS `zoom` on <html> (not Tauri's webview.setZoom): it's instant, needs
// no IPC/permissions, and lets us own the keybindings + visual feedback. The
// `zoom` property is supported by all three Tauri webviews — WKWebView (macOS),
// WebView2/Chromium (Windows), and WebKitGTK (Linux).
//
// Storage is shared across all windows (same tauri:// origin), so a level set in
// one window persists and new windows inherit it. A `storage` listener also
// live-syncs the change into already-open windows.

// Only a level the user picked is saved. The old key was rewritten with 1 on
// every launch, so there a 1 means "never picked" and only other levels carry over.
const STORAGE_KEY = "gg-app:zoom-choice";
const LEGACY_KEY = "gg-app:zoom";
// Screens this wide (in CSS px, so after Windows scaling) render the app's
// sizes physically small: 2560x1440 at 100% scaling starts at 115%.
const BIG_SCREEN_WIDTH = 2400;
const BIG_SCREEN_ZOOM = 1.15;
const STEP = 0.05; // 5% increments
const MIN = 0.5; // 50%
const MAX = 2.0; // 200%
const OVERLAY_MS = 900; // how long the level overlay stays before fading

function clamp(z: number): number {
  return Math.min(MAX, Math.max(MIN, Math.round(z / STEP) * STEP));
}

export function screenZoom(screenWidth: number): number {
  return screenWidth >= BIG_SCREEN_WIDTH ? BIG_SCREEN_ZOOM : 1;
}

function defaultZoom(): number {
  return screenZoom(window.screen?.width ?? 0);
}

function savedZoom(key: string): number | null {
  const raw = localStorage.getItem(key);
  if (raw == null) return null;
  const z = Number(raw);
  return Number.isFinite(z) && z > 0 ? clamp(z) : null;
}

export function loadZoom(): number {
  const choice = savedZoom(STORAGE_KEY);
  if (choice != null) return choice;
  const legacy = savedZoom(LEGACY_KEY);
  return legacy != null && legacy !== 1 ? legacy : defaultZoom();
}

function applyZoom(z: number): void {
  // `zoom` isn't in the typed CSSStyleDeclaration; set it via the property.
  document.documentElement.style.setProperty("zoom", String(z));
}

export function ZoomController(): React.ReactElement | null {
  const [zoom, setZoom] = useState<number>(loadZoom);
  // Bumped on every change to (re)trigger the overlay; null hides it initially.
  const [flash, setFlash] = useState<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    applyZoom(zoom);
  }, [zoom]);

  // Keep other open windows in sync when one of them changes the shared level.
  useEffect(() => {
    const onStorage = (e: StorageEvent): void => {
      if (e.key !== STORAGE_KEY) return;
      setZoom(loadZoom());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Hotkeys: Cmd/Ctrl + ( = / + ) zoom in, ( - / _ ) zoom out, ( 0 ) reset.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key;
      let next: number;
      if (k === "=" || k === "+") next = clamp(zoom + STEP);
      else if (k === "-" || k === "_") next = clamp(zoom - STEP);
      else if (k === "0") next = defaultZoom();
      else return;
      e.preventDefault();
      if (k === "0") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, String(next));
      localStorage.removeItem(LEGACY_KEY);
      setZoom(next);
      setFlash((n) => (n ?? 0) + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  // Auto-hide the overlay a beat after the last change.
  useEffect(() => {
    if (flash == null) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setFlash(null), OVERLAY_MS);
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [flash]);

  if (flash == null) return null;

  // The container fills the (zoomed) viewport and flex-centers the card. The
  // card counter-scales the page zoom so it reports the level at a constant
  // on-screen size — applied to the card (not the container) so centering holds
  // at every level.
  return (
    <div className="zoom-overlay" aria-hidden>
      <div key={flash} className="zoom-overlay-card" role="status" style={{ zoom: 1 / zoom }}>
        <span className="zoom-overlay-pct">{Math.round(zoom * 100)}%</span>
        <span className="zoom-overlay-label">Zoom</span>
      </div>
    </div>
  );
}
