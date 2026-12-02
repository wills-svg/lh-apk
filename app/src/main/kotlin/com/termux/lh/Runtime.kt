package com.termux.lh

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.ZipInputStream

/** Process-wide server state; the activity observes it, the service drives it. */
object Server {
	enum class Phase { IDLE, UNPACKING, STARTING, READY, FAILED, STOPPED }

	@Volatile var phase = Phase.IDLE; private set
	@Volatile var progress = 0f; private set
	@Volatile var port = 0; private set
	@Volatile var error: String? = null; private set

	private val main = Handler(Looper.getMainLooper())
	private val listeners = CopyOnWriteArrayList<() -> Unit>()
	private val tail = ArrayDeque<String>()

	fun observe(l: () -> Unit) { listeners += l; main.post(l) }
	fun unobserve(l: () -> Unit) { listeners -= l }
	private fun emit() { main.post { listeners.forEach { it() } } }

	fun set(p: Phase, prog: Float = progress, err: String? = null) {
		phase = p; progress = prog; error = err; emit()
	}
	fun setPort(p: Int) { port = p }

	@Synchronized fun log(line: String) {
		tail.addLast(line)
		while (tail.size > 200) tail.removeFirst()
	}
	@Synchronized fun logTail(n: Int = 60): String = tail.toList().takeLast(n).joinToString("\n")
}

/** Unpacks the bundled runtime (Node + bionic libs + LearnHarness standalone). */
object Installer {
	fun root(ctx: Context) = File(ctx.filesDir, "runtime")

	private class Counting(inp: InputStream) : FilterInputStream(inp) {
		var count = 0L
		override fun read(): Int = super.read().also { if (it >= 0) count++ }
		override fun read(b: ByteArray, off: Int, len: Int): Int = super.read(b, off, len).also { if (it > 0) count += it }
	}

	fun bundledVersion(ctx: Context): String =
		ctx.assets.open("runtime.version").bufferedReader().use { it.readText().trim() }

	fun isCurrent(ctx: Context): Boolean {
		val r = root(ctx)
		val v = File(r, "VERSION")
		return v.exists() && v.readText().trim() == bundledVersion(ctx) && File(r, "bin/node").canExecute()
	}

	/** Extract into runtime.tmp, then swap atomically. Data (chats, keys) lives elsewhere. */
	fun install(ctx: Context, onProgress: (Float) -> Unit) {
		val want = bundledVersion(ctx)
		// Preserve credentials from older builds before replacing runtime/.
		val auth = File(ctx.filesDir, "data/auth.json")
		val oldAuth = File(root(ctx), "app/auth.json")
		if (!auth.exists() && oldAuth.isFile) {
			auth.parentFile?.mkdirs()
			oldAuth.copyTo(auth)
			auth.setReadable(false, false); auth.setReadable(true, true)
			auth.setWritable(false, false); auth.setWritable(true, true)
		}
		val tmp = File(ctx.filesDir, "runtime.tmp")
		tmp.deleteRecursively(); tmp.mkdirs()
		val canonTmp = tmp.canonicalPath + File.separator
		val total = try { ctx.assets.openFd("runtime.zip").use { it.length } } catch (_: Exception) { -1L }
		val counting = Counting(ctx.assets.open("runtime.zip", android.content.res.AssetManager.ACCESS_STREAMING))
		val buf = ByteArray(1 shl 16)
		var lastPct = -1
		ZipInputStream(BufferedInputStream(counting, 1 shl 16)).use { zip ->
			while (true) {
				val e = zip.nextEntry ?: break
				val out = File(tmp, e.name)
				if (!out.canonicalPath.startsWith(canonTmp)) throw SecurityException("bad entry ${e.name}")
				if (e.isDirectory) { out.mkdirs(); continue }
				out.parentFile?.mkdirs()
				FileOutputStream(out).use { fo ->
					while (true) { val n = zip.read(buf); if (n < 0) break; fo.write(buf, 0, n) }
				}
				if (total > 0) {
					val pct = (counting.count * 100 / total).toInt()
					if (pct != lastPct) { lastPct = pct; onProgress(pct / 100f) }
				}
			}
		}
		File(tmp, "bin/node").setExecutable(true, false)
		File(tmp, "VERSION").writeText(want)
		val r = root(ctx)
		r.deleteRecursively()
		if (!tmp.renameTo(r)) throw IllegalStateException("could not move runtime into place")
		onProgress(1f)
	}
}

/** Runs `node server.js` with an environment that never touches Termux. */
class NodeProcess(private val ctx: Context) {
	@Volatile private var proc: Process? = null
	@Volatile var stopping = false

	fun pickPort(): Int {
		for (p in intArrayOf(3777, 3778, 3779)) {
			try { ServerSocket(p, 1, InetAddress.getByName("127.0.0.1")).close(); return p } catch (_: Exception) {}
		}
		return ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
	}

	fun start(port: Int): Process {
		val rt = Installer.root(ctx)
		val home = File(ctx.filesDir, "home").apply { mkdirs() }
		val data = File(ctx.filesDir, "data").apply { mkdirs() }
		val logFile = File(ctx.filesDir, "server.log")
		if (logFile.length() > 1_000_000) logFile.delete()
		val pb = ProcessBuilder(File(rt, "bin/node").absolutePath, "server.js")
			.directory(File(rt, "app"))
			.redirectErrorStream(true)
		pb.environment().apply {
			put("LD_LIBRARY_PATH", File(rt, "lib").absolutePath)
			put("HOME", home.absolutePath)
			put("TMPDIR", ctx.cacheDir.absolutePath)
			put("LH_DATA_DIR", data.absolutePath)
			put("LH_AUTH_FILE", File(data, "auth.json").absolutePath)
			// The bundle bakes the build-time repo path; assets (core-plugins,
			// prompts) live inside the unpacked app dir instead.
			put("LH_ROOT", File(rt, "app").absolutePath)
			put("PORT", port.toString())
			put("HOSTNAME", "127.0.0.1")
			put("NODE_ENV", "production")
			put("NEXT_TELEMETRY_DISABLED", "1")
			put("NODE_OPTIONS", "--max-old-space-size=768")
			put("PATH", File(rt, "bin").absolutePath + ":/system/bin")
			// TLS configuration must exist BEFORE Node initializes OpenSSL.
			// A JS preload is too late for OPENSSL_CONF / NODE_EXTRA_CA_CERTS.
			put("OPENSSL_CONF", File(rt, "etc/openssl.cnf").absolutePath)
			put("SSL_CERT_FILE", File(rt, "etc/cert.pem").absolutePath)
			put("NODE_EXTRA_CA_CERTS", File(rt, "etc/cert.pem").absolutePath)
			// Where to find the in-app render engine (the system WebView acting
			// as LearnHarness's demo verifier). Written by MainActivity once the
			// loopback port is bound; absent means demos cannot be verified.
			put("LH_RENDER_URL_FILE", File(ctx.filesDir, "render.url").absolutePath)
		}
		val p = pb.start()
		proc = p
		Thread({
			try {
				FileOutputStream(logFile, true).bufferedWriter().use { w ->
					p.inputStream.bufferedReader().forEachLine { line ->
						Server.log(line); w.write(line); w.newLine(); w.flush()
					}
				}
			} catch (_: Exception) {}
		}, "node-log").apply { isDaemon = true }.start()
		return p
	}

	/** Polls until the API answers (Next boots in a few seconds on a phone). */
	fun awaitReady(port: Int, p: Process, timeoutMs: Long = 120_000): Boolean {
		val deadline = System.currentTimeMillis() + timeoutMs
		while (System.currentTimeMillis() < deadline && !stopping) {
			if (!p.isAliveCompat()) return false
			try {
				// Warm the actual setup dependencies before revealing the WebView.
				// Settings alone can succeed while models/plugins still fail.
				var ready = true
				for (route in arrayOf("settings", "models", "plugins")) {
					val c = URL("http://127.0.0.1:$port/api/$route").openConnection() as HttpURLConnection
					c.connectTimeout = 1500; c.readTimeout = 10000
					try {
						if (c.responseCode != 200) { ready = false; break }
						c.inputStream.use { input ->
							val buffer = ByteArray(8192)
							while (input.read(buffer) >= 0) { /* drain response */ }
						}
					} finally { c.disconnect() }
				}
				if (ready) return true
			} catch (_: Exception) {}
			Thread.sleep(400)
		}
		return false
	}

	fun stop() {
		stopping = true
		proc?.let { p ->
			p.destroy()
			try { Thread.sleep(300) } catch (_: Exception) {}
			if (p.isAliveCompat() && android.os.Build.VERSION.SDK_INT >= 26) try { p.destroyForcibly() } catch (_: Exception) {}
		}
		proc = null
	}
}

fun Process.isAliveCompat(): Boolean = try { exitValue(); false } catch (_: IllegalThreadStateException) { true }
