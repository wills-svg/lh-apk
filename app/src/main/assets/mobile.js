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
    function sync() { document.documentElement.classList.toggle('lh-drawer-open', mq.matches && isOpen()); }

    // Every full page load on a phone starts with the drawer closed so the
    // lesson is visible (the app persists "open" from desktop-style use).
    if (mq.matches) { close(); setTimeout(close, 300); setTimeout(close, 1200); }

    // Tap outside the drawer closes it; picking a session/link inside closes it.
    document.addEventListener('click', function (e) {
      if (!mq.matches || !isOpen()) return;
      var a = aside(); var t = e.target;
      if (a && !a.contains(t)) { e.preventDefault(); e.stopPropagation(); close(); return; }
      var hit = t.closest && t.closest('a[href], .lh-overlay-scroll [role="button"], .lh-overlay-scroll button');
      if (hit && a.contains(hit)) setTimeout(close, 120);
    }, true);

    var ob = new MutationObserver(function () { sync(); });
    ob.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', sync);
    window.__lhMobile = { sync: sync, close: close };
    sync();
  } catch (e) { /* never break the app */ }
})();
