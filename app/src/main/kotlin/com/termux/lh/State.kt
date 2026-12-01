package com.termux.lh

import android.content.Context
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

sealed class Screen {
	data object Chats : Screen()
	data object Chat : Screen()
	data object Settings : Screen()
	data class EditProvider(val id: String?) : Screen()
}

val EFFORTS = listOf("off", "low", "medium", "high")

class AppState(private val ctx: Context, val scope: CoroutineScope) {
	val store = Store(ctx)

	var screen by mutableStateOf<Screen>(Screen.Chats)
	var providers by mutableStateOf(store.loadProviders())
	var index by mutableStateOf(store.loadIndex())
	var session by mutableStateOf<ChatSession?>(null)
	var message by mutableStateOf<String?>(null)

	/** provider id → in-flight model refresh */
	val refreshing = mutableStateMapOf<String, Boolean>()
	/** provider id → last refresh error */
	val refreshErrors = mutableStateMapOf<String, String>()

	var defaultModel by mutableStateOf(ModelRef.of(store.prefs.getString("defaultModel", null)?.let { try { JSONObject(it) } catch (_: Exception) { null } }))
		private set
	var effort by mutableStateOf(store.prefs.getString("effort", "medium")!!)
		private set
	var tutorMode by mutableStateOf(store.prefs.getBoolean("tutor", true))
		private set

	val tutorPrompt: String by lazy { try { ctx.assets.open("tutor.md").bufferedReader().use { it.readText() } } catch (_: Exception) { "" } }

	init {
		// Catalogs change upstream — pull fresh lists on every start.
		refreshAll()
	}

	fun toast(s: String) { message = s }

	// ── models & providers ────────────────────────────────────────────

	val usableModels: List<ModelInfo> get() = providers.filter { it.ready }.flatMap { it.models }

	fun provider(id: String?) = providers.firstOrNull { it.id == id }
	fun model(ref: ModelRef?): ModelInfo? = ref?.let { r -> provider(r.provider)?.models?.firstOrNull { it.id == r.id } }

	/** The model new chats start with: saved default if still offered, else the first usable one. */
	fun effectiveDefault(): ModelRef? {
		val d = defaultModel
		if (d != null && model(d) != null && provider(d.provider)?.ready == true) return d
		return usableModels.firstOrNull()?.let { ModelRef(it.provider, it.id) }
	}

	fun updateDefault(ref: ModelRef) {
		defaultModel = ref
		store.prefs.edit().putString("defaultModel", ref.json().toString()).apply()
	}
	fun updateEffort(e: String) { effort = e; store.prefs.edit().putString("effort", e).apply() }
	fun updateTutor(on: Boolean) { tutorMode = on; store.prefs.edit().putBoolean("tutor", on).apply() }

	private fun commitProviders(list: List<Provider>) { providers = list; store.saveProviders(list) }

	/** Refresh every provider we can list (enabled + keyed, or a public catalog). */
	fun refreshAll() {
		for (p in providers) if (p.enabled && (p.ready || p.kind == KIND_FREEPI)) refresh(p.id)
	}

	fun refresh(id: String) {
		if (refreshing[id] == true) return
		val p = provider(id) ?: return
		refreshing[id] = true
		scope.launch {
			try {
				val fresh = Engine.fetchModels(p)
				if (fresh.isEmpty()) throw IllegalStateException("No models returned")
				commitProviders(providers.map { if (it.id == id) it.copy(models = fresh, refreshedAt = System.currentTimeMillis()) else it })
				refreshErrors.remove(id)
			} catch (e: CancellationException) { throw e }
			catch (e: Exception) { refreshErrors[id] = e.message ?: "Refresh failed" }
			finally { refreshing.remove(id) }
		}
	}

	fun saveProvider(p: Provider) {
		val old = provider(p.id)
		commitProviders(if (old == null) providers + p else providers.map { if (it.id == p.id) p else it })
		if (p.enabled && (p.ready || p.kind == KIND_FREEPI)) refresh(p.id)
	}

	fun deleteProvider(id: String) {
		if (provider(id)?.builtin == true) return
		commitProviders(providers.filterNot { it.id == id })
	}

	/**
	 * Import credentials. Accepts:
	 *  {"providers":[{"id":"tokenmax","apiKey":"…"}]}, {"tokenmax":"…"},
	 *  or pi's auth.json shape {"free-pi":{"access":"…"}}.
	 */
	fun importKeys(raw: String): Int {
		val keys = HashMap<String, Pair<String, String?>>() // id → key, baseUrl
		fun take(id: String, v: Any?) {
			when (v) {
				is String -> if (v.isNotBlank()) keys[id] = v.trim() to null
				is JSONObject -> {
					val k = v.optString("apiKey").ifBlank { v.optString("access") }.ifBlank { v.optString("key") }
					if (k.isNotBlank()) keys[id] = k.trim() to v.optString("baseUrl").ifBlank { null }
				}
			}
		}
		val text = raw.trim()
		try {
			if (text.startsWith("[")) {
				val a = JSONArray(text); for (i in 0 until a.length()) a.optJSONObject(i)?.let { take(it.optString("id"), it) }
			} else {
				val o = JSONObject(text)
				val arr = o.optJSONArray("providers")
				if (arr != null) for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { take(it.optString("id"), it) }
				else o.keys().forEach { take(it, o.opt(it)) }
			}
		} catch (_: Exception) { return -1 }
		var n = 0
		val updated = providers.map { p ->
			val (k, url) = keys[p.id] ?: return@map p
			n++; p.copy(apiKey = k, baseUrl = url ?: p.baseUrl, enabled = true)
		}
		commitProviders(updated)
		refreshAll()
		return n
	}

	// ── chats ─────────────────────────────────────────────────────────

	fun open(id: String?) {
		session?.dispose()
		session = ChatSession(this, id)
		screen = Screen.Chat
	}

	fun back() {
		when (screen) {
			Screen.Chat -> { session?.dispose(); session = null; screen = Screen.Chats }
			Screen.Settings -> screen = Screen.Chats
			is Screen.EditProvider -> screen = Screen.Settings
			Screen.Chats -> {}
		}
	}

	fun upsertMeta(m: ChatMeta) {
		val pinned = index.firstOrNull { it.id == m.id }?.pinned ?: m.pinned
		index = (listOf(m.copy(pinned = pinned)) + index.filterNot { it.id == m.id })
		store.saveIndex(index)
	}

	fun deleteChat(id: String) {
		index = index.filterNot { it.id == id }
		store.saveIndex(index); store.deleteChat(id)
	}

	fun renameChat(id: String, title: String) {
		index = index.map { if (it.id == id) it.copy(title = title) else it }
		store.saveIndex(index)
		store.loadChat(id)?.let { store.saveChat(id, it.put("title", title)) }
		session?.let { if (it.id == id) it.title = title }
	}

	fun togglePin(id: String) {
		index = index.map { if (it.id == id) it.copy(pinned = !it.pinned) else it }
		store.saveIndex(index)
	}
}

class ChatSession(private val app: AppState, existing: String?) {
	val id: String = existing ?: newId()
	var title by mutableStateOf("New chat")
	val messages = mutableStateListOf<Msg>()
	var model by mutableStateOf<ModelRef?>(null)
	var effort by mutableStateOf(app.effort)
	var tutor by mutableStateOf(app.tutorMode)

	var running by mutableStateOf(false)
	var liveText by mutableStateOf("")
	var liveThink by mutableStateOf("")
	var liveStarted by mutableStateOf(0L)
	private var job: Job? = null
	private var created = System.currentTimeMillis()

	init {
		val o = if (existing != null) app.store.loadChat(existing) else null
		if (o != null) {
			title = o.optString("title").ifBlank { "Chat" }
			created = o.optLong("created", created)
			model = ModelRef.of(o.optJSONObject("model"))
			effort = o.optString("effort").ifBlank { app.effort }
			tutor = o.optBoolean("tutor", app.tutorMode)
			o.optJSONArray("messages")?.let { a -> for (i in 0 until a.length()) messages += Msg.of(a.getJSONObject(i)) }
		}
		if (model == null || app.model(model) == null) model = model?.takeIf { app.model(it) != null } ?: app.effectiveDefault()
	}

	fun dispose() { /* generation keeps running in app scope and saves itself */ }

	private fun save() {
		if (messages.isEmpty()) return
		val o = JSONObject().put("id", id).put("title", title).put("created", created).put("effort", effort).put("tutor", tutor)
			.put("messages", JSONArray().apply { messages.forEach { put(it.json()) } })
		model?.let { o.put("model", it.json()) }
		app.store.saveChat(id, o)
		val last = messages.lastOrNull { it.text.isNotBlank() }
		app.upsertMeta(ChatMeta(id, title, System.currentTimeMillis(), model?.let { app.model(it)?.name ?: it.id },
			last?.text?.replace('\n', ' ')?.take(120).orEmpty()))
	}

	fun choose(ref: ModelRef) { model = ref; app.updateDefault(ref); save() }
	fun chooseEffort(e: String) { effort = e; app.updateEffort(e); save() }
	fun toggleTutor() { tutor = !tutor; save() }

	fun send(text: String) {
		val t = text.trim()
		if (t.isEmpty() || running) return
		if (messages.isEmpty()) title = t.lineSequence().first().take(48)
		messages += Msg(newId(), "user", t)
		save()
		generate()
	}

	fun regenerate() {
		if (running) return
		while (messages.lastOrNull()?.role == "assistant") messages.removeAt(messages.lastIndex)
		if (messages.isNotEmpty()) generate()
	}

	fun editLast(): String? {
		if (running) return null
		val i = messages.indexOfLast { it.role == "user" }
		if (i < 0) return null
		val text = messages[i].text
		while (messages.size > i) messages.removeAt(messages.lastIndex)
		save()
		return text
	}

	fun deleteMessage(m: Msg) { if (!running) { messages.remove(m); save() } }

	fun stop() { job?.cancel() }

	private fun generate() {
		val ref = model ?: app.effectiveDefault()
		val p = app.provider(ref?.provider)
		if (ref == null || p == null || !p.ready) {
			app.toast(if (ref == null) "No models yet — add a key in Settings" else "${p?.name ?: ref.provider} isn't set up — open Settings")
			return
		}
		model = ref
		val wire = JSONArray()
		if (tutor && app.tutorPrompt.isNotBlank()) wire.put(JSONObject().put("role", "system").put("content", app.tutorPrompt))
		for (m in messages) if (m.error == null && m.text.isNotBlank()) wire.put(JSONObject().put("role", m.role).put("content", m.text))
		val modelName = app.model(ref)?.name ?: ref.id
		val supportsEffort = effort != "off"

		running = true; liveText = ""; liveThink = ""; liveStarted = System.currentTimeMillis()
		job = app.scope.launch {
			val text = StringBuilder(); val think = StringBuilder()
			var tokens = 0; var err: String? = null; var lastPaint = 0L
			try {
				Engine.stream(p, ref.id, wire, if (supportsEffort) effort else null).collect { ev ->
					when (ev) {
						is Ev.Text -> text.append(ev.s)
						is Ev.Think -> think.append(ev.s)
						is Ev.Usage -> tokens = ev.completion
					}
					// ~25 fps repaint ceiling keeps long streams smooth on slow phones.
					val now = System.currentTimeMillis()
					if (now - lastPaint >= 40) { liveText = text.toString(); liveThink = think.toString(); lastPaint = now }
				}
			} catch (e: CancellationException) {
				if (text.isEmpty() && think.isEmpty()) err = "Stopped"
			} catch (e: Exception) {
				err = e.message ?: e.javaClass.simpleName
			} finally {
				val ms = System.currentTimeMillis() - liveStarted
				messages += Msg(newId(), "assistant", text.toString(), think.toString(),
					err?.takeIf { text.isEmpty() || it != "Stopped" }, modelName,
					tokens = if (tokens > 0) tokens else (text.length + think.length) / 4, ms = ms)
				liveText = ""; liveThink = ""; running = false
				save()
			}
		}
	}
}
