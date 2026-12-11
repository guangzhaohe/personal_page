/* Can you beat our method? Five rounds. Each round shows an accidental ruler from an agent case; the player guesses
   its length. The agent and MAGE answer from their metric depth (between the same two endpoints, ground-truth
   intrinsics), and the closest of the three to the ground truth wins the round. MAGE's depth here is MoGe-3's
   depth times MAGE's scale (MAGE keeps MoGe-3's geometry and only predicts the scale), so
   MAGE length = agent length / agent scale x (MAGE / MoGe-3 ratio of that image). */
(function () {
  'use strict';
  const M = window.MAGE;
  const { h } = M.ui;
  const BASE = 'data/library/agent/';
  const ROUNDS = 5;
  const PLAYERS = [['you', 'You', 'amber'], ['agent', 'Agent', 'blue'], ['mage', 'MAGE', 'purple']];

  function init(root) {
    root.innerHTML = '';
    root.append(h('div', { class: 'block-loading' }, M.ui.spinner('Loading')));
    M.load('lib/agent/index', BASE + 'index.js').then((idx) => new Game(root, idx)).catch((e) => M.ui.fail(root, e));
  }

  const toVal = (t) => Math.exp(Math.log(0.02) + t * (Math.log(20) - Math.log(0.02))); // slider 0..1 -> 2 cm..20 m
  const err = (v, gt) => Math.abs(Math.log(v / gt));

  class Game {
    constructor(root, idx) {
      this.root = root;
      this.pool = idx.filter((c) => c.n_rulers > 0 && c.mage_ratio);
      root.innerHTML = '';
      this.stage = h('div', { class: 'stage', style: { cursor: 'default' } });
      this.board = h('div', { class: 'board' });
      this.roundEl = h('div', { class: 'round' });
      this.q = h('h3', { class: 'qq' });
      this.val = h('div', { class: 'big' });
      this.slider = h('input', { type: 'range', min: 0, max: 1000, value: 500, 'aria-label': 'Your guess' });
      this.btn = h('button', { class: 'btn lg' }, 'Lock in');
      this.ans = h('div', { class: 'ans' });
      const ctl = h('div', { class: 'qctl' }, this.board, this.roundEl, this.q, this.val, this.slider,
        this.qrow = h('div', { class: 'qrow' }, h('span', null, '2 cm'), h('span', null, '20 m')), this.btn, this.ans);
      root.append(h('div', { class: 'qbox' }, this.stage, ctl));
      this.slider.addEventListener('input', () => this.showGuess());
      this.btn.addEventListener('click', () => this.onButton());
      this.newGame();
    }

    newGame() {
      this.score = { you: 0, agent: 0, mage: 0 };
      this.round = 0;
      this.used = new Set();
      this.rnd = M.ui.seeded((Date.now() ^ 0x5eed) & 0xffffff);
      this.next();
    }

    renderBoard(winner) {
      this.board.innerHTML = '';
      PLAYERS.forEach(([k, name, col]) => {
        this.board.append(h('div', { class: 'player' + (winner === k ? ' won' : ''), style: { '--c': M.ui.HEX[col] } },
          h('span', { class: 'pname' }, name), h('span', { class: 'pscore' }, String(this.score[k]))));
      });
      this.roundEl.textContent = this.round <= ROUNDS ? `Round ${Math.min(this.round, ROUNDS)} of ${ROUNDS}` : '';
    }

    showGuess() { this.guess = toVal(this.slider.value / 1000); this.val.textContent = M.fmtLen(this.guess); }

    async pickRound() {
      for (let tries = 0; tries < 80; tries++) {
        const meta = this.pool[Math.floor(this.rnd() * this.pool.length)];
        if (this.used.has(meta.id)) continue;
        const c = await M.load('lib/agent/' + meta.id, BASE + `cases/${meta.id}.js`);
        const [P, G] = await Promise.all([M.decodeDepth(c.depth.pred), M.decodeDepth(c.depth.gt)]);
        const ok = [];
        for (const r of (c.rulers || [])) {
          if (r.in_fit === false) continue;
          const gt = M.measure(G, c.K, r.p0, r.p1, 3);
          const ag = M.measure(P, c.K, r.p0, r.p1);
          if (!gt || !ag || gt < 0.05) continue;
          if (Math.abs(ag / gt - 1) > 0.15) continue; // ground truth at object borders can be missing or background
          if (r.searched_m && Math.abs(gt / r.searched_m - 1) > 0.2) continue; // ground truth must agree with the object's known size
          const px = Math.hypot((r.p0[0] - r.p1[0]) * c.W, (r.p0[1] - r.p1[1]) * c.H);
          if (px < 0.12 * Math.hypot(c.W, c.H)) continue; // clearly visible
          // fair play: the agent answers with the scale it would estimate without this object (leave one out),
          // blended with its priors exactly as in the paper's final scale
          const agLoo = this.agentLeaveOneOut(c, r, ag);
          if (agLoo == null) continue;
          const mg = ag / c.scale.final * meta.mage_ratio;
          ok.push({ r, gt, ag: agLoo, mg });
        }
        if (ok.length) { this.used.add(meta.id); return { c, ...ok[Math.floor(this.rnd() * ok.length)] }; }
      }
      return null;
    }

    agentLeaveOneOut(c, r, ag) {
      const terms = c.terms || [];
      const rest = terms.filter((t) => { const rr = c.rulers[t.ruler]; return rr && rr.track !== r.track && rr.object !== r.object; });
      if (!rest.length || !M.scaleMAP) return null;
      const th = M.scaleMAP(rest);
      const bl = (c.scale && c.scale.blend) || [];
      let num = 0, den = 0;
      bl.forEach((b) => { const mu = b.src === 'agent' ? th : b.mu; num += mu / (b.sigma * b.sigma); den += 1 / (b.sigma * b.sigma); });
      const final = den ? Math.exp(num / den) : Math.exp(th);
      return ag / c.scale.final * final;
    }

    async next() {
      this.round += 1;
      this.revealed = false;
      this.ans.innerHTML = '';
      this.btn.textContent = 'Lock in';
      this.btn.disabled = true;
      this.renderBoard();
      if (!this.stage.querySelector('.loading-ov')) { this.stage.style.minHeight = '260px'; this.stage.append(M.ui.spinner('New round')); }
      const R = await this.pickRound();
      this.stage.style.minHeight = '';
      if (!R) { this.q.textContent = 'No round available.'; return; }
      this.R = R;
      const { c, r } = R;
      const photo = await M.decoded(c.image);
      photo.alt = ''; photo.draggable = false;
      this.stage.innerHTML = '';
      this.stage.style.aspectRatio = String(c.W / c.H);
      this.stage.append(photo);
      const ov = M.ui.overlay(this.stage, c.W, c.H);
      M.ui.drawRuler(ov, r.p0, r.p1, 'amber', { big: true, width: 3.6 });
      const what = { height: 'tall', length: 'long', width: 'wide', depth: 'deep' }[r.dimension] || 'long';
      this.q.textContent = `How ${what} is the ${r.object}?`;
      this.slider.value = 500; this.slider.disabled = false; this.slider.hidden = false; this.qrow.hidden = false; this.showGuess();
      this.btn.disabled = false;
    }

    onButton() {
      if (this.over) { this.over = false; this.newGame(); return; }
      if (!this.revealed) this.reveal();
      else if (this.round >= ROUNDS) this.finish();
      else this.next();
    }

    reveal() {
      this.revealed = true;
      this.slider.disabled = true;
      const { gt, ag, mg } = this.R;
      const guesses = { you: this.guess, agent: ag, mage: mg };
      const winner = Object.keys(guesses).reduce((a, b) => (err(guesses[a], gt) <= err(guesses[b], gt) ? a : b));
      this.score[winner] += 1;
      const rows = [['Ground truth', gt, 'green', null]].concat(PLAYERS.map(([k, name, col]) => [name, guesses[k], col, k]));
      const mx = Math.max(...rows.map((x) => x[1])) * 1.08;
      this.ans.innerHTML = '';
      rows.forEach(([name, v, col, k]) => {
        const e = (v / gt - 1) * 100;
        this.ans.append(h('span', { class: k === winner ? 'win' : '' }, name),
          h('span', { class: 'barw' }, h('i', { style: { width: (v / mx * 100) + '%', background: M.ui.HEX[col] } })),
          h('span', { class: 'v' }, M.fmtLen(v), k ? h('span', { class: 'e' }, ` ${e >= 0 ? '+' : ''}${e.toFixed(0)}%`) : ''));
      });
      this.renderBoard(winner);
      this.btn.textContent = this.round >= ROUNDS ? 'See who won' : 'Next round';
    }

    finish() {
      const s = this.score;
      const best = Math.max(s.you, s.agent, s.mage);
      const champs = PLAYERS.filter(([k]) => s[k] === best).map(([, n]) => n);
      const youWin = s.you === best && champs.length === 1;
      this.stage.innerHTML = '';
      this.stage.style.aspectRatio = '16 / 9';
      this.stage.append(h('div', { class: 'final' },
        h('div', { class: 'ftitle' }, youWin ? 'You beat our method!' : champs.length > 1 ? `Tie: ${champs.join(' and ')}` : `${champs[0]} wins`),
        h('div', { class: 'fsub' }, `You ${s.you}, Agent ${s.agent}, MAGE ${s.mage}`)));
      this.q.textContent = '';
      this.val.textContent = '';
      this.ans.innerHTML = '';
      this.round = ROUNDS + 1;
      this.renderBoard();
      this.slider.hidden = true; this.qrow.hidden = true;
      this.btn.textContent = 'Play again';
      this.over = true;
    }
  }

  function boot() {
    const root = document.getElementById('quiz-app');
    if (root) M.whenVisible(root, () => init(root));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
