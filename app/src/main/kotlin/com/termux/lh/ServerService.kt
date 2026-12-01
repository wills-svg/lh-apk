package com.termux.lh

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder

/**
 * Keeps the LearnHarness server alive while the app is in use or a lesson
 * runs in the background: unpack on first start / upgrade, run Node,
 * restart it with backoff if it dies.
 */
class ServerService : Service() {
	private var worker: Thread? = null
	private var node: NodeProcess? = null

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		if (intent?.action == ACTION_STOP) {
			Server.set(Server.Phase.STOPPED)
			stopSelf()
			return START_NOT_STICKY
		}
		startForeground(1, notification())
		if (worker?.isAlive == true) return START_STICKY
		if (intent?.action == ACTION_RETRY || Server.phase == Server.Phase.FAILED || Server.phase == Server.Phase.STOPPED) Server.set(Server.Phase.IDLE, 0f)
		worker = Thread({ run() }, "lh-server").also { it.start() }
		return START_STICKY
	}

	private fun run() {
		val n = NodeProcess(this).also { node = it }
		try {
			if (!Installer.isCurrent(this)) {
				Server.set(Server.Phase.UNPACKING, 0f)
				Installer.install(this) { Server.set(Server.Phase.UNPACKING, it) }
			}
		} catch (e: Exception) {
			Server.log("install failed: $e")
			Server.set(Server.Phase.FAILED, err = "Couldn't unpack the runtime: ${e.message}")
			return
		}
		var attempt = 0
		while (!n.stopping) {
			attempt++
			Server.set(Server.Phase.STARTING, 0f)
			val port = n.pickPort().also { Server.setPort(it) }
			val p = try { n.start(port) } catch (e: Exception) {
				Server.log("spawn failed: $e")
				Server.set(Server.Phase.FAILED, err = "Couldn't start Node: ${e.message}")
				return
			}
			if (n.awaitReady(port, p)) {
				attempt = 0
				Server.set(Server.Phase.READY, 1f)
				try { p.waitFor() } catch (_: InterruptedException) { break }
			} else if (p.isAliveCompat()) {
				n.stop(); n.stopping = false
			}
			if (n.stopping) break
			Server.log("server exited (code ${try { p.exitValue() } catch (_: Exception) { "?" }})")
			if (attempt >= 5) {
				Server.set(Server.Phase.FAILED, err = "The server keeps stopping.")
				return
			}
			Server.set(Server.Phase.STARTING, 0f)
			try { Thread.sleep(1000L * attempt * attempt) } catch (_: InterruptedException) { break }
		}
	}

	override fun onDestroy() {
		node?.stop()
		worker?.interrupt()
		if (Server.phase != Server.Phase.FAILED) Server.set(Server.Phase.STOPPED)
		super.onDestroy()
	}

	private fun notification(): Notification {
		val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
		val b = if (Build.VERSION.SDK_INT >= 26) {
			nm.createNotificationChannel(NotificationChannel(CHANNEL, "Server", NotificationManager.IMPORTANCE_MIN).apply {
				description = "Keeps LearnHarness running"; setShowBadge(false)
			})
			Notification.Builder(this, CHANNEL)
		} else @Suppress("DEPRECATION") Notification.Builder(this).setPriority(Notification.PRIORITY_MIN)
		val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
		val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), flags)
		val stop = PendingIntent.getService(this, 1, Intent(this, ServerService::class.java).setAction(ACTION_STOP), flags)
		return b.setSmallIcon(R.drawable.ic_stat)
			.setContentTitle("LearnHarness")
			.setContentText("Running on this device")
			.setContentIntent(open)
			.setOngoing(true)
			.addAction(Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, R.drawable.ic_stat), "Stop", stop).build())
			.build()
	}

	companion object {
		const val CHANNEL = "server"
		const val ACTION_STOP = "com.termux.lh.STOP"
		const val ACTION_RETRY = "com.termux.lh.RETRY"
	}
}
