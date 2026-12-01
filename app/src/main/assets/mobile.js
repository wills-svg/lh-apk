/* LearnHarness phone helpers: idempotent, defensive, no-ops on desktop. */
(function () {
  try {
    var mq = window.matchMedia('(max-width: 760px)');
    // viewport meta (always safe to (re)assert)
    var vp = document.querySelector('meta[name=viewport]');
    if (!vp) { vp = document.createElement('meta'); vp.name = 'viewport'; document.head.appendChild(vp); }
    vp.content = 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';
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
      close();
      setTimeout(function () { if (!touched) close(); }, 300);
      setTimeout(function () { if (!touched) close(); }, 1200);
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
