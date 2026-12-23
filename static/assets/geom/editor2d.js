// 2D 断面エディタ。
// 塗りは「ピクセル分類」: 各画素で inpgen と同じ内外判定と優先ルール（後ろの body が前面）を
// 評価して材料色で塗る。その上に境界線・選択輪郭・ハンドル・線源・タリー範囲を重ねる。

import { AX, VIEWS, bbox, compile, handles, to3, translate, validBody } from "./shapes.js";

const HANDLE_PX = 6;

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return [187, 187, 187];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

export function fmtNum(x, digits = 4) {
  if (!Number.isFinite(x)) return "";
  const r = Number(x.toPrecision(digits));
  return String(Math.abs(r) < 1e-12 ? 0 : r);
}

export class Editor2D {
  constructor(canvas, host) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.host = host;        // { project(), selected(), select(id), begin(), change(), commit(), hover(info), matColor(id), extras() }
    this.viewKey = "xz";
    this.slice = 0;
    this.cam = { ch: 0, cv: 0, scale: 10 };   // 画面中心の世界座標と px/cm
    this.tool = "select";
    this.snap = 0.5;
    this.showGrid = true;
    this.drag = null;
    this.mouse = null;
    this.dirty = true;
    this.lowres = false;
    this.off = document.createElement("canvas");
    this._bind();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas.parentElement);
    this.resize();
    const loop = () => { if (this.dirty) { this.dirty = false; this._render(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  get view() { return VIEWS[this.viewKey]; }
  invalidate() { this.dirty = true; }

  setView(key) { this.viewKey = key; this.invalidate(); }
  setSlice(s) { this.slice = s; this.invalidate(); }
  setTool(t) { this.tool = t; this.cv.style.cursor = t === "select" ? "default" : "crosshair"; this.invalidate(); }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.W = Math.max(50, Math.floor(r.width));
    this.H = Math.max(50, Math.floor(r.height));
    this.cv.width = Math.floor(this.W * dpr);
    this.cv.height = Math.floor(this.H * dpr);
    this.cv.style.width = this.W + "px";
    this.cv.style.height = this.H + "px";
    this.dpr = dpr;
    this.invalidate();
  }

  // 世界 ↔ 画面
  sx(h) { return this.W / 2 + (h - this.cam.ch) * this.cam.scale; }
  sy(v) { return this.H / 2 - (v - this.cam.cv) * this.cam.scale; }
  wh(x) { return this.cam.ch + (x - this.W / 2) / this.cam.scale; }
  wv(y) { return this.cam.cv - (y - this.H / 2) / this.cam.scale; }

  fit(box) {
    const b = box || this._sceneBox();
    if (!b) return;
    const H = AX[this.view.h], V = AX[this.view.v];
    const w = Math.max(1e-3, b[2 * H + 1] - b[2 * H]), h = Math.max(1e-3, b[2 * V + 1] - b[2 * V]);
    this.cam.ch = (b[2 * H] + b[2 * H + 1]) / 2;
    this.cam.cv = (b[2 * V] + b[2 * V + 1]) / 2;
    this.cam.scale = Math.min((this.W - 60) / w, (this.H - 50) / h) * 0.92;
    this.invalidate();
  }

  _sceneBox() {
    const bs = this.host.project().bodies.filter(validBody).map(bbox);
    const ex = this.host.extras();
    if (ex.world) bs.push(ex.world);
    if (!bs.length) return [-10, 10, -10, 10, -10, 10];
    const o = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    for (const q of bs) for (let k = 0; k < 3; k++) { o[2 * k] = Math.min(o[2 * k], q[2 * k]); o[2 * k + 1] = Math.max(o[2 * k + 1], q[2 * k + 1]); }
    return o;
  }

  snapV(x, ev) {
    if (!this.snap || (ev && ev.altKey)) return x;
    return Math.round(x / this.snap) * this.snap;
  }

  // ------------------------------------------------ 描画

  _compiled() {
    const bodies = this.host.project().bodies;
    const view = this.view, s = this.slice;
    const D = AX[view.d], H = AX[view.h], V = AX[view.v];
    const out = [];
    bodies.forEach((b, i) => {
      if (b.hidden || !validBody(b)) return;
      const box = bbox(b);
      if (box[2 * D] > s || box[2 * D + 1] < s) return;
      out.push({ i, b, fn: compile(b), box,
        x0: this.sx(box[2 * H]), x1: this.sx(box[2 * H + 1]),
        y0: this.sy(box[2 * V + 1]), y1: this.sy(box[2 * V]),
        rgb: b.mat ? hexToRgb(this.host.matColor(b.mat)) : null });
    });
    return out;
  }

  _render() {
    const ctx = this.ctx, dpr = this.dpr;
    const W = this.W, H = this.H;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = cssVar("--canvas-bg", "#f4f2ec");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // ---- ピクセル分類
    const r = this.lowres ? 3 : 1;
    const w = Math.ceil(W / r), h = Math.ceil(H / r);
    const list = this._compiled();
    const view = this.view, s = this.slice;
    const hi = AX[view.h], vi = AX[view.v], di = AX[view.d];
    const idx = new Int16Array(w * h).fill(-1);
    const selId = this.host.selected();
    const selEntry = list.find(e => e.b.id === selId);
    const selMask = selEntry ? new Uint8Array(w * h) : null;
    const pt = [0, 0, 0]; pt[di] = s;
    for (let py = 0; py < h; py++) {
      const Y = py * r + r / 2;
      pt[vi] = this.wv(Y);
      for (let px = 0; px < w; px++) {
        const X = px * r + r / 2;
        pt[hi] = this.wh(X);
        for (let k = list.length - 1; k >= 0; k--) {
          const e = list[k];
          if (X < e.x0 - 1 || X > e.x1 + 1 || Y < e.y0 - 1 || Y > e.y1 + 1) continue;
          if (e.fn(pt[0], pt[1], pt[2])) { idx[py * w + px] = k; break; }
        }
        if (selMask && X >= selEntry.x0 - 1 && X <= selEntry.x1 + 1 && Y >= selEntry.y0 - 1 && Y <= selEntry.y1 + 1
            && selEntry.fn(pt[0], pt[1], pt[2])) selMask[py * w + px] = 1;
      }
    }
    const img = new ImageData(w, h);
    const d = img.data;
    const [br, bgc, bb] = hexToRgb(bg);
    const ink = hexToRgb(cssVar("--ink", "#1a1a17"));
    const voidRgb = hexToRgb(cssVar("--void-fill", "#ffffff"));
    for (let q = 0; q < w * h; q++) {
      const k = idx[q];
      let c;
      if (k < 0) c = [br, bgc, bb];
      else c = list[k].rgb || voidRgb;
      const o = q * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
    }
    // 境界線（隣の画素と所属が違うところ）
    for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
      const q = py * w + px, k = idx[q];
      const edge = (px + 1 < w && idx[q + 1] !== k) || (py + 1 < h && idx[q + w] !== k);
      if (edge) { const o = q * 4; d[o] = ink[0]; d[o + 1] = ink[1]; d[o + 2] = ink[2]; }
    }
    this.off.width = w; this.off.height = h;
    this.off.getContext("2d").putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.off, 0, 0, w * r, h * r);

    // 選択中の body の輪郭（他の body に隠れた部分も含めて）
    if (selMask) {
      ctx.fillStyle = cssVar("--accent", "#0f5c8c");
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        const q = py * w + px, m = selMask[q];
        const edge = (px + 1 < w && selMask[q + 1] !== m) || (py + 1 < h && selMask[q + w] !== m)
          || (m && (px === 0 || py === 0 || px === w - 1 || py === h - 1));
        if (edge) ctx.fillRect(px * r - 0.5, py * r - 0.5, r + 1.5, r + 1.5);
      }
    }
    this._idx = { idx, w, h, r, list };

    if (this.showGrid) this._grid();
    this._extras();
    if (selEntry) this._handles(selEntry.b);
    this._rubber();
    this._axes();
  }

  _grid() {
    const ctx = this.ctx;
    const step = niceStep(60 / this.cam.scale);
    ctx.save();
    ctx.strokeStyle = cssVar("--grid", "rgba(0,0,0,.07)");
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = Math.ceil(this.wh(0) / step) * step; x <= this.wh(this.W); x += step) {
      const X = Math.round(this.sx(x)) + 0.5; ctx.moveTo(X, 0); ctx.lineTo(X, this.H);
    }
    for (let y = Math.ceil(this.wv(this.H) / step) * step; y <= this.wv(0); y += step) {
      const Y = Math.round(this.sy(y)) + 0.5; ctx.moveTo(0, Y); ctx.lineTo(this.W, Y);
    }
    ctx.stroke();
    // 原点の軸
    ctx.strokeStyle = cssVar("--grid-strong", "rgba(0,0,0,.18)");
    ctx.beginPath();
    const X0 = Math.round(this.sx(0)) + 0.5, Y0 = Math.round(this.sy(0)) + 0.5;
    ctx.moveTo(X0, 0); ctx.lineTo(X0, this.H); ctx.moveTo(0, Y0); ctx.lineTo(this.W, Y0);
    ctx.stroke();
    ctx.restore();
  }

  _axes() {
    const ctx = this.ctx;
    const step = niceStep(80 / this.cam.scale);
    ctx.save();
    ctx.font = "10.5px 'JetBrains Mono', monospace";
    ctx.fillStyle = cssVar("--ink-3", "#8a877e");
    ctx.textBaseline = "bottom";
    for (let x = Math.ceil(this.wh(40) / step) * step; x <= this.wh(this.W - 10); x += step) {
      ctx.fillText(fmtNum(x, 6), this.sx(x) + 3, this.H - 4);
    }
    ctx.textBaseline = "middle";
    for (let y = Math.ceil(this.wv(this.H - 20) / step) * step; y <= this.wv(10); y += step) {
      ctx.fillText(fmtNum(y, 6), 4, this.sy(y) - 7);
    }
    // 軸名
    ctx.fillStyle = cssVar("--ink-2", "#55534c");
    ctx.font = "600 11px 'JetBrains Mono', monospace";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${this.view.h} [cm] →`, this.W - 78, this.H - 18);
    ctx.save();
    ctx.translate(16, 70); ctx.rotate(-Math.PI / 2);
    ctx.fillText(`${this.view.v} [cm] →`, -40, 0);
    ctx.restore();
    ctx.fillText(`${this.view.d} = ${fmtNum(this.slice, 5)} cm`, this.W - 150, 18);
    ctx.restore();
  }

  _extras() {
    const ctx = this.ctx;
    const ex = this.host.extras();
    const view = this.view;
    const H = AX[view.h], V = AX[view.v], D = AX[view.d];
    const rectOf = b => [this.sx(b[2 * H]), this.sy(b[2 * V + 1]), (b[2 * H + 1] - b[2 * H]) * this.cam.scale, (b[2 * V + 1] - b[2 * V]) * this.cam.scale];
    ctx.save();
    if (ex.world) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = cssVar("--ink-3", "#8a877e");
      ctx.strokeRect(...rectOf(ex.world));
      ctx.fillStyle = cssVar("--ink-3", "#8a877e");
      ctx.font = "10px 'JetBrains Mono', monospace";
      ctx.fillText("world (auto)", this.sx(ex.world[2 * H]) + 4, this.sy(ex.world[2 * V + 1]) + 12);
    }
    for (const t of ex.tallyBoxes || []) {
      if (!t.box) continue;
      if (t.box[2 * D] > this.slice + 1e-9 || t.box[2 * D + 1] < this.slice - 1e-9) {
        ctx.globalAlpha = 0.35;
      }
      ctx.setLineDash([7, 4]);
      ctx.lineWidth = t.active ? 2 : 1.2;
      ctx.strokeStyle = cssVar("--ok", "#1f6b3f");
      ctx.strokeRect(...rectOf(t.box));
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = "10.5px 'JetBrains Mono', monospace";
      ctx.fillText(t.label, this.sx(t.box[2 * H]) + 4, this.sy(t.box[2 * V]) - 5);
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([]);
    for (const src of ex.sources || []) this._source(src);
    ctx.restore();
  }

  // 線源の向きを画面の横・縦に落とす。奥行き方向（ほぼ点に見える）なら null
  _dirOnView(s, H, V) {
    const cz = Number(s.dir), side = s.phi === undefined ? 0 : Math.sqrt(Math.max(0, 1 - cz * cz));
    const phi = (Number(s.phi) || 0) * Math.PI / 180;
    const d = [side * Math.cos(phi), side * Math.sin(phi), cz];
    return Math.hypot(d[H], d[V]) > 0.05 ? [d[H], d[V]] : null;
  }

  // 宇宙線: 空（+z）がどちらかを、画面の端に固定して示す
  _sky(view) {
    const ctx = this.ctx, W = this.W, H = this.H;
    ctx.setLineDash([]);
    ctx.font = "600 12px 'Noto Sans JP', sans-serif";
    // 図形に重なっても読めるよう、下地をつける
    const text = (t, x, y) => {
      const w = ctx.measureText(t).width;
      ctx.save(); ctx.fillStyle = cssVar("--panel", "#fff"); ctx.fillRect(x - w - 5, y - 13, w + 10, 18); ctx.restore();
      ctx.fillText(t, x, y);
    };
    ctx.textAlign = "right";
    if (view.h === "z") {
      text("空（真上）", W - 12, 50);
      this._arrow(W - 12, 66, W - 62, 66);
    } else if (view.v === "z") {
      text("空（真上）", W - 34, 50);
      this._arrow(W - 18, 32, W - 18, 82);
    } else text("真上から見た図", W - 12, 50);
  }

  _source(s) {
    if (!s.s_type) return;
    const ctx = this.ctx, view = this.view;
    const H = AX[view.h], V = AX[view.v];
    const col = cssVar("--bad", "#a02a20");
    ctx.save();
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2;
    const st = Number(s.s_type);
    const c = [Number(s.x0) || 0, Number(s.y0) || 0, Number(s.z0) || 0];
    let lo = [...c], hi = [...c];
    if (st === 1) { const r = Number(s.r0) || 0; lo = [c[0] - r, c[1] - r, c[2]]; hi = [c[0] + r, c[1] + r, Number(s.z1)]; }
    if (st === 2) { lo = [Number(s.x0), Number(s.y0), Number(s.z0)]; hi = [Number(s.x1), Number(s.y1), Number(s.z1)]; }
    if (st === 3) { const f = [Number(s.x1) || 0, Number(s.y1) || 0, Number(s.z1) || 0]; lo = c.map((q, k) => q - f[k] / 2); hi = c.map((q, k) => q + f[k] / 2); }
    if (st === 13) { const r = (Number(s.r1) || 0) / 2; lo = [c[0] - r, c[1] - r, c[2]]; hi = [c[0] + r, c[1] + r, Number(s.z1 ?? s.z0)]; }
    if (st === 9) {
      const r2 = Number(s.r2) || 0, r1 = Number(s.r1) || 0;
      ctx.setLineDash([4, 3]);
      for (const rr of [r2, r1]) if (rr > 0) { ctx.beginPath(); ctx.arc(this.sx(c[H]), this.sy(c[V]), rr * this.cam.scale, 0, 2 * Math.PI); ctx.stroke(); }
      if (s.kind === "cosmic") this._sky(view);
      ctx.restore();
      return;
    }
    const x0 = this.sx(lo[H]), x1 = this.sx(hi[H]), y0 = this.sy(hi[V]), y1 = this.sy(lo[V]);
    if (Math.abs(x1 - x0) < 2 && Math.abs(y1 - y0) < 2) {
      ctx.beginPath(); ctx.arc(x0, y0, 4, 0, 2 * Math.PI); ctx.fill();
    } else {
      ctx.globalAlpha = 0.25; ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.max(2, Math.abs(x1 - x0)), Math.max(2, Math.abs(y1 - y0)));
      ctx.globalAlpha = 1; ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.max(2, Math.abs(x1 - x0)), Math.max(2, Math.abs(y1 - y0)));
    }
    // 方向（z 軸方向の余弦）
    const dir = s.dir;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const L = 48;
    if (dir === "all") {
      for (let a = 0; a < 8; a++) { const t = a * Math.PI / 4; this._arrow(cx, cy, cx + Math.cos(t) * 22, cy + Math.sin(t) * 22); }
    } else if (this._dirOnView(s, H, V)) {
      const [a, b] = this._dirOnView(s, H, V);
      this._arrow(cx, cy, cx + a * L, cy - b * L);
    } else {
      ctx.beginPath(); ctx.arc(cx, cy, 7, 0, 2 * Math.PI); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, 2, 0, 2 * Math.PI); ctx.fill();
    }
    ctx.font = "600 10.5px 'JetBrains Mono', monospace";
    ctx.fillText(`${s.proj}`, cx + 6, cy - 9);
    ctx.restore();
  }

  _arrow(x0, y0, x1, y1) {
    const ctx = this.ctx;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const a = Math.atan2(y1 - y0, x1 - x0);
    if (Math.hypot(x1 - x0, y1 - y0) < 3) return;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - 8 * Math.cos(a - 0.4), y1 - 8 * Math.sin(a - 0.4));
    ctx.lineTo(x1 - 8 * Math.cos(a + 0.4), y1 - 8 * Math.sin(a + 0.4));
    ctx.closePath(); ctx.fill();
  }

  _handles(body) {
    if (body.locked) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = cssVar("--panel", "#fff");
    ctx.strokeStyle = cssVar("--accent", "#0f5c8c");
    ctx.lineWidth = 1.5;
    for (const hd of handles(body, this.view, this.slice)) {
      const X = this.sx(hd.h), Y = this.sy(hd.v);
      ctx.fillRect(X - HANDLE_PX / 2 - 1, Y - HANDLE_PX / 2 - 1, HANDLE_PX + 2, HANDLE_PX + 2);
      ctx.strokeRect(X - HANDLE_PX / 2 - 1, Y - HANDLE_PX / 2 - 1, HANDLE_PX + 2, HANDLE_PX + 2);
    }
    ctx.restore();
  }

  _rubber() {
    const dr = this.drag;
    if (!dr || !dr.rubber) return;
    const ctx = this.ctx;
    const [h0, v0, h1, v1] = dr.rubber;
    ctx.save();
    ctx.strokeStyle = cssVar("--accent", "#0f5c8c");
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.5;
    const X0 = this.sx(h0), Y0 = this.sy(v0), X1 = this.sx(h1), Y1 = this.sy(v1);
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.fillStyle = cssVar("--accent", "#0f5c8c");
    if (dr.kind === "circle" || dr.kind === "measure" || dr.kind === "source") {
      ctx.beginPath(); ctx.moveTo(X0, Y0); ctx.lineTo(X1, Y1); ctx.stroke();
      const L = Math.hypot(h1 - h0, v1 - v0);
      if (dr.kind === "circle") { ctx.beginPath(); ctx.arc(X0, Y0, L * this.cam.scale, 0, 2 * Math.PI); ctx.stroke(); }
      ctx.fillText(`${dr.kind === "measure" ? "L" : "R"} = ${fmtNum(L, 5)} cm`, X1 + 8, Y1 - 8);
    } else {
      ctx.strokeRect(Math.min(X0, X1), Math.min(Y0, Y1), Math.abs(X1 - X0), Math.abs(Y1 - Y0));
      ctx.fillText(`${fmtNum(Math.abs(h1 - h0), 5)} × ${fmtNum(Math.abs(v1 - v0), 5)} cm`, Math.max(X0, X1) + 6, Math.min(Y0, Y1) - 6);
    }
    ctx.restore();
  }

  // ------------------------------------------------ 当たり判定

  bodyAt(X, Y, skip = 0) {
    // 画面座標 (X, Y) にある body を前面から順に（skip 個飛ばして）返す
    const view = this.view;
    const pt = to3(view, this.wh(X), this.wv(Y), this.slice);
    const hits = [];
    const bodies = this.host.project().bodies;
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i];
      if (b.hidden || !validBody(b)) continue;
      if (compile(b)(pt[0], pt[1], pt[2])) hits.push(b);
    }
    if (!hits.length) return null;
    return hits[skip % hits.length];
  }

  handleAt(X, Y) {
    const sel = this.host.project().bodies.find(b => b.id === this.host.selected());
    if (!sel || sel.locked || sel.hidden) return null;
    for (const hd of handles(sel, this.view, this.slice)) {
      if (Math.abs(this.sx(hd.h) - X) <= HANDLE_PX + 2 && Math.abs(this.sy(hd.v) - Y) <= HANDLE_PX + 2) return { body: sel, hd };
    }
    return null;
  }

  // ------------------------------------------------ 入力

  _bind() {
    const cv = this.cv;
    cv.addEventListener("contextmenu", e => e.preventDefault());
    cv.addEventListener("wheel", e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const X = e.clientX - r.left, Y = e.clientY - r.top;
      const h = this.wh(X), v = this.wv(Y);
      const f = Math.exp(-e.deltaY * 0.0015);
      this.cam.scale = Math.min(1e5, Math.max(1e-3, this.cam.scale * f));
      this.cam.ch = h - (X - this.W / 2) / this.cam.scale;
      this.cam.cv = v + (Y - this.H / 2) / this.cam.scale;
      this.invalidate();
    }, { passive: false });

    cv.addEventListener("pointerdown", e => this._down(e));
    cv.addEventListener("pointermove", e => this._move(e));
    cv.addEventListener("pointerup", e => this._up(e));
    cv.addEventListener("pointercancel", e => this._up(e));
    cv.addEventListener("pointerleave", () => { this.host.hover(null); });
    cv.addEventListener("dblclick", e => {
      const r = cv.getBoundingClientRect();
      const b = this.bodyAt(e.clientX - r.left, e.clientY - r.top);
      if (b) this.host.focusProps && this.host.focusProps(b.id);
    });
  }

  _pos(e) {
    const r = this.cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  _down(e) {
    const [X, Y] = this._pos(e);
    this.cv.setPointerCapture(e.pointerId);
    const h = this.wh(X), v = this.wv(Y);
    // パン: 中ボタン・右ボタン・スペース押下
    if (e.button === 1 || e.button === 2 || this.spaceDown) {
      this.drag = { kind: "pan", X, Y, ch: this.cam.ch, cv: this.cam.cv };
      this.cv.style.cursor = "grabbing";
      return;
    }
    const sh = this.snapV(h, e), sv = this.snapV(v, e);
    if (this.tool === "select") {
      const hh = this.handleAt(X, Y);
      if (hh) {
        this.host.begin();
        this.drag = { kind: "handle", body: hh.body, hd: hh.hd };
        this.lowres = true;
        return;
      }
      // 同じ場所を続けてクリックすると奥の body に切り替わる
      const same = this._lastClick && Math.hypot(this._lastClick[0] - X, this._lastClick[1] - Y) < 3;
      this._clickDepth = same ? (this._clickDepth || 0) + 1 : 0;
      this._lastClick = [X, Y];
      const cur = this.host.project().bodies.find(b => b.id === this.host.selected());
      let b = this.bodyAt(X, Y, this._clickDepth);
      // 選択中の body の上で押したら（奥でも）そのまま移動
      if (!same && cur && !cur.hidden && validBody(cur)) {
        const pt = to3(this.view, h, v, this.slice);
        if (compile(cur)(pt[0], pt[1], pt[2])) b = cur;
      }
      this.host.select(b ? b.id : null);
      if (b && !b.locked) {
        this.host.begin();
        this.drag = { kind: "move", body: b, h0: h, v0: v, p0: b.p.slice(), moved: false };
        this.lowres = true;
      }
      return;
    }
    if (["rpp", "rcc", "trc", "ell", "tally"].includes(this.tool)) {
      this.drag = { kind: "rect", rubber: [sh, sv, sh, sv] };
      return;
    }
    if (this.tool === "sph") { this.drag = { kind: "circle", rubber: [sh, sv, sh, sv] }; return; }
    if (this.tool === "measure") { this.drag = { kind: "measure", rubber: [h, v, h, v] }; return; }
    if (this.tool === "source") { this.drag = { kind: "source", rubber: [sh, sv, sh, sv] }; return; }
  }

  _move(e) {
    const [X, Y] = this._pos(e);
    const h = this.wh(X), v = this.wv(Y);
    this.mouse = [X, Y];
    const dr = this.drag;
    if (!dr) {
      // ホバー情報
      const b = this.bodyAt(X, Y);
      this.host.hover({ h, v, view: this.view, slice: this.slice, body: b });
      if (this.tool === "select") this.cv.style.cursor = this.handleAt(X, Y) ? "pointer" : (b ? "move" : "default");
      return;
    }
    // ボタンが離れているのに pointerup を取りこぼした場合はドラッグを終える
    if (dr.kind !== "pan" && !(e.buttons & 1)) { this._up(e); return; }
    if (dr.kind === "pan") {
      this.cam.ch = dr.ch - (X - dr.X) / this.cam.scale;
      this.cam.cv = dr.cv + (Y - dr.Y) / this.cam.scale;
      this.invalidate();
      return;
    }
    const sh = this.snapV(h, e), sv = this.snapV(v, e);
    if (dr.kind === "handle") {
      const q = dr.body.p.map(Number);
      dr.hd.set(q, sh, sv);
      dr.body.p = q;
      if (dr.body.type === "RPP") {   // 最小・最大が入れ替わったら直す
        for (let k = 0; k < 3; k++) if (q[2 * k] > q[2 * k + 1]) [q[2 * k], q[2 * k + 1]] = [q[2 * k + 1], q[2 * k]];
      }
      this.host.change();
      this.invalidate();
      return;
    }
    if (dr.kind === "move") {
      const dh = this.snapV(h - dr.h0, e), dv = this.snapV(v - dr.v0, e);
      const d = to3(this.view, dh, dv, 0);
      dr.body.p = translate({ ...dr.body, p: dr.p0 }, d);
      dr.moved = true;
      this.host.change();
      this.invalidate();
      return;
    }
    if (dr.rubber) {
      dr.rubber[2] = dr.kind === "measure" ? h : sh;
      dr.rubber[3] = dr.kind === "measure" ? v : sv;
      this.host.hover({ h, v, view: this.view, slice: this.slice, body: null });
      this.invalidate();
    }
  }

  _up(e) {
    const dr = this.drag;
    this.drag = null;
    this.lowres = false;
    if (this.tool === "select") this.cv.style.cursor = "default";
    if (!dr) return;
    if (dr.kind === "handle" || (dr.kind === "move" && dr.moved)) { this.host.commit(); this.invalidate(); return; }
    if (dr.kind === "move") { this.host.cancel && this.host.cancel(); this.invalidate(); return; }
    if (dr.rubber && this.host.create) {
      const [h0, v0, h1, v1] = dr.rubber;
      if (dr.kind !== "measure") this.host.create(this.tool, { h0, v0, h1, v1, view: this.view, slice: this.slice, shift: e.shiftKey });
      if (dr.kind === "measure") { this._measure = dr.rubber; }
    }
    this.invalidate();
  }
}
