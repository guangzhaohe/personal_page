/* Scroll page driver (scroll.html).

   Scroll position -> story time. The hero part (photo .. metric) is the live engine: every element is drawn by
   Story.seek(t), so the viewer can drag to orbit the 3D at any point; as soon as they scroll again the orbit springs
   back onto the scripted camera path. The closing wall of scenes (the grid shot) is a pre-rendered video
   (assets/scroll/grid.mp4, a key frame every 6 frames) scrubbed by the same scroll.

   Smoothness: nothing can scroll until every asset is fetched and decoded and every hero frame has been drawn once
   (DOM built, label sizes measured, textures uploaded, images decoded); the video is held in memory as a Blob. Story
   time follows the scroll through a critically damped spring, so coarse wheel steps still give a fluid motion, and a
   frame is drawn only when something changed.

   Pacing: each beat has its own scroll rate (config scroll.rates, px per story second x pxPerSec), and each beat lists
   resting points (shots[].rest, seconds into the beat) where its animation has settled. When the viewer stops
   scrolling near one, the page glides onto it (a soft magnet, config scroll.magnet); any input cancels the glide.

   After the relative-depth sweep, a hand drags across the screen and the cloud turns with it, to show that the 3D can
   be orbited; it stops as soon as the viewer drags.

   window.FILM (used by the project page that embeds this film): paused stops the frame loop, layout() re-measures,
   sync() jumps the story to the current scroll position without the spring. */
(async function () {
  'use strict';
  if (window.MAGE_NO_SCROLL) return;
  const M = window.MAGE;
  const q = new URLSearchParams(location.search);
  const html = document.documentElement;
  if (!q.has('glass')) html.classList.add('lg-lite');
  const $ = (s) => document.querySelector(s);
  const loader = $('#loader'), bar = $('.ld-bar i'), step = $('.ld-step');
  const track = $('#track'), root = $('#story'), wall = $('#wall'), intro = $('.sc-intro'), prog = $('.sc-progress i'), hint = $('.sc-drag');
  scrollTo(0, 0);

  // ---- loading. The bar shows elapsed / (elapsed + estimated time left), so it moves at a steady pace whatever is slow:
  // the downloads (bytes from the files' real sizes, at the measured rate) or the warm-up (frames at the measured cost
  // per frame). The warm-up runs while the wall video is still downloading; it does not need it.
  const T0 = performance.now(), sec = () => (performance.now() - T0) / 1000;
  const dl = { total: 0, got: 0, sized: false };        // bytes of every download the loader waits for (sized: the wall video's length is known)
  const warm = { N: 0, n: 0, t0: 0, done: false };       // warm-up frames
  const sizeOf = (u) => fetch(u, { method: 'HEAD' }).then((r) => +r.headers.get('content-length') || 0).catch(() => 0);
  const track_ = async (u, job) => { const n = await sizeOf(u); dl.total += n; const r = await job; dl.got += n; return r; };
  let shown = 0, lastEl = 0;
  function progress() {
    const el = sec(), dt = el - lastEl, rate = dl.got / Math.max(0.25, el);    // bytes per second so far
    lastEl = el;
    const dRem = dl.total > dl.got ? (dl.total - dl.got) / Math.max(rate, 2e5) : 0;
    const per = warm.n ? (performance.now() - warm.t0) / 1000 / warm.n : 0.008;  // seconds per warm-up frame
    const wRem = warm.done ? 0 : (warm.N || 300) * per - (warm.n ? warm.n * per : 0);
    const rem = dl.sized ? Math.max(dRem, wRem) : Math.max(dRem, wRem, 4 + el);   // nothing to go on yet: assume most is left
    const f = Math.min(0.99, el / (el + rem + 0.05));
    // eases toward the estimate; when the estimate falls behind (more left than thought), it keeps creeping instead of
    // stopping, and it never goes backwards
    if (f > shown) shown += (f - shown) * Math.min(1, dt * 3);
    else shown += (0.99 - shown) * dt * 0.04;
    bar.style.width = (shown * 100).toFixed(1) + '%';
    if (window.__ldlog) window.__ldlog.push([+el.toFixed(2), dl.got, dl.total, warm.n, warm.N, +dRem.toFixed(2), +wRem.toFixed(2), +f.toFixed(3), +shown.toFixed(3)]);
    step.textContent = dRem > wRem ? (dl.total - dl.got > 4e6 ? 'Loading the scene wall' : 'Loading the scene') : 'Preparing';
  }
  const tick = setInterval(progress, 100);

  let cfg;
  try { cfg = await (await fetch('config/story.json')).json(); } catch (e) { cfg = await M.load('config', 'config/story.js'); }
  const sc = cfg.scroll || {};

  const story = new M.Story(root, { viewport: true, noGrid: true });
  window.STORY = story;
  const sceneP = track_('data/scenes/' + cfg.hero + '.js', story.setConfig(cfg));
  // fonts
  const fontP = (document.fonts && document.fonts.ready) || Promise.resolve();
  // the closing video, held in memory. It can never hold the page: a failed download, a media error or a browser that
  // never reports the frame ready only means the wall is shown when it can be (the waits below give up after a while)
  const until = (el, ev, ms) => new Promise((r) => {
    const t = setTimeout(() => { console.warn(`scene wall: no ${ev} after ${ms} ms, going on`); r(); }, ms);
    const ok = () => { clearTimeout(t); r(); };
    el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', ok, { once: true });
  });
  const videoP = (async () => {
    const res = await fetch(sc.video || 'assets/scroll/grid.mp4');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const len = +res.headers.get('content-length') || 0;
    dl.total += len; dl.sized = true;
    const rd = res.body.getReader(), parts = [];
    for (;;) {
      const { done: end, value } = await rd.read();
      if (end) break;
      parts.push(value); dl.got += value.length;
    }
    wall.src = URL.createObjectURL(new Blob(parts, { type: 'video/mp4' }));
    if (wall.readyState < 2) await until(wall, 'loadeddata', 8000);
    wall.currentTime = 0;
    await until(wall, 'seeked', 3000);
  })().catch((e) => { console.warn('scene wall could not be loaded:', e); dl.total = dl.got; });
  await sceneP;
  // the source pages shown in the browser window and cards, decoded before the first scroll
  const pageImgs = Object.values(story.pages || {}).map((p) => p.img).filter(Boolean);
  await Promise.all(pageImgs.map((src) => track_(src, M.decoded(src).catch(() => null))));
  await fontP;

  const Tg = story.T.grid.on ? story.T.grid.t0 : story.duration, Td = story.duration;
  // warm-up: draw the whole hero part once (every DOM element laid out, every label measured, every texture on the GPU)
  const dtWarm = 1 / 8;
  warm.N = Math.ceil(Tg / dtWarm); warm.t0 = performance.now();
  let lastYield = performance.now();
  for (let t = 0, i = 0; t < Tg; t += dtWarm, i++) {
    story.seek(t);
    warm.n = i + 1;
    if (performance.now() - lastYield > 40) {                     // the bar keeps moving (and a hidden tab, where
      await Promise.race([M.frames(1), new Promise((r) => setTimeout(r, 50))]);   // frames stop, does not stall it)
      lastYield = performance.now();
    }
  }
  story.seek(0);
  warm.done = true;
  await videoP;
  clearInterval(tick);
  bar.style.width = '100%'; step.textContent = '';
  await M.frames(2);

  // ---- scroll geometry
  const pps = sc.pxPerSec || 120;                  // scroll px per story second (x the beat's rate)
  const rates = sc.rates || {};
  // piecewise-linear scroll <-> time map: one piece per beat, each at its own rate
  const pieces = [];
  { let px = 0; story.segs.forEach((g) => { const k = pps * (rates[g.id || g.which] ?? 1); pieces.push({ t0: g.t0, t1: g.t0 + g.dur, p0: px, k }); px += g.dur * k; }); }
  const totalPx = pieces.length ? pieces[pieces.length - 1].p0 + (pieces[pieces.length - 1].t1 - pieces[pieces.length - 1].t0) * pieces[pieces.length - 1].k : Td * pps;
  const tOfPx = (px) => {
    if (px <= 0) return 0;
    for (const q of pieces) if (px < q.p0 + (q.t1 - q.t0) * q.k) return q.t0 + (px - q.p0) / q.k;
    return Td;
  };
  const pxOfT = (t) => { for (const q of pieces) if (t <= q.t1) return q.p0 + (t - q.t0) * q.k; return totalPx; };
  let introPx = 0, vh = innerHeight;
  function layout() {
    vh = innerHeight;
    introPx = Math.round((sc.intro ?? 0.6) * vh);   // the title screen scrolls away before the story starts
    track.style.height = (introPx + totalPx + vh) + 'px';
    story.fit();
    wall.style.objectFit = story.cover ? 'cover' : 'contain';   // the video crops exactly like the live stage
    ambLayout();
  }

  // ---- blurred edge extension. A window taller (or much wider) than the stage letterboxes it; instead of flat bars,
  // the stage's own edges are mirrored outward and blurred, so the picture fades naturally into the margins. A small
  // copy of what the stage shows (photo, 3D canvas, or the wall video) is composed each drawn frame at 1/10 size,
  // mirrored into the bars and blurred; the stage's edges are feathered into it (html.sc-letterbox, scroll.css).
  const amb = document.createElement('canvas'), ambSrc = document.createElement('canvas'), ambV = document.createElement('canvas');
  amb.className = 'sc-amb'; amb.setAttribute('aria-hidden', 'true');
  track.querySelector('.sc-sticky').insertBefore(amb, root);
  const ac = amb.getContext('2d'), sc2 = ambSrc.getContext('2d'), vc = ambV.getContext('2d');
  const AM = 6;             // margin (canvas px) of mirrored picture around the window, so the blur has no empty edge
  const AK = 0.1, canFilter = typeof ac.filter === 'string' && (() => { ac.filter = 'blur(2px)'; const ok = ac.filter === 'blur(2px)'; ac.filter = 'none'; return ok; })();
  if (!canFilter) amb.classList.add('css-blur');
  let box = null;           // the stage on screen when letterboxed: {x, y, w, h}
  function ambLayout() {
    const vw = root.clientWidth || innerWidth, vh2 = root.clientHeight || innerHeight, k = story.k || 1;
    const w = story.W * k, h = story.H * k, x = (vw - w) / 2, y = (vh2 - h) / 2;
    box = (y > 1 || x > 1) ? { x, y, w, h } : null;
    html.classList.toggle('sc-letterbox', !!box);
    html.classList.toggle('sc-lb-y', !!box && y > 1);
    html.classList.toggle('sc-lb-x', !!box && x > 1);
    if (box) {
      ambV.width = Math.max(2, Math.ceil(vw * AK)); ambV.height = Math.max(2, Math.ceil(vh2 * AK));
      amb.width = ambV.width + 2 * AM; amb.height = ambV.height + 2 * AM;
      const sx = vw / (ambV.width / AK), sy = vh2 / (ambV.height / AK);
      Object.assign(amb.style, { left: (-AM / AK * sx) + 'px', top: (-AM / AK * sy) + 'px', width: (amb.width / AK * sx) + 'px', height: (amb.height / AK * sy) + 'px' });
      ambSrc.width = Math.max(2, Math.round(w * AK)); ambSrc.height = Math.max(2, Math.round(h * AK));
      Object.assign(wall.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    } else Object.assign(wall.style, { left: '', top: '', width: '', height: '' });
  }
  const m2d = (el) => { const s = el.style.transform; try { return s && s !== 'none' ? new DOMMatrix(s) : new DOMMatrix(); } catch (e) { return new DOMMatrix(); } };
  function ambDraw(inWall) {
    if (!box) return;
    const sw = ambSrc.width, sh = ambSrc.height, fx = sw / story.W, fy = sh / story.H;     // stage px -> source px
    sc2.setTransform(1, 0, 0, 1, 0, 0);
    sc2.globalAlpha = 1; sc2.fillStyle = '#f6f7f9'; sc2.fillRect(0, 0, sw, sh);
    try {
      if (inWall) { if (wall.readyState >= 2) sc2.drawImage(wall, 0, 0, sw, sh); }
      else {
        sc2.drawImage(story.canvas, 0, 0, sw, sh);
        const ph = story.photo, op = (+ph.style.opacity || 0) * (+(story.view2d.style.opacity || 1));
        if (op > 0.01 && ph.complete && ph.naturalWidth) {
          const m = m2d(story.view2d), r = story.rect;
          const clip = /inset\(0 0 0 ([\d.]+)%\)/.exec(ph.style.clipPath || '');
          const c = clip ? +clip[1] / 100 : 0;
          sc2.globalAlpha = op;
          sc2.setTransform(m.a * fx, m.b * fy, m.c * fx, m.d * fy, m.e * fx, m.f * fy);
          sc2.drawImage(ph, ph.naturalWidth * c, 0, ph.naturalWidth * (1 - c), ph.naturalHeight, r.x + r.w * c, r.y, r.w * (1 - c), r.h);
          sc2.setTransform(1, 0, 0, 1, 0, 0); sc2.globalAlpha = 1;
        }
        const dim = +story.dim.style.opacity || 0;
        if (dim > 0.01) { sc2.globalAlpha = dim; sc2.fillStyle = '#eef0f3'; sc2.fillRect(0, 0, sw, sh); sc2.globalAlpha = 1; }
      }
    } catch (e) { /* a frame that cannot be read yet: keep the last one */ return; }
    // the window at 1/10 size: the stage, its edges mirrored into the bars
    const W2 = ambV.width, H2 = ambV.height, bx = box.x * AK, by = box.y * AK, bw = box.w * AK, bh = box.h * AK;
    vc.fillStyle = '#f6f7f9'; vc.fillRect(0, 0, W2, H2);
    vc.drawImage(ambSrc, bx, by, bw, bh);
    if (by > 0) {
      const n = Math.min(sh, Math.ceil(by / bh * sh) + 1);
      vc.save(); vc.translate(0, by); vc.scale(1, -1); vc.drawImage(ambSrc, 0, 0, sw, n, bx, 0, bw, by + 1); vc.restore();
      vc.save(); vc.translate(0, by + bh); vc.scale(1, -1); vc.drawImage(ambSrc, 0, sh - n, sw, n, bx, -(H2 - by - bh) - 1, bw, H2 - by - bh + 1); vc.restore();
    }
    if (bx > 0) {
      const n = Math.min(sw, Math.ceil(bx / bw * sw) + 1);
      vc.save(); vc.translate(bx, 0); vc.scale(-1, 1); vc.drawImage(ambSrc, 0, 0, n, sh, 0, by, bx + 1, bh); vc.restore();
      vc.save(); vc.translate(bx + bw, 0); vc.scale(-1, 1); vc.drawImage(ambSrc, sw - n, 0, n, sh, -(W2 - bx - bw) - 1, by, W2 - bx - bw + 1, bh); vc.restore();
    }
    // blurred, with the window mirrored into a margin all round so the blur sees picture, not emptiness, at the edges
    ac.setTransform(1, 0, 0, 1, 0, 0);
    ac.filter = canFilter ? 'blur(4px)' : 'none';
    for (const ix of [-1, 0, 1]) for (const iy of [-1, 0, 1]) {
      ac.setTransform(ix ? -1 : 1, 0, 0, iy ? -1 : 1, AM + (ix < 0 ? 0 : ix > 0 ? 2 * W2 : 0), AM + (iy < 0 ? 0 : iy > 0 ? 2 * H2 : 0));
      ac.drawImage(ambV, 0, 0);
    }
    ac.setTransform(1, 0, 0, 1, 0, 0);
    ac.filter = 'none';
  }
  wall.addEventListener('seeked', () => { if (tCur >= Tg) ambDraw(true); });
  story.photo.addEventListener('load', () => { dirty = true; });
  layout();
  const tOf = (y) => Math.max(0, Math.min(Td, tOfPx(y - introPx)));
  let lastY = -1, tCur = tOf(scrollY), vel = 0, last = performance.now(), dirty = true, lastTarget = tCur, wallT = -1, wallPending = null;

  addEventListener('resize', () => { layout(); dirty = true; });
  window.FILM = { paused: false, layout: () => { layout(); dirty = true; },
    sync: () => { tCur = tOf(scrollY); vel = 0; lastTarget = -1; lastY = -1; dirty = true; },
    yOf: (t) => introPx + pxOfT(t), tOf: (y) => tOf(y) };

  // ---- soft magnet: resting points (title screen, then each beat's shots[].rest)
  // it only ever helps: it carries the page forward in the direction the viewer was scrolling, and pulls back only
  // when the page stopped just past a point (back), so slow scrolling in small steps is never undone
  const mg = Object.assign({ range: 0.42, back: 0.08, delay: 200, dur: 800 }, sc.magnet || {});
  const restT = [];
  story.segs.forEach((g) => ((g.cfg && g.cfg.rest) || []).forEach((r) => restT.push(g.t0 + r)));
  const stops = () => [0].concat(restT.map((t) => Math.round(introPx + pxOfT(t))));
  let glide = null, idleT = 0, held = false, prevY = scrollY, dir = 1;
  const cancelGlide = () => { if (glide) { cancelAnimationFrame(glide.raf); glide = null; prevY = scrollY; } };
  ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach((ev) => addEventListener(ev, cancelGlide, { passive: true }));
  addEventListener('touchstart', () => { held = true; }, { passive: true });
  addEventListener('touchend', () => { held = false; }, { passive: true });
  addEventListener('touchcancel', () => { held = false; }, { passive: true });
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') held = true; }, { passive: true });
  addEventListener('pointerup', () => { held = false; }, { passive: true });
  function magnet() {
    if (glide || held || drag || mg.range <= 0 || (window.FILM && (window.FILM.paused || window.FILM.noMagnet))) return;
    const y = scrollY, end = introPx + pxOfT(Tg);
    if (y > end) return;                                  // the scene wall and the page below scroll freely
    let best = null;
    for (const s of stops()) {
      const d = s - y, ok = d * dir >= 0 ? Math.abs(d) <= mg.range * vh : Math.abs(d) <= mg.back * vh;
      if (ok && (best == null || Math.abs(d) < Math.abs(best - y))) best = s;
    }
    if (best == null) return;
    const d = best - y;
    if (Math.abs(d) < 2) return;
    const y0 = y, t0 = performance.now(), D = mg.dur * Math.min(1, 0.45 + Math.abs(d) / (mg.range * vh));
    const step = (now) => {
      const u = Math.min(1, (now - t0) / D), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      window.scrollTo({ top: Math.round(y0 + d * e), behavior: 'instant' });
      if (u < 1) glide.raf = requestAnimationFrame(step); else { glide = null; prevY = scrollY; }
    };
    glide = { raf: requestAnimationFrame(step) };
  }
  addEventListener('scroll', () => {
    clearTimeout(idleT);
    if (glide) return;
    if (scrollY !== prevY) dir = scrollY > prevY ? 1 : -1;
    prevY = scrollY;
    idleT = setTimeout(magnet, mg.delay);
  }, { passive: true });

  // ---- drag to orbit (hero part only)
  const user = { yaw: 0, pitch: 0 };
  let drag = null, dragged = false;
  root.addEventListener('pointerdown', (e) => {
    if (tCur >= Tg) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw: user.yaw, pitch: user.pitch };
    root.setPointerCapture(e.pointerId); root.classList.add('dragging');
  });
  root.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const k = 1 / (story.k || 1);
    user.yaw = drag.yaw - (e.clientX - drag.x) * k * 0.0032;
    user.pitch = Math.max(-0.9, Math.min(0.9, drag.pitch + (e.clientY - drag.y) * k * 0.0026));
    dragged = true; dirty = true; hint.classList.remove('on'); hand.classList.remove('on');
  });
  const endDrag = (e) => { if (drag && e.pointerId === drag.id) { drag = null; root.classList.remove('dragging'); } };
  root.addEventListener('pointerup', endDrag); root.addEventListener('pointercancel', endDrag);

  // ---- go
  html.classList.remove('loading');
  loader.classList.add('done');

  wall.addEventListener('seeked', () => { if (wallPending != null) { const v = wallPending; wallPending = null; wall.currentTime = v; } });
  const seekWall = (v) => { if (Math.abs(v - wallT) < 1 / 120) return; wallT = v; if (wall.seeking) wallPending = v; else wall.currentTime = v; };
  const lift = (story.T.relative.c.phases || {}).lift || [1.9, 3.6];
  const hintFrom = story.T.relative.t0 + lift[1], hintTo = Tg - 0.5;
  // the hand: right after the relative cloud has lifted, until the beat hands over to the photo again
  const hc = Object.assign({ from: lift[1] - 0.1, to: story.T.relative.dur - 0.5, amp: 0.16, period: 2.4 }, sc.hand || {});
  const handFrom = story.T.relative.t0 + hc.from, handTo = story.T.relative.t0 + hc.to;
  const hand = document.createElement('div');
  hand.className = 'sc-hand';
  hand.innerHTML = '<svg class="sc-hand-arc" viewBox="0 0 240 60"><path d="M20 42 Q120 6 220 42" /><path class="hd" d="M28 30 L18 43 L34 46" /><path class="hd" d="M212 30 L222 43 L206 46" /></svg>' +
    '<svg class="sc-hand-ico" viewBox="0 0 64 64"><path d="M26 34V12a5 5 0 0 1 10 0v17l2-1a5 5 0 0 1 7 3l1 2a5 5 0 0 1 7 4v9c0 9-6 15-15 15h-3c-6 0-10-3-13-8l-8-13a4.6 4.6 0 0 1 7-6z"/></svg>' +
    '<div class="sc-hand-t">Drag to turn the 3D scene</div>';
  root.parentNode.append(hand);
  const handIco = hand.querySelector('.sc-hand-ico');
  let demo = 0;   // 0..1: how strongly the demo orbit is applied (eases in while resting in the hand window)

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (window.FILM && window.FILM.paused) { requestAnimationFrame(frame); return; }
    const target = tOf(scrollY);
    // critically damped spring toward the scroll target
    const w = sc.spring || 9;
    const a = w * w * (target - tCur) - 2 * w * vel;
    vel += a * dt; tCur += vel * dt;
    if (Math.abs(target - tCur) < 1e-4 && Math.abs(vel) < 1e-3) { tCur = target; vel = 0; }
    const moving = tCur !== lastTarget || scrollY !== lastY;
    // the hand demo: while the viewer rests in its window, the cloud sways with the hand
    const inHand = !dragged && tCur > handFrom && tCur < handTo;
    const want = inHand && Math.abs(vel) < 0.08 ? 1 : 0;
    if (want !== demo) { demo = want > demo ? Math.min(1, demo + dt * 1.6) : Math.max(0, demo - dt * 3); dirty = true; }
    const ph = (now / 1000) % hc.period / hc.period, sway = Math.sin(2 * Math.PI * ph);
    if (inHand) handIco.style.transform = `translateX(${(sway * 70).toFixed(1)}px) rotate(${(sway * 8).toFixed(1)}deg)`;
    if (demo > 0) dirty = true;
    // scrolling: the viewer's orbit springs back onto the scripted path
    if (moving && !drag && !demo && (user.yaw || user.pitch)) {
      const d = Math.exp(-dt * (sc.snap || 9));
      user.yaw *= d; user.pitch *= d;
      if (Math.abs(user.yaw) < 1e-4 && Math.abs(user.pitch) < 1e-4) { user.yaw = 0; user.pitch = 0; }
      dirty = true;
    }
    if (moving || dirty) {
      lastTarget = tCur; lastY = scrollY; dirty = false;
      const inWall = tCur >= Tg;
      if (!inWall) {
        const dy = demo ? demo * demo * (3 - 2 * demo) * hc.amp * -sway : 0;
        story.userCam = (user.yaw || user.pitch || dy) ? { yaw: user.yaw + dy, pitch: user.pitch } : null;
        story.seek(tCur);
      } else seekWall(Math.min(wall.duration || 0, tCur - Tg));
      wall.style.opacity = inWall ? 1 : 0;
      root.style.visibility = inWall ? 'hidden' : 'visible';
      ambDraw(inWall);
      prog.style.transform = `scaleX(${(tCur / Td).toFixed(4)})`;
      const y = scrollY, f = Math.min(1, y / Math.max(1, introPx));
      intro.style.opacity = (1 - f).toFixed(3);
      intro.style.transform = `translateY(${(-f * 40).toFixed(1)}px) scale(${(1 + f * 0.04).toFixed(4)})`;
      intro.classList.toggle('gone', f > 0.3);           // faded title: its links must not catch clicks any more
      hand.classList.toggle('on', inHand);
      hint.classList.toggle('on', !dragged && !inHand && tCur > hintFrom && tCur < hintTo);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
