//! Window building, window commands, tiling/reading order, and Windows minimize cascade.

use crate::*;

/// Windows-only: per-window last-known minimized state. Used to detect the
/// minimized→restored edge in `Resized` events (on Windows, minimize fires
/// `Resized(0,0)` / `is_minimized()==true`, restore fires `Resized(real)` /
/// `is_minimized()==false`) so that restoring ONE window brings all its
/// siblings back too — matching the macOS dock-reopen behavior. On macOS the
/// OS already restores every window from a single dock click, so the whole
/// `Resized` arm is compiled out there and this state is never populated.
#[cfg(target_os = "windows")]
#[derive(Default)]
pub(crate) struct MinimizeState(pub(crate) Mutex<HashMap<String, bool>>);

/// Windows-only: on the minimized→restored edge of one window, un-minimize
/// every sibling so a single taskbar click brings the whole workspace back
/// (like macOS). Ordinary resizes/drags are ignored — only a true
/// minimized→restored transition triggers the cascade. We pre-mark every
/// window as restored before calling `unminimize()`, so the `Resized` events
/// those calls generate don't re-cascade. No `set_focus()` — un-minimizing
/// siblings must not steal focus from the window the user actually clicked.
#[cfg(target_os = "windows")]
pub(crate) fn restore_sibling_windows(window: &tauri::Window) {
    let app = window.app_handle();
    let label = window.label().to_string();
    let cur = window.is_minimized().unwrap_or(false);
    let state: State<MinimizeState> = app.state();
    // Act only on an actual minimized (prev) → restored (cur == false) edge.
    let cascade = {
        let mut map = state.0.lock_or_recover();
        let prev = map.get(&label).copied().unwrap_or(false);
        map.insert(label.clone(), cur);
        prev && !cur
    };
    if !cascade {
        return;
    }
    // Collect siblings AND pre-mark every window restored, holding the lock only
    // briefly — never across a window call. `unminimize()` on Windows can
    // synchronously re-enter this handler (ShowWindow dispatches WM_SIZE), so a
    // lock held across it would deadlock the (non-reentrant) mutex. Pre-marking
    // makes any such re-entrant call read prev == false and skip the cascade.
    let siblings: Vec<WebviewWindow> = {
        let mut map = state.0.lock_or_recover();
        let mut out = Vec::new();
        for (sib_label, win) in app
            .webview_windows()
            .into_iter()
            .filter(|(l, _)| is_workspace_window(l))
        {
            map.insert(sib_label.clone(), false);
            if sib_label != label {
                out.push(win);
            }
        }
        out
    };
    for win in siblings {
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
    }
}

/// Per-OS window chrome decision. macOS uses the Overlay title bar (webview
/// draws under the traffic lights); every other OS keeps native decorations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowChrome {
    MacOverlay,
    Native,
}

/// Compile-time chrome selection: Overlay only on macOS, native elsewhere.
pub(crate) fn window_chrome() -> WindowChrome {
    if cfg!(target_os = "macos") {
        WindowChrome::MacOverlay
    } else {
        WindowChrome::Native
    }
}

/// Apply the macOS Overlay title bar + hidden title to a window builder. Kept
/// behind `#[cfg(target_os = "macos")]` because `TitleBarStyle::Overlay` and
/// `hidden_title` are macOS-only builder methods.
#[cfg(target_os = "macos")]
pub(crate) fn apply_mac_overlay<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // On the title row's centre line (App.css --title-row: 50px), level
        // with the sidebar toggle and the panel's title.
        .traffic_light_position(tauri::LogicalPosition::new(
            TRAFFIC_LIGHT_X,
            TRAFFIC_LIGHT_Y,
        ))
}

/// The traffic lights' inset: x to the close button's left edge; y puts
/// their centre level with the sidebar toggle's (measured: AppKit centres
/// them about 2.25px above the inset).
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_X: f64 = 18.0;
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_Y: f64 = 27.0;

/// No-op on non-macOS: native chrome is the default, nothing to apply.
#[cfg(not(target_os = "macos"))]
pub(crate) fn apply_mac_overlay<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
}

/// Build an app window with the standard chrome. On macOS this includes the
/// Overlay title bar + `hidden_title(true)` so the native title text never
/// shows — the in-app `chat-head-title` is the ONLY title. Building via the
/// builder (rather than the config + a runtime patch) is the only way to hide
/// the native title, since there's no runtime `set_hidden_title` setter.
pub(crate) fn exact_fixture_opt_in(enabled: bool, value: Option<&str>) -> bool {
    enabled && value == Some("1")
}

pub(crate) fn phase25_dev_fixture_enabled() -> bool {
    exact_fixture_opt_in(
        cfg!(debug_assertions),
        std::env::var("GG_PHASE25_DEV_FIXTURE_SKIP_ORPHAN_SWEEP")
            .ok()
            .as_deref(),
    )
}

pub(crate) fn dev_smoke_window_minimized(
    enabled: bool,
    value: Option<&str>,
) -> Result<bool, String> {
    if !enabled {
        return Ok(false);
    }
    match value {
        Some("minimized") => Ok(true),
        Some("visible") => Ok(false),
        _ => Err("GG_APP_DEV_SMOKE_WINDOW must be 'minimized' or 'visible'".into()),
    }
}

pub(crate) fn phase25_dev_smoke_window_minimized() -> Result<bool, String> {
    dev_smoke_window_minimized(
        cfg!(all(debug_assertions, target_os = "windows")) && phase25_dev_fixture_enabled(),
        std::env::var("GG_APP_DEV_SMOKE_WINDOW").ok().as_deref(),
    )
}

pub(crate) fn apply_dev_smoke_window_state(window: &WebviewWindow) -> Result<(), String> {
    if phase25_dev_smoke_window_minimized()? {
        window.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(all(debug_assertions, target_os = "macos"))]
pub(crate) fn phase26_macos_smoke_enabled() -> bool {
    exact_fixture_opt_in(
        cfg!(all(debug_assertions, target_os = "macos")),
        std::env::var("GG_PHASE26_MACOS_SMOKE").ok().as_deref(),
    )
}

// Every WebView sharing the isolated developer profile must use identical
// browser arguments. A different environment makes WebView2 reject the second
// window with 0x8007139F. Normal release windows receive no debugging arguments.
#[cfg(target_os = "windows")]
pub(crate) fn smoke_browser_args() -> Result<Option<String>, String> {
    if !cfg!(feature = "native-smoke") && !phase25_dev_fixture_enabled() {
        return Ok(None);
    }
    let port_variable = if cfg!(feature = "native-smoke") {
        "GG_APP_NATIVE_SMOKE_CDP_PORT"
    } else {
        "GG_PHASE25_DEV_FIXTURE_CDP_PORT"
    };
    let cdp_port = std::env::var(port_variable)
        .map_err(|_| format!("{port_variable} is required"))?
        .parse::<u16>()
        .map_err(|_| format!("{port_variable} must be a TCP port"))?;
    Ok(Some(format!("--remote-debugging-port={cdp_port}")))
}

/// How a newly built app window becomes visible.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowReveal {
    /// Shown by this builder once its page has loaded (see `window_theme`).
    WhenLoaded,
    /// Like `WhenLoaded`, but the caller applies the dev-smoke minimized state
    /// itself — after positioning, since Windows may ignore geometry changes on
    /// an already-minimized window and restore it at the default rectangle.
    WhenLoadedCallerMinimizes,
    /// Left hidden; the caller shows it when its own startup completes.
    Hidden,
}

pub(crate) fn build_app_window_with_visibility(
    app: &tauri::AppHandle,
    label: &str,
    reveal_mode: WindowReveal,
) -> Result<WebviewWindow, String> {
    build_startup_window(app, label, reveal_mode, false)
}

pub(crate) fn needs_onboarding(
    label: &str,
    restoring: bool,
    configured: impl FnOnce() -> bool,
) -> bool {
    label == "main" && !restoring && !configured()
}

const WORKSPACE_SIZE: (f64, f64) = (1280.0, 820.0);

pub(crate) fn build_startup_window(
    app: &tauri::AppHandle,
    label: &str,
    reveal_mode: WindowReveal,
    setup: bool,
) -> Result<WebviewWindow, String> {
    let (url, (width, height)) = if setup {
        ("index.html?onboarding=1", (680.0, 540.0))
    } else {
        ("index.html", WORKSPACE_SIZE)
    };
    let wants_reveal = matches!(
        reveal_mode,
        WindowReveal::WhenLoaded | WindowReveal::WhenLoadedCallerMinimizes
    );
    let minimize_on_launch = wants_reveal && phase25_dev_smoke_window_minimized()?;
    // Paint the saved theme's background and chrome BEFORE the first frame, so
    // opening a window never flashes the other theme while the page loads.
    let theme = window_theme::read_hint(&agent_data_root(&app.config().identifier));
    // A window that should appear stays hidden until its first page load, hiding
    // WebView2's pre-background frame. Smoke windows that start minimized are shown
    // (then minimized) immediately, as before.
    let visible = wants_reveal && minimize_on_launch;
    let reveal = (wants_reveal && !minimize_on_launch).then(window_theme::RevealOnce::default);
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("Supah Coder")
        .inner_size(width, height)
        .min_inner_size(480.0, 360.0)
        .background_color(theme.background())
        .theme(Some(theme.tauri_theme()))
        .visible(visible);
    if let Some(reveal) = reveal.clone() {
        builder = builder.on_page_load(move |window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                reveal.reveal(&window);
            }
        });
    }
    #[cfg(target_os = "windows")]
    if let Some(browser_args) = smoke_browser_args()? {
        builder = builder.additional_browser_args(&browser_args);
    }
    if setup {
        builder = builder.center();
    }
    // Windows needs HTML5 drop enabled for the existing browser attachment path.
    // macOS keeps Tauri's native handler so folder drops include absolute paths.
    #[cfg(target_os = "windows")]
    {
        builder = builder.disable_drag_drop_handler();
    }
    if matches!(window_chrome(), WindowChrome::MacOverlay) {
        builder = apply_mac_overlay(builder);
    }
    builder = apply_mac_glass(builder);
    let window = builder.build().map_err(|e| e.to_string())?;
    if minimize_on_launch && reveal_mode == WindowReveal::WhenLoaded {
        apply_dev_smoke_window_state(&window)?;
    }
    if let Some(reveal) = reveal {
        let fallback_window = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(window_theme::REVEAL_FALLBACK).await;
            reveal.reveal(&fallback_window);
        });
    }
    Ok(window)
}

/// macOS: the Studio's window is frosted glass. The window is transparent
/// with the system's under-window blur behind the webview, so the desktop
/// tints the see-through panels (App.css `--glass` / `--panel`) and a resize
/// never uncovers a flat strip. Inactive windows go flat, as macOS's own do.
#[cfg(target_os = "macos")]
pub(crate) fn apply_mac_glass<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    builder
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .effects(
            EffectsBuilder::new()
                .effect(Effect::UnderWindowBackground)
                .state(EffectState::FollowsWindowActiveState)
                .build(),
        )
}

/// Elsewhere the window stays opaque with the saved theme's background
/// (`WindowTheme::background()`); the CSS resolves the glass.
#[cfg(not(target_os = "macos"))]
pub(crate) fn apply_mac_glass<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
}

#[cfg(any(target_os = "macos", windows))]
pub(crate) fn build_app_window(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<WebviewWindow, String> {
    build_app_window_with_visibility(app, label, WindowReveal::WhenLoaded)
}

#[derive(Debug, PartialEq, Eq)]
enum Reveal {
    Show {
        focus: bool,
    },
    #[cfg(target_os = "macos")]
    FadeIn,
}

// Local Fork: workspace windows reveal through `window_theme::RevealOnce`; only
// upstream's onboarding handoff (`finish_onboarding`) still parks a reveal here.
#[derive(Default)]
pub(crate) struct PendingReveals(Mutex<HashMap<String, Reveal>>);

/// How long a window hidden for the onboarding handoff waits before it shows anyway.
const REVEAL_FALLBACK: std::time::Duration = std::time::Duration::from_millis(1500);

fn take_pending(map: &mut HashMap<String, Reveal>, label: &str) -> Option<Reveal> {
    map.remove(label)
}

pub(crate) fn build_hidden_app_window(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<WebviewWindow, String> {
    build_app_window_with_visibility(app, label, WindowReveal::Hidden)
}

fn schedule_reveal_fallback(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(REVEAL_FALLBACK).await;
        show_pending(&app, &label);
    });
}

/// Show a pending window (once), focusing it if it was opened to be used now.
fn show_pending(app: &tauri::AppHandle, label: &str) {
    let pending = take_pending(
        &mut app.state::<PendingReveals>().0.lock_or_recover(),
        label,
    );
    let Some(action) = pending else { return };
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    match action {
        Reveal::Show { focus } => {
            let _ = win.show();
            if focus {
                let _ = win.set_focus();
            }
        }
        #[cfg(target_os = "macos")]
        Reveal::FadeIn => {
            let _ = fade_window(&win, 1.0, 0.22);
        }
    }
}

/// Called by a workspace page once its first frame is committed: show its
/// window if it was built hidden. A no-op for windows already showing.
#[tauri::command]
pub(crate) fn reveal_window(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    show_pending(&app, window.label());
}

// Fade the entire NSWindow, including the glass, shadow and traffic lights.
#[cfg(target_os = "macos")]
fn fade_window(
    window: &WebviewWindow,
    opacity: f64,
    duration: f64,
) -> Result<tauri::async_runtime::Receiver<()>, String> {
    use objc2::{class, msg_send, runtime::AnyObject};
    let (done, rx) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(ptr) = target.ns_window() else { return };
            let complete = block2::RcBlock::new(move || {
                let _ = done.try_send(());
            });
            // AppKit copies the completion block and runs it after the last frame.
            unsafe {
                let _: () = msg_send![class!(NSAnimationContext), beginGrouping];
                let context: *mut AnyObject = msg_send![class!(NSAnimationContext), currentContext];
                let _: () = msg_send![context, setDuration: duration];
                let _: () = msg_send![context, setCompletionHandler: &*complete];
                let animator: *mut AnyObject = msg_send![ptr.cast::<AnyObject>(), animator];
                let _: () = msg_send![animator, setAlphaValue: opacity];
                let _: () = msg_send![class!(NSAnimationContext), endGrouping];
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(rx)
}

// Keep the centre where the user put it, clamping only at the work area's edges.
fn fit_axis(
    origin: i32,
    available: u32,
    pos: i32,
    outer: u32,
    inner: u32,
    desired: f64,
) -> (i32, u32) {
    let room = available.saturating_sub(outer.saturating_sub(inner));
    let size = (desired.round() as u32).min(room);
    let centered = pos + (inner as i32 - size as i32) / 2;
    (centered.clamp(origin, origin + (room - size) as i32), size)
}

#[tauri::command]
pub(crate) async fn finish_onboarding(
    window: WebviewWindow,
    reduced_motion: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the first window can finish setup".into());
    }
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("No display")?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let outer = window.outer_size().map_err(|e| e.to_string())?;
    let inner = window.inner_size().map_err(|e| e.to_string())?;
    let (x, width) = fit_axis(
        area.position.x,
        area.size.width,
        pos.x,
        outer.width,
        inner.width,
        WORKSPACE_SIZE.0 * scale,
    );
    let (y, height) = fit_axis(
        area.position.y,
        area.size.height,
        pos.y,
        outer.height,
        inner.height,
        WORKSPACE_SIZE.1 * scale,
    );
    if !reduced_motion {
        #[cfg(target_os = "macos")]
        let reveal = {
            let mut faded = fade_window(&window, 0.0, 0.16)?;
            if !matches!(
                tokio::time::timeout(REVEAL_FALLBACK, faded.recv()).await,
                Ok(Some(()))
            ) {
                let _ = fade_window(&window, 1.0, 0.0);
                return Err("Setup fade interrupted".into());
            }
            Reveal::FadeIn
        };
        #[cfg(not(target_os = "macos"))]
        let reveal = {
            window.hide().map_err(|e| e.to_string())?;
            Reveal::Show { focus: true }
        };
        // Arm recovery before either setter can fail. Home consumes this on commit.
        window
            .state::<PendingReveals>()
            .0
            .lock_or_recover()
            .insert(window.label().into(), reveal);
        schedule_reveal_fallback(&window);
    }
    window
        .set_size(tauri::PhysicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

/// Open enough new project windows to reach `count` total (each with its own
/// agent sidecar at the default cwd), then tile the first `count` windows across
/// the work area like macOS fill&arrange. Project selection per window happens
/// in-app via the picker; windows open immediately.
///
/// MUST be `async`: on Windows, `WebviewWindowBuilder::build()` deadlocks when
/// called from a SYNCHRONOUS command (WebView2 runs window creation on the
/// event loop the sync command is blocking). The symptom was a blank,
/// unresponsive, uncloseable window. An async command runs off that thread, so
/// creation completes normally. See the docs.rs WebviewWindowBuilder "Known
/// issues" note.
#[tauri::command]
pub(crate) async fn setup_windows(app: tauri::AppHandle, count: usize) -> Result<(), String> {
    let existing = workspace_window_count(&app);
    let to_create = count.saturating_sub(existing);
    // Local Fork: each window shows itself once its page loads (window_theme);
    // only the last one takes focus.
    for i in 0..to_create {
        let label = next_window_label(&app);
        let win = build_app_window(&app, &label)?;
        if i + 1 == to_create {
            let _ = win.set_focus();
        }
        start_window_session(
            app.clone(),
            label,
            WorkspaceMode::Code,
            ChatAgent::General,
            default_cwd(),
            None,
        );
    }
    arrange_windows(&app, count);
    broadcast_window_order(&app);
    Ok(())
}

/// Open a single new project window with its own agent sidecar (default cwd) and
/// focus it. Unlike `setup_windows`, this never re-tiles existing windows — it's
/// the Cmd/Ctrl+N "new window" shortcut. Project selection happens per-window.
///
/// `async` for the same reason as `setup_windows`: a synchronous window-building
/// command deadlocks WebView2 on Windows.
#[tauri::command]
pub(crate) async fn new_window(app: tauri::AppHandle) -> Result<(), String> {
    let label = next_window_label(&app);
    let win = build_app_window(&app, &label)?;
    let _ = win.set_focus();
    start_window_session(
        app.clone(),
        label,
        WorkspaceMode::Code,
        ChatAgent::General,
        default_cwd(),
        None,
    );
    broadcast_window_order(&app);
    Ok(())
}

/// Open a session in a NEW window: a sidebar click while this window's agent
/// is working, so the running agent is never replaced. Mirrors workspace
/// restore: the target is registered before the webview exists, so it opens
/// straight into the session instead of Home.
///
/// `async` for the same WebView2 reason as `new_window`.
#[tauri::command]
pub(crate) async fn open_session_window(
    app: tauri::AppHandle,
    mode: WorkspaceMode,
    chat_agent: ChatAgent,
    cwd: String,
    session_path: Option<String>,
) -> Result<(), String> {
    if !std::path::Path::new(&cwd).is_dir() {
        return Err("that project folder no longer exists".into());
    }
    let label = next_window_label(&app);
    register_restore_target(
        &mut app.state::<RestoreTargets>().map.lock_or_recover(),
        label.clone(),
        RestoreEntry {
            mode,
            chat_agent,
            cwd: cwd.clone(),
            session_path: session_path.clone(),
        },
    );
    match build_app_window(&app, &label) {
        Ok(win) => {
            let _ = win.set_focus();
        }
        Err(error) => {
            remove_restore_target(
                &mut app.state::<RestoreTargets>().map.lock_or_recover(),
                &label,
            );
            return Err(error);
        }
    }
    start_window_session(
        app.clone(),
        label,
        mode,
        chat_agent,
        PathBuf::from(cwd),
        session_path,
    );
    broadcast_window_order(&app);
    Ok(())
}

/// The "What's new" modal lives in its OWN dedicated window so it appears EXACTLY
/// once (the main webview decides; see WhatsNewTrigger) and centers on the user's
/// SCREEN rather than inside whichever tiled project window happens to be open.
/// Reuses `index.html` with a `?whatsnew=1` flag — main.tsx renders only the
/// modal for that flag, so no second Vite entry / build-config change is needed.
/// Borderless + centered + always-on-top + off the taskbar so it reads as a
/// transient OS dialog. The window closes itself from the webview
/// (`getCurrentWebviewWindow().close()`); re-invoking just refocuses an open one.
///
/// `async` for the same WebView2 reason as `setup_windows`/`new_window`.
#[tauri::command]
pub(crate) async fn open_whatsnew_window(
    app: tauri::AppHandle,
    mode: Option<String>,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(WHATSNEW_LABEL) {
        let _ = win.set_focus();
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(
        &app,
        WHATSNEW_LABEL,
        WebviewUrl::App(whatsnew_url(mode.as_deref()).into()),
    )
    .title("What's new")
    .inner_size(600.0, 640.0)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    // Built hidden: the page reveals it once its first frame has painted, so
    // the user never sees an empty or half-styled window.
    .visible(false);
    #[cfg(target_os = "windows")]
    let builder = match smoke_browser_args()? {
        Some(browser_args) => builder.additional_browser_args(&browser_args),
        None => builder,
    };
    builder.build().map_err(|e| e.to_string())?;
    // Fail closed: a page that never loads must not leave a hidden window
    // around (it would swallow the next "What's new" click as a refocus).
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(WHATSNEW_REVEAL_TIMEOUT).await;
        if let Some(win) = app2.get_webview_window(WHATSNEW_LABEL) {
            if !win.is_visible().unwrap_or(true) {
                log::warn!("What's new window never revealed itself; closing it");
                let _ = win.close();
            }
        }
    });
    Ok(())
}

const WHATSNEW_LABEL: &str = "whatsnew";

/// How long the page gets to paint and call `reveal_whatsnew_window`.
const WHATSNEW_REVEAL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

/// Called by the What's-new page once its first frame is painted: show the
/// (so far hidden) window and focus it. Only that window may reveal itself.
#[tauri::command]
pub(crate) fn reveal_whatsnew_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != WHATSNEW_LABEL {
        return Err("only the What's new window can reveal itself".into());
    }
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    Ok(())
}

/// The What's-new page URL. Only the two known moods reach the webview; an
/// unknown value falls back to calm rather than being passed through.
fn whatsnew_url(mode: Option<&str>) -> &'static str {
    match mode {
        Some("hype") => "index.html?whatsnew=1&mode=hype",
        _ => "index.html?whatsnew=1&mode=calm",
    }
}

/// Cycle keyboard focus by `offset` (±1) through windows in reading order,
/// wrapping around. No-op when ≤1 window is open. Forward = +1, backward = -1
/// (Shift held). Bound to Cmd/Ctrl + Backquote (±Shift).
#[tauri::command]
pub(crate) fn focus_window_by_offset(app: tauri::AppHandle, offset: i32) -> Result<(), String> {
    let order = compute_window_order(&app);
    if order.len() <= 1 {
        return Ok(());
    }
    let cur = app
        .state::<FocusedWindow>()
        .0
        .lock_or_recover()
        .clone()
        .and_then(|f| order.iter().position(|l| l == &f))
        .unwrap_or(0) as i32;
    let len = order.len() as i32;
    // Wrap-safe modulo for negative offsets (backward cycling).
    let next = ((cur + offset) % len + len) % len;
    if let Some(label) = order.get(next as usize) {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.set_focus();
        }
    }
    Ok(())
}

/// Re-tile EVERY currently open window into a clean grid (no create/destroy),
/// then broadcast the new order. Works for any count (3, 5, 7, 9, 12, …).
///
/// Applies the rects in a STAGGERED async loop (~30ms between windows). On macOS
/// `set_size`/`set_position` dispatch to the main thread asynchronously, and
/// firing all of them in a tight loop lets the window server coalesce the later
/// dispatches — so the trailing windows would move but keep their old size.
/// Staggering lets each window's size+position fully commit before the next's
/// hits the main-thread queue.
#[tauri::command]
pub(crate) async fn arrange_all(app: tauri::AppHandle) -> Result<(), String> {
    let count = workspace_window_count(&app);
    let tiles = sorted_windows(&app, count);
    let rects = if tiles.is_empty() {
        Vec::new()
    } else {
        let Some(monitor) = tiles[0].primary_monitor().ok().flatten() else {
            broadcast_window_order(&app);
            return Ok(());
        };
        let area = monitor.work_area();
        tile_rects(
            count,
            area.position.x,
            area.position.y,
            area.size.width as i32,
            area.size.height as i32,
        )
    };
    for (win, rect) in tiles.iter().zip(rects.iter()) {
        apply_tile(win, *rect);
        // Let the main thread commit this window before queuing the next.
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    broadcast_window_order(&app);
    Ok(())
}

pub(crate) async fn settle_pane_selection(
    pane_id: &str,
    generation: u64,
    completion: PaneStartupCompletion,
) -> Result<u64, String> {
    completion.await.map_err(|_| {
        format!("pane '{pane_id}' generation {generation} startup ended without settlement")
    })??;
    Ok(generation)
}

/// Re-point THIS window's agent at a chosen project: dispose its current daemon
/// session and start a fresh one at `cwd`, optionally resuming `session_path`.
/// Returns only after that exact pane generation is ready; startup failures and
/// concurrent replacement reject the command.
#[tauri::command]
pub(crate) async fn select_project(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    pane_id: String,
    mode: WorkspaceMode,
    chat_agent: ChatAgent,
    cwd: String,
    session_path: Option<String>,
    expected_generation: Option<u64>,
) -> Result<u64, String> {
    validate_pane_id(&pane_id)?;
    let label = webview.label().to_string();
    let old = {
        let windows: State<Windows> = app.state();
        let mut registry = windows.map.lock_or_recover();
        if pane_id != PRIMARY_PANE_ID && expected_generation.is_none() {
            return Err(format!(
                "pane '{pane_id}' replacement requires its generation"
            ));
        }
        dispose_pane_target(&mut registry, &label, &pane_id, true, expected_generation)?
    };
    // Let go of the old session off-thread. One still working keeps running in
    // the background, so switching a pane never stops a run.
    if let (Some(port), Some(id)) = (port_for(&webview), old.session_id) {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = daemon_release_session(&app2, port, &id, true).await {
                log::warn!("failed to release switched-away session: {error}");
            }
        });
    }
    let (generation, completion) = start_pane_session(
        app.clone(),
        label.clone(),
        pane_id.clone(),
        mode,
        chat_agent,
        PathBuf::from(&cwd),
        session_path.clone(),
    );
    let registered_primary_target = {
        let targets: State<RestoreTargets> = app.state();
        let mut targets = targets.map.lock_or_recover();
        register_selected_primary_restore_target(
            &mut targets,
            &label,
            &pane_id,
            mode,
            chat_agent,
            &cwd,
            session_path.as_deref(),
        )
    };
    if registered_primary_target {
        snapshot_workspace(&app);
    }
    settle_pane_selection(&pane_id, generation, completion).await
}

/// Allocate a unique `project-N` window label.
pub(crate) fn next_window_label(app: &tauri::AppHandle) -> String {
    let mut n = 1;
    loop {
        let label = format!("project-{n}");
        if app.get_webview_window(&label).is_none() {
            return label;
        }
        n += 1;
    }
}

/// Pure: the tile rects `(x, y, width, height)` for `count` windows arranged in
/// a generalized grid (`cols = ceil(sqrt(N))`) filling the work area `(ox, oy, w, h)`,
/// in order (row-major: left→right within a row, top→bottom across rows).
pub(crate) fn tile_rects(
    count: usize,
    ox: i32,
    oy: i32,
    w: i32,
    h: i32,
) -> Vec<(i32, i32, u32, u32)> {
    if count == 0 {
        return Vec::new();
    }
    let cols = grid_cols(count);
    let rows: i32 = ((count as i32) + cols - 1) / cols;
    let cell_w = w / cols;
    let cell_h = h / rows;
    (0..count as i32)
        .map(|i| {
            let col = i % cols;
            let row = i / cols;
            (
                ox + col * cell_w,
                oy + row * cell_h,
                cell_w as u32,
                cell_h as u32,
            )
        })
        .collect()
}

/// The first `count` open windows (main first, then project-N ascending). Returns
/// the live window handles in label order. `take`-limited by `count`.
pub(crate) fn sorted_windows(app: &tauri::AppHandle, count: usize) -> Vec<WebviewWindow> {
    let mut windows: Vec<WebviewWindow> = app
        .webview_windows()
        .into_values()
        .filter(|w| is_workspace_window(w.label()))
        .collect();
    // Deterministic order: main first, then project-N ascending.
    windows.sort_by_key(|w| label_rank(w.label()));
    windows.into_iter().take(count).collect()
}

/// Apply one tile rect to a window. Order matters on macOS: `set_size` and
/// `set_position` both dispatch to the main thread asynchronously (tao's
/// `set_content_size_async` / `set_frame_top_left_point_async`), and
/// `setFrameTopLeftPoint` anchors against the window's CURRENT frame size — so
/// resize FIRST (establish correct dimensions), then move to the cell origin.
pub(crate) fn apply_tile(win: &WebviewWindow, rect: (i32, i32, u32, u32)) {
    let (x, y, w, h) = rect;
    let _ = win.set_size(tauri::PhysicalSize::new(w, h));
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
}

/// Tile the first `count` windows into a grid filling the primary work area.
/// Synchronous (applies all rects immediately) — used at window-creation time
/// (`setup_windows` / restore), where the OS commits each before the next shows.
pub(crate) fn arrange_windows(app: &tauri::AppHandle, count: usize) {
    let tiles = sorted_windows(app, count);
    if tiles.is_empty() {
        return;
    }
    let Some(monitor) = tiles[0].primary_monitor().ok().flatten() else {
        return;
    };
    let area = monitor.work_area();
    let rects = tile_rects(
        count,
        area.position.x,
        area.position.y,
        area.size.width as i32,
        area.size.height as i32,
    );
    for (win, rect) in tiles.iter().zip(rects.iter()) {
        apply_tile(win, *rect);
    }
}

/// True for real workspace windows (`main`, `project-N`). Transient chrome —
/// the `whatsnew` dialog — is excluded
/// from tiling, the focus cycle / reading order, the restore snapshot (those
/// never get a `Windows` map entry) and the "last window closed" logic.
pub(crate) fn is_workspace_window(label: &str) -> bool {
    label == "main" || label.starts_with("project-")
}

/// How many workspace windows are open (transient windows excluded).
pub(crate) fn workspace_window_count(app: &tauri::AppHandle) -> usize {
    app.webview_windows()
        .keys()
        .filter(|l| is_workspace_window(l))
        .count()
}

pub(crate) fn label_rank(label: &str) -> (u8, u32) {
    if label == "main" {
        (0, 0)
    } else if let Some(n) = label.strip_prefix("project-").and_then(|s| s.parse().ok()) {
        (1, n)
    } else {
        (2, 0)
    }
}

/// Pure: labels in reading order — rows top→bottom, left→right within a row.
/// Windows whose y differs by < `row_tolerance` from the row's anchor (first
/// member) are treated as the same row. `positions` is `(label, x, y)`.
pub(crate) fn reading_order(positions: &[(String, i32, i32)], row_tolerance: i32) -> Vec<String> {
    if positions.is_empty() {
        return Vec::new();
    }
    // Sort by y so we can walk top→bottom and group into rows.
    let mut sorted: Vec<&(String, i32, i32)> = positions.iter().collect();
    sorted.sort_by_key(|p| p.2);

    let mut rows: Vec<Vec<&(String, i32, i32)>> = Vec::new();
    for &p in &sorted {
        let need_new_row = match rows.last() {
            // Same row when the y gap to the row's anchor is within tolerance.
            Some(row) => (p.2 - row[0].2).abs() > row_tolerance,
            None => true,
        };
        if need_new_row {
            rows.push(vec![p]);
        } else {
            rows.last_mut().unwrap().push(p);
        }
    }

    // Within each row sort left→right by x, then collect labels in order.
    let mut out = Vec::with_capacity(positions.len());
    for mut row in rows {
        row.sort_by_key(|p| p.1);
        for p in row {
            out.push(p.0.clone());
        }
    }
    out
}

/// Pure: column count for a generalized grid tiling N windows.
/// cols = ceil(sqrt(N)) → 1→1, 2→2, 3→2, 4→2, 6→3, 9→3, 12→4.
pub(crate) fn grid_cols(count: usize) -> i32 {
    if count == 0 {
        return 1;
    }
    ((count as f64).sqrt().ceil() as i32).max(1)
}

/// Every open window's label, in reading order (rows top→bottom, left→right
/// within a row). Tolerance ≈ half the smallest window height so tiled same-row
/// windows group reliably while free-floating windows still get a stable order.
pub(crate) fn compute_window_order(app: &tauri::AppHandle) -> Vec<String> {
    let windows = app.webview_windows();
    let mut positions: Vec<(String, i32, i32)> = Vec::with_capacity(windows.len());
    let mut min_height: i32 = i32::MAX;
    for (label, win) in &windows {
        // Transient windows (whatsnew) are not in the focus cycle.
        if !is_workspace_window(label) {
            continue;
        }
        let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
            continue;
        };
        let h = size.height as i32;
        if h > 0 && h < min_height {
            min_height = h;
        }
        positions.push((label.clone(), pos.x, pos.y));
    }
    // Floor the tolerance so a single tiny window doesn't collapse rows together.
    let tolerance = (min_height / 2).max(40);
    reading_order(&positions, tolerance)
}

/// Broadcast the current reading order + focused label to every window so each
/// can derive its own position (e.g. "1/4") and whether it's the active window.
pub(crate) fn broadcast_window_order(app: &tauri::AppHandle) {
    let order = compute_window_order(app);
    let focused = app.state::<FocusedWindow>().0.lock_or_recover().clone();
    let payload = serde_json::json!({ "order": order, "focused": focused });
    for label in app
        .webview_windows()
        .keys()
        .filter(|l| is_workspace_window(l))
    {
        let _ = app.emit_to(
            EventTarget::webview_window(label.clone()),
            "window-order",
            payload.clone(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_reveal_is_taken_once() {
        let state = PendingReveals::default();
        let mut map = state.0.lock_or_recover();
        assert!(take_pending(&mut map, "main").is_none());
        map.insert("main".into(), Reveal::Show { focus: true });
        assert!(matches!(
            take_pending(&mut map, "main"),
            Some(Reveal::Show { focus: true })
        ));
        assert!(take_pending(&mut map, "main").is_none());
    }

    // Local Fork: every window label the app creates must match a capability
    // glob, or that window gets no IPC (copy windows once could not listen).
    #[test]
    fn every_app_window_label_has_a_capability() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let globs: Vec<&str> = capability["windows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        let matches = |label: &str| {
            globs.iter().any(|glob| match glob.strip_suffix('*') {
                Some(prefix) => label.starts_with(prefix),
                None => *glob == label,
            })
        };
        for label in [
            "main".to_string(),
            "project-1".to_string(),
            WHATSNEW_LABEL.to_string(),
            crate::commands::agent::copy_window_label("3f9c2a"),
        ] {
            assert!(matches(&label), "no capability covers window {label}");
        }
    }

    #[test]
    fn only_unconfigured_fresh_main_runs_setup() {
        assert!(needs_onboarding("main", false, || false));
        assert!(!needs_onboarding("main", false, || true));
        assert!(!needs_onboarding("main", true, || panic!(
            "restore read settings"
        )));
        assert!(!needs_onboarding("project-2", false, || panic!(
            "secondary read settings"
        )));
    }

    #[test]
    fn home_stays_anchored_to_setup_unless_clamped_by_the_display() {
        assert_eq!(
            fit_axis(-1800, 1800, -1230, 700, 680, 1280.0),
            (-1530, 1280)
        );
        assert_eq!(fit_axis(0, 1800, 85, 680, 680, 1280.0), (0, 1280));
        assert_eq!(fit_axis(0, 1800, 1100, 700, 680, 1280.0), (500, 1280));
        assert_eq!(fit_axis(30, 1440, 350, 588, 540, 1640.0), (30, 1392));
    }

    #[test]
    fn transient_windows_are_not_workspace_windows() {
        assert!(is_workspace_window("main"));
        assert!(is_workspace_window("project-3"));
        assert!(!is_workspace_window("whatsnew"));
    }

    #[test]
    fn whatsnew_url_only_passes_known_moods() {
        assert_eq!(
            whatsnew_url(Some("hype")),
            "index.html?whatsnew=1&mode=hype"
        );
        assert_eq!(
            whatsnew_url(Some("calm")),
            "index.html?whatsnew=1&mode=calm"
        );
        assert_eq!(
            whatsnew_url(Some("x&concept=1")),
            "index.html?whatsnew=1&mode=calm"
        );
        assert_eq!(whatsnew_url(None), "index.html?whatsnew=1&mode=calm");
    }

    #[test]
    fn dev_fixture_flags_require_debug_builds_and_exact_opt_in() {
        for value in [None, Some(""), Some("0"), Some("true")] {
            assert!(!exact_fixture_opt_in(true, value));
            assert!(!exact_fixture_opt_in(false, value));
        }
        assert!(exact_fixture_opt_in(true, Some("1")));
        assert!(!exact_fixture_opt_in(false, Some("1")));
    }

    #[test]
    fn release_builds_ignore_dev_fixture_environment_opt_in() {
        assert!(!exact_fixture_opt_in(false, Some("1")));
    }

    #[test]
    fn debug_dev_fixture_can_suppress_only_the_startup_sweep() {
        assert!(exact_fixture_opt_in(true, Some("1")));
    }

    #[test]
    fn windows_dev_smoke_window_mode_is_exact_and_fail_closed() {
        assert_eq!(
            dev_smoke_window_minimized(true, Some("minimized")),
            Ok(true)
        );
        assert_eq!(dev_smoke_window_minimized(true, Some("visible")), Ok(false));
        assert!(dev_smoke_window_minimized(true, None).is_err());
        assert!(dev_smoke_window_minimized(true, Some("MINIMIZED")).is_err());
        assert_eq!(
            dev_smoke_window_minimized(false, Some("minimized")),
            Ok(false)
        );
    }

    #[test]
    fn window_chrome_matches_target_os() {
        let got = window_chrome();
        if cfg!(target_os = "macos") {
            assert_eq!(got, WindowChrome::MacOverlay);
        } else {
            assert_eq!(got, WindowChrome::Native);
        }
    }

    // ── reading_order + grid_cols tests ───────────────────────────────────────

    /// Helper: build a (label, x, y) position tuple.
    fn pos(label: &str, x: i32, y: i32) -> (String, i32, i32) {
        (label.to_string(), x, y)
    }

    #[test]
    fn reading_order_empty_is_empty() {
        assert!(reading_order(&[], 50).is_empty());
    }

    #[test]
    fn reading_order_2x2_grid_is_reading_order() {
        // Four quadrants given out of order → TL, TR, BL, BR.
        let positions = vec![
            pos("br", 500, 400),
            pos("tl", 0, 0),
            pos("tr", 500, 0),
            pos("bl", 0, 400),
        ];
        let order = reading_order(&positions, 50);
        assert_eq!(order, vec!["tl", "tr", "bl", "br"]);
    }

    #[test]
    fn reading_order_single_row_left_to_right() {
        // Three same-row windows given out of order → left, center, right.
        let positions = vec![pos("c", 500, 0), pos("a", 0, 0), pos("b", 250, 0)];
        let order = reading_order(&positions, 50);
        assert_eq!(order, vec!["a", "b", "c"]);
    }

    #[test]
    fn reading_order_tolerance_groups_nearby_rows() {
        // Two windows whose y differs by 30 (< tolerance 50) → same row, x order.
        let positions = vec![pos("b", 500, 30), pos("a", 0, 0)];
        let order = reading_order(&positions, 50);
        assert_eq!(order, vec!["a", "b"]);
    }

    #[test]
    fn reading_order_large_gap_splits_rows() {
        // y gap of 400 (> tolerance 50) → separate rows.
        let positions = vec![pos("top", 500, 0), pos("bot", 0, 400)];
        let order = reading_order(&positions, 50);
        assert_eq!(order, vec!["top", "bot"]);
    }

    #[test]
    fn reading_order_three_rows() {
        // 3×2 grid (6 windows) → row1 L→R, row2 L→R, row3 L→R.
        let positions = vec![
            pos("c", 500, 0),
            pos("f", 500, 800),
            pos("a", 0, 0),
            pos("e", 0, 800),
            pos("d", 0, 400),
            pos("b", 500, 400),
        ];
        let order = reading_order(&positions, 50);
        assert_eq!(order, vec!["a", "c", "d", "b", "e", "f"]);
    }

    #[test]
    fn grid_cols_generalizes_any_count() {
        assert_eq!(grid_cols(0), 1); // guard against division-by-zero
        assert_eq!(grid_cols(1), 1);
        assert_eq!(grid_cols(2), 2);
        assert_eq!(grid_cols(3), 2);
        assert_eq!(grid_cols(4), 2);
        assert_eq!(grid_cols(5), 3);
        assert_eq!(grid_cols(6), 3);
        assert_eq!(grid_cols(7), 3);
        assert_eq!(grid_cols(8), 3);
        assert_eq!(grid_cols(9), 3);
        assert_eq!(grid_cols(12), 4);
    }

    #[test]
    fn tile_rects_fills_work_area_row_major() {
        // 1920×1080 work area, origin (0,0). 4 windows → 2×2.
        let rects = tile_rects(4, 0, 0, 1920, 1080);
        assert_eq!(rects.len(), 4);
        // Row 0: left & right halves.
        assert_eq!(rects[0], (0, 0, 960, 540));
        assert_eq!(rects[1], (960, 0, 960, 540));
        // Row 1: left & right halves.
        assert_eq!(rects[2], (0, 540, 960, 540));
        assert_eq!(rects[3], (960, 540, 960, 540));
    }

    #[test]
    fn tile_rects_five_is_three_cols_two_rows() {
        // 5 windows → cols=3, rows=2. The last two land in row 1 (col 0 & 1).
        let rects = tile_rects(5, 0, 0, 3000, 1000);
        assert_eq!(rects.len(), 5);
        let cell_w = 3000 / 3; // 1000
        let cell_h = 1000 / 2; // 500
                               // Indices 3 & 4 are the bottom row — they must be sized to the cell.
        assert_eq!(rects[3], (0, cell_h, cell_w as u32, cell_h as u32));
        assert_eq!(rects[4], (cell_w, cell_h, cell_w as u32, cell_h as u32));
    }

    #[test]
    fn a_pending_window_is_revealed_once() {
        let mut map = HashMap::new();
        map.insert("project-2".to_string(), Reveal::Show { focus: true });
        assert_eq!(
            take_pending(&mut map, "project-2"),
            Some(Reveal::Show { focus: true })
        );
        // The fallback timer, or a second call, finds nothing left to show.
        assert_eq!(take_pending(&mut map, "project-2"), None);
        assert_eq!(take_pending(&mut map, "main"), None);
    }

    #[test]
    fn tile_rects_empty_is_empty() {
        assert!(tile_rects(0, 0, 0, 1920, 1080).is_empty());
    }
}
