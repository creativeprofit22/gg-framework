//! Daemon-global proxy commands: telegram, phone, local models, serve, MCP, projects.

use super::agent::sidecar_json;
use crate::*;

/// Proxy: read Telegram config status (configured + masked preview).
#[tauri::command]
pub(crate) async fn agent_telegram_get(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/telegram", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: local model endpoints + their last-scan status (no probing).
#[tauri::command]
pub(crate) async fn agent_local(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .get(format!("{}/local", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: re-probe every local endpoint (the "Scan" button). Slower than
/// `agent_local` — it actually talks to each server.
#[tauri::command]
pub(crate) async fn agent_local_scan(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/local/scan", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: OpenRouter catalog. `action` is "status" (GET), "sync" (re-read the
/// key's endpoint `/models`) or "reset" (back to the built-in list).
#[tauri::command]
pub(crate) async fn agent_openrouter_catalog(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    action: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    // The catalog is per-install, so any pane's session reaches it.
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let base = sidecar_base(port);
    let req = match action.as_str() {
        "status" => client.get(format!("{base}/providers/openrouter/catalog")),
        "sync" => client.post(format!("{base}/providers/openrouter/sync")),
        "reset" => client.delete(format!("{base}/providers/openrouter/catalog")),
        _ => return Err("unknown catalog action".to_string()),
    };
    let res = req
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: add a custom local endpoint (URL + optional API key).
#[tauri::command]
pub(crate) async fn agent_local_endpoint_add(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    base_url: String,
    label: Option<String>,
    api_key: Option<String>,
    context_length: Option<u64>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let mut body = serde_json::json!({ "baseUrl": base_url, "label": label, "apiKey": api_key });
    // Omitted (not null) keeps an existing pin when the same host is re-added.
    if let Some(n) = context_length {
        body["contextLength"] = serde_json::json!(n);
    }
    let res = client
        .post(format!("{}/local/endpoints", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: remove a custom local endpoint (and its stored credential).
#[tauri::command]
pub(crate) async fn agent_local_endpoint_remove(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .delete(format!(
            "{}/local/endpoints/{}",
            sidecar_base(port),
            urlencoding(&id)
        ))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: search Hugging Face for GGUF repos (the "Add from Hugging Face" modal).
#[tauri::command]
pub(crate) async fn agent_hf_search(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    query: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/hf/search", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "query": query }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if status.is_client_error() || status.is_server_error() {
        return Err(body["error"]
            .as_str()
            .unwrap_or("Hugging Face search failed")
            .to_string());
    }
    Ok(body)
}

/// Proxy: start an `ollama pull` of a Hugging Face repo (progress arrives as
/// `hf_pull` sidecar events). Returns the pull state immediately.
#[tauri::command]
pub(crate) async fn agent_hf_pull(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    repo: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/hf/pull", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "repo": repo }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if status.is_client_error() || status.is_server_error() {
        return Err(body["error"]
            .as_str()
            .unwrap_or("Could not start the download")
            .to_string());
    }
    Ok(body)
}

/// Proxy: current Hugging Face pull state (null when none ever started).
#[tauri::command]
pub(crate) async fn agent_hf_pull_status(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .get(format!("{}/hf/pull", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: cancel the running Hugging Face pull (if any).
#[tauri::command]
pub(crate) async fn agent_hf_pull_cancel(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/hf/pull/cancel", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: save Telegram config (bot token + user id). Verifies the token via
/// getMe sidecar-side; returns an error message on rejection.
#[tauri::command]
pub(crate) async fn agent_telegram_save(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    bot_token: String,
    user_id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/telegram", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "botToken": bot_token, "userId": user_id }))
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
            .unwrap_or("failed to save Telegram config");
        return Err(msg.to_string());
    }
    Ok(body)
}

/// One `/phone…` call to the daemon (GG Coder Mobile pairing).
async fn phone_call(
    webview: &WebviewWindow,
    client: &reqwest::Client,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let port = port_for(webview).ok_or("daemon not ready")?;
    let gg_sid = session_for(webview).ok_or("session not ready")?;
    let url = format!("{}{}", sidecar_base(port), path);
    let req = match body {
        Some(body) => client.post(url).json(&body),
        None => client.get(url),
    };
    let res = req
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: phone link status (relay, paired phones, pending pairing code).
#[tauri::command]
pub(crate) async fn agent_phone_status(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    phone_call(&webview, &client, "/phone", None).await
}

/// Proxy: set the relay address phones connect through.
#[tauri::command]
pub(crate) async fn agent_phone_relay(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    url: String,
) -> Result<serde_json::Value, String> {
    phone_call(
        &webview,
        &client,
        "/phone/relay",
        Some(serde_json::json!({ "url": url })),
    )
    .await
}

/// Proxy: show a fresh single-use pairing code (`cancel`: withdraw it).
#[tauri::command]
pub(crate) async fn agent_phone_pair(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    cancel: Option<bool>,
) -> Result<serde_json::Value, String> {
    let path = if cancel.unwrap_or(false) {
        "/phone/pair/cancel"
    } else {
        "/phone/pair"
    };
    phone_call(&webview, &client, path, Some(serde_json::json!({}))).await
}

/// Proxy: unpair a phone; its relay token is revoked at once.
#[tauri::command]
pub(crate) async fn agent_phone_unpair(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    id: String,
) -> Result<serde_json::Value, String> {
    phone_call(
        &webview,
        &client,
        "/phone/unpair",
        Some(serde_json::json!({ "id": id })),
    )
    .await
}

/// Proxy: Telegram serve status (`{ running, configured }`).
#[tauri::command]
pub(crate) async fn agent_serve_status(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/serve", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: start the Telegram serve loop. Returns `{ running }` or an error.
#[tauri::command]
pub(crate) async fn agent_serve_start(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/serve/start", sidecar_base(port)))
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
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("failed to start serve");
        return Err(msg.to_string());
    }
    Ok(body)
}

/// Proxy: stop the Telegram serve loop. Returns `{ running: false }`.
#[tauri::command]
pub(crate) async fn agent_serve_stop(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/serve/stop", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: Agent Steroids status (`{ installed, connected, version?, repos?, … }`).
#[tauri::command]
pub(crate) async fn agent_steroids_status(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .get(format!("{}/steroids", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: download + verify + install the `steroids` binary. Returns the
/// post-install status or the sidecar's error text.
#[tauri::command]
pub(crate) async fn agent_steroids_install(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/steroids/install", sidecar_base(port)))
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
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("failed to install Steroids");
        return Err(msg.to_string());
    }
    Ok(body)
}

/// Proxy: list MCP servers with live connection status (`{ servers: […] }`).
/// `cwd` (project scope) scopes the project servers to a specific project path.
#[tauri::command]
pub(crate) async fn agent_mcp_list(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let mut req = client
        .get(format!("{}/mcp", sidecar_base(port)))
        .header("x-gg-session", &gg_sid);
    if let Some(c) = cwd.as_deref().filter(|c| !c.trim().is_empty()) {
        req = req.query(&[("cwd", c)]);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_sidecar_json_response(status, &body)
}

/// Proxy: add MCP servers from pasted text (a `claude mcp add …` line, docs JSON,
/// an install link, a URL or a launch command). Returns `{ ok, name, connected,
/// toolCount, error?, added: […] }`, or an error message on parse/save
/// failure (the sidecar probes before saving but never blocks the save).
/// `cwd` is required for project scope (the target project path).
#[tauri::command]
pub(crate) async fn agent_mcp_add(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    line: String,
    scope: String,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/mcp/add", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "line": line, "scope": scope, "cwd": cwd }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_mcp_management_response(status, &body)
}

/// Proxy: MCP servers found in other apps' configs (`{ sources: […] }`), each
/// marked `added` when `cwd`'s servers (or global ones) already have that name.
#[tauri::command]
pub(crate) async fn agent_mcp_import_sources(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    let cwd = cwd.filter(|c| !c.trim().is_empty());
    let query: Vec<(&str, &str)> = cwd.as_deref().map(|c| ("cwd", c)).into_iter().collect();
    super::agent::get_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/mcp/import-sources",
        &query,
    )
    .await
}

/// One server to import, named by app and server name. The sidecar re-reads
/// the app's config itself; the webview never supplies what runs.
#[derive(serde::Deserialize, serde::Serialize)]
pub(crate) struct McpImportItem {
    app: String,
    name: String,
}

/// Proxy: import servers from other apps. Returns `{ results: […] }`, one per item.
/// `cwd` is required for project scope (the target project path).
#[tauri::command]
pub(crate) async fn agent_mcp_import(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    items: Vec<McpImportItem>,
    scope: String,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let pane_id = pane_id.as_deref().unwrap_or(PRIMARY_PANE_ID);
    let gg_sid = pane_session_for(&webview, pane_id).ok_or("session not ready")?;
    super::agent::post_session_json(
        &client,
        &sidecar_base(port),
        &gg_sid,
        "/mcp/import",
        &serde_json::json!({ "items": items, "scope": scope, "cwd": cwd }),
    )
    .await
}

/// Proxy: remove an MCP server by name. Returns `{ removed: boolean }`.
/// `cwd` is required for project scope (the target project path).
#[tauri::command]
pub(crate) async fn agent_mcp_remove(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    name: String,
    scope: String,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/mcp/remove", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "name": name, "scope": scope, "cwd": cwd }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_mcp_management_response(status, &body)
}

/// Proxy: turn a built-in MCP server (Supa Drivah) on or off. Returns
/// `{ ok, name, enabled }`.
#[tauri::command]
pub(crate) async fn agent_mcp_set_builtin(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    name: String,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/mcp/builtin", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "name": name, "enabled": enabled }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_mcp_management_response(status, &body)
}

/// Proxy: begin an interactive OAuth login for a remote (HTTP) MCP server.
/// Returns 202 immediately; progress + outcome stream back via `agent-event`
/// (`mcp_auth_url`, `mcp_auth_done`, `mcp_auth_error`). The
/// webview opens the browser when it receives `mcp_auth_url`.
/// `cwd` is required for project scope (the target project path).
#[tauri::command]
pub(crate) async fn agent_mcp_login(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    name: String,
    scope: String,
    cwd: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/mcp/login", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "name": name, "scope": scope, "cwd": cwd }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    parse_mcp_management_response(status, &body)
}

/// Proxy: hide (or with `hidden: false`, restore) a project in the picker.
#[tauri::command]
pub(crate) async fn agent_set_project_hidden(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    path: String,
    hidden: bool,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/projects/hidden", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "path": path, "hidden": hidden }))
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
            .unwrap_or("failed to update hidden projects");
        return Err(msg.to_string());
    }
    Ok(body)
}

/// Proxy: discover known projects across ggcoder/Claude Code/Codex stores.
#[tauri::command]
pub(crate) async fn agent_projects(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .get(format!("{}/projects", sidecar_base(port)))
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
            .unwrap_or("failed to load projects")
            .to_string());
    }
    Ok(body)
}

/// Turn a sidecar reply into the body or its `error` message.
async fn json_or_error(
    res: reqwest::Response,
    fallback: &str,
) -> Result<serde_json::Value, String> {
    let status = res.status();
    let body = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| e.to_string())?;
    if !status.is_success() {
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or(fallback);
        return Err(msg.to_string());
    }
    Ok(body)
}

/// Goal commands target one pane's logical session (primary by default). The
/// session id and daemon token stay native; the webview only names the pane.
fn goal_pane_session(webview: &WebviewWindow, pane_id: Option<&str>) -> Result<String, String> {
    let pane_id = pane_id.unwrap_or(PRIMARY_PANE_ID);
    validate_pane_id(pane_id)?;
    pane_session_for(webview, pane_id).ok_or_else(|| "session not ready".to_string())
}

/// Proxy: list Goals (the `~/.gg/goals` folders), newest activity first.
#[tauri::command]
pub(crate) async fn agent_goals(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .get(format!("{}/goals", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to list goals").await
}

/// Proxy: create a Goal folder. The sidecar validates every field and resolves
/// context paths on disk; this only forwards them.
#[tauri::command]
pub(crate) async fn agent_create_goal(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    name: String,
    goal: String,
    context: Vec<String>,
    instructions: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goals", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({
            "name": name,
            "goal": goal,
            "context": context,
            "instructions": instructions,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to create goal").await
}

/// Proxy: delete a Goal (its folder and coordinator sessions). The sidecar
/// validates the id and refuses while the goal is open elsewhere.
#[tauri::command]
pub(crate) async fn agent_delete_goal(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goals/delete", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "id": id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to delete goal").await
}

/// Proxy: pin the model a Goal's workers run on, or clear it (`None`) so they
/// follow GG Goals. The sidecar validates the model and the provider login.
#[tauri::command]
pub(crate) async fn agent_set_critter_model(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    model: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goal/critter-model", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({ "model": model }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to change the critters' model").await
}

/// Proxy: start a Goal's automatic first reply. Idempotent on the sidecar.
#[tauri::command]
pub(crate) async fn agent_goal_kickoff(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goal/kickoff", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to start the goal").await
}

/// Proxy: change this window's Goal's attached context and/or standing
/// instructions. The sidecar validates both and resolves paths on disk.
#[tauri::command]
pub(crate) async fn agent_update_goal(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
    context: Option<Vec<String>>,
    instructions: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let mut body = serde_json::Map::new();
    if let Some(context) = context {
        body.insert("context".into(), serde_json::json!(context));
    }
    if let Some(instructions) = instructions {
        body.insert("instructions".into(), serde_json::json!(instructions));
    }
    let res = client
        .post(format!("{}/goal/update", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::Value::Object(body))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to update the goal").await
}

/// Proxy: pause this window's Goal (the app also stops the current run).
#[tauri::command]
pub(crate) async fn agent_goal_pause(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goal/pause", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to pause the goal").await
}

/// Proxy: carry this window's Goal on after a pause or an interrupted run.
/// Idempotent on the sidecar.
#[tauri::command]
pub(crate) async fn agent_goal_resume(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = goal_pane_session(&webview, pane_id.as_deref())?;
    let res = client
        .post(format!("{}/goal/resume", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to resume the goal").await
}

/// Proxy: list recent sessions for a project cwd.
#[tauri::command]
pub(crate) async fn agent_sessions(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    cwd: String,
    chat_agent: Option<String>,
    limit: Option<u32>,
    query: Option<String>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let encoded = urlencoding(&cwd);
    let mut url = format!("{}/sessions?cwd={}", sidecar_base(port), encoded);
    if let Some(agent) = chat_agent {
        url.push_str("&chatAgent=");
        url.push_str(&urlencoding(&agent));
    }
    // A sidebar page: how many, and an optional search over the whole history.
    if let Some(limit) = limit {
        url.push_str(&format!("&limit={limit}"));
    }
    if let Some(query) = query.filter(|q| !q.trim().is_empty()) {
        url.push_str("&q=");
        url.push_str(&urlencoding(&query));
    }
    let res = client
        .get(url)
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
            .unwrap_or("failed to load sessions")
            .to_string());
    }
    Ok(body)
}

/// Proxy: rename one session row in a project's list. The sidecar accepts the
/// path only when it is a native row of that same listing.
#[tauri::command]
pub(crate) async fn agent_rename_session(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    cwd: String,
    chat_agent: Option<String>,
    session_path: String,
    title: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let res = client
        .post(format!("{}/sessions/title", sidecar_base(port)))
        .header("x-gg-session", &gg_sid)
        .json(&serde_json::json!({
            "cwd": cwd,
            "chatAgent": chat_agent,
            "sessionPath": session_path,
            "title": title,
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    json_or_error(res, "failed to rename session").await
}

/// Proxy: search project files for the chat input's `@` picker. Empty `query`
/// returns the most-recently-modified files; a query returns fuzzy matches.
#[tauri::command]
pub(crate) async fn agent_files(
    webview: WebviewWindow,
    pane_id: String,
    client: tauri::State<'_, reqwest::Client>,
    query: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let gg_sid = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let encoded = urlencoding(&query);
    let res = client
        .get(format!("{}/files?q={}", sidecar_base(port), encoded))
        .header("x-gg-session", &gg_sid)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Minimal percent-encoding for a filesystem path in a query string.
pub(crate) fn urlencoding(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[tauri::command]
pub(crate) async fn app_verified_decisions(
    repo_root: String,
) -> Result<Vec<decisions::DecisionRecord>, String> {
    let repo = resolve_local_update_repo_root(repo_root)?;
    tauri::async_runtime::spawn_blocking(move || decisions::load_verified_decisions(&repo))
        .await
        .map_err(|error| format!("Decisions worker failed: {error}"))
}

/// `/play/channels/<id>`, the id encoded as one path segment.
pub(crate) fn play_channel_path(id: &str) -> String {
    format!("/play/channels/{}", urlencoding(id).replace('/', "%2F"))
}

/// A daemon-level `/play` request carrying the native daemon secret. The daemon
/// gates `/play` because its state lists session ids; the secret never reaches the webview.
pub(crate) fn play_request(
    client: &reqwest::Client,
    auth_token: &Mutex<Option<String>>,
    method: reqwest::Method,
    port: u16,
    path: &str,
) -> Result<reqwest::RequestBuilder, String> {
    let auth_token = auth_token
        .lock_or_recover()
        .clone()
        .ok_or("agent daemon authentication is not ready")?;
    Ok(client
        .request(method, format!("{}{}", sidecar_base(port), path))
        .header("x-gg-daemon-token", auth_token))
}

/// Proxy: Play's channels, each captain's and coder's status and the open
/// requests. Daemon-level (channels are app-wide): daemon secret, no session header.
#[tauri::command]
pub(crate) async fn agent_play_state(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::GET,
        port,
        "/play",
    )?
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: start a channel from its name (New channel); it gets its own captain.
#[tauri::command]
pub(crate) async fn agent_play_channel_create(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::POST,
        port,
        "/play/channels",
    )?
    .json(&input)
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: rename a channel, or turn its CI or PR watcher on or off.
#[tauri::command]
pub(crate) async fn agent_play_channel_update(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::PATCH,
        port,
        &play_channel_path(&id),
    )?
    .json(&input)
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: delete a channel. Its conversations stay where they were stored.
#[tauri::command]
pub(crate) async fn agent_play_channel_remove(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::DELETE,
        port,
        &play_channel_path(&id),
    )?
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// `/play/channels/<id>/folders`.
pub(crate) fn play_folders_path(id: &str) -> String {
    format!("{}/folders", play_channel_path(id))
}

/// The body adding a project: its path, and its own watchers when chosen.
pub(crate) fn play_folder_add_body(
    path: &str,
    watch: Option<serde_json::Value>,
) -> serde_json::Value {
    let mut body = serde_json::json!({ "path": path });
    if let Some(watch) = watch {
        body["watch"] = watch;
    }
    body
}

/// `/play/channels/<id>/about`, or its `/refresh`.
pub(crate) fn play_about_path(id: &str, refresh: bool) -> String {
    let base = format!("{}/about", play_channel_path(id));
    if refresh {
        format!("{base}/refresh")
    } else {
        base
    }
}

/// Proxy: add one more project to a channel; it's read and described.
#[tauri::command]
pub(crate) async fn agent_play_folder_add(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    path: String,
    watch: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::POST,
        port,
        &play_folders_path(&id),
    )?
    .json(&play_folder_add_body(&path, watch))
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: take a project off a channel's list.
#[tauri::command]
pub(crate) async fn agent_play_folder_remove(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    path: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::DELETE,
        port,
        &play_folders_path(&id),
    )?
    .json(&serde_json::json!({ "path": path }))
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: set a channel project's description (the Projects dialog).
#[tauri::command]
pub(crate) async fn agent_play_about_set(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    folder: String,
    text: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::PUT,
        port,
        &play_about_path(&id, false),
    )?
    .json(&serde_json::json!({ "folder": folder, "text": text }))
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: read a channel project again and replace its description.
#[tauri::command]
pub(crate) async fn agent_play_about_refresh(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    folder: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::POST,
        port,
        &play_about_path(&id, true),
    )?
    .json(&serde_json::json!({ "folder": folder }))
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: answer a captain's or coder's open question from the requests tray.
#[tauri::command]
pub(crate) async fn agent_play_answer(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    session_id: String,
    ask_id: String,
    answers: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::POST,
        port,
        "/play/answer",
    )?
    .json(&serde_json::json!({
        "sessionId": session_id,
        "askId": ask_id,
        "answers": answers,
    }))
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// `/play/channels/<id>/memory`, or one entry's `/memory/<memory_id>`.
pub(crate) fn play_memory_path(id: &str, memory_id: Option<&str>) -> String {
    let base = format!("{}/memory", play_channel_path(id));
    match memory_id {
        Some(m) => format!("{}/{}", base, urlencoding(m).replace('/', "%2F")),
        None => base,
    }
}

/// Proxy: a channel captain's memory and the facts about the user every captain shares.
#[tauri::command]
pub(crate) async fn agent_play_memory(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::GET,
        port,
        &play_memory_path(&id, None),
    )?
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: delete one memory entry (a channel's, or a shared fact) from the side panel.
#[tauri::command]
pub(crate) async fn agent_play_memory_delete(
    webview: WebviewWindow,
    client: State<'_, reqwest::Client>,
    daemon: State<'_, Daemon>,
    id: String,
    memory_id: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let res = play_request(
        &client,
        &daemon.auth_token,
        reqwest::Method::DELETE,
        port,
        &play_memory_path(&id, Some(&memory_id)),
    )?
    .send()
    .await
    .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

#[cfg(test)]
mod play_tests {
    use super::*;

    #[test]
    fn play_channel_path_keeps_the_id_one_segment() {
        assert_eq!(play_channel_path("crew"), "/play/channels/crew");
        assert_eq!(play_channel_path("a/b?c"), "/play/channels/a%2Fb%3Fc");
    }

    #[test]
    fn play_folders_path_is_the_channels() {
        assert_eq!(play_folders_path("crew"), "/play/channels/crew/folders");
        assert_eq!(play_folders_path("a/b"), "/play/channels/a%2Fb/folders");
    }

    #[test]
    fn play_folder_add_body_sends_watch_only_when_chosen() {
        assert_eq!(
            play_folder_add_body("/p", None),
            serde_json::json!({ "path": "/p" })
        );
        assert_eq!(
            play_folder_add_body("/p", Some(serde_json::json!({ "ci": false, "pr": true }))),
            serde_json::json!({ "path": "/p", "watch": { "ci": false, "pr": true } })
        );
    }

    #[test]
    fn play_about_path_names_the_channel_and_refresh() {
        assert_eq!(play_about_path("crew", false), "/play/channels/crew/about");
        assert_eq!(
            play_about_path("crew", true),
            "/play/channels/crew/about/refresh"
        );
        assert_eq!(
            play_about_path("../x", false),
            "/play/channels/..%2Fx/about"
        );
    }

    #[test]
    fn play_memory_path_keeps_each_id_one_segment() {
        assert_eq!(play_memory_path("crew", None), "/play/channels/crew/memory");
        assert_eq!(
            play_memory_path("crew", Some("m12")),
            "/play/channels/crew/memory/m12"
        );
        assert_eq!(
            play_memory_path("crew", Some("../s1")),
            "/play/channels/crew/memory/..%2Fs1"
        );
    }

    #[test]
    fn play_request_sends_the_daemon_secret() {
        let client = http_client_builder().build().unwrap();
        let token = Mutex::new(Some("secret".to_string()));
        let req = play_request(&client, &token, reqwest::Method::GET, 4242, "/play")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(req.url().as_str(), "http://127.0.0.1:4242/play");
        assert_eq!(req.headers()["x-gg-daemon-token"], "secret");
        assert!(req.headers().get("x-gg-session").is_none());
    }

    #[test]
    fn play_request_refuses_before_the_daemon_secret_exists() {
        let client = http_client_builder().build().unwrap();
        let token = Mutex::new(None);
        let err = play_request(&client, &token, reqwest::Method::GET, 4242, "/play").unwrap_err();
        assert_eq!(err, "agent daemon authentication is not ready");
    }
}
