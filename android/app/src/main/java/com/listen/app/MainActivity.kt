package com.listen.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val pendingSaves = ConcurrentHashMap<String, PendingFileSave>()
    private var lastImeVisible = false

    private data class PendingFileSave(
        val tempFile: File,
        val filename: String,
        val mimeType: String
    )

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.parseColor("#090a0b")
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.TRANSPARENT

        DownloadForegroundService.ensureChannels(this)
        requestNotificationPermissionIfNeeded()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#090a0b"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.userAgentString = "${settings.userAgentString} ListenAndroid/1.1"

            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    val host = uri.host?.lowercase().orEmpty()
                    if (uri.scheme == "https" && (host == "listendl.vercel.app" || host == "listen-five-kohl.vercel.app")) {
                        return false
                    }
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }
            }

            addJavascriptInterface(ListenJsBridge(), "AndroidListen")
        }

        // Pad top for status bar / notch and bottom only when soft keyboard is visible;
        // bottom system nav bar stays hidden until swiped up (matching cafe-timer).
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val statusTop = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            val imeBottom = if (imeVisible) {
                insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            } else {
                0
            }
            view.setPadding(0, statusTop, 0, imeBottom)

            if (lastImeVisible && !imeVisible) {
                view.postDelayed({ hideSystemNavBar() }, 100)
            }
            lastImeVisible = imeVisible
            insets
        }

        setContentView(webView)
        hideSystemNavBar()

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(APP_URL)
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        moveTaskToBack(true)
                    }
                }
            }
        )
    }

    override fun onResume() {
        super.onResume()
        webView.resumeTimers()
        hideSystemNavBar()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            hideSystemNavBar()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        for (entry in pendingSaves.values) {
            entry.tempFile.delete()
        }
        pendingSaves.clear()
        val stopIntent = Intent(this, DownloadForegroundService::class.java).apply {
            action = DownloadForegroundService.ACTION_STOP
        }
        startService(stopIntent)
        webView.destroy()
        super.onDestroy()
    }

    private fun hideSystemNavBar() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.navigationBars())
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    101
                )
            }
        }
    }

    private fun sanitizeFilename(raw: String): String {
        val cleaned = raw
            .replace(Regex("[<>:\"/\\\\|?*\\x00-\\x1f]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .trim('.')
        return cleaned.ifBlank { "listen-download" }.take(120)
    }

    private inner class ListenJsBridge {

        @JavascriptInterface
        fun setDownloading(active: Boolean, percent: Int, title: String, subtitle: String) {
            if (!active) {
                val intent = Intent(this@MainActivity, DownloadForegroundService::class.java).apply {
                    action = DownloadForegroundService.ACTION_STOP
                }
                startService(intent)
                return
            }

            if (DownloadForegroundService.isRunning) {
                DownloadForegroundService.updateProgressDirect(
                    this@MainActivity,
                    percent,
                    title,
                    subtitle
                )
                return
            }

            runOnUiThread {
                val intent = Intent(this@MainActivity, DownloadForegroundService::class.java).apply {
                    action = DownloadForegroundService.ACTION_START_OR_UPDATE
                    putExtra(DownloadForegroundService.EXTRA_PERCENT, percent.coerceIn(0, 100))
                    putExtra(DownloadForegroundService.EXTRA_TITLE, title)
                    putExtra(DownloadForegroundService.EXTRA_SUBTITLE, subtitle)
                }
                ContextCompat.startForegroundService(this@MainActivity, intent)
            }
        }

        @JavascriptInterface
        fun updateProgress(percent: Int, title: String, subtitle: String) {
            if (DownloadForegroundService.isRunning) {
                DownloadForegroundService.updateProgressDirect(
                    this@MainActivity,
                    percent,
                    title,
                    subtitle
                )
            } else {
                setDownloading(true, percent, title, subtitle)
            }
        }

        @JavascriptInterface
        fun notifyAlert(title: String, body: String, isError: Boolean) {
            DownloadForegroundService.postSoundAlert(
                this@MainActivity,
                title,
                body,
                isError
            )
        }

        @JavascriptInterface
        fun beginFileSave(id: String, filename: String, mimeType: String): Boolean {
            return try {
                val safeId = id.replace(Regex("[^A-Za-z0-9_-]"), "").take(32)
                if (safeId.isBlank()) return false
                val tmp = File(cacheDir, "dl_$safeId.part")
                if (tmp.exists()) tmp.delete()
                tmp.createNewFile()
                pendingSaves[safeId] = PendingFileSave(
                    tempFile = tmp,
                    filename = sanitizeFilename(filename),
                    mimeType = mimeType.ifBlank { "application/octet-stream" }
                )
                true
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun appendFileChunk(id: String, base64Chunk: String): Boolean {
            val safeId = id.replace(Regex("[^A-Za-z0-9_-]"), "").take(32)
            val entry = pendingSaves[safeId] ?: return false
            return try {
                val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
                FileOutputStream(entry.tempFile, true).use { it.write(bytes) }
                true
            } catch (_: Throwable) {
                entry.tempFile.delete()
                pendingSaves.remove(safeId)
                false
            }
        }

        @JavascriptInterface
        fun finishFileSave(id: String): Boolean {
            val safeId = id.replace(Regex("[^A-Za-z0-9_-]"), "").take(32)
            val entry = pendingSaves.remove(safeId) ?: return false
            return try {
                saveToPublicDownloads(entry.tempFile, entry.filename, entry.mimeType)
                entry.tempFile.delete()
                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "Saved to Downloads/Listen/${entry.filename}",
                        Toast.LENGTH_SHORT
                    ).show()
                }
                true
            } catch (_: Throwable) {
                entry.tempFile.delete()
                false
            }
        }
    }

    private fun saveToPublicDownloads(source: File, filename: String, mimeType: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, filename)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(
                    MediaStore.Downloads.RELATIVE_PATH,
                    "${Environment.DIRECTORY_DOWNLOADS}/Listen"
                )
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = contentResolver
            val uri: Uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("MediaStore insert failed")
            resolver.openOutputStream(uri)?.use { out ->
                source.inputStream().use { input -> input.copyTo(out) }
            } ?: throw IllegalStateException("Failed to open MediaStore output stream")
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        } else {
            @Suppress("DEPRECATION")
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "Listen"
            )
            dir.mkdirs()
            val target = File(dir, filename)
            source.inputStream().use { input ->
                FileOutputStream(target).use { out -> input.copyTo(out) }
            }
        }
    }

    companion object {
        private const val APP_URL = "https://listendl.vercel.app/app"
    }
}
