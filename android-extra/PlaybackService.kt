package dev.local.ymrs

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.webkit.WebView
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.lang.ref.WeakReference
import java.net.URL
import kotlin.concurrent.thread

/** The player in the notification shade. It also keeps the music going while the app is hidden. */
class PlaybackService : Service() {
  companion object {
    var page: WeakReference<WebView>? = null
    private var running: PlaybackService? = null
    private var state = MediaArgs()
    private var art: Bitmap? = null
    private var artFrom = ""

    fun update(context: Context, next: MediaArgs) {
      state = next
      if (next.cover != artFrom) {
        artFrom = next.cover
        art = null
        if (next.cover.startsWith("https://") || next.cover.startsWith("data:image/")) {
          thread {
            val picture = runCatching {
              if (next.cover.startsWith("data:")) {
                val bytes = Base64.decode(next.cover.substringAfter(','), Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
              } else URL(next.cover).openStream().use { BitmapFactory.decodeStream(it) }
            }.getOrNull()
            Handler(Looper.getMainLooper()).post {
              if (artFrom == next.cover) {
                art = picture
                running?.show()
              }
            }
          }
        }
      }
      running?.show() ?: runCatching {
        ContextCompat.startForegroundService(context, Intent(context, PlaybackService::class.java))
      }
    }

    /** Passes a button press to the page, which owns the queue. */
    private fun press(action: String, value: Long = 0) {
      val web = page?.get() ?: return
      web.post { web.evaluateJavascript("window.ymMedia && ymMedia('$action', $value)", null) }
    }
  }

  private var session: MediaSession? = null
  private var wake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = this
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel("playback", "Воспроизведение", NotificationManager.IMPORTANCE_LOW)
    )
    session = MediaSession(this, "ym-rs").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onPlay() = press("play")
        override fun onPause() = press("pause")
        override fun onSkipToNext() = press("next")
        override fun onSkipToPrevious() = press("prev")
        override fun onSeekTo(pos: Long) = press("seek", pos)
      })
      isActive = true
    }
    wake = getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ymrs:playback")
      .apply { setReferenceCounted(false) }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    intent?.action?.let { press(it) }
    show()
    return START_NOT_STICKY
  }

  private fun show() {
    val media = session ?: return
    media.setMetadata(
      MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, state.title)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, state.artist)
        .putLong(MediaMetadata.METADATA_KEY_DURATION, state.duration)
        .apply { art?.let { putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) } }
        .build()
    )
    media.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_SEEK_TO
        )
        .setState(
          if (state.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          state.position,
          if (state.playing) 1f else 0f
        )
        .build()
    )

    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
    )
    val toggle = if (state.playing) {
      button(android.R.drawable.ic_media_pause, "Пауза", "pause", 2)
    } else {
      button(android.R.drawable.ic_media_play, "Играть", "play", 2)
    }
    val notification = Notification.Builder(this, "playback")
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(state.title.ifEmpty { "ym-rs" })
      .setContentText(state.artist)
      .setLargeIcon(art)
      .setContentIntent(open)
      .setOngoing(state.playing)
      .setOnlyAlertOnce(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addAction(button(android.R.drawable.ic_media_previous, "Назад", "prev", 1))
      .addAction(toggle)
      .addAction(button(android.R.drawable.ic_media_next, "Дальше", "next", 3))
      .setStyle(Notification.MediaStyle().setMediaSession(media.sessionToken).setShowActionsInCompactView(0, 1, 2))
      .build()
    ServiceCompat.startForeground(this, 1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)

    // The processor is kept awake while something plays, and a little longer after that,
    // so that the next track has time to load.
    wake?.let {
      if (state.playing) it.acquire(20 * 60 * 1000L) else if (it.isHeld) it.acquire(2 * 60 * 1000L)
    }
  }

  private fun button(icon: Int, title: String, action: String, code: Int): Notification.Action {
    val intent = PendingIntent.getService(
      this, code, Intent(this, PlaybackService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE
    )
    return Notification.Action.Builder(Icon.createWithResource(this, icon), title, intent).build()
  }

  // Swiping the app away ends playback.
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
  }

  override fun onDestroy() {
    running = null
    wake?.let { if (it.isHeld) it.release() }
    session?.release()
    super.onDestroy()
  }
}
