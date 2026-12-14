/* Scale ambiguity (the "Metric geometry requires world knowledge" card), adapted from the 2026-09-23 talk slide
   "Imagery has scale ambiguity" (slides/app/scenes.js, kind 'ambiguity') to the page's light style.

   An exact pinhole construction: the camera centre C stays fixed and every scene point X moves to C + s (X - C).
   The projected ratios (X - C)x / (X - C)z and (X - C)y / (X - C)z do not change, so the camera image is identical
   for every s. Left: one scene growing away from a fixed camera (faint outlines mark the smallest and largest
   sizes). Right: the image, which never changes. The scale plays back and forth on its own while the card is on
   screen; dragging the slider takes over, and the button resumes or pauses playback. */
(function () {
  'use strict';
  const S_MIN = 1, S_MAX = 3, PERIOD = 7;          // scale range, seconds per back-and-forth
  const EDGE = 0.5;                                  // the cube's edge at s = 1, in metres (for the readout)
  const COL = { ink: '#2b3440', muted: '#5b6573', faint: '#9aa3b0', grid: '#e3e7ed', blue: '#3b82f6', purple: '#8b5cf6', pink: '#ec4899' };

  // the scene: a cube 2 units on a side, 5 units in front of the camera (camera at z = -5 looking along +z)
  const CAM = [0, 0, -5];
  const BASE = [];
  for (const z of [0, 2]) for (const y of [-1, 1]) for (const x of [-1, 1]) BASE.push([x + 0.7, y + 0.5, z]);   // a little off-axis, so the image shows perspective
  const EDGES = [];
  for (let i = 0; i < 8; i++) for (let b = 0; b < 3; b++) { const j = i ^ (1 << b); if (j > i) EDGES.push([i, j]); }
  const FACES = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
  const scaled = (s) => BASE.map((p) => p.map((v, k) => CAM[k] + s * (v - CAM[k])));
  const project = (p) => [(p[0] - CAM[0]) / (p[2] - CAM[2]), (p[1] - CAM[1]) / (p[2] - CAM[2])];

  function mount(host) {
    host.innerHTML = '';
    const fig = document.createElement('div'); fig.className = 'amb-fig';
    const cv = document.createElement('canvas'); cv.className = 'amb-cv';
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', 'A cube grows away from a fixed camera while the camera image stays exactly the same');
    fig.append(cv);
    const ctl = document.createElement('div'); ctl.className = 'amb-ctl';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'amb-play';
    const range = document.createElement('input');
    Object.assign(range, { type: 'range', min: S_MIN, max: S_MAX, step: 0.01, className: 'res-slider amb-range' });
    range.setAttribute('aria-label', 'Scene size around the fixed camera');
    const read = document.createElement('span'); read.className = 'amb-read';
    ctl.append(btn, range, read);
    host.append(fig, ctl);

    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let s = 1.6, playing = !calm, visible = false, phase = 0, last = 0, raf = 0;
    let W = 0, H = 0, dpr = 1;
    const ctx = cv.getContext('2d');

    function size() {
      const w = Math.round(fig.clientWidth);
      if (!w) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = w; H = Math.round(Math.max(190, Math.min(270, w * 0.46)));
      cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
      draw();
    }

    function setBtn() { btn.textContent = playing ? 'Pause' : 'Play'; btn.setAttribute('aria-pressed', String(playing)); }

    function draw() {
      if (!W) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const font = (wgt, px) => `${wgt} ${px}px Jost, system-ui, sans-serif`;
      // layout: the side view takes the left ~62%, the image the right
      const split = Math.round(W * 0.62), pad = 14;
      const cy = H * 0.6;
      // side view: an oblique projection of 3D, scaled about the camera's own screen point (a uniform 3D scale about
      // the camera is the same uniform 2D scale about its projection)
      const cam = [pad + 26, cy + 6];
      const span = split - cam[0] - 26;              // room to the right of the camera
      // base cube at s = 1 sits so that at S_MAX its far corner just fits
      const u = span / (S_MAX * 4.95);                // px per scene unit at s = 1
      const sv = (p, k) => {
        const bx = cam[0] + (p[2] - CAM[2]) * u * 0.62 + p[0] * u * 0.5, by = cam[1] - p[1] * u * 0.9 + p[0] * u * 0.28 - (p[2] - CAM[2]) * u * 0.06;
        return [cam[0] + k * (bx - cam[0]), cam[1] + k * (by - cam[1])];
      };
      const cubeAt = (k) => BASE.map((p) => sv(p, k));
      // ghosts: the smallest and largest scenes that give this same image
      for (const k of [S_MIN, S_MAX]) {
        const c = cubeAt(k);
        ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(139, 92, 246, .28)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); EDGES.forEach(([i, j]) => { ctx.moveTo(...c[i]); ctx.lineTo(...c[j]); }); ctx.stroke();
      }
      ctx.setLineDash([]);
      const c = cubeAt(s);
      // rays from the camera through the far silhouette corners
      ctx.strokeStyle = 'rgba(59, 130, 246, .35)'; ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      for (const i of [4, 5, 6, 7]) { const far = sv(BASE[i], S_MAX * 1.04); ctx.moveTo(...cam); ctx.lineTo(...far); }
      ctx.stroke(); ctx.setLineDash([]);
      // the cube: soft faces, then edges
      ctx.fillStyle = 'rgba(139, 92, 246, .08)';
      FACES.forEach((f) => { ctx.beginPath(); f.forEach((i, n) => (n ? ctx.lineTo(...c[i]) : ctx.moveTo(...c[i]))); ctx.closePath(); ctx.fill(); });
      ctx.strokeStyle = COL.purple; ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
      ctx.beginPath(); EDGES.forEach(([i, j]) => { ctx.moveTo(...c[i]); ctx.lineTo(...c[j]); }); ctx.stroke();
      // size readout above the cube
      const top = Math.min(...c.map((p) => p[1])), mid = (Math.min(...c.map((p) => p[0])) + Math.max(...c.map((p) => p[0]))) / 2;
      ctx.font = font(700, 15); ctx.fillStyle = COL.ink; ctx.textAlign = 'center';
      ctx.fillText(`${(EDGE * s).toFixed(2)} m cube`, mid, Math.max(18, top - 10));
      // the camera
      ctx.save(); ctx.translate(...cam);
      ctx.fillStyle = COL.blue;
      ctx.beginPath(); ctx.roundRect(-20, -10, 18, 20, 4); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-3, -6); ctx.lineTo(4, -10); ctx.lineTo(4, 10); ctx.lineTo(-3, 6); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.font = font(600, 13); ctx.fillStyle = COL.muted; ctx.textAlign = 'left';
      ctx.fillText('Fixed camera', pad + 4, cam[1] + 32);

      // the image: the projection, which never changes
      const iw = W - split - pad, ih = Math.min(iw * 0.78, H - 64), ix = split + 2, iy = (H - ih) / 2 - 4;
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#d5dae2'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.roundRect(ix, iy, iw, ih, 10); ctx.fill(); ctx.stroke();
      const P = scaled(s).map(project);
      const f = Math.min(iw, ih) * 1.05, ic = [ix + iw / 2, iy + ih / 2];
      const ip = (p) => [ic[0] + p[0] * f, ic[1] - p[1] * f];
      ctx.save(); ctx.beginPath(); ctx.roundRect(ix, iy, iw, ih, 10); ctx.clip();
      ctx.fillStyle = 'rgba(139, 92, 246, .08)';
      FACES.forEach((fc) => { ctx.beginPath(); fc.forEach((i, n) => (n ? ctx.lineTo(...ip(P[i])) : ctx.moveTo(...ip(P[i])))); ctx.closePath(); ctx.fill(); });
      ctx.strokeStyle = COL.purple; ctx.lineWidth = 2.2;
      ctx.beginPath(); EDGES.forEach(([i, j]) => { ctx.moveTo(...ip(P[i])); ctx.lineTo(...ip(P[j])); }); ctx.stroke();
      ctx.restore();
      ctx.font = font(600, 13); ctx.fillStyle = COL.muted; ctx.textAlign = 'center';
      ctx.fillText('Camera image', ix + iw / 2, iy - 9);
      ctx.fillText('Identical at every size', ix + iw / 2, iy + ih + 20);

      // for tests: the largest change of any projected corner relative to s = 1
      const P1 = BASE.map(project);
      host.dataset.projectionError = Math.max(...P1.map((p, i) => Math.hypot(p[0] - P[i][0], p[1] - P[i][1]))).toExponential(1);
      range.value = s;
      read.textContent = `Scene ×${s.toFixed(1)}`;
    }

    function loop(now) {
      raf = 0;
      if (!playing || !visible) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0; last = now;
      phase = (phase + dt / PERIOD) % 1;
      s = S_MIN + (S_MAX - S_MIN) * (0.5 - 0.5 * Math.cos(2 * Math.PI * phase));
      draw();
      raf = requestAnimationFrame(loop);
    }
    function kick() { if (playing && visible && !raf) { last = 0; raf = requestAnimationFrame(loop); } }
    // continue playback from the current size (phase on the rising half of the cosine)
    const phaseOf = (v) => Math.acos(1 - 2 * (v - S_MIN) / (S_MAX - S_MIN)) / (2 * Math.PI);

    range.addEventListener('input', () => { playing = false; setBtn(); s = +range.value; draw(); });
    btn.addEventListener('click', () => { playing = !playing; if (playing) phase = phaseOf(s); setBtn(); kick(); });
    setBtn();
    phase = phaseOf(s);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => es.forEach((e) => { visible = e.isIntersecting; kick(); }), { rootMargin: '60px' }).observe(host);
    } else { visible = true; kick(); }
    if ('ResizeObserver' in window) new ResizeObserver(size).observe(fig); else addEventListener('resize', size);
    size();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  }

  const go = () => document.querySelectorAll('[data-amb]').forEach(mount);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
