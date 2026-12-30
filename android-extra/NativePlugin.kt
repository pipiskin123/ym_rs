package dev.local.ymrs

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.net.Uri
import android.view.KeyEvent
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.lang.ref.WeakReference
import kotlin.concurrent.thread

@InvokeArg
class YtdlpArgs {
  lateinit var args: Array<String>
}

@InvokeArg
class UrlArgs {
  lateinit var url: String
}

@InvokeArg
class MediaArgs {
  var title: String = ""
  var artist: String = ""
  var cover: String = ""
  var duration: Long = 0
  var position: Long = 0
  var playing: Boolean = false
}

@TauriPlugin
class NativePlugin(private val activity: Activity) : Plugin(activity) {
  private val lock = Any()
  private var updated = false

  override fun load(webView: WebView) {
    PlaybackService.page = WeakReference(webView)
    // Unpacking Python takes a while the first time, so it starts before the first track.
    thread { runCatching { prepare() } }
  }

  private fun prepare() = synchronized(lock) {
    val context = activity.applicationContext
    YoutubeDL.getInstance().init(context)
    FFmpeg.getInstance().init(context)
    // The bundled yt-dlp is old and sites change often. Without a connection it is retried later.
    if (!updated) {
      updated = runCatching {
        YoutubeDL.getInstance().updateYoutubeDL(context, YoutubeDL.UpdateChannel.STABLE)
      }.isSuccess
    }
  }

  @Command
  fun ytdlp(invoke: Invoke) {
    val args = invoke.parseArgs(YtdlpArgs::class.java).args
    thread {
      try {
        prepare()
        val request = YoutubeDLRequest(emptyList<String>()).addCommands(args.toList())
        val response = YoutubeDL.getInstance().execute(request, null, null)
        invoke.resolve(JSObject().put("out", response.out))
      } catch (e: Throwable) {
        val text = e.message.orEmpty()
        val line = text.lines().lastOrNull { it.startsWith("ERROR") } ?: text.take(160)
        invoke.reject("yt-dlp: ${line.take(160)}")
      }
    }
  }

  /** The page says what is playing; the notification and the lock screen show it. */
  @Command
  fun media(invoke: Invoke) {
    val state = invoke.parseArgs(MediaArgs::class.java)
    activity.runOnUiThread { PlaybackService.update(activity.applicationContext, state) }
    invoke.resolve()
  }

  @Command
  fun openUrl(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(UrlArgs::class.java).url)
    if (uri.scheme != "https") {
      invoke.reject("Неверный адрес")
      return
    }
    try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("Не удалось открыть браузер")
    }
  }

  /** Shows Yandex's sign-in page and returns the address that carries the token. */
  @SuppressLint("SetJavaScriptEnabled")
  @Command
  fun signIn(invoke: Invoke) {
    val start = invoke.parseArgs(UrlArgs::class.java).url
    activity.runOnUiThread {
      val dialog = Dialog(activity, android.R.style.Theme_DeviceDefault_Light_NoActionBar)
      val web = WebView(activity)
      var done = false

      fun take(uri: Uri): Boolean {
        val host = uri.host.orEmpty()
        val ours = uri.scheme == "https" && (host == "yandex.ru" || host.endsWith(".yandex.ru"))
        if (done || !ours || uri.encodedFragment?.contains("access_token=") != true) return done
        done = true
        invoke.resolve(JSObject().put("url", uri.toString()))
        web.post { dialog.dismiss() }
        return true
      }

      web.settings.javaScriptEnabled = true
      web.settings.domStorageEnabled = true
      web.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
          take(request.url)

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
          take(Uri.parse(url))
        }
      }
      val frame = FrameLayout(activity)
      frame.fitsSystemWindows = true
      frame.addView(web)
      dialog.setContentView(frame)
      dialog.setOnKeyListener { _, key, event ->
        val back = key == KeyEvent.KEYCODE_BACK && web.canGoBack()
        if (back && event.action == KeyEvent.ACTION_UP) web.goBack()
        back
      }
      dialog.setOnDismissListener {
        if (!done) invoke.reject("Вход отменён")
        frame.removeAllViews()
        web.destroy()
      }
      dialog.show()
      web.loadUrl(start)
    }
  }
}
