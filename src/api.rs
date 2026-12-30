//! Minimal client for the unofficial Yandex Music API.
use serde::Serialize;
use serde_json::Value;

const BASE: &str = "https://api.music.yandex.net";
const LYRICS_KEY: &[u8] = b"p93jhgh689SBReK6ghtw62";
const SIGN_SALT: &str = "XGRlBW9FXlekgbPrRHuSiA";

#[derive(Serialize)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artists: Vec<Link>,
    pub duration_ms: u64,
    pub cover: Option<String>,
    pub album: Option<Link>,
}

/// A name that leads to an artist or album page.
#[derive(Serialize)]
pub struct Link {
    pub id: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct Page {
    pub title: String,
    pub subtitle: String,
    pub cover: Option<String>,
    pub artists: Vec<Link>,
    pub albums: Vec<Album>,
    pub tracks: Vec<Track>,
}

#[derive(Serialize)]
pub struct Album {
    pub id: String,
    pub title: String,
    pub year: Option<u64>,
    pub cover: Option<String>,
}

fn link_of(v: &Value, name: &str) -> Option<Link> {
    Some(Link { id: id_of(&v["id"])?, name: v[name].as_str()?.to_string() })
}

fn links(v: &Value) -> Vec<Link> {
    v.as_array().into_iter().flatten().filter_map(|a| link_of(a, "name")).collect()
}

#[derive(Serialize)]
pub struct Playlist {
    pub kind: u64,
    pub title: String,
    pub count: u64,
    pub cover: Option<String>,
}

/// Covers come as "host/path/%%", where %% stands for the size.
fn cover_url(v: &Value) -> Option<String> {
    let uri = v.as_str()?;
    let uri = uri.trim_start_matches("https://");
    let host = uri.split('/').next()?;
    (host.ends_with(".yandex.net") || host.ends_with(".yandex.ru")).then(|| format!("https://{}", uri.replace("%%", "400x400")))
}

/// The personal radio station, "Моя волна".
const WAVE: &str = "user:onyourwave";

#[derive(Serialize)]
pub struct Batch {
    pub batch: String,
    pub tracks: Vec<Track>,
}

#[derive(Clone)]
pub struct Api {
    http: reqwest::Client,
    token: String,
}

/// The library's own message ("error sending request") hides the reason, so the cause is added.
fn err(e: reqwest::Error) -> String {
    let e = e.without_url();
    let mut cause: &dyn std::error::Error = &e;
    while let Some(next) = cause.source() {
        cause = next;
    }
    if e.is_timeout() {
        "Нет связи с сервером: он не отвечает".into()
    } else if e.is_request() || e.is_connect() {
        format!("Нет связи с сервером, проверьте интернет и VPN ({cause})")
    } else {
        e.to_string()
    }
}

/// A phone often drops a connection when it changes networks, so a failed send is repeated twice.
async fn send(request: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    for _ in 0..2 {
        let Some(copy) = request.try_clone() else { break };
        match copy.send().await {
            Err(e) if (e.is_request() || e.is_connect()) && !e.is_timeout() => {
                let pause = || std::thread::sleep(std::time::Duration::from_millis(800));
                let _ = tauri::async_runtime::spawn_blocking(pause).await;
            }
            answer => return answer.and_then(|r| r.error_for_status()).map_err(err),
        }
    }
    request.send().await.and_then(|r| r.error_for_status()).map_err(err)
}

fn id_of(v: &Value) -> Option<String> {
    v.as_str().map(String::from).or_else(|| v.as_u64().map(|n| n.to_string()))
}

fn parse_tracks(list: &Value) -> Vec<Track> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| {
            Some(Track {
                id: id_of(&t["id"])?,
                title: t["title"].as_str()?.to_string(),
                artists: links(&t["artists"]),
                duration_ms: t["durationMs"].as_u64().unwrap_or(0),
                cover: cover_url(&t["coverUri"]).or_else(|| cover_url(&t["albums"][0]["coverUri"])).or_else(|| cover_url(&t["ogImage"])),
                album: link_of(&t["albums"][0], "title"),
            })
        })
        .collect()
}

fn lyrics_sign(id: &str, timestamp: &str) -> String {
    use base64::Engine;
    use hmac::Mac;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(LYRICS_KEY).expect("any key length works");
    mac.update(format!("{id}{timestamp}").as_bytes());
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

fn numeric(id: &str) -> Result<&str, String> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Неверный идентификатор".into());
    }
    Ok(id)
}

fn ids_of(list: &Value) -> Vec<String> {
    list.as_array().into_iter().flatten().filter_map(|t| id_of(&t["id"])).collect()
}

fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let start = xml.find(&format!("<{name}>"))? + name.len() + 2;
    let end = start + xml[start..].find(&format!("</{name}>"))?;
    Some(&xml[start..end])
}

fn direct_link(xml: &str) -> Option<String> {
    let (host, path, ts, s) = (tag(xml, "host")?, tag(xml, "path")?, tag(xml, "ts")?, tag(xml, "s")?);
    let sign = md5::compute(format!("{SIGN_SALT}{}{s}", path.get(1..)?));
    Some(format!("https://{host}/get-mp3/{sign:x}/{ts}{path}"))
}

impl Api {
    pub fn new(token: String) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .user_agent("Yandex-Music-API")
            // Reuse connections for API calls and audio metadata requests.
            .pool_max_idle_per_host(8)
            .pool_idle_timeout(std::time::Duration::from_secs(15))
            .tcp_nodelay(true)
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .map_err(err)?;
        Ok(Self { http, token })
    }

    /// Sends a request to the API host. The token is never sent anywhere else.
    async fn call(&self, request: reqwest::RequestBuilder) -> Result<Value, String> {
        let request = request
            .header("Authorization", format!("OAuth {}", self.token))
            .header("X-Yandex-Music-Client", "YandexMusicAndroid/24023621");
        let response = send(request).await?;
        let mut body: Value = response.json().await.map_err(err)?;
        Ok(body["result"].take())
    }

    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<Value, String> {
        self.call(self.http.get(format!("{BASE}{path}")).query(query)).await
    }

    /// Returns (uid, login).
    pub async fn account(&self) -> Result<(u64, String), String> {
        let result = self.get("/account/status", &[]).await?;
        let uid = result["account"]["uid"].as_u64().ok_or("Токен не принят")?;
        Ok((uid, result["account"]["login"].as_str().unwrap_or("").to_string()))
    }

    pub async fn search(&self, text: &str) -> Result<Vec<Track>, String> {
        let result = self.get("/search", &[("text", text), ("type", "track"), ("page", "0")]).await?;
        Ok(parse_tracks(&result["tracks"]["results"]))
    }

    pub async fn liked_ids(&self) -> Result<Vec<String>, String> {
        let (uid, _) = self.account().await?;
        let result = self.get(&format!("/users/{uid}/likes/tracks"), &[]).await?;
        Ok(ids_of(&result["library"]["tracks"]))
    }

    async fn by_ids(&self, ids: &[String]) -> Result<Vec<Track>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let form = [("track-ids", ids.join(",")), ("with-positions", "false".to_string())];
        let tracks = self.call(self.http.post(format!("{BASE}/tracks")).form(&form)).await?;
        Ok(parse_tracks(&tracks))
    }

    pub async fn likes(&self) -> Result<Vec<Track>, String> {
        let mut ids = self.liked_ids().await?;
        ids.truncate(200);
        self.by_ids(&ids).await
    }

    /// `list` is "likes" or "dislikes".
    pub async fn mark(&self, list: &str, id: &str, add: bool) -> Result<(), String> {
        if !matches!(list, "likes" | "dislikes") {
            return Err("Неизвестный список".into());
        }
        let (uid, _) = self.account().await?;
        let action = if add { "add-multiple" } else { "remove" };
        let url = format!("{BASE}/users/{uid}/{list}/tracks/{action}");
        self.call(self.http.post(url).form(&[("track-ids", numeric(id)?)])).await.map(drop)
    }

    pub async fn playlists(&self) -> Result<Vec<Playlist>, String> {
        let (uid, _) = self.account().await?;
        let result = self.get(&format!("/users/{uid}/playlists/list"), &[]).await?;
        Ok(result
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                Some(Playlist {
                    kind: p["kind"].as_u64()?,
                    title: p["title"].as_str()?.to_string(),
                    count: p["trackCount"].as_u64().unwrap_or(0),
                    cover: cover_url(&p["cover"]["uri"]).or_else(|| cover_url(&p["cover"]["itemsUri"][0])).or_else(|| cover_url(&p["ogImage"])),
                })
            })
            .collect())
    }

    pub async fn playlist(&self, kind: u64) -> Result<Vec<Track>, String> {
        let (uid, _) = self.account().await?;
        let result = self.get(&format!("/users/{uid}/playlists/{kind}"), &[]).await?;
        let mut ids = ids_of(&result["tracks"]);
        ids.truncate(200);
        self.by_ids(&ids).await
    }

    /// Someone's public playlist, taken from its link.
    pub async fn shared(&self, owner: &str, kind: &str) -> Result<(String, Vec<Track>), String> {
        let result = self.get(&format!("/users/{owner}/playlists/{}", numeric(kind)?), &[]).await?;
        let mut ids = ids_of(&result["tracks"]);
        ids.truncate(200);
        let title = result["title"].as_str().unwrap_or("Плейлист").to_string();
        Ok((title, self.by_ids(&ids).await?))
    }

    pub async fn album(&self, id: &str) -> Result<Page, String> {
        let result = self.get(&format!("/albums/{}/with-tracks", numeric(id)?), &[]).await?;
        let tracks: Vec<Value> = result["volumes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_array)
            .flatten()
            .cloned()
            .collect();
        Ok(Page {
            title: result["title"].as_str().unwrap_or("Альбом").to_string(),
            subtitle: result["year"].as_u64().map(|y| format!("Альбом · {y}")).unwrap_or_else(|| "Альбом".into()),
            cover: cover_url(&result["coverUri"]),
            artists: links(&result["artists"]),
            albums: Vec::new(),
            tracks: parse_tracks(&Value::Array(tracks)),
        })
    }

    pub async fn artist(&self, id: &str) -> Result<Page, String> {
        let id = numeric(id)?;
        let info = self.get(&format!("/artists/{id}/brief-info"), &[]).await?;
        let list = self.get(&format!("/artists/{id}/tracks"), &[("page", "0"), ("page-size", "100")]).await?;
        let albums = info["albums"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| {
                Some(Album {
                    id: id_of(&a["id"])?,
                    title: a["title"].as_str()?.to_string(),
                    year: a["year"].as_u64(),
                    cover: cover_url(&a["coverUri"]),
                })
            })
            .collect();
        Ok(Page {
            title: info["artist"]["name"].as_str().unwrap_or("Исполнитель").to_string(),
            subtitle: "Исполнитель".into(),
            cover: cover_url(&info["artist"]["cover"]["uri"]).or_else(|| cover_url(&info["artist"]["ogImage"])),
            artists: Vec::new(),
            albums,
            tracks: parse_tracks(&list["tracks"]),
        })
    }

    /// Lyrics in LRC format (timed lines) when the service has them, otherwise plain text.
    pub async fn lyrics(&self, id: &str) -> Result<Option<String>, String> {
        let id = numeric(id)?;
        for format in ["LRC", "TEXT"] {
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs()
                .to_string();
            let sign = lyrics_sign(id, &timestamp);
            let query = [("format", format), ("timeStamp", timestamp.as_str()), ("sign", sign.as_str())];
            // A missing format is reported as an HTTP error, so try the next one.
            let Ok(result) = self.get(&format!("/tracks/{id}/lyrics"), &query).await else { continue };
            if let Some(url) = result["downloadUrl"].as_str().filter(|u| u.starts_with("https://")) {
                // The token is not sent to the storage host.
                let response = send(self.http.get(url)).await?;
                return response.text().await.map(Some).map_err(err);
            }
        }
        Ok(None)
    }

    pub async fn chart(&self) -> Result<Vec<Track>, String> {
        let result = self.get("/landing3/chart", &[]).await?;
        let tracks: Vec<Value> = result["chart"]["tracks"].as_array().into_iter().flatten().map(|t| t["track"].clone()).collect();
        Ok(parse_tracks(&Value::Array(tracks)))
    }

    /// Next portion of the wave; `last` is the track the listener is on.
    pub async fn wave(&self, last: Option<&str>) -> Result<Batch, String> {
        let mut query = vec![("settings2", "true")];
        if let Some(id) = last {
            query.push(("queue", id));
        }
        let result = self.get(&format!("/rotor/station/{WAVE}/tracks"), &query).await?;
        let tracks: Vec<Value> = result["sequence"].as_array().into_iter().flatten().map(|s| s["track"].clone()).collect();
        Ok(Batch {
            batch: result["batchId"].as_str().unwrap_or_default().to_string(),
            tracks: parse_tracks(&Value::Array(tracks)),
        })
    }

    /// Tells the service what was listened to or skipped, so the wave can adapt.
    pub async fn wave_feedback(&self, kind: &str, batch: &str, track: Option<&str>, seconds: f64) -> Result<(), String> {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_secs_f64();
        let mut body = serde_json::json!({ "type": kind, "timestamp": timestamp });
        match track {
            Some(id) => body["trackId"] = id.into(),
            None => body["from"] = "ym-rs".into(),
        }
        if matches!(kind, "trackFinished" | "skip") {
            body["totalPlayedSeconds"] = seconds.into();
        }
        let url = format!("{BASE}/rotor/station/{WAVE}/feedback");
        self.call(self.http.post(url).query(&[("batch-id", batch)]).json(&body)).await.map(drop)
    }

    pub async fn wave_settings(&self, mood: &str, diversity: &str, language: &str) -> Result<(), String> {
        let body = serde_json::json!({ "moodEnergy": mood, "diversity": diversity, "language": language, "type": "rotor" });
        let url = format!("{BASE}/rotor/station/{WAVE}/settings3");
        self.call(self.http.post(url).json(&body)).await.map(drop)
    }

    /// Retrieves an MP3 variant at or below the requested bitrate when available.
    /// The current Rodio decoder path still buffers the selected file before playback.
    pub async fn audio(&self, id: &str, max_bitrate: u64) -> Result<Vec<u8>, String> {
        let id = numeric(id)?;
        let infos = self.get(&format!("/tracks/{id}/download-info"), &[]).await?;
        let variants: Vec<&Value> = infos
            .as_array()
            .into_iter()
            .flatten()
            .filter(|i| i["codec"] == "mp3" && i["downloadInfoUrl"].as_str().is_some())
            .collect();
        let selected = variants.iter()
            .filter(|i| i["bitrateInKbps"].as_u64().unwrap_or(0) <= max_bitrate)
            .max_by_key(|i| i["bitrateInKbps"].as_u64().unwrap_or(0))
            .or_else(|| variants.iter().min_by_key(|i| i["bitrateInKbps"].as_u64().unwrap_or(u64::MAX)));
        let url = selected
            .and_then(|i| i["downloadInfoUrl"].as_str())
            .ok_or("Нет доступного mp3")?;
        let fetch = |url: String| async move {
            send(self.http.get(url)).await
        };
        let xml = fetch(url.to_string()).await?.text().await.map_err(err)?;
        let link = direct_link(&xml).ok_or("Не удалось разобрать ссылку на трек")?;
        Ok(fetch(link).await?.bytes().await.map_err(err)?.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_signed_link() {
        let xml = "<i><host>h.example</host><path>/a/b</path><ts>00f</ts><s>xyz</s></i>";
        let sign = md5::compute(format!("{SIGN_SALT}a/bxyz"));
        assert_eq!(direct_link(xml).unwrap(), format!("https://h.example/get-mp3/{sign:x}/00f/a/b"));
    }

    #[test]
    fn accepts_only_yandex_covers_and_numeric_ids() {
        assert_eq!(cover_url(&"avatars.yandex.net/a/%%".into()).unwrap(), "https://avatars.yandex.net/a/400x400");
        assert!(cover_url(&"evil.example/%%".into()).is_none());
        assert!(numeric("12/../x").is_err());
    }

    #[test]
    fn signs_lyrics_request() {
        // Reference value computed with Python's hmac module.
        assert_eq!(lyrics_sign("123", "1700000000"), "0Vud0sSibSPxZ9g889XHJBtHLa1dj/Cn39Hi8FCKB3g=");
    }

    #[test]
    fn parses_tracks() {
        let v = serde_json::json!([{"id": 5, "title": "T", "durationMs": 1000, "artists": [{"id": 1, "name": "A"}, {"id": 2, "name": "B"}]}]);
        let t = &parse_tracks(&v)[0];
        assert_eq!((t.id.as_str(), t.artists.len(), t.duration_ms), ("5", 2, 1000));
    }
}
