@file:OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)

package com.termux.lh

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Calendar

// ── small shared pieces ─────────────────────────────────────────────────

fun relTime(t: Long): String {
	if (t <= 0) return ""
	val d = (System.currentTimeMillis() - t) / 1000
	return when {
		d < 60 -> "now"
		d < 3600 -> "${d / 60}m"
		d < 86400 -> "${d / 3600}h"
		d < 86400 * 7 -> "${d / 86400}d"
		else -> java.text.SimpleDateFormat("MMM d", java.util.Locale.US).format(java.util.Date(t))
	}
}

fun fmtCtx(n: Int) = when {
	n >= 1_000_000 -> "${n / 1_000_000}M"
	n >= 1000 -> "${n / 1000}k"
	n > 0 -> "$n"
	else -> ""
}

@Composable
fun Dot(color: Color, size: Dp = 8.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

@Composable
fun Pill(text: String, color: Color, modifier: Modifier = Modifier, filled: Boolean = false, onClick: (() -> Unit)? = null, leading: (@Composable () -> Unit)? = null) {
	val p = LocalPalette.current
	Row(
		modifier.clip(RoundedCornerShape(50))
			.background(if (filled) color.copy(alpha = .18f) else p.surface2)
			.border(1.dp, if (filled) color.copy(alpha = .45f) else p.stroke, RoundedCornerShape(50))
			.then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
			.padding(horizontal = 11.dp, vertical = 6.dp),
		verticalAlignment = Alignment.CenterVertically,
	) {
		if (leading != null) { leading(); Spacer(Modifier.width(6.dp)) }
		Text(text, color = if (filled) color else p.text, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
	}
}

@Composable
fun IconBtn(icon: androidx.compose.ui.graphics.vector.ImageVector, desc: String, tint: Color = LocalPalette.current.text, onClick: () -> Unit) {
	Box(Modifier.size(42.dp).clip(CircleShape).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
		Icon(icon, desc, tint = tint, modifier = Modifier.size(22.dp))
	}
}

// ── Chats home ──────────────────────────────────────────────────────────

@Composable
fun ChatsScreen(app: AppState) {
	val p = LocalPalette.current
	var query by remember { mutableStateOf("") }
	var menuFor by remember { mutableStateOf<String?>(null) }
	var renaming by remember { mutableStateOf<ChatMeta?>(null) }
	var confirmDelete by remember { mutableStateOf<ChatMeta?>(null) }
	val ready = app.providers.count { it.ready }
	val modelCount = app.usableModels.size
	val anyRefreshing = app.refreshing.isNotEmpty()

	val filtered = remember(app.index, query) {
		val q = query.trim().lowercase()
		app.index.filter { q.isEmpty() || it.title.lowercase().contains(q) || it.preview.lowercase().contains(q) }
	}
	val pinned = filtered.filter { it.pinned }
	val groups = remember(filtered) {
		val startToday = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0) }.timeInMillis
		filtered.filterNot { it.pinned }.groupBy {
			when {
				it.updated >= startToday -> "Today"
				it.updated >= startToday - 86_400_000 -> "Yesterday"
				it.updated >= startToday - 7 * 86_400_000 -> "This week"
				else -> "Earlier"
			}
		}
	}

	Box(Modifier.fillMaxSize()) {
		LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
			item {
				Column(Modifier.statusBarsPadding().padding(start = 22.dp, end = 10.dp, top = 14.dp)) {
					Row(verticalAlignment = Alignment.CenterVertically) {
						Column(Modifier.weight(1f)) {
							Text("LearnHarness", style = TextStyle(brush = p.gradient, fontSize = 30.sp, fontWeight = FontWeight.Bold))
							Spacer(Modifier.height(2.dp))
							Row(verticalAlignment = Alignment.CenterVertically) {
								Dot(if (ready > 0) p.ok else p.warn, 7.dp)
								Spacer(Modifier.width(7.dp))
								Text(
									if (ready > 0) "$modelCount models · $ready providers" + if (anyRefreshing) " · syncing…" else ""
									else "No provider connected",
									color = p.muted, fontSize = 13.sp,
								)
							}
						}
						IconBtn(Icons.Default.Settings, "Settings") { app.screen = Screen.Settings }
					}
				}
			}
			item {
				SearchField(query, { query = it }, Modifier.padding(horizontal = 18.dp, vertical = 14.dp))
			}
			if (ready == 0) item { OnboardCard(app) }
			if (app.index.isEmpty() && ready > 0) item { EmptyHome() }
			if (pinned.isNotEmpty()) {
				item { SectionLabel("Pinned") }
				items(pinned, key = { "p" + it.id }) { m -> ChatRow(app, m, menuFor == m.id, { menuFor = it }, { renaming = m }, { confirmDelete = m }) }
			}
			for ((label, list) in groups) {
				item(key = "h$label") { SectionLabel(label) }
				items(list, key = { it.id }) { m -> ChatRow(app, m, menuFor == m.id, { menuFor = it }, { renaming = m }, { confirmDelete = m }) }
			}
		}

		// New chat
		Row(
			Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(20.dp)
				.clip(RoundedCornerShape(22.dp)).background(p.gradient)
				.clickable { app.open(null) }.padding(horizontal = 20.dp, vertical = 15.dp),
			verticalAlignment = Alignment.CenterVertically,
		) {
			Icon(Icons.Default.Add, null, tint = Color.White, modifier = Modifier.size(20.dp))
			Spacer(Modifier.width(8.dp))
			Text("New chat", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
		}
	}

	renaming?.let { m ->
		var t by remember(m.id) { mutableStateOf(m.title) }
		AlertDialog(
			onDismissRequest = { renaming = null },
			title = { Text("Rename chat") },
			text = { OutlinedTextField(t, { t = it }, singleLine = true, modifier = Modifier.fillMaxWidth()) },
			confirmButton = { TextButton({ app.renameChat(m.id, t.ifBlank { m.title }); renaming = null }) { Text("Save") } },
			dismissButton = { TextButton({ renaming = null }) { Text("Cancel") } },
			containerColor = p.surface,
		)
	}
	confirmDelete?.let { m ->
		AlertDialog(
			onDismissRequest = { confirmDelete = null },
			title = { Text("Delete chat?") },
			text = { Text("“${m.title}” will be removed from this phone.", color = p.muted) },
			confirmButton = { TextButton({ app.deleteChat(m.id); confirmDelete = null }) { Text("Delete", color = p.danger) } },
			dismissButton = { TextButton({ confirmDelete = null }) { Text("Cancel") } },
			containerColor = p.surface,
		)
	}
}

@Composable
private fun SectionLabel(s: String) {
	Text(s.uppercase(), color = LocalPalette.current.faint, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.2.sp,
		modifier = Modifier.padding(start = 24.dp, top = 14.dp, bottom = 6.dp))
}

@Composable
fun SearchField(value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier, hint: String = "Search chats") {
	val p = LocalPalette.current
	Row(
		modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.surface).border(1.dp, p.stroke, RoundedCornerShape(16.dp))
			.padding(horizontal = 14.dp, vertical = 12.dp),
		verticalAlignment = Alignment.CenterVertically,
	) {
		Icon(Icons.Default.Search, null, tint = p.faint, modifier = Modifier.size(19.dp))
		Spacer(Modifier.width(10.dp))
		Box(Modifier.weight(1f)) {
			if (value.isEmpty()) Text(hint, color = p.faint, fontSize = 15.sp)
			BasicTextField(value, onChange, singleLine = true, textStyle = TextStyle(color = p.text, fontSize = 15.sp),
				cursorBrush = SolidColor(p.accent), modifier = Modifier.fillMaxWidth())
		}
		if (value.isNotEmpty()) Icon(Icons.Default.Close, "Clear", tint = p.muted, modifier = Modifier.size(18.dp).clickable { onChange("") })
	}
}

@Composable
private fun OnboardCard(app: AppState) {
	val p = LocalPalette.current
	Column(
		Modifier.padding(horizontal = 18.dp, vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(22.dp))
			.background(Brush3(p)).border(1.dp, p.accent.copy(alpha = .35f), RoundedCornerShape(22.dp)).padding(20.dp),
	) {
		Text("Connect a provider", color = p.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
		Spacer(Modifier.height(6.dp))
		Text("Sign in to free-pi in one tap, or import your keys for TokenMax, fasfas and Numes. Everything runs on this phone.",
			color = p.muted, fontSize = 14.sp, lineHeight = 20.sp)
		Spacer(Modifier.height(14.dp))
		Pill("Open settings", p.accent, filled = true, onClick = { app.screen = Screen.Settings })
	}
}

@Composable
private fun Brush3(p: Palette) = androidx.compose.ui.graphics.Brush.linearGradient(listOf(p.accent.copy(alpha = .16f), p.accent2.copy(alpha = .08f)))

@Composable
private fun EmptyHome() {
	val p = LocalPalette.current
	Column(Modifier.fillMaxWidth().padding(top = 70.dp), horizontalAlignment = Alignment.CenterHorizontally) {
		Spark(56.dp)
		Spacer(Modifier.height(16.dp))
		Text("Nothing here yet", color = p.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
		Spacer(Modifier.height(4.dp))
		Text("Start a chat and learn something new.", color = p.muted, fontSize = 14.sp)
	}
}

@Composable
fun Spark(size: Dp) {
	val p = LocalPalette.current
	Box(Modifier.size(size).clip(RoundedCornerShape(size / 3.2f)).background(p.gradient), contentAlignment = Alignment.Center) {
		Text("✦", color = Color.White, fontSize = (size.value * .46f).sp)
	}
}

@Composable
private fun ChatRow(app: AppState, m: ChatMeta, menuOpen: Boolean, setMenu: (String?) -> Unit, onRename: () -> Unit, onDelete: () -> Unit) {
	val p = LocalPalette.current
	val haptic = LocalHapticFeedback.current
	Box {
		Row(
			Modifier.fillMaxWidth().padding(horizontal = 10.dp).clip(RoundedCornerShape(16.dp))
				.combinedClickable(onClick = { app.open(m.id) }, onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); setMenu(m.id) })
				.padding(horizontal = 14.dp, vertical = 11.dp),
			verticalAlignment = Alignment.CenterVertically,
		) {
			Column(Modifier.weight(1f)) {
				Row(verticalAlignment = Alignment.CenterVertically) {
					if (m.pinned) { Icon(Icons.Default.Star, null, tint = p.warn, modifier = Modifier.size(14.dp)); Spacer(Modifier.width(5.dp)) }
					Text(m.title, color = p.text, fontSize = 15.5.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, false))
				}
				if (m.preview.isNotBlank()) {
					Spacer(Modifier.height(3.dp))
					Text(m.preview, color = p.muted, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
				}
			}
			Spacer(Modifier.width(10.dp))
			Column(horizontalAlignment = Alignment.End) {
				Text(relTime(m.updated), color = p.faint, fontSize = 12.sp)
				if (app.session?.id == m.id && app.session?.running == true) { Spacer(Modifier.height(4.dp)); Dot(p.accent2, 7.dp) }
			}
		}
		DropdownMenu(menuOpen, { setMenu(null) }, containerColor = p.surface2) {
			DropdownMenuItem({ Text(if (m.pinned) "Unpin" else "Pin") }, { app.togglePin(m.id); setMenu(null) }, leadingIcon = { Icon(Icons.Default.Star, null) })
			DropdownMenuItem({ Text("Rename") }, { onRename(); setMenu(null) }, leadingIcon = { Icon(Icons.Default.Edit, null) })
			DropdownMenuItem({ Text("Delete", color = p.danger) }, { onDelete(); setMenu(null) }, leadingIcon = { Icon(Icons.Default.Delete, null, tint = p.danger) })
		}
	}
}

// ── Chat ────────────────────────────────────────────────────────────────

@Composable
fun ChatScreen(app: AppState, s: ChatSession) {
	val p = LocalPalette.current
	var input by remember(s.id) { mutableStateOf("") }
	var showModels by remember { mutableStateOf(false) }
	val listState = rememberLazyListState()
	val info = app.model(s.model)
	val haptic = LocalHapticFeedback.current

	// Newest-first list + reverseLayout: the view stays pinned to the bottom while streaming.
	val rows = s.messages.asReversed()
	LaunchedEffect(s.messages.size) { if (s.messages.isNotEmpty()) listState.animateScrollToItem(0) }

	Column(Modifier.fillMaxSize().imePadding()) {
		// Top bar
		Row(Modifier.statusBarsPadding().fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
			IconBtn(Icons.AutoMirrored.Filled.ArrowBack, "Back") { app.back() }
			Column(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable { showModels = true }.padding(horizontal = 6.dp, vertical = 4.dp)) {
				Text(s.title, color = p.text, fontSize = 16.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
				Row(verticalAlignment = Alignment.CenterVertically) {
					Dot(providerColor(s.model?.provider ?: ""), 7.dp)
					Spacer(Modifier.width(6.dp))
					Text(info?.name ?: s.model?.id ?: "Choose a model", color = p.muted, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, false))
					Icon(Icons.Default.KeyboardArrowDown, null, tint = p.muted, modifier = Modifier.size(16.dp))
				}
			}
		}
		Box(Modifier.fillMaxWidth().height(1.dp).background(p.stroke.copy(alpha = .5f)))

		Box(Modifier.weight(1f)) {
			if (s.messages.isEmpty() && !s.running) {
				Welcome(s) { input = it }
			} else {
				LazyColumn(state = listState, reverseLayout = true, modifier = Modifier.fillMaxSize(),
					contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
					if (s.running) item(key = "live") { LiveBubble(s) }
					items(rows, key = { it.id }) { m ->
						val isLast = m.id == s.messages.lastOrNull()?.id
						if (m.role == "user") UserBubble(m, isLastUser = m.id == s.messages.lastOrNull { it.role == "user" }?.id && !s.running,
							onEdit = { s.editLast()?.let { input = it } })
						else AssistantBlock(m, isLast && !s.running, onRetry = { s.regenerate() }, onDelete = { s.deleteMessage(m) })
					}
				}
			}
		}

		Composer(app, s, input, { input = it }, onModel = { showModels = true }) {
			haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
			s.send(input); input = ""
		}
	}

	if (showModels) ModelSheet(app, s.model, s.effort, onDismiss = { showModels = false },
		onEffort = { s.chooseEffort(it) }) { s.choose(it); showModels = false }
}

@Composable
private fun Welcome(s: ChatSession, onPick: (String) -> Unit) {
	val p = LocalPalette.current
	val ideas = if (s.tutor) listOf(
		"Teach me how transformers work, from scratch",
		"Help me finally understand recursion",
		"Quiz me on the French Revolution",
		"Explain Bayes' theorem with an example",
	) else listOf(
		"Write a bash one-liner to find large files",
		"Summarize the pros and cons of Rust vs Go",
		"Draft a polite follow-up email",
		"Brainstorm 10 side-project ideas",
	)
	Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(22.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
		Spark(64.dp)
		Spacer(Modifier.height(18.dp))
		Text(if (s.tutor) "What do you want to learn?" else "How can I help?", color = p.text, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
		Spacer(Modifier.height(6.dp))
		Text(if (s.tutor) "Tutor mode finds the edge of what you know, then teaches from there." else "Plain assistant mode.",
			color = p.muted, fontSize = 14.sp, lineHeight = 20.sp)
		Spacer(Modifier.height(24.dp))
		ideas.forEach { idea ->
			Text(idea, color = p.text, fontSize = 14.5.sp,
				modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(14.dp)).background(p.surface)
					.border(1.dp, p.stroke, RoundedCornerShape(14.dp)).clickable { onPick(idea) }.padding(horizontal = 16.dp, vertical = 13.dp))
		}
	}
}

@Composable
private fun UserBubble(m: Msg, isLastUser: Boolean, onEdit: () -> Unit) {
	val p = LocalPalette.current
	val clip = LocalClipboardManager.current
	var menu by remember { mutableStateOf(false) }
	Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
		Box {
			Text(m.text, color = Color.White, fontSize = 15.5.sp, lineHeight = 22.sp,
				modifier = Modifier.widthIn(max = 320.dp)
					.clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 20.dp, bottomEnd = 6.dp))
					.background(p.userBubble).combinedClickable(onClick = {}, onLongClick = { menu = true })
					.padding(horizontal = 15.dp, vertical = 11.dp))
			DropdownMenu(menu, { menu = false }, containerColor = p.surface2) {
				DropdownMenuItem({ Text("Copy") }, { clip.setText(AnnotatedString(m.text)); menu = false })
				if (isLastUser) DropdownMenuItem({ Text("Edit & resend") }, { onEdit(); menu = false })
			}
		}
	}
}

@Composable
private fun AssistantBlock(m: Msg, isLast: Boolean, onRetry: () -> Unit, onDelete: () -> Unit) {
	val p = LocalPalette.current
	val clip = LocalClipboardManager.current
	Column(Modifier.fillMaxWidth()) {
		ModelTag(m.model)
		if (m.thinking.isNotBlank()) { Spacer(Modifier.height(8.dp)); ThinkingCard(m.thinking, live = false, secs = m.ms / 1000) }
		if (m.text.isNotBlank()) { Spacer(Modifier.height(8.dp)); Markdown(m.text, p.text) }
		m.error?.let { e ->
			Spacer(Modifier.height(8.dp))
			Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.danger.copy(alpha = .1f))
				.border(1.dp, p.danger.copy(alpha = .35f), RoundedCornerShape(14.dp)).padding(12.dp)) {
				Text(if (e == "Stopped") "Stopped" else "Request failed", color = p.danger, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
				if (e != "Stopped") { Spacer(Modifier.height(3.dp)); Text(e, color = p.muted, fontSize = 13.sp, lineHeight = 18.sp) }
			}
		}
		Spacer(Modifier.height(8.dp))
		Row(verticalAlignment = Alignment.CenterVertically) {
			if (m.text.isNotBlank()) ActionText("Copy") { clip.setText(AnnotatedString(m.text)) }
			if (isLast) ActionText(if (m.error != null) "Retry" else "Regenerate", onRetry)
			ActionText("Delete", onDelete)
			Spacer(Modifier.weight(1f))
			if (m.ms > 0 && m.tokens > 0) {
				val tps = m.tokens * 1000.0 / m.ms
				Text("${m.tokens} tok · ${"%.1f".format(tps)} t/s", color = p.faint, fontSize = 11.5.sp)
			}
		}
	}
}

@Composable
private fun ActionText(label: String, onClick: () -> Unit) {
	val p = LocalPalette.current
	Text(label, color = p.muted, fontSize = 12.5.sp, fontWeight = FontWeight.Medium,
		modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 5.dp))
}

@Composable
private fun ModelTag(name: String?) {
	val p = LocalPalette.current
	Row(verticalAlignment = Alignment.CenterVertically) {
		Box(Modifier.size(20.dp).clip(RoundedCornerShape(7.dp)).background(p.gradient), contentAlignment = Alignment.Center) {
			Text("✦", color = Color.White, fontSize = 10.sp)
		}
		Spacer(Modifier.width(8.dp))
		Text(name ?: "Assistant", color = p.muted, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
	}
}

@Composable
private fun ThinkingCard(text: String, live: Boolean, secs: Long) {
	val p = LocalPalette.current
	var open by remember { mutableStateOf(false) }
	val expanded = open || live
	Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.surface).border(1.dp, p.stroke, RoundedCornerShape(14.dp))
		.clickable { open = !open }.animateContentSize(tween(180)).padding(horizontal = 13.dp, vertical = 10.dp)) {
		Row(verticalAlignment = Alignment.CenterVertically) {
			if (live) Pulse() else Text("✦", color = p.accent, fontSize = 12.sp)
			Spacer(Modifier.width(8.dp))
			Text(if (live) "Thinking…" else if (secs > 0) "Thought for ${secs}s" else "Thoughts", color = p.muted, fontSize = 13.sp,
				fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
			if (!live) Icon(if (open) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, null, tint = p.faint, modifier = Modifier.size(18.dp))
		}
		if (expanded) {
			Spacer(Modifier.height(6.dp))
			val shown = if (live && text.length > 600) "…" + text.takeLast(600) else text
			Text(shown, color = p.faint, fontSize = 13.sp, lineHeight = 19.sp)
		}
	}
}

@Composable
private fun Pulse() {
	val p = LocalPalette.current
	val t = rememberInfiniteTransition(label = "pulse")
	val a by t.animateFloat(.25f, 1f, infiniteRepeatable(tween(650), RepeatMode.Reverse), label = "a")
	Box(Modifier.alpha(a)) { Dot(p.accent2, 8.dp) }
}

@Composable
private fun LiveBubble(s: ChatSession) {
	val p = LocalPalette.current
	val app = LocalApp.current
	Column(Modifier.fillMaxWidth()) {
		ModelTag(app.model(s.model)?.name ?: s.model?.id)
		if (s.liveThink.isNotBlank()) { Spacer(Modifier.height(8.dp)); ThinkingCard(s.liveThink, live = s.liveText.isEmpty(), secs = 0) }
		Spacer(Modifier.height(8.dp))
		if (s.liveText.isNotEmpty()) Markdown(s.liveText + " ▍", p.text)
		else if (s.liveThink.isBlank()) TypingDots()
	}
}

@Composable
private fun TypingDots() {
	val p = LocalPalette.current
	val t = rememberInfiniteTransition(label = "dots")
	Row(horizontalArrangement = Arrangement.spacedBy(5.dp), modifier = Modifier.padding(vertical = 6.dp)) {
		repeat(3) { i ->
			val a by t.animateFloat(.2f, 1f, infiniteRepeatable(tween(500, delayMillis = i * 160), RepeatMode.Reverse), label = "d$i")
			Box(Modifier.size(8.dp).alpha(a).clip(CircleShape).background(p.accent))
		}
	}
}

@Composable
private fun Composer(app: AppState, s: ChatSession, value: String, onChange: (String) -> Unit, onModel: () -> Unit, onSend: () -> Unit) {
	val p = LocalPalette.current
	Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp)) {
		Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(p.surface).border(1.dp, p.stroke, RoundedCornerShape(24.dp))
			.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 8.dp)) {
			Box(Modifier.fillMaxWidth().heightIn(min = 24.dp, max = 150.dp)) {
				if (value.isEmpty()) Text(if (s.tutor) "Ask anything to learn…" else "Message", color = p.faint, fontSize = 16.sp)
				BasicTextField(value, onChange, textStyle = TextStyle(color = p.text, fontSize = 16.sp, lineHeight = 22.sp),
					cursorBrush = SolidColor(p.accent), modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()))
			}
			Spacer(Modifier.height(8.dp))
			Row(verticalAlignment = Alignment.CenterVertically) {
				Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
					val info = app.model(s.model)
					Pill(info?.name ?: "Model", providerColor(s.model?.provider ?: ""), onClick = onModel,
						leading = { Dot(providerColor(s.model?.provider ?: ""), 7.dp) })
					Pill("Think: ${s.effort}", p.accent, filled = s.effort != "off", onClick = {
						s.chooseEffort(EFFORTS[(EFFORTS.indexOf(s.effort) + 1) % EFFORTS.size])
					})
					Pill(if (s.tutor) "Tutor" else "Plain", p.accent2, filled = s.tutor, onClick = { s.toggleTutor() })
				}
				Spacer(Modifier.width(8.dp))
				val canSend = value.isNotBlank()
				AnimatedContent(s.running, label = "send") { running ->
					if (running) {
						Box(Modifier.size(40.dp).clip(CircleShape).background(p.text).clickable { s.stop() }, contentAlignment = Alignment.Center) {
							Box(Modifier.size(13.dp).clip(RoundedCornerShape(3.dp)).background(p.bg))
						}
					} else {
						Box(Modifier.size(40.dp).clip(CircleShape)
							.background(if (canSend) p.gradient else SolidColor(p.surface2))
							.clickable(enabled = canSend, onClick = onSend), contentAlignment = Alignment.Center) {
							Icon(Icons.AutoMirrored.Filled.Send, "Send", tint = if (canSend) Color.White else p.faint, modifier = Modifier.size(18.dp))
						}
					}
				}
			}
		}
	}
}

// ── Model picker ────────────────────────────────────────────────────────

@Composable
fun ModelSheet(app: AppState, selected: ModelRef?, effort: String?, onDismiss: () -> Unit, onEffort: ((String) -> Unit)?, onPick: (ModelRef) -> Unit) {
	val p = LocalPalette.current
	val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
	var q by remember { mutableStateOf("") }
	var filter by remember { mutableStateOf<String?>(null) }
	val provs = app.providers.filter { it.ready }
	ModalBottomSheet(onDismiss, sheetState = state, containerColor = p.surface, dragHandle = {
		Box(Modifier.padding(top = 10.dp, bottom = 6.dp).size(40.dp, 4.dp).clip(CircleShape).background(p.stroke))
	}) {
		Column(Modifier.fillMaxHeight(.88f)) {
			Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
				Text("Model", color = p.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
				if (app.refreshing.isNotEmpty()) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = p.accent)
				else IconBtn(Icons.Default.Refresh, "Refresh", p.muted) { app.refreshAll() }
			}
			if (effort != null && onEffort != null) {
				Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
					Text("Reasoning", color = p.muted, fontSize = 13.sp, modifier = Modifier.width(78.dp))
					Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(p.surface2).padding(3.dp)) {
						EFFORTS.forEach { e ->
							val on = e == effort
							Box(Modifier.weight(1f).clip(RoundedCornerShape(9.dp)).background(if (on) p.accent.copy(alpha = .22f) else Color.Transparent)
								.clickable { onEffort(e) }.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
								Text(e.replaceFirstChar { it.uppercase() }, color = if (on) p.accent else p.muted, fontSize = 13.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)
							}
						}
					}
				}
			}
			SearchField(q, { q = it }, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), hint = "Search models")
			Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
				Pill("All", p.accent, filled = filter == null, onClick = { filter = null })
				provs.forEach { pr -> Pill(providerLabel(pr.id), providerColor(pr.id), filled = filter == pr.id, onClick = { filter = if (filter == pr.id) null else pr.id },
					leading = { Dot(providerColor(pr.id), 7.dp) }) }
			}
			if (provs.isEmpty()) {
				Text("No provider is set up yet. Open Settings to sign in or import keys.", color = p.muted, fontSize = 14.sp, modifier = Modifier.padding(24.dp))
			}
			LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 30.dp)) {
				for (pr in provs) {
					if (filter != null && filter != pr.id) continue
					val ql = q.trim().lowercase()
					val list = pr.models.filter { ql.isEmpty() || it.name.lowercase().contains(ql) || it.id.lowercase().contains(ql) }
					if (list.isEmpty()) continue
					stickyHeader(key = "h" + pr.id) {
						Row(Modifier.fillMaxWidth().background(p.surface).padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
							Dot(providerColor(pr.id)); Spacer(Modifier.width(8.dp))
							Text(pr.name, color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
							if (app.refreshing[pr.id] == true) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = p.muted)
							else Text("${pr.models.size}", color = p.faint, fontSize = 12.sp)
						}
					}
					items(list, key = { it.key }) { m ->
						val on = selected?.provider == m.provider && selected.id == m.id
						Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp).clip(RoundedCornerShape(14.dp))
							.background(if (on) p.accent.copy(alpha = .12f) else Color.Transparent)
							.clickable { onPick(ModelRef(m.provider, m.id)) }.padding(horizontal = 12.dp, vertical = 11.dp),
							verticalAlignment = Alignment.CenterVertically) {
							Column(Modifier.weight(1f)) {
								Text(m.name, color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
								Text(m.id, color = p.faint, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
							}
							m.tag?.let { Spacer(Modifier.width(6.dp)); Tag(it, if (it == "free") p.ok else p.warn) }
							fmtCtx(m.context).takeIf { it.isNotEmpty() }?.let { Spacer(Modifier.width(6.dp)); Tag(it, p.muted) }
							if (on) { Spacer(Modifier.width(8.dp)); Icon(Icons.Default.Check, null, tint = p.accent, modifier = Modifier.size(18.dp)) }
						}
					}
				}
			}
		}
	}
}

@Composable
fun Tag(s: String, c: Color) {
	Text(s, color = c, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold,
		modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(c.copy(alpha = .12f)).padding(horizontal = 6.dp, vertical = 2.dp))
}

val LocalApp = staticCompositionLocalOf<AppState> { error("no app") }
