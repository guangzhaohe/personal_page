/* Results charts for the public page, drawn from the paper's numbers (data/results.js, built by
   scripts/build_results.py from the paper's tables and figure data).

   Two components: ranked bars (one highlighted entity, the rest gray, rows glide to their new rank when the slice
   changes) and a line chart (SVG, log x, hover crosshair). Highlight-one-gray-the-rest, values at bar tips, a table
   view for the full benchmark; text never wears a series colour. */
(function () {
  'use strict';
  const M = window.MAGE;
  const { h } = M.ui;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs || {}) if (attrs[k] != null) e.setAttribute(k, attrs[k]); return e; };
  const COL = { mage: '#8b5cf6', agent: '#3b82f6', base: '#b4bcc8', baseHi: '#64748b' };
  const METRIC = {
    absrel: { name: 'AbsRel', dir: 'lower is better', lower: true, fmt: (v) => v.toFixed(2) + '%' },
    delta1: { name: 'δ₁', dir: 'higher is better', lower: false, fmt: (v) => v.toFixed(1) + '%' },
  };
  const fmtN = (n) => n >= 1000 ? (n / 1000).toFixed(n % 1000 ? 1 : 0).replace(/\.0$/, '') + 'K' : String(n);

  function seg(opts, value, onPick, cls = '') {
    const el = h('div', { class: 'seg lg small ' + cls }, opts.map(([k, label]) => h('button', { class: k === value ? 'on' : '', 'data-k': k }, label)));
    requestAnimationFrame(() => M.glass.segmented(el, (b) => onPick(b.dataset.k)));
    return el;
  }

  /* ---------------------------------------------------------------------------------------------- ranked bars */
  class Bars {
    constructor(root) {
      this.root = h('div', { class: 'rb' });
      this.tip = h('div', { class: 'rb-tip' });
      root.append(this.root, this.tip);
      this.rows = new Map();
      this.ROW = 34;
    }
    /* items: [{name, value, hl, color, note, tip}] ; lower: smaller is better (sorts ascending) */
    set(items, lower, fmt) {
      const sorted = items.slice().sort((a, b) => lower ? a.value - b.value : b.value - a.value);
      const max = Math.max(...items.map((i) => i.value)) * 1.0;
      this.root.style.height = sorted.length * this.ROW + 'px';
      const seen = new Set();
      sorted.forEach((it, rank) => {
        let r = this.rows.get(it.name);
        if (!r) {
          const bar = h('span', { class: 'rb-bar' }), val = h('span', { class: 'rb-val' });
          const el = h('div', { class: 'rb-row', tabindex: 0 },
            h('span', { class: 'rb-name' }, it.name, it.note ? h('span', { class: 'rb-note' }, it.note) : null),
            h('span', { class: 'rb-track' }, bar, val));
          el.style.transform = `translateY(${rank * this.ROW}px)`;
          const show = () => { this.tip.innerHTML = r.tipHtml; this.tip.classList.add('on'); const b = el.getBoundingClientRect(), rb = this.root.getBoundingClientRect(); this.tip.style.left = Math.min(rb.width - 10, bar.getBoundingClientRect().right - rb.left + 52) + 'px'; this.tip.style.top = (b.top - rb.top + this.ROW / 2) + 'px'; };
          const hide = () => this.tip.classList.remove('on');
          el.addEventListener('pointerenter', show); el.addEventListener('pointerleave', hide);
          el.addEventListener('focus', show); el.addEventListener('blur', hide);
          r = { el, bar, val };
          this.rows.set(it.name, r);
          this.root.append(el);
        }
        seen.add(it.name);
        r.el.classList.toggle('hl', !!it.hl);
        r.el.style.setProperty('--c', it.hl ? it.color : COL.base);
        r.el.style.transform = `translateY(${rank * this.ROW}px)`;
        r.el.style.opacity = 1;
        r.bar.style.width = (it.value / max * 100).toFixed(2) + '%';
        r.val.style.left = `calc(${(it.value / max * 100).toFixed(2)}% + 8px)`;
        r.val.textContent = fmt(it.value);
        r.tipHtml = it.tip || '';
      });
      this.rows.forEach((r, name) => { if (!seen.has(name)) { r.el.remove(); this.rows.delete(name); } });
    }
  }

  /* ---------------------------------------------------------------------------------------------- line chart */
  class Line {
    constructor(root, o) {
      this.o = o;
      this.wrap = h('div', { class: 'lc' });
      this.svg = sv('svg', { class: 'lc-svg' });
      this.tip = h('div', { class: 'lc-tip' });
      this.wrap.append(this.svg, this.tip);
      root.append(this.wrap);
      this.hover = null;
      this.svg.addEventListener('pointermove', (e) => this.move(e));
      this.svg.addEventListener('pointerleave', () => { this.hover = null; this.tip.classList.remove('on'); this.draw(); });
      this.svg.addEventListener('click', (e) => { const i = this.nearest(e); if (i != null && this.o.onPick) this.o.onPick(i); });
      if ('ResizeObserver' in window) new ResizeObserver(() => this.draw()).observe(this.wrap);
    }
    set(d) { this.d = d; this.draw(); }
    geom() {
      const W = this.wrap.clientWidth || 600, H = this.o.height || 300;
      const L = 54, R = this.o.padR || 24, T = 18, B = 46;
      const { xs, ylo, yhi } = this.d;
      const lx0 = Math.log(xs[0]), lx1 = Math.log(xs[1]);
      const X = (x) => L + (Math.log(x) - lx0) / (lx1 - lx0) * (W - L - R);
      const Y = (y) => T + (1 - (y - ylo) / (yhi - ylo)) * (H - T - B);
      return { W, H, L, R, T, B, X, Y };
    }
    nearest(e) {
      if (!this.d) return null;
      const g = this.geom(), b = this.svg.getBoundingClientRect(), x = e.clientX - b.left;
      let bi = null, bd = 1e9;
      this.d.points.forEach((p, i) => { const dx = Math.abs(g.X(p.x) - x); if (dx < bd) { bd = dx; bi = i; } });
      return bi;
    }
    move(e) {
      const i = this.nearest(e);
      if (i == null) return;
      this.hover = i;
      if (this.o.onHover) this.o.onHover(i);
      this.draw();
    }
    draw() {
      const d = this.d; if (!d) return;
      const g = this.geom(), svg = this.svg;
      svg.setAttribute('viewBox', `0 0 ${g.W} ${g.H}`); svg.setAttribute('height', g.H);
      svg.innerHTML = '';
      const grid = sv('g', { class: 'lc-grid' });
      d.yticks.forEach((t) => {
        grid.append(sv('line', { x1: g.L, x2: g.W - g.R, y1: g.Y(t), y2: g.Y(t) }));
        const tx = sv('text', { x: g.L - 10, y: g.Y(t) + 5, 'text-anchor': 'end' }); tx.textContent = d.yfmt(t); grid.append(tx);
      });
      d.xticks.forEach((t) => {
        const tx = sv('text', { x: g.X(t), y: g.H - g.B + 22, 'text-anchor': 'middle' }); tx.textContent = d.xfmt(t); grid.append(tx);
        grid.append(sv('line', { class: 'tick', x1: g.X(t), x2: g.X(t), y1: g.H - g.B, y2: g.H - g.B + 5 }));
      });
      grid.append(sv('line', { class: 'axis', x1: g.L, x2: g.W - g.R, y1: g.H - g.B, y2: g.H - g.B }));
      const xl = sv('text', { class: 'lc-xlabel', x: (g.L + g.W - g.R) / 2, y: g.H - 4, 'text-anchor': 'middle' }); xl.textContent = d.xlabel; grid.append(xl);
      svg.append(grid);
      // reference lines (a constant: dashed, slate, labelled at its right end)
      (d.refs || []).forEach((r) => {
        svg.append(sv('line', { class: 'lc-ref', x1: g.L, x2: g.W - g.R, y1: g.Y(r.y), y2: g.Y(r.y) }));
        const t = sv('text', { class: 'lc-reflab', x: g.W - g.R, y: g.Y(r.y) + (r.below ? 17 : -7), 'text-anchor': 'end' }); t.textContent = r.label; svg.append(t);
      });
      // the selected x (slider / operating point)
      const sel = d.sel != null ? d.sel : null;
      if (sel != null) svg.append(sv('line', { class: 'lc-sel', x1: g.X(d.points[sel].x), x2: g.X(d.points[sel].x), y1: g.T - 6, y2: g.H - g.B }));
      // series: baselines first (under), the highlighted series last
      d.series.forEach((s) => {
        const pts = d.points.map((p, i) => [g.X(p.x), g.Y(s.get(p)), i]).filter((q) => isFinite(q[1]));
        const path = pts.map((q, k) => (k ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' ');
        if (s.hl) svg.append(sv('path', { d: path, class: 'lc-halo' }));
        svg.append(sv('path', { d: path, class: 'lc-line' + (s.dash ? ' dash' : ''), stroke: s.color }));
        if (s.hl) pts.forEach((q) => svg.append(sv('circle', { cx: q[0], cy: q[1], r: (q[2] === sel || q[2] === d.mark) ? 6.5 : 4, fill: s.color, class: 'lc-dot' + ((q[2] === sel || q[2] === d.mark) ? ' big' : '') })));
        // direct label at the right end
        const last = pts[pts.length - 1];
        if (s.label !== false && last) { const t = sv('text', { class: 'lc-lab' + (s.hl ? ' hl' : ''), x: last[0] + 8, y: last[1] + 5 + (s.dy || 0) }); t.textContent = s.name; svg.append(t); }
      });
      // marked point pill
      if (d.mark != null && d.markLabel) {
        const p = d.points[d.mark], hs = d.series.find((s) => s.hl), x = g.X(p.x), y = g.Y(hs.get(p));
        const anc = d.markAnchor || 'middle', t = sv('text', { class: 'lc-mark', x: anc === 'end' ? x + 4 : x, y: y + (d.markBelow ? 26 : -14), 'text-anchor': anc }); t.textContent = d.markLabel; svg.append(t);
      }
      // hover crosshair and tooltip
      if (this.hover != null) {
        const p = d.points[this.hover], x = g.X(p.x);
        svg.append(sv('line', { class: 'lc-cross', x1: x, x2: x, y1: g.T, y2: g.H - g.B }));
        d.series.forEach((s) => { const y = g.Y(s.get(p)); if (isFinite(y)) svg.append(sv('circle', { cx: x, cy: y, r: 4.5, fill: s.color, class: 'lc-hov' })); });
        this.tip.innerHTML = d.tip(p);
        this.tip.classList.add('on');
        const left = x / g.W * this.wrap.clientWidth;
        this.tip.style.left = left + 'px';
        this.tip.classList.toggle('flip', left > this.wrap.clientWidth * 0.62);
      }
    }
  }

  const ticks = (lo, hi, step) => { const t = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) t.push(+v.toFixed(6)); return t; };
  const legend = (items) => h('div', { class: 'lc-legend' }, items.map(([name, color, dash]) => h('span', null, h('i', { class: dash ? 'dash' : '', style: { '--c': color } }), name)));

  /* ------------------------------------------------------------------------------------- 1. the benchmark */
  function bench(root, R) {
    const st = { metric: 'absrel', ds: 'Average' };
    const methods = Object.keys(R.bench);
    const head = h('div', { class: 'res-ctl' });
    const tile = h('div', { class: 'res-tile' });
    const bars = h('div', { class: 'res-bars' });
    const foot = h('div', { class: 'res-foot' });
    const table = h('div', { class: 'res-table', hidden: true });
    const tbtn = h('button', { class: 'linkbtn', onclick: () => { table.hidden = !table.hidden; tbtn.textContent = table.hidden ? 'Full table' : 'Hide table'; } }, 'Full table');
    root.append(head, h('div', { class: 'res-body' }, bars, tile), foot, table);
    head.append(
      seg([['absrel', 'AbsRel'], ['delta1', 'δ₁']], st.metric, (k) => { st.metric = k; draw(); }),
      seg(R.datasets.map((d) => [d, d]), st.ds, (k) => { st.ds = k; draw(); }, 'res-ds'));
    foot.append(h('span', { class: 'res-note' }, 'Single image in with no camera intrinsics; average is the unweighted mean across all seven datasets.'), tbtn);
    const B = new Bars(bars);

    function draw() {
      const m = METRIC[st.metric];
      const v = (name) => R.bench[name][st.ds][st.metric];
      B.set(methods.map((n) => ({
        name: n, value: v(n), hl: n === 'MAGE (ours)', color: COL.mage,
        tip: `<b>${n}</b><br>${st.ds}: AbsRel ${R.bench[n][st.ds].absrel.toFixed(2)}%, δ₁ ${R.bench[n][st.ds].delta1.toFixed(2)}%`,
      })), m.lower, m.fmt);
      // headline: MAGE against the best other model on this slice
      const others = methods.filter((n) => n !== 'MAGE (ours)');
      const best = others.reduce((a, b) => (m.lower ? v(b) < v(a) : v(b) > v(a)) ? b : a);
      const ours = v('MAGE (ours)'), rank = 1 + others.filter((n) => m.lower ? v(n) < ours : v(n) > ours).length;
      tile.innerHTML = '';
      if (rank === 1) {
        const gain = m.lower ? (1 - ours / v(best)) * 100 : (ours - v(best));
        tile.append(h('div', { class: 'res-big' }, m.lower ? `${gain.toFixed(1)}%` : `+${gain.toFixed(1)}`),
          h('div', { class: 'res-cap' }, m.lower ? `lower AbsRel vs. ${best} (${m.fmt(v(best))})` : `δ₁ pts over ${best} (${m.fmt(v(best))})`));
      } else {
        tile.append(h('div', { class: 'res-big' }, `#${rank}`), h('div', { class: 'res-cap' }, `of 9 on ${st.ds} ${m.name}; best is ${best} at ${m.fmt(v(best))}`));
      }
      tile.append(h('div', { class: 'res-sub' }, `${m.name}, ${m.dir}`));
    }
    // full table, best per column in bold
    const cols = R.datasets;
    const t = h('table', null,
      h('thead', null, h('tr', null, h('th', { rowspan: 2 }, 'Method'), cols.map((c) => h('th', { colspan: 2 }, c))),
        h('tr', null, cols.flatMap(() => [h('th', null, 'AbsRel ↓'), h('th', null, 'δ₁ ↑')]))),
      h('tbody', null, methods.map((n) => h('tr', { class: n === 'MAGE (ours)' ? 'ours' : '' }, h('td', null, n), cols.flatMap((c) => ['absrel', 'delta1'].map((k) => {
        const vals = methods.map((x) => R.bench[x][c][k]), best = k === 'absrel' ? Math.min(...vals) : Math.max(...vals);
        const val = R.bench[n][c][k];
        return h('td', { class: val === best ? 'best' : '' }, val.toFixed(2));
      }))))));
    table.append(t);
    draw();
  }

  /* ------------------------------------------------------------------------------- 2a. fixed-quality scaling */
  function scaling(root, R) {
    const st = { metric: 'absrel' };
    const head = h('div', { class: 'res-ctl' });
    const chart = h('div', { class: 'res-chart' });
    root.append(head, chart, legend([['MAGE (random subset of RulerDepth-100K)', COL.mage], ['MoGe-3 (base)', COL.baseHi, true]]));
    const L = new Line(chart, { height: 280, padR: 30 });
    head.append(seg([['absrel', 'AbsRel'], ['delta1', 'δ₁']], st.metric, (k) => { st.metric = k; draw(); }));
    const pts = R.scaling.map((p) => ({ x: p.n, p }));
    function draw() {
      const m = METRIC[st.metric], k = st.metric;
      const vals = R.scaling.map((p) => p[k]).concat([R.moge3[k]]);
      const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.18;
      const step = k === 'absrel' ? 1 : 3;
      L.set({
        points: pts, xs: [800, 130000], ylo: Math.floor((lo - pad) / step) * step, yhi: Math.ceil((hi + pad) / step) * step,
        yticks: ticks(Math.floor((lo - pad) / step) * step, Math.ceil((hi + pad) / step) * step, step), yfmt: (t) => t + '%',
        xticks: [1000, 3000, 10000, 30000, 100000], xfmt: fmtN, xlabel: 'Training images (fixed quality, log)',
        series: [{ name: '', label: false, hl: true, color: COL.mage, get: (p) => p.p[k] }],
        refs: [{ y: R.moge3[k], label: `MoGe-3 ${m.fmt(R.moge3[k])}`, below: k === 'absrel' ? false : true }],
        mark: R.scaling.findIndex((p) => p.final), markLabel: `RulerDepth-100K: ${m.fmt(R.scaling.find((p) => p.final)[k])}`,
        markBelow: k === 'absrel', markAnchor: 'end',
        tip: (p) => `<b>${fmtN(p.p.n)} training images</b>${p.p.final ? ' (RulerDepth-100K)' : ''}<br>AbsRel ${p.p.absrel.toFixed(2)}%<br>δ₁ ${p.p.delta1.toFixed(2)}%`,
      });
    }
    draw();
  }

  /* ----------------------------------------------------------------------------- 2. how much data to train on */
  function sweep(root, R) {
    const st = { metric: 'absrel' };
    const head = h('div', { class: 'res-ctl' });
    const chart = h('div', { class: 'res-chart' });
    root.append(head, chart, legend([['MAGE (top-N confident)', COL.mage], ['MoGe-3 (base)', COL.baseHi, true]]));
    const L = new Line(chart, { height: 280, padR: 30 });
    head.append(seg([['absrel', 'AbsRel'], ['delta1', 'δ₁']], st.metric, (k) => { st.metric = k; draw(); }));
    const pts = R.sweep.map((p) => ({ x: p.n, p }));
    function draw() {
      const m = METRIC[st.metric], k = st.metric;
      const vals = R.sweep.map((p) => p[k]).concat([R.moge3[k]]);
      const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.18;
      const step = k === 'absrel' ? 1 : 3;
      L.set({
        points: pts, xs: [800, 600000], ylo: Math.floor((lo - pad) / step) * step, yhi: Math.ceil((hi + pad) / step) * step,
        yticks: ticks(Math.floor((lo - pad) / step) * step, Math.ceil((hi + pad) / step) * step, step), yfmt: (t) => t + '%',
        xticks: [1000, 3000, 10000, 30000, 100000, 300000], xfmt: fmtN, xlabel: 'Training images (top-N confident, log)',
        series: [{ name: '', label: false, hl: true, color: COL.mage, get: (p) => p.p[k] }],
        refs: [{ y: R.moge3[k], label: `MoGe-3 ${m.fmt(R.moge3[k])}`, below: k === 'absrel' ? false : true }],
        mark: R.sweep.findIndex((p) => p.final), markLabel: `RulerDepth-100K: ${m.fmt(R.sweep.find((p) => p.final)[k])}`, markBelow: k === 'absrel',
        tip: (p) => `<b>${fmtN(p.p.n)} training images</b>${p.p.final ? ' (RulerDepth-100K)' : ''}<br>AbsRel ${p.p.absrel.toFixed(2)}%<br>δ₁ ${p.p.delta1.toFixed(2)}%`,
      });
    }
    draw();
  }

  /* -------------------------------------------------------------------- 3. accuracy vs acceptance (slider) */
  function curve(root, R) {
    const C = R.curve;
    const st = { metric: 'absrel', i: C.findIndex((p) => Math.abs(p.t - R.tau) < 1e-9) };
    const op = st.i;
    const head = h('div', { class: 'res-ctl' });
    const chart = h('div', { class: 'res-chart' });
    const slider = h('input', { type: 'range', min: 0, max: C.length - 1, step: 1, value: st.i, class: 'res-slider', 'aria-label': 'Variance threshold' });
    const read = h('div', { class: 'res-read' });
    root.append(head, chart, legend([['Agent', COL.agent], ['MoGe-2 (same subset)', COL.baseHi], ['UniK3D (same subset)', COL.baseHi, true]]),
      h('div', { class: 'res-sliderrow' }, h('span', { class: 'res-sl' }, 'Stricter'), slider, h('span', { class: 'res-sl' }, 'More images')), read);
    const L = new Line(chart, { height: 290, padR: 64, onPick: (i) => pick(i), onHover: (i) => pick(i) });
    head.append(seg([['absrel', 'AbsRel'], ['delta1', 'δ₁']], st.metric, (k) => { st.metric = k; draw(); }));
    slider.addEventListener('input', () => pick(+slider.value));
    function pick(i) { if (i === st.i) return; st.i = i; slider.value = i; draw(); }
    const pts = C.map((p) => ({ x: p.cov, p }));
    function draw() {
      const m = METRIC[st.metric], k = st.metric;
      const ylo = k === 'absrel' ? 2 : 70, yhi = k === 'absrel' ? 16 : 100, step = k === 'absrel' ? 2 : 5;
      L.set({
        points: pts, xs: [0.17, 40], ylo, yhi, yticks: ticks(ylo, yhi, step), yfmt: (t) => t + '%',
        xticks: chart.clientWidth < 480 ? [0.2, 1, 5, 20] : [0.2, 0.5, 1, 2, 5, 10, 20], xfmt: (t) => t + '%', xlabel: 'Accepted images (%, log)',
        series: [
          { name: 'MoGe-2', label: false, color: COL.baseHi, get: (p) => p.p.base['MoGe-2'][k] },
          { name: 'UniK3D', label: false, color: COL.baseHi, dash: true, get: (p) => p.p.base.UniK3D[k] },
          { name: 'Agent', hl: true, color: COL.agent, get: (p) => p.p.agent[k] },
        ],
        sel: st.i, mark: op, markLabel: 'paper setting', markBelow: k === 'absrel',
        tip: (p) => `<b>${p.p.cov.toFixed(1)}% accepted</b> (${p.p.n.toLocaleString()} images)<br>Agent ${m.fmt(p.p.agent[k])}<br>MoGe-2 ${m.fmt(p.p.base['MoGe-2'][k])}<br>UniK3D ${m.fmt(p.p.base.UniK3D[k])}`,
      });
      const p = C[st.i];
      read.innerHTML = '';
      read.append(...[
        h('span', { class: 'gpill c-slate' }, `threshold σ ≤ ${p.t.toFixed(3)}`),
        h('span', { class: 'res-rd' }, h('b', null, `${p.n.toLocaleString()} of ${R.n_mono.toLocaleString()}`), ` images accepted (${p.cov.toFixed(1)}%)`),
        h('span', { class: 'res-rd' }, 'Agent ', h('b', null, METRIC.absrel.fmt(p.agent.absrel)), ' AbsRel, ', h('b', null, METRIC.delta1.fmt(p.agent.delta1)), ' δ₁'),
        p.nds < 7 ? h('span', { class: 'res-rd muted' }, `${p.nds}/7 datasets covered`) : null,
        st.i === op ? h('span', { class: 'gpill c-blue' }, 'paper setting') : null].filter(Boolean));
    }
    draw();
  }

  /* --------------------------------------------------------------------------- 4. the agent vs baselines */
  function agent(root, R) {
    const st = { kind: 'images', set: 'accepted', metric: 'absrel' };
    const head = h('div', { class: 'res-ctl' });
    const bars = h('div', { class: 'res-bars' });
    const tile = h('div', { class: 'res-tile' });
    const note = h('div', { class: 'res-foot' });
    root.append(head, h('div', { class: 'res-body' }, bars, tile), note);
    head.append(
      seg([['images', 'Single images'], ['videos', 'Videos']], st.kind, (k) => { st.kind = k; draw(); }),
      seg([['accepted', 'Accepted cases'], ['all', 'All cases']], st.set, (k) => { st.set = k; draw(); }),
      seg([['absrel', 'AbsRel'], ['delta1', 'δ₁']], st.metric, (k) => { st.metric = k; draw(); }));
    const B = new Bars(bars);
    function draw() {
      const A = R.agent[st.kind], m = METRIC[st.metric];
      const names = Object.keys(A.methods);
      const v = (n) => A.methods[n][st.set][st.metric];
      B.set(names.map((n) => ({
        name: n === 'Ours' ? 'The agent (ours)' : n, value: v(n), hl: n === 'Ours', color: COL.agent,
        tip: `<b>${n === 'Ours' ? 'The agent (ours)' : n}</b><br>AbsRel ${A.methods[n][st.set].absrel.toFixed(2)}%, δ₁ ${A.methods[n][st.set].delta1.toFixed(2)}%`,
      })), m.lower, m.fmt);
      const others = names.filter((n) => n !== 'Ours');
      const best = others.reduce((a, b) => (m.lower ? v(b) < v(a) : v(b) > v(a)) ? b : a);
      const ours = v('Ours');
      tile.innerHTML = '';
      const gain = m.lower ? (1 - ours / v(best)) * 100 : ours - v(best);
      tile.append(h('div', { class: 'res-big' }, m.lower ? `${gain.toFixed(0)}%` : `+${gain.toFixed(1)}`),
        h('div', { class: 'res-cap' }, m.lower ? `lower AbsRel vs. ${best} (${m.fmt(v(best))})` : `δ₁ pts over ${best} (${m.fmt(v(best))})`),
        h('div', { class: 'res-sub' }, `${m.name}, ${m.dir}`));
      note.innerHTML = '';
      note.append(h('span', { class: 'res-note' }, st.set === 'accepted'
        ? `Evaluated on the ${A.accepted_label} accepted by the agent.`
        : `All ${A.all_label}, falling back to ${st.kind === 'images' ? 'MoGe-2' : 'DA3'} when declined${st.kind === 'videos' ? ' (10 frames, 1 scale per clip)' : ''}.`));
    }
    draw();
  }

  const BUILD = { 'res-bench': bench, 'res-scale': scaling, 'res-sweep': sweep, 'res-curve': curve, 'res-agent': agent };
  function init(el) {
    M.load('results', 'data/results.js').then((R) => { el.innerHTML = ''; BUILD[el.id](el, R); })
      .catch((e) => { el.innerHTML = ''; el.append(h('div', { class: 'placeholder' }, 'Could not load the results.')); console.error(e); });
  }
  const start = () => document.querySelectorAll('.res-card[id]').forEach((el) => M.whenVisible(el, () => init(el)));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
