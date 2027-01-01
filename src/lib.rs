mod download;
mod native;
mod offline;
mod api;
mod eq;
mod import;
#[cfg(target_os = "android")]
mod mobile;
mod player;
mod search;
mod spectrum;
mod ytdlp;

use api::{Api, Batch, Page, Playlist, Track};
use player::Player;
use offline::{Lookup, Store};
use download::{Gate, Source};
use base64::Engine;
use serde_json::Value;
use std::{fs, io::Write, path::PathBuf, sync::{atomic::{AtomicU64, Ordering}, Mutex, OnceLock}};
use tauri::{Manager, State};
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindowBuilder, WindowEvent};

#[derive(Default)]
struct App {
    api: Mutex<Option<Api>>,
    /// Number of the latest play request, so a slow download cannot replace a newer one.
    request: AtomicU64,
    gate: Gate,
}

impl App {
    fn api(&self) -> Result<Api, String> {
        self.api.lock().unwrap().clone().ok_or_else(|| "Сначала войдите по токену".into())
    }
}

/// Set at startup on Android, where the usual user folders do not exist.
static CONFIG: OnceLock<PathBuf> = OnceLock::new();

fn config_dir() -> PathBuf {
    CONFIG.get().cloned().unwrap_or_else(|| dirs::config_dir().unwrap_or_default().join("ym-rs"))
}

fn write_private(name: &str, text: &str) -> std::io::Result<()> {
    fs::create_dir_all(config_dir())?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(config_dir().join(name))?.write_all(text.as_bytes())
}

fn save_token(token: &str) -> std::io::Result<()> {
    write_private("token", token)
}

async fn sign_in(app: &App, token: String) -> Result<String, String> {
    let api = Api::new(token)?;
    let (_, login) = api.account().await?;
    *app.api.lock().unwrap() = Some(api);
    Ok(login)
}

#[tauri::command]
async fn login(app: State<'_, App>, token: String) -> Result<String, String> {
    let token = token.trim().to_string();
    let name = sign_in(&app, token.clone()).await?;
    save_token(&token).map_err(|e| e.to_string())?;
    Ok(name)
}

/// Public OAuth id of the Yandex Music app, used by open-source clients.
const AUTH_URL: &str = "https://oauth.yandex.ru/authorize?response_type=token&client_id=23cabbbdc6cd418abb4b39c32c41195d";

/// The token arrives in the fragment of the redirect back from Yandex.
fn token_from(url: &tauri::Url) -> Option<String> {
    let host = url.host_str()?;
    if url.scheme() != "https" || !(host == "yandex.ru" || host.ends_with(".yandex.ru")) {
        return None;
    }
    url.fragment()?
        .split('&')
        .find_map(|p| p.strip_prefix("access_token="))
        .filter(|t| !t.is_empty())
        .map(String::from)
}

/// Opens Yandex's own sign-in page. Phone number, codes and password are typed there
/// and never reach this application.
#[cfg(desktop)]
#[tauri::command]
async fn login_yandex(handle: tauri::AppHandle, app: State<'_, App>) -> Result<String, String> {
    if let Some(window) = handle.get_webview_window("login") {
        window.set_focus().map_err(|e| e.to_string())?;
        return Err("Окно входа уже открыто".into());
    }
    let (sender, mut receiver) = tauri::async_runtime::channel::<Option<String>>(1);
    let found = sender.clone();
    let url = AUTH_URL.parse().map_err(|_| "Неверный адрес входа")?;
    let window = WebviewWindowBuilder::new(&handle, "login", WebviewUrl::External(url))
        .title("Вход в Яндекс")
        .inner_size(480.0, 700.0)
        .on_navigation(move |url| match token_from(url) {
            Some(token) => {
                let _ = found.try_send(Some(token));
                false
            }
            None => true,
        })
        .build()
        .map_err(|e| e.to_string())?;
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = sender.try_send(None);
        }
    });
    let token = receiver.recv().await.flatten().ok_or("Вход отменён")?;
    let _ = window.close();
    let name = sign_in(&app, token.clone()).await?;
    save_token(&token).map_err(|e| e.to_string())?;
    Ok(name)
}

/// Android has one window, so Yandex's page is shown by a separate native WebView.
#[cfg(target_os = "android")]
#[tauri::command]
async fn login_yandex(app: State<'_, App>) -> Result<String, String> {
    let answer = mobile::call_async("signIn", serde_json::json!({ "url": AUTH_URL })).await?;
    let token = answer["url"].as_str()
        .and_then(|u| u.parse().ok())
        .and_then(|u| token_from(&u))
        .ok_or("Вход отменён")?;
    let name = sign_in(&app, token.clone()).await?;
    save_token(&token).map_err(|e| e.to_string())?;
    Ok(name)
}

#[tauri::command]
async fn restore(app: State<'_, App>) -> Result<Option<String>, String> {
    // The page may ask before the app has learned its folder; without it the saved sign-in is missed.
    #[cfg(target_os = "android")]
    for _ in 0..50 {
        if CONFIG.get().is_some() {
            break;
        }
        let pause = || std::thread::sleep(std::time::Duration::from_millis(100));
        let _ = tauri::async_runtime::spawn_blocking(pause).await;
    }
    match fs::read_to_string(config_dir().join("token")) {
        Ok(token) => sign_in(&app, token.trim().to_string()).await.map(Some),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
async fn search(app: State<'_, App>, text: String) -> Result<Vec<Track>, String> {
    app.api()?.search(&text).await
}

#[tauri::command]
async fn likes(app: State<'_, App>) -> Result<Vec<Track>, String> {
    app.api()?.likes().await
}

#[tauri::command]
async fn wave(app: State<'_, App>, last: Option<String>) -> Result<Batch, String> {
    app.api()?.wave(last.as_deref()).await
}

#[tauri::command]
async fn wave_feedback(app: State<'_, App>, kind: String, batch: String, track: Option<String>, seconds: f64) -> Result<(), String> {
    app.api()?.wave_feedback(&kind, &batch, track.as_deref(), seconds).await
}

#[tauri::command]
async fn wave_settings(app: State<'_, App>, mood: String, diversity: String, language: String) -> Result<(), String> {
    app.api()?.wave_settings(&mood, &diversity, &language).await
}

#[tauri::command]
async fn liked_ids(app: State<'_, App>) -> Result<Vec<String>, String> {
    app.api()?.liked_ids().await
}

#[tauri::command]
async fn mark(app: State<'_, App>, list: String, id: String, add: bool) -> Result<(), String> {
    app.api()?.mark(&list, &id, add).await
}

#[tauri::command]
async fn playlists(app: State<'_, App>) -> Result<Vec<Playlist>, String> {
    app.api()?.playlists().await
}

#[tauri::command]
async fn playlist(app: State<'_, App>, kind: u64) -> Result<Vec<Track>, String> {
    app.api()?.playlist(kind).await
}

#[tauri::command]
async fn album(app: State<'_, App>, id: String) -> Result<Page, String> {
    app.api()?.album(&id).await
}

#[tauri::command]
async fn artist(app: State<'_, App>, id: String) -> Result<Page, String> {
    app.api()?.artist(&id).await
}

#[tauri::command]
async fn chart(app: State<'_, App>) -> Result<Vec<Track>, String> {
    app.api()?.chart().await
}

#[tauri::command]
async fn lyrics(app: State<'_, App>, id: String) -> Result<Option<String>, String> {
    app.api()?.lyrics(&id).await
}

/// Search page of another service. Only these fixed hosts can be opened.
fn service_url(service: &str, query: &str, albums: bool) -> Result<reqwest::Url, String> {
    let url = match service {
        "soundcloud" => reqwest::Url::parse_with_params(
            if albums { "https://soundcloud.com/search/albums" } else { "https://soundcloud.com/search/sounds" },
            [("q", query)],
        ),
        "youtube" => reqwest::Url::parse_with_params("https://music.youtube.com/search", [("q", query)]),
        "deezer" => {
            let mut url = reqwest::Url::parse("https://www.deezer.com/search").map_err(|e| e.to_string())?;
            url.path_segments_mut().map_err(|_| "Неверный адрес")?.push(query);
            Ok(url)
        }
        "spotify" => {
            let mut url = reqwest::Url::parse("https://open.spotify.com/search").map_err(|e| e.to_string())?;
            url.path_segments_mut().map_err(|_| "Неверный адрес")?.push(query).push(if albums { "albums" } else { "tracks" });
            Ok(url)
        }
        _ => return Err("Неизвестный сервис".into()),
    };
    url.map_err(|e| e.to_string())
}

fn saved_keys() -> serde_json::Value {
    fs::read_to_string(config_dir().join("keys.json")).ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
fn save_key(service: String, id: String, secret: String) -> Result<(), String> {
    if !["spotify", "soundcloud", "youtube"].contains(&service.as_str()) {
        return Err("Неизвестный сервис".into());
    }
    let mut keys = saved_keys();
    keys[service.as_str()] = serde_json::json!({ "id": id.trim(), "secret": secret.trim() });
    write_private("keys.json", &keys.to_string()).map_err(|e| e.to_string())
}

/// None means that this service has no key yet.
#[tauri::command]
async fn external_search(service: String, query: String) -> Result<Option<Vec<serde_json::Value>>, String> {
    let keys = saved_keys();
    let id = keys[service.as_str()]["id"].as_str().unwrap_or("");
    let secret = keys[service.as_str()]["secret"].as_str().unwrap_or("");
    let missing = !["deezer", "audius", "apple"].contains(&service.as_str()) && (id.is_empty() || (service != "youtube" && secret.is_empty()));
    if missing {
        return Ok(None);
    }
    search::search(&service, &query, id, secret).await.map(Some)
}

#[tauri::command]
async fn import_playlist(app: State<'_, App>, link: String) -> Result<serde_json::Value, String> {
    let (service, owner, id) = import::parse_link(&link).ok_or("Нужна ссылка на плейлист (Яндекс, Deezer, YouTube, Spotify), альбом или трек (Deezer, Spotify, SoundCloud, YouTube)")?;
    let (title, tracks) = if service == "yandex" {
        let (title, tracks) = app.api()?.shared(&owner, &id).await?;
        (title, serde_json::to_value(tracks).map_err(|e| e.to_string())?)
    } else {
        let (title, tracks) = import::load(service, &id).await?;
        (title, serde_json::Value::Array(tracks))
    };
    Ok(serde_json::json!({ "service": service, "title": title, "tracks": tracks }))
}

/// Developer pages where keys are issued. Only these fixed addresses can be opened.
#[tauri::command(async)]
fn open_key_page(service: String) -> Result<(), String> {
    open_url(match service.as_str() {
        "spotify" => "https://developer.spotify.com/dashboard",
        "soundcloud" => "https://developers.soundcloud.com/",
        "youtube" => "https://console.cloud.google.com/apis/library/youtube.googleapis.com",
        _ => return Err("Неизвестный сервис".into()),
    })
}

#[tauri::command(async)]
fn open_service(service: String, query: String, albums: Option<bool>) -> Result<(), String> {
    let url = service_url(&service, &query, albums.unwrap_or(false))?;
    open_url(url.as_str())
}

#[cfg(target_os = "android")]
fn open_url(url: &str) -> Result<(), String> {
    mobile::call("openUrl", serde_json::json!({ "url": url })).map(|_| ())
}

#[cfg(desktop)]
fn open_url(url: &str) -> Result<(), String> {
    let program = if cfg!(target_os = "windows") { "rundll32" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let mut child = std::process::Command::new(program)
        .args(cfg!(target_os = "windows").then_some("url.dll,FileProtocolHandler"))
        .arg(url)
        .spawn()
        .map_err(|e| format!("Не удалось открыть браузер: {e}"))?;
    // Collect the process so it does not stay behind as a zombie.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_token_only_from_yandex() {
        let get = |u: &str| token_from(&u.parse().unwrap());
        assert_eq!(get("https://music.yandex.ru/#access_token=abc&expires_in=1").as_deref(), Some("abc"));
        assert_eq!(get("https://evilyandex.ru/#access_token=abc"), None);
        assert_eq!(get("http://music.yandex.ru/#access_token=abc"), None);
        assert_eq!(get("https://passport.yandex.ru/auth"), None);
    }

    #[test]
    fn builds_search_links_safely() {
        let url = service_url("spotify", "AC/DC ?#", true).unwrap();
        assert_eq!(url.as_str(), "https://open.spotify.com/search/AC%2FDC%20%3F%23/albums");
        assert_eq!(service_url("soundcloud", "a&b", false).unwrap().query(), Some("q=a%26b"));
        assert_eq!(service_url("youtube", "a&b", false).unwrap().query(), Some("q=a%26b"));
        assert_eq!(service_url("deezer", "a&b", false).unwrap().path(), "/search/a&b");
        assert!(service_url("other", "x", false).is_err());
    }
}

/// Downloads the sound of a track: from Yandex by id, or from the service named in `ext`.
/// One client for plain downloads: connections are reused and nothing waits for ever.
fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .unwrap_or_default()
    })
}

/// Disk work is kept off the threads that drive the network.
async fn blocking<T: Send + 'static>(handle: &tauri::AppHandle, work: impl FnOnce(&Store) -> T + Send + 'static) -> Result<T, String> {
    let handle = handle.clone();
    tauri::async_runtime::spawn_blocking(move || work(&handle.state::<Store>())).await.map_err(|e| e.to_string())
}

fn track_key(track: &Value) -> String {
    track["id"].as_str().map(str::to_string).unwrap_or_else(|| track["id"].to_string())
}

/// Downloads the sound of a track from an allowed source.
async fn fetch(handle: &tauri::AppHandle, app: &App, key: &str, ext: Option<&Value>, quality: Option<u64>) -> Result<Vec<u8>, String> {
    let source = Source::of(ext)?;
    if source == Source::Yandex {
        // Refused before any network use when nobody is signed in.
        let api = app.api()?;
        let _slot = app.gate.network().await;
        return api.audio(key, bitrate(quality)).await;
    }
    let ext = ext.ok_or("Неизвестный трек")?;
    let text = |name: &str| match &ext[name] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };
    let target = if source == Source::Audius {
        format!("audius:{}", text("id"))
    } else {
        let link = text("link");
        let id = if link.is_empty() { text("id") } else { link };
        ytdlp::target(&text("service"), &id, format!("{} {}", text("artist"), text("title")).trim())?
    };
    // The same sound may be here already under another track.
    let wanted = target.clone();
    if let Some(data) = blocking(handle, move |store| store.twin(&wanted)).await? {
        return Ok(data);
    }
    let _slot = app.gate.network().await;
    let data = if source == Source::Audius {
        audius(&text("id")).await?
    } else {
        let wanted = target.clone();
        tauri::async_runtime::spawn_blocking(move || ytdlp::audio(&wanted)).await.map_err(|e| e.to_string())??
    };
    handle.state::<Store>().link(&target, key);
    Ok(data)
}

/// The track's sound, from the device or downloaded and kept there. The flag says whether it
/// could be saved: a full disk must not stop the music.
async fn keep(handle: &tauri::AppHandle, app: &App, track: &Value, quality: Option<u64>, pinned: bool, background: bool) -> Result<(Vec<u8>, bool), String> {
    let key = track_key(track);
    let _slot = if background { Some(app.gate.background().await) } else { None };
    let _turn = app.gate.track(&key).await;
    let signed_in = app.api().is_ok();
    let (wanted, entry) = (key.clone(), track.clone());
    let found = blocking(handle, move |store| {
        let found = store.open(&wanted, signed_in);
        let saved = !pinned || !matches!(found, Lookup::Ready(_)) || store.pin(&wanted, &entry).is_ok();
        (found, saved)
    })
    .await?;
    let (data, saved) = match found {
        (Lookup::Ready(data), saved) => (data, saved),
        (Lookup::Expired, _) => return Err("Срок офлайн-доступа истёк: подключитесь к сети и войдите в аккаунт".into()),
        (Lookup::Missing, _) => {
            let data = fetch(handle, app, &key, track.get("ext"), quality).await?;
            let (wanted, entry) = (key.clone(), track.clone());
            blocking(handle, move |store| {
                let saved = store.put(&wanted, &data, &entry, pinned).is_ok();
                (data, saved)
            })
            .await?
        }
    };
    if saved {
        keep_cover(handle.clone(), key, track);
    }
    Ok((data, saved))
}

/// A full track from Audius, through its public API.
async fn audius(id: &str) -> Result<Vec<u8>, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Неверный номер трека".into());
    }
    Ok(http().get(format!("https://api.audius.co/v1/tracks/{id}/stream?app_name=ym-rs"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "Трек Audius недоступен".to_string())?
        .bytes()
        .await
        .map_err(|_| "Трек Audius не загрузился".to_string())?
        .to_vec())
}

/// The cover is fetched aside, so it never holds up the music.
fn keep_cover(handle: tauri::AppHandle, key: String, track: &Value) {
    let Some(url) = track["cover"].as_str().filter(|u| u.starts_with("https://")) else { return };
    let url = url.replace("/400x400", "/200x200");
    if handle.state::<Store>().has_cover(&key) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(answer) = http().get(url).send().await.and_then(|r| r.error_for_status()) else { return };
        if let Ok(data) = answer.bytes().await {
            if data.len() < 1_000_000 {
                handle.state::<Store>().put_cover(&key, &data);
            }
        }
    });
}

/// Plays a track, from the device if it is there; otherwise downloads it and keeps it.
/// Returns false when a newer request has replaced this one.
#[tauri::command]
async fn play(handle: tauri::AppHandle, app: State<'_, App>, player: State<'_, Player>, track: Value, quality: Option<u64>) -> Result<bool, String> {
    let number = app.request.fetch_add(1, Ordering::SeqCst) + 1;
    // Saved even if another track was chosen meanwhile, so the download is not wasted.
    let (data, _) = keep(&handle, &app, &track, quality, false, false).await?;
    if app.request.load(Ordering::SeqCst) != number {
        return Ok(false);
    }
    player.play(data)?;
    Ok(true)
}

/// Downloads a track to keep it, without playing it.
#[tauri::command]
async fn offline_download(handle: tauri::AppHandle, app: State<'_, App>, track: Value, quality: Option<u64>) -> Result<(), String> {
    let (_, saved) = keep(&handle, &app, &track, quality, true, true).await?;
    if saved { Ok(()) } else { Err("Не удалось сохранить: проверьте свободное место".into()) }
}

/// What is on the device, with the covers inside so they show without a connection.
#[tauri::command(async)]
fn offline_list(store: State<Store>) -> Vec<Value> {
    store
        .list()
        .into_iter()
        .map(|mut item| {
            let key = item["key"].as_str().unwrap_or_default().to_string();
            if let Some(data) = store.cover(&key) {
                let kind = if data.starts_with(&[0x89, b'P']) { "png" } else { "jpeg" };
                item["track"]["cover"] = format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)).into();
            }
            item
        })
        .collect()
}

#[tauri::command(async)]
fn offline_remove(store: State<Store>, key: String) {
    store.remove(&key)
}

#[tauri::command(async)]
fn offline_clear(store: State<Store>, all: bool) {
    store.clear(all)
}

/// Cache bytes, downloaded bytes and the cache limit in megabytes.
#[tauri::command(async)]
fn offline_usage(store: State<Store>) -> (u64, u64, u64) {
    let (cached, saved) = store.usage();
    (cached, saved, store.limit())
}

#[tauri::command(async)]
fn offline_limit(store: State<Store>, megabytes: u64) -> Result<(), String> {
    store.set_limit(megabytes.clamp(100, 100_000)).map_err(|e| e.to_string())
}

#[tauri::command]
async fn youtube_search(query: String) -> Result<Vec<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(move || ytdlp::search(&query)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn soundcloud_search(query: String) -> Result<Vec<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(move || ytdlp::soundcloud(&query)).await.map_err(|e| e.to_string())?
}

/// Deezer's public 30-second preview, played through the same player.
#[tauri::command]
async fn play_preview(app: State<'_, App>, player: State<'_, Player>, url: String) -> Result<bool, String> {
    let address = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    if address.scheme() != "https" || !address.host_str().is_some_and(|h| h.ends_with(".dzcdn.net")) {
        return Err("Неверный адрес фрагмента".into());
    }
    let number = app.request.fetch_add(1, Ordering::SeqCst) + 1;
    let data = reqwest::get(address)
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "Фрагмент недоступен".to_string())?
        .bytes()
        .await
        .map_err(|_| "Фрагмент не загрузился".to_string())?
        .to_vec();
    if app.request.load(Ordering::SeqCst) != number {
        return Ok(false);
    }
    player.play(data)?;
    Ok(true)
}

fn bitrate(quality: Option<u64>) -> u64 {
    match quality.unwrap_or(192) {
        128 => 128,
        192 => 192,
        _ => 320,
    }
}

/// Gets a neighbouring track ready before it is asked for.
#[tauri::command]
async fn prefetch(handle: tauri::AppHandle, app: State<'_, App>, store: State<'_, Store>, track: Value, quality: Option<u64>) -> Result<(), String> {
    if !store.has(&track_key(&track)) {
        keep(&handle, &app, &track, quality, false, true).await?;
    }
    Ok(())
}

#[tauri::command]
fn toggle(player: State<Player>) {
    player.toggle()
}

#[tauri::command(async)]
fn seek(player: State<Player>, seconds: f64) -> Result<(), String> {
    player.seek(seconds)
}

#[tauri::command]
fn volume(player: State<Player>, value: f32) {
    player.set_volume(value)
}

#[tauri::command(async)]
fn status(player: State<Player>) -> (f64, bool, bool) {
    player.status()
}

/// What the effects need to know about the music right now.
#[derive(serde::Serialize)]
struct Pulse {
    pulse: f32,
    bass: f32,
    strength: f32,
    hits: i32,
    bpm: i32,
}

#[tauri::command(async)]
fn beat(player: State<Player>, state: State<Mutex<native::Beat>>, paused: bool) -> Pulse {
    static CLOCK: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    let now = CLOCK.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.0;
    let bands = if paused { Vec::new() } else { player.levels() };
    let mut beat = state.lock().unwrap();
    beat.hear(&bands, now);
    Pulse { pulse: beat.pulse, bass: beat.bass, strength: beat.strength, hits: beat.hits, bpm: beat.bpm }
}

/// A new track has its own tempo.
#[tauri::command(async)]
fn beat_reset(state: State<Mutex<native::Beat>>) {
    state.lock().unwrap().reset();
}

#[derive(serde::Deserialize)]
struct Line {
    words: String,
    start: f64,
    length: f64,
}

#[tauri::command(async)]
fn word_times(lines: Vec<Line>) -> Vec<Vec<[f64; 2]>> {
    lines.iter().map(|l| native::word_times(&l.words, l.start, l.length)).collect()
}

/// What the phone's notification shows. A computer has nothing to do here.
#[tauri::command(async)]
fn media_state(info: serde_json::Value) -> Result<(), String> {
    #[cfg(target_os = "android")]
    mobile::call("media", info)?;
    #[cfg(not(target_os = "android"))]
    let _ = info;
    Ok(())
}

/// The colour behind the phone's system bars.
#[tauri::command(async)]
fn bar_color(color: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    mobile::call("bars", serde_json::json!({ "color": color }))?;
    #[cfg(not(target_os = "android"))]
    let _ = color;
    Ok(())
}

#[tauri::command]
fn set_eq(player: State<Player>, gains: [f32; 10]) {
    *player.gains.lock().unwrap() = gains.map(|g| g.clamp(-12.0, 12.0));
}

#[tauri::command]
fn custom_css() -> String {
    fs::read_to_string(config_dir().join("style.css")).unwrap_or_default()
}

#[tauri::command]
fn save_css(css: String) -> Result<(), String> {
    fs::create_dir_all(config_dir())
        .and_then(|_| fs::write(config_dir().join("style.css"), css))
        .map_err(|e| e.to_string())
}

/// With the screen off Android slows the page's timers down to almost nothing, so the
/// next track would never start. This thread tells the page that the track is over.
#[cfg(target_os = "android")]
fn watch_end(handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut waited = 0u32;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let finished = handle.try_state::<Player>().is_some_and(|p| p.status().2);
            waited = if finished { waited + 1 } else { 0 };
            // Again every few seconds, in case the first call found the page busy.
            if waited % 8 == 1 {
                if let Some(page) = handle.get_webview_window("main") {
                    let _ = page.eval("window.ymEnded && ymEnded()");
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(mobile::plugin());
    builder
        .manage(App::default())
        .manage(Mutex::new(native::Beat::default()))
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                let _ = CONFIG.set(app.path().app_config_dir()?);
                ytdlp::set_temp(app.path().app_cache_dir()?);
            }
            // On Android the audio output is available only after the app has started.
            app.manage(Player::new()?);
            #[cfg(target_os = "android")]
            watch_end(app.handle().clone());
            // Versions up to 0.6 kept a few tracks here.
            if let Ok(old) = app.path().app_cache_dir() {
                let _ = fs::remove_dir_all(old.join("ym-rs-audio"));
            }
            app.manage(Store::new(app.path().app_data_dir()?.join("offline"))?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![login, restore, search, likes, play, toggle, seek, volume, status, set_eq, media_state, custom_css, save_css, wave, wave_feedback, wave_settings, liked_ids, mark, playlists, playlist, album, artist, chart, lyrics, open_service, login_yandex, external_search, save_key, open_key_page, play_preview, offline_download, offline_list, offline_remove, offline_clear, offline_usage, offline_limit, youtube_search, import_playlist, prefetch, soundcloud_search, bar_color, beat, beat_reset, word_times])
        .run(tauri::generate_context!())
        .expect("cannot start the application");
}
