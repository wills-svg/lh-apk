package com.termux.lh

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** LearnHarness monochrome palette; the boot screen mirrors the web UI. */
object Palette {
	val BG = Color.parseColor("#141414")
	val FG = Color.parseColor("#E6E6E6")
	val MUTED = Color.parseColor("#8D8D8D")
	val BORDER = Color.parseColor("#434343")
}

/**
 * Boot / failure screen shown while the bundled runtime unpacks and starts.
 * Pure view code: observe [Server] and call [render], or show the failure
 * panel with Retry / Copy log.
 */
class BootScreen(private val context: Context, private val onRetry: () -> Unit, private val onCopyLog: () -> Unit) {
	val root: LinearLayout = LinearLayout(context).apply {
		orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
		setPadding(dpi(32), dpi(32), dpi(32), dpi(32))
	}
	private val status: TextView = mono(11f, Palette.MUTED).apply { gravity = Gravity.CENTER }
	private val bar: View = View(context).apply { setBackgroundColor(Palette.FG) }
	private val barTrack = FrameLayout(context).apply { setBackgroundColor(Palette.BORDER) }
	private val errorBox = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
	private val logView: TextView
	private val spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
	private var spin = 0

	init {
		val c = this.context
		root.addView(ImageView(c).apply { setImageResource(R.drawable.lh_mark) }, LinearLayout.LayoutParams(dpi(64), dpi(64)))
		root.addView(TextView(c).apply {
			text = "LearnHarness"; typeface = Typeface.SERIF; setTextColor(Palette.FG)
			setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f); gravity = Gravity.CENTER
		}, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dpi(20) })
		root.addView(status, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dpi(14) })
		barTrack.addView(bar, FrameLayout.LayoutParams(0, -1))
		root.addView(barTrack, LinearLayout.LayoutParams(dpi(160), dpi(1)).apply { topMargin = dpi(16) })

		logView = TextView(c).apply {
			typeface = Typeface.MONOSPACE; setTextColor(Palette.MUTED); setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
			setPadding(dpi(12), dpi(10), dpi(12), dpi(10))
			background = GradientDrawable().apply { setStroke(dpi(1), Palette.BORDER); cornerRadius = dp(6f) }
			setTextIsSelectable(true)
		}
		errorBox.addView(ScrollView(c).apply { addView(logView) }, LinearLayout.LayoutParams(-1, dpi(220)).apply { topMargin = dpi(20) })
		val row = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
		row.addView(button("Retry", onRetry))
		row.addView(View(c), LinearLayout.LayoutParams(dpi(10), 1))
		row.addView(button("Copy log", onCopyLog))
		errorBox.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dpi(14) })
		root.addView(errorBox, LinearLayout.LayoutParams(-1, -2))
	}

	// Never touch `root` here: these run from `root`'s own initializer, before it is assigned.
	private fun dp(v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics)
	private fun dpi(v: Int) = dp(v.toFloat()).toInt()
	private fun mono(size: Float, color: Int) = TextView(context).apply {
		typeface = Typeface.MONOSPACE; setTextColor(color); setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
		letterSpacing = 0.12f; isAllCaps = true
	}
	private fun button(label: String, onClick: () -> Unit) = mono(12f, Palette.FG).apply {
		text = label; gravity = Gravity.CENTER
		setPadding(dpi(16), dpi(10), dpi(16), dpi(10))
		background = GradientDrawable().apply { setStroke(dpi(1), Palette.BORDER); cornerRadius = dp(6f) }
		isClickable = true; setOnClickListener { onClick() }
	}

	/** Advance the spinner and redraw for the current [Server] state. */
	fun tick(): Unit = render()
	fun render() {
		val s = spinner[spin]; spin = (spin + 1) % spinner.length
		when (Server.phase) {
			Server.Phase.IDLE -> setState("$s  Preparing", null)
			Server.Phase.UNPACKING -> setState("$s  Unpacking ${(Server.progress * 100).toInt()}%", Server.progress)
			Server.Phase.STARTING -> setState("$s  Starting server", null)
			Server.Phase.READY -> setState("$s  Opening", 1f)
			Server.Phase.FAILED -> {
				status.text = Server.error ?: "Failed"; status.setTextColor(Palette.FG)
				barTrack.visibility = View.GONE; errorBox.visibility = View.VISIBLE
				logView.text = Server.logTail(60).ifBlank { "(no output)" }
			}
			Server.Phase.STOPPED -> Unit
		}
	}

	private fun setState(text: String, prog: Float?) {
		status.text = text; status.setTextColor(Palette.MUTED)
		errorBox.visibility = View.GONE; barTrack.visibility = View.VISIBLE
		val w = dpi(160)
		val lp = bar.layoutParams as FrameLayout.LayoutParams
		if (prog != null) { lp.width = (w * prog).toInt(); lp.leftMargin = 0 }
		else { lp.width = w / 4; lp.leftMargin = ((spin / spinner.length.toFloat()) * (w - w / 4)).toInt() }
		bar.layoutParams = lp
	}
}
