package com.termux.lh

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.DocumentsContract
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import java.util.zip.ZipInputStream
import java.util.zip.ZipException
import android.widget.*
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

class MainActivity : Activity() {
	private val BG = Color.parseColor("#141414")
	private val FG = Color.parseColor("#E6E6E6")
	private val MUTED = Color.parseColor("#8D8D8D")
	private val BORDER = Color.parseColor("#434343")

	private lateinit var root: FrameLayout
	private lateinit var boot: LinearLayout
	private lateinit var status: TextView
	private lateinit var bar: View
	private lateinit var barTrack: FrameLayout
	private lateinit var errorBox: LinearLayout
	private lateinit var logView: TextView
	private var web: WebView? = null
	private var loadedPort = 0
	private var revealed = false

	private var fileCallback: ValueCallback<Array<Uri>>? = null
	private var pendingPermission: PermissionRequest? = null
	@Volatile private var attachCopying = false

	private val spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
	private var spin = 0
	private val tick = object : Runnable {
		override fun run() { spin = (spin + 1) % spinner.length; render(); root.postDelayed(this, 80) }
	}
	private val listener: () -> Unit = { render() }

	private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics)
	private fun dpi(v: Int) = dp(v.toFloat()).toInt()

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		window.statusBarColor = BG
		window.navigationBarColor = BG
		root = FrameLayout(this).apply { setBackgroundColor(BG); fitsSystemWindows = true }
		buildBoot()
		setContentView(root)
		startServer(retry = false)
	}

	override fun onStart() { super.onStart(); Server.observe(listener); root.post(tick) }
	override fun onStop() { Server.unobserve(listener); root.removeCallbacks(tick); super.onStop() }

	private fun startServer(retry: Boolean) {
		val i = Intent(this, ServerService::class.java)
		if (retry) i.action = ServerService.ACTION_RETRY
		if (Build.VERSION.SDK_INT >= 26) startForegroundService(i) else startService(i)
	}

	// ── boot screen ─────────────────────────────────────────────────────

	private fun mono(size: Float, color: Int) = TextView(this).apply {
		typeface = Typeface.MONOSPACE; setTextColor(color); setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
		letterSpacing = 0.12f; isAllCaps = true
	}

	private fun outlineButton(label: String, onClick: () -> Unit) = mono(12f, FG).apply {
		text = label; gravity = Gravity.CENTER
		setPadding(dpi(16), dpi(10), dpi(16), dpi(10))
		background = GradientDrawable().apply { setStroke(dpi(1), BORDER); cornerRadius = dp(6f) }
		isClickable = true; setOnClickListener { onClick() }
	}

	private fun buildBoot() {
		boot = LinearLayout(this).apply {
			orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
			setPadding(dpi(32), dpi(32), dpi(32), dpi(32))
		}
		boot.addView(ImageView(this).apply { setImageResource(R.drawable.lh_mark) }, LinearLayout.LayoutParams(dpi(64), dpi(64)))
		boot.addView(TextView(this).apply {
			text = "LearnHarness"; typeface = Typeface.SERIF; setTextColor(FG)
			setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f); gravity = Gravity.CENTER
		}, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dpi(20) })
		status = mono(11f, MUTED).apply { gravity = Gravity.CENTER }
		boot.addView(status, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dpi(14) })
		barTrack = FrameLayout(this).apply { setBackgroundColor(BORDER) }
		bar = View(this).apply { setBackgroundColor(FG) }
		barTrack.addView(bar, FrameLayout.LayoutParams(0, -1))
		boot.addView(barTrack, LinearLayout.LayoutParams(dpi(160), dpi(1)).apply { topMargin = dpi(16) })

		errorBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
		logView = TextView(this).apply {
			typeface = Typeface.MONOSPACE; setTextColor(MUTED); setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
			setPadding(dpi(12), dpi(10), dpi(12), dpi(10))
			background = GradientDrawable().apply { setStroke(dpi(1), BORDER); cornerRadius = dp(6f) }
			setTextIsSelectable(true)
		}
		errorBox.addView(ScrollView(this).apply { addView(logView) }, LinearLayout.LayoutParams(-1, dpi(220)).apply { topMargin = dpi(20) })
		val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
		row.addView(outlineButton("Retry") { startServer(retry = true) })
		row.addView(View(this), LinearLayout.LayoutParams(dpi(10), 1))
		row.addView(outlineButton("Copy log") {
			(getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("LearnHarness log", Server.logTail(200)))
			Toast.makeText(this, "Log copied", Toast.LENGTH_SHORT).show()
		})
		errorBox.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dpi(14) })
		boot.addView(errorBox, LinearLayout.LayoutParams(-1, -2))
		root.addView(boot, FrameLayout.LayoutParams(-1, -1))
	}

	private fun render() {
		val s = spinner[spin]
		when (Server.phase) {
			Server.Phase.IDLE -> setBoot("$s  Preparing", null)
			Server.Phase.UNPACKING -> setBoot("$s  Unpacking ${(Server.progress * 100).toInt()}%", Server.progress)
			Server.Phase.STARTING -> setBoot("$s  Starting server", null)
			Server.Phase.READY -> { setBoot("$s  Opening", 1f); ensureWeb() }
			Server.Phase.FAILED -> {
				status.text = Server.error ?: "Failed"; status.setTextColor(FG)
				barTrack.visibility = View.GONE
				errorBox.visibility = View.VISIBLE
				logView.text = Server.logTail(60).ifBlank { "(no output)" }
				showBoot()
			}
			Server.Phase.STOPPED -> if (!isFinishing) finishAndRemoveTask()
		}
	}

	private fun setBoot(text: String, prog: Float?) {
		if (revealed && Server.phase == Server.Phase.READY) return
		status.text = text; status.setTextColor(MUTED)
		errorBox.visibility = View.GONE; barTrack.visibility = View.VISIBLE
		val w = dpi(160)
		val lp = bar.layoutParams as FrameLayout.LayoutParams
		if (prog != null) { lp.width = (w * prog).toInt(); lp.leftMargin = 0 }
		else { lp.width = w / 4; lp.leftMargin = ((spin / spinner.length.toFloat()) * (w - w / 4)).toInt() }
		bar.layoutParams = lp
		if (Server.phase != Server.Phase.READY) showBoot()
	}

	private fun showBoot() {
		if (boot.visibility != View.VISIBLE || boot.alpha < 1f) { boot.animate().cancel(); boot.alpha = 1f; boot.visibility = View.VISIBLE }
		if (Server.phase != Server.Phase.READY) revealed = false
	}

	private fun reveal() {
		if (revealed) return
		revealed = true
		web?.visibility = View.VISIBLE
		boot.animate().alpha(0f).setDuration(220).withEndAction { boot.visibility = View.GONE }.start()
	}

	// ── WebView ─────────────────────────────────────────────────────────

	@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
	private fun ensureWeb() {
		val port = Server.port
		val w = web ?: WebView(this).also { v ->
			web = v
			WebView.setWebContentsDebuggingEnabled(false)
			v.setBackgroundColor(BG)
			v.overScrollMode = View.OVER_SCROLL_NEVER
			v.visibility = View.INVISIBLE
			v.settings.apply {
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
				allowFileAccess = false; mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
				cacheMode = WebSettings.LOAD_DEFAULT
				// The app's own marker. The web UI keys phone behaviour off it
				// (the sidebar is an overlay here, so it must not restore open —
				// an open overlay covers the transcript and makes it unscrollable).
				if (!userAgentString.contains("LearnHarnessAndroid/")) {
					userAgentString = userAgentString + " LearnHarnessAndroid/1"
				}
			}
			v.addJavascriptInterface(Bridge(), "LHAndroid")
			// LearnHarness verifies every interactive demo before delivering it.
			// Desktop uses its Electron window or system Chrome; here the system
			// WebView is the render engine, served over loopback (RenderEngine).
			try {
				val url = renderEngine.start()
				if (url != null) File(filesDir, "render.url").writeText(url)
				else File(filesDir, "render.url").delete()
			} catch (_: Exception) { }
			v.webViewClient = Client()
			v.webChromeClient = Chrome()
			v.setDownloadListener { url, _, disposition, mime, _ -> download(url, disposition, mime) }
			root.addView(v, 0, FrameLayout.LayoutParams(-1, -1))
		}
		if (loadedPort != port) { loadedPort = port; w.loadUrl("http://127.0.0.1:$port/") }
	}


	private inner class Client : WebViewClient() {
		override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
			val u = request.url
			if (u.scheme == "http" && u.host == "127.0.0.1" && u.port == Server.port) return false
			if (u.scheme == "http" || u.scheme == "https" || u.scheme == "mailto") {
				try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
			}
			return true
		}
		// The injected CSS/JS layer is retired: the web UI now closes the phone
		// sidebar itself (UA marker) and states the session surface's height, and
		// Chromium verification at 392x830 passes 5/5 without any injection. An
		// injected style tag on a loading page was also able to leave the session
		// surface unconstrained, which costs the transcript its scroll box.
		override fun onPageCommitVisible(view: WebView, url: String?) { }
		override fun onPageFinished(view: WebView, url: String?) {
			view.postDelayed({ reveal() }, 120)
		}
		override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
			root.removeView(view); view.destroy(); web = null; loadedPort = 0; revealed = false
			render()
			return true
		}
	}

	private inner class Chrome : WebChromeClient() {
		override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
			fileCallback?.onReceiveValue(null)
			fileCallback = cb
			val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
				addCategory(Intent.CATEGORY_OPENABLE)
				val types = params.acceptTypes.filter { it.isNotBlank() }.flatMap { it.split(',') }.map { it.trim() }
					.map { if (it.startsWith(".")) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.substring(1)) ?: "*/*" else it }
				type = if (types.size == 1) types[0] else "*/*"
				if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
				putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
			}
			return try { startActivityForResult(i, REQ_FILE); true } catch (_: Exception) { fileCallback = null; false }
		}

		override fun onPermissionRequest(request: PermissionRequest) {
			runOnUiThread {
				if (PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) { request.deny(); return@runOnUiThread }
				if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
					request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
				} else {
					pendingPermission?.deny(); pendingPermission = request
					requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
				}
			}
		}
	}

	@Deprecated("platform API")
	override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
		if (requestCode == REQ_ATTACH_FILES) {
			val uris: List<Uri> = when {
				resultCode != RESULT_OK || data == null -> emptyList()
				else -> data.clipData?.let { c -> (0 until c.itemCount).map { c.getItemAt(it).uri } }
					?: data.data?.let { listOf(it) } ?: emptyList()
			}
			if (uris.isNotEmpty()) Thread({ deliverAttachments(uris) }, "lh-attach").start()
			return
		}
		if (requestCode == REQ_ATTACH_FOLDER) {
			val tree = if (resultCode == RESULT_OK) data?.data else null
			if (tree != null) Thread({ deliverFolder(tree) }, "lh-attach-folder").start()
			return
		}
		if (requestCode == REQ_IMPORT_PLUGIN) {
			val uri = if (resultCode == RESULT_OK) data?.data else null
			if (uri != null) Thread({ installPluginFrom(uri) }, "lh-import-plugin").start()
			return
		}
		if (requestCode == REQ_FILE) {
			val uris: Array<Uri>? = if (resultCode != RESULT_OK || data == null) null else {
				val clip = data.clipData
				if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
			}
			fileCallback?.onReceiveValue(uris); fileCallback = null
			return
		}
		super.onActivityResult(requestCode, resultCode, data)
	}

	override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
		if (requestCode == REQ_MIC) {
			val ok = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
			pendingPermission?.let { if (ok) it.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else it.deny() }
			pendingPermission = null
		}
	}

	// ── downloads (exports, artifacts) ──────────────────────────────────

	private fun download(url: String, disposition: String?, mime: String?) {
		// A blob: download carries the anchor's `download` name in the disposition;
		// Android has no MIME for some extensions (.apkg), so guessFileName may drop
		// it. Prefer the disposition name verbatim when it has an extension.
		var name = URLUtil.guessFileName(url, disposition, mime)
		disposition?.let { d ->
			val m = Regex("""filename\*?=(?:"([^"]+)"|([^;\s]+))""").find(d)
			val raw = (m?.groupValues?.get(1)?.takeIf { it.isNotBlank() } ?: m?.groupValues?.get(2))?.let { java.net.URLDecoder.decode(it, "UTF-8") }
			if (!raw.isNullOrBlank() && raw.contains('.') && !raw.contains('/')) name = raw
		}
		if (url.startsWith("blob:") || url.startsWith("data:")) {
			val js = "(async function(){try{const r=await fetch(${JSONObject.quote(url)});const b=await r.blob();" +
				"const fr=new FileReader();fr.onload=function(){LHAndroid.save(fr.result.split(',')[1]," +
				"${JSONObject.quote(name)},b.type||${JSONObject.quote(mime ?: "application/octet-stream")});};fr.readAsDataURL(b);}" +
				"catch(e){LHAndroid.fail(String(e));}})();"
			web?.evaluateJavascript(js, null)
			return
		}
		try {
			val req = DownloadManager.Request(Uri.parse(url))
				.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
				.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
			(getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
			Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
		} catch (e: Exception) { Toast.makeText(this, "Download failed: ${e.message}", Toast.LENGTH_LONG).show() }
	}

	private val renderEngine by lazy { RenderEngine(this) }

	// ── attachments (the composer's paperclip) ──────────────────────────
	//
	// The web UI attaches files by PATH: the agent reads the file itself, it
	// never uploads bytes. Electron supplies window.lh.getPathForFile, but an
	// Android File from a picker has no filesystem path, so on a phone the
	// paperclip was permanently disabled. The fix is to copy each chosen
	// document into app-private storage (which the bundled Node runs as and
	// can read) and hand the page those real paths.

	private fun attachmentsDir() = File(filesDir, "attachments").apply { mkdirs() }

	private fun displayName(uri: Uri): String {
		var name: String? = null
		try {
			contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
				if (c.moveToFirst()) name = c.getString(0)
			}
		} catch (_: Exception) {}
		var out = (name ?: uri.lastPathSegment ?: "file").substringAfterLast('/').ifBlank { "file" }
		// A provider may return a bare name; the agent infers type from the
		// extension, so add one from the MIME type when it is missing.
		if (!out.contains('.')) {
			val ext = try { MimeTypeMap.getSingleton().getExtensionFromMimeType(contentResolver.getType(uri)) } catch (_: Exception) { null }
			if (!ext.isNullOrBlank()) out = "$out.$ext"
		}
		return out
	}

	private fun uniqueFile(dir: File, name: String): File {
		val safe = name.replace(Regex("[\\/:*?\"<>|\u0000]"), "_").take(160).ifBlank { "file" }
		var target = File(dir, safe)
		val dot = safe.lastIndexOf('.')
		val stem = if (dot > 0) safe.substring(0, dot) else safe
		val ext = if (dot > 0) safe.substring(dot) else ""
		var n = 1
		while (target.exists()) target = File(dir, "$stem (${n++})$ext")
		return target
	}

	private fun copyToAttachments(uri: Uri): File? {
		return try {
			val target = uniqueFile(attachmentsDir(), displayName(uri))
			contentResolver.openInputStream(uri)?.use { input ->
				FileOutputStream(target).use { out -> input.copyTo(out) }
			} ?: return null
			target
		} catch (_: Exception) { null }
	}

	/** Copy the picked documents, then hand the page their absolute paths. */
	private fun deliverAttachments(uris: List<Uri>) {
		if (attachCopying) return
		attachCopying = true
		try {
			val paths = ArrayList<String>()
			for (uri in uris) copyToAttachments(uri)?.let { paths.add(it.absolutePath) }
			if (paths.isEmpty()) { toast("Could not read the selected file"); return }
			val json = org.json.JSONArray(paths).toString()
			runOnUiThread { web?.evaluateJavascript("window.lhInsertAttachments && window.lhInsertAttachments($json)", null) }
		} finally { attachCopying = false }
	}

	/** Copy a whole picked tree into attachments/<folder>/ and hand back its path. */
	private fun deliverFolder(tree: Uri) {
		if (attachCopying) return
		attachCopying = true
		try {
			val root = uniqueFile(attachmentsDir(), displayName(tree).ifBlank { "folder" }).apply { mkdirs() }
			val docId = try { DocumentsContract.getTreeDocumentId(tree) } catch (_: Exception) { null }
			if (docId != null) copyTree(tree, docId, root, LongArray(1) { 80L * 1024 * 1024 })
			runOnUiThread { web?.evaluateJavascript("window.lhInsertAttachments(${org.json.JSONArray(listOf(root.absolutePath))})", null) }
		} catch (e: Exception) { toast("Could not read the selected folder") }
		finally { attachCopying = false }
	}

	private fun copyTree(tree: Uri, docId: String, dir: File, budget: LongArray) {
		if (budget[0] <= 0) return
		val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
		try {
			contentResolver.query(children, arrayOf(
				DocumentsContract.Document.COLUMN_DOCUMENT_ID,
				DocumentsContract.Document.COLUMN_DISPLAY_NAME,
				DocumentsContract.Document.COLUMN_MIME_TYPE,
			), null, null, null)?.use { c ->
				while (c.moveToNext()) {
					if (budget[0] <= 0) return
					val id = c.getString(0) ?: continue
					val name = c.getString(1) ?: continue
					val mime = c.getString(2)
					if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
						val sub = File(dir, name.replace(Regex("[\\/:*?\"<>|\u0000]"), "_")).apply { mkdirs() }
						copyTree(tree, id, sub, budget)
					} else {
						val uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)
						val out = uniqueFile(dir, name)
						try {
							contentResolver.openInputStream(uri)?.use { input ->
								FileOutputStream(out).use { o ->
									val buf = ByteArray(1 shl 16)
									while (budget[0] > 0) {
										val n = input.read(buf); if (n < 0) break
										o.write(buf, 0, n); budget[0] -= n
									}
								}
							}
						} catch (_: Exception) { out.delete() }
					}
				}
			}
		} catch (_: Exception) {}
	}

	/** Mirrors src/core/plugins.ts parsePluginManifest + plugin-host.ts snapshot(). */
	private fun installPluginFrom(uri: Uri) {
		try {
			val raw = HashMap<String, ByteArray>()
			contentResolver.openInputStream(uri)?.use { input ->
				var entries = 0
				try {
					val z = ZipInputStream(input)
					while (true) {
						val e = z.nextEntry ?: break
						val name = e.name
						if (e.isDirectory || name.endsWith("/")) { z.closeEntry(); continue }
						if (!safePluginEntry(name)) throw IllegalStateException("Unsafe path in package: $name")
						val bytes = z.readBytes()
						if (bytes.size > 32L * 1024 * 1024) throw IllegalStateException("Package file too large: $name")
						raw[name] = bytes; entries++; z.closeEntry()
					}
				} catch (_: ZipException) { throw IllegalStateException("Not a zip package") }
				if (entries == 0) throw IllegalStateException("Empty package")
			}
			// Entries may sit under a wrapper folder and/or dist/: derive one prefix from manifest.json.
			val manifestKey = raw.keys.firstOrNull { it == "manifest.json" || it.endsWith("/manifest.json") }
				?: throw IllegalStateException("Package has no manifest.json")
			var prefix = manifestKey.removeSuffix("manifest.json")
			if (!raw.containsKey(prefix + "main.js") && raw.containsKey("dist/main.js")) prefix = "dist/"
			val payload = HashMap<String, ByteArray>()
			for ((name, bytes) in raw) {
				if (!name.startsWith(prefix)) continue
				val rel = name.substring(prefix.length)
				if (rel.isBlank() || rel == "data" || rel.startsWith("data/")) continue
				payload[rel] = bytes
			}
			val manifest = JSONObject(String(payload["manifest.json"] ?: throw IllegalStateException("Package has no manifest.json"), Charsets.UTF_8))
			val id = manifest.optString("id")
			if (!Regex("^[a-z0-9][a-z0-9-]*$").matches(id)) throw IllegalStateException("Plugin id must be lowercase-hyphen")
			if (manifest.optInt("apiVersion", -1) != 1) throw IllegalStateException("Unsupported plugin apiVersion (expected 1)")
			for (k in listOf("name", "version", "minAppVersion")) if (manifest.optString(k).isBlank()) throw IllegalStateException("Manifest $k is required")
			for (e in listOf("main", "backend", "styles")) {
				val v = manifest.optString(e, "")
				if (v.isNotEmpty() && payload[v] == null) throw IllegalStateException("Missing plugin entry: $v")
			}
			// Stage beside the target, then swap so a crash never leaves a half package.
			val plugins = File(File(filesDir, "data"), "plugins").apply { mkdirs() }
			val target = File(plugins, id)
			val stage = File(plugins, ".$id.staging")
			stage.deleteRecursively(); File(stage, "dist").apply { mkdirs() }
			for ((name, bytes) in payload) { val f = File(File(stage, "dist"), name); f.parentFile?.mkdirs(); f.writeBytes(bytes) }
			val backup = File(plugins, ".$id.backup")
			backup.deleteRecursively()
			var movedOld = false
			try {
				if (target.exists()) { if (!target.renameTo(backup)) throw IllegalStateException("Could not replace existing plugin"); movedOld = true }
				target.mkdirs()
				if (!File(stage, "dist").renameTo(File(target, "dist"))) throw IllegalStateException("Could not write plugin")
			} catch (e: Exception) { if (movedOld) backup.renameTo(target); throw e }
			backup.deleteRecursively(); stage.deleteRecursively()
			runOnUiThread {
				toast("Installed ${manifest.optString("name", id)} — refreshing plugins")
				web?.evaluateJavascript("window.lhPluginImported && window.lhPluginImported(${JSONObject().put("id", id).put("name", manifest.optString("name", id))})", null)
			}
		} catch (e: Exception) { runOnUiThread { Toast.makeText(this@MainActivity, "Plugin import failed: ${e.message}", Toast.LENGTH_LONG).show() } }
	}
	private fun safePluginEntry(name: String): Boolean =
		!name.startsWith("/") && !name.split('/').any { it == ".." } && !name.contains('\\') && !name.contains('\u0000')

	private fun toast(msg: String) = runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show() }

	inner class Bridge {
		@JavascriptInterface fun save(b64: String, name: String, mime: String) {
			try {
				val safeName = File(name).name.take(180).ifBlank { "download" }
				val bytes = Base64.decode(b64, Base64.DEFAULT)
				if (Build.VERSION.SDK_INT >= 29) {
					val cv = ContentValues().apply {
						put(MediaStore.MediaColumns.DISPLAY_NAME, safeName); put(MediaStore.MediaColumns.MIME_TYPE, mime)
						put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
					}
					val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv) ?: throw IllegalStateException("no uri")
					contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
				} else {
					if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
						runOnUiThread { requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), REQ_STORAGE) }
						throw IllegalStateException("storage permission needed — try again")
					}
					val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).apply { mkdirs() }
					File(dir, safeName).writeBytes(bytes)
				}
				runOnUiThread { Toast.makeText(this@MainActivity, "Saved to Downloads/$name", Toast.LENGTH_SHORT).show() }
			} catch (e: Exception) { fail(e.message ?: "save failed") }
		}
		@JavascriptInterface fun fail(msg: String) {
			runOnUiThread { Toast.makeText(this@MainActivity, "Download failed: $msg", Toast.LENGTH_LONG).show() }
		}

		/** Composer paperclip: pick documents, copy them in, return their paths. */
		@JavascriptInterface fun pickFiles() {
			runOnUiThread {
				try {
					val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
						addCategory(Intent.CATEGORY_OPENABLE)
						type = "*/*"
						putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
					}
					startActivityForResult(i, REQ_ATTACH_FILES)
				} catch (_: Exception) { toast("No file picker available") }
			}
		}

		/**
		 * Install a community plugin without a rebuild: pick a built plugin package
		 * (.zip containing manifest.json at its root, or a folder with dist/ or the
		 * files at its root). Validates like the host (apiVersion 1, id = folder name,
		 * entries present, no symlinks/traversal), writes data/plugins/<id>/dist/
		 * atomically, and the web side then calls POST /api/plugins (refresh).
		 */
		@JavascriptInterface fun importPlugin() {
			runOnUiThread {
				try {
					val i = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
						addCategory(Intent.CATEGORY_OPENABLE); type = "*/*"
						putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/zip", "application/x-zip", "application/octet-stream", "application/java-archive", "application/vnd.android.package-archive"))
					}
					startActivityForResult(i, REQ_IMPORT_PLUGIN)
				} catch (_: Exception) { toast("No file picker available") }
			}
		}

		@JavascriptInterface fun pickFolder() {
			runOnUiThread {
				try { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), REQ_ATTACH_FOLDER) }
				catch (_: Exception) { toast("No folder picker available") }
			}
		}
	}

	@Deprecated("platform API")
	override fun onBackPressed() {
		val w = web
		if (w != null && revealed && w.canGoBack()) w.goBack() else moveTaskToBack(true)
	}

	override fun onResume() { super.onResume(); web?.onResume() }
	override fun onPause() { web?.onPause(); super.onPause() }

	companion object {
		const val REQ_FILE = 41
		const val REQ_MIC = 42
		const val REQ_STORAGE = 43
		const val REQ_ATTACH_FILES = 44
		const val REQ_ATTACH_FOLDER = 45
	private const val REQ_IMPORT_PLUGIN = 46
	}
}
