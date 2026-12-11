/* Data registry and decoders. Works from file:// (no fetch, no modules).
   Data files are classic scripts that call MAGE.data(key, obj); MAGE.load(key, src) injects the script on demand. */
(function () {
  'use strict';
  const store = new Map();
  const waiting = new Map();
  const inflight = new Map();

  function data(key, obj) {
    store.set(key, obj);
    const w = waiting.get(key);
    if (w) { w.forEach((r) => r(obj)); waiting.delete(key); }
  }

  function get(key) { return store.get(key); }

  function load(key, src) {
    if (store.has(key)) return Promise.resolve(store.get(key));
    if (inflight.has(key)) return inflight.get(key);
    const p = new Promise((resolve, reject) => {
      if (!waiting.has(key)) waiting.set(key, []);
      waiting.get(key).push(resolve);
      const s = document.createElement('script');
      s.src = window.MAGE_V ? src + (src.includes('?') ? '&' : '?') + 'v=' + window.MAGE_V : src; // never mix versions
      s.async = true;
      s.onerror = () => { inflight.delete(key); reject(new Error('Could not load ' + src)); };
      s.onload = () => { if (!store.has(key)) { inflight.delete(key); reject(new Error(src + ' did not register ' + key)); } };
      document.head.appendChild(s);
    });
    inflight.set(key, p);
    return p;
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function inflate(bytes) {
    // zlib stream ("deflate" in the Compression Streams spec)
    const ds = new DecompressionStream('deflate');
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
  }

  /* Depth codec, mirrors scripts/webdata.py. Returns {w, h, f, d: Float32Array (metres, 0 = invalid)}. */
  const depthCache = new WeakMap();
  function decodeDepth(enc) {
    if (depthCache.has(enc)) return depthCache.get(enc);
    const p = (async () => {
      const raw = await inflate(b64ToBytes(enc.b64));
      const n = enc.w * enc.h;
      const d = new Float32Array(n);
      let i = 0, pos = 0, q = 0;
      while (i < n) {
        let z = 0, shift = 0, b;
        do { b = raw[pos++]; z += (b & 127) * Math.pow(2, shift); shift += 7; } while (b & 128);
        const dl = (z % 2) ? -(z + 1) / 2 : z / 2;
        q = (i % enc.w === 0) ? dl : q + dl;
        d[i] = q > 0 ? Math.exp((q - 1) * enc.step + enc.lmin) : 0;
        i++;
      }
      return { w: enc.w, h: enc.h, f: enc.f, d };
    })();
    depthCache.set(enc, p);
    return p;
  }

  async function decodeBytes(b64) { return inflate(b64ToBytes(b64)); }

  /* Robust depth at normalized image coords (u, v): median of valid pixels in a (2r+1)^2 window. */
  function depthAt(D, u, v, r = 2) {
    const x0 = Math.floor(u * D.w), y0 = Math.floor(v * D.h);
    const vals = [];
    for (let y = y0 - r; y <= y0 + r; y++) {
      if (y < 0 || y >= D.h) continue;
      for (let x = x0 - r; x <= x0 + r; x++) {
        if (x < 0 || x >= D.w) continue;
        const z = D.d[y * D.w + x];
        if (z > 0) vals.push(z);
      }
    }
    if (vals.length < Math.max(1, ((2 * r + 1) ** 2) * 0.2)) return 0;
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1];
  }

  /* Unproject normalized image coords with normalized intrinsics (OpenCV camera: x right, y down, z forward). */
  function unproject(K, u, v, z) {
    return [(u - K.cx) / K.fx * z, (v - K.cy) / K.fy * z, z];
  }

  function dist3(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

  /* Metric length between two normalized image points in a depth map; null where depth is missing. */
  function measure(D, K, p0, p1, r = 2) {
    const z0 = depthAt(D, p0[0], p0[1], r), z1 = depthAt(D, p1[0], p1[1], r);
    if (!z0 || !z1) return null;
    return dist3(unproject(K, p0[0], p0[1], z0), unproject(K, p1[0], p1[1], z1));
  }

  /* Colour map for log depth: red near, through amber and teal, to blue and violet far. */
  const STOPS = [[0, [229, 72, 77]], [0.25, [245, 158, 11]], [0.5, [94, 196, 160]], [0.75, [59, 130, 246]], [1, [91, 72, 200]]];
  function cmap(t) {
    t = Math.min(1, Math.max(0, t));
    for (let i = 1; i < STOPS.length; i++) {
      if (t <= STOPS[i][0]) {
        const [t0, c0] = STOPS[i - 1], [t1, c1] = STOPS[i];
        const a = (t - t0) / (t1 - t0);
        return [c0[0] + (c1[0] - c0[0]) * a, c0[1] + (c1[1] - c0[1]) * a, c0[2] + (c1[2] - c0[2]) * a];
      }
    }
    return STOPS[STOPS.length - 1][1];
  }

  function percentileRange(D, lo = 0.02, hi = 0.98) {
    const v = [];
    const step = Math.max(1, Math.floor(D.d.length / 40000));
    for (let i = 0; i < D.d.length; i += step) if (D.d[i] > 0) v.push(D.d[i]);
    if (!v.length) return [0.5, 10];
    v.sort((a, b) => a - b);
    return [v[Math.floor(lo * (v.length - 1))], v[Math.floor(hi * (v.length - 1))]];
  }

  /* Draw a depth map into a canvas (at depth resolution); invalid pixels get `invalid` rgba. */
  function paintDepth(canvas, D, range, invalid = [236, 238, 242, 255]) {
    canvas.width = D.w; canvas.height = D.h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(D.w, D.h);
    const l0 = Math.log(range[0]), l1 = Math.log(range[1]);
    for (let i = 0; i < D.d.length; i++) {
      const z = D.d[i], o = i * 4;
      if (z > 0) {
        const c = cmap((Math.log(z) - l0) / (l1 - l0));
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
      } else {
        img.data[o] = invalid[0]; img.data[o + 1] = invalid[1]; img.data[o + 2] = invalid[2]; img.data[o + 3] = invalid[3];
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function loadImage(src) {
    return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
  }
  /* an image that is fully decoded (ready to paint without a flash) */
  async function decoded(src) {
    const im = new Image(); im.src = src;
    try { await im.decode(); } catch (e) { await new Promise((r) => { im.onload = r; im.onerror = r; }); }
    return im;
  }
  /* resolve after n painted frames */
  function frames(n = 2) { return new Promise((r) => { const f = (k) => (k ? requestAnimationFrame(() => f(k - 1)) : r()); f(n); }); }

  function fmtLen(m) {
    if (m == null || !isFinite(m)) return 'n/a';
    if (m < 0.1) return (m * 100).toFixed(1) + ' cm';
    if (m < 10) return m.toFixed(2) + ' m';
    return m.toFixed(1) + ' m';
  }

  /* Run fn once when el scrolls near the viewport. */
  function whenVisible(el, fn) {
    if (!('IntersectionObserver' in window)) { fn(); return; }
    const io = new IntersectionObserver((ents) => {
      if (ents.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
    }, { rootMargin: '400px 0px' });
    io.observe(el);
  }

  window.MAGE = Object.assign(window.MAGE || {}, {
    data, get, load, b64ToBytes, inflate, decodeDepth, decodeBytes, depthAt, unproject, dist3, measure,
    cmap, percentileRange, paintDepth, loadImage, decoded, frames, fmtLen, whenVisible,
  });
})();
