package com.termux.lh

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext

class MainActivity : ComponentActivity() {
	override fun onCreate(savedInstanceState: Bundle?) {
		val bg = Palette().bg.toArgb()
		enableEdgeToEdge(
			statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
			navigationBarStyle = SystemBarStyle.dark(bg),
		)
		super.onCreate(savedInstanceState)
		setContent { LhTheme { App() } }
	}
}

@Composable
fun App() {
	val ctx = LocalContext.current
	val scope = rememberCoroutineScope()
	val app = remember { AppState(ctx.applicationContext, scope) }
	val p = LocalPalette.current

	LaunchedEffect(Unit) { app.refreshAll() }
	LaunchedEffect(app.message) {
		app.message?.let { Toast.makeText(ctx, it, Toast.LENGTH_SHORT).show(); app.message = null }
	}
	BackHandler(enabled = app.screen != Screen.Chats) { app.back() }

	CompositionLocalProvider(LocalApp provides app) {
	Box(Modifier.fillMaxSize().background(p.bg)) {
		AnimatedContent(
			targetState = app.screen,
			transitionSpec = {
				val depth = { x: Screen -> when (x) { Screen.Chats -> 0; Screen.Chat, Screen.Settings -> 1; is Screen.EditProvider -> 2 } }
				val forward = depth(targetState) >= depth(initialState)
				val dir = if (forward) 1 else -1
				(slideInHorizontally(tween(220)) { it / 5 * dir } + fadeIn(tween(180))) togetherWith
					(slideOutHorizontally(tween(220)) { -it / 5 * dir } + fadeOut(tween(140)))
			},
			contentKey = { if (it is Screen.EditProvider) "edit:${it.id}" else it::class.simpleName },
			label = "nav",
		) { s ->
			when (s) {
				Screen.Chats -> ChatsScreen(app)
				Screen.Chat -> app.session?.let { ChatScreen(app, it) }
				Screen.Settings -> SettingsScreen(app)
				is Screen.EditProvider -> EditProviderScreen(app, s.id)
			}
		}
	}
	}
}
