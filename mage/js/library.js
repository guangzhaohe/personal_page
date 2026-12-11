/* Results library (agent block and MAGE block).
   A filmstrip of cases; picking one loads everything it needs behind a loading overlay, then swaps in.
   Three linked panels: input, prediction, ground truth. 2D shows depth maps, 3D shows point clouds with one shared
   orbit camera. Click two points on any panel (2D or 3D) to measure in both depths.
   Data: data/library/<kind>/index.js (key lib/<kind>/index) and cases/<id>.js (key lib/<kind>/<id>). */
(function () {
  'use strict';
  const M = window.MAGE;
  const { h } = M.ui;
  const DATASETS = ['KITTI', 'DIODE', 'ETH3D', 'NYUv2', 'iBims-1', 'HAMMER', 'Bonn'];
  const NAMES = { agent: 'Agent', mage: 'MAGE' };
  const pct = (x) => (x == null ? 'n/a' : (x * 100).toFixed(1) + '%');

  function spinner(text) {
    return h('div', { class: 'loading-ov' }, h('div', { class: 'loading-card lg' }, h('span', { class: 'spin' }), h('span', null, text || 'Loading')));
  }
  M.ui.spinner = spinner;

  function init(root) {
    const kind = root.dataset.kind;
    root.innerHTML = '';
    root.append(h('div', { class: 'block-loading' }, spinner('Loading results')));
    M.load(`lib/${kind}/index`, `data/library/${kind}/index.js`)
      .then((index) => new Library(root, kind, index))
      .catch((e) => M.ui.fail(root, e));
  }

  class Library {
    constructor(root, kind, index) {
      this.root = root; this.kind = kind; this.mode = '2d';
      const feat = (c) => (c.featured && c.featured.includes('main') ? 2 : c.featured && c.featured.length ? 1 : 0);
      const gain = (c) => (c.absrel && c.absrel.moge3 != null ? c.absrel.moge3 - c.absrel[kind] : 0);
      this.all = index.slice().sort((a, b) => feat(b) - feat(a) || gain(b) - gain(a));
      this.filter = 'All';
      this.detail = h('div', { class: 'lib-detail' });
      this.strip = h('div', { class: 'strip' });
      const ds = DATASETS.filter((d) => this.all.some((c) => c.dataset === d));
      const seg = h('div', { class: 'seg lg' },
        h('button', { class: 'on', 'data-f': 'All' }, 'All', h('span', { class: 'cnt' }, this.all.length)),
        ds.map((d) => h('button', { 'data-f': d }, d, h('span', { class: 'cnt' }, this.all.filter((c) => c.dataset === d).length))));
      const left = h('button', { class: 'strip-arrow lg l', title: 'Scroll left', onclick: () => this.scrollStrip(-1) }, '‹');
      const right = h('button', { class: 'strip-arrow lg r', title: 'Scroll right', onclick: () => this.scrollStrip(1) }, '›');
      this.stripWrap = h('div', { class: 'strip-wrap' }, left, this.strip, right);
      this.seg = seg;
      this.strip.addEventListener('scroll', () => this.updateArrows(), { passive: true });
      // the block appears only once its first case is fully loaded
      this.ready = this.open(this.all[0] && this.all[0].id, true).then(() => {
        root.innerHTML = '';
        root.append(h('div', { class: 'lib-bar' }, seg), this.stripWrap, this.detail);
        M.glass.segmented(seg, (b) => { this.filter = b.dataset.f; this.renderStrip(); const l = this.list(); if (l.length) this.open(l[0].id); });
        this.renderStrip();
        this.markStrip();
      });
    }

    list() { return this.filter === 'All' ? this.all : this.all.filter((c) => c.dataset === this.filter); }

    renderStrip() {
      this.strip.innerHTML = '';
      const col = this.kind === 'agent' ? 'blue' : 'purple';
      this.list().forEach((c) => {
        const t = h('button', { class: 'thumb' + (this.current === c.id ? ' on' : ''), title: `${c.dataset}, AbsRel ${pct(c.absrel && c.absrel[this.kind])}`, onclick: () => this.open(c.id) },
          h('img', { src: c.thumb, alt: c.dataset, loading: 'lazy', draggable: 'false' }),
          h('span', { class: 'tl' }, h('span', { class: 'gpill sm c-' + col }, pct(c.absrel && c.absrel[this.kind]))));
        t.dataset.id = c.id;
        this.strip.append(t);
      });
      this.strip.scrollLeft = 0;
      requestAnimationFrame(() => this.updateArrows());
    }

    scrollStrip(d) { this.strip.scrollBy({ left: d * this.strip.clientWidth * 0.8, behavior: 'smooth' }); }
    updateArrows() {
      const s = this.strip;
      this.stripWrap.classList.toggle('at-start', s.scrollLeft < 12);
      this.stripWrap.classList.toggle('at-end', s.scrollLeft + s.clientWidth > s.scrollWidth - 12);
    }

    step(d) {
      const L = this.list();
      const i = L.findIndex((c) => c.id === this.current);
      const n = L[(i + d + L.length) % L.length];
      if (n) this.open(n.id);
    }

    markStrip() {
      this.strip.querySelectorAll('.thumb').forEach((t) => {
        const on = t.dataset.id === this.current;
        t.classList.toggle('on', on);
        if (on) {
          const s = this.strip, l = t.offsetLeft, r = l + t.offsetWidth;
          if (l < s.scrollLeft || r > s.scrollLeft + s.clientWidth) s.scrollTo({ left: l - s.clientWidth / 2 + t.offsetWidth / 2, behavior: 'smooth' });
        }
      });
    }

    async open(id, first) {
      if (!id) return;
      this.current = id; this.markStrip();
      const my = (this.token = (this.token || 0) + 1);
      if (!first && !this.detail.querySelector(':scope > .loading-ov')) this.detail.append(spinner('Loading'));
      try {
        const c = await M.load(`lib/${this.kind}/${id}`, `data/library/${this.kind}/cases/${id}.js`);
        const [P, G, img] = await Promise.all([M.decodeDepth(c.depth.pred), M.decodeDepth(c.depth.gt), M.decoded(c.image)]);
        let clouds = null;
        if (this.mode === '3d') clouds = await this.makeClouds(c, P, G);
        if (my !== this.token) return;
        await this.renderReady(c, P, G, img, clouds);
      } catch (e) {
        if (my === this.token) M.ui.fail(this.detail, e);
      }
    }

    async makeClouds(c, P, G) {
      if (c._clouds) return c._clouds;
      const rgb = await M.pc3d.sampleRGB(c.image, P.w, P.h);
      const rgbG = (G.w === P.w && G.h === P.h) ? rgb : await M.pc3d.sampleRGB(c.image, G.w, G.h);
      c._clouds = { p: () => M.pc3d.buildCloud(P, c.K, rgb), g: () => M.pc3d.buildCloud(G, c.K, rgbG) };
      return c._clouds;
    }

    async setMode(m) {
      if (m === this.mode || !this.cur) return;
      this.mode = m;
      const { c, P, G, img } = this.cur;
      this.detail.append(spinner(m === '3d' ? 'Building 3D' : 'Loading'));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
      const clouds = m === '3d' ? await this.makeClouds(c, P, G) : null;
      await this.renderReady(c, P, G, img, clouds, this.cur.pts);
    }

    /* render under a loading overlay, and remove it only after the new content (images, depth maps, the first 3D
       frame, the scale plot) has been laid out and painted */
    async renderReady(c, P, G, img, clouds, keepPts) {
      this.render(c, P, G, img, clouds, keepPts);
      const ov = M.ui.spinner('Loading');
      this.detail.append(ov);
      await Promise.all([...this.detail.querySelectorAll('img')].map((im) => (im.decode ? im.decode().catch(() => {}) : null)));
      await M.frames(2);
      if (this.views) this.views.forEach((v) => { v.resize(); v.render(); });
      await M.frames(1);
      ov.remove();
    }

    /* ---------- detail ---------- */
    render(c, P, G, img, clouds, keepPts) {
      const kind = this.kind, isAgent = kind === 'agent', me = isAgent ? 'agent' : 'mage';
      if (this.views) { this.views.forEach((v) => v.dispose()); this.views = null; }
      const el = this.detail;
      el.innerHTML = '';
      this.cur = { c, P, G, img, pts: keepPts || [] };
      const range = M.percentileRange(G.d.some((x) => x > 0) ? G : P);
      const ar = c.W / c.H;
      const ab = (c.metrics && c.metrics.absrel) || {};

      if (!this.modeSeg) {
        this.modeSeg = h('div', { class: 'seg lg small' },
          h('button', { class: this.mode === '2d' ? 'on' : '', 'data-m': '2d' }, '2D'),
          h('button', { class: this.mode === '3d' ? 'on' : '', 'data-m': '3d' }, '3D'));
        M.glass.segmented(this.modeSeg, (b) => this.setMode(b.dataset.m));
      }
      const modeSeg = this.modeSeg;
      const head = h('div', { class: 'head' },
        h('span', { class: 'gpill c-slate' }, c.dataset),
        h('span', { class: 'gpill c-green' }, `${NAMES[kind]} ${pct(ab[me])}`),
        ab.moge3 != null ? h('span', { class: 'gpill clear' }, `MoGe-3 ${pct(ab.moge3)}`) : null,
        (!isAgent && ab.moge2 != null) ? h('span', { class: 'gpill clear' }, `MoGe-2 ${pct(ab.moge2)}`) : null,
        h('span', { class: 'abs-note' }, 'AbsRel'),
        h('span', { class: 'spacer' }),
        modeSeg,
        h('button', { class: 'navbtn lg', title: 'Previous', onclick: () => this.step(-1) }, '‹'),
        h('button', { class: 'navbtn lg', title: 'Next', onclick: () => this.step(1) }, '›'));

      const mk = (title, sub) => {
        const stage = h('div', { class: 'stage', style: { aspectRatio: String(ar) } });
        const panel = h('div', { class: 'panel' }, h('div', { class: 'ptitle' }, title, sub ? h('span', { class: 'sub' }, sub) : null), stage);
        return { panel, stage };
      };
      const A = mk('Input', isAgent ? 'accidental rulers' : null);
      const B = mk(isAgent ? 'Agent metric depth' : 'MAGE metric depth');
      const C = mk('Ground truth');
      img.alt = ''; img.draggable = false; img.removeAttribute('width'); img.removeAttribute('height');
      A.stage.append(img);
      const ovA = M.ui.overlay(A.stage, c.W, c.H);
      let ovB = null, ovC = null;
      const threeD = this.mode === '3d' && clouds;
      const legend = h('div', { class: 'legend' });
      if (!threeD) {
        const cvB = h('canvas', { class: 'map' }), cvC = h('canvas', { class: 'map' });
        M.paintDepth(cvB, P, range); M.paintDepth(cvC, G, range, [226, 229, 234, 255]);
        B.stage.append(cvB); C.stage.append(cvC);
        ovB = M.ui.overlay(B.stage, c.W, c.H); ovC = M.ui.overlay(C.stage, c.W, c.H);
        legend.append(h('span', null, M.fmtLen(range[0])),
          h('span', { class: 'bar', style: { background: `linear-gradient(90deg, ${[0, .25, .5, .75, 1].map((t) => `rgb(${M.cmap(t).map(Math.round).join(',')})`).join(',')})` } }),
          h('span', null, M.fmtLen(range[1])));
      } else {
        B.stage.classList.add('is3d'); C.stage.classList.add('is3d');
        const rig = new M.pc3d.Rig();
        const vB = new M.pc3d.View(B.stage, rig, c.K), vC = new M.pc3d.View(C.stage, rig, c.K);
        const cp = clouds.p(), cg = clouds.g();
        vB.setCloud(cp); vC.setCloud(cg);
        this.views = [vB, vC];
        requestAnimationFrame(() => { vB.resize(); vC.resize(); vB.home(cp.median); });
        legend.append(h('span', null, 'Drag to orbit, scroll to zoom. One camera for both.'));
      }
      C.panel.append(legend);
      const hint = h('span', { class: 'hint gpill clear' });
      B.stage.append(hint);
      const readout = h('div', { class: 'readout' });
      el.append(head, h('div', { class: 'panels' }, A.panel, B.panel, C.panel), readout);

      // agent rulers on the input
      const rulerNodes = [], rulers3D = [];
      if (isAgent && c.rulers) {
        const many = c.rulers.length > 4;
        c.rulers.forEach((r, i) => {
          const col = M.ui.dimColor(r.dimension);
          const nodes = M.ui.drawRuler(ovA, r.p0, r.p1, col, { label: M.fmtLen(r.length_m), dashed: r.in_fit === false });
          if (many) nodes.filter((n) => n.classList.contains('ovpill')).forEach((n) => n.classList.add('hover-only'));
          rulerNodes[i] = nodes;
        });
      }

      // measuring: click to drop endpoints, drag an endpoint to move it (on any panel, 2D or 3D)
      const st = this.cur;
      const mLayers = [ovA, ovB, ovC].filter(Boolean).map((ov) => ({ ov, nodes: [] }));
      const lift = (D, p, rad) => { const z = M.depthAt(D, p[0], p[1], rad); return z ? M.unproject(c.K, p[0], p[1], z) : null; };
      const viewDepth = this.views ? [[this.views[0], P, 2], [this.views[1], G, 3]] : [];
      let m3 = []; // 3D measurement items: {v, item, D, rad, k}
      const lengths = () => [M.measure(P, c.K, st.pts[0], st.pts[1]), M.measure(G, c.K, st.pts[0], st.pts[1], 3)];
      const label2d = (ov, lp, lg) => {
        const lab = ov === ovB ? lp : ov === ovC ? lg : null;
        return ov === ovA ? null : lab == null ? (ov === ovC ? 'no GT here' : 'no depth') : M.fmtLen(lab);
      };
      const fillReadout = (lp, lg) => {
        readout.innerHTML = '';
        readout.append(
          h('span', { class: 'gpill c-green' }, `${NAMES[kind]} ${M.fmtLen(lp)}`),
          h('span', { class: 'gpill c-slate' }, `Ground truth ${lg == null ? 'n/a' : M.fmtLen(lg)}`));
        if (lp != null && lg != null) { const e = (lp / lg - 1) * 100; readout.append(h('span', { class: 'gpill clear' }, `error ${e >= 0 ? '+' : ''}${e.toFixed(1)}%`)); }
        else if (lg == null) readout.append(h('span', { class: 'note' }, 'No ground truth depth at an endpoint.'));
        readout.append(h('button', { class: 'linkbtn', onclick: () => { st.pts = []; draw(); } }, 'Clear'));
      };
      const draw = () => {
        mLayers.forEach((m) => { m.nodes.forEach((n) => n.remove()); m.nodes = []; });
        if (this.views) this.views.forEach((v) => v.clearMarks());
        m3 = [];
        const pts = st.pts;
        hint.hidden = pts.length === 2;
        hint.textContent = pts.length === 1 ? 'Click a second point' : (threeD ? 'Click two points on any view to measure' : 'Click two points to measure');
        readout.innerHTML = '';
        if (pts.length === 1) {
          mLayers.forEach((m) => {
            const b = h('span', { class: 'bead lg big', style: { left: pts[0][0] * 100 + '%', top: pts[0][1] * 100 + '%', '--c': '#2b3440' } });
            m.ov.layer.append(b); m.nodes.push(b);
          });
          viewDepth.forEach(([v, D, rad], k) => { const A = lift(D, pts[0], rad); if (A) { v.addBead(A, '#2b3440'); m3.push({ v, item: v.items[v.items.length - 1], D, rad, k }); } });
        }
        if (pts.length === 2) {
          const [lp, lg] = lengths();
          mLayers.forEach((m) => { m.nodes = M.ui.drawRuler(m.ov, pts[0], pts[1], 'ink', { label: label2d(m.ov, lp, lg), big: true, width: 3.4 }); });
          viewDepth.forEach(([v, D, rad], k) => {
            const A = lift(D, pts[0], rad), B = lift(D, pts[1], rad), L = k === 0 ? lp : lg;
            if (A && B) { v.addRuler(A, B, 'ink', { label: M.fmtLen(L), big: true, width: 3.4 }); m3.push({ v, item: v.items[v.items.length - 1], D, rad, k }); }
          });
          fillReadout(lp, lg);
        }
        if (this.views) {
          this.views.forEach((v) => v.render());
        }
      };
      // fast path while dragging: move the existing nodes, update the numbers
      const update = () => {
        if (st.pts.length !== 2 || mLayers.some((m) => m.nodes.length < 3)) { draw(); return; }
        const [lp, lg] = lengths();
        mLayers.forEach((m) => {
          M.ui.updateRuler(m.nodes, m.ov, st.pts[0], st.pts[1]);
          if (m.nodes[3]) m.nodes[3].textContent = label2d(m.ov, lp, lg);
        });
        m3.forEach((q) => {
          const A = lift(q.D, st.pts[0], q.rad), B = lift(q.D, st.pts[1], q.rad);
          if (A && B && q.item.kind === 'ruler') {
            q.item.A = A; q.item.B = B;
            if (q.item.nodes[3]) q.item.nodes[3].textContent = M.fmtLen(q.k === 0 ? lp : lg);
          }
        });
        fillReadout(lp, lg);
        if (this.views) this.views.forEach((v) => v.render());
      };
      const addPoint = (p) => { if (st.pts.length >= 2) st.pts = []; st.pts.push(p); draw(); };
      const clamp = (p) => [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))];
      const GRAB = 14; // px

      // 2D panels
      [A.stage].concat(threeD ? [] : [B.stage, C.stage]).forEach((s) => {
        let drag = null, down = null;
        const at = (e) => { const r = s.getBoundingClientRect(); return { p: [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height], r }; };
        const near = (e) => {
          const { p, r } = at(e);
          let best = -1, bd = GRAB;
          st.pts.forEach((q, i) => { const d = Math.hypot((q[0] - p[0]) * r.width, (q[1] - p[1]) * r.height); if (d < bd) { bd = d; best = i; } });
          return best;
        };
        s.addEventListener('dragstart', (e) => e.preventDefault());
        s.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          const i = near(e);
          if (i >= 0) { drag = i; s.setPointerCapture(e.pointerId); s.classList.add('grabbing'); e.preventDefault(); return; }
          down = [e.clientX, e.clientY];
        });
        s.addEventListener('pointermove', (e) => {
          if (drag != null) { st.pts[drag] = clamp(at(e).p); update(); return; }
          s.classList.toggle('can-grab', near(e) >= 0);
        });
        s.addEventListener('pointerup', (e) => {
          if (drag != null) { drag = null; s.classList.remove('grabbing'); return; }
          if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) addPoint(clamp(at(e).p));
          down = null;
        });
      });

      // 3D views: grab an endpoint to move it along the cloud; otherwise drag orbits and a click drops a point
      if (this.views) this.views.forEach((v) => {
        let down = null, drag = null;
        const nearEnd = (e) => {
          const r = v.canvas.getBoundingClientRect();
          const q = m3.find((x) => x.v === v);
          if (!q) return -1;
          const ends = q.item.kind === 'ruler' ? [q.item.A, q.item.B] : [q.item.A];
          let best = -1, bd = GRAB;
          ends.forEach((P3, i) => {
            const sp = v.toScreen(P3);
            const d = Math.hypot(sp.p[0] * r.width - (e.clientX - r.left), sp.p[1] * r.height - (e.clientY - r.top));
            if (sp.vis && d < bd) { bd = d; best = i; }
          });
          return best;
        };
        const ctl = (on) => v.rig.controls.forEach((cc) => { cc.enabled = on; });
        v.canvas.addEventListener('pointerdown', (e) => {
          const i = nearEnd(e);
          if (i >= 0) { drag = i; ctl(false); v.canvas.setPointerCapture(e.pointerId); v.stage.classList.add('grabbing'); return; }
          down = [e.clientX, e.clientY];
        }, { capture: true });
        v.canvas.addEventListener('pointermove', (e) => {
          if (drag != null) { const uv = v.pick(e); if (uv) { st.pts[drag] = uv; update(); } return; }
          v.stage.classList.toggle('can-grab', nearEnd(e) >= 0);
        });
        v.canvas.addEventListener('pointerup', (e) => {
          if (drag != null) { drag = null; ctl(true); v.stage.classList.remove('grabbing'); return; }
          if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) { down = null; return; } // a drag orbits
          down = null;
          const uv = v.pick(e);
          if (uv) addPoint(uv);
        });
      });
      draw();

      if (isAgent) el.append(this.agentBelow(c, [A.stage].concat(threeD ? [B.stage] : []), (i) => (rulerNodes[i] || []).concat(rulers3D[i] || [])));
    }

    /* the agent's rulers in the 3D view: the same 2D rulers as on the input, anchored to their 3D endpoints */
    drawRulers3D(c, P, v, out) {
      const many = (c.rulers || []).length > 4;
      out.length = 0;
      (c.rulers || []).forEach((r, i) => {
        const z0 = M.depthAt(P, r.p0[0], r.p0[1]), z1 = M.depthAt(P, r.p1[0], r.p1[1]);
        if (!z0 || !z1) return;
        const nodes = v.addRuler(M.unproject(c.K, r.p0[0], r.p0[1], z0), M.unproject(c.K, r.p1[0], r.p1[1], z1), M.ui.dimColor(r.dimension),
          { label: M.fmtLen(r.length_m), dashed: r.in_fit === false });
        if (many) nodes.filter((n) => n.classList.contains('ovpill')).forEach((n) => n.classList.add('hover-only'));
        out[i] = nodes;
      });
    }

    agentBelow(c, stages, nodesOf) {
      const rulers = c.rulers || [];
      const list = h('div', { class: 'rulers' });
      rulers.forEach((r, i) => {
        const hex = M.ui.HEX[M.ui.dimColor(r.dimension)];
        const src = r.source || {};
        const card = h('div', { class: 'ruler' + (r.in_fit === false ? ' out' : ''), style: { '--c': hex } },
          h('span', { class: 'sw' }),
          h('div', null,
            h('div', { class: 'name' }, r.object, ' ', h('span', { class: 'dim' }, r.dimension)),
            h('div', { class: 'vals' }, h('span', { class: 'k' }, 'found '), M.fmtLen(r.searched_m), h('span', { class: 'k' }, '   measured '), M.fmtLen(r.length_m))),
          h('span', { class: 'tag ' + (r.in_fit === false ? 'out' : 'in') }, r.in_fit === false ? 'outlier' : typeLabel(r.result_type || r.anchor_type)));
        card.dataset.url = src.url || '';
        const hl = (on) => {
          card.classList.toggle('hl', on);
          stages.forEach((st2) => st2.classList.toggle('dim-others', on));
          nodesOf(i).forEach((n) => n.classList.toggle('hl', on));
        };
        card.addEventListener('mouseenter', () => { hl(true); webPreview.show(card, src, r); });
        card.addEventListener('mouseleave', () => { hl(false); webPreview.hide(); });
        // hovering the ruler itself on the input image does the same
        const hit = nodesOf(i).find((n) => n.classList && n.classList.contains('ruler-g'));
        if (hit) {
          hit.classList.add('hoverable');
          const l0 = hit.querySelector('line');
          if (l0) { // a wide invisible line on top makes the ruler easy to hover
            const hl2 = l0.cloneNode(); hl2.setAttribute('stroke', 'transparent'); hl2.setAttribute('stroke-width', '16'); hl2.removeAttribute('stroke-dasharray');
            hl2.setAttribute('class', 'hitline'); hit.append(hl2);
          }
          hit.addEventListener('mouseenter', () => { hl(true); webPreview.show(hit, src, r); });
          hit.addEventListener('mouseleave', () => { hl(false); webPreview.hide(); });
        }
        list.append(card);
      });
      const rcard = h('div', { class: 'card' }, h('h4', null, 'Accidental rulers', h('span', { class: 'sub' }, `${rulers.length}`)), list);
      const pcard = h('div', { class: 'card post' }, h('h4', null, 'Scale', h('span', { class: 'sub' }, 'every ruler votes')));
      const wrap = h('div', { class: 'below' }, rcard, pcard);
      if (M.scalePlot && c.terms && c.terms.length) M.scalePlot(pcard, c);
      return wrap;
    }
  }

  /* Hover preview of the page the agent cited: the captured page in a small glass browser window, with two
     magnifiers, one on the object image and one on the text that states the size. Pages captured later than the
     agent's run, so they may differ. Data: data/library/web/index.js (url -> id) and data/library/web/<id>.js. */
  const webPreview = (() => {
    let el = null, token = 0, index = null;
    const getIndex = () => index || (index = M.load('web/index', 'data/library/web/index.js').catch(() => ({})));
    function build(rec) {
      const box = h('div', { class: 'webpop' });
      const bar = h('div', { class: 'wbar' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', { class: 'addr' }, rec.domain));
      const shot = h('div', { class: 'wshot' }, h('img', { src: rec.shot, alt: '' }));
      const frame = (b, cls) => h('span', { class: 'wbox ' + cls, style: { left: b[0] * 100 + '%', top: b[1] * 100 + '%', width: (b[2] - b[0]) * 100 + '%', height: (b[3] - b[1]) * 100 + '%' } });
      shot.append(frame(rec.img_box, 'obj'), frame(rec.dim_box, 'dim'));
      const lens = (b, cls) => { const L = h('span', { class: 'wlens ' + cls }); L._b = b; return L; };
      const lo = lens(rec.img_box, 'obj'), ld = lens(rec.dim_box, 'dim');
      const mags = h('div', { class: 'wmags' },
        h('div', { class: 'wmag' }, lo, h('span', { class: 'gpill sm c-blue' }, 'object')),
        h('div', { class: 'wmag' }, ld, h('span', { class: 'gpill sm c-pink' }, rec.dim_text.length > 48 ? rec.dim_text.slice(0, 46).trim() + '...' : rec.dim_text)));
      box.append(bar, shot, mags, h('div', { class: 'wfoot' }, 'Captured later than the agent run; the page may differ.'));
      box._lenses = [lo, ld];
      box._rec = rec;
      return box;
    }
    function layout(box, card) {
      const rec = box._rec, W = 460;
      const shotW = W, shotH = Math.min(300, W * rec.H / rec.W);
      const shot = box.querySelector('.wshot');
      shot.style.width = shotW + 'px'; shot.style.height = shotH + 'px';
      // the shot is letterboxed (object-fit: contain): the drawn image area
      const sc = Math.min(shotW / rec.W, shotH / rec.H), iw = rec.W * sc, ih = rec.H * sc, ox = (shotW - iw) / 2, oy = (shotH - ih) / 2;
      shot.querySelectorAll('.wbox').forEach((f, i) => {
        const b = i === 0 ? rec.img_box : rec.dim_box;
        f.style.left = (ox + b[0] * iw) + 'px'; f.style.top = (oy + b[1] * ih) + 'px';
        f.style.width = ((b[2] - b[0]) * iw) + 'px'; f.style.height = ((b[3] - b[1]) * ih) + 'px';
      });
      const D = 150;
      box._lenses.forEach((L) => {
        const b = L._b, bw = (b[2] - b[0]) * rec.W, bh = (b[3] - b[1]) * rec.H; // region in shot pixels
        const isDim = L.classList.contains('dim');
        // object: fit the whole region. size text: fit its height, and if it is wider than the lens, show its start
        // (text is left aligned), so the lens never lands on the empty right half of a wide box
        const Z = isDim ? Math.min(2.2, Math.max(0.45, (D * 0.14) / Math.max(8, bh), Math.min((D * 0.88) / Math.max(1, bw), (D * 0.55) / Math.max(8, bh))))
          : Math.max(0.25, Math.min(3, (D * 0.86) / Math.max(bw, bh)));
        let cx = (b[0] + b[2]) / 2 * rec.W;
        const cy = (b[1] + b[3]) / 2 * rec.H;
        if (isDim && bw * Z > D * 0.9) cx = b[0] * rec.W + (D * 0.9 / Z) / 2;
        L.style.width = L.style.height = D + 'px';
        L.style.backgroundImage = `url("${rec.shot}")`;
        L.style.backgroundSize = `${rec.W * Z}px ${rec.H * Z}px`;
        L.style.backgroundPosition = `${D / 2 - cx * Z}px ${D / 2 - cy * Z}px`;
      });
      box.style.width = (W + 16) + 'px';
      const r = card.getBoundingClientRect(), bw = W + 16, bh = box.offsetHeight || (shotH + D + 90);
      let left = r.right + 14, top = r.top + r.height / 2 - bh / 2;
      if (left + bw > window.innerWidth - 8) left = r.left - bw - 14;
      if (left < 8) { left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.left)); top = r.top - bh - 10; }
      top = Math.max(70, Math.min(window.innerHeight - bh - 8, top));
      box.style.left = left + 'px'; box.style.top = top + 'px';
    }
    /* no capture of this page: the same window with what the agent recorded from it */
    function buildText(src, ruler) {
      let domain = src.domain || '';
      try { domain = domain || new URL(src.url).hostname.replace(/^www\./, ''); } catch (e) { /* keep */ }
      const box = h('div', { class: 'webpop text' });
      box.append(
        h('div', { class: 'wbar' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', { class: 'addr' }, domain)),
        h('div', { class: 'wpage' },
          h('div', { class: 'wtitle' }, src.item || ruler.object),
          h('div', { class: 'wsize' }, h('span', { class: 'gpill c-pink' }, `${ruler.dimension} ${M.fmtLen(ruler.searched_m)}`),
            h('span', { class: 'gpill clear' }, typeLabel(ruler.result_type || ruler.anchor_type))),
          src.url ? h('div', { class: 'wurl' }, src.url) : null),
        h('div', { class: 'wfoot' }, 'Recorded by the agent. This page was not captured.'));
      return box;
    }
    function place(box, anchor) {
      const r = anchor.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
      let left = r.right + 14, top = r.top + r.height / 2 - bh / 2;
      if (left + bw > window.innerWidth - 8) left = r.left - bw - 14;
      if (left < 8) { left = Math.max(8, Math.min(window.innerWidth - bw - 8, r.left)); top = r.top - bh - 10; }
      top = Math.max(70, Math.min(window.innerHeight - bh - 8, top));
      box.style.left = left + 'px'; box.style.top = top + 'px';
    }
    return {
      async show(anchor, src, ruler) {
        const my = ++token;
        this.hide(true);
        const url = src && src.url;
        if (!url && !(src && src.item)) return;
        const idx = await getIndex();
        const id = idx && url && idx[url];
        const rec = id ? await M.load('web/' + id, `data/library/web/${id}.js`).catch(() => null) : null;
        if (my !== token) return;
        if (rec) {
          await M.decoded(rec.shot);
          if (my !== token) return;
          el = build(rec); document.body.append(el); layout(el, anchor);
          await Promise.all([...el.querySelectorAll('img')].map((im) => im.decode().catch(() => {})));
          if (my !== token) { el.remove(); el = null; return; }
        }
        else { el = buildText(src, ruler); document.body.append(el); place(el, anchor); }
        requestAnimationFrame(() => el && el.classList.add('on'));
      },
      hide(keepToken) {
        if (!keepToken) token++;
        if (el) { const e = el; el = null; e.classList.remove('on'); setTimeout(() => e.remove(), 180); }
      },
    };
  })();

  function typeLabel(t) {
    return ({ exact: 'known size', discrete_variants: 'size variants', distribution: 'distribution', samples: 'similar items', sample: 'similar items', sample_based: 'similar items' })[t] || (t || '').replace(/_/g, ' ');
  }

  function boot() {
    document.querySelectorAll('.library').forEach((root) => M.whenVisible(root, () => init(root)));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
