/* Will it fit? Pick a depth model: the photo is lifted to 3D with that model's depth (ground-truth intrinsics, so
   only depth differs). A vehicle of real size drops in, drives the same image-space path, and either gets through or
   gets stuck where it would touch that reconstruction's points. Data: data/robot/index.js + data/robot/<id>.js */
(function () {
  'use strict';
  const M = window.MAGE;
  const T = window.THREE;
  const { h } = M.ui;
  const ORDER = ['gt', 'mage', 'moge3', 'moge2', 'da3', 'unik3d', 'unidepth_v2', 'depth_pro', 'unidepth_v1', 'zoedepth'];
  const MAIN = ['mage', 'moge3', 'moge2', 'da3', 'unik3d', 'gt'];
  // Parallel parking: a compact car (4.20 m) so that a real one-move parallel park fits the real spot (5.18 m);
  // the whole manoeuvre is collision-checked with the car's rotated footprint in each model's own reconstruction.
  const PARK = { len: 4.2, wid: 1.72, label: 'compact car', pull_ahead: 0.9, side_gap: 1.0, power: 1.6, full: true, collide_yaw: 1, visual_yaw: 1, ahead: 0.15 };
  const SHORT = { gt: 'Ground truth', mage: 'MAGE (ours)', moge3: 'MoGe-3', moge2: 'MoGe-2', da3: 'Depth Anything 3', unik3d: 'UniK3D', unidepth_v2: 'UniDepthV2', unidepth_v1: 'UniDepthV1', depth_pro: 'Depth Pro', zoedepth: 'ZoeDepth' };

  function init(root) {
    if (!T) { M.ui.fail(root, new Error('three.js missing')); return; }
    root.innerHTML = '';
    root.append(h('div', { class: 'block-loading' }, M.ui.spinner('Loading')));
    M.load('robot/index', 'data/robot/index.js').then((idx) => new App(root, idx)).catch((e) => M.ui.fail(root, e));
  }

  const vec = (a) => new T.Vector3(a[0], a[1], a[2]);
  function solve6(A, b) { // Gaussian elimination with partial pivoting
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      const d = A[c][c] || 1e-12;
      for (let r = c + 1; r < n; r++) { const f = A[r][c] / d; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
    }
    const x = Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s2 = b[r]; for (let k = r + 1; k < n; k++) s2 -= A[r][k] * x[k]; x[r] = s2 / (A[r][r] || 1e-12); }
    return x;
  }
  const ease = (t) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);

  /* simple car at real size: y up, origin on the ground at the centre of the footprint, front +z */
  function makeCar(L, W, H) {
    const g = new T.Group();
    const paint = new T.MeshStandardMaterial({ color: 0xec4899, roughness: .35, metalness: .3 });
    const glass = new T.MeshStandardMaterial({ color: 0x1f2937, roughness: .1, metalness: .6 });
    const dark = new T.MeshStandardMaterial({ color: 0x111418, roughness: .8 });
    const clear = 0.16, bodyH = H * 0.5, cabH = H - clear - bodyH;
    const body = new T.Mesh(new T.RoundedBoxGeometry(W, bodyH, L, 4, Math.min(0.12, bodyH * 0.3)), paint);
    body.position.y = clear + bodyH / 2;
    const cab = new T.Mesh(new T.RoundedBoxGeometry(W * 0.86, cabH * 1.05, L * 0.5, 4, Math.min(0.14, cabH * 0.35)), glass);
    cab.position.set(0, clear + bodyH + cabH * 0.5 - 0.02, -L * 0.04);
    const roof = new T.Mesh(new T.RoundedBoxGeometry(W * 0.82, 0.05, L * 0.42, 2, 0.02), paint);
    roof.position.set(0, H - 0.01, -L * 0.04);
    g.add(body, cab, roof);
    const wr = 0.33;
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const w = new T.Mesh(new T.CylinderGeometry(wr, wr, 0.24, 24), dark);
      w.rotation.z = Math.PI / 2; w.position.set(sx * (W / 2 - 0.1), wr, sz * L * 0.32);
      g.add(w);
    }
    const warn = [];
    for (const sx of [1, -1]) {
      const f = new T.Mesh(new T.BoxGeometry(0.28, 0.1, 0.04), new T.MeshBasicMaterial({ color: 0xfff7d6 }));
      f.position.set(sx * W * 0.32, clear + bodyH * 0.7, L / 2 + 0.01);
      const r = new T.Mesh(new T.BoxGeometry(0.28, 0.1, 0.04), new T.MeshBasicMaterial({ color: 0x7f1d1d }));
      r.position.set(sx * W * 0.32, clear + bodyH * 0.7, -L / 2 - 0.01);
      g.add(f, r); warn.push(r);
    }
    g.userData.warn = warn; g.userData.off = 0x7f1d1d; g.userData.on = 0xff3b3b;
    return g;
  }

  /* robot vacuum at real size */
  function makeVacuum(D, H) {
    const r = D / 2, g = new T.Group();
    const body = new T.Mesh(new T.CylinderGeometry(r, r * 0.97, H * 0.78, 64), new T.MeshStandardMaterial({ color: 0x2b2f36, roughness: .45, metalness: .15 }));
    body.position.y = H * 0.41 + 0.008;
    const top = new T.Mesh(new T.CylinderGeometry(r * 0.92, r * 0.94, H * 0.12, 64), new T.MeshStandardMaterial({ color: 0x454b55, roughness: .2, metalness: .35 }));
    top.position.y = H * 0.86;
    const bumper = new T.Mesh(new T.CylinderGeometry(r * 1.015, r * 1.015, H * 0.42, 64, 1, true, -Math.PI * 0.42, Math.PI * 0.84),
      new T.MeshStandardMaterial({ color: 0xc7ccd4, roughness: .5, side: T.DoubleSide }));
    bumper.position.y = H * 0.38;
    const btn = new T.Mesh(new T.CylinderGeometry(r * 0.15, r * 0.15, H * 0.08, 32), new T.MeshStandardMaterial({ color: 0xe5e7eb, roughness: .3 }));
    btn.position.set(0, H * 0.94, r * 0.3);
    const led = new T.Mesh(new T.CylinderGeometry(r * 0.32, r * 0.32, H * 0.02, 32, 1, true), new T.MeshBasicMaterial({ color: 0x10a37f, side: T.DoubleSide }));
    led.position.set(0, H * 0.94, r * 0.3);
    g.add(body, top, bumper, btn, led);
    g.userData.warn = [led]; g.userData.off = 0x10a37f; g.userData.on = 0xe5484d;
    return g;
  }

  /* realistic assets (data/assets/*.js): glb + dims + credit; cached */
  const assetCache = new Map();
  function loadAsset(name) {
    if (assetCache.has(name)) return assetCache.get(name);
    const p = M.load('asset/' + name, 'data/assets/' + name + '.js').then((data) => new Promise((res, rej) => {
      const L = new T.GLTFLoader();
      if (T.MeshoptDecoder) L.setMeshoptDecoder(T.MeshoptDecoder);
      L.parse(M.b64ToBytes(data.glb).buffer, '', (g) => res({ data, gltf: g }), rej);
    }));
    assetCache.set(name, p);
    return p;
  }

  /* the real car / vacuum mesh scaled to the scene's vehicle size, with small warning lights we can blink */
  async function realVehicle(isCar, len, wid, hgt) {
    const A = await loadAsset(isCar ? 'car' : 'robot_vacuum');
    const model = A.gltf.scene.clone(true);
    const box = new T.Box3().setFromObject(model), size = box.getSize(new T.Vector3());
    model.scale.setScalar(isCar ? len / size.z : len / Math.max(size.x, size.z));
    const box2 = new T.Box3().setFromObject(model);
    model.position.y -= box2.min.y;
    const g = new T.Group(); g.add(model);
    const warn = [];
    if (isCar) {
      const parts = [];
      model.traverse((o) => { if (o.isMesh) parts.push(o); });
      parts.forEach((o) => {
        const nm = (o.material && o.material.name) || o.name || '';
        if (/car_paint/i.test(nm)) { // shiny red paint with a clear coat
          o.material = new T.MeshPhysicalMaterial({ color: 0xc40f1e, metalness: 0.5, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.06 });
        } else if (/Rear_light_led/i.test(nm)) { // the car's own rear lights blink when stuck
          o.material = o.material.clone(); o.material.emissive = new T.Color(0x000000); warn.push(o);
        }
      });
      // wheels: the rim, tyre and brake disc meshes each hold all four wheels; split them per wheel onto hubs
      const wheelParts = parts.filter((o) => /Alloy_Wheel|Tires|Brakedisk/i.test((o.material && o.material.name) || o.name || ''));
      const hubs = {};
      const tyre = wheelParts.find((o) => /Tires/i.test((o.material && o.material.name) || o.name));
      wheelParts.forEach((o) => {
        const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
        const pos = geo.getAttribute('position');
        const quads = {};
        for (let t = 0; t < pos.count; t += 3) {
          const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)), cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2));
          const q = (cx > 0 ? 'R' : 'L') + (cz > 0 ? 'F' : 'B');
          (quads[q] = quads[q] || []).push(t);
        }
        Object.entries(quads).forEach(([q, tris]) => {
          const sub = new T.BufferGeometry();
          Object.entries(geo.attributes).forEach(([name, attr]) => {
            const n = attr.itemSize, arr = new Float32Array(tris.length * 3 * n);
            tris.forEach((t, k) => { for (let v = 0; v < 3; v++) for (let c = 0; c < n; c++) arr[(k * 3 + v) * n + c] = attr.getComponent(t + v, c); });
            sub.setAttribute(name, new T.BufferAttribute(arr, n));
          });
          sub.computeBoundingBox();
          if (!hubs[q] && o === tyre) {
            const cc = sub.boundingBox.getCenter(new T.Vector3()), sz = sub.boundingBox.getSize(new T.Vector3());
            hubs[q] = { c: cc, r: Math.max(sz.y, sz.z) / 2 };
          }
          (o.userData.subs = o.userData.subs || []).push([q, sub]);
        });
      });
      const wheels = [];
      if (tyre) tyre.updateMatrix();
      Object.entries(hubs).forEach(([q, hb]) => {
        // hubs live in the tyre node's local frame: carry its transform onto the new hub groups
        const holder = new T.Group();
        if (tyre) { holder.position.copy(tyre.position); holder.quaternion.copy(tyre.quaternion); holder.scale.copy(tyre.scale); }
        const steer = new T.Group(), spin = new T.Group();
        steer.position.copy(hb.c); steer.add(spin); holder.add(steer);
        wheelParts.forEach((o) => (o.userData.subs || []).forEach(([qq, sub]) => {
          if (qq !== q) return;
          sub.translate(-hb.c.x, -hb.c.y, -hb.c.z);
          const m = new T.Mesh(sub, o.material); m.castShadow = true; spin.add(m);
        }));
        (tyre ? tyre.parent : model).add(holder);
        wheels.push({ steer, spin, front: q[1] === 'F', r: hb.r * (tyre ? tyre.scale.x : 1) });
      });
      if (wheels.length === 4) wheelParts.forEach((o) => { o.visible = false; });
      // spin about the car's left-right axis and steer about its up axis, expressed in each hub's own frame
      g.updateMatrixWorld(true);
      const gInv = new T.Matrix4().copy(g.matrixWorld).invert();
      wheels.forEach((w) => {
        const pc = new T.Vector3(); w.steer.getWorldPosition(pc); pc.applyMatrix4(gInv);
        w.zCar = pc.z; w.front = pc.z > 0; // the car faces +z
      });
      const zf = wheels.filter((w) => w.front).map((w) => w.zCar), zr = wheels.filter((w) => !w.front).map((w) => w.zCar);
      if (zf.length && zr.length) {
        const mf = zf.reduce((a, b) => a + b, 0) / zf.length, mr = zr.reduce((a, b) => a + b, 0) / zr.length;
        g.userData.wheelbase = mf - mr; g.userData.rearZ = mr;
      }
      wheels.forEach((w) => {
        const qp = new T.Quaternion(); w.steer.parent.getWorldQuaternion(qp); qp.invert();
        w.axleL = new T.Vector3(1, 0, 0).applyQuaternion(qp).normalize();
        w.upL = new T.Vector3(0, 1, 0).applyQuaternion(qp).normalize();
      });
      g.userData.wheels = wheels.length === 4 ? wheels : null;
      g.userData.wheelR = wheels.length ? wheels[0].r * model.scale.x : 0.33;
      g.userData.emissive = true;
    } else {
      const H = box2.max.y - box2.min.y, Rr = (box2.max.x - box2.min.x) / 2;
      const ring = new T.Mesh(new T.TorusGeometry(Rr * 0.38, Rr * 0.03, 8, 48), new T.MeshBasicMaterial({ color: 0x10a37f }));
      ring.rotation.x = Math.PI / 2; ring.position.y = H + 0.002; g.add(ring); warn.push(ring);
      g.userData.off = 0x10a37f; g.userData.on = 0xe5484d;
    }
    g.userData.warn = warn;
    g.userData.credit = A.data.credit;
    return g;
  }

  class App {
    constructor(root, idx) {
      this.root = root; this.idx = idx; M._robot = this;
      this.view = h('div', { class: 'rview' });
      this.canvas = h('canvas', { class: 'rc' });
      this.hud = h('div', { class: 'hud' });
      this.badge = h('div', { class: 'rbadge', hidden: true });
      this.view.append(this.canvas, this.hud, this.badge);
      this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true });
      this.renderer.outputColorSpace = T.SRGBColorSpace;
      this.renderer.setClearColor(0xeef0f4, 1);
      this.scene = new T.Scene();
      if (T.RoomEnvironment) {
        const pm = new T.PMREMGenerator(this.renderer);
        this.scene.environment = pm.fromScene(new T.RoomEnvironment(), 0.04).texture;
        this.scene.environmentIntensity = 0.9;
        pm.dispose();
      }
      this.scene.add(new T.HemisphereLight(0xffffff, 0x8f97a3, 0.6));
      this.sun = new T.DirectionalLight(0xffffff, 1.8); this.scene.add(this.sun);
      this.cam = new T.PerspectiveCamera(45, 16 / 9, 0.02, 300);
      this.makeControls();
      if ('ResizeObserver' in window) new ResizeObserver(() => this.resize()).observe(this.view);
      const scenes = idx.scenes || [];
      this.sceneSeg = h('div', { class: 'seg lg' }, scenes.map((s, i) => h('button', { class: i ? '' : 'on', 'data-id': s.id }, s.title)));
      this.depthBar = h('div', { class: 'depthbar' });
      this.arrow = h('div', { class: 'tryarrow', hidden: true, html:
        '<svg viewBox="0 0 120 90" width="120" height="90" aria-hidden="true"><path d="M110 82 C 96 40, 60 18, 18 14" fill="none" stroke="#8b5cf6" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 11"/><path d="M30 2 L 12 14 L 32 26" fill="none" stroke="#8b5cf6" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>' });
      this.arrow.append(h('span', { class: 'gpill c-purple trytag' }, 'Stuck? Try our depth!'));
      this.replay = h('button', { class: 'btn lg', onclick: () => this.play() }, 'Replay');
      this.top = h('div', { class: 'bar' }, scenes.length > 1 ? this.sceneSeg : '', h('span', { class: 'spacer' }), this.replay);
      this.first = true;
      this.setScene(scenes[0].id);
    }

    /* OrbitControls caches the camera's up vector when it is created, so rebuild it whenever up changes */
    makeControls(target) {
      if (this.controls) this.controls.dispose();
      this.controls = new T.OrbitControls(this.cam, this.canvas);
      this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
      this.controls.addEventListener('change', () => this.kick());
      if (target) { this.controls.target.copy(target); this.controls.update(); }
    }

    async setScene(id) {
      const my = (this.token = (this.token || 0) + 1);
      if (!this.first) this.view.append(M.ui.spinner('Building 3D'));
      try {
        const meta = this.idx.scenes.find((s) => s.id === id);
        const S = await M.load('robot/scene/' + id, meta.file);
        const grasp = S.kind === 'grasp';
        const D = grasp ? [await M.decodeDepth(S.depth_gt)] : await Promise.all(S.models.map((m) => M.decodeDepth(m.depth)));
        const rgb = await M.pc3d.sampleRGB(S.image, D[0].w, D[0].h);
        const mask = grasp ? await M.decodeBytes(S.mask.b64) : null;
        if (my !== this.token) return;
        if (this.envs) this.envs.forEach((e) => { if (e.group) this.scene.remove(e.group); if (e.cloud) e.cloud.points.geometry.dispose(); });
        if (this.graspScene) { this.scene.remove(this.graspScene); this.graspScene = null; }
        if (this.gripper) { this.scene.remove(this.gripper.root); this.gripper = null; }
        this.sceneCloud = this.objCloud = null;
        if (this.vehicle) this.scene.remove(this.vehicle);
        this.anim = null; this.cur = null;
        this.S = S;
        this.grasp = grasp;
        if (grasp) {
          await this.setupGrasp(S, D[0], rgb, mask);
          if (my !== this.token) return;
          this.buildDepthBar();
          this.buildHud();
          const fail = (k) => this.envs.some((e) => e.m.key === k && e.m.outcome && e.m.outcome !== 'grasp');
          const startKey = ['da3', 'unik3d', 'moge3', 'moge2'].find(fail) || 'mage';
          if (this.first) {
            this.first = false;
            this.root.innerHTML = '';
            this.root.append(this.top, this.depthBar, this.view, h('div', { class: 'arrowhost' }));
            M.glass.segmented(this.sceneSeg, (b) => this.setScene(b.dataset.id));
          }
          this.resize();
          this.pick(startKey);
          return;
        }
        const R = S.robot;
        this.isCar = R.kind === 'car' || R.shape === 'box';
        this.len = R.length_m || R.diameter_m || 0.34; this.wid = R.width_m || R.diameter_m || 0.34; this.hgt = R.height_m || 0.09;
        if (this.isCar) { this.len = PARK.len; this.wid = PARK.wid; }
        try { this.vehicle = await realVehicle(this.isCar, this.len, this.wid, this.hgt); }
        catch (err) { this.vehicle = this.isCar ? makeCar(this.len, this.wid, this.hgt) : makeVacuum(this.len, this.hgt); }
        this.envs = S.models.map((m, i) => this.buildEnv(m, D[i], rgb));
        if (my !== this.token) return;
        this.scene.add(this.vehicle);
        this.buildDepthBar();
        const gt = this.envs.find((e) => e.m.key === 'gt') || this.envs[0];
        this.frameCamera(gt);
        this.buildHud();
        // open on MoGe-3 (the base model MAGE builds on) when its scale is wrong here, so the struggle plays first
        const startKey = this.envs.some((e) => e.m.key === 'moge3' && e.hit != null) ? 'moge3' : 'mage';
        if (this.first) {
          this.first = false;
          this.root.innerHTML = '';
          this.root.append(this.top, this.depthBar, this.view, h('div', { class: 'arrowhost' }));
          M.glass.segmented(this.sceneSeg, (b) => this.setScene(b.dataset.id));
          this.resize();
        } else {
          this.resize();
        }
        this.pick(startKey);
      } catch (e) {
        M.ui.fail(this.root, e);
        this.kick(); await M.frames(3);
      } finally {
        const ov = this.view.querySelector('.loading-ov'); if (ov && my === this.token) ov.remove();
      }
    }

    /* ---------- grasp scenes: the real scene (ground truth); each model only sets the estimated width ---------- */
    async setupGrasp(S, D, rgb, mask) {
      // depth and mask may cover a pixel crop of the full frame (crop in pixels): put them back on the full grid
      if (S.crop && S.crop.u1 > 1.5) {
        const W = S.W, H = S.H, c0 = S.crop;
        const Df = { w: W, h: H, f: 1, d: new Float32Array(W * H) }, Mf = new Uint8Array(W * H);
        for (let i = 0; i < D.h; i++) for (let j = 0; j < D.w; j++) {
          const y = c0.v0 + i, x = c0.u0 + j;
          if (y < 0 || y >= H || x < 0 || x >= W) continue;
          Df.d[y * W + x] = D.d[i * D.w + j];
          Mf[y * W + x] = mask[i * S.mask.w + j] ? 1 : 0;
        }
        D = Df; mask = Mf;
        rgb = await M.pc3d.sampleRGB(S.image, W, H);
        S = Object.assign({}, S, { mask: { w: W, h: H }, crop: null });
      }
      const K = S.K, mw = S.mask.w, mh = S.mask.h;
      const isObj = (i) => { const y = Math.floor(Math.floor(i / D.w) * mh / D.h), x = Math.floor((i % D.w) * mw / D.w); return mask[y * mw + x] > 0; };
      const cr = S.crop || { u0: 0, v0: 0, u1: 1, v1: 1 };
      const Ds = { w: D.w, h: D.h, d: new Float32Array(D.d.length) }, Do = { w: D.w, h: D.h, d: new Float32Array(D.d.length) };
      for (let i = 0; i < D.d.length; i++) {
        const u = ((i % D.w) + .5) / D.w, v = (Math.floor(i / D.w) + .5) / D.h;
        if (u < cr.u0 || u > cr.u1 || v < cr.v0 || v > cr.v1) continue;
        if (isObj(i)) Do.d[i] = D.d[i]; else Ds.d[i] = D.d[i];
      }
      const g = new T.Group();
      this.sceneCloud = M.pc3d.buildCloud(Ds, K, rgb);
      this.objCloud = M.pc3d.buildCloud(Do, K, rgb);
      this.objGroup = new T.Group(); this.objGroup.add(this.objCloud.points);
      g.add(this.sceneCloud.points, this.objGroup);
      this.scene.add(g); this.graspScene = g;
      const n = vec(S.table.n).normalize(), a = vec(S.object.axis).normalize();
      const b = new T.Vector3().crossVectors(n, a).normalize();
      this.gf = { n, a, b, c: vec(S.object.center), W: S.object.width_m, H: S.object.height_m, gh: S.object.grasp_height_m != null ? S.object.grasp_height_m : S.object.height_m * 0.5 };
      // table point under the object centre, for heights
      const c = this.gf.c, tdist = n.dot(c) + S.table.d;
      this.gf.base = c.clone().addScaledVector(n, -tdist);
      if (this.gripper) this.scene.remove(this.gripper.root);
      try {
        // try a few base placements; keep the one whose precomputed descent tracks the target best
        let best = null;
        for (const [dist, side] of [[0.45, 0.08], [0.4, 0.15], [0.5, 0.0], [0.38, -0.1], [0.55, 0.12]]) {
          this._armDist = dist; this._armSide = side;
          const arm = await this.makeArm();
          const err = this.armTable(arm);
          if (!best || err < best.err) best = { arm, err };
          if (err < 0.004) break;
        }
        this.gripper = best.arm;
        this.gripper.setQ(this.gripper.table[0].q);
      } catch (err) { console.warn('arm asset', err); this.gripper = this.makeGripper(S.gripper || {}); }
      this.scene.add(this.gripper.root);
      this.envs = S.models.map((m) => ({ m }));
      this.isCar = false;
      // camera: in front of and above the object, looking at it
      const toCam = c.clone().negate(); toCam.sub(n.clone().multiplyScalar(toCam.dot(n))).normalize();
      const R0 = Math.max(1.25, this.gf.H * 12);
      this.cam.up.copy(n);
      // look from the side of the grasp (along the box's long side), so the arm stands to one side and the fingers are seen closing
      this.cam.position.copy(this.gf.base).addScaledVector(toCam, 0.62).addScaledVector(n, 0.4).addScaledVector(b, -0.12);
      this.makeControls(this.gf.base.clone().addScaledVector(n, 0.09));
      this.sun.position.copy(c).addScaledVector(n, 3).addScaledVector(toCam, 1);
    }

    /* Franka Panda on the table behind the object; damped least squares IK on the 7 joints puts the tool point
       at the target with the hand pointing down and the fingers opening along the grasp axis. */
    async makeArm() {
      const A = await loadAsset('robot_arm');
      const kin = A.data.kinematics, gf = this.gf;
      const model = A.gltf.scene.clone(true);
      const joints = kin.links.filter((l) => l.type === 'revolute').map((l) => ({ node: model.getObjectByName(l.glb_node), range: l.range }));
      const hand = model.getObjectByName('hand');
      const fingers = kin.gripper.finger_nodes.map((nm) => model.getObjectByName(nm));
      const tcp = new T.Vector3(...kin.gripper.tcp_from_hand_origin);
      // base on the table, on the far side of the object from the camera, facing it
      const toCam = gf.c.clone().negate(); toCam.sub(gf.n.clone().multiplyScalar(toCam.dot(gf.n))).normalize();
      const dist = this._armDist || 0.45, sideOff = this._armSide || 0.08;
      const basePos = gf.base.clone().addScaledVector(toCam, -dist).addScaledVector(gf.b, sideOff);
      const fx = gf.base.clone().sub(basePos); fx.sub(gf.n.clone().multiplyScalar(fx.dot(gf.n))).normalize(); // arm +x
      const fz = gf.n.clone(), fy = new T.Vector3().crossVectors(fz, fx);
      const root = new T.Group();
      root.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(fx, fy, fz));
      root.position.copy(basePos);
      root.add(model);
      const plate = new T.Mesh(new T.CylinderGeometry(0.12, 0.13, 0.02, 40), new T.MeshStandardMaterial({ color: 0x9aa3ae, roughness: .6 }));
      plate.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(0, 0, 1)); plate.position.z = -0.008;
      root.add(plate);
      model.traverse((o) => { if (o.isMesh) { o.castShadow = true; if (o.material && o.material.metalness > 0.5) { o.material = o.material.clone(); o.material.metalness = 0.3; } } });
      const q = (kin.home_pose && kin.home_pose.length === 7) ? kin.home_pose.slice() : [0, 0, 0, -1.5708, 0, 1.5708, -0.7853];
      const arm = { root, model, joints, hand, fingers, tcp, q, home: q.slice(), maxOpen: kin.gripper.max_opening || 0.08, fl: 0.05, ft: 0.01, isArm: true };
      // a wider parallel gripper on the flange when the object needs more than the Panda hand's 8 cm
      const G = this.S.gripper || {};
      if ((G.max_open_m || 0) > arm.maxOpen + 1e-3) {
        hand.children.slice().forEach((c) => { c.visible = false; });
        hand.traverse((o) => { if (o.isMesh && o.parent === hand) o.visible = false; });
        const fl = G.finger_len_m || 0.06, fw = G.finger_w_m || 0.025, ft = G.finger_t_m || 0.012, open = G.max_open_m;
        const steel = new T.MeshStandardMaterial({ color: 0x2b2f36, roughness: .45, metalness: .3 });
        const body = new T.MeshStandardMaterial({ color: 0xe9ecf0, roughness: .35, metalness: .2 });
        const grp = new T.Group();
        // local frame: fingertips at the origin, +y back toward the flange, fingers open along +-z
        const palmH = 0.07, palmW = open + 2 * ft + 0.03;
        const palm = new T.Mesh(new T.RoundedBoxGeometry(0.075, palmH, palmW, 3, 0.012), body);
        palm.position.y = fl + palmH / 2;
        const coup = new T.Mesh(new T.CylinderGeometry(0.038, 0.04, 0.03, 32), steel);
        coup.position.y = fl + palmH + 0.015;
        grp.add(palm, coup);
        const fingers2 = [-1, 1].map((sgn) => {
          const f = new T.Mesh(new T.RoundedBoxGeometry(fw, fl, ft, 2, 0.003), steel);
          f.position.y = fl / 2;
          grp.add(f);
          return { mesh: f, sgn, wide: true };
        });
        const L = fl + palmH + 0.03;
        grp.rotation.x = -Math.PI / 2; // +y to -z of the hand: tips point along the hand's approach axis
        grp.position.z = L;
        hand.add(grp);
        arm.tcp = new T.Vector3(0, 0, L);
        arm.fingers = fingers2; arm.maxOpen = open; arm.ft = ft; arm.wide = true;
      }
      const setQ = (qq) => { qq.forEach((v, i) => { joints[i].node.rotation.z = v; }); root.updateMatrixWorld(true); };
      arm.setQ = setQ;
      setQ(q);
      return arm;
    }

    /* joint angles for tool heights from high above the object down to the table, solved once (continuation from
       the home pose) and interpolated during the animation. Returns the worst position error in metres. */
    armTable(arm) {
      const gf = this.gf, top = gf.H + 0.3, bot = 0.005, N = 26;
      arm.q = arm.home.slice();
      const table = [];
      let worst = 0;
      for (let i = 0; i <= N; i++) {
        const hh = top + (bot - top) * i / N;
        this.armSolve(arm, hh, 0, i === 0 ? 400 : 120);
        const home = arm.home; arm.home = null;            // refine on the target alone
        this.armSolve(arm, hh, 0, 80);
        arm.home = home;
        const st = this.armState(arm);
        const pc = gf.c.clone().sub(gf.n.clone().multiplyScalar(gf.c.clone().sub(gf.base).dot(gf.n))).addScaledVector(gf.n, hh);
        worst = Math.max(worst, st.p.distanceTo(pc) + 0.05 * (1 + st.z.dot(gf.n)));
        table.push({ h: hh, q: arm.q.slice() });
      }
      arm.table = table;
      return worst;
    }

    /* state of the tool frame: position of the tool point, hand z (approach) and hand y (finger axis) in world */
    armState(arm) {
      const m = arm.hand.matrixWorld;
      const p = arm.tcp.clone().applyMatrix4(m);
      const e = m.elements;
      const z = new T.Vector3(e[8], e[9], e[10]).normalize(), y = new T.Vector3(e[4], e[5], e[6]).normalize();
      return { p, z, y };
    }

    armSolve(arm, h, wob, iters) {
      const gf = this.gf;
      const pc = gf.c.clone().sub(gf.n.clone().multiplyScalar(gf.c.clone().sub(gf.base).dot(gf.n)));
      const pt = pc.addScaledVector(gf.n, h);
      const zt = gf.n.clone().negate();
      let yt = gf.a.clone().applyAxisAngle(gf.n, wob);
      const err = (st) => {
        const yy = st.y.dot(yt) < 0 ? yt.clone().negate() : yt; // either finger order is fine
        const ep = pt.clone().sub(st.p);
        const er = new T.Vector3().crossVectors(st.z, zt).add(new T.Vector3().crossVectors(st.y, yy)).multiplyScalar(0.5 * 0.3);
        return [ep.x, ep.y, ep.z, er.x, er.y, er.z];
      };
      const q = arm.q, n = q.length, eps = 1e-4, lam = 0.02;
      for (let it = 0; it < iters; it++) {
        arm.setQ(q);
        const e0 = err(this.armState(arm));
        if (Math.hypot(...e0) < 2e-4) break;
        const J = [];
        for (let i = 0; i < n; i++) {
          q[i] += eps; arm.setQ(q);
          const e1 = err(this.armState(arm));
          q[i] -= eps;
          J.push(e0.map((v, k) => (v - e1[k]) / eps)); // d(state)/dq, column i
        }
        // dq = J^T (J J^T + lam^2 I)^-1 e
        const A = [...Array(6)].map((_, r) => [...Array(6)].map((__, c) => { let s2 = r === c ? lam * lam : 0; for (let i = 0; i < n; i++) s2 += J[i][r] * J[i][c]; return s2; }));
        const x = solve6(A, e0.slice());
        for (let i = 0; i < n; i++) {
          let d = 0; for (let r = 0; r < 6; r++) d += J[i][r] * x[r];
          if (arm.home) d += 0.03 * (arm.home[i] - q[i]); // stay near a comfortable pose, away from joint limits
          d = Math.max(-0.15, Math.min(0.15, d));
          const rg = arm.joints[i].range;
          q[i] = rg ? Math.max(rg[0], Math.min(rg[1], q[i] + d)) : q[i] + d;
        }
      }
      arm.setQ(q);
    }

    makeGripper(G) {
      const fl = G.finger_len_m || 0.054, fw = G.finger_w_m || 0.02, ft = G.finger_t_m || 0.012;
      const steel = new T.MeshStandardMaterial({ color: 0xe9ecf0, roughness: .35, metalness: .4 });
      const dark = new T.MeshStandardMaterial({ color: 0x2b2f36, roughness: .5, metalness: .2 });
      const root = new T.Group();
      const palm = new T.Mesh(new T.RoundedBoxGeometry(0.2, 0.06, 0.06, 3, 0.012), steel);
      palm.position.y = fl + 0.03;
      const flange = new T.Mesh(new T.CylinderGeometry(0.032, 0.036, 0.03, 32), dark);
      flange.position.y = fl + 0.075;
      const wrist = new T.Mesh(new T.CylinderGeometry(0.045, 0.045, 0.9, 32), steel);
      wrist.position.y = fl + 0.09 + 0.45;
      const fingers = [-1, 1].map((sgn) => {
        const f = new T.Mesh(new T.RoundedBoxGeometry(ft, fl, fw, 2, 0.003), dark);
        f.position.y = fl / 2;
        root.add(f);
        return { mesh: f, sgn };
      });
      root.add(palm, flange, wrist);
      root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      return { root, fingers, fl, fw, ft, maxOpen: G.max_open_m || 0.08 };
    }

    /* gripper pose: fingertip height h above the table at the object, opening w (inner distance between fingers) */
    poseGripper(h, w, wob = 0) {
      const gf = this.gf, gr = this.gripper;
      if (gr.isArm) {
        const T0 = gr.table, hh = Math.max(T0[T0.length - 1].h, Math.min(T0[0].h, h));
        let k = 0; while (k < T0.length - 2 && T0[k + 1].h > hh) k++;
        const a = T0[k], b = T0[k + 1], t = (a.h - hh) / Math.max(1e-6, a.h - b.h);
        const q = a.q.map((v, i) => v + (b.q[i] - v) * t);
        if (wob) q[6] += wob; // the wrist twists while the fingers bump
        gr.setQ(q);
        const d = Math.max(0, Math.min(gr.maxOpen / 2, w / 2));
        if (gr.wide) gr.fingers.forEach((f) => { f.mesh.position.z = f.sgn * (d + gr.ft / 2); });
        else gr.fingers.forEach((f) => { f.position.y = d; });
        return;
      }
      const a = gf.a.clone().applyAxisAngle(gf.n, wob), b = new T.Vector3().crossVectors(gf.n, a);
      gr.root.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(a, gf.n, b.clone().negate()));
      const c = gf.base.clone().add(gf.c.clone().sub(gf.base).sub(gf.n.clone().multiplyScalar(gf.c.clone().sub(gf.base).dot(gf.n))));
      gr.root.position.copy(c).addScaledVector(gf.n, h);
      gr.fingers.forEach((f) => { f.mesh.position.x = f.sgn * (w / 2 + gr.ft / 2); });
    }

    graspFrame(t, A) {
      const gf = this.gf, e = this.cur, m = e.m, gr = this.gripper;
      const est = m.width_m, W = gf.W, open = Math.min(gr.maxOpen, est + 0.01);
      const outcome = open < W ? 'collide' : (est > W + 0.006 ? 'slip' : 'grasp');
      const hTop = gf.H + 0.25, hGrasp = gr.isArm ? Math.max(0.01, gf.gh - 0.02) : Math.max(0.005, gf.gh - gr.fl * 0.5);
      const closeW = Math.max(W, est), lift = 0.1;
      const P = (t0, t1) => ease((t - t0) / (t1 - t0));
      let h, w, wob = 0, objLift = 0, done = false;
      if (outcome === 'collide') {
        const hit = gf.H + 0.002; // fingertips land on top of the object
        h = hTop + (hit - hTop) * P(0, 1.1); w = open;
        if (t > 1.1) { const k = t - 1.1; wob = Math.sin(k * 26) * 0.05 * Math.max(0, 1 - k / 2.2); h = hit + Math.abs(Math.sin(k * 9)) * 0.012 * Math.max(0, 1 - k / 2.2); this.warnG(Math.floor(k * 5) % 2 === 0); }
        if (t > 3.4) done = true;
      } else {
        h = hTop + (hGrasp - hTop) * P(0, 1.1);
        const wc = open + (closeW - open) * P(1.3, 1.9);
        w = t < 1.3 ? open : wc;
        const up = P(2.2, 3.1) * lift;
        h += up;
        if (outcome === 'grasp') objLift = up;
        else if (t > 2.2) { // slips: the object rises a little with friction, then drops back
          const k = t - 2.2; objLift = Math.max(0, Math.sin(Math.min(1, k / 0.35) * Math.PI) * 0.015);
          this.warnG(t > 2.6 && Math.floor(t * 5) % 2 === 0);
        }
        if (t > 3.5) done = true;
      }
      this.poseGripper(h, w, wob);
      this.objGroup.position.copy(gf.n).multiplyScalar(objLift);
      if (done) {
        A.phase = 'done';
        const ok = outcome === 'grasp';
        this.badge.hidden = false;
        this.badge.className = 'rbadge gpill lg ' + (ok ? 'c-green' : 'c-red');
        this.badge.textContent = ok ? 'Grasped' : outcome === 'slip' ? 'Slipped, gripper too wide' : 'Fingers hit the object';
        if (!ok && m.key !== 'mage' && m.key !== 'gt') this.showArrow();
        return false;
      }
      return true;
    }

    warnG(on) {
      const gr = this.gripper;
      if (gr.isArm) {
        if (!gr.warnMats) { gr.warnMats = []; gr.fingers.forEach((f) => (f.mesh || f).traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); gr.warnMats.push([o.material, o.material.color.getHex()]); } })); }
        gr.warnMats.forEach(([m, c]) => m.color.set(on ? 0xe5484d : c));
        return;
      }
      gr.fingers.forEach((f) => f.mesh.material.color.set(on ? 0xe5484d : 0x2b2f36));
    }

    buildDepthBar() {
      this.depthBar.innerHTML = '';
      const keys = ORDER.filter((k) => this.envs.some((e) => e.m.key === k));
      const main = MAIN.filter((k) => keys.includes(k));
      this.seg = h('div', { class: 'seg lg depthseg' }, main.map((k) => h('button', { 'data-k': k, class: k === 'mage' ? 'ours' : '' }, SHORT[k])));
      this.more = null;
      this.depthBar.append(h('span', { class: 'dlabel' }, 'Depth from'), this.seg);
      this.segCtl = M.glass.segmented(this.seg, (b) => this.pick(b.dataset.k));
    }

    buildEnv(m, D, rgb) {
      const S = this.S, K = S.K;
      const cr = S.crop || { u0: 0, v0: 0, u1: 1, v1: 1 };
      const Dc = { w: D.w, h: D.h, d: new Float32Array(D.d) };
      for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) {
        const u = (x + .5) / D.w, v = (y + .5) / D.h;
        if (u < cr.u0 || u > cr.u1 || v < cr.v0 || v > cr.v1) Dc.d[y * D.w + x] = 0;
      }
      const cloud = M.pc3d.buildCloud(Dc, K, rgb);
      const group = new T.Group(); group.add(cloud.points); group.visible = false;
      this.scene.add(group);
      const n = vec(m.floor.n).normalize(), d = m.floor.d;
      const ray = (u, v) => { const dir = new T.Vector3((u - K.cx) / K.fx, (v - K.cy) / K.fy, 1); return dir.multiplyScalar(-d / n.dot(dir)); };
      const path = [S.path.start].concat(S.path.waypoints || [], [S.path.end]).map((p) => ray(p[0], p[1]));
      const seg = []; let L = 0;
      for (let i = 1; i < path.length; i++) { const l = path[i].distanceTo(path[i - 1]); seg.push(l); L += l; }
      const at = (s) => {
        s = Math.max(0, Math.min(L, s));
        let i = 0; while (i < seg.length - 1 && s > seg[i]) { s -= seg[i]; i++; }
        const t = seg[i] ? s / seg[i] : 0;
        return { p: path[i].clone().lerp(path[i + 1], t), i, t };
      };
      const d0 = path[1].clone().sub(path[0]);
      const f = d0.sub(n.clone().multiplyScalar(d0.dot(n))).normalize();
      const x = new T.Vector3().crossVectors(n, f).normalize();
      const R = S.robot, isCar = this.isCar, len = this.len, wid = this.wid, hgt = this.hgt;
      const hmin = R.min_obstacle_h_m != null ? R.min_obstacle_h_m : 0.015;
      const pos = cloud.points.geometry.getAttribute('position').array;
      const obs = [];
      for (let i = 0; i < pos.length; i += 3) {
        const P = new T.Vector3(pos[i], pos[i + 1], pos[i + 2]);
        const ht = n.dot(P) + d;
        if (ht < hmin || ht > hgt + 0.02) continue;
        obs.push([f.dot(P), x.dot(P)]);
      }
      const noise = (S.sim && S.sim.noise_points) != null ? S.sim.noise_points : 6;
      let hit = null;
      for (let s = 0; s <= L; s += 0.01) {
        const c = at(s).p, cf = f.dot(c), cx = x.dot(c);
        let cnt = 0;
        for (let k = 0; k < obs.length; k++) {
          const df = obs[k][0] - cf, dx = obs[k][1] - cx;
          const inside = isCar ? (Math.abs(df) < len / 2 && Math.abs(dx) < wid / 2) : (df * df + dx * dx < (len / 2) ** 2);
          if (inside && ++cnt > noise) break;
        }
        if (cnt > noise) { hit = Math.max(0, s - 0.01); break; }
      }
      // the passage as this model sees it
      if (m.gap_m && S.gap) {
        if (isCar) {
          const end = at(L).p;
          const box = new T.Mesh(new T.PlaneGeometry(wid * 1.08, m.gap_m), new T.MeshBasicMaterial({ color: 0xec4899, transparent: true, opacity: 0.28, depthWrite: false, side: T.DoubleSide }));
          const edges = new T.LineSegments(new T.EdgesGeometry(box.geometry), new T.LineBasicMaterial({ color: 0xec4899 }));
          const g = new T.Group(); g.add(box, edges);
          g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, f, new T.Vector3().crossVectors(x, f)));
          g.position.copy(end).addScaledVector(n, 0.03);
          group.add(g);
        } else {
          const z0 = M.depthAt(D, S.gap.p0[0], S.gap.p0[1]), z1 = M.depthAt(D, S.gap.p1[0], S.gap.p1[1]);
          if (z0 && z1) {
            const A = vec(M.unproject(K, S.gap.p0[0], S.gap.p0[1], z0)), B = vec(M.unproject(K, S.gap.p1[0], S.gap.p1[1], z1));
            const len2 = A.distanceTo(B), r = Math.max(0.004, len2 * 0.012);
            const tube = new T.Mesh(new T.CylinderGeometry(r, r, len2, 12), new T.MeshBasicMaterial({ color: 0xec4899 }));
            tube.position.copy(A).add(B).multiplyScalar(0.5);
            tube.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), B.clone().sub(A).normalize());
            group.add(tube);
            for (const P of [A, B]) { const sp = new T.Mesh(new T.SphereGeometry(r * 2.2, 16, 12), new T.MeshBasicMaterial({ color: 0xec4899 })); sp.position.copy(P); group.add(sp); }
          }
        }
      }
      const env = { m, group, cloud, n, d, f, x, at, L, seg, hit };
      if (isCar) { env._pt = [path, f, x, obs, len, wid, noise]; env._spot = m.gap_m; Object.assign(env, this.parkingTrajectory(path, f, x, obs, len, wid, noise, this.parkOpt({ spotLen: m.gap_m }))); }
      return env;
    }

    /* a raised view behind the start of the path, a little to the open side, looking at the passage */
    frameCamera(gt) {
      const S = this.S, K = S.K, n = gt.n, d = gt.d;
      const g = S.gap;
      const mu = (g.p0[0] + g.p1[0]) / 2, mv = (g.p0[1] + g.p1[1]) / 2;
      const dir = new T.Vector3((mu - K.cx) / K.fx, (mv - K.cy) / K.fy, 1);
      const spot = dir.multiplyScalar(-d / n.dot(dir));
      const start = gt.at(0).p;
      const side = spot.clone().sub(start); side.sub(n.clone().multiplyScalar(side.dot(n)));
      const away = gt.x.clone().multiplyScalar(side.dot(gt.x) > 0 ? -1 : 1);
      const end = gt.at(gt.L).p;
      // frame the whole run: the start, the passage and the end, with the vehicle a small part of the view
      const span = Math.max(start.distanceTo(spot), start.distanceTo(end), this.len * (this.isCar ? 2 : 5));
      const k = this.isCar ? 1 : 1.25;
      this.cam.up.copy(n);
      this.cam.position.copy(start).addScaledVector(gt.f, -span * 0.68 * k).addScaledVector(n, span * 0.5 * k).addScaledVector(away, span * 0.22 * k);
      this.makeControls(start.clone().lerp(this.isCar ? spot : end, this.isCar ? 0.72 : 0.6));
      this.sun.position.copy(spot).addScaledVector(n, 10).addScaledVector(away, 3);
    }

    buildHud() {
      const S = this.S, R = S.robot || {};
      this.hud.innerHTML = '';
      if (this.grasp) {
        this.hudGap = h('span', { class: 'gpill c-slate' });
        this.hud.append(h('span', { class: 'gpill c-pink' }, `${S.object.name}`), this.hudGap,
          h('span', { class: 'gpill c-green' }, `real width ${this.fmtGap(S.object.width_m)}`));
        return;
      }
      const what = this.isCar ? `${PARK.label}, ${this.len.toFixed(2)} m` : `${R.label || 'robot vacuum'}, ${Math.round(this.len * 100)} cm`;
      this.hudGap = h('span', { class: 'gpill c-slate' });
      const gtm = S.models.find((m) => m.key === 'gt');
      this.hud.append(h('span', { class: 'gpill c-pink' }, what), this.hudGap,
        gtm ? h('span', { class: 'gpill c-green' }, `real ${this.isCar ? 'spot' : 'gap'} ${this.fmtGap(gtm.gap_m)}`) : '');
    }

    fmtGap(m) { return m != null && m < 1 ? (m * 100).toFixed(1) + ' cm' : M.fmtLen(m); }

    pick(key) {
      const env = this.envs.find((e) => e.m.key === key);
      if (!env) return;
      this.cur = env;
      const btn = this.seg.querySelector(`:scope > button[data-k="${key}"]`);
      if (btn && !btn.classList.contains('on')) { // programmatic pick (not a click): move the thumb
        this.seg.querySelectorAll(':scope > button').forEach((b) => b.classList.toggle('on', b === btn));
        if (this.segCtl) this.segCtl.sync(false);
      }
      this.seg.querySelectorAll('.pulse').forEach((b) => b.classList.remove('pulse'));
      this.envs.forEach((e) => { if (e.group) e.group.visible = e === env; });
      this.hudGap.textContent = this.grasp ? `${SHORT[key]} thinks ${this.fmtGap(env.m.width_m)}` : `${SHORT[key]} sees ${this.fmtGap(env.m.gap_m)}`;
      this.hudGap.className = 'gpill ' + (key === 'mage' ? 'c-purple' : 'c-slate');
      this.play();
    }

    play() {
      if (!this.cur) return;
      this.arrow.hidden = true;
      this.badge.hidden = true;
      if (this.grasp) { this.warnG(false); this.objGroup.position.set(0, 0, 0); }
      else this.warn(false);
      this._steer = null;
      this.anim = { t0: performance.now(), phase: this.grasp ? 'grasp' : 'drop', s: 0 };
      this.kick();
    }

    /* Parallel parking with real car kinematics (bicycle model) and several moves, like a real driver.
       The rear axle midpoint only moves along the car's heading; the heading turns by curvature x distance; the
       front wheels steer by atan(wheelbase x curvature). After driving up the lane and pulling up alongside the
       car in front, a small beam search alternates reverse and forward moves at full, half or zero lock, each
       driven until just before contact with this model's own reconstruction (10 cm occupancy grid of the points
       between bumper and roof height), until the car sits straight in the spot. If no sequence gets there, the
       best attempt is kept and the car ends up stuck. */
    parkingTrajectory(path, f, x, obs, len, wid, noise, opt) {
      const O = path[0], pE = path[path.length - 1];
      const fO = f.dot(O), xO = x.dot(O);
      const fE = f.dot(pE) - fO, xE = x.dot(pE) - xO;               // target centre of the car in the spot
      const WB = opt.wheelbase || len * 0.62, rOff = opt.rearOff != null ? opt.rearOff : -WB / 2;
      const Rmin = opt.radius || 4.4, RA = 14;
      const sgn = Math.sign(xE) || 1;
      const spotLen = opt.spotLen || len + 1;
      // occupancy grid (counts) of obstacle points around the spot
      const G = 0.1, gF0 = fE - 12, gX0 = xE - 8, nF = 300, nX = 160;
      const grid = new Uint16Array(nF * nX);
      obs.forEach((o) => {
        const i = Math.floor((o[0] - fO - gF0) / G), j = Math.floor((o[1] - xO - gX0) / G);
        if (i >= 0 && i < nF && j >= 0 && j < nX) grid[i * nX + j]++;
      });
      const occ = (F, X) => { const i = Math.floor((F - gF0) / G), j = Math.floor((X - gX0) / G); return i >= 0 && i < nF && j >= 0 && j < nX && grid[i * nX + j] >= 3; };
      // footprint perimeter samples (car frame: lf along heading, ll to the left)
      // a real driver keeps about 10 cm from other cars: the checked footprint is the car plus that margin
      const mg = opt.margin != null ? opt.margin : 0.1, cl = len + 2 * mg, cw = wid + 2 * mg;
      const per = [];
      for (let a = -cl / 2; a <= cl / 2 + 1e-9; a += cl / Math.ceil(cl / 0.08)) per.push([a, -cw / 2], [a, cw / 2]);
      for (let b = -cw / 2; b <= cw / 2 + 1e-9; b += cw / Math.ceil(cw / 0.08)) per.push([-cl / 2, b], [cl / 2, b]);
      const center = (st) => [st.F - rOff * Math.cos(st.th), st.X - rOff * Math.sin(st.th)]; // rOff < 0: rear axle behind centre
      const hits = (st) => {
        const [cF, cX] = center(st), c = Math.cos(st.th), sn = Math.sin(st.th);
        for (const [lf, ll] of per) if (occ(cF + lf * c - ll * sn, cX + lf * sn + ll * c)) return true;
        return false;
      };
      // drive from st with curvature k in direction dir for up to maxLen; stop before contact
      const drive = (st, dir, k, maxLen, rec) => {
        let F = st.F, X = st.X, th = st.th, d = 0; const ds = 0.04;
        while (d < maxLen - 1e-9) {
          const nFv = F + dir * ds * Math.cos(th), nXv = X + dir * ds * Math.sin(th), nth = th + dir * k * ds;
          if (rec !== false && hits({ F: nFv, X: nXv, th: nth })) break;
          F = nFv; X = nXv; th = nth; d += ds;
          if (rec) rec.push({ F, X, th });
        }
        return { st: { F, X, th }, d };
      };
      const cost = (st) => { const [cF, cX] = center(st); return Math.abs(cX - xE) * 2.2 + Math.abs(th0(st.th)) * 3 + Math.max(0, Math.abs(cF - fE) - 0.25) * 0.8; };
      const th0 = (t) => Math.atan2(Math.sin(t), Math.cos(t));
      const done = (st) => { const [cF, cX] = center(st); return Math.abs(cX - xE) < 0.14 && Math.abs(th0(st.th)) < 0.06 && Math.abs(cF - fE) < 0.45; };

      // approach (not searched): straight, lane change toward the curb, straight to the pull-up point
      const X1 = xE - sgn * (wid + (opt.side_gap != null ? opt.side_gap : 0.55));
      const F1 = fE + spotLen / 2 + len / 2 - 0.35;                 // our rear bumper level with the front car's rear bumper
      const DA = Math.abs(X1), phiA = Math.acos(Math.max(-1, 1 - DA / (2 * RA))), LA = 2 * RA * Math.sin(phiA);
      const segs = [];
      let st = { F: rOff, X: 0, th: 0 };
      const pushSeg = (dir, k, L) => { if (L <= 1e-6) return; const rec = [st]; const r = drive(st, dir, k, L, false); segs.push({ dir, k, from: st, L: r.d }); st = r.st; };
      pushSeg(1, 0, Math.max(0.2, F1 - LA - center(st)[0] - 0.6));
      pushSeg(1, sgn / RA, RA * phiA);
      pushSeg(1, -sgn / RA, RA * phiA);
      const cNow = center(st)[0];
      pushSeg(1, 0, Math.max(0.05, F1 - cNow));
      const approachEnd = segs.length;

      // beam search over manoeuvre moves
      const K = [1, 0.5, 0, -0.5, -1].map((v) => v / Rmin);
      const LENS = [0.35, 0.8, 1.4, 2.2, 3.4];
      let beam = [{ st, moves: [], c: cost(st), last: 1, gears: 0 }], best = beam[0], win = null;
      for (let depth = 0; depth < 11 && !win; depth++) {
        const next = [];
        for (const b of beam) {
          for (const dir of (depth === 0 ? [-1] : [-1, 1])) {
            for (const k of K) {
              const prevK = b.moves.length ? b.moves[b.moves.length - 1].k : null;
              if (dir === b.last && depth > 0 && k === prevK) continue;   // same gear: only a change of steering
              const rec = [];
              drive(b.st, dir, k, LENS[LENS.length - 1], rec);
              let lastIdx = -1;
              for (const Lc of LENS) {
                const idx = Math.min(rec.length - 1, Math.round(Lc / 0.04) - 1);
                if (idx < 2 || idx === lastIdx) continue;
                lastIdx = idx;
                const s2 = rec[idx];
                const gears = b.gears + (dir !== b.last || depth === 0 ? 1 : 0);
                const cand = { st: s2, moves: b.moves.concat([{ dir, k, L: (idx + 1) * 0.04 }]), c: cost(s2) + 0.12 * gears + 0.02 * (b.moves.length + 1), last: dir, gears };
                if (done(s2) && gears <= 5) { if (!win || cand.gears < win.gears || (cand.gears === win.gears && cand.c < win.c)) win = cand; }
                next.push(cand);
                if (cand.c < best.c) best = cand;
              }
            }
          }
        }
        // keep the 36 best distinct states
        next.sort((a, b) => a.c - b.c);
        const seen = new Set(); beam = [];
        for (const c of next) {
          const key = [Math.round(c.st.F / 0.08), Math.round(c.st.X / 0.08), Math.round(c.st.th / 0.03), c.last].join(',');
          if (seen.has(key)) continue; seen.add(key); beam.push(c);
          if (beam.length >= 60) break;
        }
        if (!beam.length) break;
      }
      const plan = win || best;
      plan.moves.forEach((m) => pushSeg(m.dir, m.k, m.L));
      if (win) { // finish: centre in the spot with a short straight
        const cF = center(st)[0], d = fE - cF;
        if (Math.abs(d) > 0.05) pushSeg(Math.sign(d) * Math.cos(st.th) >= 0 ? 1 : -1, 0, Math.abs(d));
      }
      // sample the motion: centre, heading, rear/front rolled distance, steering, for the animation
      const q = [], bounds = [];
      let sAbs = 0, sr = 0, sf = 0;
      segs.forEach((g, gi) => {
        const steer = Math.atan(WB * g.k);
        bounds.push({ s: sAbs, steer, dir: g.dir, approach: gi < approachEnd });
        const n = Math.max(1, Math.ceil(g.L / 0.04)), ds = g.L / n;
        let F = g.from.F, X = g.from.X, th = g.from.th;
        for (let i = 0; i <= n; i++) {
          if (i > 0) { F += g.dir * ds * Math.cos(th); X += g.dir * ds * Math.sin(th); th += g.dir * g.k * ds; sAbs += ds; sr += g.dir * ds; sf += g.dir * ds / Math.cos(steer); }
          const [cF, cX] = center({ F, X, th });
          q.push({ F: cF, X: cX, yaw: th, sd: sr, sdf: sf, s: sAbs, steer, dir: g.dir });
        }
      });
      const world = (p) => O.clone().addScaledVector(f, p.F).addScaledVector(x, p.X);
      const tgtRear = { F: fE + rOff, X: xE, th: 0 };
      const dbg = { targetHit: hits(tgtRear), best: center(plan.st).map((v) => +v.toFixed(2)).concat([+(plan.st.th * 57.3).toFixed(0)]), target: [+fE.toFixed(2), +xE.toFixed(2)], pull: center(segs[approachEnd - 1] ? st : st).map((v) => +v.toFixed(2)), occN: grid.reduce((a, v) => a + (v >= 3), 0) };
      return { dbg, traj: q, trajL: sAbs, trajHitS: win ? null : sAbs, trajSwitchS: bounds[approachEnd] ? bounds[approachEnd].s : sAbs, trajBounds: bounds, trajWorld: world, parked: !!win, moves: plan.gears || 0 };
    }

    parkOpt(extra) {
      const u = (this.vehicle && this.vehicle.userData) || {};
      const o = Object.assign({}, PARK, extra || {});
      if (u.wheelbase) { o.wheelbase = u.wheelbase; o.rearOff = u.rearZ; }
      return o;
    }

    trajAt(e, s) {
      const q = e.traj;
      let lo = 0, hi = q.length - 1;
      s = Math.max(0, Math.min(e.trajL, s));
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (q[mid].s <= s) lo = mid; else hi = mid; }
      const a = q[lo], b = q[hi], t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
      const L = (u, v) => u + (v - u) * t;
      return { F: L(a.F, b.F), X: L(a.X, b.X), yaw: L(a.yaw, b.yaw), sd: L(a.sd, b.sd), sdf: L(a.sdf != null ? a.sdf : a.sd, b.sdf != null ? b.sdf : b.sd), steer: L(a.steer, b.steer) };
    }

    place(s, lift = 0, yaw = 0, along = 0) {
      const e = this.cur;
      if (this.isCar && e.traj) {
        const p = this.trajAt(e, s);
        if (this._steer != null) p.steer = this._steer;
        if (along) { p.F += along * Math.cos(p.yaw); p.X += along * Math.sin(p.yaw); p.sd += along; p.sdf += along; }
        const f = e.f.clone().applyAxisAngle(e.n, p.yaw + yaw), x = new T.Vector3().crossVectors(e.n, f).normalize();
        this.vehicle.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, e.n, f));
        this.vehicle.position.copy(e.trajWorld(p)).addScaledVector(e.n, lift);
        const W = this.vehicle.userData.wheels;
        if (W) {
          const r0 = this.vehicle.userData.wheelR || 0.33;
          W.forEach((w) => {
            const spin = (w.front ? p.sdf : p.sd) / r0;           // each axle rolls by the distance it travels
            if (w.axleL) { w.spin.quaternion.setFromAxisAngle(w.axleL, spin); if (w.front) w.steer.quaternion.setFromAxisAngle(w.upL, p.steer); }
            else { w.spin.rotation.x = spin; if (w.front) w.steer.rotation.y = p.steer; }
          });
        }
        return;
      }
      const a = e.at(s);
      let y = yaw;
      if (this.isCar && a.i >= 1 && e.seg.length > 1) y += -0.22 * Math.sin(Math.PI * Math.min(1, a.t)); // steering into the spot
      const f = e.f.clone().applyAxisAngle(e.n, y), x = new T.Vector3().crossVectors(e.n, f).normalize();
      this.vehicle.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, e.n, f));
      this.vehicle.position.copy(a.p).addScaledVector(e.n, lift);
      const W = this.vehicle.userData.wheels;
      if (W) {
        const spin = s / (this.vehicle.userData.wheelR || 0.33);
        const steer = (this.isCar && a.i >= 1 && e.seg.length > 1) ? -0.45 * Math.cos(Math.PI * Math.min(1, a.t)) : 0;
        W.forEach((w) => { w.spin.rotation.x = spin; if (w.front) w.steer.rotation.y = steer; });
      }
    }

    warn(on) {
      const u = this.vehicle.userData;
      if (u.emissive) { u.warn.forEach((m) => { m.material.emissive.set(on ? 0xff2020 : 0x000000); m.material.emissiveIntensity = on ? 3 : 0; }); return; }
      u.warn.forEach((m) => m.material.color.set(on ? u.on : u.off));
    }

    showBadge(ok) {
      this.badge.hidden = false;
      this.badge.className = 'rbadge gpill lg ' + (ok ? 'c-green' : 'c-red');
      this.badge.textContent = ok ? (this.isCar ? 'Parked' : 'Made it through') : (this.isCar ? 'Does not fit' : 'Stuck');
    }

    showArrow() {
      const btn = this.seg.querySelector('button[data-k="mage"]');
      if (!btn) return;
      btn.classList.remove('pulse'); void btn.offsetWidth; btn.classList.add('pulse');
      return;
      const host = this.root.querySelector('.arrowhost');
      const r = btn.getBoundingClientRect(), R0 = this.root.getBoundingClientRect();
      // the arrow head sits at (12, 14) in its 120 x 90 box: put it just under the MAGE tab
      this.arrow.style.left = (r.left - R0.left + r.width * 0.5 - 12) + 'px';
      this.arrow.style.top = (r.bottom - R0.top - 8) + 'px';
      this.arrow.hidden = false;
      host.append(this.arrow);
    }

    resize() {
      const w = this.view.clientWidth;
      if (!w) return;
      const hh = Math.round(w < 640 ? w * 0.95 : Math.min(w * 0.5, Math.max(320, window.innerHeight * 0.6)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, hh, false);
      this.canvas.style.height = hh + 'px';
      this.cam.aspect = w / hh; this.cam.updateProjectionMatrix();
      this.ph = hh * dpr;
      if (!this.arrow.hidden) this.showArrow();
      this.kick();
    }

    kick() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.frame(); }); }

    frame() {
      const now = performance.now();
      let busy = false;
      const A = this.anim, e = this.cur;
      if (A && e) {
        busy = true;
        const t = (now - A.t0) / 1000;
        const dropH = this.isCar ? 3 : 0.9;
        const speed = this.isCar ? 2.0 : 0.45; // m/s
        if (A.phase === 'grasp') {
          busy = this.gripper && this.gf ? this.graspFrame(t, A) : true;
        } else if (A.phase === 'drop') {
          const k = Math.min(1, t / 0.55);
          const fall = 1 - k * k;
          const settle = t > 0.55 && t < 0.85 ? Math.sin((t - 0.55) / 0.3 * Math.PI) * dropH * 0.06 : 0;
          this.place(0, dropH * fall + settle);
          if (t > 0.95) { A.phase = 'drive'; A.t0 = now; A.last = now; }
        } else if (A.phase === 'drive' && this.isCar && e.traj) {
          if (!A.tl) { // build the timeline once: segments, gear-change stops with the wheels turning in place
            const B = e.trajBounds, tl = []; let t0 = 0;
            for (let i = 0; i < B.length; i++) {
              const s0 = B[i].s, s1 = i + 1 < B.length ? B[i + 1].s : e.trajL;
              const L2 = s1 - s0; if (L2 < 1e-4) continue;
              const prev = tl.length ? tl[tl.length - 1] : null;
              const gear = !prev || prev.dir !== B[i].dir;
              if (prev && gear) { tl.push({ pause: true, t0, t1: t0 + 0.38, s: s0, from: prev.steer, to: B[i].steer }); t0 += 0.38; }
              const v = B[i].approach ? 3.4 : 1.6;
              const dur = L2 / v + (gear ? 0.25 : 0);
              const nextGear = i + 1 >= B.length || B[i + 1].dir !== B[i].dir;
              tl.push({ t0, t1: t0 + dur, s0, s1, dir: B[i].dir, steer: B[i].steer, from: prev && !gear ? prev.steer : B[i].steer, easeIn: gear, easeOut: nextGear });
              t0 += dur;
            }
            A.tl = tl; A.T = t0; A.tStart = now;
          }
          const tt = (now - A.tStart) / 1000;
          const seg = A.tl.find((g) => tt < g.t1) || A.tl[A.tl.length - 1];
          if (seg.pause) {
            const u = ease((tt - seg.t0) / (seg.t1 - seg.t0));
            this._steer = seg.from + (seg.to - seg.from) * u;            // turn the wheel while stopped
            this.place(seg.s);
          } else {
            let u = Math.max(0, Math.min(1, (tt - seg.t0) / (seg.t1 - seg.t0)));
            // accelerate out of a stop and brake into the next one
            if (seg.easeIn && seg.easeOut) u = ease(u);
            else if (seg.easeIn) u = 1 - Math.cos(u * Math.PI / 2);
            else if (seg.easeOut) u = Math.sin(u * Math.PI / 2);
            const ks = Math.min(1, (tt - seg.t0) / 0.2);
            this._steer = seg.from + (seg.steer - seg.from) * ks;        // counter-steer while rolling
            this.place(seg.s0 + (seg.s1 - seg.s0) * u);
          }
          if (tt >= A.T) {
            this._steer = null;
            this.place(e.trajL);
            if (e.trajHitS != null) { A.phase = 'struggle'; A.t0 = now; }
            else { A.phase = 'done'; this.showBadge(true); }
          }
        } else if (A.phase === 'drive') {
          const stop = e.hit != null ? e.hit : e.L;
          const dt = Math.min(0.2, (now - A.last) / 1000); A.last = now;
          const slow = Math.max(0.3, Math.min(1, (stop - A.s) / (this.isCar ? 2.5 : 0.5)));
          A.s = Math.min(stop, A.s + speed * slow * dt);
          this.place(A.s);
          if (A.s >= stop - 1e-4) {
            if (e.hit != null) { A.phase = 'struggle'; A.t0 = now; }
            else { A.phase = 'done'; this.showBadge(true); }
          }
        } else if (A.phase === 'struggle') {
          // back off and try again three times, more frantic each time, then give up with the warning lights on
          const cyc = 0.9, k = Math.floor(t / cyc), u = (t % cyc) / cyc;
          const back = (this.isCar ? 0.45 : 0.08) * (k < 3 ? (u < 0.45 ? ease(u / 0.45) : 1 - ease((u - 0.45) / 0.55)) : 0.15);
          const wob = k < 3 ? Math.sin(t * (18 + k * 6)) * (0.02 + k * 0.02) : Math.sin(t * 30) * 0.015 * Math.max(0, 1 - (t - 2.7) * 2);
          if (this.isCar && e.traj) { const d = (k < 3 ? Math.sin(u * Math.PI * 2) * 0.07 : 0); this.place(e.trajL, 0, 0, d); }
          else this.place(Math.max(0, e.hit - back), 0, wob);
          this.warn(Math.floor(t * 5) % 2 === 0);
          if (t > 3.2) {
            A.phase = 'done'; this.warn(true); this.showBadge(false);
            if (e.m.key !== 'mage' && e.m.key !== 'gt') this.showArrow();
          }
        } else busy = false;
      }
      this.controls.update();
      const ps = this.ph / (2 * Math.tan(this.cam.fov * Math.PI / 360));
      if (this.grasp && this.sceneCloud && this.objCloud) { this.sceneCloud.points.material.uniforms.projScale.value = ps; this.objCloud.points.material.uniforms.projScale.value = ps; }
      else if (e && e.cloud) e.cloud.points.material.uniforms.projScale.value = ps;
      this.renderer.render(this.scene, this.cam);
      if (busy) this.kick();
    }
  }

  function boot() {
    const root = document.getElementById('robot-app');
    if (root) M.whenVisible(root, () => init(root));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
