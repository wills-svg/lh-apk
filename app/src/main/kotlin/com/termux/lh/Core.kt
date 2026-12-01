package com.termux.lh

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.Job
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

// ── Model ───────────────────────────────────────────────────────────────

const val KIND_OPENAI = "openai"
const val KIND_FREEPI = "freepi"
const val KIND_ZEN = "zen"

data class ModelInfo(
	val provider: String,
	val id: String,
	val name: String,
	val context: Int = 0,
	val tag: String? = null,
) {
	val key get() = "$provider/$id"
	fun json(): JSONObject = JSONObject().put("id", id).put("name", name).put("context", context).apply { tag?.let { put("tag", it) } }
	companion object {
		fun of(provider: String, o: JSONObject) = ModelInfo(provider, o.optString("id"), o.optString("name").ifBlank { o.optString("id") },
			o.optInt("context"), o.optString("tag").ifBlank { null })
	}
}

data class ModelRef(val provider: String, val id: String) {
	fun json(): JSONObject = JSONObject().put("provider", provider).put("id", id)
	companion object {
		fun of(o: JSONObject?): ModelRef? {
			val p = o?.optString("provider").orEmpty(); val i = o?.optString("id").orEmpty()
			return if (p.isBlank() || i.isBlank()) null else ModelRef(p, i)
		}
	}
}

data class Provider(
	val id: String,
	val name: String,
	val kind: String,
	val baseUrl: String,
	val apiKey: String = "",
	val enabled: Boolean = true,
	val models: List<ModelInfo> = emptyList(),
	val builtin: Boolean = false,
	val refreshedAt: Long = 0,
	/** Keep only zero-priced `:free` models (numes-style catalogs). */
	val freeOnly: Boolean = false,
) {
	/** True when a request can be authorized right now. */
	val ready get() = enabled && (kind == KIND_ZEN || apiKey.isNotBlank())
	fun json(): JSONObject = JSONObject().put("id", id).put("name", name).put("kind", kind).put("baseUrl", baseUrl)
		.put("apiKey", apiKey).put("enabled", enabled).put("builtin", builtin).put("refreshedAt", refreshedAt).put("freeOnly", freeOnly)
		.put("models", JSONArray().apply { models.forEach { put(it.json()) } })
	companion object {
		fun of(o: JSONObject): Provider {
			val id = o.optString("id")
			val ms = o.optJSONArray("models")
			return Provider(id, o.optString("name").ifBlank { id }, o.optString("kind").ifBlank { KIND_OPENAI },
				o.optString("baseUrl"), o.optString("apiKey"), o.optBoolean("enabled", true),
				if (ms == null) emptyList() else (0 until ms.length()).map { ModelInfo.of(id, ms.getJSONObject(it)) },
				o.optBoolean("builtin"), o.optLong("refreshedAt"), o.optBoolean("freeOnly"))
		}
	}
}

data class Msg(
	val id: String,
	val role: String, // user | assistant
	val text: String,
	val thinking: String = "",
	val error: String? = null,
	val model: String? = null,
	val ts: Long = System.currentTimeMillis(),
	val tokens: Int = 0,
	val ms: Long = 0,
) {
	fun json(): JSONObject = JSONObject().put("id", id).put("role", role).put("text", text).put("thinking", thinking)
		.put("ts", ts).put("tokens", tokens).put("ms", ms).apply { error?.let { put("error", it) }; model?.let { put("model", it) } }
	companion object {
		fun of(o: JSONObject) = Msg(o.optString("id"), o.optString("role"), o.optString("text"), o.optString("thinking"),
			o.optString("error").ifBlank { null }, o.optString("model").ifBlank { null }, o.optLong("ts"), o.optInt("tokens"), o.optLong("ms"))
	}
}

data class ChatMeta(val id: String, val title: String, val updated: Long, val model: String?, val preview: String, val pinned: Boolean = false) {
	fun json(): JSONObject = JSONObject().put("id", id).put("title", title).put("updated", updated).put("preview", preview)
		.put("pinned", pinned).apply { model?.let { put("model", it) } }
	companion object {
		fun of(o: JSONObject) = ChatMeta(o.optString("id"), o.optString("title"), o.optLong("updated"),
			o.optString("model").ifBlank { null }, o.optString("preview"), o.optBoolean("pinned"))
	}
}

fun newId(): String = UUID.randomUUID().toString().replace("-", "").take(16)

// ── Persistence (app-private JSON files) ────────────────────────────────

class Store(ctx: Context) {
	private val root = ctx.filesDir
	private val chatDir = File(root, "chats").apply { mkdirs() }
	val prefs = ctx.getSharedPreferences("lh", Context.MODE_PRIVATE)

	private fun readJson(f: File): String? = try { if (f.exists()) f.readText() else null } catch (_: Exception) { null }
	private fun writeAtomic(f: File, s: String) {
		val tmp = File(f.parentFile, f.name + ".tmp"); tmp.writeText(s); tmp.renameTo(f)
	}

	fun loadProviders(): List<Provider> {
		val saved = readJson(File(root, "providers.json"))?.let { s ->
			try { JSONArray(s).let { a -> (0 until a.length()).map { Provider.of(a.getJSONObject(it)) } } } catch (_: Exception) { null }
		} ?: emptyList()
		// Presets always exist; saved state (keys, toggles, model lists) wins.
		val byId = saved.associateBy { it.id }
		return Presets.all.map { pre -> byId[pre.id]?.copy(kind = pre.kind, freeOnly = pre.freeOnly, builtin = true) ?: pre } +
			saved.filter { s -> Presets.all.none { it.id == s.id } }
	}
	fun saveProviders(list: List<Provider>) = writeAtomic(File(root, "providers.json"), JSONArray().apply { list.forEach { put(it.json()) } }.toString())

	fun loadIndex(): List<ChatMeta> = readJson(File(root, "index.json"))?.let { s ->
		try { JSONArray(s).let { a -> (0 until a.length()).map { ChatMeta.of(a.getJSONObject(it)) } } } catch (_: Exception) { null }
	} ?: emptyList()
	fun saveIndex(list: List<ChatMeta>) = writeAtomic(File(root, "index.json"), JSONArray().apply { list.forEach { put(it.json()) } }.toString())

	fun loadChat(id: String): JSONObject? = readJson(File(chatDir, "$id.json"))?.let { try { JSONObject(it) } catch (_: Exception) { null } }
	fun saveChat(id: String, o: JSONObject) = writeAtomic(File(chatDir, "$id.json"), o.toString())
	fun deleteChat(id: String) { File(chatDir, "$id.json").delete() }
}

object Presets {
	private fun ms(p: String, vararg rows: Pair<String, String>) = rows.map { ModelInfo(p, it.first, it.second) }
	val all = listOf(
		Provider("free-pi", "free-pi", KIND_FREEPI, "https://api.freepi.ai/v1", builtin = true),
		Provider("free-pi-2", "free-pi · account 2", KIND_FREEPI, "https://api.freepi.ai/v1", builtin = true),
		Provider("tokenmax", "TokenMax", KIND_OPENAI, "https://api.tknmax.com/v1", builtin = true, models = ms("tokenmax",
			"deepseek-v4.1-flash" to "DeepSeek V4.1 Flash", "deepseek-v4.1-flash-uncensored" to "DeepSeek V4.1 Flash Uncensored",
			"glm-5-3-flash" to "GLM 5.3 Flash", "glm-5-3-flash-uncensored-fp8" to "GLM 5.3 Flash Uncensored", "glm-5.2-5" to "GLM 5.2",
			"qwen-3.8-27b-uncensored" to "Qwen 3.8 27B Uncensored", "qwen3" to "Qwen3", "qwen3-6-27b-200k-fp4" to "Qwen3.6 27B",
			"qwen3-5-35b-a3b-bf16" to "Qwen3.5 35B A3B", "llama-3-1-8b-round38-bf16" to "Llama 3.1 8B")),
		Provider("fasfas", "fasfas", KIND_OPENAI, "https://ai.coffeevps.com/v1", builtin = true, models = ms("fasfas",
			"deepseek-v4.1-flash-1017" to "DeepSeek V4.1 Flash", "glm-5.3-flash" to "GLM 5.3 Flash", "glm-5.3" to "GLM 5.3",
			"glm-5.2" to "GLM 5.2", "hy4-flash" to "Hy4 Flash", "mimo-v2.6-flash" to "MiMo V2.6 Flash",
			"qwen-3.8-27b-uncensored" to "Qwen 3.8 27B Uncensored", "qwen-3.8-flash-next-uncensored" to "Qwen 3.8 Flash Next Uncensored")),
		Provider("numes", "Numes · free", KIND_OPENAI, "https://api.numes.ai/api/v1", builtin = true, freeOnly = true, models = ms("numes",
			"deepseek/deepseek-v4.1-flash:free" to "DeepSeek V4.1 Flash")),
		Provider("zen", "Zen · Termux bridge", KIND_ZEN, "http://127.0.0.1:8897/v1", builtin = true, enabled = false),
	)
}

// ── HTTP ────────────────────────────────────────────────────────────────

class HttpError(val code: Int, message: String) : Exception(message)

object Http {
	fun open(url: String, method: String, headers: Map<String, String>, readTimeoutMs: Int): HttpURLConnection =
		(URL(url).openConnection() as HttpURLConnection).apply {
			requestMethod = method
			connectTimeout = 10_000
			readTimeout = readTimeoutMs
			useCaches = false
			headers.forEach { (k, v) -> setRequestProperty(k, v) }
		}

	fun errorText(code: Int, body: String): String {
		val o = try { JSONObject(body) } catch (_: Exception) { null }
		val e = o?.opt("error")
		val m = when (e) {
			is JSONObject -> e.optString("message").ifBlank { e.optString("code") }
			is String -> e
			else -> o?.optString("message").orEmpty().ifBlank { o?.optString("detail").orEmpty() }
		}
		return "HTTP $code" + if (m.isNotBlank()) " · ${m.take(240)}" else if (body.isNotBlank()) " · ${body.take(160)}" else ""
	}

	suspend fun json(method: String, url: String, headers: Map<String, String> = emptyMap(), body: JSONObject? = null): JSONObject =
		withContext(Dispatchers.IO) {
			val c = open(url, method, headers + ("accept" to "application/json"), 30_000)
			try {
				if (body != null) {
					c.doOutput = true; c.setRequestProperty("content-type", "application/json")
					c.outputStream.use { it.write(body.toString().toByteArray()) }
				}
				val code = c.responseCode
				val text = (if (code >= 400) c.errorStream else c.inputStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
				if (code >= 400) throw HttpError(code, errorText(code, text))
				if (code == 204 || text.isBlank()) JSONObject() else JSONObject(text)
			} finally { c.disconnect() }
		}
}

// ── Chat completions (OpenAI-compatible SSE) ────────────────────────────

sealed class Ev {
	data class Text(val s: String) : Ev()
	data class Think(val s: String) : Ev()
	data class Usage(val completion: Int) : Ev()
}

object Engine {
	fun headers(p: Provider): Map<String, String> {
		val h = mutableMapOf<String, String>()
		if (p.apiKey.isNotBlank()) h["authorization"] = "Bearer ${p.apiKey}"
		if (p.kind == KIND_FREEPI) { h["x-client-version"] = FreePi.CLIENT_VERSION; h["x-ad-context"] = "none" }
		return h
	}

	fun stream(p: Provider, model: String, messages: JSONArray, effort: String?): Flow<Ev> = flow {
		if (p.kind == KIND_FREEPI) FreePi.keepAlive(p)
		var useEffort = effort != null && effort != "off"
		var attempt = 0
		while (true) {
			attempt++
			val body = JSONObject().put("model", model).put("stream", true).put("messages", messages)
				.put("stream_options", JSONObject().put("include_usage", true))
			if (useEffort) body.put("reasoning_effort", effort)
			val c = Http.open(p.baseUrl.trimEnd('/') + "/chat/completions", "POST",
				headers(p) + mapOf("content-type" to "application/json", "accept" to "text/event-stream"), 180_000)
			// Stop must be instant: cancelling the collector tears the socket down.
			val job = currentCoroutineContext()[Job]
			val handle = job?.invokeOnCompletion { try { c.disconnect() } catch (_: Exception) {} }
			try {
				c.doOutput = true
				c.outputStream.use { it.write(body.toString().toByteArray()) }
				val code = c.responseCode
				if (code >= 400) {
					val err = c.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
					// Some endpoints reject reasoning_effort; free-pi pauses until an ad is reported.
					if (attempt == 1 && useEffort && code == 400 && err.contains("reason", true)) { useEffort = false; continue }
					if (attempt <= 2 && p.kind == KIND_FREEPI && code == 403 && err.contains("ads", true)) { FreePi.keepAlive(p, force = true); continue }
					throw HttpError(code, Http.errorText(code, err))
				}
				c.inputStream.bufferedReader().use { r ->
					while (true) {
						val line = r.readLine() ?: break
						if (!line.startsWith("data:")) continue
						val payload = line.substring(5).trim()
						if (payload == "[DONE]") break
						val o = try { JSONObject(payload) } catch (_: Exception) { continue }
						o.optJSONObject("error")?.let { throw HttpError(0, it.optString("message").ifBlank { "stream error" }) }
						o.optJSONObject("usage")?.let { u -> u.optInt("completion_tokens").takeIf { it > 0 }?.let { emit(Ev.Usage(it)) } }
						val d = o.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("delta") ?: continue
						val think = d.optString("reasoning_content").takeIf { d.has("reasoning_content") && !d.isNull("reasoning_content") }
							?: d.optString("reasoning").takeIf { d.has("reasoning") && !d.isNull("reasoning") }
						if (!think.isNullOrEmpty()) emit(Ev.Think(think))
						if (d.has("content") && !d.isNull("content")) d.optString("content").takeIf { it.isNotEmpty() }?.let { emit(Ev.Text(it)) }
					}
				}
				return@flow
			} finally {
				handle?.dispose()
				c.disconnect()
			}
		}
	}.flowOn(Dispatchers.IO)

	/** Live model list for a provider. */
	suspend fun fetchModels(p: Provider): List<ModelInfo> {
		if (p.kind == KIND_FREEPI) return FreePi.catalog(p.id)
		val j = Http.json("GET", p.baseUrl.trimEnd('/') + "/models", headers(p))
		val a = j.optJSONArray("data") ?: return emptyList()
		return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.filter { m -> !p.freeOnly || isFree(m) }.map { m ->
			val id = m.optString("id")
			ModelInfo(p.id, id, m.optString("label").ifBlank { m.optString("name") }.ifBlank { prettify(id) },
				m.optInt("max_model_len", m.optInt("context_length")), if (id.endsWith("-free") || id.endsWith(":free")) "free" else null)
		}.let { list -> if (p.freeOnly) list.map { it.copy(name = it.name.replace(Regex("\\s*\\(free\\)\\s*$", RegexOption.IGNORE_CASE), "")) } else list }
	}

	/** Same rule as numes-sync.sh: explicit `:free` suffix AND exact-zero prompt/completion pricing. */
	private fun isFree(m: JSONObject): Boolean {
		if (!m.optString("id").endsWith(":free")) return false
		val pr = m.optJSONObject("pricing") ?: return true
		fun zero(k: String) = (pr.optString(k).ifBlank { "0" }.toDoubleOrNull() ?: 1.0) == 0.0
		return zero("prompt") && zero("completion")
	}

	fun prettify(id: String) = id.removeSuffix("-free").split('-', '_').joinToString(" ") { w ->
		if (w.any { it.isDigit() } || w.length <= 3) w.uppercase().takeIf { w.length <= 3 && w.none { it.isDigit() } } ?: w
		else w.replaceFirstChar { it.uppercase() }
	}
}

// ── free-pi: catalog, device-code sign-in, ad keepalive ─────────────────

object FreePi {
	const val BASE = "https://api.freepi.ai"
	const val CLIENT_VERSION = "0.6.28"
	private const val CONSENT_VERSION = "4"
	private const val AD_KEEP_MS = 120_000L
	private val lastAd = HashMap<String, Long>()

	suspend fun catalog(providerId: String): List<ModelInfo> {
		val j = Http.json("GET", "$BASE/client-version", mapOf("x-client-version" to CLIENT_VERSION))
		val a = j.optJSONArray("models") ?: return emptyList()
		return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
			.filter { it.optString("section") != "defense" }
			.sortedWith(compareBy({ !it.optBoolean("free") }, { it.optDouble("usage_x", 0.0) }))
			.map { m ->
				val id = m.optString("id")
				val usage = m.optDouble("usage_x", 0.0)
				ModelInfo(providerId, id, m.optString("name").ifBlank { m.optString("label") }.ifBlank { Engine.prettify(id) }, 200_000,
					if (m.optBoolean("free")) "free" else if (usage > 0) "${if (usage % 1.0 == 0.0) usage.toInt() else usage}×" else null)
			}
	}

	/** The backend pauses free completions unless the client reports ad impressions (as the TUI does). */
	suspend fun keepAlive(p: Provider, force: Boolean = false) {
		val now = System.currentTimeMillis()
		if (!force && now - (lastAd[p.id] ?: 0L) < AD_KEEP_MS) return
		try {
			val auth = mapOf("authorization" to "Bearer ${p.apiKey}", "x-client-version" to CLIENT_VERSION)
			val ad = Http.json("GET", "$BASE/ads/next?slot=inline", auth)
			val adId = ad.optString("ad_id"); val click = ad.optString("click_token")
			if (adId.isBlank() || click.isBlank()) return
			val imp = ad.optString("imp_url")
			val gravity = ad.optString("source") == "gravity" && imp.startsWith("https://")
			if (gravity) try { Http.json("GET", imp) } catch (_: Exception) {}
			val body = JSONObject().put("ad_id", adId).put("click_token", click)
			if (gravity) body.put("imp_fired", true)
			Http.json("POST", "$BASE/ads/impression", auth, body)
			lastAd[p.id] = now
		} catch (_: Exception) { }
	}

	data class Login(val sessionId: String, val pollSecret: String, val pollJwt: String, val url: String, val code: String, val interval: Int, val expiresIn: Int)

	suspend fun startLogin(): Login {
		val j = Http.json("POST", "$BASE/auth/connect/start", mapOf("x-client-version" to CLIENT_VERSION),
			JSONObject().put("consent_version", CONSENT_VERSION).put("client", JSONObject().put("os", "linux").put("cli_version", CLIENT_VERSION)))
		return Login(j.optString("session_id"), j.optString("poll_secret"), j.optString("token"), j.optString("connect_url"),
			j.optString("confirm_code"), maxOf(2, j.optInt("interval", 3)), j.optInt("expires_in", 900))
	}

	/** One poll: token when approved, null while pending; throws on denial/expiry. */
	suspend fun poll(l: Login): String? = withContext(Dispatchers.IO) {
		val h = mutableMapOf("x-client-version" to CLIENT_VERSION, "content-type" to "application/json", "accept" to "application/json")
		if (l.pollJwt.isNotBlank()) h["authorization"] = "Bearer ${l.pollJwt}"
		val c = Http.open("$BASE/auth/connect/poll", "POST", h, 30_000)
		try {
			c.doOutput = true
			c.outputStream.use { it.write(JSONObject().put("session_id", l.sessionId).put("poll_secret", l.pollSecret).toString().toByteArray()) }
			val code = c.responseCode
			val text = (if (code >= 400) c.errorStream else c.inputStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
			val o = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
			if (code >= 400) {
				if (o.optString("code") == "denied") throw HttpError(code, "Sign-in was denied")
				if (code == 410 || o.optString("code") == "expired") throw HttpError(code, "Sign-in link expired")
				return@withContext null
			}
			o.optString("token").ifBlank { null }
		} finally { c.disconnect() }
	}

	/** JWT `exp` in ms, or 0. */
	fun expiry(token: String): Long = try {
		val part = token.split('.')[1]
		JSONObject(String(Base64.decode(part, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))).optLong("exp") * 1000
	} catch (_: Exception) { 0L }
}
