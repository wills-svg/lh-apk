package com.termux.lh

import android.content.Context
import android.os.Build
import android.widget.Toast
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Writes uncaught exceptions to a file Termux can read (app-scoped external
 * storage needs no permission on this device), so a launch crash on a device
 * without logcat access is still diagnosable.
 */
object CrashLog {
	private fun file(ctx: Context): File? {
		return try {
			val dir = ctx.getExternalFilesDir(null) ?: return null
			File(dir, "crash.log")
		} catch (_: Exception) { null }
	}

	fun install(ctx: Context) {
		val previous = Thread.getDefaultUncaughtExceptionHandler()
		Thread.setDefaultUncaughtExceptionHandler { t, e ->
			try {
				val sw = StringWriter(); e.printStackTrace(PrintWriter(sw))
				file(ctx)?.let { f ->
					val stamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
					f.appendText("=== $stamp · Android ${Build.VERSION.SDK_INT} (${Build.SUPPORTED_ABIS.joinToString()}) ===\n$sw\n")
				}
				Toast.makeText(ctx, "Crashed: ${e.javaClass.simpleName}: ${e.message}", Toast.LENGTH_LONG).show()
			} catch (_: Exception) {}
			previous?.uncaughtException(t, e)
		}
	}
}
