//! Tracks kept on the device: everything that was played (the oldest make room for new ones)
//! and everything that was downloaded on purpose (kept until deleted).
//!
//! Every entry carries the hash of its sound and a signature made with a key of this device.
//! That catches damaged files and a hand-edited index. It is not copy protection: the key and
//! the sound are both on the same device.

use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex, time::{Duration, SystemTime, UNIX_EPOCH}};

const DEFAULT_LIMIT: u64 = 1024;
/// How long a Yandex track plays without the account being confirmed again.
const LICENCE: u64 = 30 * 24 * 3600;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Status {
    /// Saved by an earlier version: its hash is taken at the first play.
    PendingVerify,
    Verified,
    /// The sound or the index does not match: it is downloaded again.
    Quarantined,
    /// A Yandex track that has not been confirmed for too long.
    Expired,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Self::PendingVerify => "pending_verify",
            Self::Verified => "verified",
            Self::Quarantined => "quarantined",
            Self::Expired => "expired",
        }
    }

    fn read(name: &str) -> Self {
        match name {
            "pending_verify" => Self::PendingVerify,
            "verified" => Self::Verified,
            "expired" => Self::Expired,
            _ => Self::Quarantined,
        }
    }

    /// What an entry becomes when it is about to be played.
    fn next(self, intact: bool, stale: bool, signed_in: bool) -> Self {
        match self {
            Self::Quarantined => Self::Quarantined,
            _ if !intact => Self::Quarantined,
            _ if signed_in => Self::Verified,
            Self::Expired => Self::Expired,
            _ if stale => Self::Expired,
            _ => Self::Verified,
        }
    }
}

#[derive(Debug)]
pub enum Lookup {
    Ready(Vec<u8>),
    /// Not here, or not to be trusted: download it.
    Missing,
    Expired,
}

pub struct Store {
    dir: PathBuf,
    secret: Vec<u8>,
    /// Writing and clearing out must not run into each other.
    lock: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&dir)?;
        let path = dir.join("key");
        let (secret, fresh) = match fs::read(&path) {
            Ok(secret) if secret.len() == 32 => (secret, false),
            _ => {
                let mut secret = vec![0u8; 32];
                getrandom::getrandom(&mut secret).map_err(|e| std::io::Error::other(e.to_string()))?;
                write_atomic(&path, &secret)?;
                (secret, true)
            }
        };
        let store = Self { dir, secret, lock: Mutex::new(()) };
        if fresh {
            store.adopt();
        }
        Ok(store)
    }

    /// Signs what an earlier version saved. It happens once, when the key is made; from then
    /// on an entry without a signature is not trusted.
    fn adopt(&self) {
        for (_, _, path) in self.audio_files() {
            let Some(mut meta) = read_json(&path.with_extension("json")) else { continue };
            let key = meta["key"].as_str().unwrap_or_default().to_string();
            meta["source"] = source_of(&key).into();
            meta["sha256"] = "".into();
            meta["status"] = Status::PendingVerify.name().into();
            meta["verified_at"] = now().into();
            let _ = self.write_meta(&key, meta);
        }
    }

    fn file(&self, key: &str, kind: &str) -> PathBuf {
        self.dir.join(format!("{:x}.{kind}", md5::compute(key)))
    }

    fn signature(&self, meta: &Value) -> Hmac<Sha256> {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.secret).expect("any key length works");
        for field in ["key", "sha256", "status", "source", "verified_at", "pinned"] {
            mac.update(meta[field].to_string().as_bytes());
            mac.update(b"\0");
        }
        mac
    }

    fn write_meta(&self, key: &str, mut meta: Value) -> std::io::Result<()> {
        meta["tag"] = hex(&self.signature(&meta).finalize().into_bytes()).into();
        write_atomic(&self.file(key, "json"), meta.to_string().as_bytes())
    }

    /// The entry of a track, if its signature holds.
    fn meta(&self, key: &str) -> Option<Value> {
        let meta = read_json(&self.file(key, "json"))?;
        let tag = unhex(meta["tag"].as_str()?)?;
        (meta["key"] == key && self.signature(&meta).verify_slice(&tag).is_ok()).then_some(meta)
    }

    /// A cheap check that does not read the sound.
    pub fn has(&self, key: &str) -> bool {
        self.file(key, "audio").is_file()
            && self.meta(key).is_some_and(|m| m["status"] != Status::Quarantined.name())
    }

    /// The sound of a track, after checking it against its entry. `signed_in` means the account
    /// was accepted by Yandex in this run, which renews its tracks.
    pub fn open(&self, key: &str, signed_in: bool) -> Lookup {
        let path = self.file(key, "audio");
        // Locked before reading, so that a save in progress cannot look like damage.
        let _guard = self.lock.lock().unwrap();
        let Ok(data) = fs::read(&path) else { return Lookup::Missing };
        let Some(mut meta) = self.meta(key) else { return Lookup::Missing };
        let hash = hex(&Sha256::digest(&data));
        let status = Status::read(meta["status"].as_str().unwrap_or_default());
        let intact = status == Status::PendingVerify || meta["sha256"] == hash.as_str();
        // Only Yandex tracks run out: the others have nothing to confirm them with.
        let licensed = meta["source"] == "yandex";
        let age = now().saturating_sub(meta["verified_at"].as_u64().unwrap_or(0));
        let next = status.next(intact, licensed && age > LICENCE, licensed && signed_in);
        let renew = licensed && signed_in && age > 24 * 3600;
        if next != status || renew {
            meta["status"] = next.name().into();
            if next == Status::Verified {
                meta["sha256"] = hash.into();
            }
            if renew {
                meta["verified_at"] = now().into();
            }
            let _ = self.write_meta(key, meta);
        }
        match next {
            Status::Verified => {
                // Played again, so it is the last to be cleared out.
                if let Ok(file) = fs::File::options().write(true).open(&path) {
                    let _ = file.set_modified(SystemTime::now());
                }
                Lookup::Ready(data)
            }
            Status::Expired => Lookup::Expired,
            _ => Lookup::Missing,
        }
    }

    /// Writes the sound aside, reads it back to compare, and only then puts it in place.
    pub fn put(&self, key: &str, data: &[u8], track: &Value, pinned: bool) -> std::io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        fs::create_dir_all(&self.dir)?;
        let pinned = pinned || read_json(&self.file(key, "json")).is_some_and(|m| m["pinned"] == true);
        let hash = hex(&Sha256::digest(data));
        let part = self.file(key, "part");
        let written = write_synced(&part, data)
            .and_then(|()| fs::read(&part))
            .and_then(|back| if hex(&Sha256::digest(back)) == hash { Ok(()) } else { Err(std::io::Error::other("the file was written wrong")) })
            .and_then(|()| fs::rename(&part, self.file(key, "audio")));
        if written.is_err() {
            let _ = fs::remove_file(&part);
        }
        written?;
        self.write_meta(key, serde_json::json!({
            "key": key, "pinned": pinned, "track": track, "source": source_of(key),
            "sha256": hash, "status": Status::Verified.name(), "verified_at": now(),
        }))?;
        self.trim();
        Ok(())
    }

    /// Marks a track that is already here as downloaded on purpose.
    pub fn pin(&self, key: &str, track: &Value) -> std::io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        let mut meta = self.meta(key).ok_or_else(|| std::io::Error::other("no such entry"))?;
        meta["pinned"] = true.into();
        meta["track"] = track.clone();
        self.write_meta(key, meta)
    }

    /// Remembers which track holds the sound of an outside address.
    pub fn link(&self, target: &str, key: &str) {
        let _ = write_atomic(&self.file(target, "src"), key.as_bytes());
    }

    /// The same sound already saved under another track, so it need not be downloaded twice.
    pub fn twin(&self, target: &str) -> Option<Vec<u8>> {
        let key = fs::read_to_string(self.file(target, "src")).ok()?;
        match self.open(&key, false) {
            Lookup::Ready(data) => Some(data),
            _ => None,
        }
    }

    pub fn has_cover(&self, key: &str) -> bool {
        self.file(key, "img").is_file()
    }

    pub fn put_cover(&self, key: &str, data: &[u8]) {
        let _guard = self.lock.lock().unwrap();
        if self.file(key, "audio").is_file() {
            let _ = write_atomic(&self.file(key, "img"), data);
        }
    }

    pub fn cover(&self, key: &str) -> Option<Vec<u8>> {
        fs::read(self.file(key, "img")).ok()
    }

    /// Newest first.
    pub fn list(&self) -> Vec<Value> {
        self.audio_files()
            .into_iter()
            .filter_map(|(_, _, path)| read_json(&path.with_extension("json")))
            .filter(|m| m["status"] != Status::Quarantined.name())
            .collect()
    }

    pub fn remove(&self, key: &str) {
        let _guard = self.lock.lock().unwrap();
        delete(&self.file(key, "audio"));
    }

    /// Deletes what was only cached, or with `all` the downloads too.
    pub fn clear(&self, all: bool) {
        let _guard = self.lock.lock().unwrap();
        for (_, _, path) in self.audio_files() {
            if all || !pinned(&path) {
                delete(&path);
            }
        }
    }

    /// Bytes taken by the cache and by the downloads.
    pub fn usage(&self) -> (u64, u64) {
        self.audio_files().iter().fold((0, 0), |(cached, saved), (_, size, path)| {
            if pinned(path) { (cached, saved + size) } else { (cached + size, saved) }
        })
    }

    /// Megabytes allowed for the cache; downloads are not counted.
    pub fn limit(&self) -> u64 {
        fs::read_to_string(self.dir.join("limit")).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(DEFAULT_LIMIT)
    }

    pub fn set_limit(&self, megabytes: u64) -> std::io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        fs::create_dir_all(&self.dir)?;
        write_atomic(&self.dir.join("limit"), megabytes.to_string().as_bytes())?;
        self.trim();
        Ok(())
    }

    fn audio_files(&self) -> Vec<(SystemTime, u64, PathBuf)> {
        let Ok(entries) = fs::read_dir(&self.dir) else { return Vec::new() };
        let mut files: Vec<_> = entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "audio"))
            .filter_map(|e| {
                let meta = e.metadata().ok()?;
                Some((meta.modified().ok()?, meta.len(), e.path()))
            })
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0));
        files
    }

    fn trim(&self) {
        let limit = self.limit().saturating_mul(1024 * 1024);
        let files = self.audio_files();
        // Usually everything fits, and then no entry has to be read at all.
        if files.iter().map(|f| f.1).sum::<u64>() <= limit {
            return;
        }
        let mut used = 0;
        for (_, size, path) in files {
            if !pinned(&path) {
                used += size;
                if used > limit {
                    delete(&path);
                }
            }
        }
    }
}

/// Ids of tracks from other services start with "ext:".
fn source_of(key: &str) -> &'static str {
    if key.starts_with("ext:") { "external" } else { "yandex" }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_secs()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 || !text.is_ascii() {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

fn write_synced(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(data)?;
    file.sync_all()
}

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".tmp");
    write_synced(Path::new(&part), data)?;
    fs::rename(&part, path)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn pinned(audio: &Path) -> bool {
    read_json(&audio.with_extension("json")).is_some_and(|m| m["pinned"] == true)
}

fn delete(audio: &Path) {
    for kind in ["audio", "json", "img"] {
        let _ = fs::remove_file(audio.with_extension(kind));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ym-offline-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn ready(store: &Store, key: &str) -> bool {
        matches!(store.open(key, false), Lookup::Ready(_))
    }

    #[test]
    fn keeps_downloads_and_drops_old_cache() {
        let dir = folder("limit");
        let store = Store::new(dir.clone()).unwrap();
        store.set_limit(1).unwrap();
        let track = serde_json::json!({ "title": "T" });
        let big = vec![0u8; 700 * 1024];
        store.put("saved", &big, &track, true).unwrap();
        store.put("old", &big, &track, false).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        store.put("new", &big, &track, false).unwrap();
        assert!(store.has("saved") && store.has("new") && !store.has("old"));
        assert!(ready(&store, "new"));
        // Playing a downloaded track does not turn it back into cache.
        store.put("saved", &big, &track, false).unwrap();
        store.clear(false);
        assert_eq!(store.list().len(), 1);
        assert_eq!(store.list()[0]["key"], "saved");
        store.clear(true);
        assert!(store.list().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quarantines_damaged_sound_and_edited_entries() {
        let dir = folder("damage");
        let store = Store::new(dir.clone()).unwrap();
        let track = Value::Null;
        store.put("1", b"sound", &track, true).unwrap();
        fs::write(store.file("1", "audio"), b"other").unwrap();
        assert!(matches!(store.open("1", true), Lookup::Missing));
        assert!(!store.has("1"));
        // Downloading it again keeps it among the downloads.
        store.put("1", b"sound", &track, false).unwrap();
        assert!(ready(&store, "1") && store.meta("1").unwrap()["pinned"] == true);
        let mut meta = read_json(&store.file("1", "json")).unwrap();
        meta["verified_at"] = (now() + LICENCE).into();
        fs::write(store.file("1", "json"), meta.to_string()).unwrap();
        assert!(!ready(&store, "1"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn expires_yandex_tracks_only_and_renews_them() {
        let dir = folder("expiry");
        let store = Store::new(dir.clone()).unwrap();
        for key in ["1", "ext:youtube:a"] {
            store.put(key, b"sound", &Value::Null, true).unwrap();
            let mut meta = store.meta(key).unwrap();
            meta["verified_at"] = (now() - LICENCE - 10).into();
            store.write_meta(key, meta).unwrap();
        }
        assert!(matches!(store.open("1", false), Lookup::Expired));
        assert!(ready(&store, "ext:youtube:a"));
        assert!(matches!(store.open("1", true), Lookup::Ready(_)));
        assert!(ready(&store, "1"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn adopts_what_an_earlier_version_saved() {
        let dir = folder("adopt");
        fs::create_dir_all(&dir).unwrap();
        let name = format!("{:x}", md5::compute("7"));
        fs::write(dir.join(format!("{name}.audio")), b"sound").unwrap();
        fs::write(dir.join(format!("{name}.json")), r#"{"key":"7","pinned":true,"track":{}}"#).unwrap();
        let store = Store::new(dir.clone()).unwrap();
        assert!(ready(&store, "7"));
        assert_eq!(store.meta("7").unwrap()["status"], "verified");
        // The same sound under another address is found without a download.
        store.link("target", "7");
        assert_eq!(store.twin("target").as_deref(), Some(b"sound".as_slice()));
        fs::remove_dir_all(dir).unwrap();
    }
}
