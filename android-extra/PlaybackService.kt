package dev.local.ymrs

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/** Keeps the process, and so the music and the queue, alive while the app is not on screen. */
class PlaybackService : Service() {
  private var wake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel("playback", "Воспроизведение", NotificationManager.IMPORTANCE_LOW)
    )
    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
    )
    val notification: Notification = NotificationCompat.Builder(this, "playback")
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle("ym-rs")
      .setContentText("Плеер работает")
      .setContentIntent(open)
      .setOngoing(true)
      .build()
    ServiceCompat.startForeground(this, 1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    if (wake == null) {
      wake = getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ymrs:playback")
        // The limit frees the lock if the app is left paused.
        .apply { acquire(3 * 60 * 60 * 1000L) }
    }
    return START_NOT_STICKY
  }

  // Swiping the app away ends playback.
  override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()

  override fun onDestroy() {
    wake?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }
}
