use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{Emitter, EventTarget, Manager};

use crate::{sidecar_base, Daemon, PaneRegistry, Windows};

const RELOAD_WAIT_ATTEMPTS: usize = 600;
const RELOAD_WAIT_INTERVAL: Duration = Duration::from_millis(50);

/// Serializes connection changes, so two windows never reserve a daemon reload at once.
#[derive(Default)]
pub(crate) struct ConnectionMutations(pub(crate) tokio::sync::Mutex<()>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReloadError {
    ActiveRuns,
    Failed,
}

pub(crate) type ReloadFuture<'a> =
    Pin<Box<dyn Future<Output = Result<(), ReloadError>> + Send + 'a>>;

pub(crate) trait DaemonReloadClient {
    fn prepare<'a>(&'a self) -> ReloadFuture<'a>;
    fn cancel<'a>(&'a self) -> ReloadFuture<'a>;
    fn reload<'a>(&'a self) -> ReloadFuture<'a>;
}

pub(crate) struct NativeDaemonReloadClient {
    app: tauri::AppHandle,
}

impl NativeDaemonReloadClient {
    pub(crate) fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }

    fn port(&self) -> Result<u16, ReloadError> {
        (*self.app.state::<Daemon>().port.lock().unwrap()).ok_or(ReloadError::Failed)
    }

    async fn post(&self, path: &str) -> Result<reqwest::StatusCode, ReloadError> {
        let port = self.port()?;
        self.app
            .state::<reqwest::Client>()
            .post(format!("{}{path}", sidecar_base(port)))
            .send()
            .await
            .map(|response| response.status())
            .map_err(|_| ReloadError::Failed)
    }
}

impl DaemonReloadClient for NativeDaemonReloadClient {
    fn prepare<'a>(&'a self) -> ReloadFuture<'a> {
        Box::pin(async move {
            match self.post("/admin/reload/prepare").await?.as_u16() {
                200 => Ok(()),
                409 => Err(ReloadError::ActiveRuns),
                _ => Err(ReloadError::Failed),
            }
        })
    }

    fn cancel<'a>(&'a self) -> ReloadFuture<'a> {
        Box::pin(async move {
            let status = self.post("/admin/reload/cancel").await?;
            if status.is_success() {
                Ok(())
            } else {
                Err(ReloadError::Failed)
            }
        })
    }

    fn reload<'a>(&'a self) -> ReloadFuture<'a> {
        Box::pin(async move {
            self.port()?;
            let old_generation = self.app.state::<Daemon>().generation.load(Ordering::SeqCst);
            prepare_planned_reload(&self.app);
            let status = match self.post("/admin/reload").await {
                Ok(status) => status,
                Err(error) => {
                    cancel_planned_reload(&self.app);
                    return Err(error);
                }
            };
            if status.as_u16() != 202 {
                cancel_planned_reload(&self.app);
                return Err(if status.as_u16() == 409 {
                    ReloadError::ActiveRuns
                } else {
                    ReloadError::Failed
                });
            }

            for _ in 0..RELOAD_WAIT_ATTEMPTS {
                let daemon = self.app.state::<Daemon>();
                let generation = daemon.generation.load(Ordering::SeqCst);
                let ready = daemon.port.lock().unwrap().is_some();
                if ready && generation > old_generation {
                    return Ok(());
                }
                tokio::time::sleep(RELOAD_WAIT_INTERVAL).await;
            }
            cancel_planned_reload(&self.app);
            Err(ReloadError::Failed)
        })
    }
}

fn prepare_planned_reload(app: &tauri::AppHandle) {
    let labels = {
        let windows = app.state::<Windows>();
        let registry = windows.map.lock().unwrap();
        registry.keys().cloned().collect::<HashSet<_>>()
    };
    let daemon = app.state::<Daemon>();
    daemon.planned_reload.store(true, Ordering::SeqCst);
    *daemon.model_refresh_windows.lock().unwrap() = labels;
}

fn cancel_planned_reload(app: &tauri::AppHandle) {
    let daemon = app.state::<Daemon>();
    daemon.planned_reload.store(false, Ordering::SeqCst);
    daemon.model_refresh_windows.lock().unwrap().clear();
}

pub(crate) fn take_ready_model_refresh_windows(app: &tauri::AppHandle) -> Vec<String> {
    let ready = {
        let windows = app.state::<Windows>();
        let registry = windows.map.lock().unwrap();
        let daemon = app.state::<Daemon>();
        let pending = daemon.model_refresh_windows.lock().unwrap();
        ready_refresh_labels(&pending, &registry)
    };
    if ready.is_empty() {
        return ready;
    }
    {
        let daemon = app.state::<Daemon>();
        let mut pending = daemon.model_refresh_windows.lock().unwrap();
        for label in &ready {
            pending.remove(label);
        }
    }
    for label in &ready {
        let _ = app.emit_to(
            EventTarget::webview_window(label.clone()),
            "agent-models-changed",
            serde_json::json!({}),
        );
    }
    ready
}

fn ready_refresh_labels(pending: &HashSet<String>, registry: &PaneRegistry) -> Vec<String> {
    let mut labels = pending
        .iter()
        .filter(|label| {
            registry.get(*label).is_some_and(|panes| {
                !panes.is_empty() && panes.values().all(|pane| pane.session_id.is_some())
            })
        })
        .cloned()
        .collect::<Vec<_>>();
    labels.sort();
    labels
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChatAgent, PaneSession, WorkspaceMode};
    use std::path::PathBuf;

    fn pane(session_id: Option<&str>) -> PaneSession {
        PaneSession {
            session_id: session_id.map(str::to_owned),
            mode: WorkspaceMode::Code,
            chat_agent: ChatAgent::General,
            cwd: Some(PathBuf::from("C:/project")),
            session_path: None,
            generation: 1,
            startup_error: None,
        }
    }

    #[test]
    fn model_refresh_labels_are_isolated_until_each_window_is_ready() {
        let mut registry = PaneRegistry::default();
        registry.windows.insert(
            "main".into(),
            [("primary".into(), pane(Some("main-session")))].into(),
        );
        registry.windows.insert(
            "project-1".into(),
            [
                ("primary".into(), pane(Some("project-primary"))),
                ("split".into(), pane(None)),
            ]
            .into(),
        );
        let pending = HashSet::from(["main".into(), "project-1".into()]);
        assert_eq!(ready_refresh_labels(&pending, &registry), vec!["main"]);

        registry
            .windows
            .get_mut("project-1")
            .unwrap()
            .get_mut("split")
            .unwrap()
            .session_id = Some("project-split".into());
        assert_eq!(
            ready_refresh_labels(&pending, &registry),
            vec!["main", "project-1"]
        );
    }
}
