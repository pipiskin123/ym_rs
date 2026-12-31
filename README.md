<div align="center">

<img src="icons/icon.png" width="96" alt="">

# ym-rs

Неофициальный клиент Яндекс Музыки для Android и компьютера (Rust + Tauri)

## [⬇️ Скачать для Android (APK)](https://github.com/pipiskin123/ym_rs/releases/latest/download/ym-rs.apk)

## [⬇️ Скачать для Windows (ZIP)](https://github.com/pipiskin123/ym_rs/releases/latest/download/ym-rs-windows.zip)

[Все файлы и дата сборки](https://github.com/pipiskin123/ym_rs/releases/latest) · [Установка](#установка-на-android) · [Windows](#установка-на-windows) · [Linux](#установка-на-linux) · [Запуск из исходников](#запуск-из-исходников)

</div>

## Что умеет

- Фигурка на обложке, которая следит за словами песни; можно поставить свою картинку или убрать

- Без интернета: прослушанное сохраняется в кэш, списки можно скачать целиком («Мне нравится» → «Скачанное»)
- «Моя волна», поиск, «Мне нравится», плейлисты, чарт, страницы альбомов и исполнителей
- Субтитры с подсветкой слова, которое поётся (время слов приблизительное: Яндекс присылает время только для строк)
- Импорт плейлистов по ссылке: Яндекс, Deezer, YouTube, Spotify
- Звук с других площадок: YouTube, SoundCloud, Audius; треки Spotify, Deezer, Apple Music и VK ищутся на YouTube по названию
- Эквалайзер на 10 полос, темы, свои цвета и CSS
- Android: плеер в шторке и на экране блокировки
- Компьютер: экран субтитров с обложкой и «пульсом» в такт музыке

## Установка на Android

Нужен Android 8 или новее, телефон с процессором arm64.

1. Откройте эту страницу на телефоне и нажмите **«Скачать для Android»**.
2. Откройте скачанный `ym-rs.apk` и разрешите установку из браузера.
3. Если приложение уже стоит и новая версия не устанавливается, удалите старую. Вход придётся выполнить заново.

## Установка на Windows

Нужна Windows 10 или 11 (64-бит).

1. Скачайте `ym-rs-windows.zip` и распакуйте в любую папку.
2. Запустите `ym-rs.exe`. Если Windows покажет «Windows защитила ваш компьютер», нажмите «Подробнее» → «Выполнить в любом случае»: у программы нет платной цифровой подписи.

yt-dlp, ffmpeg и Deno уже лежат в архиве, не удаляйте их из папки. Если окно не открывается, установите [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/).

## Установка на Linux

    curl -fsSL https://raw.githubusercontent.com/pipiskin123/ym_rs/main/install.sh | sh

Скрипт собирает программу из исходников и ставит в `~/.local/bin`, без root. Если чего-то не хватает, он назовёт пакеты для Gentoo, Arch или Debian. Повторный запуск обновляет.

На Linux размытие и стекло по умолчанию выключены, так как сильно тормозят. Включить: «Настройки» → «Полные эффекты».

## Запуск из исходников

Для Linux и macOS готовых файлов нет (на Linux проще команда выше). Нужен [Rust](https://rustup.rs).

Debian/Ubuntu:

    sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libasound2-dev librsvg2-dev

Arch:

    sudo pacman -S base-devel webkit2gtk-4.1 alsa-lib librsvg

Затем:

    git clone https://github.com/pipiskin123/ym_rs
    cd ym_rs
    cargo run --release

Для звука с других площадок установите `yt-dlp`, `ffmpeg` и Deno (для YouTube). В Android-версии yt-dlp и ffmpeg уже встроены.

## Вход

Нажмите «Войти через Яндекс»: откроется страница Яндекса. Приложение получает только токен.

Можно войти и по токену ([как получить](https://ym.marshal.dev/token/)). Токен даёт доступ к аккаунту, никому его не передавайте. На компьютере он хранится в `~/.config/ym-rs/token`; чтобы выйти, удалите этот файл.

## Свои темы

Тема — это набор переменных в `ui/themes.css`. Нажмите «Настройки» → «Создать свою тему из текущей» или допишите блок в редакторе CSS:

    :root[data-theme="my1"] {
      --name: "Моя тема";
      --bg: #101820; --panel: #1b2a38; --text: #ffffff; --accent: #4fc3f7; --on-accent: #001018;
      --cloud-1: #2f4bbf; --cloud-2: #4fc3f7;
      --radius: 12px; --btn-radius: 999px;
    }

## Ограничения

- API Яндекс Музыки неофициальный: он может измениться, а использование может нарушать условия сервиса. То же касается yt-dlp и YouTube.
- Без подписки Плюс сервис может отдавать только фрагменты треков.
- Трек целиком загружается в память перед воспроизведением.
- Нет офлайн-режима, подкастов и редактирования плейлистов.

## Для разработчиков

    cargo test

APK и архив для Windows собирает GitHub Actions (`.github/workflows/android.yml`) после каждого изменения кода и выкладывает в [Releases](https://github.com/pipiskin123/ym_rs/releases/latest). Код для Android лежит в `android-extra/` и `src/mobile.rs`.
