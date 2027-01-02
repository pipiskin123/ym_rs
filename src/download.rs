//! What may be downloaded, and how much of it at once.

use std::{collections::HashMap, sync::{Arc, Mutex}};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard, Semaphore, SemaphorePermit};

/// All downloads together, and how many of them may be ones nobody is waiting for.
const TOTAL: usize = 3;
const BACKGROUND: usize = if cfg!(target_os = "android") { 1 } else { 2 };

pub struct Gate {
    /// One download per track: whoever asks second waits and takes it from the disk.
    busy: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    total: Semaphore,
    background: Semaphore,
}

impl Default for Gate {
    fn default() -> Self {
        Self { busy: Mutex::default(), total: Semaphore::new(TOTAL), background: Semaphore::new(BACKGROUND) }
    }
}

impl Gate {
    /// Taken by downloads made in advance, so that a press on "play" never stands behind them.
    /// It has to be taken before the track's own lock.
    pub async fn background(&self) -> SemaphorePermit<'_> {
        self.background.acquire().await.expect("the semaphore is never closed")
    }

    pub async fn track(&self, key: &str) -> OwnedMutexGuard<()> {
        let lock = self.busy.lock().unwrap().entry(key.to_string()).or_default().clone();
        lock.lock_owned().await
    }

    /// Taken only around the network, never for what is already on the device.
    pub async fn network(&self) -> SemaphorePermit<'_> {
        self.total.acquire().await.expect("the semaphore is never closed")
    }
}

/// The only places sound is taken from.
#[derive(Debug, PartialEq)]
pub enum Source {
    /// Only for a signed-in account; the server decides what that account may hear.
    Yandex,
    /// Audius has a public streaming API.
    Audius,
    /// Through yt-dlp: a direct id or link, or a search on YouTube by name.
    External,
}

impl Source {
    pub fn of(ext: Option<&serde_json::Value>) -> Result<Self, String> {
        let Some(ext) = ext.filter(|e| e.is_object()) else { return Ok(Self::Yandex) };
        match ext["service"].as_str() {
            Some("audius") => Ok(Self::Audius),
            Some("youtube" | "soundcloud" | "spotify" | "deezer" | "apple") => Ok(Self::External),
            _ => Err("Этот источник не поддерживается".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_unknown_sources() {
        assert_eq!(Source::of(None), Ok(Source::Yandex));
        assert_eq!(Source::of(Some(&serde_json::json!({ "service": "audius" }))), Ok(Source::Audius));
        assert!(Source::of(Some(&serde_json::json!({ "service": "evil" }))).is_err());
        assert!(Source::of(Some(&serde_json::json!({}))).is_err());
    }
}
