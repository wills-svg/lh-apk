#!/usr/bin/env node
/**
 * Touch-scroll check for the real app in the real engine.
 *
 * Android's WebView is Chromium. Earlier verification used Firefox, which is
 * why "scrolling works" passed there and still failed on the phone. This runs
 * the built standalone server and drives Chromium with genuine touch input
 * (CDP Input.dispatchTouchEvent — the same path a finger takes), at the phone
 * viewport, then asserts on measured scrollTop.
 *
 * Every check prints its evidence first and only then its verdict, so a
 * failure can be diagnosed without re-running.
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";

const PORT = Number(process.env.PORT || 3999);
const W = 392, H = 830;
const STANDALONE = process.env.STANDALONE || ".next/standalone";
const DATA = join(process.cwd(), ".scroll-data");

const { readFileSync } = await import("node:fs");
// The APK's injected UI layer is retired; the app's own CSS owns phone layout.
// INJECT stays only as a label so old logs remain readable.
const INJECT = process.env.INJECT === "1";
const results = [];
const log = (...a) => console.log(...a);
function check(name, ok, detail) {
	results.push({ name, ok, detail });
	log(`${ok ? "PASS" : "FAIL"}  [${INJECT ? "injected" : "plain"}] ${name}${detail ? "  — " + detail : ""}`);
}

async function waitForServer(url, ms = 90_000) {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		try { const r = await fetch(url); if (r.ok) return true; } catch {}
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
}

/** A real finger drag: touchStart → several touchMove → touchEnd, with frames
 *  between moves so the compositor (not just JS) sees a gesture. */
async function drag(cdp, from, to, steps = 12) {
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
	for (let i = 1; i <= steps; i++) {
		const x = from.x + ((to.x - from.x) * i) / steps;
		const y = from.y + ((to.y - from.y) * i) / steps;
		await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
		await new Promise((r) => setTimeout(r, 16));
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await new Promise((r) => setTimeout(r, 350));
}

/** Wait until the measured layout stops changing. The dock's height budget is
 *  computed from live geometry, so sampling mid-settle reports nonsense (it
 *  flipped between 0px and 358px of visible transcript between runs). */
async function settle(page, sample, ms = 5000) {
	let last = null, stable = 0;
	const until = Date.now() + ms;
	while (Date.now() < until) {
		const now = await sample();
		const sig = JSON.stringify(now);
		if (sig === last) { if (++stable >= 3) return now; } else { stable = 0; last = sig; }
		await new Promise((r) => setTimeout(r, 200));
	}
	return last;
}

/** Apply the APK's injected layer to the CURRENT document.
 *  Android injects on onPageCommitVisible/onPageFinished — i.e. AFTER
 *  navigation. Injecting before goto only touches about:blank and is
 *  discarded, which is why an earlier "injected" pass silently measured the
 *  plain app. */
async function applyInjection(page) {
	if (process.env.OLD_DVH === "1") {
		// Simulate an engine without dvh: `h-dvh` resolves to auto, so the
		// session surface grows to full content height and no scroll box exists.
		await page.addStyleTag({ content: "[data-session-surface], .h-dvh { height: auto !important; }" });
		await page.waitForTimeout(200);
	}
	if (!INJECT) return;
	const surf = () => page.evaluate(() => {
		const el = document.querySelector('[data-session-surface]');
		if (!el) return null;
		const cs = getComputedStyle(el);
		return { h: Math.round(el.getBoundingClientRect().height), height: cs.height,
			dvhSupported: CSS.supports('height', '100dvh'),
			inlineHeight: el.style.height || null, cls: el.className };
	});
	log("  inject: before      ", JSON.stringify(await surf()));
	await page.addStyleTag({ content: readFileSync(process.env.MOBILE_CSS, "utf8") });
	await page.waitForTimeout(300);
	log("  inject: after css   ", JSON.stringify(await surf()));
	await page.addScriptTag({ content: readFileSync(process.env.MOBILE_JS, "utf8") });
	await page.waitForTimeout(500);
	log("  inject: after js    ", JSON.stringify(await surf()));
}

/** Wait until a real transcript scroller exists and overflows. The injected
 *  layer closes the drawer on a timer, which re-renders the session and
 *  unmounts the scroller for a beat — a fixed sleep samples that gap and
 *  reports "no scroller". */
async function waitForScroller(page, ms = 12_000) {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		const st = await transcriptState(page);
		if (st && st.max > 100) return st;
		await new Promise((r) => setTimeout(r, 250));
	}
	return await transcriptState(page);
}

/** The transcript scroller: the innermost scrollable box inside role="log". */
const TRANSCRIPT = `(() => {
  const log = document.querySelector('[data-session-surface] [role="log"]');
  if (!log) return null;
  for (const el of [log, ...log.querySelectorAll('*')]) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight - el.clientHeight > 40) return el;
  }
  return null;
})()`;

async function transcriptState(page) {
	return page.evaluate((src) => {
		const el = eval(src);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		return { scrollTop: Math.round(el.scrollTop), max: el.scrollHeight - el.clientHeight,
			clientH: el.clientHeight, top: Math.round(r.top), bottom: Math.round(r.bottom),
			touchAction: cs.touchAction, overscroll: cs.overscrollBehaviorY, overflowY: cs.overflowY };
	}, TRANSCRIPT);
}

(async () => {
	// A private data dir: the fixtures, nothing from the repo's real records.
	rmSync(DATA, { recursive: true, force: true });
	mkdirSync(join(DATA, "chats"), { recursive: true });
	cpSync("fixtures/chats", join(DATA, "chats"), { recursive: true });

	const server = spawn(process.execPath, [join(STANDALONE, "server.js")], {
		env: { ...process.env, PORT: String(PORT), HOSTNAME: "127.0.0.1", NODE_ENV: "production",
			LH_DATA_DIR: DATA, LH_ROOT: process.cwd(), NEXT_TELEMETRY_DISABLED: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const serverLog = [];
	server.stdout.on("data", (d) => serverLog.push(String(d)));
	server.stderr.on("data", (d) => serverLog.push(String(d)));

	const base = `http://127.0.0.1:${PORT}`;
	if (!(await waitForServer(base + "/api/settings"))) {
		log("server log:\n" + serverLog.join("").slice(-4000));
		throw new Error("server did not start");
	}
	log("server up");

	const browser = await chromium.launch({ args: ["--no-sandbox"] });
	// The app's own marker: the web UI keys phone behaviour off it (the sidebar
	// is an overlay in the app, so it must not restore open).
	const context = await browser.newContext({
		viewport: { width: W, height: H }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
		userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 LearnHarnessAndroid/1",
	});
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));


	/* ── 1. chat transcript ─────────────────────────────────────────── */
	await page.goto(base + "/chat/chat_scrolltest_0001", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector('[data-session-surface] [role="log"]'), null, { timeout: 30_000 });
	await applyInjection(page);
	await page.waitForTimeout(600);

	// The drawer is checked FIRST, on the plain page: at 392px an open 288px
	// drawer covers the transcript and nothing else can pan (Chromium-proven).
	// The injected build's contract is that it never starts open.
	const drawer = await page.evaluate(() => {
		const aside = document.querySelector('aside.sidebar-motion');
		return { hasClose: !!document.querySelector('button[aria-label="Close sidebar"]'),
			asideWidth: aside ? Math.round(aside.getBoundingClientRect().width) : 0 };
	});
	log("drawer:", JSON.stringify(drawer));
	if (INJECT && drawer.asideWidth > 40) {
		// The injection closes the drawer asynchronously (300/1200/2500ms
		// retries + a reopen guard). Wait for its own settle before judging.
		await page.waitForFunction(() => {
			const a = document.querySelector('aside.sidebar-motion');
			return !a || a.getBoundingClientRect().width <= 40;
		}, null, { timeout: 6000 }).catch(() => {});
	}
	const drawerNow = await page.evaluate(() => {
		const a = document.querySelector('aside.sidebar-motion');
		return a ? Math.round(a.getBoundingClientRect().width) : 0;
	});
	log("drawer after settle:", JSON.stringify(drawerNow));
	if (INJECT) check("injection starts with the drawer closed", drawerNow <= 40, `aside width ${drawerNow}px`);
	if (drawer.hasClose && drawer.asideWidth > 40) {
		await page.click('button[aria-label="Close sidebar"]');
		await page.waitForFunction(() => {
			const a = document.querySelector('aside.sidebar-motion');
			return !a || a.getBoundingClientRect().width <= 40;
		}, null, { timeout: 5000 }).catch(() => {});
		log("drawer closed for the rest of the run");
	}

	let st = await waitForScroller(page);
	log("transcript:", JSON.stringify(st));
	if (!st || st.max <= 100) {
		// Evidence, not guesswork: what does the tree actually look like?
		const dump = await page.evaluate(() => {
			const surface = document.querySelector('[data-session-surface]');
			const log = document.querySelector('[data-session-surface] [role="log"]');
			const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
				return { top: Math.round(r.top), h: Math.round(r.height), overflowY: cs.overflowY, display: cs.display,
					clientH: el.clientHeight, scrollH: el.scrollHeight }; };
			const kids = log ? [...log.querySelectorAll('*')].slice(0, 6).map((el) => ({
				tag: el.tagName.toLowerCase(), cls: (typeof el.className === "string" ? el.className : "").slice(0, 60),
				...box(el) })) : [];
			return { surface: box(surface), log: box(log), hasLog: !!log, kids,
				docH: document.documentElement.scrollHeight, winH: window.innerHeight,
				bodyOverflow: getComputedStyle(document.body).overflowY };
		});
		log("DIAG surface:", JSON.stringify(dump.surface));
		log("DIAG log:", JSON.stringify(dump.log));
		log("DIAG doc/win:", JSON.stringify({ docH: dump.docH, winH: dump.winH, bodyOverflow: dump.bodyOverflow }));
		for (const k of dump.kids) log("DIAG kid:", JSON.stringify(k));
	}
	check("transcript is scrollable", !!st && st.max > 100, st ? `max=${st.max}` : "no scroller");

	if (st && st.max > 100) {
		// Swipe UP (finger moves up) from the middle of the transcript: reads
		// back through history — the gesture the user says does nothing.
		await page.evaluate((src) => { eval(src).scrollTop = 0; }, TRANSCRIPT);
		const before = (await transcriptState(page)).scrollTop;
		await drag(cdp, { x: 180, y: 620 }, { x: 180, y: 260 });
		const after = (await transcriptState(page)).scrollTop;
		check("swipe up moves the transcript", after > before + 40, `scrollTop ${before} → ${after}`);
	}

	/* ── 2. quiz dock must not bury the transcript ──────────────────── */
	await page.goto(base + "/chat/chat_scrolltest_quiz", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector('[data-session-surface] [role="log"]'), null, { timeout: 30_000 });
	await applyInjection(page);
	await waitForScroller(page);

	const quiz = await settle(page, () => page.evaluate(() => {
		const dock = document.querySelector('[data-dock-viewport]');
		const log = document.querySelector('[data-session-surface] [role="log"]');
		const scroller = [...(log ? log.querySelectorAll('*') : [])].find((el) => {
			const cs = getComputedStyle(el);
			return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight - el.clientHeight > 40;
		});
		const visible = () => {
			if (!scroller) return 0;
			const r = scroller.getBoundingClientRect();
			if (r.top > window.innerHeight || r.bottom < 0) return 0; // off-screen entirely
			const top = Math.max(r.top, 0);
			// The only cover that matters is the dock block: a DESCENDANT of the
			// dock whose rect happens to intersect the transcript strip (e.g. an
			// element measured mid-morph, or a zero-height spacer reported tall
			// by the transform) must not be treated as covering the whole strip.
			// Take the union of dock-block intersections, not the max of parts.
			const dockBlock = document.querySelector('[data-dock-viewport]')?.closest('.pointer-events-none');
			if (!dockBlock) return Math.round(Math.max(0, r.bottom - top));
			const d = dockBlock.getBoundingClientRect();
			const overlap = Math.max(0, Math.min(d.bottom, r.bottom) - Math.max(d.top, r.top));
			return Math.round(Math.max(0, (r.bottom - top) - overlap));
		};
		return { hasQuestion: !!document.querySelector('[data-testid="question-dock"]'),
			visibleTranscriptPx: visible(),
			dockTop: dock ? Math.round(dock.getBoundingClientRect().top) : null };
	}));
	log("quiz layout:", JSON.stringify(quiz));
	check("quiz actually rendered", quiz.hasQuestion === true, `question-dock present=${quiz.hasQuestion}`);
	check("transcript stays visible with the quiz open", quiz.visibleTranscriptPx >= 120,
		`${quiz.visibleTranscriptPx}px visible`);

	if (quiz.hasQuestion && quiz.visibleTranscriptPx >= 60) {
		await page.evaluate((src) => { eval(src).scrollTop = 0; }, TRANSCRIPT);
		const mid = (await transcriptState(page)).scrollTop;
		// Drag INSIDE the strip the dock leaves visible — starting in the
		// header (y=120 when the dock starts at 354 was fine, but the header is
		// 60px tall and a taller dock made the same numbers land on the bar).
		const box = await page.evaluate((src) => {
			const el = eval(src);
			const r = el.getBoundingClientRect();
			const dock = document.querySelector('[data-dock-viewport]');
			const dockTop = dock ? dock.getBoundingClientRect().top : window.innerHeight;
			const top = Math.max(r.top, 64);
			const bottom = Math.min(r.bottom, dockTop);
			return { top, bottom, usable: bottom - top };
		}, TRANSCRIPT);
		log("drag strip:", JSON.stringify(box));
		const chain = await page.evaluate(({ x, y }) => {
			const out = [];
			let el = document.elementFromPoint(x, y);
			for (let i = 0; el && i < 8; i++, el = el.parentElement) {
				const cs = getComputedStyle(el);
				const r = el.getBoundingClientRect();
				out.push({ tag: el.tagName.toLowerCase(),
					testid: el.getAttribute("data-testid"),
					slot: el.getAttribute("data-slot"),
					cls: (typeof el.className === "string" ? el.className : "").split(/\s+/).slice(0, 4).join("."),
					pe: cs.pointerEvents, overflowY: cs.overflowY, touchAction: cs.touchAction,
					top: Math.round(r.top), bottom: Math.round(r.bottom) });
			}
			return out;
		}, { x: 180, y: Math.round(box.top + box.usable * 0.75) });
		for (const c of chain) log("   hit:", JSON.stringify(c));
		const startY = Math.round(box.top + box.usable * 0.75);
		const endY = Math.round(Math.max(box.top + 8, startY - 140));
		await drag(cdp, { x: 180, y: startY }, { x: 180, y: endY });
		const after = (await transcriptState(page)).scrollTop;
		check("transcript scrolls while the quiz is open", after > mid + 20, `scrollTop ${mid} → ${after} (drag ${startY}→${endY})`);
	}

	/* ── 3. the drawer must OVERLAY, not squeeze, at phone width ──────
	   Every earlier run closed the drawer first, so it never saw the bug the
	   phone actually shows: an inline 18rem column at 392px squeezes the
	   lesson and overflows the document, which widens the layout viewport and
	   makes every 100vw surface (the settings sheet) lay out too wide. */
	await page.goto(base + "/chat/chat_scrolltest_0001", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector('aside.sidebar-motion'), null, { timeout: 30_000 });
	await applyInjection(page);
	// Force the drawer OPEN, exactly as the user leaves it.
	await page.evaluate(() => {
		const openBtn = document.querySelector('button[aria-label="Open sidebar"]');
		if (openBtn) openBtn.click();
	});
	await page.waitForTimeout(800);
	const drawerOpen = await page.evaluate(() => {
		const a = document.querySelector('aside.sidebar-motion');
		const main = document.querySelector('aside.sidebar-motion + main, [data-session-surface]');
		const r = a ? a.getBoundingClientRect() : null;
		const cs = a ? getComputedStyle(a) : null;
		return {
			present: !!a,
			width: r ? Math.round(r.width) : 0,
			position: cs ? cs.position : null,
			docOverflow: document.documentElement.scrollWidth - window.innerWidth,
			mainWidth: main ? Math.round(main.getBoundingClientRect().width) : 0,
			winW: window.innerWidth,
		};
	});
	log("drawer open:", JSON.stringify(drawerOpen));
	check("open drawer floats over the page", drawerOpen.position === "fixed", `position=${drawerOpen.position}`);
	check("open drawer does not overflow the document", drawerOpen.docOverflow <= 1, `scrollWidth - innerWidth = ${drawerOpen.docOverflow}px`);
	check("open drawer leaves the content full width", drawerOpen.mainWidth >= drawerOpen.winW - 2, `main ${drawerOpen.mainWidth}px of ${drawerOpen.winW}px`);

	/* ── 4. the settings sheet must fit a phone screen ──────────────── */
	// Opened with the drawer still open: the settings entry lives in it, and
	// the sheet must fill the screen regardless of the drawer state.
	await page.evaluate(() => {
		const entry = document.querySelector('[data-testid="settings-entry"]') || document.querySelector('button[aria-label="Settings"]');
		if (entry) entry.click();
	});
	await page.waitForTimeout(1200);
	const settings = await page.evaluate(() => {
		const el = document.querySelector('[data-testid="settings-dialog"]');
		if (!el) return { present: false };
		const r = el.getBoundingClientRect();
		return { present: true, top: Math.round(r.top), left: Math.round(r.left),
			width: Math.round(r.width), height: Math.round(r.height),
			viewportW: window.innerWidth, viewportH: window.innerHeight,
			overflowRight: Math.round(Math.max(0, r.right - window.innerWidth)),
			overflowBottom: Math.round(Math.max(0, r.bottom - window.innerHeight)),
			docOverflow: document.documentElement.scrollWidth - window.innerWidth };
	});
	log("settings sheet:", JSON.stringify(settings));
	if (settings.present) {
		check("settings sheet fits the viewport", settings.overflowRight <= 1 && settings.overflowBottom <= 1,
			`right +${settings.overflowRight}px, bottom +${settings.overflowBottom}px`);
		check("settings sheet uses the screen", settings.width >= settings.viewportW - 2 && settings.height >= settings.viewportH * 0.9,
			`${settings.width}x${settings.height} in ${settings.viewportW}x${settings.viewportH}`);
		// The frame fitting is not enough: the desktop card's inner column can
		// keep its own height and leave only a strip visible. Assert the parts.
		const inner = await page.evaluate(() => {
			const nav = document.querySelector('[data-testid="settings-nav"]');
			const content = document.querySelector('[data-testid="settings-content"]');
			const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
				return { top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height),
					clientH: el.clientHeight, scrollH: el.scrollHeight, overflowY: getComputedStyle(el).overflowY }; };
			return { nav: box(nav), content: box(content), winH: window.innerHeight, winW: window.innerWidth,
				navDirection: nav ? getComputedStyle(nav).flexDirection : null };
		});
		log("settings inner:", JSON.stringify(inner));
		if (inner.content) {
			check("settings content is on screen", inner.content.top >= 0 && inner.content.bottom <= inner.winH + 1,
				`content ${inner.content.top}..${inner.content.bottom} in ${inner.winH}`);
			check("settings content scrolls internally", inner.content.overflowY === "auto" || inner.content.overflowY === "scroll",
				`overflowY=${inner.content.overflowY}`);
		}
		if (inner.nav) {
			check("settings nav is a horizontal chip row", inner.navDirection === "row" && inner.nav.w >= inner.winW * 0.9,
				`flexDirection=${inner.navDirection} width=${inner.nav.w}/${inner.winW}`);
		}
	} else {
		check("settings dialog opened", false, "no [data-testid=settings-dialog] — could not reach it");
	}

	if (errors.length) log("page errors:", errors.slice(0, 3));

	await browser.close();
	server.kill("SIGTERM");

	const failed = results.filter((r) => !r.ok);
	log(`\n${results.length - failed.length}/${results.length} checks passed`);
	if (failed.length) {
		log("server tail:\n" + serverLog.join("").slice(-1500));
		process.exit(1);
	}
	log("SCROLL CHECKS PASS");
})().catch((e) => { console.error("SCROLL CHECK ERROR", e.message); process.exit(1); });
