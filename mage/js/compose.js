/* Compose at true scale. A photo with metric depth is the backdrop: its depth goes into the depth buffer, so glTF
   objects placed on its support surfaces are occluded by the real scene. World coordinates = the photo's camera
   frame (OpenCV: x right, y down, z forward, metres). Data: data/compose/{index,scenes/*,models/*,cutouts/*}.js */
(function () {
  'use strict';
  const M = window.MAGE;
  const T = window.THREE;
  const { h } = M.ui;
  const NEAR = 0.05, FAR = 2000;
  const BASE = 'data/compose/';

  function init(root) {
    if (!T) { M.ui.fail(root, new Error('three.js missing')); return; }
    M.load('compose/index', BASE + 'index.js').then((idx) => new App(root, idx)).catch((e) => M.ui.fail(root, e));
  }

  /* projection from normalized intrinsics, for a camera at the origin looking along +z with y down */
  function projection(K) {
    const m = new T.Matrix4();
    const a = -(FAR + NEAR) / (FAR - NEAR), b = -2 * FAR * NEAR / (FAR - NEAR);
    m.set(2 * K.fx, 0, 1 - 2 * K.cx, 0,
      0, 2 * K.fy, 2 * K.cy - 1, 0,
      0, 0, a, b,
      0, 0, -1, 0);
    return { m, a, b };
  }

  const vec = (a) => new T.Vector3(a[0], a[1], a[2]);
  const path = (f) => (/^data\//.test(f) ? f : BASE + f);

  class App {
    constructor(root, idx) {
      this.root = root; this.idx = idx; M._compose = this;
      this.objects = []; this.selected = null; this.armed = null; this.surfMats = [];
      this.cache = new Map();
      root.innerHTML = '';
      this.pick = h('div', { class: 'scene-pick strip' });
      this.view = h('div', { class: 'view' });
      this.canvas = h('canvas');
      this.labels = h('div', { class: 'olabels' });
      this.status = h('div', { class: 'status lg' }, 'Loading');
      this.toolbar = h('div', { class: 'toolbar' },
        h('button', { class: 'lg', onclick: () => this.rotateSel(Math.PI / 8), title: 'Rotate (R)' }, 'Rotate'),
        h('button', { class: 'lg', onclick: () => this.removeSel(), title: 'Remove (Delete)' }, 'Remove'),
        h('button', { class: 'lg', onclick: () => this.clearAll() }, 'Clear'));
      this.mode = '2d';
      this.modeSeg = h('div', { class: 'seg lg small modeseg' }, h('button', { class: 'on', 'data-m': '2d' }, 'Photo'), h('button', { 'data-m': '3d' }, '3D'));
      this.tip = h('span', { class: 'gpill lg c-slate tip', hidden: true });
      this.view.append(this.canvas, this.labels, this.toolbar, this.modeSeg, this.tip, this.status);
      this.shelfL = h('div', { class: 'shelf left' });
      this.shelfR = h('div', { class: 'shelf right' });
      this.shelf = h('div', { class: 'shelves' }, this.shelfL, this.shelfR); // for queries over all items
      const pl = h('button', { class: 'strip-arrow lg l', title: 'Scroll left', onclick: () => this.pick.scrollBy({ left: -this.pick.clientWidth * 0.8, behavior: 'smooth' }) }, '\u2039');
      const pr = h('button', { class: 'strip-arrow lg r', title: 'Scroll right', onclick: () => this.pick.scrollBy({ left: this.pick.clientWidth * 0.8, behavior: 'smooth' }) }, '\u203a');
      this.pickWrap = h('div', { class: 'strip-wrap' }, pl, this.pick, pr);
      const upd = () => { const s2 = this.pick; this.pickWrap.classList.toggle('at-start', s2.scrollLeft < 12); this.pickWrap.classList.toggle('at-end', s2.scrollLeft + s2.clientWidth > s2.scrollWidth - 12); };
      this.pick.addEventListener('scroll', upd, { passive: true }); requestAnimationFrame(upd);
      root.append(this.pickWrap, h('div', { class: 'app three' }, this.shelfL, this.view, this.shelfR));
      this.buildPicker(); this.buildShelf(); this.setupGL(); this.bind();
      M.glass.segmented(this.modeSeg, (b) => this.setMode(b.dataset.m));
      if (idx.scenes.length) this.setScene(idx.scenes[0].id);
    }

    /* ---------- UI ---------- */
    buildPicker() {
      this.idx.scenes.forEach((s) => {
        const b = h('button', { class: 'thumb', onclick: () => this.setScene(s.id) }, h('img', { src: s.thumb, alt: s.title, draggable: 'false' }), h('span', { class: 'tl' }, h('span', { class: 'gpill sm c-slate' }, s.title)));
        b.dataset.id = s.id;
        this.pick.append(b);
      });
    }

    buildShelf() {
      const sec = (host, title, sub, items, kind) => {
        if (!items || !items.length) return;
        const grid = h('div', { class: 'items' });
        items.forEach((it) => {
          const b = h('button', { class: 'item', draggable: 'true', title: it.title },
            h('img', { src: it.thumb, alt: it.title, draggable: 'false' }),
            h('div', { class: 't' }, it.title),
            h('div', { class: 's' }, M.fmtLen(it.est_height_m || it.height_m)));
          b.addEventListener('click', () => this.arm(kind, it, b));
          b.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', kind + '|' + it.id); this.arm(kind, it, b); });
          grid.append(b);
        });
        host.append(h('h4', null, title, h('span', { class: 'sub' }, sub)), grid);
      };
      sec(this.shelfL, '3D models', 'sized by MAGE from one photo', this.idx.models, 'model');
      sec(this.shelfR, 'From other photos', 'cut out with their metric depth', this.idx.cutouts, 'cutout');
    }

    arm(kind, it, btn) {
      this.root.querySelectorAll('.shelf .item').forEach((x) => x.classList.toggle('armed', x === btn && !(this.armed && this.armed.it === it)));
      this.armed = (this.armed && this.armed.it === it) ? null : { kind, it };
      this.bgMat.uniforms.hilite.value = this.armed ? 1 : 0;
      this.makeGhost();
      this.draw();
      this.say(this.armed ? `Click the floor or a table to place the ${it.title.toLowerCase()}` : null);
    }

    disarm() {
      this.armed = null;
      this.root.querySelectorAll('.shelf .item').forEach((x) => x.classList.remove('armed'));
      this.bgMat.uniforms.hilite.value = 0;
      this.makeGhost();
      this.tip.hidden = true;
      this.draw();
    }

    /* translucent preview of the armed object that follows the pointer on valid surfaces */
    async makeGhost() {
      if (this.ghost) { this.scene.remove(this.ghost.root); this.ghost = null; }
      const a = this.armed;
      if (!a) return;
      const { data, gltf } = await this.getAsset(a.kind, a.it);
      if (this.armed !== a) return;
      const model = gltf.scene.clone(true);
      model.traverse((o) => {
        if (!o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const out = mats.map((m0) => { const m = m0.clone(); m.transparent = true; m.opacity = 0.55; m.depthWrite = false; return m; });
        o.material = Array.isArray(o.material) ? out : out[0];
      });
      model.scale.setScalar(a.kind === 'model' ? (data.mage_factor || 1) : 1);
      const root = new T.Group(); root.add(model); root.visible = false;
      this.scene.add(root);
      this.ghost = { root, model, kind: a.kind, data, yaw: 0, lift: 0, surf: 0, pos: new T.Vector3() };
    }

    setMode(m) {
      if (m === this.mode) return;
      this.mode = m;
      this.ctl3.enabled = m === '3d';
      this.view.classList.toggle('is3d', m === '3d');
      if (m === '3d' && this.S && !this.homed) { this.home3d(); this.homed = true; }
      this.draw();
    }

    home3d() {
      const z = this.cloud ? this.cloud.median : 3;
      const yaw = 0.5, el = 0.35, Rr = z * 1.1;
      this.cam3.position.set(-Math.sin(yaw) * Rr * Math.cos(el), -Math.sin(el) * Rr, z - Math.cos(yaw) * Rr * Math.cos(el));
      this.ctl3.target.set(0, 0, z);
      this.ctl3.update();
    }

    say(msg) {
      const def = this.objects.length ? 'Drag to move. Rotate with R, remove with Delete.' : 'Pick an object, then click a surface.';
      this.status.textContent = msg || def;
    }

    /* ---------- GL ---------- */
    setupGL() {
      const r = this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, stencil: true, preserveDrawingBuffer: false });
      r.autoClear = false;
      r.outputColorSpace = T.SRGBColorSpace;
      r.shadowMap.enabled = true;
      r.shadowMap.type = T.PCFSoftShadowMap;
      this.cam = new T.PerspectiveCamera();
      this.cam.position.set(0, 0, 0); this.cam.up.set(0, -1, 0); this.cam.lookAt(0, 0, 1);
      this.cam.updateMatrixWorld(true);
      this.scene = new T.Scene();
      this.hemi = new T.HemisphereLight(0xffffff, 0x8a8f99, 1.35);
      this.sun = new T.DirectionalLight(0xffffff, 2.2);
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048, 2048);
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.02;
      this.sun.shadow.radius = 9;
      this.sun.shadow.blurSamples = 16;
      this.scene.add(this.hemi, this.sun, this.sun.target);

      // backdrop pass
      this.bgScene = new T.Scene();
      this.bgCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.bgMat = new T.ShaderMaterial({
        uniforms: { photo: { value: null }, depth: { value: null }, mask: { value: null }, hilite: { value: 0 }, hover: { value: 0 }, pa: { value: 0 }, pb: { value: 0 }, res: { value: new T.Vector2(1, 1) } },
        vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `
          uniform sampler2D photo; uniform sampler2D depth; uniform sampler2D mask; uniform float hilite; uniform float hover;
          uniform float pa; uniform float pb; uniform vec2 res;
          void main(){
            vec2 uv = gl_FragCoord.xy / res; vec2 t = vec2(uv.x, 1.0 - uv.y);
            vec3 col = texture2D(photo, t).rgb;
            if (hilite > 0.5) { // where objects can go: the support surfaces, the one under the pointer stronger
              float lab = floor(texture2D(mask, t).r * 255.0 + 0.5);
              if (lab > 0.5) col = mix(col, vec3(0.93, 0.29, 0.6), abs(lab - hover) < 0.5 ? 0.42 : 0.2);
            }
            gl_FragColor = vec4(col, 1.0);
            float z = texture2D(depth, t).r;
            if (z <= 0.0) { gl_FragDepth = 1.0; }
            else { float ndc = (pa * (-z) + pb) / z; gl_FragDepth = clamp(ndc * 0.5 + 0.5, 0.0, 1.0); }
          }`,
        depthTest: false, depthWrite: true,
      });
      this.bgMesh = new T.Mesh(new T.PlaneGeometry(2, 2), this.bgMat);
      this.bgScene.add(this.bgMesh);
      this.loader = new T.GLTFLoader();
      if (T.MeshoptDecoder) this.loader.setMeshoptDecoder(T.MeshoptDecoder);
      this.ray = new T.Raycaster();
      this.cam3 = new T.PerspectiveCamera(50, 16 / 9, 0.02, 500);
      this.cam3.up.set(0, -1, 0);
      this.ctl3 = new T.OrbitControls(this.cam3, this.canvas);
      this.ctl3.enabled = false; this.ctl3.enableDamping = true; this.ctl3.dampingFactor = 0.12;
      this.ctl3.addEventListener('change', () => this.draw());
      if ('ResizeObserver' in window) new ResizeObserver(() => this.resize()).observe(this.view);
    }

    resize() {
      if (!this.S) return;
      const w = this.view.clientWidth;
      const hgt = Math.round(w * this.S.H / this.S.W);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, hgt, false);
      this.canvas.style.height = hgt + 'px';
      this.cam3.aspect = w / hgt; this.cam3.updateProjectionMatrix();
      [this.shelfL, this.shelfR].forEach((x) => { x.style.maxHeight = Math.max(360, hgt) + 'px'; });
      this.bgMat.uniforms.res.value.set(w * dpr, hgt * dpr);
      if (!this.resVec) this.resVec = new T.Vector2(1, 1);
      this.resVec.set(w * dpr, hgt * dpr);
      this.draw();
    }

    async setScene(id) {
      this.pick.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.id === id); b.classList.toggle('pinked', b.dataset.id === id); });
      const my = (this.sceneToken = (this.sceneToken || 0) + 1);
      if (!this.view.querySelector('.loading-ov')) this.view.append(M.ui.spinner('Loading scene'));
      try { await this.loadScene(id, my); this.draw(); await M.frames(3); } finally {
        if (my === this.sceneToken) { const ov = this.view.querySelector('.loading-ov'); if (ov) ov.remove(); }
      }
    }

    async loadScene(id, my) {
      const meta = this.idx.scenes.find((s) => s.id === id);
      this.say('Loading scene');
      const S = await M.load('compose/scene/' + id, path(meta.file));
      const D = await M.decodeDepth(S.depth);
      const mapBytes = S.surface_map ? await M.decodeBytes(S.surface_map.b64) : new Uint8Array(D.w * D.h);
      const photo = await M.loadImage(S.image);
      if (my !== this.sceneToken) return; // a newer scene was picked meanwhile
      this.clearAll(true);
      this.S = S; this.D = D;
      this.smap = { w: S.surface_map ? S.surface_map.w : D.w, h: S.surface_map ? S.surface_map.h : D.h, a: mapBytes };
      const P = projection(S.K);
      this.cam.projectionMatrix.copy(P.m); this.cam.projectionMatrixInverse.copy(P.m).invert();
      this.bgMat.uniforms.pa.value = P.a; this.bgMat.uniforms.pb.value = P.b;
      const ptex = new T.Texture(photo); ptex.flipY = false; ptex.colorSpace = T.NoColorSpace; ptex.minFilter = T.LinearFilter; ptex.generateMipmaps = false; ptex.needsUpdate = true;
      const dtex = new T.DataTexture(D.d, D.w, D.h, T.RedFormat, T.FloatType); dtex.minFilter = dtex.magFilter = T.NearestFilter; dtex.needsUpdate = true;
      if (this.bgMat.uniforms.photo.value) this.bgMat.uniforms.photo.value.dispose();
      if (this.bgMat.uniforms.depth.value) this.bgMat.uniforms.depth.value.dispose();
      this.bgMat.uniforms.photo.value = ptex; this.bgMat.uniforms.depth.value = dtex;
      // mask texture of surfaces
      if (this.maskTex) this.maskTex.dispose();
      this.maskTex = new T.DataTexture(this.smap.a, this.smap.w, this.smap.h, T.RedFormat, T.UnsignedByteType);
      this.maskTex.minFilter = this.maskTex.magFilter = T.NearestFilter; this.maskTex.needsUpdate = true;
      (this.maskUniforms || []).forEach((u) => { u.maskTex.value = this.maskTex; });
      this.bgMat.uniforms.mask.value = this.maskTex;
      this.buildSurfaces();
      this.setupLight();
      // 3D view: the scene as metric points, plus a pink copy of the surface points shown while placing
      const rgb = await M.pc3d.sampleRGB(S.image, D.w, D.h);
      if (this.cloud) { this.scene.remove(this.cloud.points); this.cloud.points.geometry.dispose(); }
      if (this.hcloud) { this.scene.remove(this.hcloud.points); this.hcloud.points.geometry.dispose(); }
      this.cloud = M.pc3d.buildCloud(D, S.K, rgb);
      const Dh = { w: D.w, h: D.h, d: new Float32Array(D.d.length) }, rgbH = new Uint8ClampedArray(rgb.length);
      for (let i = 0; i < D.d.length; i++) {
        const y = Math.floor(i / D.w * this.smap.h / D.h), x = Math.floor((i % D.w) * this.smap.w / D.w);
        if (this.smap.a[y * this.smap.w + x]) {
          Dh.d[i] = D.d[i] * 0.999;
          rgbH[i * 4] = rgb[i * 4] * .5 + 237 * .5; rgbH[i * 4 + 1] = rgb[i * 4 + 1] * .5 + 74 * .5; rgbH[i * 4 + 2] = rgb[i * 4 + 2] * .5 + 153 * .5;
        }
      }
      this.hcloud = M.pc3d.buildCloud(Dh, S.K, rgbH);
      this.cloud.points.visible = this.hcloud.points.visible = false;
      this.scene.add(this.cloud.points, this.hcloud.points);
      this.cam3.fov = 2 * Math.atan(0.5 / S.K.fy) * 180 / Math.PI + 8;
      this.homed = false;
      if (this.mode === '3d') { this.home3d(); this.homed = true; }
      this.resize();
      this.say();
      if (!this.objects.length && this.idx.models && this.idx.models.length) await this.autoPopulate();
      // let the drop animations finish under the overlay so nothing pops in
      this.objects.forEach((o) => { o.drop = null; o.lift = 0; this.pose(o); });
      this.draw();
    }

    /* shadow catchers: one big quad per support plane, drawn only on that plane's pixels */
    buildSurfaces() {
      if (this.surfGroup) { this.scene.remove(this.surfGroup); this.surfGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); }
      this.surfGroup = new T.Group(); this.surfMats = [];
      this.scene.add(this.surfGroup);
      (this.S.surfaces || []).forEach((s, k) => {
        const n = vec(s.n).normalize();
        const c = this.surfaceCentroid(k + 1, s);
        const geo = new T.PlaneGeometry(60, 60);
        // drawn last, only on this surface's pixels (mask) and not on objects (stencil written by objects)
        const mat = new T.ShadowMaterial({ opacity: 0.3, transparent: true, depthTest: false, depthWrite: false,
          stencilWrite: true, stencilRef: 1, stencilFunc: T.NotEqualStencilFunc, stencilWriteMask: 0,
          stencilFail: T.KeepStencilOp, stencilZFail: T.KeepStencilOp, stencilZPass: T.KeepStencilOp });
        this.maskify(mat, k + 1);
        const mesh = new T.Mesh(geo, mat);
        mesh.receiveShadow = true; mesh.renderOrder = 999;
        mesh.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), n);
        mesh.position.copy(c);
        this.surfGroup.add(mesh); this.surfMats.push(mat);
        s._n = n; s._c = c;
      });
    }

    maskify(mat, id) {
      if (!this.resVec) this.resVec = new T.Vector2(1, 1);
      const u = { maskTex: { value: this.maskTex }, res: { value: this.resVec }, surfId: { value: id } };
      this.maskUniforms = (this.maskUniforms || []).concat([u]);
      mat.userData.u = u;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, u);
        sh.fragmentShader = 'uniform sampler2D maskTex; uniform vec2 res; uniform float surfId;\n' + sh.fragmentShader.replace('void main() {',
          `void main() {
            vec2 suv = gl_FragCoord.xy / res;
            float lab = floor(texture2D(maskTex, vec2(suv.x, 1.0 - suv.y)).r * 255.0 + 0.5);
            if (surfId > 0.0 ? abs(lab - surfId) > 0.5 : lab < 0.5) discard;`);
      };
      mat.customProgramCacheKey = () => 'mask' + id;
    }

    blobMaterial() {
      if (!this._blobTex) {
        const c = document.createElement('canvas'); c.width = c.height = 128;
        const g = c.getContext('2d');
        const gr = g.createRadialGradient(64, 64, 6, 64, 64, 64);
        gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
        this._blobTex = new T.CanvasTexture(c);
      }
      const m = new T.MeshBasicMaterial({ map: this._blobTex, transparent: true, depthTest: false, depthWrite: false,
        stencilWrite: true, stencilRef: 1, stencilFunc: T.NotEqualStencilFunc, stencilWriteMask: 0 });
      this.maskify(m, 0);
      return m;
    }

    surfaceCentroid(label, s) {
      const { w, h: hh, a } = this.smap;
      let su = 0, sv = 0, n = 0;
      for (let y = 0; y < hh; y += 2) for (let x = 0; x < w; x += 2) if (a[y * w + x] === label) { su += (x + .5) / w; sv += (y + .5) / hh; n++; }
      const u = n ? su / n : .5, v = n ? sv / n : .8;
      return this.rayPlane(u, v, s) || new T.Vector3(0, 1, 3);
    }

    rayDir(u, v) { const K = this.S.K; return new T.Vector3((u - K.cx) / K.fx, (v - K.cy) / K.fy, 1); }
    rayPlane(u, v, s) {
      const dir = this.rayDir(u, v), n = s._n || vec(s.n);
      const den = n.dot(dir);
      if (Math.abs(den) < 1e-6) return null;
      const t = -s.d / den;
      return t > 0 ? dir.multiplyScalar(t) : null;
    }
    surfaceAt(u, v) {
      const { w, h: hh, a } = this.smap;
      const x = Math.min(w - 1, Math.max(0, Math.floor(u * w))), y = Math.min(hh - 1, Math.max(0, Math.floor(v * hh)));
      const lab = a[y * w + x];
      return lab ? { k: lab - 1, s: this.S.surfaces[lab - 1] } : null;
    }

    setupLight() {
      const up = vec(this.S.up || [0, -1, 0]).normalize();
      let dir;
      if (this.S.light && this.S.light.dir) dir = vec(this.S.light.dir).normalize();
      else dir = up.clone().multiplyScalar(1).add(new T.Vector3(-0.45, 0, -0.35)).normalize(); // above, from the camera side, left
      // keep the key light between 35 and 60 degrees of elevation so shadows read clearly beside objects
      let hz = dir.clone().sub(up.clone().multiplyScalar(dir.dot(up)));
      if (hz.length() < 1e-3) hz = new T.Vector3(-0.6, 0, -0.4).sub(up.clone().multiplyScalar(up.dot(new T.Vector3(-0.6, 0, -0.4))));
      hz.normalize();
      const el = Math.min(72, Math.max(50, Math.asin(Math.min(1, Math.max(-1, dir.dot(up)))) * 180 / Math.PI)) * Math.PI / 180;
      dir = up.clone().multiplyScalar(Math.sin(el)).addScaledVector(hz, Math.cos(el)).normalize();
      this.lightDir = dir;
      this.hemi.position.copy(up);
      this.hemi.up.copy(up);
    }

    fitShadow() {
      if (!this.objects.length) return;
      const box = new T.Box3();
      this.objects.forEach((o) => box.expandByObject(o.root));
      const c = box.getCenter(new T.Vector3()), r = box.getSize(new T.Vector3()).length() * 0.75 + 0.5;
      this.sun.position.copy(c).addScaledVector(this.lightDir, r * 3);
      this.sun.target.position.copy(c);
      this.sun.target.updateMatrixWorld();
      const sc = this.sun.shadow.camera;
      sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r; sc.near = 0.05; sc.far = r * 6;
      sc.updateProjectionMatrix();
    }

    draw() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this.frame(); });
    }

    frame() {
      if (!this.S) return;
      const now = performance.now();
      let anim = false;
      this.objects.forEach((o) => {
        if (o.drop) {
          const t = Math.min(1, (now - o.drop.t0) / 520);
          // fall with a small bounce
          const y = t < .72 ? (1 - (t / .72) ** 2) : Math.sin((t - .72) / .28 * Math.PI) * 0.07;
          o.lift = o.drop.hgt * y;
          if (t >= 1) { o.drop = null; o.lift = 0; } else anim = true;
          this.pose(o);
        }
      });
      this.fitShadow();
      const r = this.renderer;
      const is3d = this.mode === '3d';
      r.setClearColor(is3d ? 0xe9ecf1 : 0x000000, 1);
      r.clear();
      const placing = !!(this.armed || this.dragging);
      if (this.cloud) { this.cloud.points.visible = is3d; this.hcloud.points.visible = is3d && placing; }
      if (this.surfGroup) this.surfGroup.visible = !is3d;
      this.objects.forEach((o) => { if (o.blob) o.blob.visible = !is3d; });
      if (is3d) {
        this.ctl3.update();
        const hh = this.canvas.height;
        [this.cloud, this.hcloud].forEach((c) => { if (c) c.points.material.uniforms.projScale.value = hh / (2 * Math.tan(this.cam3.fov * Math.PI / 360)); });
        r.render(this.scene, this.cam3);
      } else {
        // photo colour + its metric depth, then objects (depth tested, writing stencil), then shadow catchers
        r.render(this.bgScene, this.bgCam);
        r.render(this.scene, this.cam);
      }
      this.updateLabels();
      if (anim) this.draw();
    }

    /* ---------- objects ---------- */
    async getAsset(kind, it) {
      const key = kind + '/' + it.id;
      if (this.cache.has(key)) return this.cache.get(key);
      const p = (async () => {
        const data = await M.load(`compose/${kind}/${it.id}`, path(it.file));
        const buf = M.b64ToBytes(data.glb).buffer;
        const gltf = await new Promise((res, rej) => this.loader.parse(buf, '', res, rej));
        return { data, gltf };
      })();
      this.cache.set(key, p);
      return p;
    }

    async place(kind, it, u, v) {
      const hit = this.surfaceAt(u, v);
      if (!hit) { this.say('Not a floor or table. Pick a pink area.'); return null; }
      const pos = this.rayPlane(u, v, hit.s);
      if (!pos) return null;
      return this.placeAt(kind, it, hit.k, pos);
    }

    async placeAt(kind, it, k, pos) {
      const hit = { k };
      this.say('Loading ' + it.title.toLowerCase());
      const { data, gltf } = await this.getAsset(kind, it);
      const model = gltf.scene.clone(true);
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const out = mats.map((m0) => {
          const m = m0.clone();
          if (kind === 'model') m.side = T.DoubleSide;
          m.stencilWrite = true; m.stencilRef = 1; m.stencilFunc = T.AlwaysStencilFunc; m.stencilZPass = T.ReplaceStencilOp;
          return m;
        });
        o.material = Array.isArray(o.material) ? out : out[0];
      });
      const factor = kind === 'model' ? (data.mage_factor || 1) : 1;
      model.scale.setScalar(factor);
      const root = new T.Group();
      root.add(model);
      this.scene.add(root);
      const box = new T.Box3().setFromObject(model);
      const o = { kind, it, data, root, model, surf: hit.k, pos, yaw: 0, lift: 0, height: box.max.y - box.min.y, top: box.max.y,
        drop: { t0: performance.now(), hgt: Math.max(0.25, (box.max.y - box.min.y) * 0.6) } };
      // soft contact shadow, a blurred ellipse of the footprint on the support plane
      const fx = (box.max.x - box.min.x) / factor, fz = (box.max.z - box.min.z) / factor;
      const blob = new T.Mesh(new T.PlaneGeometry(fx * 1.25, fz * 1.25), this.blobMaterial());
      blob.rotation.x = -Math.PI / 2; blob.position.set((box.min.x + box.max.x) / 2 / factor, 0.002, (box.min.z + box.max.z) / 2 / factor);
      blob.renderOrder = 998;
      if (!(kind === 'cutout' && data.rest !== 'bottom' && (data.base_m || 0) > 0.15)) model.add(blob);
      o.blob = blob;
      this.objects.push(o);
      this.pose(o);
      this.select(o);
      this.say();
      this.draw();
      return o;
    }

    pose(o) {
      const s = this.S.surfaces[o.surf];
      const n = s._n || vec(s.n);
      const toCam = o.pos.clone().negate();
      const f = toCam.sub(n.clone().multiplyScalar(toCam.dot(n))).normalize();
      f.applyAxisAngle(n, o.yaw);
      const x = new T.Vector3().crossVectors(n, f).normalize();
      const m = new T.Matrix4().makeBasis(x, n, f);
      o.root.quaternion.setFromRotationMatrix(m);
      o.root.position.copy(o.pos).addScaledVector(n, o.lift || 0);
      o.root.updateMatrixWorld(true);
    }

    select(o) {
      this.selected = o;
      this.toolbar.querySelectorAll('button').forEach((b, i) => { if (i < 2) b.hidden = !o; });
      this.draw();
    }

    rotateSel(a) {
      const o = this.selected; if (!o) return;
      o.yaw += a;
      if (o.kind === 'cutout') o.yaw = Math.max(-0.52, Math.min(0.52, o.yaw)); // one photo: keep the seen side to the camera
      this.pose(o); this.draw();
    }
    removeSel() {
      const o = this.selected; if (!o) return;
      this.scene.remove(o.root);
      this.objects = this.objects.filter((x) => x !== o);
      this.select(null); this.say();
    }
    clearAll(silent) {
      this.objects.forEach((o) => this.scene.remove(o.root));
      this.objects = []; this.selected = null;
      if (!silent) { this.say(); this.draw(); }
    }

    async autoPopulate() {
      const S = this.S;
      const rnd = M.ui.seeded([...S.id].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) >>> 0);
      const { w, h: hh, a } = this.smap;
      const OUT = /lawn|sidewalk|street|road|grass/;
      const spots = [];
      const pickSpot = (pred) => {
        const c = [];
        for (let y = Math.floor(hh * .3); y < hh * .94; y += 3) for (let x = Math.floor(w * .1); x < w * .9; x += 3) {
          const l = a[y * w + x]; if (!l || !pred(S.surfaces[l - 1])) continue;
          let inside = true; // keep away from the surface's edges
          for (let dy = -10; dy <= 10 && inside; dy += 5) for (let dx = -14; dx <= 14 && inside; dx += 7) { const yy = y + dy, xx = x + dx; if (yy < 0 || yy >= hh || xx < 0 || xx >= w || a[yy * w + xx] !== l) inside = false; }
          if (!inside) continue;
          const P = this.rayPlane((x + .5) / w, (y + .5) / hh, S.surfaces[l - 1]);
          if (P && P.length() > 1.3) c.push([(x + .5) / w, (y + .5) / hh]);
        }
        for (let k = 0; k < 60 && c.length; k++) {
          const p = c[Math.floor(rnd() * c.length)];
          if (spots.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > .2)) { spots.push(p); return p; }
        }
        return null;
      };
      const any = (list, pred) => { const l = (list || []).filter(pred); return l.length ? l[Math.floor(rnd() * l.length)] : null; };
      const plan = [];
      const isFloor = (s) => /floor/.test(s.label), isTop = (s) => /table|counter|desk|bench|bar/.test(s.label), isOut = (s) => OUT.test(s.label);
      if (S.surfaces.some(isOut)) {
        plan.push(['cutout', any(this.idx.cutouts, (c) => /person|player|mechanic|cook/i.test(c.title)), isOut]);
        plan.push(['cutout', any(this.idx.cutouts, (c) => /dog|statue|bins|barrel/i.test(c.title)), isOut]);
      } else {
        plan.push(['model', any(this.idx.models, (m) => (m.est_height_m || m.height_m) > 0.5), isFloor]);
        if (S.surfaces.some(isTop)) plan.push(['cutout', any(this.idx.cutouts, (c) => (c.height_m || 1) < 0.5), isTop]);
        plan.push(['cutout', any(this.idx.cutouts, (c) => /walker|passerby|person/i.test(c.title)), isFloor]);
      }
      for (const [kind, it, pred] of plan) {
        if (!it || this.S !== S) continue;
        const p = pickSpot(pred);
        if (p) await this.place(kind, it, p[0], p[1]);
      }
      if (this.S === S) this.select(null);
    }

    /* ---------- labels: a glass height pill above the selected object ---------- */
    updateLabels() {
      this.labels.innerHTML = '';
      const o = this.selected;
      if (!o) return;
      const s = this.S.surfaces[o.surf], n = s._n || vec(s.n);
      const p = o.root.position.clone().addScaledVector(n, o.top);
      const u = this.screen(p);
      if (!u) return;
      this.labels.append(h('span', { class: 'gpill lg c-pink olabel', style: { left: u[0] * 100 + '%', top: u[1] * 100 + '%' } }, M.fmtLen(o.height)));
    }

    screen(p) { // normalized canvas coords of a world point, for the active view
      if (this.mode !== '3d') return this.project(p);
      const q = p.clone().project(this.cam3);
      if (q.z > 1 || q.z < -1) return null;
      return [(q.x + 1) / 2, (1 - q.y) / 2];
    }

    project(p) {
      const K = this.S.K;
      if (p.z <= 0) return null;
      return [K.fx * p.x / p.z + K.cx, K.fy * p.y / p.z + K.cy];
    }

    /* ---------- input ---------- */
    uv(e) { const r = this.canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; }

    pointerRay(e) {
      const [u, v] = this.uv(e);
      if (this.mode !== '3d') return new T.Ray(new T.Vector3(0, 0, 0), this.rayDir(u, v).normalize());
      this.ray.setFromCamera(new T.Vector2(u * 2 - 1, 1 - v * 2), this.cam3);
      return this.ray.ray.clone();
    }

    /* the nearest support surface under the pointer: intersect each plane, keep hits whose image pixel belongs to it */
    surfaceFromEvent(e) {
      const ray = this.pointerRay(e);
      let best = null;
      (this.S.surfaces || []).forEach((s, k) => {
        const n = s._n || vec(s.n);
        const den = n.dot(ray.direction);
        if (Math.abs(den) < 1e-6) return;
        const t = -(n.dot(ray.origin) + s.d) / den;
        if (!(t > 0) || (best && t >= best.t)) return;
        const P = ray.origin.clone().addScaledVector(ray.direction, t);
        const uv = this.project(P);
        if (!uv || uv[0] < 0 || uv[0] > 1 || uv[1] < 0 || uv[1] > 1) return;
        const sf = this.surfaceAt(uv[0], uv[1]);
        if (sf && sf.k === k) best = { k, s, P, t };
      });
      return best;
    }

    hitObject(e) {
      const [u, v] = this.uv(e);
      this.ray.setFromCamera(new T.Vector2(u * 2 - 1, 1 - v * 2), this.mode === '3d' ? this.cam3 : this.cam);
      const hits = this.ray.intersectObjects(this.objects.map((o) => o.root), true);
      if (!hits.length) return null;
      const n = hits[0].object;
      return this.objects.find((o) => { let p = n; while (p) { if (p === o.root) return true; p = p.parent; } return false; }) || null;
    }

    showTip(e, sf) {
      if (!sf) { this.tip.hidden = true; return; }
      const r = this.view.getBoundingClientRect();
      this.tip.hidden = false;
      this.tip.textContent = `${sf.s.label}, ${sf.P.length().toFixed(1)} m away`;
      this.tip.style.left = (e.clientX - r.left) + 'px';
      this.tip.style.top = (e.clientY - r.top) + 'px';
    }

    bind() {
      const c = this.canvas;
      let drag = null, down = null;
      // capture phase, so a press on an object or a placement stops the 3D orbit before it starts
      c.addEventListener('pointerdown', (e) => {
        if (!this.S) return;
        down = [e.clientX, e.clientY];
        const o = this.armed ? null : this.hitObject(e);
        if (o) {
          this.ctl3.enabled = false;
          this.select(o);
          drag = { o };
          this.dragging = true; this.bgMat.uniforms.hilite.value = 1;
          c.setPointerCapture(e.pointerId);
          c.style.cursor = 'grabbing';
          this.draw();
          return;
        }
        if (this.armed) {
          const sf = this.surfaceFromEvent(e);
          if (!sf) { this.say('Not a floor or table. Pick a pink area.'); return; }
          this.ctl3.enabled = false;
          const { kind, it } = this.armed;
          this.disarm();
          this.placeAt(kind, it, sf.k, sf.P);
        }
      }, { capture: true });
      c.addEventListener('pointermove', (e) => {
        if (!this.S) return;
        if (!drag) {
          if (this.armed) {
            const sf = this.surfaceFromEvent(e);
            const hv = sf ? sf.k + 1 : 0;
            if (this.bgMat.uniforms.hover.value !== hv) this.bgMat.uniforms.hover.value = hv;
            if (this.ghost) { this.ghost.root.visible = !!sf; if (sf) { this.ghost.surf = sf.k; this.ghost.pos = sf.P; this.pose(this.ghost); } }
            this.showTip(e, sf);
            c.style.cursor = sf ? 'copy' : 'not-allowed';
            this.draw();
          } else {
            c.style.cursor = this.hitObject(e) ? 'grab' : (this.mode === '3d' ? 'move' : 'default');
          }
          return;
        }
        const sf = this.surfaceFromEvent(e);
        this.showTip(e, sf);
        if (!sf) return;
        drag.o.surf = sf.k; drag.o.pos = sf.P;
        this.bgMat.uniforms.hover.value = sf.k + 1;
        this.pose(drag.o); this.draw();
      });
      const end = (e) => {
        const wasDrag = !!drag;
        if (!wasDrag && down && e && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4 && !this.armed && this.selected && !this.hitObject(e)) this.select(null);
        drag = null; down = null; this.dragging = false;
        if (!this.armed) { this.bgMat.uniforms.hilite.value = 0; this.tip.hidden = true; }
        this.ctl3.enabled = this.mode === '3d';
        c.style.cursor = 'default';
        this.draw();
      };
      c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
      c.addEventListener('pointerleave', () => { if (this.ghost) this.ghost.root.visible = false; if (!drag) this.tip.hidden = true; this.draw(); });
      c.addEventListener('dragover', (e) => { e.preventDefault(); });
      c.addEventListener('drop', (e) => {
        e.preventDefault();
        const [kind, id] = (e.dataTransfer.getData('text/plain') || '').split('|');
        const list = kind === 'model' ? this.idx.models : this.idx.cutouts;
        const it = list && list.find((x) => x.id === id);
        if (!it) return;
        const sf = this.surfaceFromEvent(e);
        this.disarm();
        if (sf) this.placeAt(kind, it, sf.k, sf.P); else this.say('Not a floor or table. Pick a pink area.');
      });
      this.root.addEventListener('pointerdown', () => { this.active = true; });
      document.addEventListener('pointerdown', (e) => { if (!this.root.contains(e.target)) this.active = false; });
      window.addEventListener('keydown', (e) => {
        if (!this.active || /INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) return;
        if (e.key === 'Escape' && this.armed) { this.disarm(); this.say(); return; }
        if (!this.selected) return;
        if (e.key === 'r' || e.key === 'R') this.rotateSel(Math.PI / 8);
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.removeSel(); }
      });
    }
  }

  function boot() {
    const root = document.getElementById('compose-app');
    if (root) M.whenVisible(root, () => init(root));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
