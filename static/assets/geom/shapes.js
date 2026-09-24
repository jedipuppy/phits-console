// 形状（マクロボディ）の定義・内外判定・外接直方体。
// サーバ側 phitscon/inpgen.py と同じ約束で書く（配列の後ろほど優先 = 前面）。

export const BODY_TYPES = {
  RPP: { label: "直方体 RPP", params: ["xmin", "xmax", "ymin", "ymax", "zmin", "zmax"] },
  SPH: { label: "球 SPH", params: ["x", "y", "z", "R"] },
  RCC: { label: "円柱 RCC", params: ["x", "y", "z", "hx", "hy", "hz", "R"] },
  TRC: { label: "円錐台 TRC", params: ["x", "y", "z", "hx", "hy", "hz", "R1", "R2"] },
  BOX: { label: "任意直方体 BOX", params: ["x", "y", "z", "a1x", "a1y", "a1z", "a2x", "a2y", "a2z", "a3x", "a3y", "a3z"] },
  ELL: { label: "回転楕円体 ELL", params: ["x", "y", "z", "ax", "ay", "az", "r"] },
};

export const PARAM_HELP = {
  RPP: "各軸の最小・最大 [cm]",
  SPH: "中心 (x, y, z) と半径 R [cm]",
  RCC: "底面の中心 (x, y, z)、高さベクトル (hx, hy, hz)、半径 R [cm]",
  TRC: "底面の中心、高さベクトル、底面の半径 R1、上面の半径 R2 [cm]",
  BOX: "頂点 (x, y, z) と 3 本の辺ベクトル a1, a2, a3 [cm]",
  ELL: "中心、長軸ベクトル（長さ = 長半径）、短半径 r [cm]",
};

const AX = { x: 0, y: 1, z: 2 };
export { AX };

function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function norm(a) { return Math.sqrt(dot(a, a)); }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// 形状ごとに前計算して、点の内外判定を速くする
export function compile(body) {
  const p = body.p.map(Number);
  const t = body.type;
  if (t === "RPP") {
    const [x0, x1, y0, y1, z0, z1] = p;
    return (x, y, z) => x > x0 && x < x1 && y > y0 && y < y1 && z > z0 && z < z1;
  }
  if (t === "SPH") {
    const [cx, cy, cz, r] = p; const r2 = r * r;
    return (x, y, z) => { const dx = x - cx, dy = y - cy, dz = z - cz; return dx * dx + dy * dy + dz * dz < r2; };
  }
  if (t === "RCC" || t === "TRC") {
    const b = [p[0], p[1], p[2]], h = [p[3], p[4], p[5]];
    const r1 = p[6], r2 = t === "TRC" ? p[7] : p[6];
    const hh = dot(h, h) || 1;
    return (x, y, z) => {
      const d = [x - b[0], y - b[1], z - b[2]];
      const s = dot(d, h) / hh;
      if (s <= 0 || s >= 1) return false;
      const px = d[0] - s * h[0], py = d[1] - s * h[1], pz = d[2] - s * h[2];
      const r = r1 + (r2 - r1) * s;
      return px * px + py * py + pz * pz < r * r;
    };
  }
  if (t === "BOX") {
    const v = [p[0], p[1], p[2]];
    const a = [[p[3], p[4], p[5]], [p[6], p[7], p[8]], [p[9], p[10], p[11]]];
    // 斜交座標の係数を出すための逆行列
    const m = [a[0], a[1], a[2]];
    const det = dot(m[0], cross(m[1], m[2])) || 1e-30;
    const inv = [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])].map(r => r.map(q => q / det));
    return (x, y, z) => {
      const d = [x - v[0], y - v[1], z - v[2]];
      for (let k = 0; k < 3; k++) { const c = dot(inv[k], d); if (c <= 0 || c >= 1) return false; }
      return true;
    };
  }
  if (t === "ELL") {
    const c = [p[0], p[1], p[2]], A = [p[3], p[4], p[5]], r = p[6];
    const a = norm(A) || 1; const u = A.map(q => q / a);
    return (x, y, z) => {
      const d = [x - c[0], y - c[1], z - c[2]];
      const s = dot(d, u); const perp2 = dot(d, d) - s * s;
      return (s * s) / (a * a) + perp2 / (r * r) < 1;
    };
  }
  return () => false;
}

export function bbox(body) {
  const p = body.p.map(Number); const t = body.type;
  if (t === "RPP") return p.slice(0, 6);
  if (t === "SPH") return [p[0] - p[3], p[0] + p[3], p[1] - p[3], p[1] + p[3], p[2] - p[3], p[2] + p[3]];
  if (t === "RCC" || t === "TRC") {
    const h = [p[3], p[4], p[5]]; const L = norm(h) || 1;
    const r1 = p[6], r2 = t === "TRC" ? p[7] : p[6];
    const out = [];
    for (let k = 0; k < 3; k++) {
      const s = Math.sqrt(Math.max(0, 1 - (h[k] / L) ** 2));
      out.push(Math.min(p[k] - r1 * s, p[k] + h[k] - r2 * s), Math.max(p[k] + r1 * s, p[k] + h[k] + r2 * s));
    }
    return out;
  }
  if (t === "BOX") {
    const out = [];
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let l = 0; l < 2; l++) {
        const q = p[k] + i * p[3 + k] + j * p[6 + k] + l * p[9 + k];
        lo = Math.min(lo, q); hi = Math.max(hi, q);
      }
      out.push(lo, hi);
    }
    return out;
  }
  if (t === "ELL") {
    const A = [p[3], p[4], p[5]]; const a = norm(A) || 1; const r = p[6];
    const out = [];
    for (let k = 0; k < 3; k++) {
      const u = A[k] / a; const e = Math.sqrt(a * a * u * u + r * r * (1 - u * u));
      out.push(p[k] - e, p[k] + e);
    }
    return out;
  }
  return [0, 0, 0, 0, 0, 0];
}

export function unionBox(boxes) {
  const b = boxes.filter(Boolean);
  if (!b.length) return null;
  const o = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (const q of b) for (let k = 0; k < 3; k++) {
    o[2 * k] = Math.min(o[2 * k], q[2 * k]); o[2 * k + 1] = Math.max(o[2 * k + 1], q[2 * k + 1]);
  }
  return o;
}

export function validBody(body) {
  const p = body.p.map(Number);
  if (p.some(v => !Number.isFinite(v))) return false;
  const t = body.type;
  if (t === "RPP") return p[0] < p[1] && p[2] < p[3] && p[4] < p[5];
  if (t === "SPH") return p[3] > 0;
  if (t === "RCC") return p[6] > 0 && (p[3] || p[4] || p[5]);
  if (t === "TRC") return p[6] > 0 && p[7] >= 0 && (p[3] || p[4] || p[5]);
  if (t === "ELL") return p[6] > 0 && (p[3] || p[4] || p[5]);
  if (t === "BOX") return Math.abs(dot([p[3], p[4], p[5]], cross([p[6], p[7], p[8]], [p[9], p[10], p[11]]))) > 0;
  return false;
}

// ---- 断面ビュー
// view: { h: "z", v: "x", d: "y", s: 断面位置 }
export const VIEWS = {
  xz: { h: "z", v: "x", d: "y", label: "XZ" },
  xy: { h: "x", v: "y", d: "z", label: "XY" },
  yz: { h: "z", v: "y", d: "x", label: "YZ" },
};

export function to3(view, hv, vv, s) {
  const pt = [0, 0, 0];
  pt[AX[view.h]] = hv; pt[AX[view.v]] = vv; pt[AX[view.d]] = s;
  return pt;
}

// ---- 断面上の編集ハンドル
// 各ハンドル: { h, v, kind: "move"|"edge", cursor, drag(dh, dv, start) } （start は掴んだ時点の p）
export function handles(body, view, s) {
  const p = body.p.map(Number);
  const H = AX[view.h], V = AX[view.v], D = AX[view.d];
  const out = [];
  const t = body.type;
  const box = bbox(body);
  if (box[2 * D] > s || box[2 * D + 1] < s) return out;   // 断面が形状を通らない
  if (t === "RPP") {
    const hs = [2 * H, 2 * H + 1], vs = [2 * V, 2 * V + 1];
    for (const hi of hs) for (const vi of vs) {
      out.push({ h: p[hi], v: p[vi], cursor: "nwse-resize", set(q, h, v) { q[hi] = h; q[vi] = v; } });
    }
    for (const hi of hs) out.push({ h: p[hi], v: (p[vs[0]] + p[vs[1]]) / 2, cursor: "ew-resize", set(q, h) { q[hi] = h; } });
    for (const vi of vs) out.push({ h: (p[hs[0]] + p[hs[1]]) / 2, v: p[vi], cursor: "ns-resize", set(q, h, v) { q[vi] = v; } });
    return out;
  }
  if (t === "SPH") {
    const dd = s - p[D];
    const rs = Math.sqrt(Math.max(0, p[3] * p[3] - dd * dd));
    out.push({ h: p[H] + rs, v: p[V], cursor: "ew-resize",
      set(q, h, v) { const r = Math.hypot(h - q[H], v - q[V]); q[3] = Math.max(1e-3, Math.sqrt(r * r + dd * dd)); } });
    return out;
  }
  if (t === "RCC" || t === "TRC") {
    const hv = [p[3], p[4], p[5]];
    const r2i = t === "TRC" ? 7 : 6;
    const onlyAxis = k => hv.every((c, i) => i === k ? c !== 0 : c === 0);
    if (onlyAxis(H) || onlyAxis(V)) {
      const A = onlyAxis(H) ? H : V, P = A === H ? V : H;
      const pos = (along, perp) => A === H ? { h: along, v: perp } : { h: perp, v: along };
      const base = p[A], top = p[A] + hv[A];
      const dd = s - p[D];
      out.push({ ...pos(base, p[P]), cursor: "move", set(q, h, v) { const a = A === H ? h : v; const tp = q[A] + q[3 + A]; q[A] = a; q[3 + A] = tp - a; } });
      out.push({ ...pos(top, p[P]), cursor: "move", set(q, h, v) { const a = A === H ? h : v; q[3 + A] = a - q[A] || 1e-3; } });
      const rs1 = Math.sqrt(Math.max(0, p[6] ** 2 - dd * dd));
      out.push({ ...pos(base + hv[A] * 0.02, p[P] + rs1), cursor: A === H ? "ns-resize" : "ew-resize",
        set(q, h, v) { const r = Math.abs((A === H ? v : h) - q[P]); q[6] = Math.max(1e-3, Math.sqrt(r * r + dd * dd)); if (t === "RCC") return; } });
      if (t === "TRC") {
        const rs2 = Math.sqrt(Math.max(0, p[7] ** 2 - dd * dd));
        out.push({ ...pos(top - hv[A] * 0.02, p[P] + rs2), cursor: A === H ? "ns-resize" : "ew-resize",
          set(q, h, v) { const r = Math.abs((A === H ? v : h) - q[P]); q[7] = Math.max(0, Math.sqrt(r * r + dd * dd)); } });
      }
      return out;
    }
    if (onlyAxis(D)) {   // 端面を正面から見ている → 円
      out.push({ h: p[H] + p[6], v: p[V], cursor: "ew-resize",
        set(q, h, v) { q[6] = Math.max(1e-3, Math.hypot(h - q[H], v - q[V])); } });
      return out;
    }
    return out;
  }
  if (t === "ELL") {
    const A = [p[3], p[4], p[5]];
    if (A[D] === 0) {
      out.push({ h: p[H] + A[H], v: p[V] + A[V], cursor: "move", set(q, h, v) { q[3 + H] = h - q[H]; q[3 + V] = v - q[V]; q[3 + D] = 0; } });
    }
    return out;
  }
  return out;
}

// 全体の平行移動
export function translate(body, d) {
  const p = body.p.map(Number); const t = body.type;
  if (t === "RPP") { for (let k = 0; k < 3; k++) { p[2 * k] += d[k]; p[2 * k + 1] += d[k]; } }
  else { p[0] += d[0]; p[1] += d[1]; p[2] += d[2]; }
  return p;
}

// ミラー（断面の水平軸方向に反転）
export function mirror(body, axis, about) {
  const p = body.p.map(Number); const k = AX[axis]; const t = body.type;
  if (t === "RPP") { const a = 2 * about - p[2 * k + 1], b = 2 * about - p[2 * k]; p[2 * k] = a; p[2 * k + 1] = b; return p; }
  p[k] = 2 * about - p[k];
  if (t === "RCC" || t === "TRC" || t === "ELL") p[3 + k] = -p[3 + k];
  if (t === "BOX") { p[3 + k] = -p[3 + k]; p[6 + k] = -p[6 + k]; p[9 + k] = -p[9 + k]; }
  return p;
}

export function volume(body) {
  const p = body.p.map(Number); const t = body.type;
  if (t === "RPP") return (p[1] - p[0]) * (p[3] - p[2]) * (p[5] - p[4]);
  if (t === "SPH") return 4 / 3 * Math.PI * p[3] ** 3;
  if (t === "RCC" || t === "TRC") {
    const L = norm([p[3], p[4], p[5]]); const r1 = p[6], r2 = t === "TRC" ? p[7] : p[6];
    return Math.PI * L * (r1 * r1 + r1 * r2 + r2 * r2) / 3;
  }
  if (t === "BOX") return Math.abs(dot([p[3], p[4], p[5]], cross([p[6], p[7], p[8]], [p[9], p[10], p[11]])));
  if (t === "ELL") return 4 / 3 * Math.PI * norm([p[3], p[4], p[5]]) * p[6] * p[6];
  return 0;
}

export { dot, sub, norm, cross };
