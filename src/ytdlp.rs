//! Audio only, through yt-dlp: the installed program on a computer, the bundled one on Android.
//! No shell is involved.
use std::{collections::BTreeMap, sync::{Arc, Mutex}};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{atomic::{AtomicU64, Ordering}, OnceLock};

/// An app on Android may write only to its own folders.
static TEMP: OnceLock<PathBuf> = OnceLock::new();

#[cfg(target_os = "android")]
pub fn set_temp(path: PathBuf) {
    let _ = std::fs::create_dir_all(&path);
    let _ = TEMP.set(path);
}

const COMMON: [&str; 4] = ["--no-warnings", "--no-playlist", "--socket-timeout", "20"];

/// The last choice is a video with sound, from which only the sound is kept.
const FORMATS: &str = "bestaudio[acodec^=mp4a]/bestaudio[acodec=mp3]/bestaudio[ext=m4a]/best[acodec^=mp4a]/best[ext=mp4]";

#[cfg(target_os = "android")]
fn run(args: &[&str]) -> Result<Vec<u8>, String> {
    let args: Vec<&str> = COMMON.iter().chain(args).copied().collect();
    let answer = crate::mobile::call("ytdlp", json!({ "args": args }))?;
    match answer["out"].as_str() {
        Some(out) if !out.is_empty() => Ok(out.as_bytes().to_vec()),
        _ => Err("yt-dlp: трек не найден".into()),
    }
}

/// The Windows archive carries yt-dlp, ffmpeg and Deno next to the player, so that folder is
/// searched first.
#[cfg(not(target_os = "android"))]
fn program() -> std::process::Command {
    let mut command = std::process::Command::new("yt-dlp");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window flashes up for every track.
        command.creation_flags(0x0800_0000);
        if let Some(folder) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) {
            let old = std::env::var_os("PATH").unwrap_or_default();
            if let Ok(path) = std::env::join_paths(std::iter::once(folder).chain(std::env::split_paths(&old))) {
                command.env("PATH", path);
            }
        }
    }
    command
}

#[cfg(not(target_os = "android"))]
fn run(args: &[&str]) -> Result<Vec<u8>, String> {
    let out = program()
        .args(COMMON)
        .args(args)
        .output()
        .map_err(|_| "Не найдена программа yt-dlp: установите её и перезапустите плеер".to_string())?;
    if !out.status.success() || out.stdout.is_empty() {
        let text = String::from_utf8_lossy(&out.stderr);
        let last = text.lines().rev().find(|l| l.starts_with("ERROR")).unwrap_or("трек не найден");
        return Err(format!("yt-dlp: {}", last.chars().take(160).collect::<String>()));
    }
    Ok(out.stdout)
}

/// A YouTube id or SoundCloud link is played as is; anything else is looked up on YouTube by name.
pub fn target(service: &str, id: &str, query: &str) -> Result<String, String> {
    let plain = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    Ok(match service {
        "youtube" if plain => format!("https://www.youtube.com/watch?v={id}"),
        "soundcloud" if id.starts_with("https://soundcloud.com/") => id.to_string(),
        _ if !query.trim().is_empty() => format!("ytsearch1:{}", query.trim()),
        _ => return Err("Нечего искать".into()),
    })
}

/// Takes MP3 or AAC, which the player decodes itself. ffmpeg only copies the sound into a
/// clean file, so it does not need any encoder (many builds come without the MP3 one).
pub fn audio(target: &str) -> Result<Vec<u8>, String> {
    // One download per track: a second request waits for the first and takes it from the disk.
    static BUSY: Mutex<BTreeMap<String, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let turn = BUSY.lock().unwrap().entry(target.to_string()).or_default().clone();
    let _turn = turn.lock().unwrap_or_else(|e| e.into_inner());
    let kept = TEMP.get().cloned().or_else(dirs::cache_dir).map(|d| d.join("ym-rs-audio"));
    let file = kept.as_ref().map(|d| d.join(format!("{:x}", md5::compute(target))));
    if let Some(data) = file.as_ref().and_then(|f| std::fs::read(f).ok()) {
        return Ok(data);
    }
    let data = download(target)?;
    if let (Some(dir), Some(file)) = (&kept, &file) {
        // A failure to keep the track only means it is downloaded again next time.
        let part = file.with_extension("part");
        if std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&part, &data)).and_then(|_| std::fs::rename(&part, file)).is_ok() {
            trim(dir, KEPT);
        }
    }
    Ok(data)
}

/// How many tracks from other services stay on the disk.
const KEPT: usize = 40;

fn trim(dir: &std::path::Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(path);
    }
}

fn download(target: &str) -> Result<Vec<u8>, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = TEMP.get().cloned().unwrap_or_else(std::env::temp_dir).join(format!("ym-rs-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let template = dir.join("a.%(ext)s");
    let result = run(&["-N", "4", "--max-filesize", "150M", "-f", FORMATS, "-x", "--audio-format", "best",
        "--no-simulate", "--print", "after_move:filepath", "-o", &template.to_string_lossy(), "--", target])
        .and_then(|_| ["m4a", "mp3"].iter().find_map(|ext| std::fs::read(dir.join(format!("a.{ext}"))).ok())
            .ok_or_else(|| "Не удалось получить звук: проверьте, что установлен ffmpeg".to_string()));
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Each result is read in full, as SoundCloud's quick list carries no names.
pub fn soundcloud(query: &str) -> Result<Vec<Value>, String> {
    let out = run(&["--ignore-no-formats-error", "-J", "--", &format!("scsearch8:{query}")])?;
    let body: Value = serde_json::from_slice(&out).map_err(|e| e.to_string())?;
    Ok(soundcloud_items(&body))
}

fn soundcloud_items(body: &Value) -> Vec<Value> {
    body["entries"].as_array().into_iter().flatten().filter_map(|t| {
        let link = t["webpage_url"].as_str()?;
        Some(json!({ "link": link, "title": t["title"], "artist": t["uploader"],
            "seconds": t["duration"].as_f64().unwrap_or(0.0) as u64, "cover": t["thumbnail"] }))
    }).collect()
}

pub fn search(query: &str) -> Result<Vec<Value>, String> {
    let out = run(&["--flat-playlist", "-J", "--", &format!("ytsearch20:{query}")])?;
    let body: Value = serde_json::from_slice(&out).map_err(|e| e.to_string())?;
    Ok(body["entries"].as_array().into_iter().flatten().map(|t| {
        let id = t["id"].as_str().unwrap_or("");
        json!({ "id": id, "title": t["title"], "artist": t["channel"], "seconds": t["duration"].as_f64().unwrap_or(0.0) as u64,
            "cover": format!("https://i.ytimg.com/vi/{id}/default.jpg") })
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::target;
    #[test]
    fn reads_soundcloud_results() {
        let body = serde_json::json!({ "entries": [null, { "webpage_url": "https://soundcloud.com/a/b", "title": "T", "uploader": "U", "duration": 61.7 }] });
        let found = super::soundcloud_items(&body);
        assert_eq!((found.len(), found[0]["seconds"].as_u64()), (1, Some(61)));
    }

    #[test]
    fn builds_safe_targets() {
        assert_eq!(target("youtube", "ab_-1", "x").unwrap(), "https://www.youtube.com/watch?v=ab_-1");
        assert_eq!(target("spotify", "abc", "a b").unwrap(), "ytsearch1:a b");
        assert_eq!(target("soundcloud", "--exec=x", "--exec=y").unwrap(), "ytsearch1:--exec=y");
        assert!(target("vk", "", " ").is_err());
    }
}
