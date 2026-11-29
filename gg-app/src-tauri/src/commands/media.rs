//! Media generation proxies. The daemon owns the kie.ai key and the shared
//! balance cache; only the normalized snapshot reaches the webview.

use crate::commands::agent::sidecar_json;
use crate::*;

/// Proxy: the daemon-wide kie.ai balance (`GET /media/kie-balance[?refresh=1]`).
#[tauri::command]
pub(crate) async fn agent_kie_balance(
    webview: WebviewWindow,
    pane_id: String,
    client: State<'_, reqwest::Client>,
    refresh: Option<bool>,
) -> Result<serde_json::Value, String> {
    let port = port_for(&webview).ok_or("daemon not ready")?;
    let session = pane_session_for(&webview, &pane_id).ok_or("session not ready")?;
    get_kie_balance(
        &client,
        &sidecar_base(port),
        &session,
        refresh.unwrap_or(false),
    )
    .await
}

async fn get_kie_balance(
    client: &reqwest::Client,
    base: &str,
    session: &str,
    refresh: bool,
) -> Result<serde_json::Value, String> {
    let query = if refresh { "?refresh=1" } else { "" };
    let res = client
        .get(format!("{base}/media/kie-balance{query}"))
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
        tauri::async_runtime::block_on(get_kie_balance(&client(), &base, "pane-session", true))
            .unwrap();
        let request = server.join().unwrap();
        assert!(
            request.starts_with("GET /media/kie-balance?refresh=1 HTTP/1.1"),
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
        ))
        .unwrap_err();
        server.join().unwrap();
        assert_eq!(error, "The kie.ai balance is temporarily unavailable.");
    }
}
