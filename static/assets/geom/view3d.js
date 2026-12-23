// 3D プレビュー（Three.js）。半透明のプリミティブ、断面位置に同期するクリップ面、
// 線源と タリー範囲の表示。重なりの優先関係は描かない（正確な形は 2D と PHITS の図で見る）。
// Three.js は CDN から読むので、オフラインでは 3D だけ使えない（2D はそのまま動く）。

import { AX, VIEWS, bbox, norm, validBody } from "./shapes.js";

let THREE = null, OrbitControls = null;

export async function loadThree() {
  if (THREE) return true;
  try {
    THREE = await import("three");
    ({ OrbitControls } = await import("three/addons/controls/OrbitControls.js"));
    return true;
  } catch (e) {
    console.warn("three.js を読めませんでした", e);
    return false;
  }
}

export class View3D {
  constructor(container, host) {
    this.el = container;
    this.host = host;   // { project(), selected(), select(id), matColor(id), extras(), view(), slice() }
    this.clip = true;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1e6);
    this.camera.up.set(1, 0, 0);       // x を上に（2D の XZ ビューと同じ向き）
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dl = new THREE.DirectionalLight(0xffffff, 0.9);
    dl.position.set(1, 2, 3);
    this.scene.add(dl);
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
    this.ray = new THREE.Raycaster();
    this._fitted = false;
    this.renderer.domElement.addEventListener("click", e => this._pick(e));
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.resize();
    const loop = () => {
      if (!this.el.isConnected) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    const w = Math.max(10, r.width), h = Math.max(10, r.height);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _clear() {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse(c => { c.geometry && c.geometry.dispose(); c.material && c.material.dispose && c.material.dispose(); });
    }
  }

  _mesh(b) {
    const p = b.p.map(Number);
    let geo, mat4 = new THREE.Matrix4();
    const t = b.type;
    if (t === "RPP") {
      geo = new THREE.BoxGeometry(p[1] - p[0], p[3] - p[2], p[5] - p[4]);
      mat4.makeTranslation((p[0] + p[1]) / 2, (p[2] + p[3]) / 2, (p[4] + p[5]) / 2);
    } else if (t === "SPH") {
      geo = new THREE.SphereGeometry(p[3], 40, 24);
      mat4.makeTranslation(p[0], p[1], p[2]);
    } else if (t === "RCC" || t === "TRC") {
      const h = new THREE.Vector3(p[3], p[4], p[5]);
      const L = h.length();
      const r1 = p[6], r2 = t === "TRC" ? p[7] : p[6];
      geo = new THREE.CylinderGeometry(r2, r1, L, 48, 1);   // y 軸方向、上が r2
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), h.clone().normalize());
      const c = new THREE.Vector3(p[0], p[1], p[2]).addScaledVector(h, 0.5);
      mat4.compose(c, q, new THREE.Vector3(1, 1, 1));
    } else if (t === "BOX") {
      geo = new THREE.BoxGeometry(1, 1, 1);
      geo.translate(0.5, 0.5, 0.5);
      mat4.set(p[3], p[6], p[9], p[0],
               p[4], p[7], p[10], p[1],
               p[5], p[8], p[11], p[2],
               0, 0, 0, 1);
    } else if (t === "ELL") {
      const A = new THREE.Vector3(p[3], p[4], p[5]);
      const a = A.length();
      geo = new THREE.SphereGeometry(1, 40, 24);
      geo.scale(p[6], a, p[6]);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), A.clone().normalize());
      mat4.compose(new THREE.Vector3(p[0], p[1], p[2]), q, new THREE.Vector3(1, 1, 1));
    }
    return { geo, mat4 };
  }

  update() {
    if (!THREE) return;
    this._clear();
    const proj = this.host.project();
    const sel = this.host.selected();
    const clipPlanes = this.clip ? [this.plane] : [];
    this._syncPlane();
    for (const b of proj.bodies) {
      if (b.hidden || !validBody(b)) continue;
      const { geo, mat4 } = this._mesh(b);
      if (!geo) continue;
      const color = b.mat ? this.host.matColor(b.mat) : "#ffffff";
      const isSel = b.id === sel;
      const m = new THREE.MeshStandardMaterial({
        color, transparent: true, opacity: b.mat ? (isSel ? 0.7 : 0.42) : 0.18,
        depthWrite: false, side: THREE.DoubleSide, clippingPlanes: clipPlanes, roughness: 0.8,
      });
      const mesh = new THREE.Mesh(geo, m);
      mesh.applyMatrix4(mat4);
      mesh.userData.id = b.id;
      this.group.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25),
        new THREE.LineBasicMaterial({ color: isSel ? 0x0f5c8c : 0x444444, transparent: true,
          opacity: isSel ? 1 : 0.5, clippingPlanes: clipPlanes }));
      edges.applyMatrix4(mat4);
      this.group.add(edges);
    }
    const ex = this.host.extras();
    for (const s of ex.sources || []) this._source(s);
    for (const t of ex.tallyBoxes || []) {
      if (!t.box) continue;
      const b = t.box;
      const box3 = new THREE.Box3(new THREE.Vector3(b[0], b[2], b[4]), new THREE.Vector3(b[1], b[3], b[5]));
      this.group.add(new THREE.Box3Helper(box3, t.active ? 0x1f8b4f : 0x6cc48d));
    }
    if (!this._fitted) { this.fit(); this._fitted = true; }
  }

  _source(s) {
    if (!s.s_type) return;
    const st = Number(s.s_type);
    const c = new THREE.Vector3(Number(s.x0) || 0, Number(s.y0) || 0, Number(s.z0) || 0);
    if (st === 2) c.set((Number(s.x0) + Number(s.x1)) / 2, (Number(s.y0) + Number(s.y1)) / 2, Number(s.z0));
    const size = this._size || 10;
    if (s.dir === "all" || st === 9) {
      const g = new THREE.SphereGeometry(Math.max(size * 0.01, st === 9 ? Number(s.r2) || 0 : 0), 16, 12);
      const m = new THREE.MeshBasicMaterial({ color: 0xa02a20, wireframe: true, transparent: true, opacity: s.kind === "cosmic" ? 0.12 : 0.6 });
      const mesh = new THREE.Mesh(g, m); mesh.position.copy(c); this.group.add(mesh);
      if (s.kind === "cosmic") {   // 空（+z）から降る向き
        const r = Number(s.r2) || size;
        this.group.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), c.clone().setZ(c.z + r), r * 0.35, 0xa02a20, r * 0.1, r * 0.06));
      }
      return;
    }
    const cz = Number(s.dir);
    const sz = Math.sqrt(Math.max(0, 1 - cz * cz)), phi = (Number(s.phi) || 0) * Math.PI / 180;
    const dir = new THREE.Vector3(sz * Math.cos(phi), sz * Math.sin(phi), cz).normalize();
    this.group.add(new THREE.ArrowHelper(dir, c, size * 0.25, 0xa02a20, size * 0.04, size * 0.025));
  }

  _syncPlane() {
    // 断面位置でクリップ（手前半分を切り取って中を見せる）
    const view = VIEWS[this.host.view()];
    const n = new THREE.Vector3(0, 0, 0);
    n.setComponent(AX[view.d], 1);            // d >= 断面 の側を残す（手前から断面が見える）
    this.plane.set(n, -this.host.slice());
  }

  setClip(on) { this.clip = on; this.update(); }

  fit() {
    const proj = this.host.project();
    const boxes = proj.bodies.filter(validBody).map(bbox);
    if (!boxes.length) return;
    const o = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    for (const q of boxes) for (let k = 0; k < 3; k++) { o[2 * k] = Math.min(o[2 * k], q[2 * k]); o[2 * k + 1] = Math.max(o[2 * k + 1], q[2 * k + 1]); }
    const c = new THREE.Vector3((o[0] + o[1]) / 2, (o[2] + o[3]) / 2, (o[4] + o[5]) / 2);
    const size = Math.max(o[1] - o[0], o[3] - o[2], o[5] - o[4]);
    this._size = size;
    this.controls.target.copy(c);
    // 2D ビューの手前（奥行き軸の負側）斜め上から見る。上方向は 2D の縦軸に合わせる
    const view = VIEWS[this.host.view()];
    const off = new THREE.Vector3();
    off.setComponent(AX[view.d], -1.7 * size);
    off.setComponent(AX[view.h], 0.7 * size);
    off.setComponent(AX[view.v], 0.6 * size);
    const up = new THREE.Vector3();
    up.setComponent(AX[view.v], 1);
    if (!up.equals(this.camera.up)) {
      // OrbitControls は作成時の up を覚えるので、向きが変わったら作り直す
      this.camera.up.copy(up);
      this.controls.dispose();
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
    }
    this.controls.target.copy(c);
    this.camera.position.copy(c).add(off);
    this.camera.lookAt(c);
    this.camera.near = size / 1000; this.camera.far = size * 100;
    this.camera.updateProjectionMatrix();
  }

  // PHITS の [T-3Dshow] 用: 注視点から見た視点の極角・方位角 [度]
  eyeAngles() {
    const d = this.camera.position.clone().sub(this.controls.target);
    const r = d.length() || 1;
    return { theta: Math.acos(Math.max(-1, Math.min(1, d.z / r))) * 180 / Math.PI,
             phi: Math.atan2(d.y, d.x) * 180 / Math.PI };
  }

  _pick(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const m = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(m, this.camera);
    const hits = this.ray.intersectObjects(this.group.children.filter(o => o.isMesh && o.userData.id), false)
      .filter(h => !this.clip || this.plane.distanceToPoint(h.point) >= 0);
    if (hits.length) this.host.select(hits[0].object.userData.id);
  }
}

export { norm };
