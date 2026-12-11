/* Scale plot for an agent case: each ruler's likelihood over the scale (its own colour), their product (the
   posterior with a uniform prior), and the agent's estimate. Click a ruler card to leave it out and see the
   estimate move. Terms (theta = ln scale, r = theta - c):
     gaussian:  ln L = -0.5 ln(2 pi s^2) - r^2 / (2 s^2)
     student_t: ln L = lgamma((nu+1)/2) - lgamma(nu/2) - 0.5 ln(nu pi) - ln s - (nu+1)/2 ln(1 + r^2/(nu s^2)) */
(function () {
  'use strict';
  const M = window.MAGE;
  const { h } = M.ui;

  function lgamma(x) { // Lanczos
    const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
      12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
    x -= 1; let a = c[0]; const t = x + g + 0.5;
    for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }

  function lnL(term, th) {
    const r = th - term.c, s = term.s;
    if (term.fam === 'student_t') {
      const nu = term.nu;
      return lgamma((nu + 1) / 2) - lgamma(nu / 2) - 0.5 * Math.log(nu * Math.PI) - Math.log(s) - (nu + 1) / 2 * Math.log(1 + r * r / (nu * s * s));
    }
    return -0.5 * Math.log(2 * Math.PI * s * s) - r * r / (2 * s * s);
  }

  /* MAP of the log scale from a subset of the terms (grid + golden section), as in the agent's fit */
  M.scaleMAP = function (terms) {
    if (!terms.length) return null;
    const cs = terms.map((t) => t.c), sp = Math.max(...terms.map((t) => t.s));
    const lo = Math.min(...cs) - 3 * sp, hi = Math.max(...cs) + 3 * sp, N = 800;
    const f = (th) => terms.reduce((a, t) => a + lnL(t, th), 0);
    let best = -Infinity, arg = lo;
    for (let i = 0; i <= N; i++) { const th = lo + (hi - lo) * i / N, v = f(th); if (v > best) { best = v; arg = th; } }
    let a = arg - (hi - lo) / N * 2, b = arg + (hi - lo) / N * 2;
    for (let k = 0; k < 50; k++) { const m1 = b - (b - a) * 0.618, m2 = a + (b - a) * 0.618; if (f(m1) > f(m2)) b = m2; else a = m1; }
    return (a + b) / 2;
  };

  M.scalePlot = function (card, c) {
    const terms = c.terms;
    const on = terms.map(() => true);
    const cv = h('canvas');
    const nums = h('div', { class: 'nums' });
    card.append(cv, nums, h('div', { class: 'tog' }, 'Click a ruler to leave it out.'));

    // x range in theta: cover every proposal and the final scale
    const ths = terms.map((t) => t.c).concat([Math.log(c.scale.final)]);
    const spread = Math.max(...terms.map((t) => t.s));
    let lo = Math.min(...ths) - 2.5 * spread, hi = Math.max(...ths) + 2.5 * spread;
    const mid = Math.log(c.scale.final);
    lo = Math.min(lo, mid - 0.25); hi = Math.max(hi, mid + 0.25);
    const N = 600;
    const grid = Array.from({ length: N }, (_, i) => lo + (hi - lo) * i / (N - 1));

    function mapEstimate() {
      let best = -Infinity, arg = null;
      for (const th of grid) {
        let s = 0, any = false;
        terms.forEach((t, i) => { if (on[i]) { s += lnL(t, th); any = true; } });
        if (any && s > best) { best = s; arg = th; }
      }
      if (arg == null) return null;
      // refine by golden section around the grid optimum
      let a = arg - (hi - lo) / N * 2, b = arg + (hi - lo) / N * 2;
      const f = (th) => terms.reduce((acc, t, i) => acc + (on[i] ? lnL(t, th) : 0), 0);
      for (let k = 0; k < 40; k++) {
        const m1 = b - (b - a) * 0.618, m2 = a + (b - a) * 0.618;
        if (f(m1) > f(m2)) b = m2; else a = m1;
      }
      return (a + b) / 2;
    }

    function draw() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = cv.clientWidth || 400, H = cv.clientHeight || 240;
      cv.width = W * dpr; cv.height = H * dpr;
      const g = cv.getContext('2d');
      g.scale(dpr, dpr);
      g.clearRect(0, 0, W, H);
      const L = 10, R = W - 10, T = 14, B = H - 30;
      const X = (th) => L + (th - lo) / (hi - lo) * (R - L);
      // axis ticks in scale units
      g.strokeStyle = '#d5d9df'; g.fillStyle = '#4e5866'; g.font = '13px Biolinum, Georgia, serif'; g.textAlign = 'center'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(L, B + .5); g.lineTo(R, B + .5); g.stroke();
      const nice = [0.25, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2, 2.5, 3, 4, 5];
      const vis = nice.filter((s) => Math.log(s) > lo && Math.log(s) < hi);
      const step = Math.max(1, Math.ceil(vis.length / 7));
      vis.filter((_, i) => i % step === 0).forEach((s) => { const x = X(Math.log(s)); g.beginPath(); g.moveTo(x, B); g.lineTo(x, B + 5); g.stroke(); g.fillText('×' + s, x, B + 19); });
      // per-ruler likelihoods, each normalized to its own peak
      terms.forEach((t, i) => {
        const r = c.rulers[t.ruler] || {};
        const col = M.ui.HEX[M.ui.dimColor(r.dimension)];
        g.globalAlpha = on[i] ? 0.9 : 0.18;
        g.strokeStyle = col; g.lineWidth = 1.8;
        g.beginPath();
        const peak = lnL(t, t.c);
        grid.forEach((th, k) => { const y = B - Math.exp(lnL(t, th) - peak) * (B - T) * 0.55; if (k) g.lineTo(X(th), y); else g.moveTo(X(th), y); });
        g.stroke();
      });
      g.globalAlpha = 1;
      // posterior
      const lp = grid.map((th) => terms.reduce((acc, t, i) => acc + (on[i] ? lnL(t, th) : 0), 0));
      const mx = Math.max(...lp);
      if (isFinite(mx) && on.some(Boolean)) {
        g.beginPath(); g.moveTo(X(grid[0]), B);
        grid.forEach((th, k) => g.lineTo(X(th), B - Math.exp(lp[k] - mx) * (B - T)));
        g.lineTo(X(grid[N - 1]), B); g.closePath();
        g.fillStyle = 'rgba(43,52,64,.10)'; g.fill();
        g.strokeStyle = '#2b3440'; g.lineWidth = 2.4; g.stroke();
      }
      const est = mapEstimate();
      nums.innerHTML = '';
      if (est != null) {
        const x = X(est);
        g.strokeStyle = '#2b3440'; g.setLineDash([4, 4]); g.lineWidth = 1.4;
        g.beginPath(); g.moveTo(x, T - 6); g.lineTo(x, B); g.stroke(); g.setLineDash([]);
        nums.append(h('span', { class: 'gpill c-slate' }, `rulers alone ×${Math.exp(est).toFixed(3)}`));
      }
      const all = on.every(Boolean);
      nums.append(h('span', { class: 'gpill c-pink' }, `final ×${(+c.scale.final).toFixed(3)}`));
      if (!all) nums.append(h('span', { class: 'gpill clear' }, `${on.filter(Boolean).length} of ${terms.length} rulers`));
    }

    // hook the ruler cards: click toggles the term of that ruler
    requestAnimationFrame(() => {
      const cards = card.parentElement ? card.parentElement.querySelectorAll('.ruler') : [];
      cards.forEach((el, ri) => {
        const ti = terms.findIndex((t) => t.ruler === ri);
        if (ti < 0) return;
        el.classList.add('toggle');
        el.addEventListener('click', () => { on[ti] = !on[ti]; el.classList.toggle('off', !on[ti]); draw(); });
      });
      draw();
    });
    if ('ResizeObserver' in window) new ResizeObserver(() => draw()).observe(cv);
  };
})();
