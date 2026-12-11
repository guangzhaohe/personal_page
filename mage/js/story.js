/* Story engine v2: one continuous, deterministic film of the agent on a real accepted case, then a matrix of
   every accepted case. Everything on screen is a pure function of the global time t (seek(t)), so the same page is
   the project website player, the editor preview and the video source (tools/render.py screenshots each frame).

   Beats (config.shots, in order): photo -> relative (depth lifts into 3D) -> first (one object, its endpoints and
   dimension) -> search (the real source webpage scrolls and zooms to the size) -> vote (real size / measured size
   becomes a likelihood curve) -> more (the other objects join, faster and faster, the camera pulls out) -> fit (all
   votes + the depth model's prior -> one scale; the marker sits exactly on the posterior peak = the final scale)
   -> metric (labels turn metric, the cloud orbits) -> grid (zoom out over all accepted scenes labelling themselves).

   Stage: fixed 1920x1080 logical canvas, CSS-scaled to its container. World: the photo camera frame (OpenCV), in the
   agent's relative depth units; the projection is built from the photo intrinsics and the current 2D view, so at the
   home pose the point cloud lands exactly on the photo. Rulers and labels are drawn in screen coordinates and placed
   by a small solver so that no two labels overlap. */
(function () {
  'use strict';
  const M = window.MAGE;
  const T = window.THREE;
  const { h, s: svgEl } = M.ui;

  // ------------------------------------------------------------------------------------------------ helpers
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const easeOut = (t) => { t = clamp(t); return 1 - Math.pow(1 - t, 3); };
  const easeIn = (t) => { t = clamp(t); return t * t * t; };
  const back = (t, k = 1.7) => { t = clamp(t); const c3 = k + 1; return 1 + c3 * Math.pow(t - 1, 3) + k * Math.pow(t - 1, 2); };
  const span = (t, a, d) => clamp((t - a) / Math.max(1e-6, d));            // 0 before a, 1 after a + d
  const deep = (o) => JSON.parse(JSON.stringify(o));
  function merge(a, b) {
    if (b == null) return deep(a);
    if (Array.isArray(a) || Array.isArray(b) || typeof a !== 'object' || typeof b !== 'object' || a === null) return deep(b);
    const o = deep(a);
    for (const k of Object.keys(b)) o[k] = k in o ? merge(o[k], b[k]) : deep(b[k]);
    return o;
  }
  function fmtLen(m) {
    if (m == null || !isFinite(m)) return '?';
    if (m < 0.01) return (m * 1000).toFixed(1) + ' mm';
    if (m < 1) return (m * 100).toFixed(1) + ' cm';
    if (m < 10) return m.toFixed(2) + ' m';
    return m.toFixed(1) + ' m';
  }
  function fmtCm(m) { const c = m * 100; return (c >= 100 ? c.toFixed(0) : c.toFixed(2).replace(/0$/, '').replace(/\.0$/, '')) + ' cm'; }
  const sig3 = (x) => (x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toPrecision(2));
  const pct = (x) => (100 * x).toFixed(1) + '%';

  // Student-t / gaussian log-likelihood in theta (log scale), exactly as the optimizer (build_library.loglik)
  function lgamma(x) {
    const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
    x -= 1; let a = c[0]; const t = x + g + 0.5;
    for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }
  function loglik(theta, term) {
    const r = theta - term.c, s = term.s;
    if (term.fam === 'gaussian') return -0.5 * Math.log(2 * Math.PI * s * s) - r * r / (2 * s * s);
    const nu = term.nu;
    return lgamma((nu + 1) / 2) - lgamma(nu / 2) - 0.5 * Math.log(nu * Math.PI) - Math.log(s) - (nu + 1) / 2 * Math.log1p(r * r / (nu * s * s));
  }

  // rectangles {x, y, w, h}
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const outside = (a, R) => a.w * a.h - overlap(a, R);
  const lerpRect = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });

  // ------------------------------------------------------------------------------------------------ shaders
  // uLift: 0 = every point pushed along its ray onto one plane (a flat depth map that projects exactly onto the photo),
  // 1 = true depth. uSweep: image u of the scan bar (< -0.5 = off): left of it the depth colours, plus a glow at the bar.
  const VERT = `
    attribute float foot; attribute float edge; attribute vec3 rgb; attribute vec3 dcol; attribute vec3 ecol;
    uniform float projScale; uniform float boost; uniform float uK; uniform float uMix; uniform float uErr; uniform float uEdge;
    uniform float uLift; uniform float uZref; uniform float uSweep; uniform float uFx; uniform float uCx;
    varying vec3 vColor;
    void main() {
      float u = position.x / position.z * uFx + uCx;
      float sw = uSweep < -0.5 ? 1.0 : smoothstep(uSweep + 0.003, uSweep - 0.003, u);
      float glow = uSweep < -0.5 ? 0.0 : exp(-pow((u - uSweep) / 0.012, 2.0));
      vColor = mix(mix(mix(rgb, dcol, uMix * sw), ecol, uErr), vec3(1.0), 0.75 * glow);
      vec3 p = position * (mix(uZref, position.z, uLift) / position.z);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(boost * foot * uK * projScale / max(1e-4, -mv.z) * mix(uZref / position.z, 1.0, uLift), 1.0, 18.0);
      // flying pixels across depth edges: fill the seams straight on, gone once the view turns
      if (edge > 0.5) { if (uEdge < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); else gl_PointSize *= uEdge; }
    }`;
  const FRAG = `
    varying vec3 vColor; uniform float uAlpha;
    void main() {
      vec2 c = gl_PointCoord - 0.5; if (dot(c, c) > 0.25) discard;
      gl_FragColor = vec4(vColor, uAlpha);
    }`;

  // ------------------------------------------------------------------------------------------------ data
  async function loadScene(id, opt = {}) {
    const S = await M.load('scene/' + id, 'data/scenes/' + id + '.js');
    S._opt = opt;
    if (S._ready) return S;
    S.D = await M.decodeDepth(S.depth.rel);
    S.G = await M.decodeDepth(S.depth.gt);
    S.img = await M.decoded(S.image);
    const c = document.createElement('canvas'); c.width = S.D.w; c.height = S.D.h;
    const g = c.getContext('2d'); g.drawImage(S.img, 0, 0, S.D.w, S.D.h);
    S.cloud = buildCloud(S, g.getImageData(0, 0, S.D.w, S.D.h).data);
    S.rulers.forEach((r) => {
      const z0 = M.depthAt(S.D, r.p0[0], r.p0[1], 2) || S.rel_median, z1 = M.depthAt(S.D, r.p1[0], r.p1[1], 2) || S.rel_median;
      r.A = M.unproject(S.K, r.p0[0], r.p0[1], z0); r.B = M.unproject(S.K, r.p1[0], r.p1[1], z1);
    });
    S._ready = true;
    return S;
  }
  async function loadPages() {
    try { const list = await M.load('pages', 'data/pages/index.js'); const o = {}; list.forEach((e) => { o[e.key] = e; }); return o; }
    catch (e) { return {}; }
  }
  let GRID = null;
  async function loadGrid() {
    if (GRID) return GRID;
    let G;
    try { G = await M.load('grid', 'data/grid/index.js'); } catch (e) { return null; }
    G.atl = [[], []];
    const jobs = [];
    for (let a = 0; a < G.atlases; a++) {
      const k = String(a).padStart(2, '0');
      jobs.push(M.decoded(`data/grid/atlas_rgb_${k}.jpg`).then((im) => { G.atl[0][a] = im; }));
      jobs.push(M.decoded(`data/grid/atlas_dep_${k}.jpg`).then((im) => { G.atl[1][a] = im; }));
    }
    G.tiles.forEach((t) => {
      if (!t.hi) return;
      t.imH = [null, null];
      jobs.push(M.decoded(`data/grid/hi/${t.id}_rgb.jpg`).then((im) => { t.imH[0] = im; }).catch(() => { t.imH = null; }));
      jobs.push(M.decoded(`data/grid/hi/${t.id}_dep.jpg`).then((im) => { if (t.imH) t.imH[1] = im; }).catch(() => { t.imH = null; }));
    });
    await Promise.all(jobs);
    GRID = G;
    return G;
  }

  function buildCloud(S, rgba) {
    const D = S.D, G = S.G, K = S.K, n = D.d.length, sc = S.scale.final;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), dcol = new Float32Array(n * 3), ecol = new Float32Array(n * 3), foot = new Float32Array(n), edge = new Float32Array(n);
    const range = M.percentileRange(D, 0.02, 0.98), l0 = Math.log(range[0]), l1 = Math.log(range[1]);
    // display-only cleanup: "flying pixels" (interpolated depths smeared across a depth edge) are dropped, so the
    // cloud's silhouettes are sharp when it turns; a pixel goes when its (2r+1)^2 window spans a relative depth jump
    // larger than edgeCull. Nothing measured uses the cloud.
    const ec = (S._opt && S._opt.edgeCull) ?? 0, er = (S._opt && S._opt.edgeRadius) ?? 2;
    let keep = null;
    if (ec > 0) {
      keep = new Uint8Array(n).fill(1);
      for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) {
        const i = y * D.w + x, z = D.d[i];
        if (!(z > 0)) continue;
        let lo = z, hi = z;
        for (let dy = -er; dy <= er; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= D.h) continue;
          for (let dx = -er; dx <= er; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= D.w) continue;
            const v = D.d[yy * D.w + xx]; if (!(v > 0)) continue;
            if (v < lo) lo = v; else if (v > hi) hi = v;
          }
        }
        keep[i] = (hi - lo) / z <= ec ? 1 : 0;
      }
    }
    let k = 0;
    for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) {
      const i = y * D.w + x, z = D.d[i];
      if (!(z > 0)) continue;
      edge[k] = keep && !keep[i] ? 1 : 0;
      const u = (x + .5) / D.w, v = (y + .5) / D.h;
      pos[k * 3] = (u - K.cx) / K.fx * z; pos[k * 3 + 1] = (v - K.cy) / K.fy * z; pos[k * 3 + 2] = z;
      const o = i * 4;
      col[k * 3] = rgba[o] / 255; col[k * 3 + 1] = rgba[o + 1] / 255; col[k * 3 + 2] = rgba[o + 2] / 255;
      const c = M.cmap((Math.log(z) - l0) / (l1 - l0));
      dcol[k * 3] = c[0] / 255; dcol[k * 3 + 1] = c[1] / 255; dcol[k * 3 + 2] = c[2] / 255;
      let e = -1;
      if (G.w === D.w && G.h === D.h && G.d[i] > 0) e = Math.abs(sc * z - G.d[i]) / G.d[i];
      if (e < 0) { ecol[k * 3] = col[k * 3] * .5 + .4; ecol[k * 3 + 1] = col[k * 3 + 1] * .5 + .4; ecol[k * 3 + 2] = col[k * 3 + 2] * .5 + .4; }
      else { const t = clamp(e / 0.15); ecol[k * 3] = lerp(0.85, 0.90, t); ecol[k * 3 + 1] = lerp(0.95, 0.28, t); ecol[k * 3 + 2] = lerp(0.88, 0.30, t); }
      const lat = z / (K.fx * D.w);
      let step = 0;
      const zd = y + 1 < D.h ? D.d[i + D.w] : 0, zr = x + 1 < D.w ? D.d[i + 1] : 0;
      if (zd > 0 && Math.abs(zd - z) < 0.06 * z) step = Math.max(step, Math.abs(zd - z));
      if (zr > 0 && Math.abs(zr - z) < 0.06 * z) step = Math.max(step, Math.abs(zr - z));
      foot[k] = Math.min(2.5 * lat, Math.max(lat, step * 0.75));
      k++;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos.subarray(0, k * 3), 3));
    geo.setAttribute('rgb', new T.BufferAttribute(col.subarray(0, k * 3), 3));
    geo.setAttribute('dcol', new T.BufferAttribute(dcol.subarray(0, k * 3), 3));
    geo.setAttribute('ecol', new T.BufferAttribute(ecol.subarray(0, k * 3), 3));
    geo.setAttribute('foot', new T.BufferAttribute(foot.subarray(0, k), 1));
    geo.setAttribute('edge', new T.BufferAttribute(edge.subarray(0, k), 1));
    geo.computeBoundingSphere();
    const mat = new T.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true,
      uniforms: { projScale: { value: 1000 }, boost: { value: 2.3 }, uK: { value: 1 }, uMix: { value: 0 }, uErr: { value: 0 }, uAlpha: { value: 1 }, uEdge: { value: 1 },
        uLift: { value: 1 }, uZref: { value: S.rel_median }, uSweep: { value: -1 }, uFx: { value: K.fx }, uCx: { value: K.cx } },
    });
    return new T.Points(geo, mat);
  }

  // ------------------------------------------------------------------------------------------------ player
  class Story {
    constructor(root, opts = {}) {
      this.root = root; this.opts = opts;
      this.t = 0; this.playing = false; this.listeners = new Set();
      this.stage = h('div', { class: 'st-stage' });
      this.gridCanvas = h('canvas', { class: 'st-grid' });
      this.hero = h('div', { class: 'st-hero' });             // everything of the hero scene (scaled into its tile at the end)
      this.canvas = h('canvas', { class: 'st-gl' });
      this.photo = h('img', { class: 'st-photo', alt: '' });
      this.dim = h('div', { class: 'st-dim' });
      this.imgLayer = h('div', { class: 'st-imglayer' });      // image-normalized (masks)
      this.view2d = h('div', { class: 'st-view' });            // 2D zoom/focus transform of photo + masks
      this.view2d.append(this.photo, this.imgLayer);
      this.rl = h('div', { class: 'st-rl' });                  // rulers + labels in screen coordinates
      this.rlSvg = svgEl('svg', { class: 'st-rlsvg' });
      this.rlHtml = h('div', { class: 'st-rlhtml' });
      this.rl.append(this.rlSvg, this.rlHtml);
      this.hero.append(this.canvas, this.view2d, this.dim, this.rl);
      this.ui = h('div', { class: 'st-ui' });
      this.stage.append(this.gridCanvas, this.hero, this.ui);
      root.append(this.stage);
      this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
      this.renderer.outputColorSpace = T.SRGBColorSpace;
      this.scene3 = new T.Scene();
      this.cam = new T.PerspectiveCamera(50, 16 / 9, 0.001, 5000);
      this.cam.up.set(0, -1, 0);
      this.sizeCache = new Map();
      if ('ResizeObserver' in window) new ResizeObserver(() => this.fit()).observe(root);
    }

    on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    emit(ev) { this.listeners.forEach((f) => f(ev, this)); }

    async setConfig(cfg) {
      this.cfg = cfg;
      const st = cfg.stage;
      this.W = st.width; this.H = st.height;
      Object.assign(this.stage.style, { width: this.W + 'px', height: this.H + 'px', background: st.background });
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(this.W, this.H, false);
      this.gridCanvas.width = this.W; this.gridCanvas.height = this.H;
      this.applyStyleVars();
      if (document.fonts && document.fonts.load) await Promise.all([400, 600, 700, 800].map((w) => document.fonts.load(`${w} 40px '${cfg.style.font}'`).catch(() => null)));
      const [S, pages, grid] = await Promise.all([loadScene(cfg.hero, { edgeCull: cfg.style.edgeCull ?? 0, edgeRadius: cfg.style.edgeRadius ?? 2 }), loadPages(), this.opts.noGrid ? null : loadGrid()]);
      this.pages = pages; this.gridData = grid;
      this.buildTimeline();
      this.build(S);
      this.fit();
      await this.seek(clamp(this.t, 0, this.duration));
      this.emit('config');
    }

    applyStyleVars() {
      const s = this.cfg.style, r = this.stage.style;
      r.setProperty('--st-ink', s.ink); r.setProperty('--st-accent', s.accent);
      r.setProperty('--st-cap', s.captionSize + 'px'); r.setProperty('--st-sub', s.subSize + 'px');
      r.setProperty('--st-font', `'${s.font}', system-ui, sans-serif`);
      r.setProperty('--st-label', (s.labelSize || 24) + 'px');
    }

    fit() {
      if (!this.W) return;
      if (this.opts.viewport) { // scroll page: the stage fills the viewport (contain), centred
        // the stage fills the window (cover) for landscape windows, so there are no bars; the part cropped away is
        // recorded in this.safe and the overlays (caption, plot, badge, labels) keep inside what is visible.
        // Portrait / extreme windows fall back to showing the whole stage (contain).
        const vw = this.root.clientWidth || innerWidth, vh = this.root.clientHeight || innerHeight, a = vw / vh;
        this.cover = a >= 1.25 && a <= 2.4;
        const k = this.cover ? Math.max(vw / this.W, vh / this.H) : Math.min(vw / this.W, vh / this.H);
        this.k = k;
        const x0 = Math.max(0, (this.W * k - vw) / 2 / k), y0 = Math.max(0, (this.H * k - vh) / 2 / k);
        const prev = this.safe;
        this.safe = { x0, y0, x1: this.W - x0, y1: this.H - y0 };
        if (!prev || Math.abs(prev.x0 - x0) > 0.5 || Math.abs(prev.y0 - y0) > 0.5) (this.viewKeys || []).forEach((kk) => { kk._v = null; });
        this.stage.style.transform = `translate(${(vw - this.W * k) / 2}px, ${(vh - this.H * k) / 2}px) scale(${k})`;
        return;
      }
      const w = this.root.clientWidth || this.W;
      const k = this.opts.render ? 1 : w / this.W;
      this.k = k;
      this.stage.style.transform = `scale(${k})`;
      this.root.style.height = this.H * k + 'px';
    }

    // ---------------------------------------------------------------------------------- timeline
    buildTimeline() {
      const c = this.cfg, segs = [];
      let t = 0;
      if (c.intro && c.intro.enabled) { segs.push({ kind: 'title', which: 'intro', t0: t, dur: c.intro.dur }); t += c.intro.dur; }
      this.T = {};
      c.shots.forEach((sh) => {
        const on = sh.enabled !== false && !(sh.videoOnly && this.opts.viewport);
        const d = on ? sh.dur : 0;
        this.T[sh.id] = { t0: t, t1: t + d, dur: d, c: sh, on };
        if (on) segs.push({ kind: 'shot', id: sh.id, shot: sh.id, scene: c.hero, cfg: sh, t0: t, dur: d });
        t += d;
      });
      for (const id of ['open', 'photo', 'relative', 'first', 'search', 'vote', 'more', 'fit', 'metric', 'grid']) {
        if (!this.T[id]) this.T[id] = { t0: t, t1: t, dur: 0, c: {}, on: false };
      }
      this.segs = segs; this.duration = t;
    }
    segAt(t) {
      for (const s of this.segs) if (t < s.t0 + s.dur) return s;
      return this.segs[this.segs.length - 1];
    }
    shot(id) { return this.T[id]; }

    // ---------------------------------------------------------------------------------- build (hero DOM + schedule)
    build(S) {
      const cfg = this.cfg, style = cfg.style;
      if (this.S && this.S !== S) this.scene3.remove(this.S.cloud);
      this.S = S;
      this.scene3.add(S.cloud);
      this.photo.src = S.image;
      this.imgLayer.innerHTML = ''; this.rlSvg.innerHTML = '';
      this.bar = h('div', { class: 'st-bar' }); this.rlHtml.innerHTML = ''; this.ui.innerHTML = '';
      this.rlSvg.setAttribute('viewBox', `0 0 ${this.W} ${this.H}`);
      const ar = S.W / S.H, sar = this.W / this.H;
      // the photo covers the 16:9 frame (no side strips); what falls outside is cropped evenly
      const rw = ar > sar ? this.H * ar : this.W, rh = ar > sar ? this.H : this.W / ar;
      this.rect = { x: (this.W - rw) / 2, y: (this.H - rh) / 2, w: rw, h: rh };
      for (const el of [this.photo, this.imgLayer]) Object.assign(el.style, { left: this.rect.x + 'px', top: this.rect.y + 'px', width: rw + 'px', height: rh + 'px' });
      M.ui.ensureDefs();
      this.imgLayer.append(this.bar);

      // ----- display-only endpoint corrections (config.rulerFix, by ruler index): the endpoints move onto the object's
      // visible edges, each keeping its original depth; every number (lengths, sizes, scale) stays as the agent found it
      const fix = cfg.rulerFix || {};
      S.rulers.forEach((r, i) => {
        if (!r._orig) r._orig = { p0: r.p0, p1: r.p1, A: r.A, B: r.B };
        const f = fix[i], o = r._orig;
        if (f) Object.assign(r, { p0: f.p0, p1: f.p1, A: M.unproject(S.K, f.p0[0], f.p0[1], o.A[2]), B: M.unproject(S.K, f.p1[0], f.p1[1], o.B[2]) });
        else Object.assign(r, { p0: o.p0, p1: o.p1, A: o.A, B: o.B });
      });
      // ----- objects: one per track that has rulers in the fit, in the configured order
      const fitR = S.rulers.map((r, i) => Object.assign(r, { idx: i })).filter((r) => r.in_fit);
      const tracks = [...new Set(fitR.map((r) => r.track))];
      const auto = tracks.slice().sort((a, b) => {
        const pa = this.pages[`${S.id}__${a}`] ? 1 : 0, pb = this.pages[`${S.id}__${b}`] ? 1 : 0;
        return pb - pa || fitR.filter((r) => r.track === b).length - fitR.filter((r) => r.track === a).length;
      });
      const order = (cfg.objects && cfg.objects.length ? cfg.objects.filter((x) => tracks.includes(x)) : []);
      auto.forEach((x) => { if (!order.includes(x)) order.push(x); });
      this.objs = order.map((tid, k) => {
        const o = S.objects.find((x) => x.track === tid) || { track: tid, name: tid, mask: null };
        const rec = (S.knowledge[tid] || []).find((x) => x.valid) || (S.knowledge[tid] || [])[0] || null;
        const rulers = fitR.filter((r) => r.track === tid).sort((a, b) => (b.supporting - a.supporting) || (b.rel_m - a.rel_m));
        return { k, tid, o, rec, rulers, page: this.pages[`${S.id}__${tid}`] || null };
      });

      // ----- masks (image layer): each object's outline as a vector path (sharp at any zoom): a light tint inside, an
      // outline that traces itself when the object is found
      this.maskSvg = svgEl('svg', { class: 'st-masks', viewBox: `0 0 ${S.W} ${S.H}`, preserveAspectRatio: 'none' });
      this.imgLayer.append(this.maskSvg);
      this.objs.forEach((ob) => {
        if (!ob.o.mask) return;
        const d = ob.o.mask.path;
        if (d) {
          const g = svgEl('g', { class: 'st-mk', style: `--c:${style.maskColor}` });
          const fill = svgEl('path', { d, class: 'st-mk-fill' }), rim = svgEl('path', { d, class: 'st-mk-rim' }), line = svgEl('path', { d, class: 'st-mk-line' });
          g.append(fill, rim, line); this.maskSvg.append(g);
          ob.mk = { g, fill, rim, line, len: line.getTotalLength() || 0 };
        }
        const dispName = (cfg.nameFix && cfg.nameFix[ob.tid]) || ob.o.name;
        ob._dispName = dispName;
        ob.tag = h('span', { class: 'st-txt st-tag-obj', style: { '--c': style.ink } }, dispName);
        this.rlHtml.append(ob.tag);
      });

      // ----- rulers (screen layer)
      this.rulers = [];
      this.objs.forEach((ob) => ob.rulers.forEach((r, j) => {
        const color = style.dimColors[r.dimension] || style.accent;
        const g = svgEl('g', { class: 'st-r' });
        const lead = svgEl('line', { class: 'st-lead', stroke: color });
        const halo = svgEl('line', { class: 'st-halo', stroke: '#ffffff' });
        const line = svgEl('line', { class: 'st-line', stroke: color });
        g.append(lead, halo, line);
        this.rlSvg.append(g);
        const b0 = h('span', { class: 'st-ep', style: { '--c': color } });
        const b1 = h('span', { class: 'st-ep', style: { '--c': color } });
        const pill = h('span', { class: 'st-txt st-rpill', style: { '--c': color } });
        this.rlHtml.append(b0, b1, pill);
        this.rulers.push({ r, ob, j, color, g, lead, halo, line, b0, b1, pill, term: S.terms.find((t) => t.ruler === r.idx) });
      }));
      // the "? m" ruler of the relative beat: the hero object's first ruler
      const allR = this.objs.flatMap((ob) => ob.rulers);
      const plen = (r) => Math.hypot((r.p1[0] - r.p0[0]) * S.W, (r.p1[1] - r.p0[1]) * S.H);
      const q0 = allR.length ? allR.reduce((a, b) => (plen(b) > plen(a) ? b : a)) : null;
      if (q0) {
        const g = svgEl('g', { class: 'st-r' });
        const halo = svgEl('line', { class: 'st-halo', stroke: '#ffffff' }), line = svgEl('line', { class: 'st-line dashed', stroke: style.ink });
        g.append(halo, line); this.rlSvg.append(g);
        const pill = h('span', { class: 'st-txt st-rpill', style: { '--c': style.ink } }, '? m');
        this.rlHtml.append(pill);
        this.qr = { r: q0, g, halo, line, pill };
      } else this.qr = null;

      // ----- browser window (hero object) and mini source cards (the others)
      this.buildBrowser();
      this.objs.slice(1).forEach((ob) => this.buildCard(ob));
      // ----- plot
      this.buildPlot();
      // ----- fly pills (real sizes travelling to the plot)
      this.flies = [];
      this.objs.forEach((ob) => ob.rulers.forEach((r) => {
        const color = style.dimColors[r.dimension] || style.accent;
        const el = h('span', { class: 'st-txt st-fly', style: { '--c': color } }, ob.k === 0 ? `real ${r.dimension} ${fmtCm(r.searched_m)}` : fmtCm(r.searched_m));
        this.ui.append(el);
        this.flies.push({ ob, r, el });
      }));
      // ----- badge, captions, titles
      const bestM = S.metrics.moge2_absrel ?? S.metrics.moge3_absrel;
      this.badge = h('div', { class: 'st-badge lg' },
        h('div', { class: 'st-badge-row' }, h('span', { class: 'st-badge-k' }, 'Best metric depth model'), h('span', { class: 'st-badge-v bad' }, h('small', {}, 'AbsRel '), pct(bestM))),
        h('div', { class: 'st-badge-row' }, h('span', { class: 'st-badge-k' }, 'With Accidental Rulers'), h('span', { class: 'st-badge-v good' }, h('small', {}, 'AbsRel '), pct(S.metrics.agent_absrel))));
      this.ui.append(this.badge);
      this.cap = h('div', { class: 'st-caption lg', 'data-edit': 'style.captionX,style.captionY' }, h('div', { class: 'st-cap-main' }), h('div', { class: 'st-cap-sub' }));
      this.ui.append(this.cap);
      const titleLogos = this.opts.titleLogos ? h('div', { class: 'st-title-logos' },
        h('span', { class: 'st-aff' },
          h('img', { class: 'logo-dm', src: 'assets/logos/deepmind_symbol.svg', alt: '' }),
          h('img', { class: 'logo-gdm', src: 'assets/logos/google_deepmind.svg', alt: 'Google DeepMind' })),
        h('span', { class: 'st-aff' },
          h('img', { class: 'logo-seal', src: 'assets/logos/cornell_seal.png', alt: '' }),
          h('img', { class: 'logo-cu', src: 'assets/logos/cornell_wordmark.svg', alt: 'Cornell University' }))) : null;
      this.title = h('div', { class: 'st-title lg' }, h('div', { class: 'st-title-main' }), h('div', { class: 'st-title-sub' }), titleLogos);
      this.ui.append(this.title);
      this.counter = h('div', { class: 'st-counter lg' });
      this.ui.append(this.counter);

      this.schedule();
      this.buildGrid();
      if (M.glass) M.glass.scan(this.stage);
    }

    // ---------------------------------------------------------------------------------- schedule
    schedule() {
      const T = this.T, c = this.cfg;
      const F = T.first, Sx = T.search, V = T.vote, Mo = T.more, Fi = T.fit;
      const fc = F.c || {}, mc = Mo.c || {};
      // the hero object: slow and explained
      const o0 = this.objs[0];
      if (o0) {
        const rs = fc.rulerStart ?? 1.0, rg = fc.rulerGap ?? 1.4, rd = fc.rulerDur ?? 1.2;
        o0.t = { focus: F.t0, mask: F.t0 + (fc.maskAt ?? 0.35), tagIn: F.t0 + 0.5, tagOut: Sx.t0 + 0.3, settle: V.t1,
          rulers: o0.rulers.map((r, i) => ({ t0: F.t0 + rs + i * rg, d: rd })),
          show: V.t0 + (V.c.showAt ?? 0.1), fly: [V.t0 + (V.c.flyAt ?? 1.2), (V.c.flyDur ?? 0.9)],
          curve: [V.t0 + (V.c.flyAt ?? 1.2) + (V.c.flyDur ?? 0.9) - 0.1, 0.9] };
      }
      // the others: geometric speed-up, overlapping
      const rest = this.objs.slice(1), n = rest.length;
      if (n) {
        const r = mc.accel ?? 0.66, ov = mc.overlap ?? 0.55;
        const d = rest.map((_, k) => Math.pow(r, k));
        const st = [0]; for (let k = 1; k < n; k++) st.push(st[k - 1] + ov * d[k - 1]);
        const end = st[n - 1] + d[n - 1], fill = (mc.fill ?? 0.9) * Mo.dur, f = fill / end;
        rest.forEach((ob, k) => {
          const b = Mo.t0 + st[k] * f, D = d[k] * f;
          ob.D = D;
          ob.t = { focus: b, mask: b + 0.04 * D, tagIn: b + 0.06 * D, tagOut: b + 0.9 * D, settle: b + D,
            rulers: ob.rulers.map((_, i) => ({ t0: b + 0.12 * D + i * 0.1 * D, d: 0.32 * D })),
            card: [b + 0.28 * D, b + 0.86 * D], fly: [b + 0.6 * D, 0.26 * D], curve: [b + 0.82 * D, Math.max(0.25, 0.3 * D)] };
        });
      }
      // view keyframes: {t, dur, B (objects whose union is framed, or null = whole image), region}
      const keys = [{ t: -1, dur: 0, B: null, reg: 'full' }];
      if (o0) {
        keys.push({ t: F.t0 + 0.05, dur: fc.focusDur ?? 1.1, B: [o0], reg: 'full', fill: fc.fill ?? 0.42 });
        keys.push({ t: V.t0, dur: 0.8, B: [o0], reg: 'left', fill: V.c.fill ?? fc.fill ?? 0.42 });
        rest.forEach((ob, k) => keys.push({ t: ob.t.focus, dur: Math.min(1.0, 0.55 * ob.D + 0.2), B: this.objs.slice(0, k + 2), reg: 'left', fill: mc.fill2 ?? 0.6 }));
        keys.push({ t: Fi.t0, dur: 0.9, B: this.objs, reg: 'left', fill: Fi.c.fill ?? 0.75 });
      }
      keys.push({ t: T.metric.t0 + (T.metric.c.viewAt ?? 0.7), dur: 1.0, B: null, reg: 'full' });
      this.viewKeys = keys;
    }

    // ---------------------------------------------------------------------------------- 2D view
    region(name) { // in stage px, inside the visible (safe) part of the stage
      const sf = this.safeArea();
      let r = { x: 0, y: 0, w: this.W, h: this.H };
      if (name === 'left') { const q = this.cfg.style.leftRegion || [30, 150, 1110, 900]; r = { x: q[0], y: q[1], w: q[2], h: q[3] }; }
      const x0 = Math.max(r.x, sf.x0), y0 = Math.max(r.y, sf.y0), x1 = Math.min(r.x + r.w, sf.x1), y1 = Math.min(r.y + r.h, sf.y1);
      return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    }
    keyView(k) {
      // every view keeps the photo covering the whole visible frame: z >= cover, and F is clamped so no edge shows
      const R = this.region(k.reg), rect = this.rect, sf = this.safeArea();
      const zCover = Math.max((sf.x1 - sf.x0) / rect.w, (sf.y1 - sf.y0) / rect.h);
      const C = [R.x + R.w / 2, R.y + R.h / 2];
      const fit = (z, Fx, Fy) => {
        const x0 = rect.x + (C[0] - sf.x0) / z, x1 = rect.x + rect.w - (sf.x1 - C[0]) / z;
        const y0 = rect.y + (C[1] - sf.y0) / z, y1 = rect.y + rect.h - (sf.y1 - C[1]) / z;
        return { z, F: [x0 <= x1 ? clamp(Fx, x0, x1) : (x0 + x1) / 2, y0 <= y1 ? clamp(Fy, y0, y1) : (y0 + y1) / 2], C };
      };
      if (!k.B) return fit(zCover, rect.x + rect.w / 2, rect.y + rect.h / 2);
      const bb = k.B.reduce((b, ob) => { const q = ob.o.mask ? ob.o.mask.bbox : [0, 0, 1, 1]; return [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])]; }, [1, 1, 0, 0]);
      const bw = (bb[2] - bb[0]) * rect.w, bh = (bb[3] - bb[1]) * rect.h;
      const zmax = this.cfg.style.focusZoomMax ?? 3;
      const z = clamp((k.fill ?? 0.5) * Math.min(R.w / Math.max(1, bw), R.h / Math.max(1, bh)), zCover, Math.max(zCover, zmax));
      return fit(z, rect.x + (bb[0] + bb[2]) / 2 * rect.w, rect.y + (bb[1] + bb[3]) / 2 * rect.h);
    }
    viewAt(t) { // keyframed view, then a slow drift so the picture never stands still
      const v = this.viewKeyed(t), d = this.cfg.style.drift ?? 1;
      if (!d) return v;
      // zoom s >= 1 about a slowly wandering screen point P keeps the photo covering the frame
      const s = 1 + d * (0.035 + 0.025 * Math.sin(2 * Math.PI * t / 13 + 0.4));
      const sf = this.safeArea(), sw = sf.x1 - sf.x0, sh = sf.y1 - sf.y0;
      const P = [sf.x0 + sw * (0.5 + 0.32 * Math.sin(2 * Math.PI * t / 17 + 1.3)), sf.y0 + sh * (0.5 + 0.28 * Math.sin(2 * Math.PI * t / 11 + 2.1))];
      return { z: v.z * s, F: v.F, C: [P[0] + (v.C[0] - P[0]) * s, P[1] + (v.C[1] - P[1]) * s] };
    }
    viewKeyed(t) {
      let v = null;
      for (const k of this.viewKeys) {
        if (t < k.t) break;
        const kv = k._v || (k._v = this.keyView(k));
        if (!v) { v = kv; continue; }
        const a = ease((t - k.t) / Math.max(1e-6, k.dur));
        v = { z: Math.exp(lerp(Math.log(v.z), Math.log(kv.z), a)), F: [lerp(v.F[0], kv.F[0], a), lerp(v.F[1], kv.F[1], a)], C: [lerp(v.C[0], kv.C[0], a), lerp(v.C[1], kv.C[1], a)] };
      }
      return v;
    }
    toScreen(p, V) { // image-normalized -> screen (through the 2D view)
      const r = this.rect;
      return [V.C[0] + V.z * (r.x + p[0] * r.w - V.F[0]), V.C[1] + V.z * (r.y + p[1] * r.h - V.F[1])];
    }
    bboxScreen(ob, V) {
      const q = ob.o.mask ? ob.o.mask.bbox : [0.4, 0.4, 0.6, 0.6];
      const a = this.toScreen([q[0], q[1]], V), b = this.toScreen([q[2], q[3]], V);
      return { x: a[0], y: a[1], w: b[0] - a[0], h: b[1] - a[1] };
    }

    // ---------------------------------------------------------------------------------- camera
    setCamera(kf, kScale, V) {
      const S = this.S, r = this.rect, K = S.K;
      const z = (kf.zoom || 1) * V.z, F = V.F, C = V.C;
      const fx = K.fx * r.w * z, fy = K.fy * r.h * z;
      const cx = C[0] + z * (r.x + K.cx * r.w - F[0]), cy = C[1] + z * (r.y + K.cy * r.h - F[1]);
      this.view2d.style.transform = `translate(${C[0] - z * F[0]}px, ${C[1] - z * F[1]}px) scale(${z})`;
      const n = 0.001 * kScale, f = 5000 * kScale;
      const cam = this.cam;
      cam.near = n; cam.far = f;
      cam.projectionMatrix.makePerspective(-cx / fx * n, (this.W - cx) / fx * n, cy / fy * n, -(this.H - cy) / fy * n, n, f);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      const zt = S.rel_median * kScale;
      const tgt = new T.Vector3((kf.tx || 0) * zt, (kf.ty || 0) * zt, zt * (1 + (kf.tz || 0)));
      const d = zt * (kf.dist ?? 1);
      const yaw = kf.yaw || 0, pitch = kf.pitch || 0;
      const off = new T.Vector3(Math.sin(yaw) * Math.cos(pitch) * d, -Math.sin(pitch) * d, -Math.cos(yaw) * Math.cos(pitch) * d);
      cam.position.copy(tgt).add(off);
      cam.lookAt(tgt);
      cam.updateMatrixWorld(true);
      S.cloud.material.uniforms.projScale.value = fy;
    }
    camAt(keys, u) {
      if (!keys || !keys.length) return { yaw: 0, pitch: 0, dist: 1, zoom: 1 };
      const ks = [...keys].sort((a, b) => a.u - b.u);
      if (u <= ks[0].u) return ks[0];
      for (let i = 1; i < ks.length; i++) if (u <= ks[i].u) {
        const a = ks[i - 1], b = ks[i], t = ease((u - a.u) / Math.max(1e-6, b.u - a.u)), o = {};
        for (const k of ['yaw', 'pitch', 'dist', 'zoom', 'tx', 'ty', 'tz']) o[k] = lerp(a[k] ?? (k === 'dist' || k === 'zoom' ? 1 : 0), b[k] ?? (k === 'dist' || k === 'zoom' ? 1 : 0), t);
        return o;
      }
      return ks[ks.length - 1];
    }
    project(P) { // world (scaled) -> screen px
      const q = new T.Vector3(...P).project(this.cam);
      return { p: [(q.x + 1) / 2 * this.W, (1 - q.y) / 2 * this.H], vis: q.z > -1 && q.z < 1 };
    }

    // ---------------------------------------------------------------------------------- browser window
    buildBrowser() {
      const ob = this.objs[0];
      this.br = null;
      if (!ob || !ob.page) return;
      const P = ob.page, sc = this.T.search.c || {};
      const win = h('div', { class: 'br-win lg', 'data-lg-magnify': '0.01', 'data-lg-frost': '10', 'data-edit': 'shots.search.winX,shots.search.winY' });
      const urlText = h('span', { class: 'br-urltext' });
      const bar = h('div', { class: 'br-bar' }, h('span', { class: 'br-dots' }, h('i'), h('i'), h('i')),
        h('div', { class: 'br-url' }, h('span', { class: 'br-lock' }), urlText));
      const load = h('div', { class: 'br-load' });
      const img = h('img', { class: 'br-img', src: P.img, alt: '' });
      Object.assign(img.style, { width: P.W + 'px', height: P.H + 'px' });
      const hit = P.hits[P.target];
      const mark = h('div', { class: 'br-mark', style: { left: (hit.box[0] - 4) + 'px', top: (hit.box[1] - 3) + 'px', width: (hit.box[2] + 8) + 'px', height: (hit.box[3] + 6) + 'px' } });
      const ring = svgEl('svg', { class: 'br-ring', style: `left:${hit.box[0] - 10}px;top:${hit.box[1] - 8}px;width:${hit.box[2] + 20}px;height:${hit.box[3] + 16}px`, viewBox: `0 0 ${hit.box[2] + 20} ${hit.box[3] + 16}` });
      const rr = svgEl('rect', { x: 1.5, y: 1.5, width: hit.box[2] + 17, height: hit.box[3] + 13, rx: 8, pathLength: 100 });
      ring.append(rr);
      const pageEl = h('div', { class: 'br-page' }, img, mark, ring);
      const cols = ['#4285f4', '#ea4335', '#fbbc05', '#4285f4', '#34a853', '#ea4335'];
      const boxText = h('span', { class: 'br-boxtext' });
      const home = h('div', { class: 'br-home' },
        h('div', { class: 'br-logo' }, ...'Google'.split('').map((c, i) => h('span', { style: { color: cols[i] } }, c))),
        h('div', { class: 'br-box' }, h('span', { class: 'br-mag' }), boxText),
        h('div', { class: 'br-btns' }, h('span', {}, 'Google Search'), h('span', {}, "I'm Feeling Lucky")));
      const tag = h('div', { class: 'br-tag' }, 'Real-world size');
      const view = h('div', { class: 'br-view' }, pageEl, home, tag);
      win.append(bar, load, view);
      this.ui.append(win);
      // the colour of the hero ruler's dimension, so the page, its tag and the ruler read as one
      const color = this.cfg.style.dimColors[(ob.rulers[0] || {}).dimension || hit.dim] || this.cfg.style.accent;
      mark.style.setProperty('--c', color); rr.style.stroke = color; tag.style.setProperty('--c', color);
      this.br = { ob, P, hit, win, urlText, load, view, pageEl, mark, ring, rr, home, boxText, tag, query: sc.query || P.query || `${ob.o.name} size` };
    }

    drawBrowser(t) {
      const B = this.br; if (!B) return;
      const Sx = this.T.search, c = Sx.c || {}, ph = c.phases || {};
      const P = B.P, hit = B.hit;
      const ts = t - Sx.t0;
      const on = Sx.on && ts >= 0 && ts <= Sx.dur + 0.01;
      if (!on) { B.win.style.opacity = 0; B.win.style.visibility = 'hidden'; return; }
      B.win.style.visibility = 'visible';
      const p = (k, d) => { const a = ph[k] || d; return span(ts, a[0], a[1] - a[0]); };
      const pIn = p('in', [0, 0.45]), pType = p('type', [0.3, 1.25]), pLoad = p('load', [1.3, 1.8]), pScroll = p('scroll', [1.9, 3.1]),
        pZoom = p('zoom', [3.1, 4.0]), pMark = p('mark', [4.0, 4.6]), pTag = p('tag', [4.6, 5.0]), pOut = p('out', [5.3, 5.9]);
      const w = c.winW ?? 1240, hh = c.winH ?? 760;
      const cx = (c.winX ?? 0.5) * this.W, cy = (c.winY ?? 0.55) * this.H;
      // grows out of the object and collapses back into it
      const V = this.viewAt(t), bb = this.bboxScreen(B.ob, V), ox = bb.x + bb.w / 2, oy = bb.y + bb.h / 2;
      const sIn = lerp(0.06, 1, back(pIn, 1.2)), sOut = lerp(1, 0.04, easeIn(pOut));
      const sc = Math.min(sIn, sOut);
      const k2 = 1 - Math.min(pIn, 1 - pOut);
      const px = lerp(cx, ox, k2 > 0 ? (pOut > 0 ? easeIn(pOut) : 1 - easeOut(pIn)) : 0), py = lerp(cy, oy, k2 > 0 ? (pOut > 0 ? easeIn(pOut) : 1 - easeOut(pIn)) : 0);
      Object.assign(B.win.style, { width: w + 'px', height: hh + 'px', left: (px - w / 2) + 'px', top: (py - hh / 2) + 'px', transform: `scale(${sc})`, opacity: clamp(pIn * 3) * (1 - clamp((pOut - 0.6) * 2.5)) });
      // the Google home page: the query is typed into the big box in the middle; then the source page loads
      const u = new URL(P.url);
      let html, box;
      const nch = Math.round(B.query.length * pType);
      box = `<span class="br-q">${esc(B.query.slice(0, nch))}</span><span class="br-caret"${(Math.floor(ts * 3) % 2 && pType >= 1) ? ' style="opacity:0"' : ''}></span>`;
      if (pLoad <= 0) html = `<b>google.com</b>`;
      else html = `<b>${esc(u.host)}</b><span class="br-path">${esc(decodeURI(u.pathname + u.search))}</span>`;
      if (B._html !== html) { B.urlText.innerHTML = html; B._html = html; }
      if (B._box !== box) { B.boxText.innerHTML = box; B._box = box; }
      B.home.style.opacity = 1 - easeOut(pLoad);
      B.home.style.transform = `scale(${lerp(1, 0.96, easeOut(pLoad))})`;
      B.load.style.transform = `scaleX(${pLoad})`; B.load.style.opacity = pLoad > 0 && pLoad < 1 ? 1 : 0;
      // page camera: (cx, cy) in page px at the viewport centre, scale k
      const vw = w, vh = hh - 58;
      const k0 = vw / P.W;
      const top = vh / (2 * k0);
      const hy = hit.box[1] + hit.box[3] / 2, hx = hit.box[0] + hit.box[2] / 2;
      const ys = clamp(hy, top, Math.max(top, P.H - top));
      const k1 = c.zoom ?? 2.6;
      const sE = back(pScroll, 0.9), zE = back(pZoom, 1.1);
      const kk = Math.exp(lerp(Math.log(k0), Math.log(k1 * k0), zE));
      const pcx = lerp(P.W / 2, hx, zE), pcy = lerp(lerp(top, ys, sE), hy, zE);
      B.pageEl.style.transform = `translate(${vw / 2 - kk * pcx}px, ${vh / 2 - kk * pcy}px) scale(${kk})`;
      B.pageEl.style.opacity = easeOut(pLoad);
      B.mark.style.transform = `scaleX(${easeOut(pMark)})`; B.mark.style.opacity = pMark > 0 ? 1 : 0;
      B.rr.style.strokeDashoffset = 100 * (1 - easeOut((pMark - 0.25) / 0.75));
      B.ring.style.opacity = pMark > 0.25 ? 1 : 0;
      B.ring.querySelector('rect').style.strokeWidth = 3 / kk;
      // the tag above the circled value, in window pixels (it does not scale with the page)
      const tx = vw / 2 + kk * (hx - pcx), ty = vh / 2 + kk * (hy - pcy) - kk * (hit.box[3] / 2 + 8) - 18;
      const tg = back(pTag, 1.8);
      Object.assign(B.tag.style, { left: tx + 'px', top: ty + 'px', opacity: clamp(pTag * 2.5), transform: `translate(-50%, -100%) scale(${Math.max(0, tg)})` });
    }

    // ---------------------------------------------------------------------------------- mini source cards
    buildCard(ob) {
      const style = this.cfg.style, rec = ob.rec;
      const rDom = ob.rulers.map((r) => r.source && r.source.domain).find(Boolean) || '';
      const dom = (ob.page && ob.page.domain) || (rec && rec.domain) || rDom;
      let media;
      if (ob.page) {
        const P = ob.page, hit = P.hits[P.target];
        const img = h('img', { class: 'mc-img', src: P.img, alt: '' });
        Object.assign(img.style, { width: P.W + 'px', height: P.H + 'px' });
        const mark = h('div', { class: 'br-mark', style: { left: (hit.box[0] - 4) + 'px', top: (hit.box[1] - 3) + 'px', width: (hit.box[2] + 8) + 'px', height: (hit.box[3] + 6) + 'px', '--c': style.dimColors[hit.dim] || style.accent } });
        const pg = h('div', { class: 'mc-page' }, img, mark);
        const kz = 1.5, vw = 300, vh = 130;
        pg.style.transform = `translate(${vw / 2 - kz * (hit.box[0] + hit.box[2] / 2)}px, ${vh / 2 - kz * (hit.box[1] + hit.box[3] / 2)}px) scale(${kz})`;
        media = h('div', { class: 'mc-view' }, pg);
      } else if (rec && rec.crop) media = h('img', { class: 'mc-crop', src: rec.crop, alt: '' });
      const vals = [];
      ob.rulers.forEach((r) => { if (!vals.some((v) => v.d === r.dimension)) vals.push({ d: r.dimension, r }); });
      ob.valEls = {};
      const pills = vals.map((v) => { const e = h('span', { class: 'st-cardval', style: { '--c': style.dimColors[v.d] || style.accent } }, `${v.d} ${fmtCm(v.r.searched_m)}`); ob.valEls[v.d] = e; return e; });
      ob.card = h('div', { class: 'mc lg', 'data-lg-magnify': '0.01', 'data-lg-frost': '8' },
        h('div', { class: 'mc-head' }, h('span', { class: 'mc-dot' }), h('span', { class: 'mc-dom' }, dom)),
        media || null,
        h('div', { class: 'mc-model' }, rec ? (rec.model || ob.o.name) : ob.o.name),
        h('div', { class: 'mc-vals' }, pills));
      this.ui.append(ob.card);
    }

    // ---------------------------------------------------------------------------------- plot
    buildPlot() {
      const S = this.S, pc = this.cfg.plot || {};
      const w = pc.w ?? 700, hh = pc.h ?? 600;
      const el = h('div', { class: 'st-plot lg', 'data-lg-magnify': '0.01', 'data-lg-frost': '10', 'data-edit': 'plot.x,plot.y' });
      const svg = svgEl('svg', { class: 'st-plot-svg', viewBox: `0 0 ${w} ${hh}` });
      el.append(svg);
      this.ui.append(el);
      const med = S.rel_median;
      const fin = S.scale.final * med;                       // metres per display unit
      const lf = Math.log(fin);
      const pad = { l: 36, r: 36, t: 128, b: 92 };   // room above the peak for "1 depth unit = ..." under the title
      const terms = this.rulers.filter((x) => x.term).map((x) => x.term);
      const off = Math.log(med);                              // theta_display = theta_agent + log(median)
      const spread = Math.max(0.12, ...terms.filter((t) => t.supporting).map((t) => Math.abs(t.c + off - lf) + 1.6 * t.s));
      const R = clamp(spread * 1.1, pc.minRange ?? 0.3, pc.maxRange ?? 1.2);
      const x = (th) => pad.l + (th - (lf - R)) / (2 * R) * (w - pad.l - pad.r);
      const y = (v) => hh - pad.b - v * (hh - pad.t - pad.b);
      const N = 360, grid = [...Array(N)].map((_, i) => lf - R + 2 * R * i / (N - 1));
      svg.append(svgEl('line', { x1: pad.l, x2: w - pad.r, y1: y(0), y2: y(0), class: 'st-axis' }));
      // ticks: ~5 nice values of metres per unit
      const lo = Math.exp(lf - R), hi = Math.exp(lf + R);
      const raw = (hi - lo) / 5, p10 = Math.pow(10, Math.floor(Math.log10(raw)));
      const step = [1, 2, 2.5, 5, 10].map((m) => m * p10).find((s) => s >= raw) || 10 * p10;
      for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
        const X = x(Math.log(v));
        svg.append(svgEl('line', { x1: X, x2: X, y1: y(0), y2: y(0) + 8, class: 'st-axis' }));
        const tx = svgEl('text', { x: X, y: y(0) + 32, class: 'st-tick' }); tx.textContent = fmtLen(v); svg.append(tx);
      }
      const xl = svgEl('text', { x: w / 2, y: hh - 18, class: 'st-xlabel' }); xl.textContent = 'scale: metres per depth unit'; svg.append(xl);
      const ttl = svgEl('text', { x: pad.l, y: 46, class: 'st-ptitle' }); ttl.textContent = 'Scale votes'; svg.append(ttl);
      const cnt = svgEl('text', { x: w - pad.r, y: 46, class: 'st-pcount' }); svg.append(cnt);
      // vote curves as densities on one common scale: a confident (narrow) vote stands tall, a vague one stays low
      const dmax = Math.max(...this.rulers.filter((r) => r.term).map((ru) => loglik(ru.term.c, ru.term)));
      const curves = this.rulers.filter((r) => r.term).map((ru) => {
        const yy = grid.map((g) => Math.exp(loglik(g - off, ru.term) - dmax) * (pc.voteHeight ?? 0.86));
        const path = svgEl('path', { class: 'st-curve' + (ru.term.supporting ? '' : ' out'), stroke: ru.color });
        svg.append(path);
        const peak = ru.term.c + off;
        return { ru, yy, path, peakX: x(peak), peakM: Math.exp(peak) };
      });
      // the depth models' own scale priors (gate_final blend), and the posterior = precision-weighted blend
      const blend = S.scale.blend || [];
      const priors = blend.filter((b) => b.src !== 'agent').map((b) => {
        const yy = grid.map((g) => (pc.priorHeight ?? 0.4) * Math.exp(-0.5 * Math.pow((g - off - b.mu) / b.sigma, 2)));
        const path = svgEl('path', { class: 'st-prior', d: pathOf(yy, 1) });
        svg.append(path);
        return { b, path };
      });
      // the combination, in two steps. (1) all the votes multiplied: the product of the drawn vote curves, exactly (its
      // peak is the rulers' own fit, scale.fit). (2) times the depth models' priors: the final posterior, as the method
      // computes it (gaussian at scale.final, sigma scale.sigma; its peak is the final scale). Drawn with peak height 1.
      const sig = S.scale.sigma;
      const lv = grid.map((g) => terms.reduce((a, tm) => a + loglik(g - off, tm), 0)), lvMax = Math.max(...lv);
      const comb = lv.map((v) => v - lvMax);                                           // log of the votes' product
      const lpost = grid.map((g) => -0.5 * Math.pow((g - lf) / sig, 2));             // log of the posterior
      const iMax = comb.indexOf(0), combX = x(grid[iMax]), combM = Math.exp(grid[iMax]);
      const post = (m) => comb.map((v, i) => Math.exp(lerp(v, lpost[i], m)));
      const cdot = svgEl('circle', { cx: combX, cy: y(1), r: 7, class: 'st-combdot' });
      const clab = svgEl('text', { x: clamp(combX, 150, w - 150), y: y(1) - 20, class: 'st-comblab' }); clab.textContent = 'all votes multiplied';
      const fillEl = svgEl('path', { class: 'st-postfill' });
      const postEl = svgEl('path', { class: 'st-post' });
      svg.append(fillEl, postEl, cdot, clab);
      const fx = x(lf);
      const mark = svgEl('g', { class: 'st-mark' });
      mark.append(svgEl('line', { x1: fx, x2: fx, y1: y(1) - 6, y2: y(0), class: 'st-markline' }));
      mark.append(svgEl('circle', { cx: fx, cy: y(1), r: 9, class: 'st-markdot' }));
      const lab = svgEl('text', { x: clamp(fx, 170, w - 170), y: y(1) - 22, class: 'st-marklab' }); lab.textContent = `1 depth unit = ${fmtLen(fin)}`;
      mark.append(lab);
      svg.append(mark);
      const pl = svgEl('text', { x: w - pad.r, y: y(0) - 14, class: 'st-plegend' }); pl.textContent = '- - depth-model prior'; svg.append(pl);
      // formula for the hero vote
      const f0 = svgEl('text', { class: 'st-formula' });
      svg.append(f0);
      function pathOf(yy, k) { return yy.map((v, i) => (i ? 'L' : 'M') + x(grid[i]).toFixed(1) + ',' + y(v * k).toFixed(1)).join(''); }
      this.plot = { el, svg, w, hh, x, y, grid, curves, priors, post, postEl, fillEl, mark, cnt, pl, f0, pathOf, fin, pad, cdot, clab, combM };
    }
    safeArea() { return this.safe || { x0: 0, y0: 0, x1: this.W, y1: this.H }; }
    plotRect() {
      const pc = this.cfg.plot || {}, w = pc.w ?? 700, hh = pc.h ?? 600, sf = this.safeArea();
      const x = (pc.x ?? 0.8) * this.W - w / 2, y = (pc.y ?? 0.54) * this.H - hh / 2;
      return { x: Math.max(sf.x0 + 24, Math.min(x, sf.x1 - 24 - w)), y: Math.max(sf.y0 + 24, Math.min(y, sf.y1 - 24 - hh)), w, h: hh };
    }

    // ---------------------------------------------------------------------------------- grid (all accepted scenes)
    buildGrid() {
      const g = this.T.grid.c || {}, G0 = this.gridData;
      let list = G0 ? G0.tiles.filter((x) => x.id !== this.S.id) : [];
      // neighbours should differ: deal accepted cases (then the rest) round-robin over datasets, each in rank order
      const deal = (arr) => { const by = {}; arr.forEach((x) => (by[x.ds] = by[x.ds] || []).push(x)); const ks = Object.keys(by).sort((a, b) => by[b].length - by[a].length), out = [];
        for (let i = 0; out.length < arr.length; i++) ks.forEach((k) => { if (by[k][i]) out.push(by[k][i]); }); return out; };
      if (g.interleave !== false) list = deal(list.filter((x) => x.acc)).concat(deal(list.filter((x) => !x.acc)));
      // cells have the frame's own size and proportional gaps, and the wall is side x side cells, so the zoomed-out
      // wall has the frame's ratio and fills it edge to edge; cells fill in rings (rectangles on screen) around the hero
      const m = Math.max(1, Math.floor(Math.sqrt(list.length + 1))), side = g.side || (m % 2 ? m : m - 1);
      const half = (side - 1) / 2, cells = [];
      for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        const di = i - half, dj = j - half;
        cells.push({ i: di, j: dj, d: Math.max(Math.abs(di), Math.abs(dj)) + 1e-3 * Math.hypot(di, dj * this.H / this.W) });
      }
      cells.sort((a, b) => a.d - b.d);
      const gp = g.gap ?? 0.03;
      this.cell = { w: this.W, h: this.H, gx: gp * this.W, gy: gp * this.H };
      const tiles = [];
      cells.slice(1).forEach((c, k) => { if (list[k]) tiles.push({ g: list[k], i: c.i, j: c.j }); });
      const exW = side * (this.cell.w + this.cell.gx) - this.cell.gx, exH = side * (this.cell.h + this.cell.gy) - this.cell.gy;
      this.zEnd = Math.max(this.W / exW, this.H / exH) * (g.overscan ?? 1.004);
      const G = this.T.grid, zoomEnd = G.t1 - (g.hold ?? 2.5);
      tiles.forEach((tl) => {
        const zx = tl.i ? (this.W / 2) / (Math.abs(tl.i) * (this.cell.w + this.cell.gx) - this.cell.w / 2) : 9;
        const zy = tl.j ? (this.H / 2) / (Math.abs(tl.j) * (this.cell.h + this.cell.gy) - this.cell.h / 2) : 9;
        const zv = Math.min(zx, zy);
        let a = G.t0, b = G.t1;
        for (let it = 0; it < 30; it++) { const m = (a + b) / 2; if (this.zoomAt(m, false) > zv) a = m; else b = m; }
        const rnd = M.ui.seeded(tl.g.k * 7919 + 13);
        // a tile starts its sequence before it slides into view, so it is already mid-way when it is first seen
        tl.t0 = a + (g.jitter ?? 0.3) * rnd() - (g.lead ?? 1.2);
        // the tile stays busy until the zoom lands: its whole sequence is stretched over the time it has
        tl.L = clamp(zoomEnd + (g.tail ?? 0.6) - tl.t0, g.minDur ?? 1.4, g.maxDur ?? 8);
        tl.nR = Math.min(tl.g.r.length, g.maxRulers ?? 6);
        tl.order = tl.g.r.map((_, k) => k).sort((x, y) => (tl.g.r[y].sup - tl.g.r[x].sup) || (rnd() - 0.5)).slice(0, tl.nR);
      });
      this.tiles = tiles;
    }
    zoomAt(t, push = true) {
      const G = this.T.grid, g = G.c || {};
      const zd = Math.max(1e-6, G.dur - (g.hold ?? 2.5));
      const u = clamp((t - G.t0 - (g.zoomDelay ?? 0.6)) / Math.max(1e-6, zd - (g.zoomDelay ?? 0.6)));
      const p = g.accel ?? 2.4, u1 = 0.82, f1 = 0.82;
      let f;
      if (u < u1) f = f1 * Math.pow(u / u1, p);
      else { // Hermite ease-out landing (continuous speed at u1, zero speed at 1)
        const L = 1 - u1, s = (u - u1) / L, m0 = f1 * p / u1 * L;
        f = (2 * s * s * s - 3 * s * s + 1) * f1 + (s * s * s - 2 * s * s + s) * m0 + (-2 * s * s * s + 3 * s * s);
      }
      const tl = G.t0 + zd + 0;   // landing time
      return Math.exp(Math.log(this.zEnd || 1) * f) * (push ? 1 + (g.holdPush ?? 0.012) * Math.max(0, t - tl) : 1);
    }
    /* One tile, as busy as the hero: a bar sweeps it into relative depth, then its objects are labelled one after
       another (endpoints, line, a little web window that finds the size and collapses into the label, a vote curve in
       its mini plot), the votes combine, and a second sweep turns it into its final depth map. */
    drawTile(ctx, tl, t, X, Y, Wt, Ht, st, g) {
      const D = this.gridData, p = (t - tl.t0) / tl.L;
      const font = `'${st.font}', system-ui, sans-serif`;
      const hi = tl.g.hi && Wt > 170 && tl.g.imH;
      const src = (which) => {
        if (hi) return [which ? tl.g.imH[1] : tl.g.imH[0], 0, 0, D.hw || 448, D.hh || 252];
        const a = Math.floor(tl.g.k / (D.cols * D.cols)), s = tl.g.k % (D.cols * D.cols);
        return [D.atl[which][a], (s % D.cols) * D.tw, Math.floor(s / D.cols) * D.th, D.tw, D.th];
      };
      const draw = (which, clipX) => {
        const [im, sx, sy, sw, sh] = src(which);
        if (!im) return;
        if (clipX == null) { ctx.drawImage(im, sx, sy, sw, sh, X, Y, Wt, Ht); return; }
        const f = clamp(clipX); if (f <= 0) return;
        ctx.drawImage(im, sx, sy, sw * f, sh, X, Y, Wt * f, Ht);
      };
      const big = Wt > 70;
      const rr = Math.min(16, Wt * 0.04);
      ctx.save();
      if (big) { roundRect(ctx, X, Y, Wt, Ht, rr); ctx.clip(); }
      // ---- photo, relative sweep, back to photo, metric sweep
      const s1 = clamp((p - 0.05) / 0.15), back1 = clamp((p - 0.24) / 0.06), s2 = clamp((p - 0.86) / 0.12);
      draw(0);
      if (s1 > 0 && back1 < 1) { ctx.globalAlpha = 0.92 * (1 - back1); draw(1, easeOut(s1)); ctx.globalAlpha = 1; }
      if (s2 > 0) { ctx.globalAlpha = 0.92; draw(1, ease(s2)); ctx.globalAlpha = 1; }
      for (const [sv, on] of [[s1, s1 > 0 && s1 < 1], [s2, s2 > 0 && s2 < 1]]) {
        if (!on) continue;
        const bx = X + Wt * (sv === s1 ? easeOut(s1) : ease(s2));
        const gw = Math.max(2, Wt * 0.03);
        const gr = ctx.createLinearGradient(bx - gw * 3, 0, bx + gw, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.75, 'rgba(255,255,255,0.75)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gr; ctx.fillRect(bx - gw * 3, Y, gw * 4, Ht);
        ctx.fillStyle = '#fff'; ctx.fillRect(bx - Math.max(0.6, Wt * 0.003), Y, Math.max(1.2, Wt * 0.006), Ht);
      }
      ctx.restore();
      // ---- objects, one after another
      const nR = tl.nR, a0 = 0.28, a1 = 0.80, spacing = (a1 - a0) / Math.max(1, nR), slot = Math.min(0.3, spacing * 1.7);
      const lw0 = Math.max(1.4, Wt * 0.013);
      const labels = [], wins = [];
      let nVotes = 0;
      tl.order.forEach((ri, k) => {
        const r = tl.g.r[ri], q = (p - (a0 + k * spacing)) / slot;
        if (q <= 0) return;
        const col = st.dimColors[D.dims[r.d]] || st.accent;
        const ax = X + r.p[0] * Wt, ay = Y + r.p[1] * Ht, bx = X + r.p[2] * Wt, by = Y + r.p[3] * Ht;
        const rl = Math.hypot(bx - ax, by - ay), lw = Math.min(lw0, Math.max(1, rl * 0.07));
        const pl = easeOut(clamp((q - 0.08) / 0.3));
        const ex = lerp(ax, bx, pl), ey = lerp(ay, by, pl);
        // object pulse
        if (big && q < 0.35) {
          const pr = clamp(q / 0.35), rad = (Math.hypot(bx - ax, by - ay) / 2 + Wt * 0.03) * lerp(1.6, 1, easeOut(pr));
          ctx.strokeStyle = col; ctx.globalAlpha = 0.7 * (1 - pr); ctx.lineWidth = Math.max(1, Wt * 0.006);
          ctx.beginPath(); ctx.arc((ax + bx) / 2, (ay + by) / 2, rad, 0, 2 * Math.PI); ctx.stroke(); ctx.globalAlpha = 1;
        }
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = lw + Math.max(1.2, Wt * 0.004); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ex, ey); ctx.stroke();
        ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ex, ey); ctx.stroke();
        const br = Math.min(Math.max(1.6, Wt * 0.016), Math.max(1.2, rl * 0.1));
        [[ax, ay, back(clamp(q / 0.12), 2)], [bx, by, back(clamp((q - 0.3) / 0.12), 2)]].forEach(([x, y, s]) => {
          if (s <= 0) return;
          ctx.beginPath(); ctx.arc(x, y, br * s, 0, 2 * Math.PI); ctx.fillStyle = col; ctx.fill();
          ctx.lineWidth = Math.max(0.7, br * 0.3); ctx.strokeStyle = '#fff'; ctx.stroke();
        });
        // the little web window: pops out above the object, scrolls, highlights the size, collapses into the label
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        const ww = Wt * 0.4, wh = Ht * 0.3;
        const wx = clamp(mx - ww / 2, X + Wt * 0.02, X + Wt * 0.98 - ww), wy = clamp(my - wh - Ht * 0.06, Y + Ht * 0.02, Y + Ht * 0.98 - wh);
        const win = Math.min(back(clamp((q - 0.32) / 0.12), 1.3), 1 - easeIn(clamp((q - 0.72) / 0.14)));
        if (win > 0.01 && Wt > 40) wins.push({ r, col, q, win, mx, my, wx, wy, ww, wh });
        if (q >= 0.8) labels.push({ r, col, q, ax, ay, bx, by });
        if (q >= 0.9) nVotes++;
      });
      // labels: the size found on the web, beside its ruler
      if (Wt > (g.labelMinW ?? 150)) {
        const fs = Math.max(9, Wt * 0.058);
        ctx.font = `800 ${fs}px ${font}`;
        const placed = [];
        labels.forEach((L) => {
          const txt = fmtLen(L.r.m), tw = ctx.measureText(txt).width + fs * 0.4, th = fs * 1.2;
          let nx = -(L.by - L.ay), ny = L.bx - L.ax; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          if (ny > 0) { nx = -nx; ny = -ny; }
          let best = null;
          for (const d of [th * 0.9, -th * 0.9, th * 2, -th * 2, th * 3.1]) {
            const cx = (L.ax + L.bx) / 2 + nx * d, cy = (L.ay + L.by) / 2 + ny * d;
            const R = { x: cx - tw / 2, y: cy - th / 2, w: tw, h: th };
            let cost = Math.abs(d);
            placed.forEach((P) => { cost += 50 * overlap(R, P); });
            cost += 20 * outside(R, { x: X, y: Y, w: Wt, h: Ht });
            if (!best || cost < best.cost) best = { cost, R, cx, cy };
          }
          placed.push(best.R);
          const s = back(clamp((L.q - 0.8) / 0.12), 1.8);
          ctx.save(); ctx.translate(best.cx, best.cy); ctx.scale(s, s);
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
          ctx.lineWidth = fs * 0.18; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = fs * 0.15; ctx.strokeText(txt, 0, fs * 0.05); ctx.shadowBlur = 0;
          ctx.fillStyle = L.col; ctx.fillText(txt, 0, fs * 0.05);
          ctx.restore();
        });
      }
      // mini browser windows drawn above labels so earlier labels never bleed through an active popup
      wins.forEach(({ r, col, q, win, mx, my, wx, wy, ww, wh }) => {
        const cx = lerp(mx, wx + ww / 2, win), cy = lerp(my, wy + wh / 2, win), W2 = ww * win, H2 = wh * win;
        const x0 = cx - W2 / 2, y0 = cy - H2 / 2, r2 = Math.min(8, W2 * 0.05);
        ctx.save();
        ctx.shadowColor = 'rgba(15,23,42,0.25)'; ctx.shadowBlur = big ? 10 : 0; ctx.shadowOffsetY = big ? 3 : 0;
        roundRect(ctx, x0, y0, W2, H2, r2); ctx.fillStyle = '#fff'; ctx.fill();
        ctx.restore();
        ctx.save(); roundRect(ctx, x0, y0, W2, H2, r2); ctx.clip();
        const bh = H2 * 0.18;
        ctx.fillStyle = '#eef0f3'; ctx.fillRect(x0, y0, W2, bh);
        ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => { ctx.beginPath(); ctx.arc(x0 + bh * (0.5 + i * 0.55), y0 + bh / 2, bh * 0.17, 0, 2 * Math.PI); ctx.fillStyle = c; ctx.fill(); });
        if (W2 > 120) {
          ctx.font = `600 ${bh * 0.5}px ${font}`; ctx.fillStyle = '#4b5563'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillText(D.domains[r.dom] || '', x0 + bh * 2, y0 + bh / 2 + 1);
        }
        const scroll = easeOut(clamp((q - 0.4) / 0.18)) * H2 * 0.5;
        const lh = H2 * 0.1;
        for (let li = 0; li < 9; li++) {
          const ly = y0 + bh + H2 * 0.08 + li * lh * 1.55 - scroll;
          if (ly < y0 + bh || ly > y0 + H2) continue;
          const hit = li === 5;
          const wfrac = hit ? 0.55 : [0.82, 0.68, 0.9, 0.6, 0.78, 0, 0.7, 0.85, 0.5][li];
          ctx.fillStyle = '#d6dae1'; ctx.fillRect(x0 + W2 * 0.07, ly, W2 * 0.86 * wfrac, lh * 0.7);
          if (hit) {
            const hl = easeOut(clamp((q - 0.55) / 0.1));
            ctx.fillStyle = col; ctx.globalAlpha = 0.85; ctx.fillRect(x0 + W2 * 0.07, ly - lh * 0.35, W2 * 0.86 * 0.55 * hl, lh * 1.4); ctx.globalAlpha = 1;
            if (W2 > 110 && hl > 0.5) {
              ctx.font = `700 ${lh * 1.2}px ${font}`; ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
              ctx.fillText(fmtLen(r.m), x0 + W2 * 0.09, ly + lh * 0.35);
            }
          }
        }
        ctx.restore();
      });
      // mini plot: every vote rises as a curve, then the combined peak
      if (Wt > 140 && p > a0 + slot * 0.8) {
        const pw = Wt * 0.3, ph = Ht * 0.2, px = X + Wt - pw - Wt * 0.03, py = Y + Ht - ph - Ht * 0.03;
        const pa = clamp((p - a0 - slot * 0.8) / 0.05) * (1 - clamp((p - 0.9) / 0.06));
        if (pa > 0) {
          ctx.globalAlpha = pa;
          roundRect(ctx, px, py, pw, ph, Math.min(10, pw * 0.06)); ctx.fillStyle = 'rgba(255,255,255,0.86)'; ctx.fill();
          const R = 0.7, xs = (c) => px + pw * (0.08 + 0.84 * (c + R) / (2 * R)), base = py + ph * 0.86, top = ph * 0.7;
          const smin = Math.min(...tl.order.map((ri) => tl.g.r[ri].s));
          tl.order.forEach((ri, k) => {
            const r = tl.g.r[ri], q = (p - (a0 + k * spacing)) / slot, rise = back(clamp((q - 0.85) / 0.15), 1.4);
            if (rise <= 0) return;
            ctx.beginPath();
            for (let i = 0; i <= 40; i++) { const c = -R + 2 * R * i / 40, y = Math.exp(-0.5 * Math.pow((c - r.c) / r.s, 2)) * (smin / r.s); const xx = xs(c), yy = base - top * y * rise; i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
            ctx.strokeStyle = st.dimColors[D.dims[r.d]] || st.accent; ctx.lineWidth = Math.max(1, Wt * 0.004); ctx.stroke();
          });
          const pk = back(clamp((p - 0.8) / 0.06), 1.6);
          if (pk > 0) {
            ctx.strokeStyle = st.ink; ctx.lineWidth = Math.max(1, Wt * 0.005);
            ctx.beginPath(); ctx.moveTo(xs(0), base); ctx.lineTo(xs(0), base - top * pk); ctx.stroke();
            ctx.beginPath(); ctx.arc(xs(0), base - top * pk, Math.max(1.5, Wt * 0.008), 0, 2 * Math.PI); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
      }
      // accepted cases: final error vs GT
      if (tl.g.acc && tl.g.e != null && s2 >= 1 && Wt > 150) {
        const fs = Math.max(8, Wt * 0.034);
        ctx.font = `700 ${fs}px ${font}`;
        const txt = 'AbsRel ' + pct(tl.g.e), tw = ctx.measureText(txt).width + fs, th = fs * 1.4;
        ctx.globalAlpha = clamp((p - 0.98) / 0.05 + 0.5);
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
        ctx.lineWidth = fs * 0.18; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.strokeText(txt, X + fs * 1.1, Y + Ht - th / 2 - fs * 0.6 + fs * 0.04);
        ctx.fillStyle = '#0e9f6e'; ctx.fillText(txt, X + fs * 1.1, Y + Ht - th / 2 - fs * 0.6 + fs * 0.04);
        ctx.globalAlpha = 1;
      }
      return nVotes;
    }
    drawGrid(t) {
      const G = this.T.grid, ctx = this.gctx || (this.gctx = this.gridCanvas.getContext('2d', { willReadFrequently: true }));
      ctx.clearRect(0, 0, this.W, this.H);
      const Op = this.T.open, opening = Op && Op.on && t >= Op.t0 && t < Op.t1 && G.on && this.tiles;
      if (!opening && (!G.on || t < G.t0 || !this.tiles)) { this.gridCanvas.style.opacity = 0; return 1; }
      this.gridCanvas.style.opacity = 1;
      let Z = this.zoomAt(t);
      if (opening) {   // the last frame of the film (every tile finished), zooming back in: the video loops seamlessly
        const zz = Op.c.zoom || [0.6, 2.5], u = span(t - Op.t0, zz[0], zz[1] - zz[0]);
        Z = Math.exp(Math.log(this.zoomAt(G.t1)) * (1 - ease(u)));
        if (Z > 0.9999) { this.gridCanvas.style.opacity = 0; return 1; }
        t = G.t1;
      }
      const c = this.cell, st = this.cfg.style, g = G.c || {};
      const cxs = this.W / 2, cys = this.H / 2;
      let busy = 0;
      for (const tl of this.tiles) {
        const w = c.w * Z, hh = c.h * Z;
        const x = cxs + tl.i * (c.w + c.gx) * Z - w / 2, y = cys + tl.j * (c.h + c.gy) * Z - hh / 2;
        if (x > this.W || y > this.H || x + w < 0 || y + hh < 0) continue;
        this.drawTile(ctx, tl, t, x, y, w, hh, st, g);
        if (t < tl.t0 + tl.L) busy++;
      }
      return Z;
    }

    // ---------------------------------------------------------------------------------- label solver
    ownRulerPenalty(r, x) { // a label closer to another ruler than to its own reads as the wrong ruler's label
      const c = [r.x + r.w / 2, r.y + r.h / 2];
      const dSeg = (y) => {
        const a = y._hA, b = y._hB; if (!a || !b) return Infinity;
        const vx = b[0] - a[0], vy = b[1] - a[1], L = vx * vx + vy * vy || 1;
        const q = clamp(((c[0] - a[0]) * vx + (c[1] - a[1]) * vy) / L);
        return Math.hypot(c[0] - a[0] - q * vx, c[1] - a[1] - q * vy);
      };
      const own = dSeg(x);
      let pen = 0;
      for (const y of this.rulers) if (y !== x && y._vis && y._lab > 0) { const d = dSeg(y); if (d < own + 6) pen += 900 + 20 * (own + 6 - d); }
      return pen;
    }
    sizeOf(el, txt) { // layout size of el showing txt (cached)
      const key = el.className + '|' + txt;
      let s = this.sizeCache.get(key);
      if (!s) {
        const old = el.textContent;
        if (old !== txt) el.textContent = txt;
        s = { w: el.offsetWidth || 10, h: el.offsetHeight || 10 };
        if (old !== txt) el.textContent = old;
        if (el.offsetWidth) this.sizeCache.set(key, s);
      }
      return s;
    }
    /* items: {el, txt, anchor:[x,y], n:[nx,ny], t:[tx,ty], len, off0, pri}; obstacles: rects. Greedy by priority;
       candidates around the anchor (both sides of the line, further out, beyond the ends); cost = overlaps +
       leaving the bounds + a small preference order. Returns placements {x, y, far}. */
    solve(items, obstacles, bounds) {
      const placed = obstacles.slice();
      items.sort((a, b) => a.pri - b.pri);
      for (const it of items) {
        const { w, h: hh } = it.size;
        const cands = [];
        const o0 = it.off0 ?? 22;
        const side = [1, -1];
        [0, 1, 2, 3, 4].forEach((ring) => side.forEach((sd) => {
          const d = o0 + ring * (hh * 0.9 + 6);
          const dn = d + Math.abs(it.n[0]) * w / 2 + Math.abs(it.n[1]) * hh / 2;
          cands.push({ x: it.anchor[0] + sd * it.n[0] * dn, y: it.anchor[1] + sd * it.n[1] * dn, rank: ring * 2 + (sd < 0 ? 1 : 0), far: ring > 0 });
        }));
        if (it.len) side.forEach((sd) => {
          const d = it.len / 2 + Math.abs(it.t[0]) * w / 2 + Math.abs(it.t[1]) * hh / 2 + 18;
          cands.push({ x: it.anchor[0] + sd * it.t[0] * d, y: it.anchor[1] + sd * it.t[1] * d, rank: 1.6 + (sd < 0 ? 0.3 : 0), far: false });
        });
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b], i) => {
          const d = o0 + hh;
          cands.push({ x: it.anchor[0] + (a * it.n[0] + b * it.t[0]) * (d + w / 2) * 0.75, y: it.anchor[1] + (a * it.n[1] + b * it.t[1]) * (d + hh) * 0.75, rank: 3.2 + i * 0.2, far: true });
        });
        // near the frame edge: the same spots shifted back inside the frame
        cands.slice().forEach((c) => {
          const x0 = clamp(c.x, bounds.x + w / 2, bounds.x + bounds.w - w / 2), y0 = clamp(c.y, bounds.y + hh / 2, bounds.y + bounds.h - hh / 2);
          const sh = Math.hypot(x0 - c.x, y0 - c.y);
          if (sh > 0.5) cands.push({ x: x0, y: y0, rank: c.rank + 0.5, far: c.far || sh > 24 });
        });
        // hysteresis: a label keeps its previous spot unless another is clearly better, so it does not hop
        const owner = it.x || it.ob || it, prev = owner._cand;
        let best = null;
        cands.forEach((c, ci) => {
          const r = { x: c.x - w / 2, y: c.y - hh / 2, w, h: hh };
          let cost = c.rank * 40 + 40 * outside(r, bounds) - (ci === prev ? 60 : 0);
          for (const p of placed) cost += 10 * overlap(r, p);
          if (it.penalty) cost += it.penalty(r);
          if (!best || cost < best.cost) best = { cost, c, r, ci };
        });
        owner._cand = best.ci;
        it.place = best.c; it.rect = best.r;
        placed.push({ x: best.r.x - 4, y: best.r.y - 3, w: best.r.w + 8, h: best.r.h + 6 });
      }
      return items;
    }

    // ---------------------------------------------------------------------------------- seek / draw
    async seek(t) {
      this.t = clamp(t, 0, this.duration || 0);
      if (!this.S) return;
      this.draw(this.t);
      this.emit('time');
    }

    draw(t) {
      const S = this.S, cfg = this.cfg, style = cfg.style, Tm = this.T;
      const seg = this.segAt(t) || { kind: 'shot', id: 'photo', t0: 0, dur: 1, cfg: {} };
      const R = Tm.relative, Me = Tm.metric, G = Tm.grid, Fi = Tm.fit, V = Tm.vote, Sx = Tm.search, Op = Tm.open, Mo = Tm.more;
      const inShot = (X) => X.on && t >= X.t0 && t < X.t1;
      const isTitle = seg.kind === 'title';

      // ---- photo / cloud / camera
      let photo = 1, mix = 0, err = 0, kScale = 1 / S.rel_median, cam = { yaw: 0, pitch: 0, dist: 1, zoom: 1 };
      let sweep = -1, lift = 1, photoClip = 0;
      if (inShot(R)) {
        const ts = t - R.t0, u = ts / R.dur, c = R.c, ph = c.phases || {};
        const sw = ph.sweep || [0.4, 1.9], lf = ph.lift || [1.9, 3.5], co = ph.colorOut || [R.dur - 0.9, R.dur - 0.1];
        const sp = span(ts, sw[0], sw[1] - sw[0]);
        sweep = sp > 0 && sp < 1 ? ease(sp) : -1;
        photoClip = sp <= 0 ? 0 : sp >= 1 ? 1 : ease(sp);         // the photo stays right of the bar
        lift = ease(span(ts, lf[0], lf[1] - lf[0]));
        const back_ = ease(span(ts, co[0], co[1] - co[0]));
        photo = sp < 1 ? 1 : back_;
        if (back_ > 0) photoClip = 0;
        mix = (c.depthMix ?? .85) * (1 - back_);
        cam = this.liveCam || this.camAt(c.camera, u);
      }
      if (Me.on && t >= Me.t0) {
        const c = Me.c, ts = t - Me.t0, u = ts / Math.max(1e-6, Me.dur);
        const ph = c.phases || {};
        const cloudIn = ph.cloud || [1.0, 1.8], back_ = ph.home || [Me.dur - 1.3, Me.dur - 0.2];
        kScale = lerp(1 / S.rel_median, S.scale.final, ease(span(ts, cloudIn[0], 0.6)));
        photo = 1 - ease(span(ts, cloudIn[0], cloudIn[1] - cloudIn[0])) + ease(span(ts, back_[0], back_[1] - back_[0]));
        mix = (c.depthMix || 0);
        err = c.showError ? Math.min(ease(span(ts, (ph.err || [3.4, 4.6])[0], 0.4)), 1 - ease(span(ts, (ph.err || [3.4, 4.6])[1], 0.4))) * .9 : 0;
        if (t < Me.t1) cam = this.liveCam || this.camAt(c.camera, u);
      }
      if (G.on && t >= G.t0) {
        kScale = S.scale.final;
        const g = G.c || {};
        if ((g.tileEnd || 'depth') === 'depth') { // a bar sweeps the hero into its metric depth map
          const sp = span(t, G.t0 + (g.heroDepthAt ?? 1.0), g.heroSweep ?? 1.0);
          sweep = sp > 0 && sp < 1 ? ease(sp) : -1; photoClip = sp <= 0 ? 0 : sp >= 1 ? 1 : ease(sp);
          photo = sp < 1 ? 1 : 0; mix = sp > 0 ? 1 : 0; lift = 1;
        }
      }
      // the opening (video only, so it loops): the hero is its own final depth map in the middle of the wall; the wall
      // zooms in onto it (the ending in reverse) and the photo fades back in
      if (inShot(Op)) {
        const fd = Op.c.fade || [2.2, 3.0];
        kScale = S.scale.final; mix = 1; lift = 1; sweep = -1; photoClip = 0;
        photo = ease(span(t - Op.t0, fd[0], fd[1] - fd[0]));
      }
      // a viewer's drag (scroll page) orbits on top of the scripted camera; the photo and masks give way to the cloud
      const uc = this.userCam, ua = uc ? clamp(Math.hypot(uc.yaw || 0, uc.pitch || 0) / 0.06) : 0;
      if (uc && ua > 0) cam = Object.assign({}, cam, { yaw: (cam.yaw || 0) + (uc.yaw || 0), pitch: (cam.pitch || 0) + (uc.pitch || 0) });
      this.view2d.style.opacity = 1 - ua;
      const homeCam = Math.abs(cam.yaw || 0) < 1e-3 && Math.abs(cam.pitch || 0) < 1e-3 && Math.abs((cam.dist ?? 1) - 1) < 1e-3 && Math.abs((cam.zoom ?? 1) - 1) < 1e-3;
      const View = this.viewAt(t);
      const turn = Math.hypot(cam.yaw || 0, cam.pitch || 0);
      S.cloud.material.uniforms.uEdge.value = 1 - clamp(turn / (style.edgeTurn ?? 0.05));
      this.photo.style.opacity = isTitle ? 0 : photo;
      this.photo.style.clipPath = photoClip > 0 ? `inset(0 0 0 ${photoClip * 100}%)` : 'none';
      this.bar.style.opacity = sweep >= 0 ? 1 : 0;
      this.bar.style.left = Math.max(0, sweep) * 100 + '%';
      const U = S.cloud.material.uniforms;
      U.uMix.value = mix; U.uErr.value = err; U.uLift.value = lift; U.uSweep.value = sweep; U.boost.value = style.pointBoost; U.uK.value = kScale; U.uAlpha.value = isTitle || (photo >= 0.999 && homeCam && photoClip === 0 && ua === 0) ? 0 : 1;
      S.cloud.scale.setScalar(kScale);
      this.setCamera(cam, kScale, View);
      this.renderer.render(this.scene3, this.cam);
      // search veil
      const veil = Sx.on ? Math.min(ease(span(t, Sx.t0 + 0.1, 0.4)), 1 - ease(span(t, Sx.t1 - 0.7, 0.6))) : 0;
      this.dim.style.opacity = veil * ((Sx.c && Sx.c.veil) ?? 0.55);

      // ---- grid zoom: the hero becomes the centre tile
      const Z = this.drawGrid(t);
      this.hero.style.transform = Z === 1 ? 'none' : `translate(${this.W / 2 * (1 - Z)}px, ${this.H / 2 * (1 - Z)}px) scale(${Z})`;
      this.hero.style.clipPath = Z === 1 ? 'none' : `inset(0 round ${Math.min(60, 18 / Z)}px)`;

      // ---- masks + object tags
      const objAlpha = (ob) => { // mask fill strength over time
        if (!ob.t) return 0;
        const a = ease(span(t, ob.t.mask, 0.3));
        const settle = lerp(1, 0.35, ease(span(t, ob.t.settle, 0.6)));
        const out = 1 - ease(span(t, Me.t0 + 0.2, 0.5));
        return a * settle * out * (homeCam ? 1 : 0);
      };
      // the anchor object lights up: its outline traces itself around the object, the (transparent) tint inside flashes
      // a little and the outline pulses once; then it settles to a quiet outline while its rulers do the talking
      const svgScale = Math.max(0.1, (this.rect.w / S.W) * View.z);
      this.objs.forEach((ob) => {
        if (!ob.mk) return;
        const a = objAlpha(ob);
        const m0 = ob.t ? ob.t.mask : 0, flash = Math.sin(Math.PI * span(t, m0, 1.1)), trace = ease(span(t, m0 - 0.05, 0.75));
        ob.mk.g.style.opacity = clamp(a * 1.25).toFixed(3);
        ob.mk.g.style.transform = `scale(${(1 + 0.035 * flash).toFixed(4)})`;
        ob.mk.fill.style.opacity = clamp(style.maskOpacity + 0.14 * flash).toFixed(3);
        ob.mk.line.style.strokeWidth = ((3 + 2 * flash) / svgScale).toFixed(2);
        ob.mk.rim.style.strokeWidth = ((7 + 2 * flash) / svgScale).toFixed(2);
        if (trace >= 0.999) {
          ob.mk.line.style.strokeDasharray = 'none'; ob.mk.rim.style.strokeDasharray = 'none';
          ob.mk.line.style.strokeDashoffset = '0'; ob.mk.rim.style.strokeDashoffset = '0';
        } else {
          const L = ob.mk.len || (ob.mk.len = ob.mk.line.getTotalLength() || 1);
          const da = `${L.toFixed(1)} ${(L + 4).toFixed(1)}`, off = ((1 - trace) * L).toFixed(1);
          ob.mk.line.style.strokeDasharray = da; ob.mk.rim.style.strokeDasharray = da;
          ob.mk.line.style.strokeDashoffset = off; ob.mk.rim.style.strokeDashoffset = off;
        }
      });

      // ---- rulers: geometry + per-ruler progress
      // Labels are placed on the front view (the photo's own 2D geometry through the current 2D view), with a fixed
      // priority (order of appearance), so their side and distance do not change when the 3D camera orbits; while it
      // orbits, each label keeps that offset from its ruler's projected midpoint and glides with it.
      const items = [], obstacles = [];
      const sf = this.safeArea();
      const bounds = { x: sf.x0 + 16, y: sf.y0 + 16, w: sf.x1 - sf.x0 - 32, h: sf.y1 - sf.y0 - 32 };
      const metricAt = Me.t0 + ((Me.c.phases || {}).flip ?? 0.25);
      this.rulers.forEach((x, idx) => {
        const ob = x.ob, rt = ob.t ? ob.t.rulers[x.j] : null;
        let prog = 0, bA = 0, bB = 0, lab = 0;
        if (rt && !isTitle) {
          const q = (t - rt.t0) / rt.d;
          bA = back(clamp(q / 0.22), 2.2); bB = back(clamp((q - 0.2) / 0.22), 2.2);
          prog = easeOut(clamp((q - 0.25) / 0.45)); lab = back(clamp((q - 0.72) / 0.25), 1.6);
        }
        const Pa = x.r.A.map((v) => v * kScale), Pb = x.r.B.map((v) => v * kScale);
        const a = this.project(Pa), b = this.project(Pb);
        const vis = a.vis && b.vis && bA > 0;
        const e = [lerp(a.p[0], b.p[0], prog), lerp(a.p[1], b.p[1], prog)];
        for (const l of [x.halo, x.line]) { l.setAttribute('x1', a.p[0]); l.setAttribute('y1', a.p[1]); l.setAttribute('x2', e[0]); l.setAttribute('y2', e[1]); }
        // endpoints and line scale with the ruler's on-screen length, so a short ruler is never hidden under its dots
        const sl = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
        const dEp = clamp(sl * 0.11, 10, 20), lw = clamp(sl * 0.05, 4, 7);
        x.line.style.strokeWidth = lw; x.halo.style.strokeWidth = lw + 3.5;
        x.b0.style.setProperty('--d', dEp + 'px'); x.b1.style.setProperty('--d', dEp + 'px'); x._dEp = dEp;
        x.g.style.opacity = vis ? 1 : 0;
        Object.assign(x.b0.style, { left: a.p[0] + 'px', top: a.p[1] + 'px', opacity: vis ? 1 : 0, transform: `scale(${Math.max(0, bA)})` });
        Object.assign(x.b1.style, { left: b.p[0] + 'px', top: b.p[1] + 'px', opacity: vis && bB > 0 ? 1 : 0, transform: `scale(${Math.max(0, bB)})` });
        // label text: relative until the metric flip, then metric
        const flip = span(t, metricAt + idx * 0.05, 0.3);
        const relT = `${sig3(x.r.rel_m / S.rel_median)} u`, metT = fmtLen(x.r.length_m);
        const pre = x.ob.k === 0 && (!Mo.on || t < Mo.t0) ? `relative ${x.r.dimension} ` : '';
        const full = pre + (flip >= 0.5 ? metT : relT);
        if (x.pill.textContent !== full) x.pill.textContent = full;
        x._flip = Math.abs(Math.cos(flip * Math.PI));
        x._vis = vis; x._lab = lab; x._mid = [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2];
        // front-view geometry
        const hA = this.toScreen(x.r.p0, View), hB = this.toScreen(x.r.p1, View);
        x._hA = hA; x._hB = hB; x._hprog = prog;
        if (bA > 0 && !isTitle) {
          const rr = x._dEp / 2 + 5;
          obstacles.push({ x: hA[0] - rr, y: hA[1] - rr, w: 2 * rr, h: 2 * rr });
          if (bB > 0) obstacles.push({ x: hB[0] - rr, y: hB[1] - rr, w: 2 * rr, h: 2 * rr });
        }
        if (vis && lab > 0) {
          let nx = -(hB[1] - hA[1]), ny = hB[0] - hA[0]; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          if (ny > 0 || (Math.abs(ny) < 1e-3 && nx > 0)) { nx = -nx; ny = -ny; }
          const len = Math.hypot(hB[0] - hA[0], hB[1] - hA[1]);
          // size of the widest text this label will show, so the flip to metric does not move it
          const s1 = this.sizeOf(x.pill, pre + relT, true), s2 = this.sizeOf(x.pill, pre + metT, true);
          items.push({ kind: 'ruler', x, el: x.pill, penalty: (r) => this.ownRulerPenalty(r, x), size: { w: Math.max(s1.w, s2.w), h: Math.max(s1.h, s2.h) }, anchor: [(hA[0] + hB[0]) / 2, (hA[1] + hB[1]) / 2], n: [nx, ny], t: [(hB[0] - hA[0]) / (len || 1), (hB[1] - hA[1]) / (len || 1)], len, off0: 16, pri: idx });
        }
      });
      // line segments (front view) are obstacles for labels too
      this.rulers.forEach((x) => {
        if (!x._vis) return;
        const [x1, y1] = x._hA, x2 = lerp(x._hA[0], x._hB[0], x._hprog), y2 = lerp(x._hA[1], x._hB[1], x._hprog);
        const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 24));
        for (let i = 0; i <= n; i++) { const px = lerp(x1, x2, i / n), py = lerp(y1, y2, i / n); obstacles.push({ x: px - 6, y: py - 6, w: 12, h: 12 }); }
      });
      // object names: after the rulers, so a name appearing never pushes a ruler label around
      this.objs.forEach((ob) => {
        if (!ob.tag || !ob.t) return;
        const a = Math.min(back(span(t, ob.t.tagIn, 0.35), 1.6), 1 - ease(span(t, ob.t.tagOut, 0.3))) * (homeCam ? 1 : 0) * (isTitle ? 0 : 1);
        ob._tagA = a;
        if (a > 0.01) {
          const bb = this.bboxScreen(ob, View);
          items.push({ kind: 'tag', ob, el: ob.tag, size: this.sizeOf(ob.tag, ob._dispName || ob.o.name, true), anchor: [bb.x + bb.w / 2, bb.y + bb.h / 2], n: [0, -1], t: [1, 0], len: bb.w, off0: bb.h / 2 + 12, pri: 1000 + ob.k });
        } else ob.tag.style.opacity = 0;
      });
      const pr = this.plotRect(), pA = this.plotAlpha(t);
      if (pA > 0.05) obstacles.push(pr);
      const capR = this.captionRect(); if (capR) obstacles.push(capR);
      this.solve(items, obstacles, bounds);
      items.forEach((it) => {
        const s = it.kind === 'ruler' ? it.x._lab : it.ob._tagA;
        let px = it.place.x, py = it.place.y;
        if (it.kind === 'ruler') { px += it.x._mid[0] - it.anchor[0]; py += it.x._mid[1] - it.anchor[1]; }
        it.el.style.left = px + 'px'; it.el.style.top = py + 'px';
        if (it.kind === 'ruler') it.x._lr = { x: px, y: py, w: it.size.w, h: it.size.h };
        it.el.style.opacity = clamp(s);
        it.el.style.transform = `translate(-50%, -50%) scale(${Math.max(0, s)})` + (it.kind === 'ruler' ? ` scaleY(${it.x._flip})` : '');
        if (it.kind === 'ruler') {
          const L = it.x.lead;
          if (it.place.far) { L.setAttribute('x1', it.x._mid[0]); L.setAttribute('y1', it.x._mid[1]); L.setAttribute('x2', px); L.setAttribute('y2', py); L.style.opacity = clamp(s) * 0.7; }
          else L.style.opacity = 0;
        }
      });
      this.rulers.forEach((x) => { if (!(x._vis && x._lab > 0)) { x.pill.style.opacity = 0; x.lead.style.opacity = 0; } });
      // source cards go where the labels are not
      this.placeCards(t, View, homeCam, items.map((it) => it.rect));

      // ---- "? m" ruler of the relative beat
      if (this.qr) {
        const qa = ((R.c.phases || {}).unknown) || [2.4, 4.3];
        const q = inShot(R) && (R.c.unknownRuler !== false) ? Math.min(ease(span(t - R.t0, qa[0], 0.35)), 1 - ease(span(t - R.t0, qa[1], 0.3))) : 0;
        const Pa = this.qr.r.A.map((v) => v * kScale), Pb = this.qr.r.B.map((v) => v * kScale);
        const a = this.project(Pa), b = this.project(Pb);
        for (const l of [this.qr.halo, this.qr.line]) { l.setAttribute('x1', a.p[0]); l.setAttribute('y1', a.p[1]); l.setAttribute('x2', b.p[0]); l.setAttribute('y2', b.p[1]); }
        this.qr.g.style.opacity = q;
        const my = Math.min(a.p[1], b.p[1]) - 40;
        Object.assign(this.qr.pill.style, { left: (a.p[0] + b.p[0]) / 2 + 'px', top: my + 'px', opacity: q, transform: `translate(-50%, -50%) scale(${back(q, 1.5)})` });
      }

      // ---- browser, plot, fly pills, cards
      this.drawBrowser(t);
      this.drawPlot(t);
      this.drawFlies(t);

      // ---- badge
      const bc = Me.c || {};
      this.badge.style.opacity = Me.on ? Math.min(ease(span(t, Me.t0 + ((bc.phases || {}).badge ?? 2.2), 0.4)), 1 - ease(span(t, Me.t1 - 0.6, 0.5))) : 0;

      // ---- captions / titles
      const sc = seg.kind === 'shot' ? seg.cfg : {};
      const ts = t - seg.t0, tr = style.transition;
      let capA = Math.min(clamp(ts / tr), clamp((seg.dur - ts) / tr));
      let cap = sc.caption || '', sub = sc.sub || '';
      if (seg.id === 'grid') { capA = Math.min(capA, 1 - ease(span(t, G.t1 - (G.c.hold ?? 2.5), 0.5))); }
      if (this.cap.children[0].textContent !== cap) this.cap.children[0].textContent = cap;
      if (this.cap.children[1].textContent !== sub) this.cap.children[1].textContent = sub;
      const sfa = this.safeArea(), cx = (sc.captionX ?? style.captionX) * this.W, cy = sfa.y0 + (sc.captionY ?? style.captionY) * (sfa.y1 - sfa.y0);   // in the visible part
      if (this.safe) { this.badge.style.left = (this.safe.x0 + 60) + 'px'; this.badge.style.bottom = (this.H - this.safe.y1 + 60) + 'px'; }
      this.cap.style.opacity = cap ? capA : 0;
      this.cap.style.left = cx + 'px'; this.cap.style.top = cy + 'px';
      // one line, shrunk (never wrapped) when the visible part of the stage is narrower than the caption
      const sfc = this.safeArea(), cw = cap ? this.capSize().w : 0;
      this.capK = cw ? Math.min(1, (sfc.x1 - sfc.x0 - 64) / cw) : 1;
      this.cap.style.transform = `translate(-50%, calc(-50% + ${(1 - capA) * -16}px)) scale(${this.capK.toFixed(4)})`;
      let tA = 0, tMain = '', tSub = '';
      if (isTitle) { const tc = cfg[seg.which]; tA = capA; tMain = tc.title; tSub = tc.subtitle || ''; }
      if (G.on && t >= G.t1 - (G.c.hold ?? 2.5)) { tA = ease(span(t, G.t1 - (G.c.hold ?? 2.5) + 0.3, 0.6)); tMain = G.c.title || ''; tSub = G.c.subtitle || ''; }
      if (inShot(Op)) { tA = 1 - ease(span(t - Op.t0, Op.c.hold ?? 0.9, 0.5)); tMain = G.c.title || ''; tSub = G.c.subtitle || ''; }
      if (this.title.children[0].textContent !== tMain) this.title.children[0].textContent = tMain;
      if (this.title.children[1].textContent !== tSub) this.title.children[1].textContent = tSub;
      this.title.style.opacity = tMain ? tA : 0;
      this.title.style.transform = `translate(-50%, -50%) scale(${lerp(0.94, 1, easeOut(tA))})`;
      this.counter.style.opacity = 0; // no scene count: the wall shows that it scales, not how far
    }

    activeObj(t) { let k = 0; this.objs.forEach((ob) => { if (ob.t && t >= ob.t.focus) k = ob.k; }); return k; }
    capSize() {
      const r = this.cap, key = r.textContent;
      if (r._key !== key || !r._w) { r._key = key; r._w = r.offsetWidth; r._h = r.offsetHeight; }
      return { w: r._w, h: r._h };
    }
    captionRect() {
      const r = this.cap; if (!r || r.style.opacity === '0') return null;
      const k = this.capK || 1, { w: w0, h: h0 } = this.capSize(), w = w0 * k, hh = h0 * k; if (!w) return null;
      const x = parseFloat(r.style.left) - w / 2, y = parseFloat(r.style.top) - hh / 2;
      return { x, y, w, h: hh };
    }
    plotAlpha(t) {
      const V = this.T.vote, Me = this.T.metric;
      if (!V.on && !this.T.more.on) return 0;
      return Math.min(ease(span(t, V.t0, 0.6)), 1 - ease(span(t, Me.t0 + ((Me.c.phases || {}).plotOut ?? 0.5), 0.6)));
    }

    placeCards(t, View, homeCam, avoid = []) {
      const rects = [];
      const pr = this.plotRect(), pA = this.plotAlpha(t), capR = this.captionRect();
      this.objs.slice(1).forEach((ob) => {
        if (!ob.card) return;
        const [a, b] = ob.t.card;
        const pin = back(span(t, a, 0.3), 1.5), pout = ease(span(t, b - 0.25, 0.25));
        const s = Math.min(pin, 1 - pout) * (homeCam ? 1 : 0);
        if (s <= 0.001) { ob.card.style.opacity = 0; ob.card.style.visibility = 'hidden'; ob._cardR = null; ob._cardCand = undefined; return; }
        ob.card.style.visibility = 'visible';
        const w = ob.card.offsetWidth || 340, hh = ob.card.offsetHeight || 220;
        const bb = this.bboxScreen(ob, View);
        const gap = 34, gapClear = 84;
        const R0 = this.region(pA > 0.5 ? 'left' : 'full');
        const maxY = capR ? Math.min(R0.y + R0.h, capR.y - 18) : (R0.y + R0.h);
        const R = { x: R0.x, y: R0.y, w: R0.w, h: Math.max(hh + 10, maxY - R0.y) };
        const rawCands = [
          { x: bb.x + bb.w / 2 - w / 2, y: bb.y + bb.h + gapClear },
          { x: bb.x - gap - w, y: bb.y + bb.h / 2 - hh / 2 },
          { x: bb.x + bb.w + gap, y: bb.y + bb.h / 2 - hh / 2 },
          { x: bb.x + bb.w / 2 - w / 2, y: bb.y - gapClear - hh },
          { x: bb.x - gap - w, y: bb.y + bb.h - hh },
          { x: bb.x + bb.w + gap, y: bb.y + bb.h + 24 },
          { x: bb.x - gap - w, y: bb.y + bb.h + 24 },
        ];
        let best = null;
        rawCands.forEach((c, i) => {
          const cx = clamp(c.x, R.x, R.x + R.w - w), cy = clamp(c.y, R.y, R.y + R.h - hh);
          const r = { x: cx, y: cy, w, h: hh };
          const shift = Math.hypot(cx - c.x, cy - c.y);
          let cost = i * 40 + shift * 2 + 25 * overlap(r, bb);
          rects.forEach((q) => { cost += 30 * overlap(r, q); });
          avoid.forEach((q) => { if (q) cost += 40 * overlap(r, { x: q.x - 10, y: q.y - 8, w: q.w + 20, h: q.h + 16 }); });
          this.objs.forEach((o2) => { if (o2 !== ob && o2.t && t >= o2.t.mask) cost += 20 * overlap(r, this.bboxScreen(o2, View)); });
          if (pA > 0.05) cost += 40 * overlap(r, pr);
          if (capR) cost += 40 * overlap(r, capR);
          if (ob._cardCand === i) cost -= 4000;
          if (!best || cost < best.cost) best = { cost, r, i };
        });
        ob._cardCand = best.i;
        const r = best.r;
        Object.assign(ob.card.style, { left: r.x + 'px', top: r.y + 'px', opacity: clamp(s * 1.5), transform: `scale(${lerp(0.7, 1, Math.max(0, s))})` });
        ob._cardR = r;
        rects.push(r);
      });
      return rects;
    }

    drawPlot(t) {
      const P = this.plot; if (!P) return;
      const Fi = this.T.fit, Me = this.T.metric, V = this.T.vote;
      const pA = this.plotAlpha(t);
      const r = this.plotRect();
      Object.assign(P.el.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', opacity: clamp(pA * 1.4), transform: `translateX(${(1 - easeOut(pA)) * ((this.cfg.plot || {}).x < 0.5 ? -120 : 120)}px)`, visibility: pA > 0.001 ? 'visible' : 'hidden' });
      if (pA <= 0.001) return;
      const dimAll = Fi.on ? ease(span(t, Fi.t0 + 0.2, 0.5)) : 0;
      let nv = 0;
      P.curves.forEach((c) => {
        const ob = c.ru.ob;
        const ct = ob.t ? ob.t.curve : null;
        const i = ob.rulers.indexOf(c.ru.r);
        const k = ct ? back(span(t, ct[0] + i * 0.12, ct[1]), 1.4) : 0;
        if (k > 0.5) nv++;
        c.path.setAttribute('d', k > 0 ? P.pathOf(c.yy, k) : '');
        c.path.style.opacity = (k > 0 ? 1 : 0) * lerp(1, 0.35, dimAll);
        c.path.style.strokeWidth = ob.k === 0 ? 5 : 3.5;
      });
      P.cnt.textContent = nv ? `${nv} vote${nv > 1 ? 's' : ''}` : '';
      // the hero formula: real size / measured size = scale
      const c0 = P.curves.find((c) => c.ru.ob.k === 0);
      if (c0) {
        const a = Math.min(ease(span(t, c0.ru.ob.t.curve[0] + 0.3, 0.4)), 1 - ease(span(t, this.T.more.t0 + 0.8, 0.4)));
        const r0 = c0.ru.r;
        P.f0.textContent = `real ${fmtCm(r0.searched_m)} ÷ relative ${sig3(r0.rel_m / this.S.rel_median)} u = ${fmtLen(c0.peakM)} per u`;
        P.f0.setAttribute('x', clamp(c0.peakX, 200, P.w - 200)); P.f0.setAttribute('y', P.y(Math.max(...c0.yy)) - 22);
        P.f0.style.opacity = a;
      }
      // the votes multiplied rise as one curve; then the priors come in and multiply in too: the curve moves to the
      // posterior, whose peak (the marker) is the final scale
      const ft = (a, d) => (Fi.on ? span(t, Fi.t0 + a, d) : 0);
      const pk = back(ft(0.3, 0.8), 1.2), mph = ease(ft(2.0, 1.0)), pr = ease(ft(1.5, 0.5));
      P.priors.forEach((p) => { p.path.style.opacity = pr * 0.9; });
      P.pl.style.opacity = pr;
      const yy = pk > 0 ? P.post(mph) : null;
      P.postEl.setAttribute('d', yy ? P.pathOf(yy, pk) : '');
      P.fillEl.setAttribute('d', yy ? P.pathOf(yy, pk) + `L${P.x(P.grid[P.grid.length - 1])},${P.y(0)}L${P.x(P.grid[0])},${P.y(0)}Z` : '');
      const ca = Math.min(ease(ft(0.8, 0.35)), 1 - ease(ft(1.7, 0.35)));
      P.cdot.style.opacity = ca; P.clab.style.opacity = ca;
      const mk = Fi.on ? back(ft(3.1, 0.5), 1.8) : 0;
      P.mark.style.opacity = clamp(mk);
      P.mark.style.transform = `translateY(${(1 - clamp(mk)) * -30}px)`;
    }

    // real sizes flying from the web page / source card into their curve in the plot
    drawFlies(t) {
      const P = this.plot, pr = this.plotRect(), sr = this.stage.getBoundingClientRect(), k = this.k || 1;
      const Sx = this.T.search;
      this.flies.forEach((f) => {
        const ob = f.ob; if (!ob.t || !P) { f.el.style.opacity = 0; return; }
        const c = P.curves.find((x) => x.ru.r === f.r);
        const end = c ? [pr.x + c.peakX, pr.y + P.y(Math.max(...c.yy)) - 8] : [pr.x + pr.w / 2, pr.y + 40];
        let start = null, a = 0, s = 1;
        const rIdx = Math.max(0, ob.rulers.indexOf(f.r));
        const [f0Base, fd] = ob.t.fly;
        const f0 = ob.k === 0 ? f0Base : f0Base + rIdx * 0.18;
        if (ob.k === 0) {
          // appears right under the ruler's own (relative) label at the start of the vote beat, then flies to the plot
          const ts = ob.t.show ?? f0;
          if (t < ts) { f.el.style.opacity = 0; return; }
          const lr = this.rulers.find((x) => x.r === f.r);
          const L = lr && lr._lr;
          if (L && t < f0) this._realAt = [L.x, L.y - L.h / 2 - 26];
          const at = this._realAt || (L ? [L.x, L.y - L.h / 2 - 26] : [this.W / 2, this.H / 2]);
          const pin = back(span(t, ts, 0.4), 1.7);
          start = at; a = clamp(pin * 2); s = lerp(0.6, 1, pin);
        } else {
          const el = ob.valEls && ob.valEls[f.r.dimension];
          if (!el || t < f0) { f.el.style.opacity = 0; return; }
          if (ob._cardR) {
            const b = el.getBoundingClientRect();
            start = [(b.left + b.width / 2 - sr.left) / k, (b.top + b.height / 2 - sr.top) / k];
            ob._valPos = ob._valPos || {}; ob._valPos[f.r.dimension] = start;
          } else start = (ob._valPos && ob._valPos[f.r.dimension]) || end;
          a = 1; s = 1;
        }
        const q = span(t, f0, fd), e = ease(q);
        if (q >= 1) { f.el.style.opacity = 0; return; }
        const mx = (start[0] + end[0]) / 2, my = Math.min(start[1], end[1]) - 110 - rIdx * 60;
        const x = (1 - e) * (1 - e) * start[0] + 2 * (1 - e) * e * mx + e * e * end[0];
        const y = (1 - e) * (1 - e) * start[1] + 2 * (1 - e) * e * my + e * e * end[1];
        Object.assign(f.el.style, { left: x + 'px', top: y + 'px', opacity: a * (1 - clamp((q - 0.85) / 0.15)), transform: `translate(-50%, -50%) scale(${s * lerp(1, 0.7, e)})` });
      });
    }

    // ---------------------------------------------------------------------------------- transport
    play() {
      if (this.playing) return;
      this.playing = true;
      let last = performance.now();
      const step = async (now) => {
        if (!this.playing) return;
        const dt = (now - last) / 1000; last = now;
        let t = this.t + dt;
        if (t >= this.duration) t = this.opts.loop ? 0 : this.duration;
        await this.seek(t);
        if (!this.opts.loop && t >= this.duration) { this.pause(); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      this.emit('play');
    }
    pause() { this.playing = false; this.emit('pause'); }
    toggle() { this.playing ? this.pause() : this.play(); }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  M.Story = Story;
  M.story = { merge, deep, loadScene };
})();
