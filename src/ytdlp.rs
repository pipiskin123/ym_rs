//! Audio only, through yt-dlp: the installed program on a computer, the bundled one on Android.
//! No shell is involved.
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
    let mut command = program();
    command.args(COMMON).args(args);
    let out = finish(command, LIMIT)?;
    if !out.status.success() || out.stdout.is_empty() {
        let text = String::from_utf8_lossy(&out.stderr);
        let last = text.lines().rev().find(|l| l.starts_with("ERROR")).unwrap_or("трек не найден");
        return Err(format!("yt-dlp: {}", last.chars().take(160).collect::<String>()));
    }
    Ok(out.stdout)
}

/// A download that takes longer than this is stuck.
#[cfg(not(target_os = "android"))]
const LIMIT: std::time::Duration = std::time::Duration::from_secs(240);

/// Like `Command::output`, but the program is stopped when it runs too long.
#[cfg(not(target_os = "android"))]
fn finish(mut command: std::process::Command, limit: std::time::Duration) -> Result<std::process::Output, String> {
    use std::{io::Read, process::Stdio, time::Instant};
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|_| "Не найдена программа yt-dlp: установите её и перезапустите плеер".to_string())?;
    // The pipes are emptied aside, or a talkative program would stop on a full one.
    fn drain(mut pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut data = Vec::new();
            let _ = pipe.read_to_end(&mut data);
            data
        })
    }
    let (out, err) = (child.stdout.take().map(drain), child.stderr.take().map(drain));
    let deadline = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("yt-dlp: сервис не отвечает".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    let read = |pipe: Option<std::thread::JoinHandle<Vec<u8>>>| pipe.and_then(|t| t.join().ok()).unwrap_or_default();
    Ok(std::process::Output { status, stdout: read(out), stderr: read(err) })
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
/// Duplicates and the number of downloads at once are looked after by the caller.
pub fn audio(target: &str) -> Result<Vec<u8>, String> {
    download(target)
}

/// SoundCloud also offers the whole file, which is much quicker than its stream of pieces.
fn formats(target: &str) -> String {
    if target.starts_with("https://soundcloud.com/") {
        format!("bestaudio[protocol^=http][ext=mp3]/{FORMATS}")
    } else {
        FORMATS.to_string()
    }
}

fn download(target: &str) -> Result<Vec<u8>, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = TEMP.get().cloned().unwrap_or_else(std::env::temp_dir).join(format!("ym-rs-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let template = dir.join("a.%(ext)s");
    let result = run(&["-N", "4", "--max-filesize", "150M", "-f", &formats(target), "-x", "--audio-format", "best",
        "--no-simulate", "--print", "after_move:filepath", "-o", &template.to_string_lossy(), "--", target])
        .and_then(|_| ["m4a", "mp3"].iter().find_map(|ext| std::fs::read(dir.join(format!("a.{ext}"))).ok())
            .ok_or_else(|| "Не удалось получить звук: проверьте, что установлен ffmpeg".to_string()));
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// The quick list takes one request. Older yt-dlp versions put no names in it; then each
/// result is opened, which is many times slower.
pub fn soundcloud(query: &str) -> Result<Vec<Value>, String> {
    let search = format!("scsearch8:{query}");
    let read = |how: &[&str]| -> Result<Vec<Value>, String> {
        let args: Vec<&str> = how.iter().copied().chain(["-J", "--", &search]).collect();
        let body: Value = serde_json::from_slice(&run(&args)?).map_err(|e| e.to_string())?;
        Ok(soundcloud_items(&body))
    };
    let quick = read(&["--flat-playlist"])?;
    if !quick.is_empty() {
        return Ok(quick);
    }
    read(&["--ignore-no-formats-error"])
}

fn soundcloud_items(body: &Value) -> Vec<Value> {
    body["entries"].as_array().into_iter().flatten().filter_map(|t| {
        let link = t["webpage_url"].as_str()?;
        t["title"].as_str()?;
        // The quick list has every size of the cover; a middle one is enough.
        let cover = t["thumbnails"].as_array()
            .and_then(|all| all.iter().find(|c| c["id"] == "t300x300").or_else(|| all.last()))
            .map_or(&t["thumbnail"], |c| &c["url"]);
        Some(json!({ "link": link, "title": t["title"], "artist": t["uploader"],
            "seconds": t["duration"].as_f64().unwrap_or(0.0) as u64, "cover": cover }))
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

    #[cfg(unix)]
    #[test]
    fn stops_a_stuck_program() {
        let mut command = std::process::Command::new("sleep");
        command.arg("5");
        assert!(super::finish(command, std::time::Duration::from_millis(200)).is_err());
    }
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
