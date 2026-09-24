// タリー結果のブラウザ内プロット（canvas）。
//   Heatmap : 2D ブロック。対数/線形、カラーマップ、範囲、gshow の境界線、ホバーで値と誤差
//   Chart1D : 1D ブロック・ラインプロファイル・複数ランの重ね描き。誤差棒、対数軸

const CMAPS = {
  viridis: ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"],
  turbo: ["#30123b", "#4662d7", "#36aaf9", "#1ae4b6", "#72fe5e", "#c8ef34", "#faba39", "#f66b19", "#ca2a04", "#7a0403"],
  angel: ["#0000ff", "#0080ff", "#00ffff", "#00ff80", "#00ff00", "#80ff00", "#ffff00", "#ffc000", "#ff8000", "#ff0000"],
  magma: ["#000004", "#180f3d", "#440f76", "#721f81", "#9e2f7f", "#cd4071", "#f1605d", "#fd9668", "#feca8d", "#fcfdbf"],
  gray: ["#000000", "#ffffff"],
};
export const CMAP_NAMES = Object.keys(CMAPS);

function hex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function makeLut(name) {
  const stops = CMAPS[name] || CMAPS.viridis;
  const rgb = stops.map(hex);
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255 * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(t)), f = t - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = Math.round(rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f);
  }
  return lut;
}

function cssVar(n, f) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f; }

export function fmtE(x) {
  if (x === null || x === undefined || !Number.isFinite(x)) return "–";
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1e-3 && a < 1e5) return String(Number(x.toPrecision(4)));
  return x.toExponential(3);
}

function niceTicks(lo, hi, n = 6) {
  const span = hi - lo || 1;
  const raw = span / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function logTicks(lo, hi) {
  const out = [];
  for (let e = Math.ceil(Math.log10(lo)); e <= Math.floor(Math.log10(hi)); e++) out.push(Math.pow(10, e));
  return out;
}

function setupCanvas(cv) {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.max(10, Math.floor(r.width * dpr));
  cv.height = Math.max(10, Math.floor(r.height * dpr));
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W: r.width, H: r.height };
}

// ------------------------------------------------------------------ Heatmap

export class Heatmap {
  constructor(canvas, { onHover, onClick } = {}) {
    this.cv = canvas;
    this.opts = { log: true, cmap: "turbo", lo: null, hi: null, boundary: true, aspect: true };
    this.onHover = onHover; this.onClick = onClick;
    canvas.addEventListener("pointermove", e => this._hover(e));
    canvas.addEventListener("pointerleave", () => { this.hoverPt = null; this.draw(); onHover && onHover(null); });
    canvas.addEventListener("click", e => { const q = this._at(e); if (q && onClick) onClick(q); });
    this._ro = new ResizeObserver(() => this.draw());
    this._ro.observe(canvas);
  }

  set(block, opts = {}) {
    this.b = block;
    Object.assign(this.opts, opts);
    // 行を y 昇順に並べ直す
    const z = block.z.map(r => r.slice());
    let y0 = block.y0, y1 = block.y1;
    const err = block.err ? block.err.map(r => r.slice()) : null;
    if (y0 > y1) { z.reverse(); err && err.reverse(); [y0, y1] = [y1, y0]; }
    this.z = z; this.err = err;
    this.dx = Math.abs(block.dx); this.dy = Math.abs(block.dy);
    this.ext = [block.x0 - this.dx / 2, block.x1 + this.dx / 2, y0 - this.dy / 2, y1 + this.dy / 2];
    this.ys0 = y0;
    let mx = -Infinity, mnpos = Infinity, mn = Infinity;
    for (const r of z) for (const v of r) { if (v > mx) mx = v; if (v > 0 && v < mnpos) mnpos = v; if (v < mn) mn = v; }
    this.max = mx; this.minpos = mnpos; this.min = mn;
    this.draw();
  }

  range() {
    const o = this.opts;
    if (o.log) {
      const hi = o.hi ?? this.max;
      const lo = o.lo ?? Math.max(this.minpos, hi * 1e-6);
      return [lo, hi];
    }
    return [o.lo ?? Math.min(0, this.min), o.hi ?? this.max];
  }

  _layout(W, H) {
    const L = 58, R = 84, T = 14, B = 40;
    let pw = W - L - R, ph = H - T - B;
    const [x0, x1, y0, y1] = this.ext;
    if (this.opts.aspect) {
      const s = Math.min(pw / (x1 - x0), ph / (y1 - y0));
      pw = s * (x1 - x0); ph = s * (y1 - y0);
    }
    return { L, T, pw, ph };
  }

  draw() {
    if (!this.b) return;
    const { ctx, W, H } = setupCanvas(this.cv);
    ctx.clearRect(0, 0, W, H);
    const { L, T, pw, ph } = this._layout(W, H);
    this.lay = { L, T, pw, ph };
    const nx = this.z[0].length, ny = this.z.length;
    const [lo, hi] = this.range();
    const lut = makeLut(this.opts.cmap);
    const img = new ImageData(nx, ny);
    const llo = Math.log10(lo), lhi = Math.log10(hi);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = this.z[ny - 1 - j][i];
      const o = (j * nx + i) * 4;
      let t;
      if (this.opts.log) t = v > 0 ? (Math.log10(v) - llo) / (lhi - llo) : -1;
      else t = (v - lo) / (hi - lo || 1);
      if (t < 0 || (this.opts.log && v <= 0)) { img.data[o + 3] = 0; continue; }
      const k = Math.max(0, Math.min(255, Math.round(t * 255)));
      img.data[o] = lut[k * 3]; img.data[o + 1] = lut[k * 3 + 1]; img.data[o + 2] = lut[k * 3 + 2]; img.data[o + 3] = 255;
    }
    const off = document.createElement("canvas");
    off.width = nx; off.height = ny;
    off.getContext("2d").putImageData(img, 0, 0);
    ctx.fillStyle = cssVar("--panel", "#fff");
    ctx.fillRect(L, T, pw, ph);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, L, T, pw, ph);
    const [x0, x1, y0, y1] = this.ext;
    const X = x => L + (x - x0) / (x1 - x0) * pw;
    const Y = y => T + ph - (y - y0) / (y1 - y0) * ph;
    this.X = X; this.Y = Y;
    // gshow の境界線
    if (this.opts.boundary && this.b.boundary) {
      ctx.save();
      ctx.beginPath(); ctx.rect(L, T, pw, ph); ctx.clip();
      ctx.strokeStyle = "rgba(0,0,0,.75)"; ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (const s of this.b.boundary) { ctx.moveTo(X(s[0]), Y(s[1])); ctx.lineTo(X(s[2]), Y(s[3])); }
      ctx.stroke();
      ctx.restore();
    }
    // 枠と目盛り
    const ink = cssVar("--ink-2", "#55534c");
    ctx.strokeStyle = ink; ctx.lineWidth = 1;
    ctx.strokeRect(L + 0.5, T + 0.5, pw, ph);
    ctx.fillStyle = ink; ctx.font = "10.5px 'JetBrains Mono', monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (const t of niceTicks(x0, x1, Math.max(3, pw / 70))) { ctx.fillText(fmtE(t), X(t), T + ph + 5); ctx.fillRect(X(t), T + ph, 1, 4); }
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (const t of niceTicks(y0, y1, Math.max(3, ph / 50))) { ctx.fillText(fmtE(t), L - 6, Y(t)); ctx.fillRect(L - 4, Y(t), 4, 1); }
    ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    ctx.font = "11px 'Noto Sans JP', sans-serif";
    ctx.fillText(this.b.xlabel || "", L + pw / 2, T + ph + 34);
    ctx.save(); ctx.translate(14, T + ph / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(this.b.ylabel || "", 0, 0); ctx.restore();
    // カラーバー
    const cbx = L + pw + 16, cbw = 12;
    for (let i = 0; i < ph; i++) {
      const k = Math.round((1 - i / ph) * 255);
      ctx.fillStyle = `rgb(${lut[k * 3]},${lut[k * 3 + 1]},${lut[k * 3 + 2]})`;
      ctx.fillRect(cbx, T + i, cbw, 1.5);
    }
    ctx.strokeStyle = ink; ctx.strokeRect(cbx + 0.5, T + 0.5, cbw, ph);
    ctx.fillStyle = ink; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.font = "10px 'JetBrains Mono', monospace";
    const ticks = this.opts.log ? logTicks(lo, hi) : niceTicks(lo, hi, 5);
    for (const t of ticks) {
      const f = this.opts.log ? (Math.log10(t) - llo) / (lhi - llo) : (t - lo) / (hi - lo);
      ctx.fillText(this.opts.log ? `1e${Math.round(Math.log10(t))}` : fmtE(t), cbx + cbw + 4, T + ph - f * ph);
    }
    // ホバー位置
    if (this.hoverPt) {
      ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 1;
      ctx.strokeRect(X(this.hoverPt.xc - this.dx / 2), Y(this.hoverPt.yc + this.dy / 2), this.dx / (x1 - x0) * pw, this.dy / (y1 - y0) * ph);
    }
  }

  _at(e) {
    if (!this.lay) return null;
    const r = this.cv.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const { L, T, pw, ph } = this.lay;
    if (px < L || px > L + pw || py < T || py > T + ph) return null;
    const [x0, x1, y0, y1] = this.ext;
    const x = x0 + (px - L) / pw * (x1 - x0);
    const y = y0 + (T + ph - py) / ph * (y1 - y0);
    const i = Math.min(this.z[0].length - 1, Math.floor((x - x0) / this.dx));
    const j = Math.min(this.z.length - 1, Math.floor((y - y0) / this.dy));
    return { x, y, i, j, xc: x0 + (i + 0.5) * this.dx, yc: y0 + (j + 0.5) * this.dy,
      v: this.z[j][i], err: this.err ? this.err[j][i] : null };
  }

  _hover(e) {
    const q = this._at(e);
    this.hoverPt = q;
    this.draw();
    this.onHover && this.onHover(q);
  }

  // クリックした点を通る横・縦のプロファイル
  profile(q, dir) {
    if (dir === "h") {
      const xs = this.z[0].map((_, i) => this.ext[0] + (i + 0.5) * this.dx);
      return { x: xs, y: this.z[q.j].slice(), err: this.err ? this.err[q.j].slice() : null, label: `${this.b.ylabel} = ${fmtE(q.yc)}`, xlabel: this.b.xlabel };
    }
    const ys = this.z.map((_, j) => this.ext[2] + (j + 0.5) * this.dy);
    return { x: ys, y: this.z.map(r => r[q.i]), err: this.err ? this.err.map(r => r[q.i]) : null, label: `${this.b.xlabel} = ${fmtE(q.xc)}`, xlabel: this.b.ylabel };
  }
}

// ------------------------------------------------------------------ 1D

const SERIES_COLORS = ["#0f5c8c", "#c2410c", "#15803d", "#7c3aed", "#b91c1c", "#0e7490", "#a16207", "#be185d", "#4d7c0f", "#475569"];

export class Chart1D {
  constructor(canvas) {
    this.cv = canvas;
    this.series = [];
    this.opts = { logy: true, logx: false, xlabel: "", ylabel: "", errors: true };
    canvas.addEventListener("pointermove", e => { const r = canvas.getBoundingClientRect(); this.mx = e.clientX - r.left; this.draw(); });
    canvas.addEventListener("pointerleave", () => { this.mx = null; this.draw(); });
    this._ro = new ResizeObserver(() => this.draw());
    this._ro.observe(canvas);
  }

  set(series, opts = {}) {
    this.series = series.map((s, k) => ({ color: SERIES_COLORS[k % SERIES_COLORS.length], ...s }));
    Object.assign(this.opts, opts);
    this.draw();
  }

  draw() {
    const { ctx, W, H } = setupCanvas(this.cv);
    ctx.clearRect(0, 0, W, H);
    if (!this.series.length) return;
    const L = 64, R = 14, T = 12, B = 40;
    const pw = W - L - R, ph = H - T - B;
    const o = this.opts;
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const s of this.series) {
      s.x.forEach((x, i) => {
        const x2 = s.xhi ? s.xhi[i] : x;
        if (!(o.logx && x <= 0)) { xmin = Math.min(xmin, x); }
        xmax = Math.max(xmax, x2);
        const y = s.y[i];
        if (y === null || !Number.isFinite(y)) return;
        if (o.logy && y <= 0) return;
        ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
      });
    }
    if (!Number.isFinite(ymin)) { ymin = o.logy ? 1e-10 : 0; ymax = 1; }
    if (o.logy) { ymin = Math.max(ymin, ymax * 1e-8); ymin = Math.pow(10, Math.floor(Math.log10(ymin))); ymax = Math.pow(10, Math.ceil(Math.log10(ymax))); if (ymin === ymax) ymin /= 10; }
    else { const pad = (ymax - ymin) * 0.06 || Math.abs(ymax) * 0.1 || 1; ymin = Math.min(0, ymin - pad); ymax += pad; }
    if (o.logx && xmin <= 0) xmin = xmax * 1e-6;
    if (xmin === xmax) { xmin -= 1; xmax += 1; }
    const X = x => L + (o.logx ? (Math.log10(x) - Math.log10(xmin)) / (Math.log10(xmax) - Math.log10(xmin)) : (x - xmin) / (xmax - xmin)) * pw;
    const Y = y => T + ph - (o.logy ? (Math.log10(Math.max(y, ymin)) - Math.log10(ymin)) / (Math.log10(ymax) - Math.log10(ymin)) : (y - ymin) / (ymax - ymin)) * ph;
    const ink = cssVar("--ink-2", "#55534c");
    const grid = cssVar("--rule", "#e3e0d8");
    ctx.font = "10.5px 'JetBrains Mono', monospace";
    // グリッドと目盛り
    ctx.strokeStyle = grid; ctx.fillStyle = ink; ctx.lineWidth = 1;
    const yt = o.logy ? logTicks(ymin, ymax) : niceTicks(ymin, ymax, 5);
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (const t of yt) { ctx.beginPath(); ctx.moveTo(L, Y(t) + 0.5); ctx.lineTo(L + pw, Y(t) + 0.5); ctx.stroke(); ctx.fillText(o.logy ? `1e${Math.round(Math.log10(t))}` : fmtE(t), L - 6, Y(t)); }
    const xt = o.logx ? logTicks(xmin, xmax) : niceTicks(xmin, xmax, Math.max(3, pw / 80));
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (const t of xt) { ctx.beginPath(); ctx.moveTo(X(t) + 0.5, T); ctx.lineTo(X(t) + 0.5, T + ph); ctx.stroke(); ctx.fillText(fmtE(t), X(t), T + ph + 5); }
    ctx.strokeStyle = ink; ctx.strokeRect(L + 0.5, T + 0.5, pw, ph);
    ctx.font = "11px 'Noto Sans JP', sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(o.xlabel || "", L + pw / 2, H - 4);
    ctx.save(); ctx.translate(13, T + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = "middle"; ctx.fillText(o.ylabel || "", 0, 0); ctx.restore();
    // 系列
    ctx.save(); ctx.beginPath(); ctx.rect(L, T, pw, ph); ctx.clip();
    for (const s of this.series) {
      ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = 1.6;
      ctx.beginPath();
      let pen = false;
      s.x.forEach((x, i) => {
        const y = s.y[i];
        if (y === null || !Number.isFinite(y) || (o.logy && y <= 0) || (o.logx && x <= 0)) { pen = false; return; }
        if (s.xhi) {
          const x2 = s.xhi[i];
          if (!pen) { ctx.moveTo(X(x), Y(y)); pen = true; } else ctx.lineTo(X(x), Y(y));
          ctx.lineTo(X(x2), Y(y));
        } else {
          if (!pen) { ctx.moveTo(X(x), Y(y)); pen = true; } else ctx.lineTo(X(x), Y(y));
        }
      });
      ctx.stroke();
      if (o.errors && s.err) {
        ctx.globalAlpha = 0.55; ctx.lineWidth = 1;
        s.x.forEach((x, i) => {
          const y = s.y[i], e = s.err[i];
          if (!y || !e || (o.logy && y <= 0)) return;
          const xc = s.xhi ? (o.logx ? Math.sqrt(x * s.xhi[i]) : (x + s.xhi[i]) / 2) : x;
          ctx.beginPath(); ctx.moveTo(X(xc), Y(Math.max(y * (1 - e), o.logy ? ymin : -Infinity))); ctx.lineTo(X(xc), Y(y * (1 + e))); ctx.stroke();
        });
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
    // 凡例
    if (this.series.length > 1 || this.series[0].name) {
      ctx.font = "11px 'Noto Sans JP', sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      let yy = T + 12;
      const lw = Math.max(...this.series.map(s => ctx.measureText(s.name || "").width)) + 30;
      ctx.fillStyle = cssVar("--panel", "#fff"); ctx.globalAlpha = 0.85;
      ctx.fillRect(L + pw - lw - 6, T + 4, lw, this.series.length * 16 + 6);
      ctx.globalAlpha = 1;
      for (const s of this.series) {
        ctx.fillStyle = s.color; ctx.fillRect(L + pw - lw, yy - 1, 16, 3);
        ctx.fillStyle = ink; ctx.fillText(s.name || "", L + pw - lw + 21, yy);
        yy += 16;
      }
    }
    // ホバー読み取り
    if (this.mx != null && this.mx >= L && this.mx <= L + pw) {
      const xv = o.logx ? Math.pow(10, Math.log10(xmin) + (this.mx - L) / pw * (Math.log10(xmax) - Math.log10(xmin))) : xmin + (this.mx - L) / pw * (xmax - xmin);
      ctx.strokeStyle = cssVar("--ink-3", "#8a877e"); ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(this.mx + 0.5, T); ctx.lineTo(this.mx + 0.5, T + ph); ctx.stroke(); ctx.setLineDash([]);
      const lines = [`x = ${fmtE(xv)}`];
      for (const s of this.series) {
        let k = -1;
        for (let i = 0; i < s.x.length; i++) {
          const a = s.x[i], b = s.xhi ? s.xhi[i] : (i + 1 < s.x.length ? (s.x[i] + s.x[i + 1]) / 2 : Infinity);
          const a0 = s.xhi ? a : (i > 0 ? (s.x[i - 1] + s.x[i]) / 2 : -Infinity);
          if (xv >= a0 && xv < b) { k = i; break; }
        }
        if (k >= 0) lines.push(`${s.name ? s.name + ": " : ""}${fmtE(s.y[k])}${s.err && s.err[k] ? ` ±${(s.err[k] * 100).toFixed(1)}%` : ""}`);
      }
      ctx.font = "10.5px 'JetBrains Mono', monospace"; ctx.textAlign = "left"; ctx.textBaseline = "top";
      const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 12;
      const bx = this.mx + 10 + w > L + pw ? this.mx - w - 10 : this.mx + 10;
      ctx.fillStyle = cssVar("--panel", "#fff"); ctx.globalAlpha = 0.92;
      ctx.fillRect(bx, T + ph - lines.length * 15 - 12, w, lines.length * 15 + 6);
      ctx.globalAlpha = 1; ctx.fillStyle = cssVar("--ink", "#1a1a17");
      lines.forEach((l, i) => ctx.fillText(l, bx + 6, T + ph - lines.length * 15 - 9 + i * 15));
    }
  }
}

export function blockToSeries(blk, prefix = "") {
  return blk.series.map(s => ({
    name: prefix ? (blk.series.length > 1 ? `${prefix} ${s.name}` : prefix) : s.name,
    x: blk.x, xhi: blk.edges ? blk.x_hi : null, y: s.y, err: s.err,
  }));
}
