package com.termux.lh

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The phone's demo renderer.
 *
 * LearnHarness verifies every interactive demo before delivering it: load the
 * HTML, collect console errors, page errors and failed requests, then read an
 * optional probe expression. On desktop that runs in the app's own Electron
 * window or a system Chrome — neither exists in an Android APK, so every demo
 * failed with "No render engine available".
 *
 * Android does ship a browser: the system WebView. This serves the same
 * contract over loopback so src/agent/subagents/headless.ts can use it:
 *
 *   POST /render  {"html": "...", "settleMs": 2000, "probe": "expr"}
 *              -> {"consoleErrors":[], "pageErrors":[], "failedRequests":[],
 *                  "probeResult": <any>, "ok": true}
 *
 * Only loopback is bound, and the response is pure JSON — no browser ever
 * reaches the learner from here.
 */
class RenderEngine(private val ctx: Context) {

	companion object {
		private const val MAX_BODY = 4 * 1024 * 1024
		private const val HARD_TIMEOUT_MS = 45_000L
	}

	@Volatile private var server: ServerSocket? = null
	@Volatile private var running = false
	private val main = Handler(Looper.getMainLooper())
	private var port: Int = 0

	/** Bind a loopback port. Returns the base URL, e.g. http://127.0.0.1:43219. */
	fun start(): String? {
		if (running) return baseUrl()
		return try {
			val socket = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
			port = socket.localPort
			server = socket
			running = true
			Thread({ acceptLoop(socket) }, "lh-render").apply { isDaemon = true }.start()
			baseUrl()
		} catch (e: Exception) {
			null
		}
	}

	fun baseUrl(): String? = if (port > 0) "http://127.0.0.1:$port" else null

	fun stop() {
		running = false
		try { server?.close() } catch (_: Exception) {}
		server = null
	}

	private fun acceptLoop(socket: ServerSocket) {
		while (running) {
			val client = try { socket.accept() } catch (_: Exception) { break }
			Thread({ serve(client) }, "lh-render-req").apply { isDaemon = true }.start()
		}
	}

	private fun serve(client: Socket) {
		try {
			client.soTimeout = HARD_TIMEOUT_MS.toInt()
			// Bytes, not chars: Content-Length counts UTF-8 BYTES. Reading it as
			// chars waited for more characters than a non-ASCII page contains
			// (emoji, CJK, accents) and hung until the 45 s timeout.
			val input = BufferedInputStream(client.getInputStream(), 1 shl 16)
			val requestLine = readLine(input) ?: return
			if (!requestLine.contains("/render")) { respond(client, 404, """{"error":"not found"}"""); return }
			var length = 0
			while (true) {
				val line = readLine(input) ?: break
				if (line.isEmpty()) break
				if (line.startsWith("Content-Length:", ignoreCase = true)) {
					length = line.substringAfter(':').trim().toIntOrNull() ?: 0
				}
			}
			if (length <= 0 || length > MAX_BODY) { respond(client, 400, """{"error":"body required"}"""); return }
			val body = ByteArray(length)
			var read = 0
			while (read < length) {
				val n = input.read(body, read, length - read)
				if (n < 0) break
				read += n
			}
			val json = JSONObject(String(body, 0, read, Charsets.UTF_8))
			val result = render(
				json.optString("html"),
				json.optLong("settleMs", 2000L),
				if (json.has("probe")) json.optString("probe") else null,
			)
			respond(client, 200, result.toString())
		} catch (e: Exception) {
			try { respond(client, 500, JSONObject().put("error", e.message ?: "render failed").toString()) } catch (_: Exception) {}
		} finally {
			try { client.close() } catch (_: Exception) {}
		}
	}

	/** One CRLF-terminated header line, decoded as ASCII; null at EOF. */
	private fun readLine(input: InputStream): String? {
		val line = ByteArrayOutputStream(128)
		while (true) {
			val b = input.read()
			if (b < 0) return if (line.size() == 0) null else line.toString("US-ASCII")
			if (b == '\n'.code) break
			if (b != '\r'.code) line.write(b)
			if (line.size() > 16 * 1024) throw IllegalStateException("header too long")
		}
		return line.toString("US-ASCII")
	}

	private fun respond(client: Socket, status: Int, body: String) {
		val bytes = body.toByteArray(Charsets.UTF_8)
		val reason = when (status) { 200 -> "OK"; 400 -> "Bad Request"; 404 -> "Not Found"; else -> "Internal Server Error" }
		val head = "HTTP/1.1 $status $reason\r\n" +
			"Content-Type: application/json; charset=utf-8\r\n" +
			"Content-Length: ${bytes.size}\r\n" +
			"Connection: close\r\n\r\n"
		val out = client.getOutputStream()
		out.write(head.toByteArray(Charsets.US_ASCII))
		out.write(bytes)
		out.flush()
	}

	/**
	 * Load HTML in a real WebView and report the verifier's four channels.
	 * Everything runs on the UI thread; this call blocks the socket thread.
	 */
	private fun render(html: String, settleMs: Long, probe: String?): JSONObject {
		val done = CountDownLatch(1)
		val result = JSONObject()
			.put("consoleErrors", org.json.JSONArray())
			.put("pageErrors", org.json.JSONArray())
			.put("failedRequests", org.json.JSONArray())
			.put("ok", false)
		val consoleErrors = mutableListOf<String>()
		val pageErrors = mutableListOf<String>()
		val failed = mutableListOf<String>()

		main.post {
			var view: WebView? = null
			// Tear the probe view down as soon as the verdict is in. It used to
			// stay attached for the full 45 s, so back-to-back demo checks piled
			// up live WebViews (each a renderer's worth of memory) and slowed
			// the app's own page.
			var disposed = false
			val dispose = Runnable {
				if (!disposed) {
					disposed = true
					try { (view?.parent as? android.view.ViewGroup)?.removeView(view); view?.destroy() } catch (_: Exception) {}
				}
			}
			try {
				view = WebView(ctx)
				// Invisible but ATTACHED: an unattached WebView does not run timers
				// or finish loads reliably, which would make every demo fail.
				view.layoutParams = android.view.ViewGroup.LayoutParams(1, 1)
				view.alpha = 0f
				view.settings.javaScriptEnabled = true
				view.settings.domStorageEnabled = true
				view.settings.allowFileAccess = false
				view.settings.blockNetworkImage = false
				// Report JS problems through the native console channel so a
				// rejected promise is visible to the verifier.
				view.webChromeClient = object : WebChromeClient() {
					override fun onConsoleMessage(message: ConsoleMessage): Boolean {
						if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
							consoleErrors.add("${message.message()} (${message.sourceId()}:${message.lineNumber()})")
						}
						return true
					}
				}
				view.webViewClient = object : WebViewClient() {
					override fun onPageFinished(v: WebView, url: String?) { }
					override fun onReceivedError(v: WebView, request: WebResourceRequest, error: WebResourceError) {
						if (request.isForMainFrame || request.url?.scheme?.startsWith("http") == true) {
							failed.add("${request.url} — ${error.description}")
						}
					}
				}
				// window.onerror / unhandledrejection are not in the console
				// channel on every WebView version; collect them explicitly.
				val prelude = """
					(function(){
					  window.__lhPageErrors = [];
					  window.addEventListener('error', function(e){
					    window.__lhPageErrors.push(String(e.message || e.error || 'error'));
					  });
					  window.addEventListener('unhandledrejection', function(e){
					    window.__lhPageErrors.push('unhandledrejection: ' + String(e.reason && e.reason.message || e.reason));
					  });
					})();
				""".trimIndent()

				view.loadDataWithBaseURL("https://demo.local/", html, "text/html", "utf-8", null)
				val finish = Runnable {
					try {
						val expr = StringBuilder("JSON.stringify({")
						expr.append("errors: window.__lhPageErrors || []")
						if (probe != null) {
							expr.append(", probe: (function(){try{return (").append(probe).append(")}catch(e){return 'PROBE_ERROR: '+e.message}})()")
						}
						expr.append("})")
						view!!.evaluateJavascript(expr.toString()) { raw ->
							try {
								if (raw != null && raw != "null") {
									// evaluateJavascript hands back the JSON ENCODING of the
									// string; decode it properly. Unescaping only \" by hand
									// broke on any \n or \\ and silently dropped the probe.
									val decoded = org.json.JSONArray("[$raw]").getString(0)
									val parsed = JSONObject(decoded)
									val errs = parsed.optJSONArray("errors")
									if (errs != null) for (i in 0 until errs.length()) pageErrors.add(errs.getString(i))
									if (probe != null && parsed.has("probe")) result.put("probeResult", parsed.get("probe"))
								}
							} catch (_: Exception) { /* probe result stays absent */ }
							done.countDown()
							main.post(dispose)
						}
					} catch (_: Exception) {
						done.countDown()
					}
				}
				// Attach before loading so the document is live.
				val host = (ctx as? android.app.Activity)?.window?.decorView as? android.view.ViewGroup
				host?.addView(view)
				main.postDelayed(finish, settleMs.coerceIn(0L, HARD_TIMEOUT_MS))
			} catch (e: Exception) {
				pageErrors.add(e.message ?: "render failed")
				done.countDown()
			}
			// Backstop: a page whose script never yields still gets torn down.
			main.postDelayed(dispose, HARD_TIMEOUT_MS + 1_000)
		}

		if (!done.await(HARD_TIMEOUT_MS, TimeUnit.MILLISECONDS)) pageErrors.add("render timed out")

		for (m in consoleErrors) result.getJSONArray("consoleErrors").put(m)
		for (m in pageErrors) result.getJSONArray("pageErrors").put(m)
		for (m in failed) result.getJSONArray("failedRequests").put(m)
		result.put("ok", result.getJSONArray("consoleErrors").length() == 0 &&
			result.getJSONArray("pageErrors").length() == 0 &&
			result.getJSONArray("failedRequests").length() == 0)
		return result
	}
}
