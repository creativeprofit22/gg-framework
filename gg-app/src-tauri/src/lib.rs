#[cfg(all(debug_assertions, target_os = "windows"))]
mod appearance_background_probe;
mod azure_connection;
#[path = "agent/notes.rs"]
mod notes_phase_deletion;
mod qwen_cloud_connection;
use qwen_cloud_connection::{
    qwen_cloud_connection_remove, qwen_cloud_connection_save, qwen_cloud_connection_status,
    qwen_cloud_connection_test,
};
mod auth;
mod close_guard;
mod commands;
mod daemon;
mod daemon_job;
mod decisions;
mod events;
mod identity;
mod local_patched_update;
#[cfg(target_os = "macos")]
mod macos_event_guard;
mod notifications;
mod paths;
mod process;
mod settings;
mod sidecar_runtime;
mod state;
mod tray;
mod update_cleanup;
mod window_drag;
mod window_sessions;
mod window_theme;
mod window_zoom;
mod windows;
use auth::*;
use commands::agent::*;
use commands::agent_admin::*;
use commands::local_update::*;
use commands::notes::*;
use daemon::*;
use events::*;
use identity::*;
use paths::*;
use process::*;
use settings::*;
use state::*;
use tray::*;
use windows::*;

use azure_connection::commands::{
    azure_connection_remove, azure_connection_save, azure_connection_status,
    AzureConnectionMutations,
};
#[cfg(test)]
use local_patched_update::local_patched_update_available;

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
#[cfg(any(test, not(target_os = "windows")))]
use std::time::SystemTime;
use unicode_normalization::UnicodeNormalization;

/// `Mutex::lock` that recovers from poisoning instead of panicking: a panic
/// on one thread while holding a lock must not take down every later caller.
pub(crate) trait LockExt<T> {
    fn lock_or_recover(&self) -> std::sync::MutexGuard<'_, T>;
}

impl<T> LockExt<T> for Mutex<T> {
    fn lock_or_recover(&self) -> std::sync::MutexGuard<'_, T> {
        self.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt as WindowsCommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hide_console(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

use base64::Engine as _;
use futures_util::StreamExt;
use tauri::{
    Emitter, EventTarget, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_notification::NotificationExt;

/// Install the process-wide rustls crypto provider before constructing an HTTP client.
///
/// reqwest 0.13 is compiled with `rustls-no-provider` (tauri-plugin-updater
/// asks for it, and cargo unifies features across the one shared build), and in
/// that mode `ClientBuilder::build()` PANICS rather than returning an error if
/// no provider has been installed. `unwrap_or_else` cannot catch that.
///
/// The updater installs `ring` lazily, but that may happen after another runtime
/// path or a test constructs a client. Centralizing provider setup here keeps every
/// client constructor safe; `ring` also matches the updater's provider.
fn install_rustls_provider() {
    // Fails only if a provider is already installed, which is the outcome we
    // want anyway — so the result is deliberately ignored.
    let _ = rustls::crypto::ring::default_provider().install_default();
}

pub(crate) fn http_client_builder() -> reqwest::ClientBuilder {
    install_rustls_provider();
    reqwest::Client::builder()
}

/// The two clients every request to the daemon goes through: the shared one,
/// bounded by `SIDECAR_REQUEST_TIMEOUT` unless a call site bounds itself
/// tighter, and the SSE bridge's, which has no total deadline because its
/// stream is long-lived by design.
fn daemon_clients(daemon_token: &str) -> (reqwest::Client, EventStreamClient) {
    (
        sidecar_http_client(daemon_token, Some(SIDECAR_REQUEST_TIMEOUT)),
        EventStreamClient(sidecar_http_client(daemon_token, None)),
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(debug_assertions)]
    match qwen_cloud_connection::dev_smoke::startup() {
        Ok(true) => return,
        Ok(false) => {}
        Err(_) => {
            eprintln!(
                "Qwen smoke startup refused: invalid configuration or isolated vault unavailable"
            );
            std::process::exit(2);
        }
    }
    install_panic_diagnostics();
    #[cfg(target_os = "macos")]
    macos_event_guard::install();
    let logging = native_log_builder(
        cfg!(debug_assertions),
        std::env::var_os("GG_APP_DEV_LOG_DIR").as_deref(),
    )
    .expect("invalid native logging configuration");
    // Per-launch daemon auth token (see `Daemon::token`). The clients attach it
    // as a default header so every proxy call site is authenticated.
    let daemon_token =
        generate_daemon_auth_token().expect("failed to generate per-launch daemon bearer token");
    let (http_client, event_stream_client) = daemon_clients(&daemon_token);

    let builder = tauri::Builder::default();
    #[cfg(all(debug_assertions, target_os = "macos"))]
    let builder = if phase26_macos_smoke_enabled() {
        builder.plugin(tauri_plugin_wdio_webdriver::init())
    } else {
        builder
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(close_guard::build_app_menu)
        .on_menu_event(close_guard::on_app_menu_event);
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(logging.build())
        .manage(Daemon {
            token: daemon_token,
            ..Default::default()
        })
        .manage(Windows::default())
        .manage(RestoreTargets::default())
        .manage(PaneCopies::default())
        .manage(AppExiting::default())
        .manage(FocusedWindow::default())
        .manage(window_sessions::WindowSessions::default())
        .manage(window_zoom::ZoomState::default())
        .manage(MoveDebounce::default())
        .manage(TrayState::default())
        .manage(TrayIntents::default())
        .manage(AzureConnectionMutations::default())
        .manage(LocalPatchedUpdate::default())
        .manage(close_guard::ClosedWindows::default())
        .manage(close_guard::CloseGuard::default())
        .manage(windows::PendingReveals::default())
        .manage(http_client)
        .manage(event_stream_client)
        .invoke_handler(tauri::generate_handler![
            #[cfg(all(debug_assertions, target_os = "windows"))]
            appearance_background_probe::appearance_background_probe,
            window_theme::set_window_theme_hint,
            daemon::sidecar_port,
            daemon::retry_window_session,
            commands::agent::agent_pane_status,
            commands::agent::agent_pane_create,
            commands::agent::agent_pane_restore,
            commands::agent::agent_pane_dispose,
            commands::agent::agent_pane_copy,
            commands::agent::agent_pane_copy_startup,
            commands::agent::agent_pane_copy_restore,
            commands::agent::agent_pane_copy_rollback,
            commands::update::update_installs_rpm,
            commands::update::install_rpm_update,
            commands::files::dropped_path_info,
            paths::permissions_status,
            paths::open_permissions_settings,
            commands::files::read_dropped_file_attachment,
            commands::files::open_project_path,
            commands::files::read_chat_image,
            commands::files::save_chat_image,
            commands::files::open_url,
            commands::agent::agent_state,
            commands::notes::agent_notes_get,
            notes_phase_deletion::agent_notes_phase_deletion,
            notes_phase_deletion::agent_notes_phase_status,
            commands::notes::agent_notes_diagnostics,
            commands::notes::agent_notes_phase_binding,
            commands::notes::agent_phase_start,
            commands::notes::agent_phase_cancel,
            commands::notes::agent_roadmap_phase_draft_get,
            commands::notes::agent_roadmap_phase_draft_approve,
            commands::notes::agent_roadmap_phase_draft_reject,
            commands::notes::agent_notes_migrate,
            commands::notes::agent_notes_resolve_roadmap_blocker,
            commands::notes::agent_notes_save,
            commands::notes::agent_reminder_reserve,
            commands::notes::agent_reminder_claim,
            commands::notes::agent_reminder_release,
            notifications::roadmap_reminder_notification_permission,
            notifications::show_roadmap_reminder_notification,
            commands::agent::agent_memories,
            commands::agent::agent_delete_memory,
            commands::agent::agent_jiwa,
            commands::agent::agent_delete_jiwa,
            commands::agent::agent_background_sessions,
            commands::agent::agent_pr_status,
            commands::agent::agent_keep_awake_get,
            commands::agent::agent_keep_awake_set,
            commands::agent::agent_edit_gates_get,
            commands::agent::agent_edit_gates_set,
            commands::agent::agent_session_rename,
            commands::agent::agent_session_trash,
            commands::agent::agent_usage,
            commands::media::agent_kie_balance,
            commands::media::agent_kie_key_status,
            commands::media::agent_kie_key_save,
            commands::media::agent_kie_key_remove,
            commands::media::agent_cost_guard_get,
            commands::media::agent_cost_guard_save,
            commands::agent::agent_prompt,
            commands::agent::agent_continuation_handoff,
            commands::agent::agent_programmatic,
            commands::agent::agent_commit_continuation,
            commands::agent::agent_cancel,
            commands::agent::agent_cancel_roadmap_status_retry,
            commands::agent::agent_ken_prompt,
            commands::agent::agent_ken_cancel,
            commands::agent::agent_autopilot_set,
            commands::agent::agent_tldr_set,
            commands::agent::agent_shell_run,
            commands::agent::agent_add_dir,
            commands::agent::agent_remove_dir,
            commands::agent::agent_shell_cancel,
            commands::agent::agent_shell_trust,
            commands::agent::agent_shell_suggestions,
            commands::agent::agent_accept_plan,
            commands::agent::agent_revise_plan,
            commands::agent::agent_new_session,
            commands::agent::agent_history,
            commands::agent::agent_history_preview,
            commands::agent::agent_export_transcript,
            commands::agent::agent_auth_oauth_start,
            commands::agent::agent_auth_oauth_code,
            commands::agent::agent_auth_oauth_cancel,
            commands::agent::agent_mcp_elicit,
            commands::agent::agent_ask_user,
            commands::agent::agent_kill_task,
            commands::agent::agent_import_transcript,
            commands::agent::agent_cancel_queued,
            commands::agent::agent_queued_mode,
            commands::agent::agent_queued_send_now,
            commands::agent::agent_radio_state,
            commands::agent::agent_radio_set,
            commands::agent::agent_radio_volume,
            commands::agent::agent_tasks,
            commands::agent::agent_checklist,
            commands::agent::agent_verify_plan_status,
            commands::agent::agent_approve_verify_plan,
            commands::agent::agent_feature_map,
            commands::agent::agent_feature_map_act,
            commands::agent::agent_fix_all_state,
            commands::agent::agent_fix_all_start,
            commands::agent::agent_fix_all_control,
            commands::agent::agent_git_overview,
            commands::agent::agent_git_github_page,
            commands::agent::agent_git_branches,
            commands::agent::agent_git_switch_branch,
            commands::agent::agent_git_create_branch,
            commands::agent::agent_git_refresh,
            commands::agent::agent_git_ship_state,
            commands::agent::agent_git_ship_message,
            commands::agent::agent_git_ship,
            commands::agent::agent_run_tasks,
            commands::agent::agent_delete_task,
            commands::agent::agent_cycle_thinking,
            commands::agent::agent_set_knowledge_off,
            commands::agent::agent_set_thinking,
            commands::agent::agent_prewarm,
            commands::agent::agent_models,
            commands::agent::agent_switch_model,
            commands::agent::agent_set_context_profile,
            commands::agent::agent_switch_ken_model,
            commands::agent::agent_enhance_prompt,
            commands::agent::agent_commands,
            commands::agent::agent_skills,
            windows::setup_windows,
            windows::new_window,
            windows::open_session_window,
            windows::open_whatsnew_window,
            windows::reveal_whatsnew_window,
            windows::reveal_window,
            windows::finish_onboarding,
            windows::select_project,
            commands::agent_admin::agent_projects,
            commands::agent_admin::agent_goals,
            commands::agent_admin::agent_create_goal,
            commands::agent_admin::agent_goal_kickoff,
            commands::agent_admin::agent_update_goal,
            commands::agent_admin::agent_goal_pause,
            commands::agent_admin::agent_goal_resume,
            commands::agent_admin::agent_delete_goal,
            commands::agent_admin::agent_set_critter_model,
            commands::agent_admin::agent_play_state,
            commands::agent_admin::agent_play_channel_create,
            commands::agent_admin::agent_play_channel_update,
            commands::agent_admin::agent_play_channel_remove,
            commands::agent_admin::agent_play_folder_add,
            commands::agent_admin::agent_play_folder_remove,
            commands::agent_admin::agent_play_about_set,
            commands::agent_admin::agent_play_about_refresh,
            commands::agent_admin::agent_play_answer,
            commands::agent_admin::agent_play_memory,
            commands::agent_admin::agent_play_memory_delete,
            commands::agent_admin::agent_sessions,
            commands::agent_admin::agent_rename_session,
            commands::agent_admin::agent_files,
            commands::agent_admin::agent_set_project_hidden,
            settings::app_settings_get,
            settings::app_settings_save,
            settings::app_create_project,
            commands::agent_admin::app_verified_decisions,
            commands::local_update::app_local_patched_update_status,
            commands::local_update::app_local_patched_update_start,
            auth::app_auth_status,
            auth::app_auth_apikey,
            auth::app_auth_baseurl,
            auth::app_auth_logout,
            azure_connection_status,
            azure_connection_save,
            azure_connection_remove,
            qwen_cloud_connection_status,
            qwen_cloud_connection_save,
            qwen_cloud_connection_remove,
            qwen_cloud_connection_test,
            commands::agent_admin::agent_telegram_get,
            commands::agent_admin::agent_telegram_save,
            commands::agent_admin::agent_phone_status,
            commands::agent_admin::agent_phone_relay,
            commands::agent_admin::agent_phone_pair,
            commands::agent_admin::agent_phone_unpair,
            commands::agent_admin::agent_local,
            commands::agent_admin::agent_local_scan,
            commands::agent_admin::agent_openrouter_catalog,
            commands::agent_admin::agent_local_endpoint_add,
            commands::agent_admin::agent_local_endpoint_remove,
            commands::agent_admin::agent_hf_search,
            commands::agent_admin::agent_hf_pull,
            commands::agent_admin::agent_hf_pull_status,
            commands::agent_admin::agent_hf_pull_cancel,
            commands::agent_admin::agent_serve_status,
            commands::agent_admin::agent_serve_start,
            commands::agent_admin::agent_serve_stop,
            commands::proof::agent_proofs,
            commands::proof::agent_proof,
            commands::proof::agent_proof_media,
            commands::proof::agent_stream_status,
            commands::proof::agent_stream_watch,
            commands::proof::agent_stream_input,
            commands::proof::agent_git_ship_proof,
            commands::live_preview::live_preview_start,
            commands::live_preview::live_preview_stop,
            commands::live_preview::live_preview_status,
            commands::live_preview::live_preview_pages,
            commands::agent_admin::agent_steroids_status,
            commands::agent_admin::agent_steroids_install,
            commands::agent_admin::agent_mcp_list,
            commands::agent_admin::agent_mcp_add,
            commands::agent_admin::agent_mcp_import_sources,
            commands::agent_admin::agent_mcp_import,
            commands::agent_admin::agent_mcp_remove,
            commands::agent_admin::agent_mcp_login,
            commands::agent_admin::agent_mcp_set_builtin,
            windows::focus_window_by_offset,
            windows::arrange_all,
            window_sessions::report_window_session,
            window_sessions::list_window_sessions,
            window_sessions::focus_window,
            window_sessions::app_focused,
            window_zoom::zoom_window,
            window_drag::begin_window_drag,
            settings::window_restore_target,
            tray::window_tray_intent,
            close_guard::close_guard_ack,
            close_guard::close_guard_answer,
            close_guard::quit_app,
            close_guard::running_agent_count,
            tray::set_update_available,
            tray::set_tray_background
        ])
        .setup(|app| {
            log::info!(
                "{}",
                lifecycle_message(
                    "shell_start",
                    &format!(
                        "shell_pid={} app_version={}",
                        std::process::id(),
                        env!("CARGO_PKG_VERSION")
                    ),
                )
            );
            let identifier = app.config().identifier.clone();
            let identity_root = agent_data_root(&identifier);
            // Sweep only orphaned sidecars from this exact Tauri identity before
            // any identity migration can touch files they may have held open.
            // The isolated Phase 25 dev fixture must never inspect or terminate
            // a pre-existing host sidecar.
            if !phase25_dev_fixture_enabled() {
                sweep_orphan_sidecars(&identifier, None);
            }
            let bootstrapped = bootstrap_identity_data(&home_dir(), &identifier)?;
            let sessions_bootstrapped =
                bootstrap_identity_sessions(&home_dir(), &identifier)?;
            let rank_bootstrapped =
                bootstrap_identity_rank_progress_v2(&home_dir(), &identifier)?;
            log::info!(
                "identity data root: identity={identifier} root={} bootstrapped={bootstrapped} sessions_bootstrapped={sessions_bootstrapped} rank_bootstrapped={rank_bootstrapped}",
                identity_root.display()
            );
            // Windows-only: track per-window minimized state so restoring one
            // window can restore its siblings (macOS does this natively).
            #[cfg(target_os = "windows")]
            app.manage(MinimizeState::default());
            // Installers the updater downloaded and never deleted (Windows).
            update_cleanup::spawn_updater_cleanup(app.package_info().name.clone());
            // macOS menu-bar / Windows notification-area presence. Built before
            // the windows so the status item is there even if window restore is
            // slow. Non-fatal: a tray failure must never stop the app launching.
            #[cfg(any(target_os = "macos", windows))]
            if let Err(e) = init_tray(&app.handle().clone()) {
                log::warn!("tray init failed: {e}");
            }
            // Spawn the ONE shared Node daemon before any window asks for a
            // session. Window session creation (in restore/setup) awaits its
            // `GG_APP_LISTENING` port via `await_daemon_port`.
            spawn_daemon(app.handle().clone(), false);
            // Restore the previous session's windows (each at its project +
            // session) when a workspace snapshot exists; otherwise build the
            // single default `main` window. Windows are built in code (not from
            // config) so macOS gets `hidden_title(true)` via the builder.
            restore_or_default_windows(&app.handle().clone())?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                close_guard::on_close_requested(window, api);
            }
            tauri::WindowEvent::Destroyed => {
                let app = window.app_handle();
                // A target can remain pending when a webview closes before mount.
                let target = remove_restore_target(
                    &mut app.state::<RestoreTargets>().map.lock_or_recover(),
                    window.label(),
                );
                // Rollback-created windows were never committed to the workspace;
                // pruning by cwd could otherwise delete the still-open source copy.
                let rolling_back = app
                    .state::<PaneCopies>()
                    .map
                    .lock_or_recover()
                    .rolling_back
                    .remove(window.label());
                // A deliberate close (app NOT quitting) drops this window from the
                // workspace so it doesn't reopen next launch. During quit the
                // AppExiting flag is set, so the snapshot is preserved intact.
                let exiting = app.state::<AppExiting>().0.load(Ordering::SeqCst);
                if !exiting && !rolling_back {
                    remove_window_from_workspace(app, window.label());
                    // Remembered (before its state goes) so ⌘⇧T can reopen it.
                    let daemon_window = window
                        .state::<Windows>()
                        .map
                        .lock_or_recover()
                        .get(window.label())
                        .and_then(|panes| panes.get(PRIMARY_PANE_ID))
                        .cloned();
                    let reported = app
                        .state::<window_sessions::WindowSessions>()
                        .0
                        .lock_or_recover()
                        .get(&window_sessions::entry_key(window.label(), PRIMARY_PANE_ID))
                        .cloned();
                    let entry = close_guard::closed_entry(
                        target,
                        daemon_window.as_ref(),
                        reported.as_ref(),
                    );
                    if let Some(entry) = entry {
                        app.state::<close_guard::ClosedWindows>().push(entry);
                    }
                }
                let stale_source_copies = {
                    let copies: State<PaneCopies> = app.state();
                    let mut registry = copies.map.lock_or_recover();
                    if let Some(key) = registry.target_owners.get(window.label()).cloned() {
                        let started = registry
                            .operations
                            .get(&key)
                            .is_some_and(|operation| operation.started);
                        if started {
                            registry.target_owners.remove(window.label());
                            registry.operations.remove(&key);
                        }
                    }
                    let stale_keys: Vec<_> = registry
                        .operations
                        .iter()
                        .filter(|(_, operation)| {
                            operation.source_owner == window.label() && !operation.started
                        })
                        .map(|(key, _)| key.clone())
                        .collect();
                    stale_keys
                        .into_iter()
                        .filter_map(|key| {
                            let operation = registry.operations.remove(&key)?;
                            registry.target_owners.remove(&operation.target_label);
                            Some(operation)
                        })
                        .collect::<Vec<_>>()
                };
                for operation in stale_source_copies {
                    remove_restore_target(
                        &mut app.state::<RestoreTargets>().map.lock_or_recover(),
                        &operation.target_label,
                    );
                    if let Some(path) = operation.cloned_session_path {
                        let _ = std::fs::remove_file(path);
                    }
                    if let Some(copy_window) = app.get_webview_window(&operation.target_label) {
                        let _ = copy_window.close();
                    }
                }
                // Dispose only THIS window's session in the shared daemon so
                // other projects keep running. The daemon process itself is
                // never killed here (that happens only on app exit).
                let state: State<Windows> = window.state();
                let panes = {
                    let mut registry = state.map.lock_or_recover();
                    take_window_panes(&mut registry, window.label())
                };
                if let Some(port) = *app.state::<Daemon>().port.lock_or_recover() {
                    let app2 = app.clone();
                    tauri::async_runtime::spawn(async move {
                        for pane in panes {
                            if let Some(id) = pane.session_id {
                                let _ = daemon_delete_session(&app2, port, &id).await;
                            }
                        }
                    });
                }
                // Update peers: the closed window is gone from the reading order
                // and from every sidebar's live status.
                broadcast_window_order(app);
                window_sessions::remove_window_session(app, window.label());
                // The last workspace window closed: transient windows (the
                // whatsnew) must not keep the app alive
                // on their own, so close them and let the normal quit run.
                if is_workspace_window(window.label())
                    && !app
                        .webview_windows()
                        .keys()
                        .any(|l| l != window.label() && is_workspace_window(l))
                {
                    if let Some(w) = app.get_webview_window("whatsnew") {
                        let _ = w.close();
                    }
                }
            }
            // Track which window holds keyboard focus and notify peers so each
            // can dim/brighten its position label + input border.
            tauri::WindowEvent::Focused(focused) if *focused => {
                let app = window.app_handle().clone();
                {
                    let state: State<FocusedWindow> = app.state();
                    *state.0.lock_or_recover() = Some(window.label().to_string());
                }
                broadcast_window_order(&app);
            }
            // Windows-only: a single taskbar click un-minimizes just the picked
            // window. Cascade the restore to its siblings so the whole workspace
            // reopens together, like macOS. Compiled out on macOS (falls to `_`).
            #[cfg(target_os = "windows")]
            tauri::WindowEvent::Resized(_) => {
                restore_sibling_windows(window);
            }
            // Debounced: native drag fires Moved per pixel. Only the last move's
            // deferred task fires (its captured Instant still matches), so peers
            // learn the new reading order ~150ms after the drag settles.
            tauri::WindowEvent::Moved(_) => {
                let app = window.app_handle().clone();
                let now = std::time::Instant::now();
                {
                    let state: State<MoveDebounce> = app.state();
                    *state.0.lock_or_recover() = Some(now);
                }
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    let fire = {
                        let state: State<MoveDebounce> = app.state();
                        let guard = state.0.lock_or_recover();
                        *guard == Some(now)
                    };
                    if fire {
                        broadcast_window_order(&app);
                    }
                });
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let RunEvent::Ready = event {
                for window in app.webview_windows().values() {
                    if let Err(error) = apply_dev_smoke_window_state(window) {
                        log::error!("failed to apply dev smoke window state: {error}");
                        app.exit(1);
                        break;
                    }
                }
            }
            if let RunEvent::ExitRequested { code, .. } = &event {
                log::info!(
                    "{}",
                    lifecycle_message(
                        "tauri_exit_requested",
                        &format!(
                            "shell_pid={} code={}",
                            std::process::id(),
                            code.map_or_else(|| "user".to_string(), |code| code.to_string())
                        ),
                    )
                );
            }
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                close_guard::show_hidden_windows(app);
            }
            // macOS Cmd+Q ends the loop with `Exit` alone (no `ExitRequested`),
            // so the quit work runs on whichever arrives first.
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
                // Mark the quit BEFORE windows start tearing down, so the
                // Destroyed handlers preserve the snapshot, then write the final
                // snapshot (current geometry + each window's live cwd/session).
                && app.state::<AppExiting>().begin()
            {
                refresh_live_sessions(app);
                snapshot_workspace(app);
                // On Windows the daemon must stay owned until `RunEvent::Exit`,
                // where it is synchronously reaped before bypassing Tauri/Tao cleanup.
                #[cfg(not(target_os = "windows"))]
                {
                    // Terminate the daemon's process group once — reaps every
                    // session's MCP/LSP children in one shot (no orphans).
                    let child = app.state::<Daemon>().child.lock_or_recover().take();
                    if let Some(child) = child {
                        terminate_child(child, "tauri_exit_requested");
                    }
                }
            }
            if let RunEvent::Exit = event {
                #[cfg(target_os = "windows")]
                {
                    let child = app.state::<Daemon>().child.lock_or_recover().take();
                    if let Some(child) = child {
                        terminate_child_synchronously(child, "tauri_exit_requested");
                    }
                }
                log::info!(
                    "{}",
                    lifecycle_message("shell_exit", &format!("shell_pid={}", std::process::id()),)
                );
                #[cfg(target_os = "windows")]
                std::process::exit(0);
            }
        });
}

// Test helpers shared by the test suites of several modules.

#[cfg(test)]
fn identity_bootstrap_test_home(label: &str) -> PathBuf {
    let unique = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("gg-app-{label}-{}-{unique}", std::process::id()))
}

#[cfg(test)]
// ── Pane registry lifecycle ──────────────────────────────────────────────

fn add_pane(registry: &mut PaneRegistry, window: &str, pane: &str, cwd: &str) -> u64 {
    create_pane_target(
        registry,
        window,
        pane,
        WorkspaceMode::Code,
        ChatAgent::General,
        PathBuf::from(cwd),
        None,
    )
    .unwrap()
}

#[cfg(test)]
fn copy_operation(owner: &str, target: &str) -> PaneCopyOperation {
    PaneCopyOperation {
        source_owner: owner.into(),
        target_label: target.into(),
        restore: RestoreEntry {
            mode: WorkspaceMode::Code,
            chat_agent: ChatAgent::General,
            cwd: "/project".into(),
            session_path: Some("/sessions/copy.jsonl".into()),
        },
        cloned_session_path: Some(PathBuf::from("/sessions/copy.jsonl")),
        started: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Guards the startup crash from the reqwest 0.13 bump: the shared client is
    /// built before anything else in `run()`, and without a rustls provider that
    /// build PANICS, so the packaged app died on launch with no error of its
    /// own. Asserting `build()` succeeds after `install_rustls_provider` catches
    /// a provider that stops covering the feature set reqwest is compiled with.
    ///
    /// It cannot see the CALL being dropped from `run()` — that ordering is only
    /// observable by launching the app, which is the Windows packaged smoke's job.
    #[test]
    fn shared_http_client_builds_after_provider_install() {
        install_rustls_provider();
        assert!(
            reqwest::Client::builder().build().is_ok(),
            "shared client must build once the rustls provider is installed",
        );
    }

    /// A loopback server that holds its connections open without ever
    /// answering: a wedged daemon. Dropping it ends the request.
    struct SilentDaemon {
        url: String,
        addr: std::net::SocketAddr,
        released: std::sync::Arc<std::sync::atomic::AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl SilentDaemon {
        fn start() -> Self {
            use std::sync::atomic::{AtomicBool, Ordering};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
            let addr = listener.local_addr().expect("address");
            let released = std::sync::Arc::new(AtomicBool::new(false));
            let flag = released.clone();
            let thread = std::thread::spawn(move || {
                if let Ok((conn, _)) = listener.accept() {
                    // Keep the connection open and unread until the test is done.
                    while !flag.load(Ordering::Acquire) {
                        std::thread::sleep(std::time::Duration::from_millis(2));
                    }
                    drop(conn);
                }
            });
            Self {
                url: format!("http://{addr}/state"),
                addr,
                released,
                thread: Some(thread),
            }
        }
    }

    impl Drop for SilentDaemon {
        fn drop(&mut self) {
            self.released
                .store(true, std::sync::atomic::Ordering::Release);
            // A connection of our own, so `accept` returns if no request came.
            let _ = std::net::TcpStream::connect(self.addr);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// A proxy command whose handler never answers used to leave the webview
    /// awaiting for good (an endless spinner): nothing bounded the request.
    #[test]
    fn a_request_nobody_answers_fails_at_its_deadline() {
        install_rustls_provider();
        let daemon = SilentDaemon::start();
        let client = sidecar_http_client("token", Some(std::time::Duration::from_millis(300)));
        // `send` starts the deadline's timer itself, so it has to be called
        // inside the runtime, as every call site does.
        let outcome = tauri::async_runtime::block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                client.get(&daemon.url).send(),
            )
            .await
            .expect("the backstop ended the request")
        });
        let error = outcome.expect_err("a request nobody answers must fail");
        assert!(error.is_timeout(), "expected a timeout, got: {error}");
    }

    /// A call site's own deadline replaces the client's instead of racing it:
    /// the quit snapshot gives each window a fraction of a second, however long
    /// the backstop is.
    #[test]
    fn a_call_sites_own_deadline_wins_over_the_backstop() {
        install_rustls_provider();
        let daemon = SilentDaemon::start();
        let client = sidecar_http_client("token", Some(SIDECAR_REQUEST_TIMEOUT));
        let own = std::time::Duration::from_millis(300);
        let outcome = tauri::async_runtime::block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                client.get(&daemon.url).timeout(own).send(),
            )
            .await
            .expect("the request's own deadline ended it long before the backstop")
        });
        let error = outcome.expect_err("a request nobody answers must fail");
        assert!(error.is_timeout(), "expected a timeout, got: {error}");
    }

    /// A deadline on the stream client would cut the event stream off a few
    /// minutes into every session, which no unit test could afford to wait for.
    /// reqwest prints a client's total deadline in its debug output, so the
    /// pairing is checked the way `run` builds it.
    #[test]
    fn only_the_shared_client_carries_the_backstop() {
        install_rustls_provider();
        let (proxy, stream) = daemon_clients("token");
        let has_backstop =
            |client: &reqwest::Client| format!("{client:?}").contains("TotalTimeout");
        assert!(has_backstop(&proxy), "proxy requests are no longer bounded");
        assert!(
            !has_backstop(&stream.0),
            "the event stream would be cut off mid-stream"
        );
    }

    /// The event stream stays open for as long as the daemon keeps talking. A
    /// total deadline on its client would cut it off mid-stream instead.
    #[test]
    fn the_event_stream_client_carries_no_total_deadline() {
        install_rustls_provider();
        let daemon = SilentDaemon::start();
        let stream = sidecar_http_client("token", None);
        let url = daemon.url.clone();
        let still_waiting = tauri::async_runtime::block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_millis(700),
                stream.get(&url).send(),
            )
            .await
            .is_err()
        });
        assert!(
            still_waiting,
            "the event stream would be cut off mid-stream"
        );
    }

    /// A loopback server that answers `200 {}` and hands back what each request
    /// put on the wire, as raw text.
    struct EchoDaemon {
        url: String,
        heads: std::sync::mpsc::Receiver<String>,
    }

    impl EchoDaemon {
        fn start(requests: usize) -> Self {
            use std::io::{Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind loopback");
            let url = format!("http://{}/state", listener.local_addr().expect("address"));
            let (heads, received) = std::sync::mpsc::channel();
            // Not joined: it ends once it has answered, or with the test process.
            std::thread::spawn(move || {
                for _ in 0..requests {
                    let Ok((mut conn, _)) = listener.accept() else {
                        break;
                    };
                    let _ = conn.set_read_timeout(Some(std::time::Duration::from_secs(10)));
                    let mut head = Vec::new();
                    let mut buf = [0u8; 1024];
                    loop {
                        match conn.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                head.extend_from_slice(&buf[..n]);
                                if head.windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                            }
                        }
                    }
                    let _ = conn.write_all(
                        b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\
                         content-length: 2\r\nconnection: close\r\n\r\n{}",
                    );
                    let _ = heads.send(String::from_utf8_lossy(&head).into_owned());
                }
            });
            Self {
                url,
                heads: received,
            }
        }
    }

    /// Every request to the daemon is authenticated by the client itself, so a
    /// call site cannot forget the launch token; the split into two clients
    /// must not lose it on either side.
    #[test]
    fn both_clients_send_the_launch_token() {
        install_rustls_provider();
        let daemon = EchoDaemon::start(2);
        let proxy = sidecar_http_client("token", Some(SIDECAR_REQUEST_TIMEOUT));
        let stream = sidecar_http_client("token", None);
        for client in [proxy, stream] {
            let response =
                tauri::async_runtime::block_on(async { client.get(&daemon.url).send().await })
                    .expect("the echo daemon answers");
            assert!(response.status().is_success());
            let head = daemon
                .heads
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("the request reached the daemon");
            assert!(
                head.lines()
                    .any(|line| line.eq_ignore_ascii_case("x-gg-token: token")),
                "the launch token is missing from:\n{head}"
            );
        }
    }
}
