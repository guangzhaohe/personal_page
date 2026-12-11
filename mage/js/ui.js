/* Shared UI helpers: element builder, nav highlight, lightbox, SVG ruler drawing in the figures' glass style. */
(function () {
  'use strict';
  const M = window.MAGE;
  const SVGNS = 'http://www.w3.org/2000/svg';

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) e.style.setProperty(sk, sv); else e.style[sk] = sv; } }
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'html') e.innerHTML = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  }

  function s(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
    return e;
  }

  const DIM = { height: 'purple', length: 'pink', width: 'amber', depth: 'amber', diameter: 'pink' };
  const HEX = { blue: '#3b82f6', purple: '#8b5cf6', pink: '#ec4899', amber: '#f59e0b', green: '#10a37f', red: '#e5484d', slate: '#475569', magenta: '#c84fd0', ink: '#2b3440' };
  function dimColor(dim) { return DIM[(dim || '').toLowerCase()] || 'blue'; }

  function mix(hex, w, t) { // mix hex colour with white by t
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    const f = (c) => Math.round(c + (255 - c) * t);
    return `rgb(${f(r)},${f(g)},${f(b)})`;
  }

  /* One shared <defs> with glass gradients so overlays can reference them. */
  function ensureDefs() {
    if (document.getElementById('glass-defs')) return;
    const svg = s('svg', { id: 'glass-defs', width: 0, height: 0, style: 'position:absolute;width:0;height:0' });
    const defs = s('defs');
    for (const [name, hex] of Object.entries(HEX)) {
      const g = s('radialGradient', { id: 'bead-' + name, cx: '38%', cy: '32%', r: '75%' });
      g.append(s('stop', { offset: '0%', 'stop-color': mix(hex, 0, .62), 'stop-opacity': .95 }));
      g.append(s('stop', { offset: '55%', 'stop-color': hex, 'stop-opacity': .78 }));
      g.append(s('stop', { offset: '100%', 'stop-color': hex, 'stop-opacity': .95 }));
      defs.append(g);
    }
    const rim = s('linearGradient', { id: 'bead-rim', x1: '0', y1: '0', x2: '1', y2: '1' });
    rim.append(s('stop', { offset: '0%', 'stop-color': '#fff', 'stop-opacity': .95 }));
    rim.append(s('stop', { offset: '55%', 'stop-color': '#fff', 'stop-opacity': .1 }));
    rim.append(s('stop', { offset: '100%', 'stop-color': '#fff', 'stop-opacity': .45 }));
    defs.append(rim);
    const f = s('filter', { id: 'soft-shadow', x: '-50%', y: '-50%', width: '200%', height: '200%' });
    f.append(s('feDropShadow', { dx: 0, dy: 1.2, stdDeviation: 1.6, 'flood-color': '#0f172a', 'flood-opacity': .35 }));
    defs.append(f);
    svg.append(defs);
    document.body.append(svg);
  }

  /* An overlay for a stage: an svg (viewBox = image pixels W x H, lines) and an HTML layer (glass beads and pills).
     Coordinates are normalized image coords, so the overlay follows the stage at any size. */
  function overlay(stage, W, H) {
    const svg = s('svg', { class: 'ov', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    const layer = h('div', { class: 'ovl' });
    stage.append(svg, layer);
    return { svg, layer, W, H, clear() { svg.innerHTML = ''; layer.innerHTML = ''; } };
  }

  /* Ruler in the figures' style: pale halo + solid line, lensing glass beads at both ends, a glass value pill
     offset perpendicular to the line. Returns the created nodes so callers can highlight or remove them. */
  function drawRuler(ov, p0, p1, color, opts = {}) {
    const hex = HEX[color] || color;
    const cname = color in HEX ? color : 'blue';
    const x0 = p0[0] * ov.W, y0 = p0[1] * ov.H, x1 = p1[0] * ov.W, y1 = p1[1] * ov.H;
    const g = s('g', { class: 'ruler-g' });
    const lw = opts.width || 3;
    g.append(s('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: mix(hex, 0, .5), 'stroke-width': lw * 2.3, 'stroke-opacity': .6, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }));
    g.append(s('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: hex, 'stroke-width': lw, 'stroke-linecap': 'round', 'stroke-dasharray': opts.dashed ? '6 6' : null, 'vector-effect': 'non-scaling-stroke' }));
    ov.svg.append(g);
    const nodes = [g];
    for (const p of [p0, p1]) {
      const b = h('span', { class: 'bead lg' + (opts.big ? ' big' : ''), style: { left: p[0] * 100 + '%', top: p[1] * 100 + '%', '--c': hex }, 'data-lg-bevel': '6', 'data-lg-strength': '0.55', 'data-lg-magnify': '0.18' });
      ov.layer.append(b); nodes.push(b);
    }
    if (opts.label) {
      let nx = -(y1 - y0), ny = x1 - x0; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      if (ny > 0 || (Math.abs(ny) < 1e-3 && nx > 0)) { nx = -nx; ny = -ny; }
      const off = opts.labelOffset ?? 18;
      const mu = Math.min(.9, Math.max(.1, (p0[0] + p1[0]) / 2)), mv = Math.min(.93, Math.max(.07, (p0[1] + p1[1]) / 2));
      const pl = h('span', { class: `gpill sm lg c-${cname} ovpill`, 'data-lg-bevel': '5', 'data-lg-strength': '0.35',
        style: { left: mu * 100 + '%', top: mv * 100 + '%', transform: `translate(calc(-50% + ${nx * off}px), calc(-50% + ${ny * off}px))` } }, opts.label);
      ov.layer.append(pl); nodes.push(pl);
    }
    return nodes;
  }

  /* Move a ruler drawn by drawRuler to new endpoints (normalized coords of the overlay), without rebuilding it, so
     glass beads keep their lens and hover state. Used by the 3D views, which re-project every frame. */
  function updateRuler(nodes, ov, p0, p1, opts = {}) {
    const [g, b0, b1, pl] = nodes;
    const x0 = p0[0] * ov.W, y0 = p0[1] * ov.H, x1 = p1[0] * ov.W, y1 = p1[1] * ov.H;
    g.querySelectorAll('line').forEach((l) => { l.setAttribute('x1', x0); l.setAttribute('y1', y0); l.setAttribute('x2', x1); l.setAttribute('y2', y1); });
    b0.style.left = p0[0] * 100 + '%'; b0.style.top = p0[1] * 100 + '%';
    b1.style.left = p1[0] * 100 + '%'; b1.style.top = p1[1] * 100 + '%';
    if (pl) {
      let nx = -(y1 - y0), ny = x1 - x0; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      if (ny > 0 || (Math.abs(ny) < 1e-3 && nx > 0)) { nx = -nx; ny = -ny; }
      const off = opts.labelOffset ?? 18;
      const mu = Math.min(.9, Math.max(.1, (p0[0] + p1[0]) / 2)), mv = Math.min(.93, Math.max(.07, (p0[1] + p1[1]) / 2));
      pl.style.left = mu * 100 + '%'; pl.style.top = mv * 100 + '%';
      pl.style.transform = `translate(calc(-50% + ${nx * off}px), calc(-50% + ${ny * off}px))`;
    }
  }

  function pill(text, color = 'slate', cls = '') { return h('span', { class: `gpill c-${color} ${cls}` }, text); }

  /* nav highlight */
  function initNav() {
    const links = [...document.querySelectorAll('.navlinks a')];
    const secs = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((ents) => {
      ents.forEach((e) => {
        if (e.isIntersecting) links.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id));
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    secs.forEach((x) => io.observe(x));
  }

  function initLightbox() {
    const lb = document.getElementById('lightbox');
    if (!lb) return;
    document.addEventListener('click', (e) => {
      const img = e.target.closest('.zoomable img');
      if (!img) return;
      lb.querySelector('img').src = img.src; lb.hidden = false;
    });
    lb.addEventListener('click', () => { lb.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') lb.hidden = true; });
  }

  function fail(el, err) {
    console.error(err);
    el.innerHTML = '';
    const missing = err && /Could not load data\//.test(err.message || '');
    el.append(h('div', { class: 'placeholder' }, missing
      ? h('span', null, 'Data for this section has not been built yet (' + err.message.replace('Could not load ', '') + ').')
      : h('span', { class: 'err' }, 'Could not load this section. ' + (err && err.message ? err.message : ''))));
  }

  function seeded(seed) { // mulberry32
    let a = seed >>> 0;
    return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }

  M.ui = { h, s, overlay, drawRuler, updateRuler, pill, dimColor, HEX, mix, ensureDefs, fail, seeded };
  document.addEventListener('DOMContentLoaded', () => { initNav(); initLightbox(); });
})();
