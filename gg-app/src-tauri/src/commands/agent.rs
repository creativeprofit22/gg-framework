//! Per-session agent proxy commands forwarded to the sidecar daemon.

use crate::*;

#[tauri::command]
pub(crate) fn agent_pane_status(
    webview: WebviewWindow,
    pane_id: String,
) -> Result<PaneStartupStatus, String> {
    let mut status = {
        let windows: State<Windows> = webview.state();
        let registry = windows.map.lock_or_recover();
        pane_startup_status(&registry, webview.label(), &pane_id)?
    };
    status.ready &= port_for(&webview).is_some();
    Ok(status)
}

/// Proxy: current agent/session state.
#[tauri::command]
pub(crate) async fn agent_state(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/state", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: shared durable chat memories.
#[tauri::command]
pub(crate) async fn agent_memories(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/memories", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("failed to load memories")
            .to_string());
    }
    Ok(body)
}

/// Proxy: delete exactly one shared durable chat memory.
#[tauri::command]
pub(crate) async fn agent_delete_memory(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .delete(format!(
            "{}/memories/{}",
            sidecar_base(port),
            urlencoding(&id)
        ))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("failed to delete memory")
            .to_string());
    }
    Ok(body)
}

/// Proxy: shared chat behavior instructions (Jiwa).
#[tauri::command]
pub(crate) async fn agent_jiwa(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/jiwa", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("failed to load Jiwa")
            .to_string());
    }
    Ok(body)
}

/// Proxy: delete exactly one shared Jiwa instruction.
#[tauri::command]
pub(crate) async fn agent_delete_jiwa(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .delete(format!("{}/jiwa/{}", sidecar_base(port), urlencoding(&id)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("failed to delete Jiwa entry")
            .to_string());
    }
    Ok(body)
}

/// Proxy: sessions still working after their window switched away
/// (`GET /sessions/background`). Daemon-level, so no session header.
#[tauri::command]
pub(crate) async fn agent_background_sessions(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .get(format!("{}/sessions/background", sidecar_base(port)))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the app-wide "keep computer awake while the agent works" setting.
/// Daemon-level (one OS assertion for every window), so no session header.
#[tauri::command]
pub(crate) async fn agent_keep_awake_get(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .get(format!("{}/keep-awake", sidecar_base(port)))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: turn keep-awake on/off; applies live to in-flight runs.
#[tauri::command]
pub(crate) async fn agent_keep_awake_set(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .post(format!("{}/keep-awake", sidecar_base(port)))
        .json(&serde_json::json!({ "enabled": enabled }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Local Fork: proxy for the daemon-wide "Project edit gates" switch
/// (`.gg/hooks.json` preEdit). Daemon-level, so no session header.
#[tauri::command]
pub(crate) async fn agent_edit_gates_get(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .get(format!("{}/edit-gates", sidecar_base(port)))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Local Fork: turn project edit gates on/off; saved and applied live.
#[tauri::command]
pub(crate) async fn agent_edit_gates_set(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .post(format!("{}/edit-gates", sidecar_base(port)))
        .json(&serde_json::json!({ "enabled": enabled }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: retitle a listed session (open in a window or not). Daemon-level:
/// the sidecar checks the path is a session file under `~/.gg`.
#[tauri::command]
pub(crate) async fn agent_session_rename(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    path: String,
    title: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .post(format!("{}/sessions/rename", sidecar_base(port)))
        .json(&serde_json::json!({ "path": path, "title": title }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: move a listed session's conversation to `~/.gg/trash`. The sidecar
/// refuses one that is open in a window.
#[tauri::command]
pub(crate) async fn agent_session_trash(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    path: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = client
        .post(format!("{}/sessions/trash", sidecar_base(port)))
        .json(&serde_json::json!({ "path": path }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the active provider's subscription quota snapshot. Account-wide, so
/// no per-window session header is needed.
#[tauri::command]
pub(crate) async fn agent_usage(
    webview: WebviewWindow,
    _pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    provider: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    if provider != "anthropic" && provider != "openai" && provider != "moonshot" {
        return Err("unsupported usage provider".into());
    }
    let res = client
        .get(format!(
            "{}/usage?provider={}",
            sidecar_base(port),
            provider
        ))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("usage request failed")
            .to_string());
    }
    Ok(body)
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PromptSubmissionResult {
    pub(crate) queued: bool,
    pub(crate) count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) queue_id: Option<String>,
    /// Queued prompts only: whether the sidecar hands it to the run in flight
    /// (true) or holds it in the visible, cancellable queue (false).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) steers: Option<bool>,
}

// Only allowlisted pre-execution failures carry a definite rejection receipt.
// Legacy failures remain strings for ordinary prompt callers.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(untagged)]
pub(crate) enum PromptSubmissionFailure {
    Rejected {
        category: &'static str,
        code: String,
        message: String,
    },
    Unknown(String),
}

impl From<String> for PromptSubmissionFailure {
    fn from(message: String) -> Self {
        Self::Unknown(message)
    }
}

impl From<&str> for PromptSubmissionFailure {
    fn from(message: &str) -> Self {
        Self::Unknown(message.to_string())
    }
}

pub(crate) fn parse_prompt_submission_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<PromptSubmissionResult, PromptSubmissionFailure> {
    if !status.is_success() {
        if body.len() <= 4096 {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
                let code = value
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let known = matches!(
                    (status.as_u16(), code),
                    (400, "invalid_programmatic_selection")
                        | (400, "command_input_not_allowed")
                        | (409, "programmatic_execution_busy")
                        | (403, "programmatic_execution_plan_mode")
                        | (409, "session_mutation_in_progress")
                        | (409, "workflow_busy")
                        | (409, "fix_all_running")
                );
                if known {
                    let fallback = match code {
                        "command_input_not_allowed" => "Command input rejected before execution. Check the command’s allowed text, references and attachments before sending again.",
                        "session_mutation_in_progress" => "Another change to this session was still finishing, so this message wasn't sent. Send it again.",
                        "workflow_busy" => "Wait for the current work to finish, then try again. This request was not added to a waiting list.",
                        "fix_all_running" => "Fix all is working in this folder. Pause it first, then send again.",
                        _ => "Opportunity run rejected before execution. Refresh the report before retrying.",
                    };
                    let message = value
                        .get("message")
                        .and_then(|v| v.as_str())
                        .filter(|s| {
                            !s.trim().is_empty()
                                && s.len() <= 256
                                && !s.chars().any(char::is_control)
                        })
                        .unwrap_or(fallback);
                    return Err(PromptSubmissionFailure::Rejected {
                        category: "rejected",
                        code: code.to_string(),
                        message: message.to_string(),
                    });
                }
            }
        }
        return Err(sidecar_error_text(status, body).into());
    }
    let result: PromptSubmissionResult =
        serde_json::from_str(body).map_err(|_| "invalid prompt submission response".to_string())?;
    let raw = serde_json::from_str::<serde_json::Value>(body)
        .map_err(|_| "invalid prompt submission response".to_string())?;
    let has_queue_id = raw.get("queueId").is_some();
    let has_steers = raw.get("steers").is_some();
    let valid_queue_id = result.queue_id.as_deref().is_some_and(|id| {
        let bytes = id.as_bytes();
        bytes.len() >= 2
            && bytes[0] == b'q'
            && (b'1'..=b'9').contains(&bytes[1])
            && bytes[2..].iter().all(u8::is_ascii_digit)
    });
    if (result.queued && (result.count == 0 || !valid_queue_id || result.steers.is_none()))
        || (!result.queued && (result.count != 0 || has_queue_id || has_steers))
    {
        return Err("invalid prompt submission response".into());
    }
    Ok(result)
}

pub(crate) async fn post_sidecar_prompt(
    client: &reqwest::Client,
    endpoint: &str,
    gg_sid: &str,
    text: String,
    attachments: Option<serde_json::Value>,
    meta: Option<serde_json::Value>,
) -> Result<PromptSubmissionResult, PromptSubmissionFailure> {
    let response = client
        .post(endpoint)
        .header("x-gg-session", gg_sid)
        .json(&serde_json::json!({
            "text": text,
            "attachments": attachments.unwrap_or(serde_json::Value::Array(vec![])),
            "meta": meta.unwrap_or(serde_json::Value::Null),
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_prompt_submission_response(status, &body)
}

/// Proxy: submit a prompt (optionally with attachments). The reply streams back
/// via the `agent-event` event. `attachments` is passed through opaquely.
#[tauri::command]
pub(crate) async fn agent_prompt(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    text: String,
    attachments: Option<serde_json::Value>,
    meta: Option<serde_json::Value>,
) -> Result<PromptSubmissionResult, PromptSubmissionFailure> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_sidecar_prompt(
        &client,
        &format!("{}/prompt", sidecar_base(port)),
        &gg_sid,
        text,
        attachments,
        meta,
    )
    .await
}

pub(crate) async fn sidecar_get_json(
    webview: &WebviewWindow,
    pane_id: &str,
    client: &reqwest::Client,
    path: &str,
) -> Result<serde_json::Value, String> {
    let port = port_for(webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(webview, pane_id).ok_or("session not ready")?;
    get_session_json(client, &sidecar_base(port), &gg_sid, path, &[]).await
}

/// GET `path` (plus `query`) for one session. Split out so tests can drive it
/// against a local listener.
pub(crate) async fn get_session_json(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    path: &str,
    query: &[(&str, &str)],
) -> Result<serde_json::Value, String> {
    let mut req = client
        .get(format!("{base_url}{path}"))
        .header("x-gg-session", session_id)
        // Local reads (history, export) can only be slow on this machine, so
        // they are bounded far tighter than the client's default backstop.
        .timeout(std::time::Duration::from_secs(60));
    if !query.is_empty() {
        req = req.query(query);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Decode a sidecar response: the JSON body on 2xx, otherwise an error taken
/// from the body's `message`, then `error`, then the HTTP status reason. A
/// non-JSON error body falls back to the status reason.
pub(crate) async fn sidecar_json(res: reqwest::Response) -> Result<serde_json::Value, String> {
    let status = res.status();
    if status.is_success() {
        return res
            .json::<serde_json::Value>()
            .await
            .map_err(|e| e.to_string());
    }
    let body = res.json::<serde_json::Value>().await.ok();
    Err(sidecar_error_message(status, body.as_ref()))
}

/// Pick the user-facing error for a non-2xx sidecar response.
pub(crate) fn sidecar_error_message(
    status: reqwest::StatusCode,
    body: Option<&serde_json::Value>,
) -> String {
    body.and_then(|b| b.get("message").or_else(|| b.get("error")))
        .and_then(|value| value.as_str())
        .unwrap_or_else(|| {
            status
                .canonical_reason()
                .unwrap_or("sidecar request failed")
        })
        .to_string()
}

/// Proxy: resumed conversation history (user + assistant text) for hydration.
#[tauri::command]
pub(crate) async fn agent_history(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    sidecar_get_json(&webview, &pane_id, &client, "/history").await
}

/// Proxy: a session's transcript before this window has opened it (a hovered or
/// just-clicked sidebar row), from the daemon's open session or else its file.
#[tauri::command]
pub(crate) async fn agent_history_preview(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    path: String,
    cwd: String,
) -> Result<serde_json::Value, String> {
    // The daemon alone serves it, so a launching window can show its chat
    // before its own session has started.
    let port = await_daemon_port(webview.app_handle()).await?;
    let res = history_preview_request(&client, &daemon.auth_token, port, &path, &cwd)?
        .timeout(std::time::Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

// Local Fork: reading a session file by path needs the daemon secret, as
// reopening one by path does.
pub(crate) fn history_preview_request(
    client: &reqwest::Client,
    auth_token: &Mutex<Option<String>>,
    port: u16,
    path: &str,
    cwd: &str,
) -> Result<reqwest::RequestBuilder, String> {
    let route = format!(
        "/history-preview?path={}&cwd={}",
        super::agent_admin::urlencoding(path),
        super::agent_admin::urlencoding(cwd)
    );
    super::agent_admin::play_request(client, auth_token, reqwest::Method::GET, port, &route)
}

/// Proxy: export this window's session as Markdown.
#[tauri::command]
pub(crate) async fn agent_export_transcript(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    path: Option<String>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let Some(path) = path else {
        return sidecar_get_json(&webview, pane_id, &client, "/export?name=1").await;
    };
    let body = sidecar_get_json(&webview, pane_id, &client, "/export").await?;
    let markdown = body
        .get("markdown")
        .and_then(|value| value.as_str())
        .ok_or("sidecar returned no transcript")?;
    std::fs::write(&path, markdown)
        .map_err(|error| format!("could not save transcript: {error}"))?;
    Ok(serde_json::json!({ "path": path, "bytes": markdown.len() }))
}

pub(crate) fn sidecar_error_text(status: reqwest::StatusCode, body: &str) -> String {
    let trimmed = body.trim();
    if let Ok(json) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(message) = json
            .get("message")
            .or_else(|| json.get("error"))
            .and_then(|value| value.as_str())
        {
            return message.to_string();
        }
        return json.to_string();
    }
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    format!("sidecar request failed with HTTP {status}")
}

pub(crate) fn parse_sidecar_json_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    if !status.is_success() {
        return Err(sidecar_error_text(status, body));
    }
    serde_json::from_str(body).map_err(|error| error.to_string())
}

/// Marks MCP management errors whose text the daemon wrote for the user
/// (validation, duplicate names, unknown servers). The webview surfaces only
/// marked messages; everything else stays behind its generic fallback.
pub(crate) const MCP_CLIENT_ERROR_PREFIX: &str = "mcp-client-error: ";

pub(crate) fn parse_mcp_management_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    if status.is_client_error()
        && status != reqwest::StatusCode::UNAUTHORIZED
        && status != reqwest::StatusCode::FORBIDDEN
    {
        // The daemon's catch-all route 404 ("not found") is not an MCP outcome.
        let route_missing = |m: &str| status == reqwest::StatusCode::NOT_FOUND && m == "not found";
        let message = serde_json::from_str::<serde_json::Value>(body.trim())
            .ok()
            .and_then(|json| json.get("error")?.as_str().map(|m| m.trim().to_string()))
            .filter(|m| !m.is_empty() && !route_missing(m));
        if let Some(message) = message {
            return Err(format!("{MCP_CLIENT_ERROR_PREFIX}{message}"));
        }
    }
    parse_sidecar_json_response(status, body)
}

pub(crate) async fn post_session_json(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    route: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let response = client
        .post(format!("{base_url}{route}"))
        .header("x-gg-session", session_id)
        .json(body)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    let body = response.text().await.map_err(|error| error.to_string())?;
    parse_sidecar_json_response(status, &body)
}

/// Plan mutations return recovery state in expected 400/409 JSON bodies.
/// Preserve those bodies instead of collapsing them to one message.
pub(crate) fn parse_plan_mutation_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    if status == reqwest::StatusCode::BAD_REQUEST || status == reqwest::StatusCode::CONFLICT {
        return match serde_json::from_str::<serde_json::Value>(body) {
            Ok(payload) => Err(payload.to_string()),
            Err(_) => Err(sidecar_error_text(status, body)),
        };
    }
    parse_sidecar_json_response(status, body)
}

pub(crate) const CONTINUATION_HANDOFF_PROMPT_MAX_CHARS: usize = 24_000;

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ContinuationSourceRevision {
    pub(crate) conversation_id: String,
    pub(crate) session_id: String,
    pub(crate) leaf_id: Option<String>,
    pub(crate) fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ContinuationHandoffResponse {
    pub(crate) version: u8,
    pub(crate) prompt: String,
    pub(crate) prepared_id: String,
    pub(crate) source: ContinuationSourceRevision,
    pub(crate) expires_at: u64,
}

pub(crate) fn parse_continuation_handoff_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<ContinuationHandoffResponse, String> {
    if !status.is_success() {
        return Err(sidecar_error_text(status, body));
    }
    let response: ContinuationHandoffResponse = serde_json::from_str(body)
        .map_err(|_| "invalid continuation-handoff response".to_string())?;
    if response.version != 1
        || response.prepared_id.is_empty()
        || response.source.conversation_id.is_empty()
        || response.source.session_id.is_empty()
        || response.source.fingerprint.is_empty()
        || response.expires_at == 0
        || response.prompt.trim().is_empty()
        || response.prompt.chars().count() > CONTINUATION_HANDOFF_PROMPT_MAX_CHARS
    {
        return Err("invalid continuation-handoff response".to_string());
    }
    Ok(response)
}

/// Narrow authenticated programmatic actions; credentials never enter the webview.
#[tauri::command]
pub(crate) async fn agent_programmatic(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    request: serde_json::Value,
    expected_generation: u64,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = {
        let windows: State<Windows> = webview.state();
        let registry = windows.map.lock_or_recover();
        let pane =
            resolve_owned_pane(&registry, webview.label(), &pane_id).ok_or("session not ready")?;
        if pane.generation != expected_generation {
            return Err("project pane changed".to_string());
        }
        pane.session_id.clone().ok_or("session not ready")?
    };
    if request.to_string().len() > 2048 {
        return Err("programmatic request exceeds bounds".to_string());
    }
    let response = client
        .post(format!("{}/programmatic", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&request)
        .send()
        .await
        .map_err(|_| {
            "programmatic acknowledgement unknown; read the report before retrying".to_string()
        })?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| "programmatic response unavailable".to_string())?;
    if pane_session_for(&webview, &pane_id).as_deref() != Some(gg_sid.as_str()) {
        return Err("project pane changed; discard this response".to_string());
    }
    let value: serde_json::Value =
        serde_json::from_str(&body).map_err(|_| "invalid programmatic response".to_string())?;
    // Keep typed rejection/reconciliation receipts, including non-success HTTP responses.
    if !status.is_success() && value.get("ok").and_then(|v| v.as_bool()) != Some(false) {
        return Err(sidecar_error_text(status, &body));
    }
    Ok(value)
}

/// Proxy: synthesize a bounded continuation prompt for the authenticated pane.
#[tauri::command]
pub(crate) async fn agent_continuation_handoff(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    next_instruction: String,
) -> Result<ContinuationHandoffResponse, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!("{}/continuation-handoff", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "nextInstruction": next_instruction }))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_continuation_handoff_response(status, &body)
}

/// Preserve typed conflict/partial receipts instead of reducing them to error strings.
pub(crate) fn parse_continuation_commit_response(body: &str) -> Result<serde_json::Value, String> {
    let value: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "invalid continuation-commit response; outcome unknown".to_string())?;
    let outcome = value.get("outcome").and_then(|v| v.as_str());
    if !matches!(
        outcome,
        Some("accepted" | "rejected" | "partial" | "outcome-unknown")
    ) || value.get("operationId").and_then(|v| v.as_str()).is_none()
        || value.get("preparedId").and_then(|v| v.as_str()).is_none()
    {
        return Err("invalid continuation-commit response; outcome unknown".to_string());
    }
    Ok(value)
}

#[tauri::command]
pub(crate) async fn agent_commit_continuation(
    webview: WebviewWindow,
    client: tauri::State<'_, reqwest::Client>,
    pane_id: Option<String>,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!("{}/continuation-commit", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&request)
        .send()
        .await
        .map_err(|error| {
            format!("continuation outcome unknown; inspect the session before retry: {error}")
        })?;
    let body = response
        .text()
        .await
        .map_err(|error| format!("continuation outcome unknown: {error}"))?;
    parse_continuation_commit_response(&body)
}

pub(crate) fn parse_new_session_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    if !status.is_success() {
        let kind = if status.is_client_error() {
            "creation-rejected"
        } else {
            "outcome-unknown"
        };
        return Err(serde_json::json!({
            "kind": kind,
            "status": status.as_u16(),
            "message": sidecar_error_text(status, body),
        })
        .to_string());
    }
    let value = serde_json::from_str::<serde_json::Value>(body)
        .map_err(|_| "invalid new-session response".to_string())?;
    let operation_id = value
        .get("operationId")
        .and_then(|candidate| candidate.as_str())
        .filter(|candidate| !candidate.is_empty())
        .ok_or_else(|| "invalid new-session response: missing operationId".to_string())?;
    Ok(serde_json::json!({ "operationId": operation_id }))
}

/// Proxy: start a fresh session (clears history) for this window's project.
#[tauri::command]
pub(crate) async fn agent_new_session(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/new-session", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.unwrap_or_default();
    parse_new_session_response(status, &body)
}

/// Proxy: begin an OAuth login. Progress streams back via `agent-event`
/// (`auth_url`, `auth_status`, `auth_need_code`, `auth_done`, `auth_error`).
/// `account: "new"` registers another ChatGPT account or workspace.
#[tauri::command]
pub(crate) async fn agent_auth_oauth_start(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    provider: String,
    account: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let mut body = serde_json::json!({ "provider": provider });
    if let Some(account) = account {
        body["account"] = serde_json::Value::String(account);
    }
    let res = client
        .post(format!("{}/auth/oauth/start", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: end this window's waiting OAuth login (Cancel/Close in the dialog).
#[tauri::command]
pub(crate) async fn agent_auth_oauth_cancel(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/auth/oauth/cancel", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: submit a pasted OAuth code to an in-flight login.
#[tauri::command]
pub(crate) async fn agent_auth_oauth_code(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    code: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/auth/oauth/code", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: answer an MCP server's mid-tool-call request for user input.
///
/// `action` is `accept` | `decline` | `cancel`; `content` carries the filled
/// form and is only meaningful for `accept`.
#[tauri::command]
pub(crate) async fn agent_mcp_elicit(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    id: String,
    action: String,
    content: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = session_for(&webview).ok_or("session not ready")?;
    let res = client
        .post(format!(
            "{}/mcp/elicit/{}",
            sidecar_base(port),
            urlencoding(&id)
        ))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "action": action, "content": content }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

pub(crate) fn parse_ask_user_response(
    status: reqwest::StatusCode,
    body: &str,
) -> Result<serde_json::Value, String> {
    let value = parse_sidecar_json_response(status, body)?;
    if value.get("ok").and_then(serde_json::Value::as_bool) != Some(true)
        || value.get("error").is_some()
    {
        return Err("The question answer was not acknowledged.".to_string());
    }
    Ok(value)
}

pub(crate) async fn ask_user_response(res: reqwest::Response) -> Result<serde_json::Value, String> {
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_ask_user_response(status, &body)
}

/// Proxy: answer an `ask_user` question band.
///
/// `action` is `answer` | `cancel`; `answers` maps each question id to the
/// picked value (or values, for a multi-select). The turn is blocked on this,
/// so the webview must call it on every dismissal path too.
#[tauri::command]
pub(crate) async fn agent_ask_user(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    id: String,
    action: String,
    answers: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/ask/{}", sidecar_base(port), urlencoding(&id)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "action": action, "answers": answers }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    ask_user_response(res).await
}

/// Proxy: cancel one pending queued message by id. Returns
/// `{ cancelled, queued }`. A queued prompt waits until its own run starts and
/// can be cancelled until then; `cancelled: false` means that run already
/// started between render and click, which is a normal race, not an error.
#[tauri::command]
pub(crate) async fn agent_cancel_queued(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/queued/cancel", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: switch a queued message between steering this turn (`steer`) and
/// waiting for the next one (`next`). Returns `{ changed, queued }`.
#[tauri::command]
pub(crate) async fn agent_queued_mode(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    id: String,
    mode: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/queued/mode",
        &serde_json::json!({ "id": id, "mode": mode }),
    )
    .await
}

/// Proxy: stop the run and send this queued message as a fresh turn.
/// Returns `{ sent }`.
#[tauri::command]
pub(crate) async fn agent_queued_send_now(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/queued/send-now",
        &serde_json::json!({ "id": id }),
    )
    .await
}

/// Proxy: stop a background task by id. Returns `{ message }`.
#[tauri::command]
pub(crate) async fn agent_kill_task(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/kill", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: import a Claude Code / Codex / Cursor transcript into a resumable
/// GG Coder session. Returns the importer's typed result (`{ ok, ... }`),
/// including the failure case, so the webview can show the reason verbatim.
#[tauri::command]
pub(crate) async fn agent_import_transcript(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    path: String,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = session_for(&webview).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/import-transcript", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "path": path, "cwd": cwd }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: app-wide radio state — `{ stations, current, volume }`.
/// All windows share the daemon's single player, preventing duplicate audio.
#[tauri::command]
pub(crate) async fn agent_radio_state(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/radio", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: play a station by id, or stop with `station = "off"`. Returns
/// `{ current }` on success, an error message (e.g. no player installed) on 4xx.
#[tauri::command]
pub(crate) async fn agent_radio_set(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    station: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/radio", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "station": station }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("radio request failed")
            .to_string();
        return Err(msg);
    }
    Ok(body)
}

/// Proxy: set app-wide radio volume from 0 to 100.
#[tauri::command]
pub(crate) async fn agent_radio_volume(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    volume: f64,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/radio/volume", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "volume": volume }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("radio volume request failed")
            .to_string());
    }
    Ok(body)
}

/// Proxy: list this project's task list (the ~/.gg-tasks store for its cwd).
#[tauri::command]
pub(crate) async fn agent_tasks(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .get(format!("{}/tasks", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_sidecar_json_response(status, &body)
}

/// Proxy: the Git panel's data. Open issues and PRs on the project's GitHub
/// repo (null when `gh` can't answer), and the changed files with line counts.
#[tauri::command]
pub(crate) async fn agent_git_overview(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    sidecar_get_json(&webview, pane_id, &client, "/git/overview").await
}

/// Fetch the branch switcher's list for one session. Split from the command so
/// tests can drive it against a local listener.
pub(crate) async fn get_git_branches(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    query: Option<&str>,
    limit: Option<u32>,
) -> Result<serde_json::Value, String> {
    let mut params: Vec<(&str, String)> = Vec::new();
    if let Some(query) = query.filter(|query| !query.is_empty()) {
        params.push(("q", query.to_string()));
    }
    if let Some(limit) = limit {
        params.push(("limit", limit.to_string()));
    }
    let res = client
        .get(format!("{base_url}/git/branches"))
        .query(&params)
        .header("x-gg-session", session_id)
        .timeout(std::time::Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: one more page of the Git panel's GitHub list (`kind`) after `after`.
#[tauri::command]
pub(crate) async fn agent_git_github_page(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    kind: String,
    after: String,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    sidecar_get_json(&webview, pane_id, &client, &github_page_path(&kind, &after)).await
}

pub(crate) fn github_page_path(kind: &str, after: &str) -> String {
    format!(
        "/git/github-page?kind={}&after={}",
        urlencoding(kind),
        urlencoding(after)
    )
}

/// Proxy: local branches by recent use plus origin-only ones, for the switcher.
#[tauri::command]
pub(crate) async fn agent_git_branches(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    get_git_branches(
        &client,
        &sidecar_base(port),
        &gg_sid,
        query.as_deref(),
        limit,
    )
    .await
}

/// Ask the daemon to switch one session's project folder to `branch`. Split
/// from the command so tests can drive it against a local listener.
pub(crate) async fn post_git_switch(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    branch: &str,
) -> Result<serde_json::Value, String> {
    let res = client
        .post(format!("{base_url}/git/switch"))
        .header("x-gg-session", session_id)
        .json(&serde_json::json!({ "branch": branch }))
        // git itself may take up to 60 s on a large checkout.
        .timeout(std::time::Duration::from_secs(90))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

// Local Fork: pane-scoped like every other session proxy (a window holds several panes).
/// Proxy: what the Git panel's ship button would do now (commit, push, PR, pull).
#[tauri::command]
pub(crate) async fn agent_git_ship_state(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/git/ship", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: a PR card's live title and state (`GET /pr-status`). The sidecar
/// only hands GitHub PR links to `gh`.
#[tauri::command]
pub(crate) async fn agent_pr_status(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    url: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/pr-status", sidecar_base(port)))
        .query(&[("url", url.as_str())])
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: an AI commit message for the working tree's changes (a plain
/// fallback when the model can't write one).
#[tauri::command]
pub(crate) async fn agent_git_ship_message(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/git/ship/message", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: run the ship action the user confirmed. Git's own output comes back
/// in the body (`ok: false`) so the modal can show it.
#[tauri::command]
pub(crate) async fn agent_git_ship(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    kind: String,
    message: String,
    new_branch: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/git/ship", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "kind": kind, "message": message, "newBranch": new_branch }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the window's Feature map (`GET /feature-map`): the project's features, each with
/// what's wrong and the requests that fix it.
#[tauri::command]
pub(crate) async fn agent_feature_map(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/feature-map", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: note that one of the Feature map's actions was sent to the agent.
#[tauri::command]
pub(crate) async fn agent_feature_map_act(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    feature_id: String,
    action_id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/feature-map/act", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "featureId": feature_id, "actionId": action_id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// The sidecar route for a Fix all control (`pause`, `resume`, `stop`); None for anything else.
pub(crate) fn fix_all_control_path(action: &str) -> Option<&'static str> {
    match action {
        "pause" => Some("/feature-map/fix-all/pause"),
        "resume" => Some("/feature-map/fix-all/resume"),
        "stop" => Some("/feature-map/fix-all/stop"),
        _ => None,
    }
}

/// The body a Fix all control sends: only resume carries `confirmRestructure`.
pub(crate) fn fix_all_control_body(
    action: &str,
    confirm_restructure: Option<bool>,
) -> serde_json::Value {
    match (action, confirm_restructure) {
        ("resume", Some(confirm)) => serde_json::json!({ "confirmRestructure": confirm }),
        _ => serde_json::json!({}),
    }
}

// Local Fork: Fix all goes to the pane's own logical session, like the Feature map proxies.
async fn sidecar_post_fix_all(
    webview: &WebviewWindow,
    pane_id: Option<&str>,
    client: &reqwest::Client,
    path: &str,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let port = port_for(webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(webview, pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}{}", sidecar_base(port), path))
        .header("x-gg-session", &gg_sid)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the Feature map's Fix all run (`GET /feature-map/fix-all`), or what one would do.
#[tauri::command]
pub(crate) async fn agent_fix_all_state(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    sidecar_get_json(&webview, pane_id, &client, "/feature-map/fix-all").await
}

/// Proxy: start Fix all. A refused start comes back as Err with the reason.
#[tauri::command]
pub(crate) async fn agent_fix_all_start(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    sidecar_post_fix_all(
        &webview,
        pane_id.as_deref(),
        &client,
        "/feature-map/fix-all/start",
        serde_json::json!({}),
    )
    .await
}

/// Proxy: pause, resume (optionally past the restructure pause) or stop the Fix all run.
#[tauri::command]
pub(crate) async fn agent_fix_all_control(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    action: String,
    confirm_restructure: Option<bool>,
) -> Result<serde_json::Value, String> {
    let path = fix_all_control_path(&action).ok_or("unknown Fix all action")?;
    let body = fix_all_control_body(&action, confirm_restructure);
    sidecar_post_fix_all(&webview, pane_id.as_deref(), &client, path, body).await
}

/// Proxy: switch the pane's project to another branch (never forced). The
/// daemon refuses while an agent on that folder is working.
#[tauri::command]
pub(crate) async fn agent_git_switch_branch(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    branch: String,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_git_switch(&client, &sidecar_base(port), &gg_sid, &branch).await
}

/// Ask the daemon to create `branch` from the session's current HEAD and switch
/// to it, or with `check_only` just check the name. Split from the command so
/// tests can drive it against a local listener.
pub(crate) async fn post_git_create_branch(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    branch: &str,
    check_only: bool,
) -> Result<serde_json::Value, String> {
    let res = client
        .post(format!("{base_url}/git/branches/create"))
        .header("x-gg-session", session_id)
        .json(&serde_json::json!({ "branch": branch, "checkOnly": check_only }))
        // git itself may take up to 60 s on a large repo.
        .timeout(std::time::Duration::from_secs(90))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: create a branch for the pane's project (never overwriting one), or
/// check a name while the user types. The daemon refuses while an agent on
/// that folder is working.
#[tauri::command]
pub(crate) async fn agent_git_create_branch(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    branch: String,
    check_only: Option<bool>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_git_create_branch(
        &client,
        &sidecar_base(port),
        &gg_sid,
        &branch,
        check_only.unwrap_or(false),
    )
    .await
}

/// Proxy: re-read this pane's branch and uncommitted count now (window focus).
/// The daemon shares the read with every pane on the folder and pushes changes
/// as `extras` events, so this returns nothing.
#[tauri::command]
pub(crate) async fn agent_git_refresh(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<(), String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/git/refresh", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    if status.is_success() {
        return Ok(());
    }
    let body = res.json::<serde_json::Value>().await.ok();
    Err(sidecar_error_message(status, body.as_ref()))
}

/// Proxy: the project health checklist (`.gg-checklist.json` joined with the
/// built-in items and their current status). A corrupt record surfaces as Err.
#[tauri::command]
pub(crate) async fn agent_checklist(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .get(format!("{}/checklist", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_sidecar_json_response(status, &body)
}

/// Proxy: what this pane's session does with the project's verify plan
/// (`.gg/verify-plan.json`): applied, heuristics with a reason, or waiting for approval.
#[tauri::command]
pub(crate) async fn agent_verify_plan_status(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    sidecar_get_json(&webview, &pane_id, &client, "/verify-plan").await
}

/// Proxy: approve the verify-plan descriptor the user was shown. The daemon
/// re-reads the file and approves only if it still has this sha256.
#[tauri::command]
pub(crate) async fn agent_approve_verify_plan(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    descriptor_sha256: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        VERIFY_PLAN_APPROVE_ROUTE,
        &verify_plan_approve_body(&descriptor_sha256),
    )
    .await
}

pub(crate) const VERIFY_PLAN_APPROVE_ROUTE: &str = "/verify-plan/approve";

pub(crate) fn verify_plan_approve_body(descriptor_sha256: &str) -> serde_json::Value {
    serde_json::json!({ "descriptorSha256": descriptor_sha256 })
}

/// Proxy: run one task (`id`) or run-all (`all = true`, starting from the next
/// pending task). Progress streams back via `agent-event` (session_reset,
/// task_start, run_start/run_end, tasks_list, tasks_run_done).
#[tauri::command]
pub(crate) async fn agent_run_tasks(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    id: Option<String>,
    all: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!("{}/tasks/run", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id, "all": all }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_sidecar_json_response(status, &body)
}

/// Proxy: delete a task by id. Returns the remaining `{ tasks }`.
#[tauri::command]
pub(crate) async fn agent_delete_task(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!("{}/tasks/delete", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_sidecar_json_response(status, &body)
}

/// Proxy: switch project knowledge off (or back on) for this window's project.
/// Per user; the `.gg/knowledge/` files stay.
#[tauri::command]
pub(crate) async fn agent_set_knowledge_off(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    off: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/knowledge/switch",
        &serde_json::json!({ "off": off }),
    )
    .await
}

/// Proxy: accept the exact server-issued persisted plan checkpoint.
#[tauri::command]
pub(crate) async fn agent_accept_plan(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    daemon: tauri::State<'_, Daemon>,
    checkpoint_id: String,
    generation: u64,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let auth_token = daemon
        .auth_token
        .lock_or_recover()
        .clone()
        .ok_or("agent daemon authentication is not ready")?;
    let response = client
        .post(format!("{}/plan/accept", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .header("x-gg-daemon-token", auth_token)
        .json(&serde_json::json!({
            "checkpointId": checkpoint_id,
            "generation": generation,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_plan_mutation_response(status, &body)
}

/// Proxy: request revision of the exact persisted plan generation.
#[tauri::command]
pub(crate) async fn agent_revise_plan(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    daemon: tauri::State<'_, Daemon>,
    checkpoint_id: String,
    generation: u64,
    feedback: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let auth_token = daemon
        .auth_token
        .lock_or_recover()
        .clone()
        .ok_or("agent daemon authentication is not ready")?;
    let response = client
        .post(format!("{}/plan/revise", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .header("x-gg-daemon-token", auth_token)
        .json(&serde_json::json!({
            "checkpointId": checkpoint_id,
            "generation": generation,
            "feedback": feedback,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    parse_plan_mutation_response(status, &body)
}

pub(crate) fn parse_cancel_response(
    status: reqwest::StatusCode,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if status.is_success() {
        return Ok(body);
    }
    // Preserve the typed sidecar payload (cancel_failed, reason, runState) so
    // the webview can recover honestly instead of seeing only an HTTP code.
    Err(body.to_string())
}

/// Proxy: cancel the in-flight run and reject non-2xx acknowledgements.
#[tauri::command]
pub(crate) async fn agent_cancel(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    source: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!("{}/cancel", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "source": source }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    parse_cancel_response(status, body)
}

/// Proxy: retry only the Project Notes write for an already acknowledged cancellation.
#[tauri::command]
pub(crate) async fn agent_cancel_roadmap_status_retry(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let response = client
        .post(format!(
            "{}/cancel/roadmap-status/retry",
            sidecar_base(port)
        ))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    parse_cancel_response(status, body)
}

/// Proxy: ask Ken Kai (the read-only mentor agent). Reply streams back via the
/// `agent-event` event with `ken_`-prefixed types. Lazily boots Ken's session.
#[tauri::command]
pub(crate) async fn agent_ken_prompt(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    text: String,
    target: serde_json::Value,
) -> Result<(), String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/ken/prompt",
        &serde_json::json!({ "text": text, "target": target }),
    )
    .await
    .map(|_| ())
}

/// Proxy: cancel Ken's in-flight run (leaves GG Coder's run untouched).
#[tauri::command]
pub(crate) async fn agent_ken_cancel(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    ken: serde_json::Value,
) -> Result<(), String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/ken/cancel",
        &serde_json::json!({ "ken": ken }),
    )
    .await
    .map(|_| ())
}

pub(crate) async fn post_autopilot(
    client: &reqwest::Client,
    base_url: &str,
    session_id: &str,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let response = post_session_json(
        client,
        base_url,
        session_id,
        "/autopilot",
        &serde_json::json!({ "enabled": enabled }),
    )
    .await?;
    if response
        .get("autopilot")
        .and_then(|value| value.as_bool())
        .is_none()
        || response.get("error").is_some()
    {
        return Err("Invalid Autopilot response".to_string());
    }
    Ok(response)
}

/// Proxy: toggle autopilot (auto-review) for THIS window's project. Persisted
/// server-side in ~/.gg/gg-app.json keyed by cwd; returns `{ autopilot }`.
#[tauri::command]
pub(crate) async fn agent_autopilot_set(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_autopilot(&client, &sidecar_base(port), &gg_sid, enabled).await
}

/// Proxy: turn TLDR mode on or off. It is app-wide: the sidecar saves it and
/// applies it to every Code window.
#[tauri::command]
pub(crate) async fn agent_tldr_set(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/tldr",
        &serde_json::json!({ "enabled": enabled }),
    )
    .await
}

/// Proxy: run a command the user typed as `!cmd` in this pane's project.
/// `confirmed` is true only after the user approved this exact command; the
/// sidecar refuses unconfirmed runs unless the project is trusted.
#[tauri::command]
pub(crate) async fn agent_shell_run(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    id: String,
    command: String,
    confirmed: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/shell/run", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id, "command": command, "confirmed": confirmed }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: "Add folder" from the More panel. Returns `{ root, additionalRoots }`;
/// a folder that can't be added comes back as the sidecar's error message.
#[tauri::command]
pub(crate) async fn agent_add_dir(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    path: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = session_for(&webview).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/workspace/add-dir", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "path": path }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: "Remove folder" from the More panel. Returns `{ root, additionalRoots }`.
#[tauri::command]
pub(crate) async fn agent_remove_dir(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    path: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = session_for(&webview).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/workspace/remove-dir", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "path": path }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: stop a running `!cmd` and everything it started.
#[tauri::command]
pub(crate) async fn agent_shell_cancel(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/shell/cancel", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the `!` picker's commands for this project (history first, most used).
#[tauri::command]
pub(crate) async fn agent_shell_suggestions(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/shell/suggestions", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: read (`trusted: None`) or set whether this project runs the user's
/// `!` commands without asking. Returns `{ trusted }`.
#[tauri::command]
pub(crate) async fn agent_shell_trust(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    trusted: Option<bool>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let url = format!("{}/shell/trust", sidecar_base(port));
    let req = match trusted {
        Some(value) => client
            .post(url)
            .json(&serde_json::json!({ "trusted": value })),
        None => client.get(url),
    };
    let res = req
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: list workflow (prompt-template) slash commands.
#[tauri::command]
pub(crate) async fn agent_commands(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/commands", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: list the skills the message box's `$` picker offers.
#[tauri::command]
pub(crate) async fn agent_skills(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    sidecar_get_json(&webview, pane_id, &client, "/skills").await
}

/// Proxy: list models available to the logged-in providers.
#[tauri::command]
pub(crate) async fn agent_models(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/models", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: switch the active model. Returns the new provider/model + thinking state.
/// `confirm_paid` carries the user's explicit "yes, spend real money" for a
/// model that bills usage credits; the sidecar refuses such a switch without it.
#[tauri::command]
pub(crate) async fn agent_switch_model(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    model: String,
    confirm_paid: Option<bool>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/model", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({
            "model": model,
            "confirmPaid": confirm_paid.unwrap_or(false),
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: select GPT-6 Astra's OpenAI Codex context profile.
#[tauri::command]
pub(crate) async fn agent_set_context_profile(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    profile: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/context-profile",
        &serde_json::json!({ "profile": profile }),
    )
    .await
}

/// Proxy: pin Ken (mentor + autopilot) to a model, or clear the pin so he
/// follows GG Coder's model again. `model: None` clears. Returns
/// `{ kenProvider, kenModel, kenModelOverride }`.
#[tauri::command]
pub(crate) async fn agent_switch_ken_model(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/ken/model",
        &serde_json::json!({ "model": model }),
    )
    .await
}

/// Proxy: rewrite a draft prompt into a tighter, terminology-correct version
/// using the active model. Returns `{ enhanced, segments }`.
#[tauri::command]
pub(crate) async fn agent_enhance_prompt(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    text: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/enhance", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "text": text }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(body
            .get("error")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("Couldn't enhance the prompt. Your original draft has been kept.")
            .to_owned());
    }
    Ok(body)
}

/// Proxy: best-effort Anthropic prompt-cache prewarm (fire-and-forget; 202).
#[tauri::command]
pub(crate) async fn agent_prewarm(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<(), String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    client
        .post(format!("{}/prewarm", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Proxy: cycle the reasoning/thinking level to the next supported value.
/// Returns the new `{ thinkingLevel, supportedThinkingLevels }`.
#[tauri::command]
pub(crate) async fn agent_cycle_thinking(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/thinking", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: set the reasoning level directly. `level: None` turns thinking off.
/// The sidecar refuses a level the current model doesn't support (400).
#[tauri::command]
pub(crate) async fn agent_set_thinking(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    level: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    // Pane-scoped like agent_cycle_thinking: a split pane must change its own session.
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/thinking", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "level": level }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

pub(crate) fn copy_window_label(copy_id: &str) -> String {
    format!("copy-{copy_id}")
}

pub(crate) fn clone_pane_session_file(source: &Path, copy_id: &str) -> Result<PathBuf, String> {
    if !source.is_file() {
        return Err("the pane session is not available to copy".into());
    }
    let parent = source
        .parent()
        .ok_or("the pane session has no parent directory")?;
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("session");
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("jsonl");
    let destination = parent.join(format!("{stem}-copy-{copy_id}.{extension}"));
    if destination.exists() {
        return Ok(destination);
    }

    // Copy to a sibling temporary file, validate complete JSONL, assign the
    // duplicate a fresh durable session identity, then publish by atomic rename.
    // The caller only allows idle panes, so no session writer is active.
    let temporary = parent.join(format!(".{stem}-copy-{copy_id}.tmp"));
    std::fs::copy(source, &temporary).map_err(|error| error.to_string())?;
    let contents = std::fs::read_to_string(&temporary).map_err(|error| error.to_string())?;
    let parsed = (|| -> Option<String> {
        if !contents.ends_with('\n') {
            return None;
        }
        let first_newline = contents.find('\n')?;
        let mut header =
            serde_json::from_str::<serde_json::Value>(&contents[..first_newline]).ok()?;
        if header.get("type").and_then(|value| value.as_str()) != Some("session") {
            return None;
        }
        if !contents[first_newline + 1..]
            .lines()
            .all(|line| serde_json::from_str::<serde_json::Value>(line).is_ok())
        {
            return None;
        }
        header["id"] = serde_json::Value::String(copy_id.to_string());
        Some(format!("{}{}", header, &contents[first_newline..]))
    })();
    let Some(rewritten) = parsed else {
        let _ = std::fs::remove_file(&temporary);
        return Err("the pane session changed while it was being copied".into());
    };
    if let Err(error) = std::fs::write(&temporary, rewritten) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    std::fs::rename(&temporary, &destination).map_err(|error| {
        let _ = std::fs::remove_file(&temporary);
        error.to_string()
    })?;
    Ok(destination)
}

/// Prepare an owner-scoped copy. The source pane stays registered and running;
/// only its durable session file is snapshotted to a new path for the destination.
#[tauri::command]
pub(crate) async fn agent_pane_copy(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    client: tauri::State<'_, reqwest::Client>,
    pane_id: String,
    copy_id: String,
) -> Result<PreparedPaneCopy, String> {
    validate_pane_id(&pane_id)?;
    validate_pane_id(&copy_id)?;
    let owner = webview.label().to_string();

    if let Some(existing) = app
        .state::<PaneCopies>()
        .map
        .lock_or_recover()
        .operations
        .get(&(owner.clone(), copy_id.clone()))
        .cloned()
    {
        return Ok(PreparedPaneCopy {
            copy_id,
            window_label: existing.target_label,
            reused_window: true,
        });
    }

    let source = {
        let windows: State<Windows> = app.state();
        let registry = windows.map.lock_or_recover();
        resolve_owned_pane(&registry, &owner, &pane_id)
            .cloned()
            .ok_or_else(|| format!("pane '{pane_id}' does not exist in this window"))?
    };
    let session_id = source
        .session_id
        .clone()
        .ok_or("pane session is not ready")?;
    let state = sidecar_get_json(&webview, &pane_id, &client, "/state").await?;
    if state.get("running").and_then(|value| value.as_bool()) == Some(true)
        || state.get("runState").and_then(|value| value.as_str()) != Some("idle")
    {
        return Err("wait for the pane to finish before copying it".into());
    }
    let live_session_path = state
        .get("sessionPath")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| source.session_path.as_ref().map(PathBuf::from))
        .ok_or("pane session has not been persisted yet")?;

    {
        let windows: State<Windows> = app.state();
        let registry = windows.map.lock_or_recover();
        if !pane_identity_is_current(&registry, &owner, &pane_id, source.generation, &session_id) {
            return Err("pane changed while the copy was being prepared".into());
        }
    }

    let cloned_path = clone_pane_session_file(&live_session_path, &copy_id)?;
    let cwd = source.cwd.ok_or("pane has no project target")?;
    let restore = RestoreEntry {
        mode: source.mode,
        chat_agent: source.chat_agent,
        cwd: cwd.to_string_lossy().to_string(),
        session_path: Some(cloned_path.to_string_lossy().to_string()),
    };
    let target_label = {
        let copies: State<PaneCopies> = app.state();
        let mut registry = copies.map.lock_or_recover();
        let key = (owner.clone(), copy_id.clone());
        if let Some(existing) = registry.operations.get(&key) {
            return Ok(PreparedPaneCopy {
                copy_id,
                window_label: existing.target_label.clone(),
                reused_window: true,
            });
        }
        let label = copy_window_label(&copy_id);
        if app.get_webview_window(&label).is_some() || registry.target_owners.contains_key(&label) {
            let _ = std::fs::remove_file(&cloned_path);
            return Err("copy destination label is already in use".into());
        }
        registry.target_owners.insert(label.clone(), key.clone());
        registry.operations.insert(
            key,
            PaneCopyOperation {
                source_owner: owner,
                target_label: label.clone(),
                restore,
                cloned_session_path: Some(cloned_path),
                started: false,
            },
        );
        label
    };
    Ok(PreparedPaneCopy {
        copy_id,
        window_label: target_label,
        reused_window: false,
    })
}

pub(crate) async fn rollback_pane_copy(app: &tauri::AppHandle, operation: PaneCopyOperation) {
    remove_restore_target(
        &mut app.state::<RestoreTargets>().map.lock_or_recover(),
        &operation.target_label,
    );
    let panes = {
        let windows: State<Windows> = app.state();
        let mut registry = windows.map.lock_or_recover();
        take_window_panes(&mut registry, &operation.target_label)
    };
    let daemon_port = *app.state::<Daemon>().port.lock_or_recover();
    if let Some(port) = daemon_port {
        for pane in panes {
            if let Some(session_id) = pane.session_id {
                let _ = daemon_delete_session(app, port, &session_id).await;
            }
        }
    }
    if let Some(path) = operation.cloned_session_path {
        let _ = std::fs::remove_file(path);
    }
    if let Some(window) = app.get_webview_window(&operation.target_label) {
        app.state::<PaneCopies>()
            .map
            .lock_or_recover()
            .rolling_back
            .insert(operation.target_label.clone());
        let _ = window.close();
    }
}

/// Build/start the reserved destination. Retries with the same copy id focus the
/// already-started window instead of creating another one.
#[tauri::command]
pub(crate) async fn agent_pane_copy_startup(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    copy_id: String,
) -> Result<PaneCopyResult, String> {
    validate_pane_id(&copy_id)?;
    let owner = webview.label().to_string();
    let operation = app
        .state::<PaneCopies>()
        .map
        .lock_or_recover()
        .operations
        .get(&(owner.clone(), copy_id.clone()))
        .cloned()
        .ok_or("pane copy reservation does not exist")?;
    if operation.source_owner != owner {
        return Err("pane copy reservation belongs to another window".into());
    }
    if operation.started {
        if let Some(window) = app.get_webview_window(&operation.target_label) {
            let _ = window.set_focus();
            return Ok(PaneCopyResult {
                window_label: operation.target_label,
                reused_window: true,
            });
        }
        return Err("the copied window closed before startup completed".into());
    }

    register_restore_target(
        &mut app.state::<RestoreTargets>().map.lock_or_recover(),
        operation.target_label.clone(),
        operation.restore.clone(),
    );
    let window = match build_hidden_app_window(&app, &operation.target_label) {
        Ok(window) => window,
        Err(error) => {
            let removed = remove_copy_operation(
                &mut app.state::<PaneCopies>().map.lock_or_recover(),
                &owner,
                &copy_id,
            );
            if let Some(removed) = removed {
                rollback_pane_copy(&app, removed).await;
            }
            return Err(error);
        }
    };
    start_window_session(
        app.clone(),
        operation.target_label.clone(),
        operation.restore.mode,
        operation.restore.chat_agent,
        PathBuf::from(&operation.restore.cwd),
        operation.restore.session_path.clone(),
    );

    let mut startup_error = None;
    for _ in 0..600 {
        if app.get_webview_window(&operation.target_label).is_none() {
            startup_error = Some("copied window closed during startup".into());
            break;
        }
        let status = {
            let windows: State<Windows> = app.state();
            let registry = windows.map.lock_or_recover();
            pane_startup_status(&registry, &operation.target_label, PRIMARY_PANE_ID).ok()
        };
        if let Some(status) = status {
            if let Some(error) = status.error {
                startup_error = Some(error);
                break;
            }
            if status.ready && port_for(&webview).is_some() {
                let marked_started = app
                    .state::<PaneCopies>()
                    .map
                    .lock_or_recover()
                    .operations
                    .get_mut(&(owner.clone(), copy_id.clone()))
                    .map(|operation| operation.started = true)
                    .is_some();
                if !marked_started {
                    startup_error = Some("copy was closed during startup".into());
                    break;
                }
                let _ = window.show();
                let _ = window.set_focus();
                snapshot_workspace(&app);
                broadcast_window_order(&app);
                return Ok(PaneCopyResult {
                    window_label: operation.target_label,
                    reused_window: false,
                });
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    let removed = remove_copy_operation(
        &mut app.state::<PaneCopies>().map.lock_or_recover(),
        &owner,
        &copy_id,
    );
    if let Some(removed) = removed {
        rollback_pane_copy(&app, removed).await;
    }
    Err(startup_error.unwrap_or_else(|| "copied pane did not start in time".into()))
}

/// Consume-once destination hydration. A source or unrelated window cannot read
/// the target because ownership is looked up from the calling webview label.
#[tauri::command]
pub(crate) fn agent_pane_copy_restore(webview: WebviewWindow) -> Option<RestoreEntry> {
    let copies: State<PaneCopies> = webview.state();
    let targets: State<RestoreTargets> = webview.state();
    let copies = copies.map.lock_or_recover();
    let mut targets = targets.map.lock_or_recover();
    consume_copy_restore_target(&copies, &mut targets, webview.label())
}

#[tauri::command]
pub(crate) async fn agent_pane_copy_rollback(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    copy_id: String,
) -> Result<(), String> {
    validate_pane_id(&copy_id)?;
    let operation = remove_copy_operation(
        &mut app.state::<PaneCopies>().map.lock_or_recover(),
        webview.label(),
        &copy_id,
    );
    if let Some(operation) = operation {
        rollback_pane_copy(&app, operation).await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn agent_pane_create(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    pane_id: String,
    mode: WorkspaceMode,
    chat_agent: ChatAgent,
    cwd: String,
    session_path: Option<String>,
) -> Result<u64, String> {
    let label = webview.label().to_string();
    let generation = {
        let windows: State<Windows> = app.state();
        let mut registry = windows.map.lock_or_recover();
        create_pane_target(
            &mut registry,
            &label,
            &pane_id,
            mode,
            chat_agent,
            PathBuf::from(&cwd),
            session_path.clone(),
        )?
    };
    let _ = launch_pane_session(
        app,
        label,
        pane_id,
        mode,
        chat_agent,
        PathBuf::from(cwd),
        session_path,
        generation,
    );
    Ok(generation)
}

#[tauri::command]
pub(crate) fn agent_pane_restore(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    pane_id: String,
    mode: WorkspaceMode,
    chat_agent: ChatAgent,
    cwd: String,
    session_path: Option<String>,
) -> Result<u64, String> {
    let label = webview.label().to_string();
    let (generation, created, replaced_session_id) = {
        let windows: State<Windows> = app.state();
        let mut registry = windows.map.lock_or_recover();
        restore_pane_target(
            &mut registry,
            &label,
            &pane_id,
            mode,
            chat_agent,
            PathBuf::from(&cwd),
            session_path.clone(),
        )?
    };
    if let (Some(port), Some(session_id)) = (port_for(&webview), replaced_session_id) {
        let app_for_dispose = app.clone();
        // The replacement generation is already authoritative. Disposal is best-effort so a
        // stale daemon runtime cannot block launching or hydrating the selected saved session.
        tauri::async_runtime::spawn(async move {
            let _ = daemon_delete_session(&app_for_dispose, port, &session_id).await;
        });
    }
    if created {
        let _ = launch_pane_session(
            app,
            label,
            pane_id,
            mode,
            chat_agent,
            PathBuf::from(cwd),
            session_path,
            generation,
        );
    }
    Ok(generation)
}

#[tauri::command]
pub(crate) async fn agent_pane_dispose(
    webview: WebviewWindow,
    app: tauri::AppHandle,
    pane_id: String,
    generation: Option<u64>,
) -> Result<(), String> {
    let pane = {
        let windows: State<Windows> = app.state();
        let registry = windows.map.lock_or_recover();
        pane_disposal_target(&registry, webview.label(), &pane_id, false, generation)?
    };
    let deletion_result = match (port_for(&webview), pane.session_id.as_deref()) {
        (Some(port), Some(id)) => daemon_delete_session(&app, port, id).await,
        (None, Some(_)) => Err("agent daemon is unavailable; pane session was not disposed".into()),
        (_, None) => Ok(()),
    };
    let disposed = {
        let windows: State<Windows> = app.state();
        let mut registry = windows.map.lock_or_recover();
        complete_pane_disposal(
            &mut registry,
            webview.label(),
            &pane_id,
            pane.generation,
            deletion_result,
        )
    };
    if disposed.is_ok() {
        // Every sidebar stops showing the closed pane's session as open.
        crate::window_sessions::remove_pane_session(&app, webview.label(), &pane_id);
    }
    disposed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fix_all_controls_map_to_their_routes_only() {
        assert_eq!(
            fix_all_control_path("pause"),
            Some("/feature-map/fix-all/pause")
        );
        assert_eq!(
            fix_all_control_path("resume"),
            Some("/feature-map/fix-all/resume")
        );
        assert_eq!(
            fix_all_control_path("stop"),
            Some("/feature-map/fix-all/stop")
        );
        assert_eq!(fix_all_control_path("start"), None);
        assert_eq!(fix_all_control_path("../cancel"), None);
        assert_eq!(
            fix_all_control_body("resume", Some(true)),
            serde_json::json!({ "confirmRestructure": true })
        );
        assert_eq!(
            fix_all_control_body("pause", Some(true)),
            serde_json::json!({})
        );
        assert_eq!(fix_all_control_body("resume", None), serde_json::json!({}));
    }

    // Local Fork: upstream's accept_plan_error_surfaces_sidecar_message_or_status is replaced by the
    // plan_mutation_response_* tests below. The fork returns a structured PlanMutationError and the
    // frontend turns it into the message (covered by gg-app/src/agent-pane-client.test.ts).

    fn context_profile_proxy_result(
        status: reqwest::StatusCode,
        response_body: &str,
    ) -> Result<serde_json::Value, String> {
        session_json_proxy_result(
            status,
            response_body,
            "/context-profile",
            serde_json::json!({ "profile": "experimental" }),
        )
    }

    fn session_json_proxy_result(
        status: reqwest::StatusCode,
        response_body: &str,
        route: &'static str,
        request_body: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use std::io::{Read, Write};
        let expected_body = request_body.to_string();

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response_body = response_body.to_string();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            loop {
                let mut chunk = [0_u8; 4096];
                let read = stream.read(&mut chunk).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
                let text = String::from_utf8_lossy(&request);
                let Some(header_end) = text.find("\r\n\r\n") else {
                    continue;
                };
                let content_length = text[..header_end]
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length: ")
                            .and_then(|value| value.parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                if request.len() >= header_end + 4 + content_length {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&request);
            let request_lower = request.to_ascii_lowercase();
            assert!(request.starts_with(&format!("POST {route} HTTP/1.1")));
            assert!(request_lower.contains("x-gg-session: pane-session"));
            assert!(request_lower.contains("x-gg-token: daemon-token"));
            assert!(request.contains(&expected_body));

            let response = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("Unknown"),
                response_body.len(),
                response_body,
            );
            stream.write_all(response.as_bytes()).unwrap();
        });

        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("x-gg-token", "daemon-token".parse().unwrap());
        let client = http_client_builder()
            .default_headers(headers)
            .build()
            .unwrap();
        let result = if route == "/autopilot" {
            tauri::async_runtime::block_on(post_autopilot(
                &client,
                &format!("http://{address}"),
                "pane-session",
                request_body["enabled"].as_bool().unwrap(),
            ))
        } else {
            tauri::async_runtime::block_on(post_session_json(
                &client,
                &format!("http://{address}"),
                "pane-session",
                route,
                &request_body,
            ))
        };
        server.join().unwrap();
        result
    }

    #[test]
    fn agent_autopilot_set_validates_confirmations_and_errors() {
        for enabled in [true, false] {
            let response = serde_json::json!({ "autopilot": enabled });
            assert_eq!(
                session_json_proxy_result(
                    reqwest::StatusCode::OK,
                    &response.to_string(),
                    "/autopilot",
                    serde_json::json!({ "enabled": true })
                ),
                Ok(response)
            );
        }
        assert_eq!(
            session_json_proxy_result(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"configuration refresh in progress"}"#,
                "/autopilot",
                serde_json::json!({ "enabled": true })
            ),
            Err("configuration refresh in progress".into())
        );
        for body in [
            "{}",
            "null",
            r#"{"autopilot":"true"}"#,
            r#"{"autopilot":1}"#,
        ] {
            assert_eq!(
                session_json_proxy_result(
                    reqwest::StatusCode::OK,
                    body,
                    "/autopilot",
                    serde_json::json!({ "enabled": true })
                ),
                Err("Invalid Autopilot response".into())
            );
        }
    }

    fn git_branches_proxy_result(
        query: Option<&str>,
        limit: Option<u32>,
        expected_path: &'static str,
        status: reqwest::StatusCode,
        response_body: &'static str,
    ) -> Result<serde_json::Value, String> {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            while !String::from_utf8_lossy(&request).contains("\r\n\r\n") {
                let mut chunk = [0_u8; 4096];
                let read = stream.read(&mut chunk).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
            }
            let request = String::from_utf8_lossy(&request);
            let request_lower = request.to_ascii_lowercase();
            assert!(
                request.starts_with(&format!("GET {expected_path} HTTP/1.1")),
                "unexpected request: {request}"
            );
            assert!(request_lower.contains("x-gg-session: pane-session"));
            assert!(request_lower.contains("x-gg-token: daemon-token"));

            let response = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("Unknown"),
                response_body.len(),
                response_body,
            );
            stream.write_all(response.as_bytes()).unwrap();
        });

        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("x-gg-token", "daemon-token".parse().unwrap());
        let client = http_client_builder()
            .default_headers(headers)
            .build()
            .unwrap();
        let result = tauri::async_runtime::block_on(get_git_branches(
            &client,
            &format!("http://{address}"),
            "pane-session",
            query,
            limit,
        ));
        server.join().unwrap();
        result
    }

    #[test]
    fn git_branches_sends_query_limit_and_session() {
        let body = r#"{"status":"not-a-repo"}"#;
        assert_eq!(
            git_branches_proxy_result(
                Some("feat/x y"),
                Some(7),
                "/git/branches?q=feat%2Fx+y&limit=7",
                reqwest::StatusCode::OK,
                body,
            ),
            Ok(serde_json::json!({ "status": "not-a-repo" }))
        );
        assert_eq!(
            git_branches_proxy_result(None, None, "/git/branches", reqwest::StatusCode::OK, body),
            Ok(serde_json::json!({ "status": "not-a-repo" }))
        );
        assert_eq!(
            git_branches_proxy_result(
                Some(""),
                Some(50),
                "/git/branches?limit=50",
                reqwest::StatusCode::OK,
                body,
            ),
            Ok(serde_json::json!({ "status": "not-a-repo" }))
        );
    }

    #[test]
    fn git_branches_passes_through_daemon_errors() {
        assert_eq!(
            git_branches_proxy_result(
                None,
                None,
                "/git/branches",
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"Could not read this project's branches"}"#,
            ),
            Err("Could not read this project's branches".into())
        );
    }

    #[test]
    fn git_branches_propagates_transport_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            drop(listener.accept().unwrap());
        });
        let client = http_client_builder().build().unwrap();
        let result = tauri::async_runtime::block_on(get_git_branches(
            &client,
            &format!("http://{address}"),
            "pane-session",
            None,
            None,
        ));
        server.join().unwrap();
        assert!(result.is_err());
    }

    /// Run `post_git_switch` against a one-shot listener; returns the result
    /// and the raw request it received.
    fn git_switch_proxy_result(
        status: reqwest::StatusCode,
        response_body: &'static str,
    ) -> (Result<serde_json::Value, String>, String) {
        let (address, server) = one_shot_json_listener(status, response_body);
        let result = tauri::async_runtime::block_on(post_git_switch(
            &token_client(),
            &format!("http://{address}"),
            "pane-session",
            "feature/x",
        ));
        let request = server.join().unwrap();
        (result, request)
    }

    /// Run `post_git_create_branch` against a one-shot listener; returns the
    /// result and the raw request it received.
    fn git_create_proxy_result(
        status: reqwest::StatusCode,
        response_body: &'static str,
        check_only: bool,
    ) -> (Result<serde_json::Value, String>, String) {
        let (address, server) = one_shot_json_listener(status, response_body);
        let result = tauri::async_runtime::block_on(post_git_create_branch(
            &token_client(),
            &format!("http://{address}"),
            "pane-session",
            "feature/new",
            check_only,
        ));
        let request = server.join().unwrap();
        (result, request)
    }

    fn token_client() -> reqwest::Client {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("x-gg-token", "daemon-token".parse().unwrap());
        http_client_builder()
            .default_headers(headers)
            .build()
            .unwrap()
    }

    /// Answer one request with `status`/`response_body`; the handle yields the
    /// raw request text.
    fn one_shot_json_listener(
        status: reqwest::StatusCode,
        response_body: &'static str,
    ) -> (std::net::SocketAddr, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            loop {
                let text = String::from_utf8_lossy(&request).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text
                        .to_ascii_lowercase()
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("content-length:")
                                .map(str::trim)
                                .map(String::from)
                        })
                        .and_then(|value| value.parse::<usize>().ok())
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
                let mut chunk = [0_u8; 4096];
                let read = stream.read(&mut chunk).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
            }
            let response = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("Unknown"),
                response_body.len(),
                response_body,
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&request).to_string()
        });
        (address, server)
    }

    #[test]
    fn history_preview_sends_the_daemon_secret_and_no_session() {
        let client = http_client_builder().build().unwrap();
        let token = Mutex::new(Some("secret".to_string()));
        let req = history_preview_request(&client, &token, 4242, "/s/a b.jsonl", "/work")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            req.url().as_str(),
            "http://127.0.0.1:4242/history-preview?path=/s/a%20b.jsonl&cwd=/work"
        );
        assert_eq!(req.headers()["x-gg-daemon-token"], "secret");
        assert!(req.headers().get("x-gg-session").is_none());
        let missing = Mutex::new(None);
        assert!(history_preview_request(&client, &missing, 4242, "/s/a.jsonl", "/work").is_err());
    }

    // Upstream 0.159 proxies, moved onto the originating pane's session: each
    // must reach the daemon with that pane's `x-gg-session`, never the window's.
    #[test]
    fn upstream_session_posts_carry_the_pane_session() {
        let cases = [
            (
                "/queued/mode",
                serde_json::json!({ "id": "q1", "mode": "steer" }),
            ),
            ("/queued/send-now", serde_json::json!({ "id": "q1" })),
            ("/knowledge/switch", serde_json::json!({ "off": true })),
            ("/tldr", serde_json::json!({ "enabled": false })),
            (
                "/mcp/import",
                serde_json::json!({
                    "items": [{ "app": "claude", "name": "fs" }],
                    "scope": "project",
                    "cwd": "/work"
                }),
            ),
        ];
        for (route, body) in cases {
            let (address, server) =
                one_shot_json_listener(reqwest::StatusCode::OK, r#"{"ok":true}"#);
            let result = tauri::async_runtime::block_on(post_session_json(
                &token_client(),
                &format!("http://{address}"),
                "pane-session",
                route,
                &body,
            ));
            let request = server.join().unwrap();
            let lower = request.to_ascii_lowercase();
            assert_eq!(result, Ok(serde_json::json!({ "ok": true })), "{route}");
            assert!(
                request.starts_with(&format!("POST {route} HTTP/1.1")),
                "unexpected request: {request}"
            );
            assert!(lower.contains("x-gg-session: pane-session"), "{route}");
            assert!(lower.contains("x-gg-token: daemon-token"), "{route}");
            assert!(request.ends_with(&body.to_string()), "{route}: {request}");
        }
    }

    #[test]
    fn upstream_session_reads_carry_the_pane_session() {
        let github = github_page_path("pulls", "cursor/2&2");
        assert_eq!(github, "/git/github-page?kind=pulls&after=cursor/2%262");
        let cases: [(&str, &[(&str, &str)], String); 3] = [
            ("/skills", &[], "/skills".to_string()),
            (
                "/mcp/import-sources",
                &[("cwd", "/work/my proj")],
                "/mcp/import-sources?cwd=%2Fwork%2Fmy+proj".to_string(),
            ),
            (github.as_str(), &[], github.clone()),
        ];
        for (path, query, expected) in cases {
            let (address, server) =
                one_shot_json_listener(reqwest::StatusCode::OK, r#"{"ok":true}"#);
            let result = tauri::async_runtime::block_on(get_session_json(
                &token_client(),
                &format!("http://{address}"),
                "pane-session",
                path,
                query,
            ));
            let request = server.join().unwrap();
            let lower = request.to_ascii_lowercase();
            assert_eq!(result, Ok(serde_json::json!({ "ok": true })), "{path}");
            assert!(
                request.starts_with(&format!("GET {expected} HTTP/1.1")),
                "unexpected request: {request}"
            );
            assert!(lower.contains("x-gg-session: pane-session"), "{path}");
            assert!(lower.contains("x-gg-token: daemon-token"), "{path}");
        }
    }

    #[test]
    fn git_switch_sends_branch_with_session_and_token() {
        let body = r#"{"status":"switched","from":"main","to":"feature/x","trackedRemote":null,"carriedChanges":false}"#;
        let (result, request) = git_switch_proxy_result(reqwest::StatusCode::OK, body);
        assert_eq!(
            result,
            Ok(serde_json::json!({
                "status": "switched",
                "from": "main",
                "to": "feature/x",
                "trackedRemote": null,
                "carriedChanges": false
            }))
        );
        let lower = request.to_ascii_lowercase();
        assert!(
            request.starts_with("POST /git/switch HTTP/1.1"),
            "unexpected request: {request}"
        );
        assert!(lower.contains("x-gg-session: pane-session"));
        assert!(lower.contains("x-gg-token: daemon-token"));
        assert!(lower.contains("content-type: application/json"));
        assert!(
            request.ends_with(r#"{"branch":"feature/x"}"#),
            "unexpected body: {request}"
        );
    }

    #[test]
    fn git_switch_passes_through_refusals_and_daemon_errors() {
        let busy = r#"{"status":"busy","reason":"An agent is working","panes":["Fix login"]}"#;
        assert_eq!(
            git_switch_proxy_result(reqwest::StatusCode::OK, busy).0,
            Ok(serde_json::json!({
                "status": "busy",
                "reason": "An agent is working",
                "panes": ["Fix login"]
            }))
        );
        assert_eq!(
            git_switch_proxy_result(
                reqwest::StatusCode::BAD_REQUEST,
                r#"{"error":"That isn't a valid branch name."}"#,
            )
            .0,
            Err("That isn't a valid branch name.".into())
        );
        assert_eq!(
            git_switch_proxy_result(
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"Could not switch to feature/x"}"#,
            )
            .0,
            Err("Could not switch to feature/x".into())
        );
    }

    #[test]
    fn git_switch_propagates_transport_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            drop(listener.accept().unwrap());
        });
        let client = http_client_builder().build().unwrap();
        let result = tauri::async_runtime::block_on(post_git_switch(
            &client,
            &format!("http://{address}"),
            "pane-session",
            "main",
        ));
        server.join().unwrap();
        assert!(result.is_err());
    }

    #[test]
    fn git_create_sends_branch_and_flag_with_session_and_token() {
        let body = r#"{"status":"created","from":"main","to":"feature/new","carriedChanges":true}"#;
        let (result, request) = git_create_proxy_result(reqwest::StatusCode::OK, body, false);
        assert_eq!(
            result,
            Ok(serde_json::json!({
                "status": "created",
                "from": "main",
                "to": "feature/new",
                "carriedChanges": true
            }))
        );
        let lower = request.to_ascii_lowercase();
        assert!(
            request.starts_with("POST /git/branches/create HTTP/1.1"),
            "unexpected request: {request}"
        );
        assert!(lower.contains("x-gg-session: pane-session"));
        assert!(lower.contains("x-gg-token: daemon-token"));
        assert!(lower.contains("content-type: application/json"));
        assert!(
            request.ends_with(r#"{"branch":"feature/new","checkOnly":false}"#),
            "unexpected body: {request}"
        );

        let available = r#"{"status":"available","branch":"feature/new"}"#;
        let (result, request) = git_create_proxy_result(reqwest::StatusCode::OK, available, true);
        assert_eq!(
            result,
            Ok(serde_json::json!({ "status": "available", "branch": "feature/new" }))
        );
        assert!(
            request.ends_with(r#"{"branch":"feature/new","checkOnly":true}"#),
            "unexpected body: {request}"
        );
    }

    #[test]
    fn git_create_passes_through_refusals_and_daemon_errors() {
        let busy = r#"{"status":"busy","reason":"An agent is working","panes":["Fix login"]}"#;
        assert_eq!(
            git_create_proxy_result(reqwest::StatusCode::OK, busy, false).0,
            Ok(serde_json::json!({
                "status": "busy",
                "reason": "An agent is working",
                "panes": ["Fix login"]
            }))
        );
        let taken = r#"{"status":"taken","reason":"That name is taken."}"#;
        assert_eq!(
            git_create_proxy_result(reqwest::StatusCode::OK, taken, false).0,
            Ok(serde_json::json!({ "status": "taken", "reason": "That name is taken." }))
        );
        assert_eq!(
            git_create_proxy_result(
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"Could not create feature/new"}"#,
                false,
            )
            .0,
            Err("Could not create feature/new".into())
        );
    }

    #[test]
    fn git_create_propagates_transport_failure() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            drop(listener.accept().unwrap());
        });
        let client = http_client_builder().build().unwrap();
        let result = tauri::async_runtime::block_on(post_git_create_branch(
            &client,
            &format!("http://{address}"),
            "pane-session",
            "fresh",
            false,
        ));
        server.join().unwrap();
        assert!(result.is_err());
    }

    #[test]
    fn agent_autopilot_set_propagates_transport_rejection() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            drop(listener.accept().unwrap());
        });
        let client = http_client_builder().build().unwrap();
        let result = tauri::async_runtime::block_on(post_autopilot(
            &client,
            &format!("http://{address}"),
            "pane-session",
            true,
        ));
        server.join().unwrap();
        assert!(result.is_err());
    }

    #[test]
    fn agent_switch_ken_model_propagates_http_errors() {
        for (status, message) in [
            (
                reqwest::StatusCode::CONFLICT,
                "cannot switch Ken's model while running",
            ),
            (reqwest::StatusCode::NOT_FOUND, "unknown model: missing"),
        ] {
            assert_eq!(
                session_json_proxy_result(
                    status,
                    &serde_json::json!({ "error": message }).to_string(),
                    "/ken/model",
                    serde_json::json!({ "model": "missing" })
                ),
                Err(message.to_string())
            );
        }
    }

    #[test]
    fn agent_switch_ken_model_posts_pin_and_clear() {
        for model in [Some("gpt"), None] {
            let result = serde_json::json!({ "kenProvider": "openai", "kenModel": "gpt", "kenModelOverride": model.is_some() });
            assert_eq!(
                session_json_proxy_result(
                    reqwest::StatusCode::OK,
                    &result.to_string(),
                    "/ken/model",
                    serde_json::json!({ "model": model })
                ),
                Ok(result)
            );
        }
    }

    #[test]
    fn agent_approve_verify_plan_posts_the_shown_hash() {
        let sha = "a".repeat(64);
        let result =
            serde_json::json!({ "ok": true, "status": { "state": "plan", "reason": null } });
        assert_eq!(
            session_json_proxy_result(
                reqwest::StatusCode::OK,
                &result.to_string(),
                VERIFY_PLAN_APPROVE_ROUTE,
                verify_plan_approve_body(&sha),
            ),
            Ok(result)
        );
        assert_eq!(
            session_json_proxy_result(
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"Could not save the approval: disk full"}"#,
                VERIFY_PLAN_APPROVE_ROUTE,
                verify_plan_approve_body(&sha),
            ),
            Err("Could not save the approval: disk full".to_string())
        );
    }

    #[test]
    fn agent_set_context_profile_posts_authenticated_pane_request() {
        assert_eq!(
            context_profile_proxy_result(
                reqwest::StatusCode::OK,
                r#"{"openAICodexContextProfile":"experimental"}"#,
            ),
            Ok(serde_json::json!({ "openAICodexContextProfile": "experimental" }))
        );
    }

    #[test]
    fn agent_set_context_profile_propagates_sidecar_conflict() {
        assert_eq!(
            context_profile_proxy_result(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"Cannot change context mode while the agent is running."}"#,
            ),
            Err("Cannot change context mode while the agent is running.".to_string())
        );
    }

    fn prompt_proxy_result(
        status: reqwest::StatusCode,
        body: &str,
    ) -> Result<PromptSubmissionResult, PromptSubmissionFailure> {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response_body = body.to_string();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = [0_u8; 4096];
            let read = stream.read(&mut request).unwrap();
            let request = String::from_utf8_lossy(&request[..read]);
            assert!(request.starts_with("POST /prompt HTTP/1.1"));
            assert!(request.contains("x-gg-session: test-session"));

            let response = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("Unknown"),
                response_body.len(),
                response_body,
            );
            stream.write_all(response.as_bytes()).unwrap();
        });

        let client = http_client_builder().build().unwrap();
        let endpoint = format!("http://{address}/prompt");
        let result = tauri::async_runtime::block_on(post_sidecar_prompt(
            &client,
            &endpoint,
            "test-session",
            "Ship the fix".to_string(),
            Some(serde_json::json!([])),
            Some(serde_json::json!({ "kenSent": true })),
        ));
        server.join().unwrap();
        result
    }

    #[test]
    fn prompt_proxy_preserves_direct_and_queued_sidecar_202_results() {
        assert_eq!(
            prompt_proxy_result(
                reqwest::StatusCode::ACCEPTED,
                r#"{"queued":false,"count":0}"#,
            ),
            Ok(PromptSubmissionResult {
                queued: false,
                count: 0,
                queue_id: None,
                steers: None,
            })
        );
        for steers in [false, true] {
            let result = prompt_proxy_result(
                reqwest::StatusCode::ACCEPTED,
                &format!(r#"{{"queued":true,"count":2,"queueId":"q19","steers":{steers}}}"#),
            );
            assert_eq!(
                result,
                Ok(PromptSubmissionResult {
                    queued: true,
                    count: 2,
                    queue_id: Some("q19".to_string()),
                    steers: Some(steers),
                })
            );
            assert_eq!(
                serde_json::to_value(result.unwrap()).unwrap(),
                serde_json::json!({ "queued": true, "count": 2, "queueId": "q19", "steers": steers })
            );
        }
    }

    #[test]
    fn prompt_proxy_preserves_only_known_pre_execution_rejections() {
        for (status, code) in [
            (400, "invalid_programmatic_selection"),
            (400, "command_input_not_allowed"),
            (409, "programmatic_execution_busy"),
            (403, "programmatic_execution_plan_mode"),
        ] {
            let body = serde_json::json!({"error": code, "message": "Wait for the current run.", "history": "private", "token": "private"}).to_string();
            let failure =
                prompt_proxy_result(reqwest::StatusCode::from_u16(status).unwrap(), &body)
                    .unwrap_err();
            assert_eq!(
                serde_json::to_value(failure).unwrap(),
                serde_json::json!({
                    "category": "rejected", "code": code, "message": "Wait for the current run."
                })
            );
        }
        let body =
            serde_json::json!({"error": "programmatic_execution_busy", "message": "x".repeat(257)})
                .to_string();
        let failure =
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, &body).unwrap_err();
        assert_eq!(
            serde_json::to_value(failure).unwrap()["message"],
            "Opportunity run rejected before execution. Refresh the report before retrying."
        );
        assert!(matches!(
            parse_prompt_submission_response(reqwest::StatusCode::OK, "not json"),
            Err(PromptSubmissionFailure::Unknown(_))
        ));
        assert!(matches!(
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, "not json"),
            Err(PromptSubmissionFailure::Unknown(_))
        ));
        assert!(matches!(
            parse_prompt_submission_response(
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"programmatic_execution_busy","message":"Wait"}"#
            ),
            Err(PromptSubmissionFailure::Unknown(_))
        ));
    }

    #[test]
    fn parse_prompt_submission_maps_session_and_workflow_busy_conflicts_to_rejected() {
        // The mutation-lock conflict carries only an owner, never a user message.
        let body = r#"{"error":"session_mutation_in_progress","owner":{"operationId":"op-1","kind":"prompt-start"}}"#;
        let failure =
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, body).unwrap_err();
        assert_eq!(
            serde_json::to_value(failure).unwrap(),
            serde_json::json!({
                "category": "rejected", "code": "session_mutation_in_progress",
                "message": "Another change to this session was still finishing, so this message wasn't sent. Send it again."
            })
        );
        let body = r#"{"error":"workflow_busy","message":"Wait for the current work to finish, then try again. This request was not added to a waiting list."}"#;
        let failure =
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, body).unwrap_err();
        assert_eq!(
            serde_json::to_value(failure).unwrap(),
            serde_json::json!({
                "category": "rejected", "code": "workflow_busy",
                "message": "Wait for the current work to finish, then try again. This request was not added to a waiting list."
            })
        );
        // Only the 409 pairing is definitive.
        for status in [
            reqwest::StatusCode::BAD_REQUEST,
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
        ] {
            for code in ["session_mutation_in_progress", "workflow_busy"] {
                let body = serde_json::json!({"error": code, "message": "Wait."}).to_string();
                assert!(matches!(
                    parse_prompt_submission_response(status, &body),
                    Err(PromptSubmissionFailure::Unknown(_))
                ));
            }
        }
    }

    #[test]
    fn parse_prompt_submission_maps_fix_all_hold_to_rejected() {
        let message = "Fix all is working in this folder, so a message or command now would get mixed into its fixes. Pause it first.";
        let body = serde_json::json!({"error": "fix_all_running", "message": message}).to_string();
        assert_eq!(
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, &body).unwrap_err(),
            PromptSubmissionFailure::Rejected {
                category: "rejected",
                code: "fix_all_running".to_string(),
                message: message.to_string(),
            }
        );
        // An unusable sidecar message falls back to the proxy's own wording.
        let body = r#"{"error":"fix_all_running","message":"private\nhistory"}"#;
        assert_eq!(
            parse_prompt_submission_response(reqwest::StatusCode::CONFLICT, body).unwrap_err(),
            PromptSubmissionFailure::Rejected {
                category: "rejected",
                code: "fix_all_running".to_string(),
                message: "Fix all is working in this folder. Pause it first, then send again."
                    .to_string(),
            }
        );
        // Only the 409 pairing is definitive.
        let body = r#"{"error":"fix_all_running","message":"Pause it."}"#;
        assert!(matches!(
            parse_prompt_submission_response(reqwest::StatusCode::BAD_REQUEST, body),
            Err(PromptSubmissionFailure::Unknown(_))
        ));
    }

    #[test]
    fn prompt_proxy_bounds_input_policy_rejection_and_requires_pre_start_status() {
        for message in [
            serde_json::Value::Null,
            serde_json::json!(""),
            serde_json::json!("x".repeat(257)),
            serde_json::json!("private\nhistory"),
        ] {
            let body =
                serde_json::json!({"error": "command_input_not_allowed", "message": message})
                    .to_string();
            let failure = parse_prompt_submission_response(reqwest::StatusCode::BAD_REQUEST, &body)
                .unwrap_err();
            assert_eq!(
                serde_json::to_value(failure).unwrap(),
                serde_json::json!({
                    "category": "rejected", "code": "command_input_not_allowed",
                    "message": "Command input rejected before execution. Check the command’s allowed text, references and attachments before sending again."
                })
            );
        }
        for status in [
            reqwest::StatusCode::OK,
            reqwest::StatusCode::CONFLICT,
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
        ] {
            assert!(matches!(
                parse_prompt_submission_response(
                    status,
                    r#"{"error":"command_input_not_allowed","message":"Remove attachments."}"#
                ),
                Err(PromptSubmissionFailure::Unknown(_))
            ));
        }
        let oversized = serde_json::json!({"error": "command_input_not_allowed", "message": "Remove attachments.", "extra": "x".repeat(4096)}).to_string();
        assert!(matches!(
            parse_prompt_submission_response(reqwest::StatusCode::BAD_REQUEST, &oversized),
            Err(PromptSubmissionFailure::Unknown(_))
        ));
    }

    #[test]
    fn prompt_proxy_keeps_lost_and_truncated_responses_unknown_without_retry() {
        use std::io::{Read, Write};

        for truncated in [false, true] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut request = [0_u8; 4096];
                let read = stream.read(&mut request).unwrap();
                assert!(
                    String::from_utf8_lossy(&request[..read]).starts_with("POST /prompt HTTP/1.1")
                );
                if truncated {
                    // Even a known rejection code is uncertain if reading its body fails.
                    stream.write_all(b"HTTP/1.1 409 Conflict\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n{\"error\":\"programmatic_execution_busy\"}").unwrap();
                }
                drop(stream);
                listener
            });
            let client = http_client_builder()
                .timeout(std::time::Duration::from_secs(5))
                .build()
                .unwrap();
            let result = tauri::async_runtime::block_on(post_sidecar_prompt(
                &client,
                &format!("http://{address}/prompt"),
                "test-session",
                "Run selected opportunity".to_string(),
                None,
                None,
            ));
            assert!(matches!(result, Err(PromptSubmissionFailure::Unknown(_))));
            let listener = server.join().unwrap();
            listener.set_nonblocking(true).unwrap();
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
    }

    #[test]
    fn prompt_proxy_rejects_malformed_success_shapes() {
        for body in [
            r#"{"accepted":true}"#,
            r#"{"queued":true,"count":0}"#,
            r#"{"queued":false,"count":1}"#,
            r#"{"queued":true,"count":1}"#,
            r#"{"queued":true,"count":1,"queueId":""}"#,
            r#"{"queued":true,"count":1,"queueId":"q0"}"#,
            r#"{"queued":true,"count":1,"queueId":"q1\n"}"#,
            r#"{"queued":true,"count":1,"queueId":1}"#,
            r#"{"queued":true,"count":1,"queueId":null}"#,
            r#"{"queued":true,"count":0,"queueId":"q1"}"#,
            r#"{"queued":true,"count":1.5,"queueId":"q1"}"#,
            r#"{"queued":false,"count":0,"queueId":"q1"}"#,
            r#"{"queued":false,"count":0,"queueId":null}"#,
            r#"{"queued":true,"count":1,"queueId":"q1","steers":"yes"}"#,
            r#"{"queued":true,"count":1,"queueId":"q1","steers":null}"#,
            r#"{"queued":false,"count":0,"steers":false}"#,
        ] {
            assert_eq!(
                prompt_proxy_result(reqwest::StatusCode::ACCEPTED, body),
                Err(PromptSubmissionFailure::Unknown(
                    "invalid prompt submission response".to_string()
                ))
            );
        }
    }

    #[test]
    fn prompt_proxy_rejects_sidecar_400_409_and_500_with_backend_text() {
        for (status, body, expected) in [
            (
                reqwest::StatusCode::BAD_REQUEST,
                r#"{"error":"empty prompt"}"#,
                "empty prompt",
            ),
            (
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"configuration refresh in progress"}"#,
                "configuration refresh in progress",
            ),
            (
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"provider exploded"}"#,
                "provider exploded",
            ),
        ] {
            assert_eq!(
                prompt_proxy_result(status, body),
                Err(PromptSubmissionFailure::Unknown(expected.to_string()))
            );
        }
    }

    #[test]
    fn ask_user_response_rejects_mocked_http_409() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = [0_u8; 4096];
            let read = stream.read(&mut request).unwrap();
            assert!(
                String::from_utf8_lossy(&request[..read]).starts_with("POST /ask/expired HTTP/1.1")
            );
            let body = r#"{"error":"no question is awaiting an answer"}"#;
            write!(stream, "HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        });
        let result = tauri::async_runtime::block_on(async {
            let response = http_client_builder()
                .build()
                .unwrap()
                .post(format!("http://{address}/ask/expired"))
                .send()
                .await
                .unwrap();
            ask_user_response(response).await
        });
        server.join().unwrap();
        assert_eq!(result, Err("no question is awaiting an answer".to_string()));
    }

    #[test]
    fn ask_user_response_requires_successful_acknowledgement() {
        assert_eq!(
            parse_ask_user_response(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"no question is awaiting an answer"}"#
            ),
            Err("no question is awaiting an answer".to_string())
        );
        for body in [
            "{}",
            "null",
            r#"{"ok":false}"#,
            r#"{"ok":true,"error":"refused"}"#,
        ] {
            assert!(parse_ask_user_response(reqwest::StatusCode::OK, body).is_err());
        }
        assert_eq!(
            parse_ask_user_response(reqwest::StatusCode::OK, r#"{"ok":true}"#),
            Ok(serde_json::json!({ "ok": true }))
        );
    }

    #[test]
    fn sidecar_json_response_rejects_non_success_statuses() {
        assert_eq!(
            parse_sidecar_json_response(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"session mutation in progress"}"#,
            ),
            Err("session mutation in progress".to_string())
        );
        assert_eq!(
            parse_sidecar_json_response(
                reqwest::StatusCode::ACCEPTED,
                r#"{"accepted":true,"operationId":"operation-1"}"#,
            ),
            Ok(serde_json::json!({
                "accepted": true,
                "operationId": "operation-1"
            }))
        );
    }

    #[test]
    fn mcp_management_response_marks_only_daemon_client_errors() {
        let duplicate = r#"{"error":"A \"docs\" server already exists in global scope. Remove it first or use a different name."}"#;
        assert_eq!(
            parse_mcp_management_response(reqwest::StatusCode::BAD_REQUEST, duplicate),
            Err("mcp-client-error: A \"docs\" server already exists in global scope. Remove it first or use a different name.".to_string())
        );
        assert_eq!(
            parse_mcp_management_response(
                reqwest::StatusCode::NOT_FOUND,
                r#"{"error":"No \"docs\" server found."}"#,
            ),
            Err("mcp-client-error: No \"docs\" server found.".to_string())
        );
        // Unmarked: server failures, auth rejections, route-level 404s, non-JSON bodies.
        for (status, body, expected) in [
            (
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":"Could not add the MCP server. Check the command and try again."}"#,
                "Could not add the MCP server. Check the command and try again.",
            ),
            (
                reqwest::StatusCode::UNAUTHORIZED,
                r#"{"error":"unauthorized"}"#,
                "unauthorized",
            ),
            (
                reqwest::StatusCode::NOT_FOUND,
                r#"{"error":"not found"}"#,
                "not found",
            ),
            (
                reqwest::StatusCode::BAD_REQUEST,
                "bad gateway text",
                "bad gateway text",
            ),
        ] {
            assert_eq!(
                parse_mcp_management_response(status, body),
                Err(expected.to_string())
            );
        }
        assert_eq!(
            parse_mcp_management_response(reqwest::StatusCode::ACCEPTED, r#"{"accepted":true}"#),
            Ok(serde_json::json!({ "accepted": true }))
        );
    }

    #[test]
    fn task_proxies_reject_non_success_list_and_delete_responses() {
        for (status, body, expected) in [
            (
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"task plan changed"}"#,
                "task plan changed",
            ),
            (
                reqwest::StatusCode::SERVICE_UNAVAILABLE,
                r#"{"message":"task store unavailable"}"#,
                "task store unavailable",
            ),
        ] {
            assert_eq!(
                parse_sidecar_json_response(status, body),
                Err(expected.to_string())
            );
        }
    }

    #[test]
    fn plan_mutation_response_preserves_structured_recovery_conflicts() {
        let stale = parse_plan_mutation_response(
            reqwest::StatusCode::CONFLICT,
            r#"{"error":"stale-plan-checkpoint","pendingPlanReview":{"checkpointId":"checkpoint-2","generation":2,"planPath":"/plans/latest.md","content":"latest","contentHash":"hash","state":"pending-review","reviewStatus":"ready","feedback":null}}"#,
        )
        .unwrap_err();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stale).unwrap(),
            serde_json::json!({
                "error": "stale-plan-checkpoint",
                "pendingPlanReview": {
                    "checkpointId": "checkpoint-2",
                    "generation": 2,
                    "planPath": "/plans/latest.md",
                    "content": "latest",
                    "contentHash": "hash",
                    "state": "pending-review",
                    "reviewStatus": "ready",
                    "feedback": null
                }
            })
        );

        let checkpoint_failure = parse_plan_mutation_response(
            reqwest::StatusCode::CONFLICT,
            r#"{"status":"failed","operationId":"operation-7","code":"checkpoint-write-failed","message":"Could not persist the phase checkpoint.","guidance":"Fix Project Notes permissions, then retry.","retryable":true,"phaseId":"phase-1"}"#,
        )
        .unwrap_err();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&checkpoint_failure).unwrap(),
            serde_json::json!({
                "status": "failed",
                "operationId": "operation-7",
                "code": "checkpoint-write-failed",
                "message": "Could not persist the phase checkpoint.",
                "guidance": "Fix Project Notes permissions, then retry.",
                "retryable": true,
                "phaseId": "phase-1"
            })
        );
    }

    #[test]
    fn plan_mutation_response_preserves_structured_bad_requests() {
        assert_eq!(
            parse_plan_mutation_response(
                reqwest::StatusCode::BAD_REQUEST,
                r#"{"error":"invalid plan revision body"}"#,
            ),
            Err(r#"{"error":"invalid plan revision body"}"#.to_string())
        );
    }

    #[test]
    fn continuation_handoff_response_is_strict_and_preserves_errors() {
        let valid = parse_continuation_handoff_response(
            reqwest::StatusCode::OK,
            r###"{"version":1,"prompt":"## Objective\nContinue","preparedId":"prepared-1","source":{"conversationId":"conversation-1","sessionId":"session-1","leafId":null,"fingerprint":"revision"},"expiresAt":1234}"###,
        )
        .unwrap();
        assert_eq!(valid.version, 1);
        assert_eq!(valid.prompt, "## Objective\nContinue");

        for malformed in [
            r#"{"version":2,"prompt":"Continue"}"#,
            r#"{"version":1,"prompt":""}"#,
            r#"{"version":1,"prompt":"Continue","extra":true}"#,
            r#"{"version":1}"#,
            "not-json",
        ] {
            assert_eq!(
                parse_continuation_handoff_response(reqwest::StatusCode::OK, malformed),
                Err("invalid continuation-handoff response".to_string())
            );
        }

        assert_eq!(
            parse_continuation_handoff_response(
                reqwest::StatusCode::BAD_GATEWAY,
                r#"{"error":"provider unavailable"}"#,
            ),
            Err("provider unavailable".to_string())
        );
    }

    #[test]
    fn new_session_response_forwards_operation_identity() {
        assert_eq!(
            parse_new_session_response(
                reqwest::StatusCode::OK,
                r#"{"ok":true,"operationId":"operation-42"}"#,
            ),
            Ok(serde_json::json!({ "operationId": "operation-42" }))
        );
        assert_eq!(
            parse_new_session_response(reqwest::StatusCode::OK, r#"{"ok":true}"#),
            Err("invalid new-session response: missing operationId".to_string())
        );
        let rejected = parse_new_session_response(
            reqwest::StatusCode::CONFLICT,
            r#"{"error":"session is already resetting"}"#,
        )
        .unwrap_err();
        let rejected: serde_json::Value = serde_json::from_str(&rejected).unwrap();
        assert_eq!(
            rejected,
            serde_json::json!({
                "kind": "creation-rejected",
                "status": 409,
                "message": "session is already resetting",
            })
        );
        let unknown = parse_new_session_response(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            r#"{"error":"storage failed after reset"}"#,
        )
        .unwrap_err();
        let unknown: serde_json::Value = serde_json::from_str(&unknown).unwrap();
        assert_eq!(
            unknown,
            serde_json::json!({
                "kind": "outcome-unknown",
                "status": 500,
                "message": "storage failed after reset",
            })
        );
    }

    #[test]
    fn new_session_error_preserves_json_error_text() {
        assert_eq!(
            sidecar_error_text(
                reqwest::StatusCode::CONFLICT,
                r#"{"message":"session is already resetting"}"#,
            ),
            "session is already resetting"
        );
        assert_eq!(
            sidecar_error_text(
                reqwest::StatusCode::INTERNAL_SERVER_ERROR,
                r#"{"error":{"code":"reset_failed","retryable":true}}"#,
            ),
            r#"{"error":{"code":"reset_failed","retryable":true}}"#
        );
    }

    #[test]
    fn prompt_submission_rejects_refused_prompts() {
        // Upstream's prompt_result test, on the fork's richer submission parser.
        assert_eq!(
            parse_prompt_submission_response(
                reqwest::StatusCode::PAYLOAD_TOO_LARGE,
                r#"{"error":"request body too large"}"#,
            ),
            Err(PromptSubmissionFailure::Unknown(
                "request body too large".to_string()
            ))
        );
        assert_eq!(
            parse_prompt_submission_response(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"run_cancelling","message":"The last run is still stopping."}"#,
            ),
            Err(PromptSubmissionFailure::Unknown(
                "The last run is still stopping.".to_string()
            ))
        );
    }

    #[test]
    fn cancel_response_accepts_acknowledged_success() {
        let body = serde_json::json!({ "cancelled": true, "runState": "idle" });
        assert_eq!(
            parse_cancel_response(reqwest::StatusCode::OK, body.clone()).unwrap(),
            body
        );
    }

    #[test]
    fn cancel_response_rejects_typed_non_success_body() {
        let body = serde_json::json!({
            "error": "cancel_failed",
            "reason": "timeout",
            "runState": "running"
        });
        let error = parse_cancel_response(reqwest::StatusCode::GATEWAY_TIMEOUT, body).unwrap_err();
        assert!(error.contains("cancel_failed"));
        assert!(error.contains("runState"));
        assert!(error.contains("running"));
    }

    #[test]
    fn repeated_copy_id_reuses_the_reserved_window() {
        let key = ("main".to_string(), "copy-id".to_string());
        let mut copies = PaneCopyRegistry::default();
        copies
            .operations
            .insert(key.clone(), copy_operation("main", "copy-copy-id"));
        copies
            .target_owners
            .insert("copy-copy-id".into(), key.clone());

        let first = copies.operations.get(&key).unwrap().target_label.clone();
        let second = copies.operations.get(&key).unwrap().target_label.clone();
        assert_eq!(first, second);
        assert_eq!(copy_window_label("copy-id"), "copy-copy-id");
    }

    #[test]
    fn session_clone_validates_complete_jsonl_before_publish() {
        let dir = std::env::temp_dir().join(format!("gg-copy-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.jsonl");
        std::fs::write(
            &source,
            "{\"type\":\"session\",\"id\":\"source\"}\n{\"type\":\"message\"}\n",
        )
        .unwrap();
        let copied = clone_pane_session_file(&source, "valid").unwrap();
        assert!(copied.is_file());
        let copied_contents = std::fs::read_to_string(&copied).unwrap();
        let copied_header: serde_json::Value =
            serde_json::from_str(copied_contents.lines().next().unwrap()).unwrap();
        assert_eq!(copied_header["id"], "valid");
        assert!(!dir.join(".source-copy-valid.tmp").exists());

        std::fs::write(&source, "{\"type\":\"session\"}\n{\"partial\":").unwrap();
        assert!(clone_pane_session_file(&source, "partial").is_err());
        assert!(!dir.join("source-copy-partial.jsonl").exists());
        assert!(!dir.join(".source-copy-partial.tmp").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sidecar_error_prefers_message_then_error_then_status() {
        let both = serde_json::json!({ "message": "m", "error": "e" });
        assert_eq!(
            sidecar_error_message(reqwest::StatusCode::CONFLICT, Some(&both)),
            "m"
        );
        let err = serde_json::json!({ "error": "a login is already in progress" });
        assert_eq!(
            sidecar_error_message(reqwest::StatusCode::CONFLICT, Some(&err)),
            "a login is already in progress"
        );
        let other = serde_json::json!({ "ok": false });
        assert_eq!(
            sidecar_error_message(reqwest::StatusCode::BAD_REQUEST, Some(&other)),
            "Bad Request"
        );
        assert_eq!(
            sidecar_error_message(reqwest::StatusCode::INTERNAL_SERVER_ERROR, None),
            "Internal Server Error"
        );
    }
}
