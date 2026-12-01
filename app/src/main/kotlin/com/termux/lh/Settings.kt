@file:OptIn(ExperimentalMaterial3Api::class)

package com.termux.lh

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun Header(title: String, onBack: () -> Unit, trailing: @Composable RowScope.() -> Unit = {}) {
	val p = LocalPalette.current
	Row(Modifier.statusBarsPadding().fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
		IconBtn(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = onBack)
		Text(title, color = p.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).padding(start = 4.dp))
		trailing()
	}
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
	val p = LocalPalette.current
	Text(title.uppercase(), color = p.faint, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.2.sp,
		modifier = Modifier.padding(start = 24.dp, top = 22.dp, bottom = 8.dp))
	Column(Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(p.surface)
		.border(1.dp, p.stroke, RoundedCornerShape(20.dp)), content = content)
}

@Composable
private fun Divider() = Box(Modifier.fillMaxWidth().padding(start = 16.dp).height(1.dp).background(LocalPalette.current.stroke.copy(alpha = .6f)))

@Composable
private fun RowItem(title: String, sub: String? = null, subColor: Color? = null, leading: (@Composable () -> Unit)? = null,
					onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
	val p = LocalPalette.current
	Row(Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp, vertical = 13.dp),
		verticalAlignment = Alignment.CenterVertically) {
		if (leading != null) { leading(); Spacer(Modifier.width(12.dp)) }
		Column(Modifier.weight(1f)) {
			Text(title, color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Medium)
			if (sub != null) { Spacer(Modifier.height(2.dp)); Text(sub, color = subColor ?: p.muted, fontSize = 12.5.sp, lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis) }
		}
		if (trailing != null) { Spacer(Modifier.width(10.dp)); trailing() }
	}
}

fun providerStatus(app: AppState, pr: Provider): Pair<String, Boolean> {
	val err = app.refreshErrors[pr.id]
	return when {
		!pr.enabled -> "Off" to false
		app.refreshing[pr.id] == true -> "Syncing models…" to false
		pr.kind == KIND_FREEPI && pr.apiKey.isBlank() -> "Not signed in · ${pr.models.size} models" to false
		!pr.ready -> "Needs an API key" to false
		err != null -> "${pr.models.size} models (cached) · $err" to true
		else -> "${pr.models.size} models" + (if (pr.refreshedAt > 0) " · synced ${relTime(pr.refreshedAt)} ago".replace("now ago", "just now") else "") to false
	}
}

@Composable
fun SettingsScreen(app: AppState) {
	val p = LocalPalette.current
	val ctx = LocalContext.current
	val clip = LocalClipboardManager.current
	var defaultPicker by remember { mutableStateOf(false) }
	val importFile = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
		if (uri == null) return@rememberLauncherForActivityResult
		val text = try { ctx.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() } } catch (_: Exception) { null }
		val n = if (text == null) -1 else app.importKeys(text)
		app.toast(if (n < 0) "Couldn't read that file" else "Imported keys for $n provider${if (n == 1) "" else "s"}")
	}

	Column(Modifier.fillMaxSize()) {
		Header("Settings", { app.back() }) {
			if (app.refreshing.isNotEmpty()) CircularProgressIndicator(Modifier.padding(end = 14.dp).size(18.dp), strokeWidth = 2.dp, color = p.accent)
			else IconBtn(Icons.Default.Refresh, "Refresh all", p.muted) { app.refreshAll() }
		}
		Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 30.dp)) {
			Section("Providers") {
				app.providers.forEachIndexed { i, pr ->
					if (i > 0) Divider()
					val (status, warn) = providerStatus(app, pr)
					RowItem(pr.name, status, if (warn) p.warn else if (pr.ready) p.muted else p.faint,
						leading = { Dot(if (pr.ready) providerColor(pr.id) else p.faint, 10.dp) },
						onClick = { app.screen = Screen.EditProvider(pr.id) },
						trailing = { Switch(pr.enabled, { app.saveProvider(pr.copy(enabled = it)) }) })
				}
				Divider()
				RowItem("Add OpenAI-compatible endpoint", "Any /v1 server with a key", leading = {
					Icon(Icons.Default.Add, null, tint = p.accent, modifier = Modifier.size(20.dp))
				}, onClick = { app.screen = Screen.EditProvider(null) })
			}

			Section("Keys") {
				RowItem("Import from file", "JSON with provider keys (e.g. Download/learnharness-keys.json)",
					leading = { Icon(Icons.Default.Lock, null, tint = p.accent2, modifier = Modifier.size(20.dp)) },
					onClick = { importFile.launch(arrayOf("application/json", "text/*", "application/octet-stream")) })
				Divider()
				RowItem("Import from clipboard", "Paste the same JSON",
					leading = { Icon(Icons.Default.Create, null, tint = p.accent2, modifier = Modifier.size(20.dp)) },
					onClick = {
						val t = clip.getText()?.text
						val n = if (t.isNullOrBlank()) -1 else app.importKeys(t)
						app.toast(if (n < 0) "Clipboard has no key JSON" else "Imported keys for $n provider${if (n == 1) "" else "s"}")
					})
			}

			Section("Chat") {
				val d = app.model(app.effectiveDefault())
				RowItem("Default model", d?.let { "${it.name} · ${providerLabel(it.provider)}" } ?: "None available",
					leading = { Dot(providerColor(d?.provider ?: ""), 10.dp) }, onClick = { defaultPicker = true })
				Divider()
				RowItem("Tutor mode", "Teach for understanding (LearnHarness prompt) instead of plain answers",
					trailing = { Switch(app.tutorMode, { app.updateTutor(it) }) })
				Divider()
				Column(Modifier.padding(16.dp)) {
					Text("Default reasoning", color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Medium)
					Spacer(Modifier.height(10.dp))
					Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
						EFFORTS.forEach { e -> Pill(e.replaceFirstChar { it.uppercase() }, p.accent, filled = app.effort == e, onClick = { app.updateEffort(e) }) }
					}
				}
			}

			Section("About") {
				RowItem("Runs entirely on this phone", "Chats and keys stay in private app storage. Model lists re-sync on every launch.")
				Divider()
				RowItem("LearnHarness for Android", "v2.0 · ${app.index.size} chats")
			}
		}
	}

	if (defaultPicker) ModelSheet(app, app.effectiveDefault(), null, { defaultPicker = false }, null) { app.updateDefault(it); defaultPicker = false }
}

@Composable
private fun Field(label: String, value: String, onChange: (String) -> Unit, secret: Boolean = false, mono: Boolean = false, hint: String = "") {
	val p = LocalPalette.current
	var reveal by remember { mutableStateOf(false) }
	Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
		Text(label, color = p.muted, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
		Spacer(Modifier.height(6.dp))
		Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.surface2).padding(horizontal = 12.dp, vertical = 11.dp),
			verticalAlignment = Alignment.CenterVertically) {
			Box(Modifier.weight(1f)) {
				if (value.isEmpty()) Text(hint, color = p.faint, fontSize = 14.5.sp)
				BasicTextField(value, onChange, singleLine = true,
					textStyle = TextStyle(color = p.text, fontSize = 14.5.sp, fontFamily = if (mono || secret) FontFamily.Monospace else FontFamily.Default),
					visualTransformation = if (secret && !reveal) PasswordVisualTransformation() else VisualTransformation.None,
					cursorBrush = SolidColor(p.accent), modifier = Modifier.fillMaxWidth())
			}
			if (secret && value.isNotEmpty()) Text(if (reveal) "Hide" else "Show", color = p.accent, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold,
				modifier = Modifier.padding(start = 8.dp).clickable { reveal = !reveal })
		}
	}
}

@Composable
fun EditProviderScreen(app: AppState, id: String?) {
	val p = LocalPalette.current
	val existing = id?.let { app.provider(it) }
	var name by remember { mutableStateOf(existing?.name ?: "") }
	var url by remember { mutableStateOf(existing?.baseUrl ?: "https://") }
	var key by remember { mutableStateOf(existing?.apiKey ?: "") }
	var signingIn by remember { mutableStateOf(false) }
	val live = id?.let { app.provider(it) } ?: existing
	val isFreePi = existing?.kind == KIND_FREEPI

	fun save(back: Boolean = true) {
		val u = url.trim().trimEnd('/')
		if (!u.startsWith("http")) { app.toast("Base URL must start with http(s)://"); return }
		val pr = (existing ?: Provider("c-" + newId(), "", KIND_OPENAI, u)).copy(
			name = name.trim().ifBlank { existing?.name ?: u.substringAfter("://").substringBefore('/') },
			baseUrl = u, apiKey = key.trim(), enabled = true)
		app.saveProvider(pr)
		if (back) app.back()
	}

	Column(Modifier.fillMaxSize().imePadding()) {
		Header(existing?.name ?: "New endpoint", { app.back() }) {
			Text("Save", color = p.accent, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
				modifier = Modifier.padding(end = 10.dp).clip(RoundedCornerShape(10.dp)).clickable { save() }.padding(horizontal = 12.dp, vertical = 8.dp))
		}
		Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 30.dp)) {
			if (isFreePi) {
				Section("Account") {
					val exp = if (key.isNotBlank()) FreePi.expiry(key) else 0L
					RowItem(if (key.isBlank()) "Not signed in" else "Signed in",
						if (key.isBlank()) "Free models, no key needed — sign in with your browser."
						else if (exp > 0) "Session valid until " + java.text.SimpleDateFormat("MMM d, yyyy", java.util.Locale.US).format(java.util.Date(exp)) else "Token saved",
						if (key.isNotBlank() && exp in 1 until System.currentTimeMillis()) p.danger else null,
						leading = { Dot(if (key.isNotBlank()) p.ok else p.faint, 10.dp) })
					Divider()
					RowItem(if (key.isBlank()) "Sign in with free-pi" else "Sign in again", leading = {
						Icon(Icons.Default.AccountCircle, null, tint = p.accent, modifier = Modifier.size(20.dp))
					}, onClick = { signingIn = true })
				}
			}
			Section("Connection") {
				if (existing == null || !existing.builtin) { Field("Name", name, { name = it }, hint = "My endpoint"); Divider() }
				Field("Base URL", url, { url = it }, mono = true, hint = "https://host/v1")
				if (existing?.kind != KIND_ZEN) { Divider(); Field(if (isFreePi) "Session token" else "API key", key, { key = it }, secret = true, hint = "sk-…") }
			}
			if (live != null) {
				Section("Models · ${live.models.size}") {
					val err = app.refreshErrors[live.id]
					RowItem(if (app.refreshing[live.id] == true) "Syncing…" else "Refresh model list",
						err ?: if (live.refreshedAt > 0) "Last synced ${relTime(live.refreshedAt)} ago" else "Fetched automatically on launch",
						if (err != null) p.warn else null,
						leading = { Icon(Icons.Default.Refresh, null, tint = p.accent, modifier = Modifier.size(20.dp)) },
						onClick = { save(back = false); app.refresh(live.id) })
					live.models.take(60).forEach { m ->
						Divider()
						Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
							Column(Modifier.weight(1f)) {
								Text(m.name, color = p.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
								Text(m.id, color = p.faint, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
							}
							m.tag?.let { Tag(it, if (it == "free") p.ok else p.warn) }
						}
					}
				}
			}
			if (existing != null && !existing.builtin) {
				Spacer(Modifier.height(18.dp))
				Text("Delete endpoint", color = p.danger, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
					modifier = Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.danger.copy(alpha = .1f))
						.clickable { app.deleteProvider(existing.id); app.back() }.padding(16.dp))
			}
		}
	}

	if (signingIn && existing != null) FreePiLogin(app, existing, onDone = { tok ->
		signingIn = false
		if (tok != null) { key = tok; app.saveProvider(existing.copy(apiKey = tok, enabled = true)); app.toast("Signed in to ${existing.name}") }
	})
}

@Composable
private fun FreePiLogin(app: AppState, pr: Provider, onDone: (String?) -> Unit) {
	val p = LocalPalette.current
	val ctx = LocalContext.current
	val clip = LocalClipboardManager.current
	var login by remember { mutableStateOf<FreePi.Login?>(null) }
	var status by remember { mutableStateOf("Starting…") }
	var failed by remember { mutableStateOf(false) }
	val scope = rememberCoroutineScope()

	LaunchedEffect(Unit) {
		try {
			val l = FreePi.startLogin()
			login = l
			status = "Waiting for approval…"
			try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(l.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
			val deadline = System.currentTimeMillis() + l.expiresIn * 1000L
			while (System.currentTimeMillis() < deadline) {
				delay(l.interval * 1000L)
				val tok = try { FreePi.poll(l) } catch (e: HttpError) { status = e.message ?: "Failed"; failed = true; return@LaunchedEffect }
				catch (_: Exception) { null }
				if (tok != null) { onDone(tok); return@LaunchedEffect }
			}
			status = "Sign-in timed out"; failed = true
		} catch (e: Exception) {
			status = e.message ?: "Couldn't start sign-in"; failed = true
		}
	}

	AlertDialog(
		onDismissRequest = { onDone(null) },
		containerColor = p.surface,
		title = { Text("Sign in to ${pr.name}") },
		text = {
			Column {
				val l = login
				if (l != null) {
					Text("Confirm this code on the page that opened:", color = p.muted, fontSize = 14.sp)
					Spacer(Modifier.height(14.dp))
					Text(l.code, color = p.text, fontSize = 30.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, letterSpacing = 3.sp,
						modifier = Modifier.align(Alignment.CenterHorizontally))
					Spacer(Modifier.height(14.dp))
					Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
						Pill("Open page again", p.accent, onClick = {
							try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(l.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
						})
						Pill("Copy link", p.accent, onClick = { clip.setText(androidx.compose.ui.text.AnnotatedString(l.url)) })
					}
					Spacer(Modifier.height(16.dp))
				}
				Row(verticalAlignment = Alignment.CenterVertically) {
					if (!failed) { CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = p.accent); Spacer(Modifier.width(10.dp)) }
					Text(status, color = if (failed) p.danger else p.muted, fontSize = 13.5.sp)
				}
			}
		},
		confirmButton = { TextButton({ onDone(null) }) { Text(if (failed) "Close" else "Cancel") } },
	)
}
