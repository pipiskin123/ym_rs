//! Public playlists by link. Only names, covers and ids are read; playback stays with the services.
use crate::search::{fetch, item, url};
use serde_json::{json, Value};

/// (service, owner, playlist id). Only known hosts and plain ids get through.
pub fn parse_link(link: &str) -> Option<(&'static str, String, String)> {
    let u = reqwest::Url::parse(link.trim()).ok().filter(|u| u.scheme() == "https")?;
    let parts: Vec<&str> = u.path_segments()?.filter(|p| !p.is_empty()).collect();
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) && s != ".." && s != ".";
    let after = |name: &str| parts.iter().position(|p| *p == name).and_then(|i| parts.get(i + 1)).filter(|s| ok(s)).map(|s| s.to_string());
    // A single YouTube video (no list=) is added as one track.
    let param = |name: &str| u.query_pairs().find(|(k, v)| k == name && ok(v)).map(|(_, v)| v.into_owned());
    let video = match u.host_str()? {
        "youtu.be" => parts.first().filter(|s| ok(s)).map(|s| s.to_string()),
        "music.youtube.com" | "www.youtube.com" | "youtube.com" | "m.youtube.com" if parts.first() == Some(&"watch") && param("list").is_none() => param("v"),
        _ => None,
    };
    if let Some(id) = video {
        return Some(("youtube_video", String::new(), id));
    }
    let single = match u.host_str()? {
        "www.deezer.com" | "deezer.com" => after("track").map(|id| ("deezer_track", id)).or_else(|| after("album").map(|id| ("deezer_album", id))),
        "open.spotify.com" => after("track").map(|id| ("spotify_track", id)).or_else(|| after("album").map(|id| ("spotify_album", id))),
        "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com" if parts.len() == 2 && parts.iter().all(|p| ok(p)) =>
            Some(("soundcloud_track", format!("https://soundcloud.com/{}/{}", parts[0], parts[1]))),
        _ => None,
    };
    if let Some((service, id)) = single {
        return Some((service, String::new(), id));
    }
    let (service, owner, id) = match u.host_str()? {
        "www.deezer.com" | "deezer.com" => ("deezer", String::new(), after("playlist")?),
        "open.spotify.com" => ("spotify", String::new(), after("playlist")?),
        "music.youtube.com" | "www.youtube.com" | "youtube.com" => ("youtube", String::new(),
            u.query_pairs().find(|(k, v)| k == "list" && ok(v))?.1.into_owned()),
        "music.yandex.ru" | "music.yandex.com" | "music.yandex.by" | "music.yandex.kz" => ("yandex", after("users")?, after("playlists")?),
        _ => return None,
    };
    Some((service, owner, id))
}

/// No keys: YouTube and Spotify lists are read from their public pages.
pub async fn load(service: &str, id: &str) -> Result<(String, Vec<Value>), String> {
    let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let closed = "Плейлист не найден или закрыт";
    let mut tracks = Vec::new();
    let title;
    match service {
        // YouTube's public oEmbed gives the name and cover without a key.
        "youtube_video" => {
            let watch = format!("https://www.youtube.com/watch?v={id}");
            let body = fetch(http.get(url("https://www.youtube.com/oembed", &[("url", &watch), ("format", "json")])?)).await
                .map_err(|_| "Видео не найдено или закрыто".to_string())?;
            title = body["title"].as_str().ok_or(closed)?.to_string();
            let author = body["author_name"].as_str().unwrap_or("").trim_end_matches(" - Topic");
            let mut found = item(&body["title"], &json!(author), &Value::Null, &body["thumbnail_url"], 0);
            found["id"] = json!(id);
            tracks.push(found);
        }
        "deezer" => {
            let head = fetch(http.get(format!("https://api.deezer.com/playlist/{id}"))).await?;
            title = head["title"].as_str().ok_or(closed)?.to_string();
            for page in 0..5 {
                let index = (page * 100).to_string();
                let body = fetch(http.get(url(&format!("https://api.deezer.com/playlist/{id}/tracks"), &[("limit", "100"), ("index", &index)])?)).await?;
                for t in list(&body["data"]) {
                    let mut found = item(&t["title"], &t["artist"]["name"], &t["album"]["title"], &t["album"]["cover_medium"], t["duration"].as_u64().unwrap_or(0));
                    found["id"] = json!(t["id"].to_string());
                    tracks.push(found);
                }
                if body["next"].is_null() { break; }
            }
        }
        "youtube" => {
            // The cookie skips the consent page shown in the EU.
            let html = page(http.get(url("https://www.youtube.com/playlist", &[("list", id), ("hl", "ru")])?).header("Cookie", "SOCS=CAI")).await?;
            let data = embedded(&html, "var ytInitialData = ").ok_or(closed)?;
            title = data["metadata"]["playlistMetadataRenderer"]["title"].as_str().unwrap_or("Плейлист YouTube").to_string();
            youtube_tracks(&data, &mut tracks);
            if tracks.is_empty() { return Err("Не удалось прочитать плейлист: он закрыт или YouTube изменил страницу".into()); }
        }
        "deezer_track" => {
            let t = fetch(http.get(format!("https://api.deezer.com/track/{id}"))).await?;
            title = t["title"].as_str().ok_or("Трек не найден")?.to_string();
            let mut found = item(&t["title"], &t["artist"]["name"], &t["album"]["title"], &t["album"]["cover_medium"], t["duration"].as_u64().unwrap_or(0));
            found["id"] = json!(id);
            tracks.push(found);
        }
        "deezer_album" => {
            let album = fetch(http.get(format!("https://api.deezer.com/album/{id}"))).await?;
            title = album["title"].as_str().ok_or("Альбом не найден")?.to_string();
            for t in list(&album["tracks"]["data"]) {
                let mut found = item(&t["title"], &t["artist"]["name"], &album["title"], &album["cover_medium"], t["duration"].as_u64().unwrap_or(0));
                found["id"] = json!(t["id"].to_string());
                tracks.push(found);
            }
        }
        "soundcloud_track" => {
            let body = fetch(http.get(url("https://soundcloud.com/oembed", &[("url", id), ("format", "json")])?)).await
                .map_err(|_| "Трек SoundCloud не найден или закрыт".to_string())?;
            let author = body["author_name"].as_str().unwrap_or("");
            let full = body["title"].as_str().ok_or(closed)?;
            // The page title ends with "by <author>".
            title = full.strip_suffix(&format!(" by {author}")).unwrap_or(full).to_string();
            let mut found = item(&json!(title), &json!(author), &Value::Null, &body["thumbnail_url"], 0);
            found["id"] = json!(id);
            tracks.push(found);
        }
        "spotify_track" | "spotify_album" => {
            let kind = service.trim_start_matches("spotify_");
            let html = page(http.get(format!("https://open.spotify.com/embed/{kind}/{id}"))).await?;
            let data = embedded(&html, r#"<script id="__NEXT_DATA__" type="application/json">"#).ok_or(closed)?;
            title = spotify_entity(&data["props"]["pageProps"]["state"]["data"]["entity"], id, &mut tracks).ok_or(closed)?;
        }
        "spotify" => {
            let html = page(http.get(format!("https://open.spotify.com/embed/playlist/{id}"))).await?;
            let data = embedded(&html, r#"<script id="__NEXT_DATA__" type="application/json">"#).ok_or(closed)?;
            let entity = &data["props"]["pageProps"]["state"]["data"]["entity"];
            title = entity["name"].as_str().or(entity["title"].as_str()).unwrap_or("Плейлист Spotify").to_string();
            for t in list(&entity["trackList"]) {
                let Some(track) = t["uri"].as_str().and_then(|u| u.strip_prefix("spotify:track:")) else { continue };
                let mut found = item(&t["title"], &t["subtitle"], &Value::Null, &Value::Null, t["duration"].as_u64().unwrap_or(0) / 1000);
                found["id"] = json!(track);
                tracks.push(found);
            }
            if tracks.is_empty() { return Err("Не удалось прочитать плейлист: он закрыт или Spotify изменил страницу".into()); }
        }
        _ => return Err("Неизвестный сервис".into()),
    }
    Ok((title, tracks))
}

/// A track or an album from Spotify's embed page: its name, and its tracks into `out`.
fn spotify_entity(entity: &Value, id: &str, out: &mut Vec<Value>) -> Option<String> {
    let title = entity["name"].as_str().or(entity["title"].as_str())?.to_string();
    let images = &entity["visualIdentity"]["image"];
    let cover = images.as_array().and_then(|a| a.first()).map(|i| i["url"].clone()).unwrap_or(Value::Null);
    if let Some(rows) = entity["trackList"].as_array() {
        for t in rows {
            let Some(track) = t["uri"].as_str().and_then(|u| u.strip_prefix("spotify:track:")) else { continue };
            let mut found = item(&t["title"], &t["subtitle"], &json!(title), &cover, t["duration"].as_u64().unwrap_or(0) / 1000);
            found["id"] = json!(track);
            out.push(found);
        }
    } else {
        let artists: Vec<&str> = entity["artists"].as_array().into_iter().flatten().filter_map(|a| a["name"].as_str()).collect();
        let mut found = item(&json!(title), &json!(artists.join(", ")), &Value::Null, &cover, entity["duration"].as_u64().unwrap_or(0) / 1000);
        found["id"] = json!(id);
        out.push(found);
    }
    (!out.is_empty()).then_some(title)
}

async fn page(request: reqwest::RequestBuilder) -> Result<String, String> {
    let failed = |_| "Не удалось открыть страницу плейлиста".to_string();
    request.header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36")
        .send().await.and_then(|r| r.error_for_status()).map_err(failed)?.text().await.map_err(failed)
}

/// The first JSON value that follows `marker` in a page.
fn embedded(html: &str, marker: &str) -> Option<Value> {
    let rest = &html[html.find(marker)? + marker.len()..];
    serde_json::Deserializer::from_str(rest).into_iter::<Value>().next()?.ok()
}

/// YouTube uses two layouts for playlist rows, so both are looked for at any depth.
fn youtube_tracks(node: &Value, out: &mut Vec<Value>) {
    let old = &node["playlistVideoRenderer"];
    let new = &node["lockupViewModel"];
    let found = if let Some(id) = old["videoId"].as_str() {
        let seconds = old["lengthSeconds"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0);
        Some((id, &old["title"]["runs"][0]["text"], &old["shortBylineText"]["runs"][0]["text"], seconds))
    } else if new["contentType"] == "LOCKUP_CONTENT_TYPE_VIDEO" {
        let meta = &new["metadata"]["lockupMetadataViewModel"];
        new["contentId"].as_str().map(|id| (id, &meta["title"]["content"],
            &meta["metadata"]["contentMetadataViewModel"]["metadataRows"][0]["metadataParts"][0]["text"]["content"], 0))
    } else {
        None
    };
    if let Some((id, title, author, seconds)) = found {
        let cover = json!(format!("https://i.ytimg.com/vi/{id}/default.jpg"));
        let mut track = item(title, author, &Value::Null, &cover, seconds);
        track["id"] = json!(id);
        out.push(track);
        return;
    }
    match node {
        Value::Array(a) => a.iter().for_each(|v| youtube_tracks(v, out)),
        Value::Object(o) => o.values().for_each(|v| youtube_tracks(v, out)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::parse_link;
    #[test]
    fn reads_playlist_page() {
        let html = r#"x var ytInitialData = {"a":[{"playlistVideoRenderer":{"videoId":"v1","lengthSeconds":"61"}},{"lockupViewModel":{"contentId":"v2","contentType":"LOCKUP_CONTENT_TYPE_VIDEO"}}]};</script>"#;
        let data = super::embedded(html, "var ytInitialData = ").unwrap();
        let mut tracks = Vec::new();
        super::youtube_tracks(&data, &mut tracks);
        assert_eq!((tracks.len(), tracks[0]["seconds"].as_u64(), tracks[1]["id"].as_str()), (2, Some(61), Some("v2")));
    }

    #[test]
    fn reads_spotify_album_and_track() {
        let mut out = Vec::new();
        let album = serde_json::json!({"name": "A", "trackList": [{"uri": "spotify:track:x", "title": "T", "subtitle": "S", "duration": 61000}]});
        assert_eq!(super::spotify_entity(&album, "1", &mut out).as_deref(), Some("A"));
        assert_eq!(out[0]["album"].as_str(), Some("A"));
        out.clear();
        let track = serde_json::json!({"name": "T", "artists": [{"name": "a"}, {"name": "b"}]});
        super::spotify_entity(&track, "2", &mut out).unwrap();
        assert_eq!((out[0]["artist"].as_str(), out[0]["id"].as_str()), (Some("a, b"), Some("2")));
    }

    #[test]
    fn reads_only_known_links() {
        assert_eq!(parse_link("https://open.spotify.com/intl-ru/track/abc").unwrap().0, "spotify_track");
        assert_eq!(parse_link("https://www.deezer.com/ru/album/5").unwrap().0, "deezer_album");
        assert_eq!(parse_link("https://soundcloud.com/a/b?x=1").unwrap().2, "https://soundcloud.com/a/b");
        assert_eq!(parse_link("https://www.deezer.com/ru/playlist/123?x=1").unwrap().2, "123");
        assert_eq!(parse_link("https://music.yandex.ru/users/me.u/playlists/3").unwrap().1, "me.u");
        assert_eq!(parse_link("https://music.youtube.com/playlist?list=PL_a-1").unwrap().2, "PL_a-1");
        assert_eq!(parse_link("https://music.youtube.com/watch?v=aeGdhFHFj8Q&si=x").unwrap().0, "youtube_video");
        assert_eq!(parse_link("https://youtu.be/aeGdhFHFj8Q").unwrap().2, "aeGdhFHFj8Q");
        assert_eq!(parse_link("https://music.youtube.com/watch?v=a&list=PL1").unwrap().0, "youtube");
        assert!(parse_link("https://evil.com/playlist/1").is_none());
        assert!(parse_link("http://deezer.com/playlist/1").is_none());
    }
}
