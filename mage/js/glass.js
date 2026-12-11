/* Liquid glass for HTML elements.
   Every element with class "lg" gets its own SVG displacement lens, generated for its exact size and corner radius:
   near the rim the lens pulls in content from just outside the edge (a thick bevel bends light), the centre
   magnifies slightly, a light frost and saturation boost follow, and CSS adds the specular rim (top-left light).
   Chromium renders SVG filters inside backdrop-filter, so the lens refracts whatever is behind the element
   (photos, depth maps, WebGL canvases, ruler lines). Other browsers fall back to frosted glass. */
(function () {
  'use strict';
  const M = window.MAGE = window.MAGE || {};
  const ua = navigator.userAgentData;
  const chromium = !!(ua && ua.brands && ua.brands.some((b) => /Chromium|Google Chrome|Microsoft Edge/.test(b.brand)))
    || (/Chrome\//.test(navigator.userAgent) && !/Edg\/|OPR\//.test(navigator.userAgent) && !/Firefox/.test(navigator.userAgent));
  const REFRACT = chromium && CSS.supports('backdrop-filter', 'blur(1px)');
  document.documentElement.classList.toggle('lg-refract', REFRACT);

  const SVGNS = 'http://www.w3.org/2000/svg';
  let host = null, uid = 0;
  const mapCache = new Map();

  function hostDefs() {
    if (host) return host;
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
    svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
    svg.setAttribute('aria-hidden', 'true');
    host = document.createElementNS(SVGNS, 'defs');
    svg.append(host);
    document.body.append(svg);
    return host;
  }

  /* Displacement map for a rounded rectangle (w x h px, radius r, bevel width b). R,G encode x,y offsets. */
  function dispMap(w, h, r, b, mag) {
    const key = [w, h, r, b, mag].join(',');
    if (mapCache.has(key)) return mapCache.get(key);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const hx = w / 2, hy = h / 2;
    const ix = hx - r, iy = hy - r;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + .5 - hx, py = y + .5 - hy;
        const qx = Math.abs(px) - ix, qy = Math.abs(py) - iy;
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
        const outside = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r; // <0 inside
        const d = -outside; // distance to the rim, inside
        let nx, ny;
        if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; nx = qx / l * Math.sign(px); ny = qy / l * Math.sign(py); }
        else if (qx > qy) { nx = Math.sign(px); ny = 0; } else { nx = 0; ny = Math.sign(py); }
        // bevel: steep near the rim, flat inside (circular profile)
        let m = 0;
        if (d > 0 && d < b) { const t = 1 - d / b; m = 1 - Math.sqrt(Math.max(0, 1 - t * t)); m = Math.min(1, m * 1.25); }
        // sample outward near the rim (pull content in), inward at the centre (magnify)
        let dx = nx * m - (px / hx) * mag;
        let dy = ny * m - (py / hy) * mag;
        const o = (y * w + x) * 4;
        img.data[o] = Math.round(128 + Math.max(-1, Math.min(1, dx)) * 127);
        img.data[o + 1] = Math.round(128 + Math.max(-1, Math.min(1, dy)) * 127);
        img.data[o + 2] = 128;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL('image/png');
    mapCache.set(key, url);
    return url;
  }

  function buildFilter(id, w, h, opts) {
    const defs = hostDefs();
    let f = defs.querySelector('#' + id);
    if (f) f.remove();
    f = document.createElementNS(SVGNS, 'filter');
    f.id = id;
    f.setAttribute('x', '0'); f.setAttribute('y', '0');
    f.setAttribute('width', w); f.setAttribute('height', h);
    f.setAttribute('filterUnits', 'userSpaceOnUse');
    f.setAttribute('primitiveUnits', 'userSpaceOnUse');
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const r = Math.min(opts.radius, w / 2, h / 2);
    const b = Math.max(3, Math.min(opts.bevel, Math.min(w, h) / 2));
    const href = dispMap(w, h, r, b, opts.magnify);
    const scale = opts.strength * Math.min(w, h);
    const ab = opts.aberration;
    f.innerHTML = `
      <feImage href="${href}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
      <feGaussianBlur in="SourceGraphic" stdDeviation="${opts.frost}" result="src"/>
      ${ab > 0 ? `
      <feDisplacementMap in="src" in2="map" scale="${scale * (1 + ab)}" xChannelSelector="R" yChannelSelector="G" result="dr"/>
      <feDisplacementMap in="src" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="dg"/>
      <feDisplacementMap in="src" in2="map" scale="${scale * (1 - ab)}" xChannelSelector="R" yChannelSelector="G" result="db"/>
      <feColorMatrix in="dr" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>
      <feColorMatrix in="dg" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>
      <feColorMatrix in="db" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>
      <feBlend in="r" in2="g" mode="screen" result="rg"/>
      <feBlend in="rg" in2="b" mode="screen"/>` : `
      <feDisplacementMap in="src" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G"/>`}
    `;
    defs.append(f);
  }

  const DEFAULTS = { bevel: 14, strength: 0.42, magnify: 0.06, frost: 0.6, aberration: 0, saturate: 1.6, brightness: 1.04 };

  function optsFor(el) {
    const cs = getComputedStyle(el);
    const ds = el.dataset;
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    return {
      radius,
      bevel: ds.lgBevel ? +ds.lgBevel : Math.min(DEFAULTS.bevel, radius || DEFAULTS.bevel),
      strength: ds.lgStrength ? +ds.lgStrength : DEFAULTS.strength,
      magnify: ds.lgMagnify ? +ds.lgMagnify : DEFAULTS.magnify,
      frost: ds.lgFrost ? +ds.lgFrost : DEFAULTS.frost,
      aberration: ds.lgAberration ? +ds.lgAberration : DEFAULTS.aberration,
      saturate: ds.lgSaturate ? +ds.lgSaturate : DEFAULTS.saturate,
      brightness: ds.lgBrightness ? +ds.lgBrightness : DEFAULTS.brightness,
    };
  }

  const state = new WeakMap();
  const ro = 'ResizeObserver' in window ? new ResizeObserver((ents) => ents.forEach((e) => refresh(e.target))) : null;

  function refresh(el) {
    if (!REFRACT) return;
    const st = state.get(el);
    if (!st) return;
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (w < 4 || h < 4) return;
    if (st.w === w && st.h === h) return;
    st.w = w; st.h = h;
    const o = optsFor(el);
    buildFilter(st.id, w, h, o);
    const bf = `url(#${st.id}) saturate(${o.saturate}) brightness(${o.brightness})`;
    el.style.backdropFilter = bf;
    el.style.webkitBackdropFilter = bf;
  }

  function apply(el) {
    if (state.has(el)) { refresh(el); return; }
    state.set(el, { id: 'lg' + (++uid), w: 0, h: 0 });
    if (!REFRACT) return;
    refresh(el);
    if (ro) ro.observe(el);
  }

  function scan(root) {
    (root || document).querySelectorAll('.lg').forEach(apply);
  }

  function release(el) {
    const st = state.get(el);
    if (!st) return;
    if (ro) ro.unobserve(el);
    const f = host && host.querySelector('#' + st.id);
    if (f) f.remove();
    state.delete(el);
  }

  // Watch for new glass elements anywhere in the page.
  function watch() {
    scan();
    if (!('MutationObserver' in window)) return;
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        m.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          if (n.classList.contains('lg')) apply(n);
          n.querySelectorAll && n.querySelectorAll('.lg').forEach(apply);
        });
        m.removedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          if (n.classList && n.classList.contains('lg')) release(n);
          n.querySelectorAll && n.querySelectorAll('.lg').forEach(release);
        });
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  /* Segmented control with a liquid glass thumb, after iOS 26.
     The thumb is driven by springs (position and width), not keyframes. While it moves it lifts into a clear lens
     above the labels (grows, magnifies, refracts what it passes) and deforms like a drop: it stretches along its
     velocity and thins across it. At rest it settles back into a soft white pill behind the selected label.
     The selected pill can be dragged across the options and snaps to the nearest one on release.
     The thumb keeps one width per target and animates only transforms, so its refraction filter is built once. */
  function segmented(container, onPick) {
    container.classList.add('seg');
    // the track's frosted glass is drawn by a background layer (CSS ::before), not by a backdrop-filter on the
    // container: a backdrop-filter there would make the container the thumb's backdrop root, and the lens would
    // only see the labels over nothing (it turns grey). This way the thumb refracts the real page behind it.
    if (container.classList.contains('lg')) { container.classList.remove('lg'); release(container); container.style.backdropFilter = ''; container.style.webkitBackdropFilter = ''; }
    let thumb = container.querySelector(':scope > .seg-thumb');
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'seg-thumb lg';
      thumb.dataset.lgMagnify = '0.18';
      thumb.dataset.lgStrength = '0.5';
      thumb.dataset.lgBevel = '10';
      thumb.dataset.lgFrost = '0.15';
      thumb.dataset.lgAberration = '0.06';
      thumb.innerHTML = '<span class="fill"></span><span class="spec"></span>';
      container.prepend(thumb);
    }
    const buttons = () => [...container.querySelectorAll(':scope > button')];
    const reserve = () => buttons().forEach((b) => {
      b.style.minWidth = '';
      const on = b.classList.contains('on');
      b.classList.add('on');
      const w = b.getBoundingClientRect().width;
      if (!on) b.classList.remove('on');
      if (w) b.style.minWidth = Math.ceil(w) + 'px';
    });
    reserve();

    // spring state
    const S = { x: 0, w: 0, y: 0, h: 0, vx: 0, vw: 0, X: 0, W: 0, lift: 0, liftT: 0, drag: null, raf: 0, ready: false };
    const K = 520, ZETA = 0.58; // stiffness, damping ratio (a little overshoot)
    const C = 2 * Math.sqrt(K) * ZETA;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const apply = () => {
      const speed = Math.abs(S.vx);
      const stretch = 1 + Math.min(0.5, speed / 1500);     // along motion
      const thin = 1 / Math.sqrt(stretch);                  // keep the area: a drop
      const grow = 1 + 0.16 * S.lift;                       // lifted into a lens
      const sx = (S.w / Math.max(1, S.W)) * stretch * grow, sy = thin * grow;
      // scale about the centre
      const cx = S.x + S.w / 2, cy = S.y + S.h / 2;
      thumb.style.transform = `translate(${cx - S.W / 2}px, ${cy - S.h / 2}px) scale(${sx}, ${sy})`;
      thumb.style.setProperty('--fill', String(Math.max(0, 1 - S.lift * 1.6)));
      thumb.style.setProperty('--spec', String(Math.max(-1, Math.min(1, S.vx / 1200))));
      thumb.classList.toggle('lifted', S.lift > 0.25);
    };
    const tick = (now) => {
      const dt = Math.min(0.032, (now - (S.t || now)) / 1000) || 0.016; S.t = now;
      if (!S.drag) {
        const ax = K * (S.X - S.x) - C * S.vx;
        S.vx += ax * dt; S.x += S.vx * dt;
      } else {
        const nx = S.drag.x - S.w / 2;
        S.vx = (nx - S.x) / dt * 0.6 + S.vx * 0.4; S.x = nx;
      }
      const aw = K * (S.W - S.w) - C * S.vw; S.vw += aw * dt; S.w += S.vw * dt;
      const moving = !!S.drag || Math.abs(S.X - S.x) > 1.5 || Math.abs(S.vx) > 40;
      S.liftT = moving ? 1 : 0;
      S.lift += (S.liftT - S.lift) * Math.min(1, dt * (S.liftT ? 18 : 7));
      apply();
      const settled = !moving && Math.abs(S.vw) < 1 && Math.abs(S.W - S.w) < 0.3 && S.lift < 0.01;
      if (settled) { S.x = S.X; S.w = S.W; S.lift = 0; S.vx = 0; apply(); S.raf = 0; S.t = 0; return; }
      S.raf = requestAnimationFrame(tick);
    };
    const kick = () => { if (!S.raf) S.raf = requestAnimationFrame(tick); };

    const target = (btn, instant) => {
      if (!btn) { thumb.style.opacity = 0; return; }
      thumb.style.opacity = 1;
      S.X = btn.offsetLeft; S.Wt = btn.offsetWidth; S.y = btn.offsetTop; S.h = btn.offsetHeight;
      if (S.W !== S.Wt) { S.W = S.Wt; thumb.style.width = S.W + 'px'; }
      thumb.style.height = S.h + 'px';
      if (instant || reduce || !S.ready) { S.x = S.X; S.w = S.W; S.vx = S.vw = 0; S.lift = 0; S.ready = true; apply(); return; }
      kick();
    };
    const sync = (instant) => target(container.querySelector(':scope > button.on'), instant);
    const select = (b) => {
      buttons().forEach((x) => x.classList.toggle('on', x === b));
      sync(false);
      if (onPick) onPick(b);
    };

    // press on the selected option to grab the pill and drag it; a click elsewhere moves it there
    container.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('button');
      if (!b || b.parentElement !== container || e.button !== 0) return;
      if (b.classList.contains('on') && !reduce) {
        const r = container.getBoundingClientRect();
        S.drag = { x: e.clientX - r.left + container.scrollLeft, startX: e.clientX, moved: false, id: e.pointerId };
        container.setPointerCapture(e.pointerId);
        kick();
      }
    });
    container.addEventListener('pointermove', (e) => {
      if (!S.drag) return;
      const r = container.getBoundingClientRect();
      const bs = buttons(); const first = bs[0], last = bs[bs.length - 1];
      const lo = first.offsetLeft + S.w / 2 - 6, hi = last.offsetLeft + last.offsetWidth - S.w / 2 + 6;
      S.drag.x = Math.max(lo, Math.min(hi, e.clientX - r.left + container.scrollLeft));
      if (Math.abs(e.clientX - S.drag.startX) > 4) S.drag.moved = true;
      kick();
    });
    const endDrag = () => {
      if (!S.drag) return;
      const moved = S.drag.moved, cx = S.drag.x;
      S.drag = null;
      if (!moved) { kick(); return; }
      // snap to the nearest option
      let best = null, bd = Infinity;
      buttons().forEach((b) => { const d = Math.abs(b.offsetLeft + b.offsetWidth / 2 - cx); if (d < bd) { bd = d; best = b; } });
      container._suppressClick = true;
      if (best && !best.classList.contains('on')) select(best); else sync(false);
      kick();
    };
    container.addEventListener('pointerup', endDrag);
    container.addEventListener('pointercancel', endDrag);
    container.addEventListener('click', (e) => {
      if (container._suppressClick) { container._suppressClick = false; return; }
      const b = e.target.closest('button');
      if (!b || b.parentElement !== container) return;
      if (b.classList.contains('on')) { kick(); return; }
      select(b);
    });
    if (ro) new ResizeObserver(() => sync(true)).observe(container);
    requestAnimationFrame(() => sync(true));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { reserve(); sync(true); });
    return { sync };
  }

  M.glass = { apply, scan, release, segmented, REFRACT };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
})();
