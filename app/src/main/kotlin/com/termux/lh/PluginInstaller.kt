package com.termux.lh

import android.content.Context
import android.net.Uri
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.util.zip.ZipException
import java.util.zip.ZipInputStream

/**
 * Installs a community plugin from a built package without rebuilding the app.
 *
 * LearnHarness has no install API: a community plugin is simply
 * `<data>/plugins/<id>/dist/` plus a plugin refresh. Termux cannot write the
 * app's private directory, so the APK shell is the seam. Validation mirrors
 * src/core/plugins.ts `parsePluginManifest` and plugin-host.ts `snapshot()` so
 * the host never sees a package it would reject.
 *
 * Layouts accepted: files at the zip root, under a wrapper folder
 * (`pkg/manifest.json`), or under `dist/`.
 */
object PluginInstaller {
	private val ID = Regex("^[a-z0-9][a-z0-9-]*$")
	private const val MAX_FILE_BYTES = 32L * 1024 * 1024

	data class Result(val id: String, val name: String)

	@Throws(Exception::class)
	fun install(ctx: Context, uri: Uri): Result {
		val raw = readZip(ctx, uri)
		val payload = rebase(raw)
		val manifest = JSONObject(String(payload["manifest.json"] ?: throw IllegalStateException("Package has no manifest.json"), Charsets.UTF_8))
		val id = manifest.optString("id")
		if (!ID.matches(id)) throw IllegalStateException("Plugin id must be lowercase-hyphen")
		if (manifest.optInt("apiVersion", -1) != 1) throw IllegalStateException("Unsupported plugin apiVersion (expected 1)")
		for (k in listOf("name", "version", "minAppVersion")) if (manifest.optString(k).isBlank()) throw IllegalStateException("Manifest $k is required")
		for (e in listOf("main", "backend", "styles")) {
			val v = manifest.optString(e, "")
			if (v.isNotEmpty() && payload[v] == null) throw IllegalStateException("Missing plugin entry: $v")
		}
		// Stage beside the target, then swap ONLY dist/ so a crash never leaves
		// a half package. The plugin's own data lives in <id>/data/ (the host's
		// safePluginDataDirectory) — an upgrade must never touch it, or
		// re-importing a plugin would wipe the learner's history.
		val plugins = File(File(ctx.filesDir, "data"), "plugins").apply { mkdirs() }
		val target = File(plugins, id)
		val stage = File(plugins, ".$id.staging")
		val backup = File(plugins, ".$id.dist-backup")
		stage.deleteRecursively(); backup.deleteRecursively()
		val stageDist = File(stage, "dist").apply { mkdirs() }
		for ((name, bytes) in payload) { val f = File(stageDist, name); f.parentFile?.mkdirs(); f.writeBytes(bytes) }
		val dist = File(target, "dist")
		var movedOld = false
		try {
			if (!target.mkdirs() && !target.isDirectory()) throw IllegalStateException("Could not create plugin directory")
			if (dist.exists()) { if (!dist.renameTo(backup)) throw IllegalStateException("Could not replace existing plugin"); movedOld = true }
			if (!stageDist.renameTo(dist)) throw IllegalStateException("Could not write plugin")
		} catch (e: Exception) { if (movedOld) backup.renameTo(dist); throw e }
		backup.deleteRecursively(); stage.deleteRecursively()
		return Result(id, manifest.optString("name", id))
	}

	private fun readZip(ctx: Context, uri: Uri): Map<String, ByteArray> {
		val raw = HashMap<String, ByteArray>()
		var entries = 0
		ctx.contentResolver.openInputStream(uri)?.use { input ->
			try {
				val z = ZipInputStream(input)
				while (true) {
					val e = z.nextEntry ?: break
					val name = e.name
					if (e.isDirectory || name.endsWith("/")) { z.closeEntry(); continue }
					if (!safeEntry(name)) throw IllegalStateException("Unsafe path in package: $name")
					val bytes = z.readBytes()
					if (bytes.size > MAX_FILE_BYTES) throw IllegalStateException("Package file too large: $name")
					raw[name] = bytes; entries++; z.closeEntry()
				}
			} catch (_: ZipException) { throw IllegalStateException("Not a zip package") }
		} ?: throw IllegalStateException("Could not open the package")
		if (entries == 0) throw IllegalStateException("Empty package")
		return raw
	}

	/** Derive one prefix from where manifest.json sits and apply it to every entry. */
	fun rebase(raw: Map<String, ByteArray>): Map<String, ByteArray> {
		val manifestKey = raw.keys.firstOrNull { it == "manifest.json" || it.endsWith("/manifest.json") }
			?: throw IllegalStateException("Package has no manifest.json")
		var prefix = manifestKey.removeSuffix("manifest.json")
		if (prefix.isNotEmpty() && !raw.containsKey(prefix + "main.js") && raw.containsKey("dist/main.js")) prefix = "dist/"
		val out = HashMap<String, ByteArray>()
		for ((name, bytes) in raw) {
			if (!name.startsWith(prefix)) continue
			val rel = name.substring(prefix.length)
			if (rel.isBlank() || rel == "data" || rel.startsWith("data/")) continue
			out[rel] = bytes
		}
		return out
	}

	private fun safeEntry(name: String): Boolean =
		!name.startsWith("/") && !name.split('/').any { it == ".." } && !name.contains('\\') && !name.contains('\u0000')

	fun toast(ctx: Context, msg: String, long: Boolean = false) {
		Toast.makeText(ctx, msg, if (long) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show()
	}
}
