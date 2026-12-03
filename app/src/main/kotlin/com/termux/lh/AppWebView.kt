package com.termux.lh

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.Manifest
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import android.view.View
import android.webkit.*
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLDecoder

/**
 * The app's single WebView: the LearnHarness web UI served from loopback by
 * the bundled runtime. Renders with the system WebView; external links leave
 * the app; file choosers, microphone and downloads are routed back through
 * the [Callbacks] the activity registers.
 */
class AppWebView(context: Context, private val callbacks: Callbacks) : WebView(context) {
	interface Callbacks {
		/** A file chooser was requested by the page; return true if handled. */
		fun chooseFiles(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean
		fun requestMic(grant: () -> Unit, deny: () -> Unit)
		fun download(url: String, disposition: String?, mime: String?)
		fun onReady()
		fun onCrashed()
		fun pickFiles()
		fun pickFolder()
		fun importPlugin()
	}

	val bridge = Bridge(context)
	var revealed = false
		private set
	private var loadedPort = 0
	private var pageFinished = false

	init {
		@Suppress("SetJavaScriptEnabled")
		settings.apply {
			javaScriptEnabled = true; domStorageEnabled = true; databaseEnabled = true
			mediaPlaybackRequiresUserGesture = false; textZoom = 100
			setSupportZoom(false); builtInZoomControls = false; displayZoomControls = false
			// Honour <meta name="viewport" content="width=device-width">. Without
			// this the WebView lays the page out at its legacy ~980px width even
			// on a 392px screen: the sidebar stays an inline column, the document
			// overflows horizontally, and every 100vw surface (the settings
			// sheet) is laid out wider than the screen and clipped.
			useWideViewPort = true
			loadWithOverviewMode = false
			// Raster tiles just outside the viewport too, so a fling through a
			// long transcript shows content instead of blank checkerboard.
			if (Build.VERSION.SDK_INT >= 23) offscreenPreRaster = true
			allowFileAccess = false; mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
			cacheMode = WebSettings.LOAD_DEFAULT
			// The app's own marker. The web UI keys phone behaviour off it
			// (the sidebar is an overlay here, so it must not restore open —
			// an open overlay covers the transcript and makes it unscrollable).
			if (!userAgentString.contains("LearnHarnessAndroid/")) userAgentString += " LearnHarnessAndroid/1"
		}
		WebView.setWebContentsDebuggingEnabled(false)
		setBackgroundColor(Palette.BG)
		overScrollMode = View.OVER_SCROLL_NEVER
		visibility = View.INVISIBLE
		addJavascriptInterface(bridge, "LHAndroid")
		webViewClient = Client()
		webChromeClient = Chrome()
		setDownloadListener { url, _, disposition, mime, _ -> callbacks.download(url, disposition, mime) }
	}

	/** Load the UI if the port changed; no-op otherwise (keeps state across re-renders). */
	fun loadIfChanged(port: Int) {
		if (loadedPort == port) return
		loadedPort = port; pageFinished = false; revealed = false
		visibility = View.INVISIBLE
		loadUrl("http://127.0.0.1:$port/")
	}

	fun onPageFinished() {
		pageFinished = true
		postDelayed({ if (pageFinished && !revealed) { revealed = true; visibility = View.VISIBLE; callbacks.onReady() } }, 120)
	}

	fun reset() { revealed = false; pageFinished = false; loadedPort = 0 }

	fun runJs(js: String) = evaluateJavascript(js, null)

	private inner class Client : WebViewClient() {
		override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
			val u = request.url
			if (u.scheme == "http" && u.host == "127.0.0.1" && u.port == loadedPort) return false
			if (u.scheme == "http" || u.scheme == "https" || u.scheme == "mailto") {
				try { context.startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
			}
			return true
		}
		override fun onPageFinished(view: WebView, url: String?) { onPageFinished() }
		override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
			callbacks.onCrashed(); return true
		}
	}

	private inner class Chrome : WebChromeClient() {
		override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean =
			callbacks.chooseFiles(cb, params)

		override fun onPermissionRequest(request: PermissionRequest) {
			post {
				if (PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) { request.deny(); return@post }
				val granted = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
				if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
				else callbacks.requestMic({ request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) }, { request.deny() })
			}
		}
	}

	/** Window.LHAndroid: the only bridge between the page and the shell. */
	inner class Bridge(private val ctx: Context) {
		@JavascriptInterface fun save(b64: String, name: String, mime: String) {
			try {
				val safeName = File(name).name.take(180).ifBlank { "download" }
				Downloads.saveToDownloads(ctx, Base64.decode(b64, Base64.DEFAULT), safeName, mime)
				post { Toast.makeText(ctx, "Saved to Downloads/$safeName", Toast.LENGTH_SHORT).show() }
			} catch (e: Exception) { fail(e.message ?: "save failed") }
		}
		@JavascriptInterface fun fail(msg: String) { post { Toast.makeText(ctx, "Download failed: $msg", Toast.LENGTH_LONG).show() } }
		/** Composer paperclip: pick documents, copy them in, return their paths. */
		@JavascriptInterface fun pickFiles() { post { callbacks.pickFiles() } }
		@JavascriptInterface fun pickFolder() { post { callbacks.pickFolder() } }
		/** Install a community plugin package (.zip) without rebuilding the app. */
		@JavascriptInterface fun importPlugin() { post { callbacks.importPlugin() } }
	}
}

/** Blob/base64 exports from the page land in the public Downloads folder. */
object Downloads {
	fun saveToDownloads(ctx: Context, bytes: ByteArray, name: String, mime: String) {
		if (Build.VERSION.SDK_INT >= 29) {
			val cv = android.content.ContentValues().apply {
				put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name)
				put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
				put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
			}
			val uri = ctx.contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv) ?: throw IllegalStateException("no uri")
			ctx.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
		} else {
			val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).apply { mkdirs() }
			File(dir, name).writeBytes(bytes)
		}
	}

	/** The page's download name, preferring the disposition filename when it has an extension. */
	fun downloadName(url: String, disposition: String?, mime: String?): String {
		var name = URLUtil.guessFileName(url, disposition, mime)
		disposition?.let { d ->
			val m = Regex("""filename\*?=(?:"([^"]+)"|([^;\s]+))""").find(d)
			val raw = (m?.groupValues?.get(1)?.takeIf { it.isNotBlank() } ?: m?.groupValues?.get(2))?.let { URLDecoder.decode(it, "UTF-8") }
			if (!raw.isNullOrBlank() && raw.contains('.') && !raw.contains('/')) name = raw
		}
		return name
	}

	/** Blob/data URLs must be fetched inside the page; real URLs go through DownloadManager. */
	fun handle(ctx: Context, web: AppWebView?, url: String, disposition: String?, mime: String?) {
		val name = downloadName(url, disposition, mime)
		if (url.startsWith("blob:") || url.startsWith("data:")) {
			val js = "(async function(){try{const r=await fetch(${JSONObject.quote(url)});const b=await r.blob();" +
				"const fr=new FileReader();fr.onload=function(){LHAndroid.save(fr.result.split(',')[1]," +
				"${JSONObject.quote(name)},b.type||${JSONObject.quote(mime ?: "application/octet-stream")});};fr.readAsDataURL(b);}" +
				"catch(e){LHAndroid.fail(String(e));}})();"
			web?.runJs(js)
			return
		}
		try {
			val req = DownloadManager.Request(Uri.parse(url))
				.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
				.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
			(ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
			Toast.makeText(ctx, "Downloading $name", Toast.LENGTH_SHORT).show()
		} catch (e: Exception) { Toast.makeText(ctx, "Download failed: ${e.message}", Toast.LENGTH_LONG).show() }
	}
}

/**
 * Attachments by path: the agent reads the file itself, it never uploads bytes.
 * Electron supplies window.lh.getPathForFile, but an Android content:// URI has
 * no filesystem path, so picked documents (or a whole tree) are copied into
 * app-private storage and the page is handed the real paths.
 */
class Attachments(private val ctx: Context) {
	private val dir: File get() = File(ctx.filesDir, "attachments").apply { mkdirs() }
	/** Picks run one at a time (uniqueFile must not race); a second pick made
	 *  while one is still copying now waits its turn instead of being dropped. */
	private val lock = Any()

	fun deliver(uris: List<Uri>, onDone: (List<String>) -> Unit) = synchronized(lock) {
		onDone(uris.mapNotNull { copy(it) }.map { it.absolutePath })
	}

	fun deliverTree(tree: Uri, onDone: (List<String>) -> Unit) = synchronized(lock) {
		try {
			val target = uniqueFile(dir, displayName(tree).ifBlank { "folder" }).apply { mkdirs() }
			val docId = try { DocumentsContract.getTreeDocumentId(tree) } catch (_: Exception) { null }
			if (docId != null) copyTree(tree, docId, target, LongArray(1) { 80L * 1024 * 1024 })
			onDone(listOf(target.absolutePath))
		} catch (_: Exception) { onDone(emptyList()) }
	}

	private fun copy(uri: Uri): File? {
		return try {
			val target = uniqueFile(dir, displayName(uri))
			val input = ctx.contentResolver.openInputStream(uri) ?: return null
			input.use { source -> FileOutputStream(target).use { sink -> source.copyTo(sink) } }
			target
		} catch (_: Exception) { null }
	}

	private fun displayName(uri: Uri): String {
		var name: String? = null
		try {
			ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) name = c.getString(0) }
		} catch (_: Exception) {}
		var out = (name ?: uri.lastPathSegment ?: "file").substringAfterLast('/').ifBlank { "file" }
		// A provider may return a bare name; the agent infers type from the
		// extension, so add one from the MIME type when it is missing.
		if (!out.contains('.')) {
			val ext = try { MimeTypeMap.getSingleton().getExtensionFromMimeType(ctx.contentResolver.getType(uri)) } catch (_: Exception) { null }
			if (!ext.isNullOrBlank()) out = "$out.$ext"
		}
		return out
	}

	private fun uniqueFile(dir: File, name: String): File {
		val safe = name.replace(Regex("[\\\\/:*?\"<>|\u0000]"), "_").take(160).ifBlank { "file" }
		var target = File(dir, safe)
		val dot = safe.lastIndexOf('.')
		val stem = if (dot > 0) safe.substring(0, dot) else safe
		val ext = if (dot > 0) safe.substring(dot) else ""
		var n = 1
		while (target.exists()) target = File(dir, "$stem (${n++})$ext")
		return target
	}

	private fun copyTree(tree: Uri, docId: String, dir: File, budget: LongArray) {
		if (budget[0] <= 0) return
		val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
		try {
			ctx.contentResolver.query(children, arrayOf(
				DocumentsContract.Document.COLUMN_DOCUMENT_ID,
				DocumentsContract.Document.COLUMN_DISPLAY_NAME,
				DocumentsContract.Document.COLUMN_MIME_TYPE,
			), null, null, null)?.use { c ->
				while (c.moveToNext()) {
					if (budget[0] <= 0) return
					val id = c.getString(0) ?: continue
					val name = c.getString(1) ?: continue
					if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
						val sub = File(dir, name.replace(Regex("[\\\\/:*?\"<>|\u0000]"), "_")).apply { mkdirs() }
						copyTree(tree, id, sub, budget)
					} else {
						val out = uniqueFile(dir, name)
						try {
							ctx.contentResolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, id))?.use { input ->
								FileOutputStream(out).use { o ->
									val buf = ByteArray(1 shl 16)
									while (budget[0] > 0) { val n = input.read(buf); if (n < 0) break; o.write(buf, 0, n); budget[0] -= n }
								}
							}
						} catch (_: Exception) { out.delete() }
					}
				}
			}
		} catch (_: Exception) {}
	}
}
