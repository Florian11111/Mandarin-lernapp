#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]   // kein Konsolenfenster unter Windows

// Netzwerk läuft über Rust, damit WebView-Regeln (CORS, Mixed Content) beim Sync nicht stören.
use std::time::Duration;
use tauri::ipc::Response;

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn net_get(url: String) -> Result<Response, String> {
    let r = client()?.get(&url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status()));
    }
    Ok(Response::new(r.bytes().await.map_err(|e| e.to_string())?.to_vec()))
}

#[tauri::command]
async fn net_post(url: String, body: String) -> Result<Response, String> {
    let r = client()?
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status()));
    }
    Ok(Response::new(r.bytes().await.map_err(|e| e.to_string())?.to_vec()))
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![net_get, net_post])
        .run(tauri::generate_context!())
        .expect("Fehler beim Start der App");
}
