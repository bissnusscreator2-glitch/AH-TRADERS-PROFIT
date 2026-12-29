package com.ahtraders.ahtrading

import android.Manifest
import android.annotation.SuppressLint
import android.app.Dialog
import android.app.DownloadManager
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Message
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import java.io.File
import java.io.FileOutputStream

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var popupDialog: Dialog? = null
    private var popupWebView: WebView? = null

    private var pendingFilePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraOutputUri: Uri? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var lastBackPressMs: Long = 0L

    private val trustedInAppHosts = setOf(
        "ais-pre-cgmdd6nalao43kxzpq2axq-563745948507.asia-east1.run.app",
        "ais-dev-cgmdd6nalao43kxzpq2axq-563745948507.asia-east1.run.app",
        "accounts.google.com",
        "apis.google.com",
        "firebaseapp.com",
        "web.app",
        "googleusercontent.com",
        "gstatic.com"
    )

    private val startupPermissionsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        if (results[Manifest.permission.RECORD_AUDIO] == true) {
            configureCommunicationAudio(true)
        }
    }

    private val webRtcPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        val pending = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (pending != null) {
            grantWebRtcResourcesIfPermitted(pending)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = pendingFilePathCallback
        pendingFilePathCallback = null
        val cameraUri = pendingCameraOutputUri
        pendingCameraOutputUri = null

        if (callback == null) return@registerForActivityResult

        if (result.resultCode != RESULT_OK) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val uris = mutableListOf<Uri>()
        val dataIntent = result.data
        if (dataIntent != null) {
            val clip: ClipData? = dataIntent.clipData
            if (clip != null && clip.itemCount > 0) {
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i)?.uri?.let { uris.add(it) }
                }
            } else {
                dataIntent.data?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty() && cameraUri != null) {
            uris.add(cameraUri)
        }

        callback.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#050505")
        window.navigationBarColor = Color.parseColor("#050505")
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#050505"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#050505"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        rootLayout.addView(webView)
        setContentView(rootLayout)

        setupCookiePersistence()
        configureWebView(webView, isPopup = false)
        setupBackNavigation()
        requestStartupPermissions()

        val initialUrl = resolveStartUrl(intent)
        webView.loadUrl(initialUrl)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val deepUrl = resolveDeepLinkUrl(intent)
        if (deepUrl != null && ::webView.isInitialized) {
            webView.loadUrl(deepUrl)
        }
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        dismissPopupDialog()
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }
        configureCommunicationAudio(false)
        super.onDestroy()
    }

    private fun resolveStartUrl(launchIntent: Intent?): String {
        return resolveDeepLinkUrl(launchIntent) ?: BuildConfig.APP_BASE_URL
    }

    private fun resolveDeepLinkUrl(launchIntent: Intent?): String? {
        val data = launchIntent?.data ?: return null
        val scheme = data.scheme?.lowercase() ?: return null
        if (scheme != "https") return null
        val host = data.host?.lowercase() ?: return null
        return if (isTrustedHost(host)) data.toString() else null
    }

    private fun isTrustedHost(host: String): Boolean {
        val normalized = host.lowercase()
        return trustedInAppHosts.any { allowed ->
            normalized == allowed || normalized.endsWith(".$allowed")
        }
    }

    private fun setupCookiePersistence() {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)
    }

    private fun buildCleanChromeUserAgent(context: Context): String {
        val defaultUa = WebSettings.getDefaultUserAgent(context)
        // Remove "; wv)" marker so Google Sign-In / OAuth popups & WebRTC endpoints treat this as a standard mobile browser
        return defaultUa
            .replace("; wv)", ")")
            .replace(Regex("Version/\\d+\\.\\d+\\s"), "")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(targetWebView: WebView, isPopup: Boolean) {
        val settings = targetWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.setSupportMultipleWindows(true)
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.userAgentString = buildCleanChromeUserAgent(this)

        CookieManager.getInstance().setAcceptThirdPartyCookies(targetWebView, true)

        if (!isPopup) {
            targetWebView.addJavascriptInterface(NativeBridge(), "AHProfitBridge")
        }

        targetWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: return false
                if (scheme == "http" || scheme == "https") {
                    val host = uri.host?.lowercase() ?: ""
                    if (isTrustedHost(host)) {
                        return false
                    }
                    openExternalUri(uri)
                    return true
                }
                if (scheme == "tel" || scheme == "mailto" || scheme == "intent") {
                    openExternalUri(uri)
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                if (!isPopup && url != null && url.startsWith("https://")) {
                    injectDownloadInterceptor(view)
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (!isPopup && request?.isForMainFrame == true) {
                    val failingUrl = request.url?.toString() ?: ""
                    if (!failingUrl.startsWith("file:///android_asset/")) {
                        view?.loadUrl("file:///android_asset/offline.html")
                    }
                }
            }
        }

        targetWebView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                runOnUiThread {
                    handleWebPermissionRequest(request)
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                if (pendingWebPermissionRequest == request) {
                    pendingWebPermissionRequest = null
                }
                super.onPermissionRequestCanceled(request)
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (filePathCallback == null) return false
                pendingFilePathCallback?.onReceiveValue(null)
                pendingFilePathCallback = filePathCallback
                launchFileChooser(fileChooserParams)
                return true
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                openPopupWindow(transport, resultMsg)
                return true
            }

            override fun onCloseWindow(window: WebView?) {
                dismissPopupDialog()
            }
        }

        targetWebView.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            handleDownloadRequest(url, userAgent, contentDisposition, mimeType)
        })
    }

    private fun openPopupWindow(transport: WebView.WebViewTransport, resultMsg: Message) {
        dismissPopupDialog()

        val dialog = Dialog(this, android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen)
        val childWebView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#050505"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        configureWebView(childWebView, isPopup = true)
        dialog.setContentView(childWebView)
        dialog.setOnDismissListener {
            childWebView.stopLoading()
            childWebView.destroy()
            popupWebView = null
            popupDialog = null
        }

        popupWebView = childWebView
        popupDialog = dialog
        dialog.show()

        transport.webView = childWebView
        resultMsg.sendToTarget()
    }

    private fun dismissPopupDialog() {
        try {
            popupDialog?.dismiss()
        } catch (_: Exception) {
        }
        popupDialog = null
        popupWebView = null
    }

    private fun handleWebPermissionRequest(request: PermissionRequest) {
        val neededAndroidPermissions = mutableListOf<String>()
        val requested = request.resources ?: emptyArray()

        if (requested.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
            !hasPermission(Manifest.permission.RECORD_AUDIO)
        ) {
            neededAndroidPermissions.add(Manifest.permission.RECORD_AUDIO)
        }
        if (requested.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
            !hasPermission(Manifest.permission.CAMERA)
        ) {
            neededAndroidPermissions.add(Manifest.permission.CAMERA)
        }

        if (neededAndroidPermissions.isEmpty()) {
            grantWebRtcResourcesIfPermitted(request)
        } else {
            pendingWebPermissionRequest = request
            webRtcPermissionLauncher.launch(neededAndroidPermissions.toTypedArray())
        }
    }

    private fun grantWebRtcResourcesIfPermitted(request: PermissionRequest) {
        val grantList = mutableListOf<String>()
        var usesAudio = false

        for (res in request.resources ?: emptyArray()) {
            when (res) {
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.RECORD_AUDIO)) {
                        grantList.add(res)
                        usesAudio = true
                    }
                }
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.CAMERA)) {
                        grantList.add(res)
                    }
                }
                PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID,
                PermissionRequest.RESOURCE_MIDI_SYSEX -> {
                    grantList.add(res)
                }
            }
        }

        if (usesAudio) {
            configureCommunicationAudio(true)
        }

        if (grantList.isNotEmpty()) {
            request.grant(grantList.toTypedArray())
        } else {
            request.deny()
            Toast.makeText(
                this,
                "Please allow Microphone / Camera permissions for AH.PROFIT calls.",
                Toast.LENGTH_SHORT
            ).show()
        }
    }

    private fun configureCommunicationAudio(enable: Boolean) {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (enable) {
                audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                @Suppress("DEPRECATION")
                audioManager.isSpeakerphoneOn = true
            } else {
                audioManager.mode = AudioManager.MODE_NORMAL
                @Suppress("DEPRECATION")
                audioManager.isSpeakerphoneOn = false
            }
        } catch (_: Exception) {
        }
    }

    private fun launchFileChooser(params: WebChromeClient.FileChooserParams?) {
        val allowMultiple = params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
        val acceptTypes = params?.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()

        val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (acceptTypes.size == 1 && acceptTypes[0].contains("/")) acceptTypes[0] else "*/*"
            if (acceptTypes.isNotEmpty()) {
                putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
            }
            if (allowMultiple) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }

        val initialIntents = mutableListOf<Intent>()
        val wantsImageOrAny = acceptTypes.isEmpty() ||
            acceptTypes.any { it.contains("image") || it == "*/*" || it == ".png" || it == ".jpg" || it == ".jpeg" || it == ".webp" }

        if (wantsImageOrAny && hasPermission(Manifest.permission.CAMERA)) {
            createCameraPhotoIntent()?.let { initialIntents.add(it) }
        }

        val chooserIntent = Intent.createChooser(contentIntent, "Select file or photo").apply {
            if (initialIntents.isNotEmpty()) {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, initialIntents.toTypedArray())
            }
        }

        try {
            fileChooserLauncher.launch(chooserIntent)
        } catch (_: Exception) {
            pendingFilePathCallback?.onReceiveValue(null)
            pendingFilePathCallback = null
            pendingCameraOutputUri = null
            Toast.makeText(this, "No file picker available on this device.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun createCameraPhotoIntent(): Intent? {
        return try {
            val captureDir = File(cacheDir, "camera").apply { mkdirs() }
            val imageFile = File(captureDir, "ah_profit_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", imageFile)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (intent.resolveActivity(packageManager) != null) {
                pendingCameraOutputUri = uri
                intent
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun injectDownloadInterceptor(view: WebView?) {
        val script = """
            (function() {
              if (window.__ahProfitDownloadHooked) return;
              window.__ahProfitDownloadHooked = true;
              document.addEventListener('click', function(ev) {
                var el = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
                if (!el) return;
                var href = el.getAttribute('href') || '';
                var filename = el.getAttribute('download') || ('AH-PROFIT-' + Date.now());
                if (href.indexOf('data:') === 0) {
                  ev.preventDefault();
                  var comma = href.indexOf(',');
                  if (comma > 0 && window.AHProfitBridge) {
                    var meta = href.slice(5, comma);
                    var mime = meta.split(';')[0] || 'application/octet-stream';
                    var b64 = href.slice(comma + 1);
                    window.AHProfitBridge.saveBase64Download(b64, mime, filename);
                  }
                } else if (href.indexOf('blob:') === 0) {
                  ev.preventDefault();
                  fetch(href).then(function(r) { return r.blob(); }).then(function(blob) {
                    var reader = new FileReader();
                    reader.onloadend = function() {
                      var res = String(reader.result || '');
                      var idx = res.indexOf(',');
                      if (idx > 0 && window.AHProfitBridge) {
                        window.AHProfitBridge.saveBase64Download(res.slice(idx + 1), blob.type || 'application/octet-stream', filename);
                      }
                    };
                    reader.readAsDataURL(blob);
                  }).catch(function() {});
                }
              }, true);
            })();
        """.trimIndent()
        view?.evaluateJavascript(script, null)
    }

    private fun handleDownloadRequest(
        url: String?,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?
    ) {
        if (url.isNullOrBlank()) return
        if (url.startsWith("data:")) {
            val comma = url.indexOf(',')
            if (comma > 0) {
                val meta = url.substring(5, comma)
                val mime = meta.substringBefore(';', "application/octet-stream")
                val b64 = url.substring(comma + 1)
                saveBase64ToDownloads(b64, mime, "AH-PROFIT-${System.currentTimeMillis()}")
            }
            return
        }
        if (url.startsWith("blob:")) {
            Toast.makeText(this, "Preparing file download...", Toast.LENGTH_SHORT).show()
            return
        }

        try {
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val req = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(mimeType)
                val cookies = CookieManager.getInstance().getCookie(url)
                if (!cookies.isNullOrBlank()) {
                    addRequestHeader("Cookie", cookies)
                }
                if (!userAgent.isNullOrBlank()) {
                    addRequestHeader("User-Agent", userAgent)
                }
                setTitle(fileName)
                setDescription("Downloading via AH.PROFIT")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(req)
            Toast.makeText(this, "Downloading $fileName...", Toast.LENGTH_SHORT).show()
        } catch (_: Exception) {
            openExternalUri(Uri.parse(url))
        }
    }

    private fun saveBase64ToDownloads(base64Payload: String, mimeType: String, rawFilename: String) {
        try {
            val bytes = Base64.decode(base64Payload, Base64.DEFAULT)
            val cleanName = rawFilename.replace(Regex("[^A-Za-z0-9._-]"), "_")
                .ifBlank { "AH-PROFIT-${System.currentTimeMillis()}" }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                    }
                    runOnUiThread {
                        Toast.makeText(this, "Saved $cleanName to Downloads", Toast.LENGTH_SHORT).show()
                    }
                    return
                }
            }

            val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            dir.mkdirs()
            val outFile = File(dir, cleanName)
            FileOutputStream(outFile).use { it.write(bytes) }
            runOnUiThread {
                Toast.makeText(this, "Saved $cleanName to Downloads", Toast.LENGTH_SHORT).show()
            }
        } catch (_: Exception) {
            runOnUiThread {
                Toast.makeText(this, "Could not save file to Downloads.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun requestStartupPermissions() {
        val requiredPermissions = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requiredPermissions.add(Manifest.permission.POST_NOTIFICATIONS)
            requiredPermissions.add(Manifest.permission.READ_MEDIA_IMAGES)
            requiredPermissions.add(Manifest.permission.READ_MEDIA_VIDEO)
            requiredPermissions.add(Manifest.permission.READ_MEDIA_AUDIO)
        } else {
            requiredPermissions.add(Manifest.permission.READ_EXTERNAL_STORAGE)
        }

        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
            requiredPermissions.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            requiredPermissions.add(Manifest.permission.BLUETOOTH_CONNECT)
        }

        val missing = requiredPermissions.filter { !hasPermission(it) }
        if (missing.isNotEmpty()) {
            startupPermissionsLauncher.launch(missing.toTypedArray())
        }
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun openExternalUri(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: Exception) {
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (popupWebView != null && popupWebView!!.canGoBack()) {
                    popupWebView!!.goBack()
                    return
                }
                if (popupDialog != null) {
                    dismissPopupDialog()
                    return
                }
                if (::webView.isInitialized && webView.canGoBack()) {
                    webView.goBack()
                    return
                }
                val now = System.currentTimeMillis()
                if (now - lastBackPressMs < 2000L) {
                    finish()
                } else {
                    lastBackPressMs = now
                    Toast.makeText(
                        this@MainActivity,
                        "Press back again to exit AH.PROFIT",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        })
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun saveBase64Download(base64Data: String, mimeType: String, filename: String) {
            saveBase64ToDownloads(base64Data, mimeType, filename)
        }

        @JavascriptInterface
        fun reloadLive() {
            runOnUiThread {
                webView.loadUrl(BuildConfig.APP_BASE_URL)
            }
        }

        @JavascriptInterface
        fun setCallAudioMode(active: Boolean) {
            runOnUiThread {
                configureCommunicationAudio(active)
            }
        }
    }
}
