//! Tracks kept on the device: everything that was played (the oldest make room for new ones)
//! and everything that was downloaded on purpose (kept until deleted).

use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, sync::Mutex, time::SystemTime};

const DEFAULT_LIMIT: u64 = 1024;

pub struct Store {
    dir: PathBuf,
    /// Writing and clearing out must not run into each other.
    lock: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, lock: Mutex::new(()) }
    }

    fn file(&self, key: &str, kind: &str) -> PathBuf {
        self.dir.join(format!("{:x}.{kind}", md5::compute(key)))
    }

    fn meta(&self, key: &str) -> Option<Value> {
        serde_json::from_slice(&fs::read(self.file(key, "json")).ok()?).ok()
    }

    pub fn has(&self, key: &str) -> bool {
        self.file(key, "audio").is_file()
    }

    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        let path = self.file(key, "audio");
        let data = fs::read(&path).ok()?;
        // Played again, so it is the last to be cleared out.
        if let Ok(file) = fs::File::options().write(true).open(&path) {
            let _ = file.set_modified(SystemTime::now());
        }
        Some(data)
    }

    pub fn put(&self, key: &str, data: &[u8], track: &Value, pinned: bool) -> std::io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        fs::create_dir_all(&self.dir)?;
        let pinned = pinned || self.meta(key).is_some_and(|m| m["pinned"] == true);
        let part = self.file(key, "part");
        fs::write(&part, data)?;
        fs::rename(&part, self.file(key, "audio"))?;
        let meta = serde_json::json!({ "key": key, "pinned": pinned, "track": track });
        fs::write(self.file(key, "json"), meta.to_string())?;
        self.trim();
        Ok(())
    }

    /// Marks a track that is already here as downloaded on purpose.
    pub fn pin(&self, key: &str, track: &Value) -> std::io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        let meta = serde_json::json!({ "key": key, "pinned": true, "track": track });
        fs::write(self.file(key, "json"), meta.to_string())
    }

    pub fn has_cover(&self, key: &str) -> bool {
        self.file(key, "img").is_file()
    }

    pub fn put_cover(&self, key: &str, data: &[u8]) {
        let _guard = self.lock.lock().unwrap();
        if self.has(key) {
            let _ = fs::write(self.file(key, "img"), data);
        }
    }

    pub fn cover(&self, key: &str) -> Option<Vec<u8>> {
        fs::read(self.file(key, "img")).ok()
    }

    /// Newest first.
    pub fn list(&self) -> Vec<Value> {
        self.audio_files()
            .into_iter()
            .filter_map(|(_, _, path)| serde_json::from_slice(&fs::read(path.with_extension("json")).ok()?).ok())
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
        fs::write(self.dir.join("limit"), megabytes.to_string())?;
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
        let mut used = 0;
        for (_, size, path) in self.audio_files() {
            if !pinned(&path) {
                used += size;
                if used > limit {
                    delete(&path);
                }
            }
        }
    }
}

fn pinned(audio: &Path) -> bool {
    fs::read(audio.with_extension("json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|m| m["pinned"] == true)
}

fn delete(audio: &Path) {
    for kind in ["audio", "json", "img"] {
        let _ = fs::remove_file(audio.with_extension(kind));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_downloads_and_drops_old_cache() {
        let dir = std::env::temp_dir().join(format!("ym-offline-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        store.set_limit(1).unwrap();
        let track = serde_json::json!({ "title": "T" });
        let big = vec![0u8; 700 * 1024];
        store.put("saved", &big, &track, true).unwrap();
        store.put("old", &big, &track, false).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        store.put("new", &big, &track, false).unwrap();
        assert!(store.has("saved") && store.has("new") && !store.has("old"));
        assert_eq!(store.get("new").map(|d| d.len()), Some(big.len()));
        // Playing a downloaded track does not turn it back into cache.
        store.put("saved", &big, &track, false).unwrap();
        store.clear(false);
        assert_eq!(store.list().len(), 1);
        assert_eq!(store.list()[0]["key"], "saved");
        store.clear(true);
        assert!(store.list().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
