package com.termux.lh

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import java.io.File
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.view.OnBackPressedCallback
import androidx.core.content.ContextCompat
import com.termux.lh.AppWebView.Callbacks

/**
 * LearnHarness on Android: a boot screen while the bundled runtime unpacks and
 * starts, then the web UI in the app's WebView. All platform plumbing lives in
 * focused classes ([BootScreen], [AppWebView], [Attachments], [PluginInstaller]);
 * this class only composes them and owns the Activity Result launchers.
 */
class MainActivity : Activity(), Callbacks {
	private lateinit var host: FrameLayout
	private lateinit var boot: BootScreen
	private var web: AppWebView? = null
	private var revealed = false
	private var fileCallback: android.webkit.ValueCallback<Array<Uri>>? = null

	private val attachments by lazy { Attachments(this) }
	private val renderEngine by lazy { RenderEngine(this) }

	// ── Activity Result launchers (replace deprecated onActivityResult) ──
	private val openFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
		if (uris.isNotEmpty()) inBackground { deliverAttachments(uris) }
	}
	private val openFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
		if (tree != null) inBackground { attachments.deliverTree(tree) { paths -> insertAttachments(paths, "Could not read the selected folder") } }
	}
	private val openPluginZip = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) inBackground { importPlugin(uri) } }
	private val pageFileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
		val data = result.data
		val uris: Array<Uri>? = if (result.resultCode != RESULT_OK || data == null) null else {
			val clip = data.clipData
			if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
		}
		fileCallback?.onReceiveValue(uris); fileCallback = null
	}
	private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
		pendingMic?.let { if (granted) it.grant() else it.deny() }; pendingMic = null
	}
	private data class MicRequest(val grant: () -> Unit, val deny: () -> Unit)
	private var pendingMic: MicRequest? = null

	private val serverListener: () -> Unit = { render() }

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		window.statusBarColor = Palette.BG
		window.navigationBarColor = Palette.BG
		host = FrameLayout(this).apply { setBackgroundColor(Palette.BG); fitsSystemWindows = true }
		boot = BootScreen(this, onRetry = { startServer(retry = true) }, onCopyLog = copyLog)
		host.addView(boot.root, FrameLayout.LayoutParams(-1, -1))
		setContentView(host)
		onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
			override fun handleOnBackPressed() {
				val w = web
				if (w != null && w.revealed && w.canGoBack()) w.goBack() else moveTaskToBack(true)
			}
		})
		startServer(retry = false)
	}

	override fun onStart() { super.onStart(); Server.observe(serverListener); scheduleTick() }
	override fun onStop() { Server.unobserve(serverListener); host.removeCallbacks(tick); super.onStop() }

	private fun startServer(retry: Boolean) {
		val i = Intent(this, ServerService::class.java)
		if (retry) i.action = ServerService.ACTION_RETRY
		ContextCompat.startForegroundService(this, i)
	}

	// ── boot → web lifecycle ────────────────────────────────────────────
	private val tick = object : Runnable { override fun run() { boot.render(); host.postDelayed(this, 80) } }
	private fun scheduleTick() { host.removeCallbacks(tick); if (!revealed) host.post(tick) }

	private fun render() {
		when (Server.phase) {
			Server.Phase.READY -> ensureWeb()
			Server.Phase.STOPPED -> if (!isFinishing) finishAndRemoveTask()
			else -> showBoot()
		}
	}

	private fun showBoot() {
		if (revealed) scheduleTick()
		revealed = false
		boot.root.animate().cancel(); boot.root.alpha = 1f; boot.root.visibility = View.VISIBLE
	}

	private fun ensureWeb() {
		val w = web ?: createWeb().also { web = it }
		w.loadIfChanged(Server.port)
	}

	@SuppressLint("SetJavaScriptEnabled")
	private fun createWeb(): AppWebView {
		WebView.setWebContentsDebuggingEnabled(false)
		val w = AppWebView(this, this)
		// LearnHarness verifies every interactive demo before delivering it.
		// Desktop uses its Electron window or system Chrome; here the system
		// WebView is the render engine, served over loopback (RenderEngine).
		try {
			val url = renderEngine.start()
			if (url != null) File(filesDir, "render.url").writeText(url) else File(filesDir, "render.url").delete()
		} catch (_: Exception) { }
		host.addView(w, 0, FrameLayout.LayoutParams(-1, -1))
		return w
	}

	override fun onReady() {
		if (revealed) return
		revealed = true; host.removeCallbacks(tick)
		boot.root.animate().alpha(0f).setDuration(220).withEndAction { boot.root.visibility = View.GONE }.start()
	}

	override fun onCrashed() {
		web?.let { host.removeView(it); it.destroy() }
		web = null; revealed = false
		showBoot(); render()
	}

	// ── page callbacks ───────────────────────────────────────────────────
	override fun chooseFiles(callback: android.webkit.ValueCallback<Array<Uri>>, params: android.webkit.WebChromeClient.FileChooserParams): Boolean {
		fileCallback?.onReceiveValue(null)
		fileCallback = callback
		return try {
			val types = params.acceptTypes.filter { it.isNotBlank() }.flatMap { it.split(',') }.map { it.trim() }
				.map { if (it.startsWith(".")) android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.substring(1)) ?: "*/*" else it }
			val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
				addCategory(Intent.CATEGORY_OPENABLE)
				type = if (types.size == 1) types[0] else "*/*"
				if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
				if (params.mode == android.webkit.WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
			}
			pageFileChooser.launch(intent); true
		} catch (_: Exception) { fileCallback = null; false }
	}

	override fun requestMic(grant: () -> Unit, deny: () -> Unit) {
		pendingMic?.let { it.deny() }
		pendingMic = MicRequest(grant, deny)
		micPermission.launch(Manifest.permission.RECORD_AUDIO)
	}

	override fun download(url: String, disposition: String?, mime: String?) = Downloads.handle(this, web, url, disposition, mime)

	override fun pickFiles() { openFiles.launch(arrayOf("*/*")) }
	override fun pickFolder() { openFolder.launch(null) }
	override fun importPlugin() { openPluginZip.launch(arrayOf("application/zip", "application/x-zip", "application/octet-stream", "application/java-archive")) }

	// ── background work, then back to the page ──────────────────────────
	private fun inBackground(block: () -> Unit) = Thread(block, "lh-io").start()

	private fun deliverAttachments(uris: List<Uri>) {
		attachments.deliver(uris) { paths -> insertAttachments(paths, "Could not read the selected file") }
	}

	private fun insertAttachments(paths: List<String>, emptyMessage: String) {
		runOnUiThread {
			if (paths.isEmpty()) Toast.makeText(this, emptyMessage, Toast.LENGTH_SHORT).show()
			else web?.runJs("window.lhInsertAttachments && window.lhInsertAttachments(${org.json.JSONArray(paths)})")
		}
	}

	private fun importPlugin(uri: Uri) {
		try {
			val r = PluginInstaller.install(this, uri)
			runOnUiThread {
				Toast.makeText(this, "Installed ${r.name} — refreshing plugins", Toast.LENGTH_SHORT).show()
				web?.runJs("window.lhPluginImported && window.lhPluginImported(${org.json.JSONObject().put("id", r.id).put("name", r.name)})")
			}
		} catch (e: Exception) { runOnUiThread { Toast.makeText(this, "Plugin import failed: ${e.message}", Toast.LENGTH_LONG).show() } }
	}

	private fun copyLog() {
		(getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("LearnHarness log", Server.logTail(200)))
		Toast.makeText(this, "Log copied", Toast.LENGTH_SHORT).show()
	}

	override fun onResume() { super.onResume(); web?.onResume() }
	override fun onPause() { web?.onPause(); super.onPause() }
}
