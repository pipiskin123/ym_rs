//! Search on other services with the user's own keys. Results carry an id or link so the service can play the track.
use serde_json::{json, Value};
use std::time::Duration;

fn err(e: reqwest::Error) -> String {
    match e.status() {
        Some(s) => format!("Сервис ответил {s}: проверьте ключ и условия доступа"),
        None => "Не удалось связаться с сервисом".into(), // never echo the URL: it may hold a key
    }
}

pub(crate) async fn fetch(request: reqwest::RequestBuilder) -> Result<Value, String> {
    request.send().await.and_then(|r| r.error_for_status()).map_err(err)?.json().await.map_err(err)
}

pub(crate) fn url(base: &str, params: &[(&str, &str)]) -> Result<reqwest::Url, String> {
    reqwest::Url::parse_with_params(base, params).map_err(|e| e.to_string())
}

pub(crate) fn item(title: &Value, artist: &Value, album: &Value, cover: &Value, seconds: u64) -> Value {
    json!({ "title": title, "artist": artist, "album": album, "cover": cover, "seconds": seconds })
}

async fn token(http: &reqwest::Client, address: &str, id: &str, secret: &str) -> Result<String, String> {
    let body = fetch(http.post(address).basic_auth(id, Some(secret)).form(&[("grant_type", "client_credentials")])).await?;
    body["access_token"].as_str().map(String::from).ok_or_else(|| "Сервис не выдал токен".into())
}

pub async fn search(service: &str, query: &str, id: &str, secret: &str) -> Result<Vec<Value>, String> {
    let http = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(err)?;
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    Ok(match service {
        "deezer" => {
            let body = fetch(http.get(url("https://api.deezer.com/search", &[("q", query), ("limit", "30")])?)).await?;
            list(&body["data"]).iter().map(|t| item(&t["title"], &t["artist"]["name"], &t["album"]["title"],
                &t["album"]["cover_medium"], t["duration"].as_u64().unwrap_or(0)))
                .zip(list(&body["data"])).map(|(mut found, t)| { found["preview"] = t["preview"].clone(); found["id"] = json!(t["id"].to_string()); found }).collect()
        }
        // Audius: an open platform where artists publish full tracks; no key needed.
        "audius" => {
            let address = url("https://api.audius.co/v1/tracks/search", &[("query", query), ("app_name", "ym-rs")])?;
            let body = fetch(http.get(address)).await?;
            list(&body["data"]).iter().filter(|t| t["is_streamable"].as_bool() != Some(false)).map(|t| {
                let mut found = item(&t["title"], &t["user"]["name"], &Value::Null, &Value::Null, t["duration"].as_u64().unwrap_or(0));
                found["id"] = t["id"].clone();
                found
            }).collect()
        }
        "spotify" => {
            let access = token(&http, "https://accounts.spotify.com/api/token", id, secret).await?;
            let address = url("https://api.spotify.com/v1/search", &[("q", query), ("type", "track"), ("limit", "10")])?;
            let body = fetch(http.get(address).bearer_auth(access)).await?;
            list(&body["tracks"]["items"]).iter().map(|t| item(&t["name"], &t["artists"][0]["name"], &t["album"]["name"],
                &t["album"]["images"][1]["url"], t["duration_ms"].as_u64().unwrap_or(0) / 1000))
                .zip(list(&body["tracks"]["items"])).map(|(mut found, t)| { found["id"] = t["id"].clone(); found }).collect()
        }
        "soundcloud" => {
            let access = token(&http, "https://secure.soundcloud.com/oauth/token", id, secret).await?;
            let address = url("https://api.soundcloud.com/tracks", &[("q", query), ("limit", "30")])?;
            let body = fetch(http.get(address).header("Authorization", format!("OAuth {access}"))).await?;
            list(&body).iter().map(|t| item(&t["title"], &t["user"]["username"], &Value::Null,
                &t["artwork_url"], t["duration"].as_u64().unwrap_or(0) / 1000))
                .zip(list(&body)).map(|(mut found, t)| { found["link"] = t["permalink_url"].clone(); found }).collect()
        }
        "youtube" => {
            let address = url("https://www.googleapis.com/youtube/v3/search",
                &[("part", "snippet"), ("type", "video"), ("videoCategoryId", "10"), ("maxResults", "25"), ("q", query), ("key", id)])?;
            let body = fetch(http.get(address)).await?;
            list(&body["items"]).iter().map(|t| item(&t["snippet"]["title"], &t["snippet"]["channelTitle"], &Value::Null,
                &t["snippet"]["thumbnails"]["default"]["url"], 0))
                .zip(list(&body["items"])).map(|(mut found, t)| { found["id"] = t["id"]["videoId"].clone(); found }).collect()
        }
        // Apple's public catalogue search; no key needed.
        "apple" => {
            let address = url("https://itunes.apple.com/search", &[("term", query), ("entity", "song"), ("limit", "25")])?;
            let body = fetch(http.get(address)).await?;
            list(&body["results"]).iter().map(|t| {
                let mut found = item(&t["trackName"], &t["artistName"], &t["collectionName"], &t["artworkUrl100"], t["trackTimeMillis"].as_u64().unwrap_or(0) / 1000);
                found["link"] = t["trackViewUrl"].clone();
                found
            }).collect()
        }
        _ => return Err("Неизвестный сервис".into()),
    })
}
