package com.termux.lh

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

sealed class Block {
	data class Para(val text: String) : Block()
	data class Heading(val level: Int, val text: String) : Block()
	data class ListBlock(val items: List<Pair<String, String>>) : Block() // marker, text (indent in marker)
	data class Code(val lang: String, val code: String) : Block()
	data class Quote(val text: String) : Block()
	data object Rule : Block()
}

private val listRe = Regex("^(\\s*)([-*+•]|\\d+[.)])\\s+(.*)$")
private val headRe = Regex("^(#{1,6})\\s+(.*)$")
private val ruleRe = Regex("^\\s*([-*_])(\\s*\\1){2,}\\s*$")

fun parseBlocks(src: String): List<Block> {
	val out = mutableListOf<Block>()
	val lines = src.replace("\r", "").split('\n')
	var i = 0
	val para = StringBuilder()
	fun flush() { if (para.isNotBlank()) out += Block.Para(para.toString().trim()); para.clear() }
	while (i < lines.size) {
		val line = lines[i]
		val t = line.trimStart()
		when {
			t.startsWith("```") -> {
				flush()
				val lang = t.removePrefix("```").trim()
				val code = StringBuilder(); i++
				while (i < lines.size && !lines[i].trimStart().startsWith("```")) { code.append(lines[i]).append('\n'); i++ }
				out += Block.Code(lang, code.toString().trimEnd('\n'))
			}
			headRe.matches(t) -> { flush(); val m = headRe.find(t)!!; out += Block.Heading(m.groupValues[1].length, m.groupValues[2].trimEnd('#', ' ')) }
			ruleRe.matches(line) -> { flush(); out += Block.Rule }
			listRe.matches(line) -> {
				flush()
				val items = mutableListOf<Pair<String, String>>()
				while (i < lines.size) {
					val m = listRe.find(lines[i])
					if (m != null) {
						val indent = m.groupValues[1].length / 2
						val raw = m.groupValues[2]
						val marker = if (raw[0].isDigit()) raw else "•"
						items += ("  ".repeat(indent) + marker) to m.groupValues[3]
					} else if (lines[i].isNotBlank() && lines[i].startsWith("  ") && items.isNotEmpty()) {
						val (mk, tx) = items.last(); items[items.size - 1] = mk to (tx + " " + lines[i].trim())
					} else break
					i++
				}
				out += Block.ListBlock(items); continue
			}
			t.startsWith(">") -> {
				flush()
				val q = StringBuilder()
				while (i < lines.size && lines[i].trimStart().startsWith(">")) { q.append(lines[i].trimStart().removePrefix(">").trim()).append('\n'); i++ }
				out += Block.Quote(q.toString().trim()); continue
			}
			line.isBlank() -> flush()
			else -> para.append(line).append('\n')
		}
		i++
	}
	flush()
	return out
}

fun inline(s: String, codeBg: Color, link: Color): AnnotatedString = buildAnnotatedString {
	var i = 0
	while (i < s.length) {
		val c = s[i]
		when {
			s.startsWith("**", i) || s.startsWith("__", i) -> {
				val d = s.substring(i, i + 2); val end = s.indexOf(d, i + 2)
				if (end > i + 2) { pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold)); append(inline(s.substring(i + 2, end), codeBg, link)); pop(); i = end + 2 } else { append(c); i++ }
			}
			c == '`' -> {
				val end = s.indexOf('`', i + 1)
				if (end > i) { pushStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg, fontSize = 13.5.sp)); append("\u2009" + s.substring(i + 1, end) + "\u2009"); pop(); i = end + 1 } else { append(c); i++ }
			}
			(c == '*' || c == '_') && i + 1 < s.length && !s[i + 1].isWhitespace() && (i == 0 || !s[i - 1].isLetterOrDigit()) -> {
				val end = s.indexOf(c, i + 1)
				if (end > i + 1 && !s[end - 1].isWhitespace()) { pushStyle(SpanStyle(fontStyle = FontStyle.Italic)); append(inline(s.substring(i + 1, end), codeBg, link)); pop(); i = end + 1 } else { append(c); i++ }
			}
			c == '[' -> {
				val close = s.indexOf("](", i); val paren = if (close > 0) s.indexOf(')', close) else -1
				if (close > i && paren > close) { pushStyle(SpanStyle(color = link, textDecoration = TextDecoration.Underline)); append(s.substring(i + 1, close)); pop(); i = paren + 1 } else { append(c); i++ }
			}
			else -> { append(c); i++ }
		}
	}
}

@Composable
fun Markdown(text: String, color: Color, modifier: Modifier = Modifier) {
	val blocks = remember(text) { parseBlocks(text) }
	val p = LocalPalette.current
	Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
		for (b in blocks) when (b) {
			is Block.Para -> Text(inline(b.text, p.codeBg, p.accent), color = color, fontSize = 15.5.sp, lineHeight = 23.sp)
			is Block.Heading -> Text(
				inline(b.text, p.codeBg, p.accent), color = color, fontWeight = FontWeight.Bold,
				fontSize = when (b.level) { 1 -> 22.sp; 2 -> 19.sp; else -> 16.5.sp }, lineHeight = 28.sp,
				modifier = Modifier.padding(top = 4.dp),
			)
			is Block.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
				for ((mk, tx) in b.items) Row {
					val indent = mk.takeWhile { it == ' ' }.length / 2
					Text(mk.trim(), color = p.accent, fontSize = 15.5.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold,
						modifier = Modifier.padding(start = (indent * 16).dp).widthIn(min = 18.dp))
					Spacer(Modifier.width(6.dp))
					Text(inline(tx, p.codeBg, p.accent), color = color, fontSize = 15.5.sp, lineHeight = 23.sp)
				}
			}
			is Block.Code -> CodeBlock(b)
			is Block.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
				Box(Modifier.width(3.dp).fillMaxHeight().clip(RoundedCornerShape(2.dp)).background(p.accent.copy(alpha = .6f)))
				Spacer(Modifier.width(10.dp))
				Text(inline(b.text, p.codeBg, p.accent), color = p.muted, fontSize = 15.sp, lineHeight = 22.sp, fontStyle = FontStyle.Italic)
			}
			Block.Rule -> Box(Modifier.fillMaxWidth().height(1.dp).background(p.stroke))
		}
	}
}

@Composable
private fun CodeBlock(b: Block.Code) {
	val p = LocalPalette.current
	val clip = LocalClipboardManager.current
	Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.codeBg)) {
		Row(Modifier.fillMaxWidth().background(p.stroke.copy(alpha = .35f)).padding(horizontal = 12.dp, vertical = 6.dp),
			verticalAlignment = Alignment.CenterVertically) {
			Text(b.lang.ifBlank { "code" }, color = p.muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace, modifier = Modifier.weight(1f))
			Text("Copy", color = p.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
				modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { clip.setText(AnnotatedString(b.code)) }.padding(horizontal = 6.dp, vertical = 2.dp))
		}
		Text(b.code, color = p.text, fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp, softWrap = false,
			modifier = Modifier.horizontalScroll(rememberScrollState()).padding(12.dp))
	}
}
