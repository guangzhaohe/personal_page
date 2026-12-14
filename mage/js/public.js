/* Public page glue. Loaded right after data.js, before the result blocks register.

   1. The film owns the page until its loader lifts: the result blocks below wait (their "load when near the
      viewport" observers are only armed afterwards), so the film's warm-up has the main thread to itself.
   2. Second floor: once the film has been scrolled past, it folds away and the page starts at the nav. Pulling down
      at the very top (wheel or touch) drags the page down to reveal "Pull down to replay the intro"; letting go past
      the threshold brings the film back at its first frame. The film's frame loop is paused while it is folded away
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
  // One gesture, like pull-to-refresh: at the very top of the page, pull down (trackpad, wheel or touch) and the page
  // follows on a rubber band, revealing "Pull down to replay the intro"; past the threshold the label turns into
  // "Release to replay the intro", and letting go there brings the film back. Letting go earlier springs back.
  // Only a gesture that starts while the page is already resting at the top counts: scrolling up into the top (and
  // its trackpad momentum) never turns into a pull. All drawing happens once per frame, on transforms only.
  const Floor = {
    el: null, ground: null, peek: null, label: null, folded: false, busy: false,
    raw: 0, shown: -1, raf: 0, spring: 0,
    MAX: 150,          // rubber band: the page can be pulled at most this far (px)
    K: 210,            // rubber band softness (px of input for most of the travel)
    TH: 104,           // past this offset, letting go replays the intro
    init() {
      this.el = document.getElementById('floor');
      this.ground = document.getElementById('ground');
      this.peek = document.querySelector('.floor-peek');
      this.label = this.peek && this.peek.querySelector('.fp-t');
      if (!this.el || !this.ground) return;
      // fold once the film is entirely above the viewport and the page is at rest
      let t = 0;
      const check = () => { if (!this.folded && !this.busy && window.FILM && scrollY >= this.el.offsetTop + this.el.offsetHeight - 1) this.fold(); };
      addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(check, 140); }, { passive: true });
      if ('onscrollend' in window) addEventListener('scrollend', check);
      if (this.peek) this.peek.addEventListener('click', () => { if (this.off() > 8) this.unfold(); });
      this.input();
    },
    fold() {
      if (this.folded || !this.el) return;
      // read the position before hiding: hiding shrinks the page and the browser clamps scrollY at once
      const H = this.el.offsetHeight, y = scrollY;
      this.folded = true;
      if (window.FILM) window.FILM.paused = true;
      this.el.hidden = true;
      instant(Math.max(0, y - H));
      html.classList.add('floor-folded');
    },
    unfold() {
      if (!this.folded || this.busy) return;
      this.busy = true;
      cancelAnimationFrame(this.spring);
      html.classList.add('floor-going');           // the page slides on down and fades (CSS)
      this.ground.style.transform = `translateY(${(this.off() + 60).toFixed(1)}px)`;
      setTimeout(() => {
        this.folded = false;
        this.el.style.opacity = '0';
        this.el.hidden = false;
        html.classList.remove('floor-folded', 'floor-going');
        this.raw = 0; this.shown = -1; this.paint();
        if (window.FILM) window.FILM.layout();
        instant(0);
        if (window.FILM) { window.FILM.sync(); window.FILM.paused = false; }
        requestAnimationFrame(() => requestAnimationFrame(() => {
          this.el.style.transition = 'opacity .5s ease';
          this.el.style.opacity = '1';
          setTimeout(() => { this.el.style.transition = ''; this.el.style.opacity = ''; this.busy = false; }, 520);
        }));
      }, 380);
    },
    off(raw = this.raw) { return raw <= 0 ? 0 : this.MAX * (1 - Math.exp(-raw / this.K)); },
    // set the pull (input px); drawn on the next frame
    set(raw) {
      this.raw = Math.max(0, raw);
      if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
    },
    paint() {
      const off = this.off();
      if (Math.abs(off - this.shown) < 0.05) return;
      this.shown = off;
      this.ground.style.transform = off > 0.05 ? `translateY(${off.toFixed(1)}px)` : '';
      html.classList.toggle('floor-pulling', off > 0.05);
      if (!this.peek) return;
      this.peek.style.setProperty('--pull', off.toFixed(1) + 'px');
      this.peek.style.setProperty('--pf', Math.min(1, off / 46).toFixed(3));
      const ready = off >= this.TH;
      if (ready !== this.ready) {
        this.ready = ready;
        this.peek.classList.toggle('ready', ready);
        if (this.label) this.label.textContent = ready ? 'Release to replay the intro' : 'Pull down to replay the intro';
      }
    },
    // spring back to rest (frame by frame, so a new pull can take over at any moment)
    back() {
      cancelAnimationFrame(this.spring);
      let prev = performance.now();
      const step = (now) => {
        const dt = Math.min(0.05, (now - prev) / 1000); prev = now;
        this.raw *= Math.exp(-dt * 14);
        if (this.raw < 0.5) this.raw = 0;
        this.paint();
        if (this.raw > 0) this.spring = requestAnimationFrame(step);
      };
      this.spring = requestAnimationFrame(step);
    },
    release() { if (this.off() >= this.TH) this.unfold(); else this.back(); },
    input() {
      let atTopSince = scrollY <= 0 ? 0 : Infinity;
      addEventListener('scroll', () => { if (scrollY > 0) atTopSince = Infinity; else if (atTopSince === Infinity) atTopSince = performance.now(); }, { passive: true });
      const restingAtTop = (now) => scrollY <= 0 && now - atTopSince > 220;
      // wheel and trackpad: a gesture is a run of wheel events less than GAP ms apart. There is no "fingers lifted"
      // event for wheels, so the end of the run (momentum included) counts as letting go.
      const GAP = 160;
      let last = 0, pulling = false, idle = 0;
      addEventListener('wheel', (e) => {
        if (!this.folded || this.busy || e.ctrlKey) return;
        const now = performance.now(), fresh = now - last > GAP;
        last = now;
        const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
        if (fresh) pulling = dy < 0 && restingAtTop(now);
        if (!pulling) return;
        if (dy > 0 && this.raw <= 0) { pulling = false; return; }      // turned into a normal scroll down
        e.preventDefault();
        cancelAnimationFrame(this.spring);
        // pulling down follows the rubber band; pushing back up retracts a little faster
        this.set(this.raw - (dy < 0 ? dy : dy * 1.4));
        clearTimeout(idle);
        idle = setTimeout(() => { pulling = false; this.release(); }, GAP);
      }, { passive: false });
      // touch: drag down at the top; touchend is a real release
      let y0 = null, r0 = 0;
      addEventListener('touchstart', (e) => {
        y0 = (this.folded && !this.busy && e.touches.length === 1 && restingAtTop(performance.now())) ? e.touches[0].clientY : null;
        r0 = this.raw;
        if (y0 != null) cancelAnimationFrame(this.spring);
      }, { passive: true });
      addEventListener('touchmove', (e) => {
        if (y0 == null) return;
        const d = e.touches[0].clientY - y0;
        if (d > 0 || this.raw > 0) { e.preventDefault(); this.set(r0 + d); }
        else y0 = null;
      }, { passive: false });
      const end = () => { if (y0 != null && this.raw > 0) this.release(); y0 = null; };
      addEventListener('touchend', end, { passive: true });
      addEventListener('touchcancel', end, { passive: true });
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
    // sound: off until asked for; turning it on restarts the film so the voiceover is heard from its first line
    const snd = v.parentNode.querySelector('.film-sound');
    const syncSnd = () => { if (!snd) return; const on = !v.muted && v.volume > 0; snd.setAttribute('aria-pressed', String(on)); snd.textContent = on ? 'Sound off' : 'Sound on'; };
    if (snd) snd.addEventListener('click', () => {
      const on = v.muted || v.volume === 0;
      v.muted = !on;
      if (on) { if (!v.volume) v.volume = 1; v.currentTime = 0; userPaused = false; v.play().catch(() => {}); }
      syncSnd();
    });
    v.addEventListener('volumechange', syncSnd);
    const frame = v.parentNode;
    new MutationObserver(() => frame.classList.toggle('controls-on', v.controls)).observe(v, { attributes: true, attributeFilter: ['controls'] });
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
