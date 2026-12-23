// 「かんたん」画面の図。実験の絵、グラフ、100 個の点、1 分間のようす。すべて SVG。
// 文字が小さくならないように、入れ物の幅 W に合わせて描く（縮小しない）。色は app.css の変数を使う。

import { themeById, cm } from "./easy_recipes.js";

const NS = "http://www.w3.org/2000/svg";
export function sv(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v);
  for (const c of kids.flat()) if (c || c === 0) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const root = (W, H, label, ...kids) => sv("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": label }, ...kids);
const text = (x, y, s, cls = "", anchor = "middle") => sv("text", { x, y, class: cls, "text-anchor": anchor }, s);
const arrow = (x0, y0, x1, y1, cls = "ray") => {
  const a = Math.atan2(y1 - y0, x1 - x0), h = 8;
  const p = d => `${x1 - h * Math.cos(a + d)},${y1 - h * Math.sin(a + d)}`;
  return sv("g", { class: cls }, sv("line", { x1: x0, y1: y0, x2: x1 - 5 * Math.cos(a), y2: y1 - 5 * Math.sin(a) }), sv("polygon", { points: `${x1},${y1} ${p(0.45)} ${p(-0.45)}` }));
};
// 両矢印の寸法線
const dim = (x0, x1, y, s) => sv("g", { class: "dim" }, sv("path", { d: `M${x0} ${y - 5}V${y + 5}M${x1} ${y - 5}V${y + 5}M${x0} ${y}H${x1}` }), text((x0 + x1) / 2, y + 17, s));
const optionLabel = (theme, p, schema, key) => theme.controls(p, schema).filter(Boolean).find(c => c.key === key)?.options?.find(o => o[0] === p[key])?.[1] ?? "";

// ---------------------------------------------------------------- 実験の絵

const SKETCH = {
  stop(p, W, L, color, guess) {
    const H = 190, T = p.plate === "none" ? 0 : p.t, x0 = 46, k = (W - x0 - 14) / (40 + T + 6), y = 46, h = 96, mid = y + h / 2;
    const xs = x0 + (6 + T) * k;
    const g = Number.isFinite(guess) && guess >= 0 && guess <= 40 ? xs + guess * k : null;
    return [H, [
      sv("rect", { x: 8, y: mid - 15, width: 30, height: 30, rx: 5, class: "gun" }), text(23, mid + 32, "発射", "s"),
      sv("rect", { x: xs, y, width: 40 * k, height: h, fill: color(p.target), class: "solid" }), text(xs + 20 * k, y - 10, `${L("target")}（厚さ 40 cm）`),
      T > 0 && sv("rect", { x: xs - T * k, y, width: T * k, height: h, fill: color(p.plate), class: "solid" }),
      T > 0 && text(Math.max(xs - T * k / 2, 60), y + h + 17, `${L("plate")} ${T} cm`),
      arrow(42, mid, xs - T * k - 2, mid),
      sv("path", { d: `M${xs - T * k} ${mid}H${xs + 40 * k - 4}`, class: "maybe" }), text(xs + 20 * k, mid - 8, "どこまで届く？", "q"),
      g !== null && sv("path", { d: `M${g} ${y - 2}V${y + h + 2}`, class: "guess" }),
      g !== null && text(Math.min(g, W - 40), y + h + 17, "あなたの予想", "guess-t"),
    ]];
  },
  shield(p, W, L, color) {
    const H = 180, y = 34, h = 106, mid = y + h / 2, w = 8 + 26 * Math.log10(p.t * 100), x = W * 0.45 - w / 2;
    return [H, [
      sv("rect", { x: 8, y: mid - 15, width: 30, height: 30, rx: 5, class: "gun" }), text(23, mid + 32, "発射", "s"),
      arrow(42, mid, x - 3, mid), text((42 + x) / 2, mid - 12, L("ray")),
      sv("rect", { x, y, width: w, height: h, fill: color(p.wall), class: "solid" }), text(x + w / 2, y - 10, `${L("wall")} ${cm(p.t)}`),
      ...[-0.3, 0, 0.3].map(a => sv("path", { d: `M${x + w + 6} ${mid + a * 40}L${W - 24} ${mid + a * 130}`, class: "maybe" })),
      text((x + w + W) / 2, mid - 12, "何個出てくる？", "q"),
      text(W / 2, H - 6, "板の厚さは、見やすいように実際とちがう比で描いています", "s"),
    ]];
  },
  cosmic(p, W, L, color) {
    const H = 250, T = p.plate === "none" ? 0 : p.t, k = Math.min((H - 90) / (p.gap + 2), W * 0.42 / p.size);
    const cx = W * 0.45, w = p.size * k, th = Math.max(5, k), top = 52 + (H - 90 - (p.gap * k + 2 * th)) / 2, y2 = top + th + p.gap * k;
    const slab = (y, h, c) => sv("rect", { x: cx - w / 2, y, width: w, height: h, fill: c, class: "solid" });
    return [H, [
      text(8, 18, `空：${L("place")}`, "s", "start"),
      ...[[-0.3, 0.12], [0.2, 0.05], [-0.15, 0.42]].map(([a, b]) => arrow(cx + a * w + b * 200, 26, cx + a * w * 0.9 - b * (H - 40) * 0.9, H - 14)),
      slab(top, th, color("plastic_scint")), slab(y2, th, color("plastic_scint")),
      T > 0 && slab((top + th + y2) / 2 - T * k / 2, T * k, color(p.plate)),
      text(cx + w / 2 + 10, top + th / 2 + 4, "検出器 1", "", "start"), text(cx + w / 2 + 10, y2 + th / 2 + 4, "検出器 2", "", "start"),
      text(cx + w / 2 + 10, (top + th + y2) / 2 + 4, T ? `${L("plate")} ${T} cm` : p.gap * k > 40 ? `間かく ${p.gap} cm` : "", "s", "start"),
      text(cx, H - 2, `${p.size} cm 角・間かく ${p.gap} cm`, "s"),
    ]];
  },
  detect(p, W, L, color) {
    const H = 200, T = p.plate === "none" ? 0 : p.t, x0 = 50, k = Math.min((W - x0 - 20) / (p.dist + p.size), 104 / p.size), mid = 90;
    const xd = x0 + p.dist * k, D = p.size * k, w = Math.max(2, T * k);
    return [H, [
      ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => { const a = i * Math.PI / 4 + Math.PI / 8, c = Math.cos(a), s = Math.sin(a); return arrow(x0 + 11 * c, mid + 11 * s, x0 + 32 * c, mid + 32 * s); }),
      sv("circle", { cx: x0, cy: mid, r: 7, class: "source" }), text(4, mid - 48, L("nuc"), "", "start"),
      T > 0 && sv("rect", { x: xd - w, y: mid - D, width: w, height: 2 * D > 150 ? 150 : 2 * D, fill: color(p.plate), class: "solid" }),
      sv("rect", { x: xd, y: mid - D / 2, width: D, height: D, fill: color(p.det), class: "solid" }),
      text(Math.min(xd + D / 2, W - 56), mid - D / 2 - 10, `${L("det")}の検出器`),
      dim(x0, xd, 164, `${p.dist} cm`),
    ]];
  },
};

export function drawSketch(themeId, p, W, schema, guess) {
  const theme = themeById(themeId);
  const [H, kids] = SKETCH[themeId](p, W, key => optionLabel(theme, p, schema, key), m => schema.materials[m]?.color || "#bbbbbb", guess);
  return root(W, H, `実験の図：${theme.describe(p, null, schema)}`, ...kids);
}

const ICONS = {
  target: ["M3 16h14", "M13 11l5 5-5 5", "M22 6h7v20h-7z"],
  shield: ["M2 9h9M2 16h9M2 23h9", "M14 4h5v24h-5z", "M22 16h8", "M27 13l3 3-3 3"],
  sky: ["M21 2L9 30", "M27 2l-5 12", "M5 12h20v4H5z", "M5 22h20v4H5z"],
  atom: ["M7 16m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0", "M13 16h4M12 11l3-3M12 21l3 3", "M20 8h9v16h-9z"],
};
export const icon = k => sv("svg", { viewBox: "0 0 32 32", width: 32, height: 32, class: "ez-icon", "aria-hidden": "true" }, ...ICONS[k].map(d => sv("path", { d })));

// ---------------------------------------------------------------- グラフ

function ticks(lo, hi, n) {
  const raw = (hi - lo) / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p, out = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(+(i * step).toPrecision(12));
  return out;
}
const num = v => Math.abs(v) >= 1e5 || (v && Math.abs(v) < 1e-3) ? v.toExponential(0) : v.toLocaleString("ja-JP", { maximumFractionDigits: 4 });

/** 折れ線（hist なら階段）または点のグラフ。series: [{name, x, y, e?, points?}]。1 本目がいま見ている結果 */
export function drawChart(c, W) {
  const H = W < 480 ? 260 : 300, B = 46, T = 26, R = 14;
  const ys = c.series.flatMap(s => s.y.map((v, i) => v + (s.points && s.e ? s.e[i] : 0)));
  const xs = c.series.flatMap(s => s.x);
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (c.x0 !== undefined) x0 = c.x0;
  if (c.x1 !== undefined) x1 = c.x1;
  if (x0 === x1) x1 = x0 + 1;
  if (c.series.some(s => s.points)) x1 += (x1 - x0) * 0.04;
  const y1 = (Math.max(...ys) || 1) * 1.12;
  const yt = ticks(0, y1, 5), L = 30 + Math.max(...yt.map(t => num(t).length)) * 7;
  const X = v => L + (v - x0) / (x1 - x0) * (W - L - R), Y = v => H - B - v / y1 * (H - B - T);
  const g = [];
  for (const b of c.bands || []) g.push(sv("rect", { x: X(b.a), y: T, width: X(b.b) - X(b.a), height: H - B - T, class: "band" }), text((X(b.a) + X(b.b)) / 2, T + 14, W < 480 ? "板" : b.label, "s"));
  for (const t of yt) g.push(sv("line", { x1: L, x2: W - R, y1: Y(t), y2: Y(t), class: "grid" }), text(L - 6, Y(t) + 4, num(t), "tick", "end"));
  for (const t of ticks(x0, x1, (W - L) / 70)) g.push(sv("line", { x1: X(t), x2: X(t), y1: H - B, y2: H - B + 4, class: "axis" }), text(X(t), H - B + 17, num(t), "tick"));
  g.push(sv("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, class: "axis" }));
  g.push(text((L + W - R) / 2, H - 6, c.xlabel, "s"), text(4, 13, c.ylabel, "s", "start"));
  [...c.series.keys()].reverse().forEach(k => {
    const s = c.series[k];
    if (s.points) {
      const o = [...s.x.keys()].sort((a, b) => s.x[a] - s.x[b]);
      g.push(sv("path", { d: o.map((i, n) => `${n ? "L" : "M"}${X(s.x[i])} ${Y(s.y[i])}`).join(""), class: `ln s${k} thin` }));
      for (const i of o) g.push(s.e?.[i] > 0 && sv("line", { x1: X(s.x[i]), x2: X(s.x[i]), y1: Y(Math.max(0, s.y[i] - s.e[i])), y2: Y(s.y[i] + s.e[i]), class: `ln s${k}` }), sv("circle", { cx: X(s.x[i]), cy: Y(s.y[i]), r: s.now === i ? 6 : 4, class: `pt s${k}` }));
      return;
    }
    let d = "";
    s.x.forEach((v, i) => {
      if (c.hist) { const w = s.hist ?? c.hist; d += `${i ? "L" : "M"}${X(v - w)} ${Y(s.y[i])}L${X(v + w)} ${Y(s.y[i])}`; }
      else d += `${i ? "L" : "M"}${X(v)} ${Y(s.y[i])}`;
    });
    g.push(sv("path", { d, class: `ln s${k}` }));
  });
  if (Number.isFinite(c.guess) && c.guess >= x0 && c.guess <= x1) g.push(sv("path", { d: `M${X(c.guess)} ${T}V${H - B}`, class: "guess" }), text(X(c.guess) + (X(c.guess) > W - 60 ? -5 : 5), T + 14, "予想", "guess-t", X(c.guess) > W - 60 ? "end" : "start"));
  let lastX = -1e9, row = 0;
  for (const m of [...(c.marks || [])].sort((a, b) => a.x - b.x)) {
    const x = X(m.x), end = x > W - 120;
    row = x - lastX < 80 ? row + 1 : 0; lastX = x;
    const y = T + 14 + row * 17;
    g.push(sv("path", { d: `M${x} ${T}V${H - B}`, class: "mark" }), text(x + (end ? -6 : 6), y, m.label, "mark-t", end ? "end" : "start"));
  }
  // 読み取り：指やマウスを当てた所の値
  const cur = sv("g", { class: "cursor", visibility: "hidden" }, sv("path", {}), sv("rect", { rx: 4, height: 22, y: T }), text(0, T + 15, ""));
  const s0 = c.series[0], svg = root(W, H, `グラフ：${c.title || c.ylabel}`, ...g, cur);
  svg.addEventListener("pointermove", ev => {
    const v = x0 + (ev.clientX - svg.getBoundingClientRect().left - L) / (W - L - R) * (x1 - x0);
    if (v < x0 || v > x1) { cur.setAttribute("visibility", "hidden"); return; }
    const i = s0.x.reduce((a, q, k) => Math.abs(q - v) < Math.abs(s0.x[a] - v) ? k : a, 0), x = X(s0.x[i]);
    const [line, box, t] = cur.children;
    t.textContent = `${num(+s0.x[i].toPrecision(3))} → ${num(+s0.y[i].toPrecision(3))}`;
    cur.setAttribute("visibility", "visible");
    const w = t.getComputedTextLength() + 14, bx = Math.min(Math.max(L, x - w / 2), W - R - w);
    line.setAttribute("d", `M${x} ${T}V${H - B}`); box.setAttribute("x", bx); box.setAttribute("width", w); t.setAttribute("x", bx + w / 2);
  });
  svg.addEventListener("pointerleave", () => cur.setAttribute("visibility", "hidden"));
  return svg;
}

// 100 個のうち何個か。keep は「ぶつからずに出た」分
export function drawDots({ pass, keep }, W) {
  const n = 25, r = Math.min(9, W / n / 2 - 1.5), d = Math.min(W / n, 26), a = Math.round(pass), b = keep === null ? a : Math.round(keep);
  return root(d * n, d * 4, `100 個のうち ${a} 個が通り抜けた`, ...Array.from({ length: 100 }, (_, i) => {
    // 縦に数えると、少ない差も幅で見える
    const x = Math.floor(i / 4), y = i % 4;
    return sv("circle", { cx: (x + 0.5) * d, cy: (y + 0.5) * d, r, class: i < b ? "dot pass" : i < a ? "dot weak" : "dot" });
  }));
}

// 平均 rate 回/時 で、でたらめに光るようすの例
export function drawTimeline(perHour, W) {
  const minute = perHour / 60 >= 3, span = minute ? 60 : 3600, unit = minute ? "秒" : "分", div = minute ? 1 : 60;
  const H = 74, L = 8, X = t => L + t / span * (W - 2 * L), g = [];
  let t = 0, n = 0;
  while (perHour > 0 && n < 5000) {
    t -= Math.log(1 - Math.random()) / (perHour / 3600);
    if (t >= span) break;
    n++; g.push(sv("line", { x1: X(t), x2: X(t), y1: 8, y2: 40, class: "tickline" }));
  }
  g.push(sv("line", { x1: L, x2: W - L, y1: 41, y2: 41, class: "axis" }));
  for (let q = 0; q <= 60; q += W < 480 ? 20 : 10) g.push(text(X(q * div), 57, `${q}`, "tick", q === 0 ? "start" : q === 60 ? "end" : "middle"));
  return { svg: root(W, H, `${minute ? "1 分" : "1 時間"}のあいだに光るようすの例`, ...g, text(W / 2, 72, `時間 [${unit}]`, "s")), n, span: minute ? "1 分間" : "1 時間" };
}
