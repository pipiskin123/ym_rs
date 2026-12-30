#!/bin/sh
# ym-rs for Linux: builds from the sources on this computer and installs into ~/.local.
# Run again to update. Nothing is installed as root.
set -eu

main() {
    repo=${YM_REPO:-https://github.com/pipiskin123/ym_rs}
    src="$HOME/.local/share/ym-rs/src"
    bin="$HOME/.local/bin"
    PATH="$PATH:$HOME/.cargo/bin"

    missing=
    for tool in git cargo cc c++ pkg-config; do
        command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
    done
    if command -v pkg-config >/dev/null 2>&1; then
        for lib in webkit2gtk-4.1 alsa librsvg-2.0; do
            pkg-config --exists "$lib" || missing="$missing $lib"
        done
    fi
    if [ -n "$missing" ]; then
        echo "Не хватает:$missing"
        echo "Установите и запустите снова:"
        echo "  Gentoo:        sudo emerge -an dev-vcs/git virtual/rust virtual/pkgconfig net-libs/webkit-gtk:4.1 media-libs/alsa-lib gnome-base/librsvg"
        echo "  Arch:          sudo pacman -S base-devel git rust webkit2gtk-4.1 alsa-lib librsvg"
        echo "  Debian/Ubuntu: sudo apt install git build-essential pkg-config libwebkit2gtk-4.1-dev libasound2-dev librsvg2-dev (Rust: https://rustup.rs)"
        exit 1
    fi

    if [ -d "$src/.git" ]; then
        git -C "$src" pull --ff-only
    else
        git clone --depth 1 "$repo" "$src"
    fi

    echo "Сборка займёт несколько минут..."
    (cd "$src" && CARGO_TARGET_DIR="$src/target" cargo build --release --features tauri/custom-protocol)

    mkdir -p "$bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons"
    install -m 755 "$src/target/release/ym-rs" "$bin/ym-rs"
    cp "$src/icons/icon.png" "$HOME/.local/share/icons/ym-rs.png"
    cat > "$HOME/.local/share/applications/ym-rs.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=ym-rs
Comment=Клиент Яндекс Музыки
Exec="$bin/ym-rs"
Icon=$HOME/.local/share/icons/ym-rs.png
Categories=AudioVideo;Audio;Player;
DESKTOP

    echo "Готово: $bin/ym-rs"
    for tool in yt-dlp ffmpeg deno; do
        command -v "$tool" >/dev/null 2>&1 || echo "Для звука с других площадок установите также: $tool"
    done
}

main
