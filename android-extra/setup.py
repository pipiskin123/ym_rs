"""Adds yt-dlp, ffmpeg and the app's Kotlin code to the project made by `tauri android init`."""
import pathlib
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "gen" / "android" / "app"


def replace(path, old, new):
    text = path.read_text(encoding="utf-8")
    if text.count(old) != 1:
        raise SystemExit(f"{path.name}: expected exactly one {old!r}")
    path.write_text(text.replace(old, new), encoding="utf-8")


gradle = APP / "build.gradle.kts"
# The bundled programs must be unpacked to disk on install, otherwise they cannot be started.
replace(gradle, "android {\n", "android {\n    packaging { jniLibs { useLegacyPackaging = true } }\n")
replace(gradle, "dependencies {\n", """dependencies {
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    implementation("io.github.junkfood02.youtubedl-android:ffmpeg:0.18.1")
""")
replace(APP / "src/main/AndroidManifest.xml", "<application\n",
        '<application\n        android:extractNativeLibs="true"\n')
replace(APP / "src/main/AndroidManifest.xml", "    <application\n", """    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />

    <application\n""")
replace(APP / "src/main/AndroidManifest.xml", "    </application>", """        <service
            android:name=".PlaybackService"
            android:exported="false"
            android:foregroundServiceType="mediaPlayback" />
    </application>""")

code = APP / "src/main/java/dev/local/ymrs"
for name in ("MainActivity.kt", "NativePlugin.kt", "PlaybackService.kt"):
    shutil.copy(ROOT / "android-extra" / name, code / name)

# A release build removes classes that are only reached by name, which crashes the app at start.
(APP / "proguard-ymrs.pro").write_text("""-keep class dev.local.ymrs.** { *; }
-keep class com.yausername.** { *; }
-keep class org.apache.commons.compress.** { *; }
-keep class com.fasterxml.jackson.** { *; }
-dontwarn com.fasterxml.jackson.**
-dontwarn org.apache.commons.compress.**
""", encoding="utf-8")
