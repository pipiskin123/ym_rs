//! The Kotlin side of the app (android-extra/NativePlugin.kt): yt-dlp, links and the sign-in page.
use serde_json::Value;
use std::sync::OnceLock;
use tauri::{plugin::{PluginHandle, TauriPlugin}, Wry};

static HANDLE: OnceLock<PluginHandle<Wry>> = OnceLock::new();

pub fn plugin() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::<Wry>::new("native")
        .setup(|_app, api| {
            let handle = api.register_android_plugin("dev.local.ymrs", "NativePlugin")?;
            let _ = HANDLE.set(handle);
            Ok(())
        })
        .build()
}

fn handle() -> Result<&'static PluginHandle<Wry>, String> {
    HANDLE.get().ok_or_else(|| "Модуль Android не запущен".to_string())
}

/// Waits for the answer, so it must not be called on the main thread.
pub fn call(command: &str, payload: Value) -> Result<Value, String> {
    handle()?.run_mobile_plugin(command, payload).map_err(|e| e.to_string())
}

pub async fn call_async(command: &str, payload: Value) -> Result<Value, String> {
    handle()?.run_mobile_plugin_async(command, payload).await.map_err(|e| e.to_string())
}
