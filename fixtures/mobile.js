/* LearnHarness phone helpers: idempotent, defensive, no-ops on desktop. */
(function () {
  try {
    var mq = window.matchMedia('(max-width: 760px)');
    // viewport meta (always safe to (re)assert)
    // Only assert the meta when it is missing or wrong. Rewriting it after
    // layout has settled re-runs viewport resolution and was collapsing the
    // transcript's scroll box on the phone.
    var vp = document.querySelector('meta[name=viewport]');
    if (!vp) { vp = document.createElement('meta'); vp.name = 'viewport'; document.head.appendChild(vp); }
    if (vp.content.indexOf('width=device-width') < 0) {
      vp.content = 'width=device-width, initial-scale=1, viewport-fit=cover';
    }
    if (window.__lhMobile) { window.__lhMobile.sync(); return; }

    function aside() { return document.querySelector('aside.sidebar-motion'); }
    function isOpen() { var a = aside(); return !!a && a.getBoundingClientRect().width > 40; }
    function closeBtn() { return document.querySelector('button[aria-label="Close sidebar"]'); }
    function close() { var b = closeBtn(); if (b && isOpen()) b.click(); }
    // The drawer animates width 0 → 288px over 200ms. A MutationObserver fires
    // at the START of that transition (width still 0), so a single sync() reads
    // the wrong state and the scrim ends up inverted. Sample until the width
    // stops changing, then settle.
    var sampling = 0, lastW = -1, stable = 0;
    function apply() {
      var a = aside();
      var w = a ? Math.round(a.getBoundingClientRect().width) : 0;
      document.documentElement.classList.toggle('lh-drawer-open', mq.matches && w > 40);
      if (w === lastW) { stable++; } else { stable = 0; lastW = w; }
      if (stable < 3) {
        if (sampling) cancelAnimationFrame(sampling);
        sampling = requestAnimationFrame(apply);
      } else { sampling = 0; }
    }
    function sync() {
      lastW = -1; stable = 0;
      if (!sampling) sampling = requestAnimationFrame(apply);
    }

    // Every full page load on a phone starts with the drawer closed so the
    // lesson is visible (the app persists "open" from desktop-style use).
    // These retries exist only to beat the app's own restore-on-mount; the
    // moment the user touches the screen they must stop, or a tap on Open
    // within the first second gets undone by a queued close().
    var touched = false;
    function markTouched() { touched = true; }
    ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(function (t) {
      document.addEventListener(t, markTouched, { capture: true, passive: true, once: true });
    });
    if (mq.matches) {
      // At phone width the 288px drawer covers ~3/4 of the screen; while it is
      // open a finger drag lands on the session list and the transcript cannot
      // pan at all (verified in Chromium: drag inside the transcript is dead
      // until the drawer closes). So the drawer starts closed and STAYS closed
      // until the user opens it — the restore-on-mount and every later async
      // reopen are refused outright. Tapping Open must win; nothing races it.
      close();
      setTimeout(function () { if (!touched) close(); }, 300);
      setTimeout(function () { if (!touched) close(); }, 1200);
      setTimeout(function () { if (!touched) close(); }, 2500);
      // Belt and braces: the app may re-open the drawer long after load
      // (hydration, a settings round-trip). Watch for it and shut it again
      // unless the user opened it themselves.
      var userOpened = false;
      document.addEventListener('pointerdown', function (e) {
        if (e.target && e.target.closest && e.target.closest('button[aria-label="Open sidebar"], [data-testid="sidebar-open"]')) userOpened = true;
      }, { capture: true, passive: true });
      var refused = 0;
      var guard = setInterval(function () {
        if (userOpened || touched) { clearInterval(guard); return; }
        if (isOpen() && refused++ < 8) close();
      }, 700);
      setTimeout(function () { clearInterval(guard); }, 15000);
    }

    // Tap outside the drawer closes it; picking a session/link inside closes it.
    document.addEventListener('click', function (e) {
      if (!mq.matches || !isOpen()) return;
      var a = aside(); var t = e.target;
      // Portalled dialogs have their own interaction handling, not the drawer's.
      if (t.closest && t.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (a && !a.contains(t)) { e.preventDefault(); e.stopPropagation(); close(); return; }
      var hit = t.closest && t.closest('a[href], [data-testid="new-session"], [data-testid="new-session-practice"], [data-testid="settings-entry"], [data-testid="session-row"], .lh-overlay-scroll [role="button"], .lh-overlay-scroll button');
      if (hit && a.contains(hit)) setTimeout(close, 120);
    }, true);

    var ob = new MutationObserver(function () { sync(); });
    ob.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', sync);
    window.__lhMobile = { sync: sync, close: close };
    sync();
  } catch (e) { /* never break the app */ }
})();
