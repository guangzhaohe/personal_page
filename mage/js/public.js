/* Public page glue. Loaded right after data.js, before the result blocks register.

   1. The film owns the page until its loader lifts: the result blocks below wait (their "load when near the
      viewport" observers are only armed afterwards), so the film's warm-up has the main thread to itself.
   2. Second floor: once the film has been scrolled past, it folds away and the page starts at the nav. Pulling down
      at the very top (wheel or touch) drags the page down to reveal "Pull down to replay the intro"; a long enough
      pull brings the film back at its first frame. The film's frame loop is paused while it is folded away
      (window.FILM, added to the film's scroll.js by scripts/build_public.py).
   3. A #section in the URL: honoured once the loader is gone (the film folds away first). Blocks above the target
      grow while they load, so the target is held in place until the layout settles or the viewer scrolls.
   4. The overview video plays only while it is on screen. */
(function () {
  'use strict';
  const M = window.MAGE;
  const html = document.documentElement;
  const loader = document.getElementById('loader');
  const noFilm = !!window.MAGE_NO_SCROLL;
  let ready = !loader || noFilm;
  const queued = [];
  const whenVisible = M.whenVisible;
  M.whenVisible = (el, fn) => { if (ready) whenVisible(el, fn); else queued.push([el, fn]); };
  const instant = (top) => window.scrollTo({ top, behavior: 'instant' });

  // ------------------------------------------------------------------------------------------- deep links
  function jump() {
    const id = location.hash.slice(1);
    const el = id && id !== 'intro' && document.getElementById(id);
    if (!el) return;
    let user = false;
    const stop = () => { user = true; };
    ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach((t) => addEventListener(t, stop, { once: true, passive: true }));
    const t0 = performance.now(), want = () => parseFloat(getComputedStyle(html).scrollPaddingTop) || 0;
    let still = 0, last = null;
    const tick = (now) => {
      if (user || now - t0 > 15000) return;
      const top = el.getBoundingClientRect().top, bottom = scrollY + innerHeight >= html.scrollHeight - 1;
      if (Math.abs(top - want()) > 1 && !(bottom && top > want())) el.scrollIntoView({ behavior: 'instant', block: 'start' });
      const hgt = html.scrollHeight;
      still = hgt === last ? still + 1 : 0; last = hgt;
      if (still < 90) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------------------------------------- second floor
  const Floor = {
    el: null, ground: null, peek: null, folded: false, pull: 0,
    // two stages, like pull-to-refresh with a landing: the first pull opens a strip ("Pull down again to replay the
    // intro") and never replays anything; a second, separate pull from that strip arms "Release to replay the intro"
    stage: 0,          // 0 closed, 1 strip open
    LEDGE: 58,         // strip height (px)
    TH: 132,           // second pull: past this offset, letting go replays
    OPEN: 14,          // first pull: past this offset, letting go opens the strip (kept easy: the strip itself replays nothing)
    init() {
      this.el = document.getElementById('floor');
      this.ground = document.getElementById('ground');
      this.peek = document.querySelector('.floor-peek');
      this.label = this.peek && this.peek.querySelector('.fp-t');
      if (!this.el || !this.ground) return;
      // fold once the film is entirely above the viewport and the page is at rest
      let t = 0;
      const check = () => { if (!this.folded && window.FILM && scrollY >= this.el.offsetTop + this.el.offsetHeight - 1) this.fold(); };
      addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(check, 140); }, { passive: true });
      if ('onscrollend' in window) addEventListener('scrollend', check);
      if (this.peek) this.peek.addEventListener('click', () => { if (this.stage === 1) this.unfold(); });
      this.pullInput();
    },
    fold() {
      if (this.folded || !this.el) return;
      const H = this.el.offsetHeight;
      this.folded = true;
      if (window.FILM) window.FILM.paused = true;
      this.el.hidden = true;
      instant(Math.max(0, scrollY - H));
      html.classList.add('floor-folded');
    },
    unfold() {
      if (!this.folded) return;
      clearTimeout(this.autoClose);
      html.classList.add('floor-going');
      setTimeout(() => {
        this.folded = false; this.stage = 0;
        this.el.hidden = false;
        html.classList.remove('floor-folded');
        if (window.FILM) window.FILM.layout();
        instant(0);
        if (window.FILM) { window.FILM.sync(); window.FILM.paused = false; }
        this.setPull(0);
        requestAnimationFrame(() => html.classList.remove('floor-going'));
      }, 320);
    },
    // rubber band: offset = 170 (1 - e^(-raw/230)); raw is the accumulated pull distance
    off(raw) { return raw <= 0 ? 0 : 170 * (1 - Math.exp(-raw / 230)); },
    raw(off) { return -230 * Math.log(1 - off / 170); },
    setPull(raw) {
      this.pull = Math.max(0, raw);
      const off = this.off(this.pull);
      this.ground.style.transform = off ? `translateY(${off.toFixed(1)}px)` : '';
      if (this.peek) {
        this.peek.style.setProperty('--pull', off.toFixed(1) + 'px');
        this.peek.style.setProperty('--pf', Math.min(1, off / 40).toFixed(3));
        const ready = this.stage === 1 && off >= this.TH;
        this.peek.classList.toggle('ready', ready);
        this.peek.classList.toggle('open', this.stage === 1);
        if (this.label) this.label.textContent = ready ? 'Release to replay the intro' : 'Pull down again to replay the intro';
      }
    },
    spring(raw) {
      this.ground.classList.add('springing');
      this.setPull(raw);
      clearTimeout(this.springT);
      this.springT = setTimeout(() => this.ground.classList.remove('springing'), 400);
    },
    close() { this.stage = 0; clearTimeout(this.autoClose); this.spring(0); },
    openLedge() {
      if (this.stage !== 1) this.openedAt = performance.now();
      this.stage = 1;
      this.spring(this.raw(this.LEDGE));
      clearTimeout(this.autoClose);
      this.autoClose = setTimeout(() => { if (this.stage === 1 && this.off(this.pull) <= this.LEDGE + 1) this.close(); }, 8000);
    },
    release() {
      const off = this.off(this.pull);
      if (this.stage === 0) { if (off >= this.OPEN) this.openLedge(); else this.close(); return; }
      if (off >= this.TH) this.unfold(); else this.openLedge();
    },
    begin() { this.ground.classList.remove('springing'); clearTimeout(this.autoClose); },
    pullInput() {
      // a first pull may only start once the page has rested at the top for a moment, and only as a new gesture
      // (after a break in wheel events): scrolling up into the top never turns into a pull. There is no "fingers
      // lifted" event for wheels and trackpads, so a short stillness counts as letting go.
      // The first pull is made easy (it only opens the strip, which closes itself): a short rest at the top is enough,
      // and if the viewer just keeps pushing up at the top without a pause, enough of that push counts as a pull too.
      let lastWheel = 0, armed = false, idle = 0, push = 0, atTopSince = scrollY <= 0 ? performance.now() : Infinity;
      addEventListener('scroll', () => { if (scrollY > 0) atTopSince = Infinity; else if (atTopSince === Infinity) atTopSince = performance.now(); }, { passive: true });
      addEventListener('wheel', (e) => {
        if (!this.folded) return;
        // a new gesture: after a short break for the first pull, a clear one (and a strip open for a moment) for the second,
        // so one long push with a hiccup never runs both stages
        const now = performance.now(), fresh = now - lastWheel > (this.stage === 1 ? 450 : 220) && (this.stage === 0 || now - this.openedAt > 400);
        lastWheel = now;
        const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
        const ledge = this.raw(this.LEDGE);
        if (this.stage === 1 && this.pull <= ledge + 0.5 && dy > 0) { this.close(); return; }   // scrolling down closes the strip
        if (fresh && dy < 0) armed = scrollY <= 0 && (this.stage === 1 || now - atTopSince > 200);
        if (!armed && this.stage === 0 && dy < 0 && scrollY <= 0 && now - atTopSince > 120) { push -= dy; if (push > 260) { armed = true; push = 0; } }
        if (dy > 0 || scrollY > 0) push = 0;
        if (!armed) return;
        if (dy < 0) { e.preventDefault(); this.begin(); this.setPull(this.pull - dy); }
        else if (this.pull > 0) { e.preventDefault(); this.setPull(Math.max(this.stage === 1 ? ledge : 0, this.pull - dy * 1.2)); }
        else return;
        clearTimeout(idle);
        idle = setTimeout(() => { armed = false; this.release(); }, 320);
      }, { passive: false });
      // touch: drag down at the top; touchend is a real release
      let y0 = null, p0 = 0;
      addEventListener('touchstart', (e) => {
        y0 = (this.folded && scrollY <= 0 && e.touches.length === 1) ? e.touches[0].clientY : null;
        p0 = this.pull;
      }, { passive: true });
      addEventListener('touchmove', (e) => {
        if (y0 == null) return;
        const dy = e.touches[0].clientY - y0;
        if (dy > 0 && scrollY <= 0) { e.preventDefault(); this.begin(); this.setPull(p0 + dy); }
        else if (this.stage === 1) { y0 = null; this.close(); }
        else if (this.pull) this.setPull(0);
      }, { passive: false });
      addEventListener('touchend', () => { if (y0 != null && this.pull) this.release(); y0 = null; }, { passive: true });
    },
  };

  // ------------------------------------------------------------------------------------------- the overview video
  function filmVideo() {
    const v = document.getElementById('film');
    if (!v || !('IntersectionObserver' in window)) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let userPaused = false, auto = false;
    v.addEventListener('pause', () => { if (!auto) userPaused = true; auto = false; });
    v.addEventListener('play', () => { userPaused = false; });
    // controls (and the progress bar) appear on hover, focus, tap, pause, or scrub, and never disappear mid-drag
    v.tabIndex = 0;
    let hideT = 0, dragging = false;
    const keepOpen = () => dragging || v.seeking || userPaused || v.matches(':hover, :focus-within');
    const hideLater = (ms) => { clearTimeout(hideT); hideT = setTimeout(() => { if (!keepOpen()) v.controls = false; }, ms); };
    const show = (ms) => { v.controls = true; clearTimeout(hideT); if (ms) hideLater(ms); };
    v.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') show(); });
    v.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !v.controls) show(); });
    v.addEventListener('pointerdown', () => { dragging = true; show(); });
    addEventListener('pointerup', () => { if (dragging) { dragging = false; hideLater(350); } });
    v.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !e.buttons) hideLater(350); });
    v.addEventListener('touchstart', () => show(3500), { passive: true });
    v.addEventListener('focus', () => show());
    v.addEventListener('blur', () => hideLater(150));
    v.addEventListener('seeking', () => show());
    v.addEventListener('seeked', () => hideLater(600));
    v.addEventListener('pause', () => { if (userPaused) show(); });
    new IntersectionObserver((ents) => ents.forEach((e) => {
      if (e.isIntersecting && e.intersectionRatio >= 0.5) {
        if (!calm && !userPaused && v.paused) { v.preload = 'auto'; v.play().catch(() => {}); }
      } else if (!v.paused) { auto = true; v.pause(); }
    }), { threshold: [0, 0.5, 0.75] }).observe(v);
  }

  async function release() {
    // the loader fades for .6 s over the first live frames; arm the blocks after that, on an idle moment
    if (location.hash && location.hash !== '#intro') Floor.fold();
    if (!location.hash) await new Promise((r) => setTimeout(r, 700));
    ready = true;
    const go = () => { queued.splice(0).forEach(([el, fn]) => whenVisible(el, fn)); jump(); };
    if (location.hash || !('requestIdleCallback' in window)) go(); else requestIdleCallback(go, { timeout: 1000 });
  }

  document.addEventListener('DOMContentLoaded', () => {
    // the loading ruler reads its own length: 0.00 m to 1.00 m as the film loads
    const fill = document.querySelector('.ld-bar i'), read = document.querySelector('.ld-read');
    if (fill && read) {
      const upd = () => { const f = parseFloat(fill.style.width) || 0; read.textContent = (f / 100).toFixed(2) + ' m'; };
      new MutationObserver(upd).observe(fill, { attributes: true, attributeFilter: ['style'] });
    }
    document.querySelectorAll('a[data-todo]').forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
    // skip the film: from the loader to the film-free page (keeping a #section); over the film, fold it away
    const ls = document.querySelector('.ld-skip');
    if (ls) ls.addEventListener('click', (e) => { e.preventDefault(); location.href = 'results.html' + (location.hash === '#intro' ? '' : location.hash); });
    const ss = document.querySelector('.sc-skip');
    if (ss) ss.addEventListener('click', (e) => { e.preventDefault(); Floor.fold(); instant(0); });
    document.querySelectorAll('a[data-floor]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); if (Floor.folded) Floor.unfold(); else instant(0); }));
    const cp = document.querySelector('.cite-copy'), code = document.querySelector('.cite-code code');
    if (cp && code) {
      let t = 0;
      const done = () => { cp.textContent = 'Copied'; cp.classList.add('ok'); clearTimeout(t); t = setTimeout(() => { cp.textContent = 'Copy'; cp.classList.remove('ok'); }, 1800); };
      cp.addEventListener('click', () => {
        const text = code.textContent.trim() + '\n';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(() => {
            const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
            document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove(); done();
          });
        } else {
          const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
          document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove(); done();
        }
      });
    }
    if (!noFilm) Floor.init();
    filmVideo();
  });
  if (ready) { jump(); return; }   // film-free page: no loader to wait for
  const mo = new MutationObserver(() => { if (loader.classList.contains('done')) { mo.disconnect(); release(); } });
  mo.observe(loader, { attributes: true, attributeFilter: ['class'] });
})();
