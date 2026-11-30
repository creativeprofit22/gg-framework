//! Media generation proxies. The daemon owns the kie.ai key and the shared
//! balance cache; only the normalized snapshot reaches the webview.

use crate::commands::agent::sidecar_json;
use crate::*;

/// Proxy: the daemon-wide kie.ai balance (`GET /media/kie-balance[?refresh=1[&quiet=1]]`).
/// `quiet` makes a failed refresh log-only instead of a chat error.
#[tauri::command]
pub(crate) async fn agent_kie_balance(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    refresh: Option<bool>,
    quiet: Option<bool>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    get_kie_balance(
        &client,
        &sidecar_base(port),
        &session,
        refresh.unwrap_or(false),
        quiet.unwrap_or(false),
    )
    .await
}

async fn get_kie_balance(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    refresh: bool,
    quiet: bool,
) -> Result<serde_json::Value, String> {
    let query = match (refresh, quiet) {
        (true, true) => "?refresh=1&quiet=1",
        (true, false) => "?refresh=1",
        (false, _) => "",
    };
    let res = client
        .get(format!("{base}/media/kie-balance{query}"))
        .header("x-gg-session", session)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: is a kie.ai key saved (`GET /media/kie-key`).
#[tauri::command]
pub(crate) async fn agent_kie_key_status(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    kie_key_request(
        &client,
        &sidecar_base(port),
        &session,
        reqwest::Method::GET,
        None,
    )
    .await
}

/// Proxy: check and save a kie.ai key (`POST /media/kie-key`). The key is never logged.
#[tauri::command]
pub(crate) async fn agent_kie_key_save(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    key: String,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    let body = serde_json::json!({ "key": key });
    kie_key_request(
        &client,
        &sidecar_base(port),
        &session,
        reqwest::Method::POST,
        Some(body),
    )
    .await
}

/// Proxy: remove the saved kie.ai key (`DELETE /media/kie-key`).
#[tauri::command]
pub(crate) async fn agent_kie_key_remove(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    kie_key_request(
        &client,
        &sidecar_base(port),
        &session,
        reqwest::Method::DELETE,
        None,
    )
    .await
}

async fn kie_key_request(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    method: reqwest::Method,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let mut request = client
        .request(method, format!("{base}/media/kie-key"))
        .header("x-gg-session", session);
    if let Some(body) = body {
        request = request.json(&body);
    }
    // Error text from reqwest can include the URL, never the body.
    let res = request.send().await.map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

/// Proxy: the kie.ai spending limits and today's spending (`GET /media/cost-guard`).
#[tauri::command]
pub(crate) async fn agent_cost_guard_get(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    cost_guard_request(&client, &sidecar_base(port), &session, None).await
}

/// Proxy: save the kie.ai spending limits (`POST /media/cost-guard`); the daemon validates them.
#[tauri::command]
pub(crate) async fn agent_cost_guard_save(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    limits: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    cost_guard_request(&client, &sidecar_base(port), &session, Some(limits)).await
}

async fn cost_guard_request(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    limits: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let url = format!("{base}/media/cost-guard");
    let request = match limits {
        Some(limits) => client.post(url).json(&limits),
        None => client.get(url),
    };
    let res = request
        .header("x-gg-session", session)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    sidecar_json(res).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// One-shot local server: returns the base URL and a handle yielding the raw request.
    fn serve_once(status: &str, body: &str) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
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
            let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
            let length = text
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let head = text.find("\r\n\r\n").map_or(request.len(), |at| at + 4);
            while request.len() < head + length {
                let mut chunk = [0_u8; 4096];
                let read = stream.read(&mut chunk).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..read]);
            }
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });
        (format!("http://{address}"), server)
    }

    fn client() -> reqwest::Client {
        http_client_builder().build().unwrap()
    }

    #[test]
    fn kie_balance_proxy_attaches_the_pane_session() {
        let snapshot =
            r#"{"provider":"kie","status":"ok","credits":12,"fetchedAt":1,"checkedAt":1}"#;
        let (base, server) = serve_once("200 OK", snapshot);
        let result = tauri::async_runtime::block_on(get_kie_balance(
            &client(),
            &base,
            "pane-session",
            false,
            false,
        ));
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/kie-balance HTTP/1.1"),
            "{request}"
        );
        assert!(request
            .to_ascii_lowercase()
            .contains("x-gg-session: pane-session"));
        assert_eq!(
            result.unwrap(),
            serde_json::from_str::<serde_json::Value>(snapshot).unwrap()
        );
    }

    #[test]
    fn kie_balance_proxy_sends_the_refresh_flag() {
        let (base, server) = serve_once("200 OK", r#"{"provider":"kie","status":"no-key"}"#);
        tauri::async_runtime::block_on(get_kie_balance(
            &client(),
            &base,
            "pane-session",
            true,
            false,
        ))
        .unwrap();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/kie-balance?refresh=1 HTTP/1.1"),
            "{request}"
        );
    }

    #[test]
    fn kie_balance_proxy_sends_the_quiet_flag_with_refresh() {
        let (base, server) = serve_once("200 OK", r#"{"provider":"kie","status":"no-key"}"#);
        tauri::async_runtime::block_on(get_kie_balance(
            &client(),
            &base,
            "pane-session",
            true,
            true,
        ))
        .unwrap();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/kie-balance?refresh=1&quiet=1 HTTP/1.1"),
            "{request}"
        );
    }

    #[test]
    fn kie_balance_proxy_returns_the_sidecar_error_text() {
        let (base, server) = serve_once(
            "500 Internal Server Error",
            r#"{"error":"The kie.ai balance is temporarily unavailable."}"#,
        );
        let error = tauri::async_runtime::block_on(get_kie_balance(
            &client(),
            &base,
            "pane-session",
            false,
            false,
        ))
        .unwrap_err();
        server.join().unwrap();
        assert_eq!(error, "The kie.ai balance is temporarily unavailable.");
    }

    #[test]
    fn kie_key_status_proxy_attaches_the_pane_session() {
        let (base, server) = serve_once("200 OK", r#"{"saved":true}"#);
        let result = tauri::async_runtime::block_on(kie_key_request(
            &client(),
            &base,
            "pane-session",
            reqwest::Method::GET,
            None,
        ));
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/kie-key HTTP/1.1"),
            "{request}"
        );
        assert!(request
            .to_ascii_lowercase()
            .contains("x-gg-session: pane-session"));
        assert_eq!(result.unwrap(), serde_json::json!({ "saved": true }));
    }

    #[test]
    fn kie_key_save_proxy_posts_the_key_as_json() {
        let (base, server) = serve_once("200 OK", r#"{"saved":false,"problem":"key-rejected"}"#);
        let result = tauri::async_runtime::block_on(kie_key_request(
            &client(),
            &base,
            "pane-session",
            reqwest::Method::POST,
            Some(serde_json::json!({ "key": "not-a-real-key" })),
        ));
        let request = server.join().unwrap();
        assert!(
            request.starts_with("POST /media/kie-key HTTP/1.1"),
            "{request}"
        );
        assert!(request
            .to_ascii_lowercase()
            .contains("x-gg-session: pane-session"));
        assert!(
            request.ends_with(r#"{"key":"not-a-real-key"}"#),
            "{request}"
        );
        assert_eq!(result.unwrap()["problem"], "key-rejected");
    }

    #[test]
    fn kie_key_remove_proxy_sends_delete_and_passes_error_text() {
        let (base, server) = serve_once(
            "500 Internal Server Error",
            r#"{"error":"The kie.ai key could not be changed right now."}"#,
        );
        let error = tauri::async_runtime::block_on(kie_key_request(
            &client(),
            &base,
            "pane-session",
            reqwest::Method::DELETE,
            None,
        ))
        .unwrap_err();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("DELETE /media/kie-key HTTP/1.1"),
            "{request}"
        );
        assert_eq!(error, "The kie.ai key could not be changed right now.");
    }

    #[test]
    fn cost_guard_get_proxy_attaches_the_pane_session() {
        let view = r#"{"settings":{"enabled":false},"invalid":false,"spentToday":3}"#;
        let (base, server) = serve_once("200 OK", view);
        let result = tauri::async_runtime::block_on(cost_guard_request(
            &client(),
            &base,
            "pane-session",
            None,
        ));
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/cost-guard HTTP/1.1"),
            "{request}"
        );
        assert!(request
            .to_ascii_lowercase()
            .contains("x-gg-session: pane-session"));
        assert_eq!(result.unwrap()["spentToday"], 3);
    }

    #[test]
    fn cost_guard_save_proxy_posts_the_limits_and_passes_error_text() {
        let (base, server) = serve_once(
            "400 Bad Request",
            r#"{"error":"The spending limits are not valid."}"#,
        );
        let error = tauri::async_runtime::block_on(cost_guard_request(
            &client(),
            &base,
            "pane-session",
            Some(serde_json::json!({ "enabled": true, "dailyCreditLimit": 40 })),
        ))
        .unwrap_err();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("POST /media/cost-guard HTTP/1.1"),
            "{request}"
        );
        assert!(request
            .to_ascii_lowercase()
            .contains("x-gg-session: pane-session"));
        assert!(
            request.ends_with(r#"{"dailyCreditLimit":40,"enabled":true}"#)
                || request.ends_with(r#"{"enabled":true,"dailyCreditLimit":40}"#),
            "{request}"
        );
        assert_eq!(error, "The spending limits are not valid.");
    }
}
