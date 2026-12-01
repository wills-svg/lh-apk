package com.termux.lh

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

data class Palette(
	val bg: Color = Color(0xFF0C0D11),
	val surface: Color = Color(0xFF15171D),
	val surface2: Color = Color(0xFF1C1F27),
	val stroke: Color = Color(0xFF2A2E38),
	val text: Color = Color(0xFFECEDF2),
	val muted: Color = Color(0xFF8C92A0),
	val faint: Color = Color(0xFF5A606D),
	val accent: Color = Color(0xFF9D8CFF),
	val accent2: Color = Color(0xFF2DD4BF),
	val codeBg: Color = Color(0xFF111318),
	val danger: Color = Color(0xFFFF6B7A),
	val ok: Color = Color(0xFF4ADE80),
	val warn: Color = Color(0xFFFBBF24),
) {
	val gradient get() = Brush.linearGradient(listOf(Color(0xFF6F5CFF), Color(0xFF8B5CF6), Color(0xFF2DD4BF)))
	val userBubble get() = Brush.linearGradient(listOf(Color(0xFF5B4BDB), Color(0xFF7C4DDE)))
}

val LocalPalette = staticCompositionLocalOf { Palette() }

/** Stable per-provider tint so the picker reads at a glance. */
fun providerColor(id: String): Color = when (id) {
	"custom" -> Color(0xFF2DD4BF)
	"free-pi", "free-pi-2" -> Color(0xFF60A5FA)
	"tokenmax" -> Color(0xFFF59E0B)
	"fasfas" -> Color(0xFFF472B6)
	"anthropic", "claude-code" -> Color(0xFFE5946B)
	"openrouter" -> Color(0xFFA78BFA)
	else -> Color(0xFF94A3B8)
}

fun providerLabel(id: String): String = when (id) {
	"custom" -> "Zen"
	"free-pi" -> "free-pi"
	"free-pi-2" -> "free-pi 2"
	"tokenmax" -> "TokenMax"
	"fasfas" -> "fasfas"
	"claude-code" -> "Claude Code"
	else -> id.replaceFirstChar { it.uppercase() }
}

@Composable
fun LhTheme(content: @Composable () -> Unit) {
	val p = Palette()
	MaterialTheme(
		colorScheme = darkColorScheme(
			primary = p.accent, onPrimary = Color.White, secondary = p.accent2,
			background = p.bg, onBackground = p.text, surface = p.surface, onSurface = p.text,
			surfaceVariant = p.surface2, onSurfaceVariant = p.muted, outline = p.stroke,
			surfaceContainer = p.surface, surfaceContainerHigh = p.surface2, surfaceContainerLow = p.surface,
			error = p.danger,
		),
	) { CompositionLocalProvider(LocalPalette provides p, content = content) }
}
