/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	// Dev-server memory tuning (2026-12-01): NO boot-time imports here. Webpack
	// compiles every dynamic `await import()` in this file as a potential chunk
	// even behind a runtime `if`, which pulled the whole plugin-host +
	// remote-catalog graph (~2.1 GB of modules) into the first compile and
	// OOM-killed the dev server on this 3.8 GB device. Both subsystems
	// initialize on demand instead:
	//   - plugins: `runtime()` in src/server/plugins.ts is a memoized global;
	//     it self-initializes on the first getPluginHost() /
	//     getPluginAgentContributions() call from any route or agent turn.
	//   - remote model catalog: initializeModelCatalog() runs inside
	//     refreshModelCatalog() (POST /api/models), so the overlay seeds on
	//     the first manual refresh; GET /api/models works from the static
	//     catalog without it.
	// LH_EAGER_PLUGINS=1 restores the original boot-time behaviour via a
	// runtime require that webpack cannot statically trace into a chunk.
	if (process.env.LH_EAGER_PLUGINS === "1" && process.env.NEXT_RUNTIME === "nodejs") {
		const nodeRequire = eval("typeof require === 'function' ? require : undefined") as ((id: string) => any) | undefined;
		if (nodeRequire) {
			const { initializeModelCatalog } = nodeRequire("./src/server/remote-model-catalog.ts");
			initializeModelCatalog();
			const { initializePlugins } = nodeRequire("./src/server/plugins.ts");
			try { await initializePlugins(); }
			catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		}
	}
}
