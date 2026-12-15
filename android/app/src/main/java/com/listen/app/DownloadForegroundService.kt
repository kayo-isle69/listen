package com.listen.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import java.util.concurrent.atomic.AtomicInteger

class DownloadForegroundService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            isRunning = false
            releaseWakeLock()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        val percent = intent?.getIntExtra(EXTRA_PERCENT, 0)?.coerceIn(0, 100) ?: 0
        val title = intent?.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank {
            "Downloading · $percent%"
        }
        val subtitle = intent?.getStringExtra(EXTRA_SUBTITLE).orEmpty().ifBlank {
            "Listen"
        }

        ensureChannels(this)
        acquireWakeLock()

        val notification = buildProgressNotification(this, percent, title, subtitle)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        isRunning = true

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        releaseWakeLock()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Listen::BgDownload").apply {
            setReferenceCounted(false)
            acquire(30 * 60 * 1000L) // 30-minute safety cap
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    companion object {
        const val PROGRESS_CHANNEL_ID = "listen_bg_downloads"
        const val ALERT_CHANNEL_ID = "listen_alerts_sound"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START_OR_UPDATE = "com.listen.app.ACTION_START_OR_UPDATE"
        const val ACTION_STOP = "com.listen.app.ACTION_STOP"
        const val EXTRA_PERCENT = "percent"
        const val EXTRA_TITLE = "title"
        const val EXTRA_SUBTITLE = "subtitle"

        @Volatile
        var isRunning: Boolean = false

        private val alertIdCounter = AtomicInteger(2000)

        fun ensureChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val nm = context.getSystemService(NotificationManager::class.java) ?: return

            val progressChannel = NotificationChannel(
                PROGRESS_CHANNEL_ID,
                "Download Progress",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Live percentage progress while Listen downloads in the background"
                setShowBadge(false)
                setSound(null, null)
            }
            nm.createNotificationChannel(progressChannel)

            val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val audioAttrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val alertChannel = NotificationChannel(
                ALERT_CHANNEL_ID,
                "Download Alerts & Sound",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Plays a sound when a playlist finishes or a song fails"
                enableVibration(true)
                setSound(soundUri, audioAttrs)
            }
            nm.createNotificationChannel(alertChannel)
        }

        private fun createOpenAppIntent(context: Context): PendingIntent {
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            return PendingIntent.getActivity(
                context,
                0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        fun buildProgressNotification(
            context: Context,
            percent: Int,
            title: String,
            subtitle: String
        ): Notification {
            val clamped = percent.coerceIn(0, 100)
            return NotificationCompat.Builder(context, PROGRESS_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_listen)
                .setContentTitle(title.ifBlank { "Downloading · $clamped%" })
                .setContentText(subtitle.ifBlank { "Listen" })
                .setSubText("$clamped%")
                .setProgress(100, clamped, false)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setContentIntent(createOpenAppIntent(context))
                .build()
        }

        /**
         * Updates the active foreground notification directly via NotificationManager so
         * progress ticks refresh smoothly in the background on Android 12-15 without throttling.
         */
        fun updateProgressDirect(
            context: Context,
            percent: Int,
            title: String,
            subtitle: String
        ) {
            ensureChannels(context)
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            val notification = buildProgressNotification(context, percent, title, subtitle)
            nm.notify(NOTIFICATION_ID, notification)
        }

        fun postSoundAlert(
            context: Context,
            title: String,
            body: String,
            isError: Boolean
        ) {
            ensureChannels(context)
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val notification = NotificationCompat.Builder(context, ALERT_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_listen)
                .setContentTitle(title.ifBlank { if (isError) "Download Failed" else "Download Complete" })
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setSound(soundUri)
                .setAutoCancel(true)
                .setCategory(
                    if (isError) NotificationCompat.CATEGORY_ERROR
                    else NotificationCompat.CATEGORY_STATUS
                )
                .setContentIntent(createOpenAppIntent(context))
                .build()

            nm.notify(alertIdCounter.incrementAndGet(), notification)
        }
    }
}
