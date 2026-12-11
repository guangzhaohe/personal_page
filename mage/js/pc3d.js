/* Point cloud viewer for a metric depth map (three.js). World = the photo's camera frame (OpenCV: x right, y down,
   z forward, metres). Point size follows each pixel's metric footprint, so surfaces close up from the original view.
   Views can share one camera (synced orbit) and show a measurement and rulers as 3D segments with glass labels. */
(function () {
  'use strict';
  const M = window.MAGE;
  const T = window.THREE;
  const { h } = M.ui;

  const VERT = `
    attribute float foot; attribute vec3 rgb; varying vec3 vColor; uniform float projScale; uniform float boost;
    void main() {
      vColor = rgb;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(boost * foot * projScale / max(1e-3, -mv.z), 1.0, 14.0);
    }`;
  const FRAG = `
    varying vec3 vColor;
    void main() {
      vec2 c = gl_PointCoord - 0.5; if (dot(c, c) > 0.25) discard;
      gl_FragColor = vec4(vColor, 1.0);
    }`;

  /* RGB of an image (data URL) sampled on a w x h grid */
  async function sampleRGB(src, w, h) {
    const img = await M.loadImage(src);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  }

  /* Build THREE.Points from a decoded depth map. Returns {points, uv (Float32Array u,v per point), centre, radius}. */
  function buildCloud(D, K, rgba) {
    const n = D.d.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), foot = new Float32Array(n), uv = new Float32Array(n * 2);
    let k = 0;
    const zs = [];
    for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) {
      const i = y * D.w + x, z = D.d[i];
      if (!(z > 0)) continue;
      const u = (x + .5) / D.w, v = (y + .5) / D.h;
      pos[k * 3] = (u - K.cx) / K.fx * z; pos[k * 3 + 1] = (v - K.cy) / K.fy * z; pos[k * 3 + 2] = z;
      const o = i * 4;
      col[k * 3] = rgba[o] / 255; col[k * 3 + 1] = rgba[o + 1] / 255; col[k * 3 + 2] = rgba[o + 2] / 255; // raw sRGB, written as is
      // metres per depth pixel; on surfaces seen at a grazing angle also cover the depth step to the next row/column
      const lat = z / (K.fx * D.w);
      let step = 0;
      const zd = y + 1 < D.h ? D.d[i + D.w] : 0, zr = x + 1 < D.w ? D.d[i + 1] : 0;
      if (zd > 0 && Math.abs(zd - z) < 0.06 * z) step = Math.max(step, Math.abs(zd - z));
      if (zr > 0 && Math.abs(zr - z) < 0.06 * z) step = Math.max(step, Math.abs(zr - z));
      foot[k] = Math.min(2.5 * lat, Math.max(lat, step * 0.75));
      uv[k * 2] = u; uv[k * 2 + 1] = v;
      if ((k & 15) === 0) zs.push(z);
      k++;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos.subarray(0, k * 3), 3));
    geo.setAttribute('rgb', new T.BufferAttribute(col.subarray(0, k * 3), 3));
    geo.setAttribute('foot', new T.BufferAttribute(foot.subarray(0, k), 1));
    geo.computeBoundingSphere();
    const mat = new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { projScale: { value: 500 }, boost: { value: 2.3 } } });
    const pts = new T.Points(geo, mat);
    zs.sort((a, b) => a - b);
    return { points: pts, uv: uv.subarray(0, k * 2), median: zs.length ? zs[zs.length >> 1] : 3, count: k };
  }

  class Rig { // one camera + controls shared by several views
    constructor() { this.views = []; this.cam = null; }
    add(v) { this.views.push(v); }
    render() { this.views.forEach((v) => v.render()); }
  }

  class View {
    constructor(stage, rig, K) {
      this.stage = stage; this.rig = rig; this.K = K;
      this.canvas = h('canvas', { class: 'pc' });
      this.labels = h('div', { class: 'pclabels' });
      stage.append(this.canvas, this.labels);
      this.ov = M.ui.overlay(stage, 1000, 1000); // the same 2D ruler overlay as the 2D panels
      this.items = [];
      this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
      this.renderer.outputColorSpace = T.SRGBColorSpace;
      this.scene = new T.Scene();
      this.marks = new T.Group(); this.scene.add(this.marks);
      this.labelItems = [];
      if (!rig.cam) {
        const fov = 2 * Math.atan(0.5 / K.fy) * 180 / Math.PI;
        rig.cam = new T.PerspectiveCamera(fov, 1, 0.01, 2000);
        rig.cam.up.set(0, -1, 0);
        rig.controls = [];
      }
      const ctl = new T.OrbitControls(rig.cam, this.canvas);
      ctl.enableDamping = true; ctl.dampingFactor = 0.12; ctl.rotateSpeed = 0.6; ctl.zoomSpeed = 0.8;
      ctl.addEventListener('change', () => rig.render());
      ctl.addEventListener('start', () => { rig.dragging = true; });
      ctl.addEventListener('end', () => { setTimeout(() => { rig.dragging = false; }, 0); });
      rig.controls.push(ctl);
      this.ctl = ctl;
      rig.add(this);
      if ('ResizeObserver' in window) new ResizeObserver(() => { this.resize(); this.render(); }).observe(stage);
    }

    setCloud(cloud) {
      if (this.cloud) { this.scene.remove(this.cloud.points); this.cloud.points.geometry.dispose(); this.cloud.points.material.dispose(); }
      this.cloud = cloud;
      if (cloud) this.scene.add(cloud.points);
    }

    home(median) { // a little behind and above the original camera, looking at the scene centre
      const cam = this.rig.cam;
      const z = median || 3;
      const yaw = 0.42, el = 0.3, R = z * 1.15; // orbit around the scene centre: to the side and above
      cam.position.set(-Math.sin(yaw) * R * Math.cos(el), -Math.sin(el) * R, z - Math.cos(yaw) * R * Math.cos(el));
      this.rig.controls.forEach((c) => { c.target.set(0, 0, z); c.update(); });
      cam.lookAt(0, 0, z);
      this.rig.render();
    }

    resize() {
      const w = this.stage.clientWidth, hh = this.stage.clientHeight;
      if (!w || !hh) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, hh, false);
      this.size = [w, hh, dpr];
    }

    render() {
      if (!this.size) this.resize();
      if (!this.size) return;
      const cam = this.rig.cam;
      const [w, hh, dpr] = this.size;
      cam.aspect = w / hh; cam.updateProjectionMatrix();
      if (this.cloud) this.cloud.points.material.uniforms.projScale.value = hh * dpr / (2 * Math.tan(cam.fov * Math.PI / 360));
      this.renderer.render(this.scene, cam);
      this.placeLabels();
      this.placeItems();
    }

    /* 2D rulers and markers anchored to 3D points: drawn with the same overlay as the 2D panels and re-projected
       every frame, so they look and react exactly like the 2D ones */
    toScreen(P) {
      const q = new T.Vector3(...P).project(this.rig.cam);
      return { p: [(q.x + 1) / 2, (1 - q.y) / 2], vis: q.z > -1 && q.z < 1 };
    }
    addRuler(A, B, color, opts = {}) {
      const a = this.toScreen(A), b = this.toScreen(B);
      const nodes = M.ui.drawRuler(this.ov, a.p, b.p, color, opts);
      this.items.push({ kind: 'ruler', A, B, nodes, opts });
      return nodes;
    }
    addBead(A, hex) {
      const el = h('span', { class: 'bead lg big', style: { '--c': hex } });
      this.ov.layer.append(el);
      this.items.push({ kind: 'bead', A, nodes: [el] });
      return [el];
    }
    clearItems() { this.items.forEach((it) => it.nodes.forEach((n) => n.remove())); this.items = []; }
    placeItems() {
      if (!this.size) return;
      const [w, hh] = this.size;
      if (this.ov.W !== w || this.ov.H !== hh) { this.ov.W = w; this.ov.H = hh; this.ov.svg.setAttribute('viewBox', `0 0 ${w} ${hh}`); }
      this.items.forEach((it) => {
        if (it.kind === 'bead') {
          const a = this.toScreen(it.A);
          it.nodes[0].style.left = a.p[0] * 100 + '%'; it.nodes[0].style.top = a.p[1] * 100 + '%';
          it.nodes[0].style.visibility = a.vis ? '' : 'hidden';
          return;
        }
        const a = this.toScreen(it.A), b = this.toScreen(it.B);
        M.ui.updateRuler(it.nodes, this.ov, a.p, b.p, it.opts);
        it.nodes.forEach((n) => { n.style.visibility = a.vis && b.vis ? '' : 'hidden'; });
      });
    }

    /* 3D segment with glass end beads and a label */
    clearMarks() { this.marks.clear(); this.labelItems = []; this.labels.innerHTML = ''; this.clearItems(); }
    addSegment(a, b, hex, label, opts = {}) {
      const A = new T.Vector3(...a), B = new T.Vector3(...b);
      const len = A.distanceTo(B);
      if (!(len > 0)) return;
      const r = Math.max(0.004, (opts.r || 0.006) * ((A.z + B.z) / 2) / 3);
      const cyl = new T.Mesh(new T.CylinderGeometry(r, r, len, 10), new T.MeshBasicMaterial({ color: hex, depthTest: false, transparent: true, opacity: 0.95 }));
      cyl.position.copy(A).add(B).multiplyScalar(0.5);
      cyl.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), B.clone().sub(A).normalize());
      cyl.renderOrder = 10;
      this.marks.add(cyl);
      for (const P of [A, B]) {
        const s = new T.Mesh(new T.SphereGeometry(r * 2.6, 16, 12), new T.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.95 }));
        s.position.copy(P); s.renderOrder = 11; this.marks.add(s);
        const s2 = new T.Mesh(new T.SphereGeometry(r * 1.7, 16, 12), new T.MeshBasicMaterial({ color: hex, depthTest: false }));
        s2.position.copy(P); s2.renderOrder = 12; this.marks.add(s2);
      }
      if (label) {
        const el = h('span', { class: 'gpill sm ' + (opts.cls || 'c-slate') + (opts.hover ? ' hover-only' : '') }, label);
        this.labels.append(el);
        this.labelItems.push({ el, p: A.clone().add(B).multiplyScalar(0.5), group: opts.group });
      }
    }
    placeLabels() {
      if (!this.labelItems.length || !this.size) return;
      const [w, hh] = this.size;
      this.labelItems.forEach((it) => {
        const p = it.p.clone().project(this.rig.cam);
        const vis = p.z < 1 && p.z > -1;
        it.el.style.display = vis ? '' : 'none';
        it.el.style.left = ((p.x + 1) / 2 * w) + 'px';
        it.el.style.top = ((1 - p.y) / 2 * hh - 16) + 'px';
      });
    }

    /* normalized image coords of the point under a pointer event, or null */
    pick(e) {
      if (!this.cloud) return null;
      const r = this.canvas.getBoundingClientRect();
      const ndc = new T.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const ray = new T.Raycaster();
      ray.setFromCamera(ndc, this.rig.cam);
      ray.params.Points.threshold = Math.max(0.01, this.cloud.median * 0.006);
      const hit = ray.intersectObject(this.cloud.points, false);
      if (!hit.length) return null;
      hit.sort((a, b) => a.distanceToRay - b.distanceToRay || a.distance - b.distance);
      // prefer the nearest of the closest-to-ray hits
      const best = hit.slice(0, 12).sort((a, b) => a.distance - b.distance)[0];
      const i = best.index;
      return [this.cloud.uv[i * 2], this.cloud.uv[i * 2 + 1]];
    }

    dispose() {
      this.setCloud(null);
      this.renderer.dispose();
      this.ctl.dispose();
    }
  }

  M.pc3d = { sampleRGB, buildCloud, Rig, View };
})();
