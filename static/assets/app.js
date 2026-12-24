// PHITS Console — フロントエンド本体
import { Editor2D, fmtNum } from "./geom/editor2d.js";
import { AX, BODY_TYPES, PARAM_HELP, VIEWS, bbox, mirror, unionBox, validBody, volume } from "./geom/shapes.js";
import { cellText, el, energyUnit, numInput, renderMaterials, renderParams, renderPresets, renderSource, renderTallies } from "./forms.js";
import { initEasy } from "./easy.js";
import { CMAP_NAMES, Chart1D, Heatmap, blockToSeries, fmtE } from "./plots.js";

const API = "";   // 画面を配ったサーバ自身。ほかの場所のページからの要求はサーバが断る
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const LS_KEY = "phitscon.project.v1";

// ------------------------------------------------------------------ 状態

function defaultProject() {
  return {
    title: "Proton beam in water phantom",
    parameters: { maxcas: 1000, maxbch: 5, negs: -1, e_mode: 0, rseed: 0, omp: 0 },
    sources: [{ s_type: 1, proj: "proton", energy: { mode: "mono", e0: 150 }, dir: 1,
                x0: 0, y0: 0, z0: -20, z1: -20, r0: 0.5, r1: 0 }],
    materials: [{ id: 1, lib: "water", density: 1.0, color: "#9cc8e6", name: "water" }],
    bodies: [{ id: "b1", name: "water phantom", type: "RPP", p: [-10, 10, -10, 10, -20, 20], mat: 1 }],
    tallies: [
      { type: "t-track", mesh: "xyz", axis: "xz", part: ["all"], unit: 1, auto_range: true, gshow: 3 },
      { type: "t-deposit", mesh: "xyz", axis: "z", part: ["all"], unit: 0, auto_range: true },
    ],
    world: { auto: true, margin: 10 },
  };
}

const S = {
  schema: null, env: null, presets: [],
  project: null,
  sel: null, selTally: 0, selSource: 0, kindStash: {},
  undo: [], redo: [], txn: null,
  preview: null, previewOk: false,
  raw: { on: false, ok: false, meta: null, name: "phits.inp" },   // 直接編集モード（UI の設定を使わず、テキストをそのまま実行）
  runs: [], openRun: null, logRun: null, logOffset: 0, checked: new Set(),
  view3d: null,
};

function loadSaved() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) { const p = JSON.parse(raw); if (p && Array.isArray(p.bodies)) return p; }
  } catch (_) { /* 保存領域が使えない環境 */ }
  return defaultProject();
}
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S.project)); } catch (_) { /* noop */ }
}

// ------------------------------------------------------------------ API

async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body ? "POST" : "GET"), headers: {} };
  if (opts.body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  const r = await fetch(API + path, init);
  const ct = r.headers.get("Content-Type") || "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || `${r.status}`);
  return data;
}

function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
}

// ------------------------------------------------------------------ 変更の通知・履歴

function snapshot() { return JSON.stringify(S.project); }

function begin() {
  if (S.txn === null) S.txn = snapshot();
}
function commit() {
  if (S.txn !== null && S.txn !== snapshot()) {
    S.undo.push(S.txn); if (S.undo.length > 150) S.undo.shift();
    S.redo = [];
  }
  S.txn = null;
  changed("editor");
}
function cancelTxn() { S.txn = null; }

// フォームの入力は 600 ms まとめて 1 つの履歴にする
let formTimer = null;
function formEdit() {
  begin();
  clearTimeout(formTimer);
  formTimer = setTimeout(() => commit(), 600);
}

function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  S.project = JSON.parse(S.undo.pop());
  S.txn = null;
  renderAll();
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  S.project = JSON.parse(S.redo.pop());
  S.txn = null;
  renderAll();
}

let view3dTimer = null;
function changed(src) {
  if (src === "forms") formEdit();
  editor.invalidate();
  if (src !== "props") renderProps();
  renderLayers();
  if (src === "editor" || src === "undo") refreshForms(src);
  clearTimeout(view3dTimer);
  view3dTimer = setTimeout(() => S.view3d && S.view3d.update(), src === "live" ? 120 : 30);
  schedulePreview();
  save();
  updateEstimate();
}

function refreshForms(src) {
  // キャンバス側の変更（線源ツール・タリー範囲・body の削除）をフォームに反映
  const active = document.activeElement;
  if (active && $(".side.left").contains(active)) return;
  renderForms();
}

function renderForms() {
  if (!S.schema) return;
  renderSource(ctx, $("#pSource"));
  renderMaterials(ctx, $("#pMaterials"));
  renderTallies(ctx, $("#pTallies"));
  renderParams(ctx, $("#pParams"));
  renderPresets(ctx, $("#pPresets"));
}

function renderAll() {
  if (S.sel && !S.project.bodies.some(b => b.id === S.sel)) S.sel = null;
  S.selTally = Math.min(S.selTally, Math.max(0, S.project.tallies.length - 1));
  renderForms();
  renderLayers();
  renderProps();
  editor.invalidate();
  S.view3d && S.view3d.update();
  schedulePreview();
  save();
  updateEstimate();
}

// フォーム側に渡す窓口
const ctx = {
  S,
  changed,
  toast,
  tallyFile: k => S.preview?.meta?.files?.[k]?.file,
  defaultEmax: () => {
    if (S.project.sources[0]?.kind === "cosmic") return 1e8;   // 宇宙線のミューオンは 1e8 MeV まで
    const e = S.project.sources[0]?.energy || {};
    const E = Number(e.e0 ?? e.eg3 ?? e.emax ?? 1000);
    return Math.max(10, Math.pow(10, Math.ceil(Math.log10(E * 1.2))));
  },
  // 線源の種類を変えたときに、合う計算条件へそろえる
  suggestPhysics: (kind, old) => {
    const pr = S.project.parameters;
    // エネルギーを分けないタリーは、新しい線源の上限まで数える
    for (const t of S.project.tallies) if (t.e?.n === 1 && t.e.scale === "lin") t.e.max = ctx.defaultEmax();
    if (kind === "beam") {
      if (old) { pr.negs = old.negs; pr.e_mode = old.e_mode; renderParams(ctx, $("#pParams")); }
      return;
    }
    const negs = kind === "cosmic" ? 2 : 1;
    if (pr.negs === negs && (kind !== "cosmic" || pr.e_mode === 2)) return;
    pr.negs = negs;
    if (kind === "cosmic") pr.e_mode = 2;
    renderParams(ctx, $("#pParams"));
    toast(kind === "cosmic" ? "計算条件も宇宙線に合わせました（negs = 2、e-mode = 2）" : "計算条件も放射性物質に合わせました（negs = 1）");
  },
  freezeTallyRange: k => {
    const box = S.preview?.meta?.tally_boxes?.[k];
    const t = S.project.tallies[k];
    if (!box) return;
    if (t.mesh === "xyz") {
      "xyz".split("").forEach((a, d) => { t[a] = { min: +box[2 * d].toFixed(4), max: +box[2 * d + 1].toFixed(4), n: t[a]?.n ?? (t.axis.includes(a) ? 100 : 1) }; });
    } else {
      t.x0 = (box[0] + box[1]) / 2; t.y0 = (box[2] + box[3]) / 2;
      t.r = { min: 0, max: +((box[1] - box[0]) / 2).toFixed(4), n: t.r?.n ?? 1 };
      t.z = { min: box[4], max: box[5], n: t.z?.n ?? 1 };
    }
  },
  loadProject,
  savePreset,
  deletePreset,
  exportProject,
  updateEstimate,
};

function loadProject(p, label) {
  if (!p || !Array.isArray(p.bodies)) { toast("project の形式が違います", true); return; }
  S.undo.push(snapshot()); S.redo = [];
  S.project = structuredClone(p);
  const d = defaultProject();
  for (const k of ["parameters", "sources", "materials", "tallies", "world"]) if (!S.project[k]) S.project[k] = d[k];
  S.sel = null; S.selTally = 0; S.selSource = 0; S.kindStash = {};
  renderAll();
  editor.fit();
  S.view3d && S.view3d.fit();
  if (label) toast(`${label} を読み込みました`);
}

async function savePreset(label, note) {
  if (!label.trim()) { toast("名前を入れてください", true); return; }
  try {
    await api("/api/presets", { body: { label, note, project: S.project } });
    await loadPresets(); toast("保存しました");
  } catch (e) { toast(e.message, true); }
}
async function deletePreset(id) {
  try { await api("/api/presets", { body: { delete: id } }); await loadPresets(); } catch (e) { toast(e.message, true); }
}
async function loadPresets() {
  try { S.presets = (await api("/api/presets")).presets; } catch (_) { S.presets = []; }
  renderPresets(ctx, $("#pPresets"));
}
function exportProject() {
  const blob = new Blob([JSON.stringify(S.project, null, 2)], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "phits-project.json" });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function matColor(id) {
  const m = S.project.materials.find(x => x.id === Number(id));
  return m?.color || S.schema?.materials?.[m?.lib]?.color || "#bbbbbb";
}

// ------------------------------------------------------------------ エディタ

const editor = new Editor2D($("#cv2d"), {
  project: () => S.project,
  selected: () => S.sel,
  select: id => { if (S.sel !== id) { S.sel = id; renderProps(); renderLayers(); editor.invalidate(); S.view3d && S.view3d.update(); } },
  begin,
  change: () => { editor.invalidate(); renderPropsValues(); clearTimeout(view3dTimer); view3dTimer = setTimeout(() => S.view3d && S.view3d.update(), 120); },
  commit,
  cancel: cancelTxn,
  hover: info => showReadout(info),
  matColor,
  extras: () => ({
    world: S.preview?.meta?.world || null,
    tallyBoxes: (S.preview?.meta?.tally_boxes || []).map((b, k) => ({ box: b, active: k === S.selTally, label: `#${k + 1} ${S.project.tallies[k]?.type || ""}` })),
    // 宇宙線の球は大きさを自動で決めるので、サーバの答えから描く
    sources: S.project.sources.map((s, i) => s.kind === "cosmic" ? { ...(S.preview?.meta?.sources?.[i] || {}), kind: "cosmic", proj: "宇宙線" }
      : s.kind === "ri" ? { ...s, proj: s.nuclide } : s),
  }),
  create: createFromTool,
  focusProps: id => { S.sel = id; renderProps(); const f = $("#props input"); f && f.focus(); },
});

const TOOL_HINTS = {
  select: "クリックで選択、ドラッグで移動、□ で寸法変更。同じ場所を続けてクリックで奥の body。右ドラッグ／Space+ドラッグで移動、ホイールで拡大",
  rpp: "ドラッグで直方体。奥行きは縦方向と同じ幅", sph: "中心からドラッグで球",
  rcc: "ドラッグで横向きの円柱（Shift で縦向き）", trc: "ドラッグで円錐台（Shift で縦向き）",
  ell: "ドラッグで回転楕円体", source: "クリックで線源の位置。縦にドラッグで半径、横にドラッグで向き",
  tally: "ドラッグで選択中タリーの範囲（自動範囲は解除されます）", measure: "ドラッグで距離を測る",
};

function setTool(t) {
  editor.setTool(t);
  $$("#toolbar [data-tool]").forEach(b => b.classList.toggle("on", b.dataset.tool === t));
  $("#toolHint").textContent = TOOL_HINTS[t] || "";
}

function newId() {
  let i = S.project.bodies.length + 1;
  const ids = new Set(S.project.bodies.map(b => b.id));
  while (ids.has(`b${i}`)) i++;
  return `b${i}`;
}

function currentMat() {
  const sel = S.project.bodies.find(b => b.id === S.sel);
  if (sel && sel.mat) return sel.mat;
  return S.project.materials[0]?.id || 0;
}

const r4 = x => Math.round(x * 1e4) / 1e4;

function createFromTool(tool, { h0, v0, h1, v1, view, slice, shift }) {
  const H = AX[view.h], V = AX[view.v], D = AX[view.d];
  const hl = Math.min(h0, h1), hh = Math.max(h0, h1), vl = Math.min(v0, v1), vh = Math.max(v0, v1);
  const dh = hh - hl, dv = vh - vl;
  const tiny = x => x < 1e-6;
  if (tool === "source") return placeSource({ h0, v0, h1, v1, view });
  if (tool === "tally") return placeTally({ hl, hh, vl, vh, view, slice });
  let body = null;
  if (tool === "rpp") {
    if (tiny(dh) || tiny(dv)) return;
    const p = [0, 0, 0, 0, 0, 0];
    p[2 * H] = hl; p[2 * H + 1] = hh; p[2 * V] = vl; p[2 * V + 1] = vh;
    p[2 * D] = r4(slice - dv / 2); p[2 * D + 1] = r4(slice + dv / 2);
    body = { type: "RPP", p };
  } else if (tool === "sph") {
    const R = Math.hypot(h1 - h0, v1 - v0);
    if (tiny(R)) return;
    const c = [0, 0, 0]; c[H] = h0; c[V] = v0; c[D] = slice;
    body = { type: "SPH", p: [...c, r4(R)] };
  } else if (["rcc", "trc", "ell"].includes(tool)) {
    if (tiny(dh) || tiny(dv)) return;
    let alongV = shift;
    if (tool === "ell") alongV = dv > dh;
    const A = alongV ? V : H, P = alongV ? H : V;
    const lo = alongV ? vl : hl, len = alongV ? dv : dh, perp = alongV ? dh : dv;
    const mid = alongV ? (hl + hh) / 2 : (vl + vh) / 2;
    const base = [0, 0, 0]; base[A] = lo; base[P] = mid; base[D] = slice;
    const hv = [0, 0, 0]; hv[A] = len;
    if (tool === "rcc") body = { type: "RCC", p: [...base, ...hv, r4(perp / 2)] };
    if (tool === "trc") body = { type: "TRC", p: [...base, ...hv, r4(perp / 2), r4(perp / 4)] };
    if (tool === "ell") {
      const c = [0, 0, 0]; c[H] = (hl + hh) / 2; c[V] = (vl + vh) / 2; c[D] = slice;
      const ax = [0, 0, 0]; ax[A] = r4(len / 2);
      body = { type: "ELL", p: [...c, ...ax, r4(perp / 2)] };
    }
  }
  if (!body) return;
  begin();
  body.id = newId();
  body.name = `${body.type.toLowerCase()}${S.project.bodies.length + 1}`;
  body.mat = currentMat();
  S.project.bodies.push(body);
  S.sel = body.id;
  commit();
  setTool("select");
}

function placeSource({ h0, v0, h1, v1, view }) {
  begin();
  const s = S.project.sources[S.selSource] || S.project.sources[0];
  if (s.kind === "cosmic") { cancelTxn(); toast("宇宙線は図形全体に降らせるので、線源の位置はありません", true); return; }
  const st = Number(s.s_type);
  const dh = h1 - h0, dv = v1 - v0;
  const set = (axis, val) => {
    const k = axis === "x" ? "x0" : axis === "y" ? "y0" : "z0";
    if (axis === "z" && st !== 3 && st !== 9) { const len = (s.z1 ?? s.z0) - s.z0; s.z0 = r4(val); s.z1 = r4(val + (len || 0)); }
    else if (st === 2) { const w = ((s[axis + "1"] ?? 0) - (s[axis + "0"] ?? 0)) / 2 || 1; s[axis + "0"] = r4(val - w); s[axis + "1"] = r4(val + w); }
    else s[k] = r4(val);
  };
  set(view.h, h0); set(view.v, v0);
  const L = Math.abs(dh) > Math.abs(dv) && view.h === "z" ? null : Math.hypot(dh, dv);
  if (L === null) {
    if (typeof s.dir !== "string") s.dir = dh > 0 ? 1 : -1;
  } else if (L > 1e-6) {
    if (st === 1) s.r0 = r4(L);
    if (st === 13) s.r1 = r4(2 * L);
    if (st === 9) s.r2 = r4(L);
    if (st === 3) { s.x1 = r4(2 * L); s.y1 = r4(2 * L); }
    if (st === 2) for (const a of [view.v, view.h === "z" ? null : view.h].filter(Boolean)) { const c = a === view.v ? v0 : h0; s[a + "0"] = r4(c - L); s[a + "1"] = r4(c + L); }
  }
  commit();
  renderSource(ctx, $("#pSource"));
}

function placeTally({ hl, hh, vl, vh, view, slice }) {
  const t = S.project.tallies[S.selTally];
  if (!t) { toast("先に左の「タリー」でタリーを追加・選択してください", true); return; }
  if (t.mesh === "reg") { toast("mesh = reg のタリーには範囲がありません", true); return; }
  if (hh - hl < 1e-6 || vh - vl < 1e-6) return;
  begin();
  ctx.freezeTallyRange(S.selTally);
  t.auto_range = false;
  if (t.mesh === "xyz") {
    for (const [a, lo, hi] of [[view.h, hl, hh], [view.v, vl, vh]]) {
      t[a] = { ...(t[a] || {}), min: r4(lo), max: r4(hi), n: t[a]?.n ?? (t.axis.includes(a) ? 100 : 1) };
    }
  } else {
    if (view.h === "z") { t.z = { ...(t.z || {}), min: r4(hl), max: r4(hh) }; t.r = { min: 0, max: r4(Math.max(Math.abs(vl), Math.abs(vh))), n: t.r?.n ?? 1 }; }
    else toast("r-z メッシュは XZ / YZ ビューで描いてください", true);
  }
  commit();
  renderTallies(ctx, $("#pTallies"));
}

function showReadout(info) {
  const ro = $("#readout");
  if (!info) { ro.textContent = ""; return; }
  const p = [0, 0, 0];
  p[AX[info.view.h]] = info.h; p[AX[info.view.v]] = info.v; p[AX[info.view.d]] = info.slice;
  let s = `x ${fmtNum(p[0])}  y ${fmtNum(p[1])}  z ${fmtNum(p[2])} cm`;
  if (info.body) {
    const m = S.project.materials.find(x => x.id === Number(info.body.mat));
    const cell = S.preview?.meta?.cells?.[info.body.id];
    s += `  |  ${info.body.name}${cell ? ` (cell ${cell})` : ""} · ${m ? (m.name || m.lib) : "真空"}`;
  }
  ro.textContent = s;
}

// ---- ビュー・断面
function setView(key) {
  editor.setView(key);
  $$("#viewSeg button").forEach(b => b.classList.toggle("on", b.dataset.view === key));
  $("#sliceLabel").textContent = VIEWS[key].d;
  updateSliceRange();
  editor.fit();
  S.view3d && S.view3d.update();
}
function updateSliceRange() {
  const bs = S.project.bodies.filter(validBody).map(bbox);
  const u = unionBox(bs) || [-10, 10, -10, 10, -10, 10];
  const D = AX[editor.view.d];
  const pad = (u[2 * D + 1] - u[2 * D]) * 0.1 || 1;
  const r = $("#sliceRange");
  r.min = u[2 * D] - pad; r.max = u[2 * D + 1] + pad;
  r.step = Math.max(1e-3, (r.max - r.min) / 400);
  r.value = editor.slice;
}
function setSlice(v) {
  editor.setSlice(v);
  $("#sliceRange").value = v;
  if (document.activeElement !== $("#sliceNum")) $("#sliceNum").value = fmtNum(v, 6);
  S.view3d && S.view3d.update();
}

// ------------------------------------------------------------------ レイヤー・プロパティ

let dragIdx = null;
function renderLayers() {
  const ol = $("#layerList");
  ol.replaceChildren();
  const bodies = S.project.bodies;
  for (let i = bodies.length - 1; i >= 0; i--) {
    const b = bodies[i];
    const m = S.project.materials.find(x => x.id === Number(b.mat));
    const li = el("li", { class: (b.id === S.sel ? "sel " : "") + (b.hidden ? "hid" : ""), draggable: "true" },
      el("span", { class: "sw", style: `background:${b.mat ? matColor(b.mat) : "transparent"}` }),
      el("span", { class: "nm", title: b.name }, b.name || b.id),
      el("span", { class: "tp" }, `${b.type} · ${m ? (m.name || m.lib) : "void"}`),
      el("button", { class: "ic", title: b.hidden ? "表示" : "非表示（計算には入ります）", onclick: e => { e.stopPropagation(); begin(); b.hidden = !b.hidden; commit(); } }, b.hidden ? "◌" : "●"),
      el("button", { class: "ic", title: "前面へ", onclick: e => { e.stopPropagation(); moveBody(i, i + 1); } }, "▲"),
      el("button", { class: "ic", title: "背面へ", onclick: e => { e.stopPropagation(); moveBody(i, i - 1); } }, "▼"));
    li.addEventListener("click", () => { S.sel = b.id; renderProps(); renderLayers(); editor.invalidate(); S.view3d && S.view3d.update(); });
    li.addEventListener("dragstart", e => { dragIdx = i; e.dataTransfer.effectAllowed = "move"; });
    li.addEventListener("dragover", e => { e.preventDefault(); li.classList.add("drop"); });
    li.addEventListener("dragleave", () => li.classList.remove("drop"));
    li.addEventListener("drop", e => { e.preventDefault(); li.classList.remove("drop"); if (dragIdx !== null) moveBody(dragIdx, i); dragIdx = null; });
    ol.append(li);
  }
  if (!bodies.length) ol.append(el("li", { class: "muted" }, "まだ何もありません。上のツールで描いてください"));
}

function moveBody(from, to) {
  const b = S.project.bodies;
  if (to < 0 || to >= b.length || from === to) return;
  begin();
  const [x] = b.splice(from, 1);
  b.splice(to, 0, x);
  commit();
}

function renderProps(force = false) {
  const root = $("#props");
  // 入力中のフィールドを作り直すとフォーカスが飛ぶので、値だけ更新する
  if (!force && root.contains(document.activeElement) && root.dataset.sel === String(S.sel)) { renderPropsValues(); return; }
  root.dataset.sel = String(S.sel);
  root.replaceChildren();
  const b = S.project.bodies.find(x => x.id === S.sel);
  if (!b) {
    root.append(el("h3", {}, "プロパティ"),
      el("p", { class: "small muted" }, "body を選ぶと寸法・材料を数値で編集できます。"),
      el("dl", { class: "kv" },
        el("dt", {}, "body 数"), el("dd", {}, S.project.bodies.length),
        el("dt", {}, "world"), el("dd", {}, (S.preview?.meta?.world || []).map(v => fmtNum(v, 5)).join(" ") || "–")),
      el("p", { class: "small muted" }, "ショートカット: V 選択 / R 直方体 / S 球 / C 円柱 / T 円錐台 / E 楕円体 / B 線源 / M タリー範囲 / D 計測 / F 全体 / 1·2·3 ビュー / Del 削除 / Ctrl+D 複製 / 矢印で微動"));
    return;
  }
  const up = () => { formEdit(); changed("props"); };
  const name = el("input", { value: b.name || "", maxlength: 40 });
  name.addEventListener("input", () => { b.name = name.value; up(); });
  const cell = S.preview?.meta?.cells?.[b.id];
  root.append(el("div", { class: "sub-head" }, el("h3", {}, `${BODY_TYPES[b.type].label}${cell ? `  ·  cell ${cell}` : ""}`),
    el("div", { class: "btns" },
      el("button", { class: "btn ghost small", title: "複製 (Ctrl+D)", onclick: duplicateSel }, "複製"),
      el("button", { class: "btn ghost small", title: `${editor.view.h} = 0 で鏡映`, onclick: () => { begin(); b.p = mirror(b, editor.view.h, 0); commit(); } }, "鏡映"),
      el("button", { class: "btn ghost small danger", title: "削除 (Del)", onclick: deleteSel }, "削除"))));
  root.append(el("label", { class: "field inline" }, el("span", {}, "名前"), name));
  const grid = el("div", { class: "param-grid", id: "propParams" });
  BODY_TYPES[b.type].params.forEach((k, i) => {
    grid.append(el("label", {}, k, numInput(b.p[i], v => { b.p[i] = v; up(); }, { "data-i": i })));
  });
  root.append(el("p", { class: "small muted" }, PARAM_HELP[b.type]), grid);
  const matSel = el("select", {});
  matSel.append(el("option", { value: "0" }, "真空（void）"));
  for (const m of S.project.materials) matSel.append(el("option", { value: String(m.id), selected: Number(b.mat) === m.id }, `mat[${m.id}] ${m.name || m.lib}`));
  matSel.value = String(b.mat || 0);
  matSel.addEventListener("change", () => { begin(); b.mat = Number(matSel.value); commit(); renderProps(true); });
  const m = S.project.materials.find(x => x.id === Number(b.mat));
  const dens = numInput(b.density ?? "", v => { b.density = v; up(); }, { placeholder: m ? `${m.density ?? S.schema.materials[m.lib]?.density} (材料の値)` : "–" });
  dens.addEventListener("input", () => { if (dens.value.trim() === "") { delete b.density; dens.classList.remove("bad"); up(); } });
  root.append(el("div", { class: "param-grid" }, el("label", {}, "材料", matSel), el("label", {}, "密度 g/cm³（上書き）", dens)));
  const lock = el("input", { type: "checkbox" }); lock.checked = !!b.locked;
  lock.addEventListener("change", () => { b.locked = lock.checked; save(); editor.invalidate(); });
  root.append(el("div", { class: "btns small" }, el("label", { class: "chk" }, lock, "ロック（キャンバスで動かさない）"),
    el("span", { class: "muted mono", id: "propVol" }, validBody(b) ? `体積 ${fmtE(volume(b))} cm³` : "寸法が不正です")));
}

// ドラッグ中はフォームを作り直さず値だけ更新（フォーカスを奪わない）
function renderPropsValues() {
  const b = S.project.bodies.find(x => x.id === S.sel);
  if (!b) return;
  $$("#propParams input").forEach(inp => {
    const i = Number(inp.dataset.i);
    if (document.activeElement !== inp) { inp.value = fmtNum(b.p[i], 8); inp.classList.remove("bad"); }
  });
  const v = $("#propVol"); if (v) v.textContent = validBody(b) ? `体積 ${fmtE(volume(b))} cm³` : "寸法が不正です";
}

function duplicateSel() {
  const b = S.project.bodies.find(x => x.id === S.sel);
  if (!b) return;
  begin();
  const c = structuredClone(b);
  c.id = newId(); c.name = `${b.name || b.id} copy`;
  const d = [0, 0, 0]; d[AX[editor.view.h]] = editor.snap || 1;
  c.p = (b.type === "RPP") ? c.p.map((q, i) => q + d[Math.floor(i / 2)]) : c.p.map((q, i) => i < 3 ? q + d[i] : q);
  S.project.bodies.push(c);
  S.sel = c.id;
  commit();
}
function deleteSel() {
  const i = S.project.bodies.findIndex(x => x.id === S.sel);
  if (i < 0) return;
  begin();
  const [b] = S.project.bodies.splice(i, 1);
  for (const t of S.project.tallies) if (t.reg) t.reg = t.reg.filter(x => x !== b.id);
  S.sel = null;
  commit();
}
function nudge(dh, dv) {
  const b = S.project.bodies.find(x => x.id === S.sel);
  if (!b || b.locked) return;
  begin();
  const d = [0, 0, 0]; d[AX[editor.view.h]] = dh; d[AX[editor.view.v]] = dv;
  b.p = b.type === "RPP" ? b.p.map((q, i) => q + d[Math.floor(i / 2)]) : b.p.map((q, i) => i < 3 ? q + d[i] : q);
  commit();
}

// 数値で追加するダイアログ
function openBodyDialog() {
  const dlg = $("#bodyDlg");
  const typeSel = $("#bdType");
  typeSel.replaceChildren(...Object.entries(BODY_TYPES).map(([k, v]) => el("option", { value: k }, v.label)));
  const defaults = { RPP: [-5, 5, -5, 5, -5, 5], SPH: [0, 0, 0, 5], RCC: [0, 0, -5, 0, 0, 10, 3], TRC: [0, 0, -5, 0, 0, 10, 3, 1],
    BOX: [-5, -5, -5, 10, 0, 0, 0, 10, 0, 0, 0, 10], ELL: [0, 0, 0, 0, 0, 6, 3] };
  const fill = () => {
    const t = typeSel.value;
    $("#bdHelp").textContent = PARAM_HELP[t];
    $("#bdParams").replaceChildren(...BODY_TYPES[t].params.map((k, i) => el("label", {}, k, el("input", { value: defaults[t][i], "data-i": i, class: "mono" }))));
  };
  typeSel.onchange = fill; fill();
  dlg.onclose = () => {
    if (dlg.returnValue !== "ok") return;
    const p = $$("#bdParams input").map(i => Number(i.value));
    const body = { id: newId(), type: typeSel.value, p, mat: currentMat() };
    body.name = `${body.type.toLowerCase()}${S.project.bodies.length + 1}`;
    if (!validBody(body)) { toast("寸法が不正です", true); return; }
    begin(); S.project.bodies.push(body); S.sel = body.id; commit();
  };
  dlg.showModal();
}

// ------------------------------------------------------------------ プレビュー

let previewTimer = null, previewSeq = 0;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, 350);
}
async function runPreview() {
  const seq = ++previewSeq;
  const msgs = $("#previewMsgs");
  try {
    const r = await api("/api/preview", { body: { project: S.project } });
    if (seq !== previewSeq) return;
    if (!S.raw.on) msgs.replaceChildren();
    if (r.ok) {
      S.preview = { input: r.input, meta: r.meta };
      S.previewOk = true;
      if (!S.raw.on) {
        $("#inpPreview").textContent = r.input;
        for (const w of r.meta.warnings) msgs.append(el("div", { class: "msg warn" }, w));
      }
      $$("[data-cells]").forEach(x => { x.textContent = cellText(S); });
      $$("[data-tfile]").forEach(x => { x.textContent = r.meta.files?.[Number(x.dataset.tfile)]?.file || ""; });
    } else {
      S.previewOk = false;
      if (!S.raw.on) msgs.append(el("div", { class: "msg bad" }, r.error));
    }
    syncRunButtons();
    editor.invalidate();
    S.view3d && S.view3d.update();
    renderPropsCell();
  } catch (e) {
    if (seq !== previewSeq) return;
    if (!S.raw.on) msgs.replaceChildren(el("div", { class: "msg bad" }, `サーバに届きません（${e.message}）。python server.py で起動してください`));
  }
}

// ---- 直接編集モード（.inp のアップロード・テキスト編集）
const RAW_KEY = "phitscon.rawinp.v1";
const currentInp = () => S.raw.on ? $("#inpEditor").value : $("#inpPreview").textContent;

function syncRunButtons() {
  const raw = S.raw.on;
  $("#btnRun").disabled = !(raw ? S.raw.ok : S.previewOk);
  $("#btnSweep").disabled = raw || !S.previewOk;
  for (const id of ["#btnGshow", "#btnG3d"]) {
    $(id).disabled = raw;
    $(id).title = raw ? "直接編集中は使えません（UI の設定から描くボタンです）" : "";
  }
  $("#btnEditInp").hidden = raw;
  $("#rawBar").hidden = !raw;
  $("#inpModeTag").hidden = !raw;
  $("#inpEditor").hidden = !raw;
  $("#inpPreview").hidden = raw;
  $("#inpStat").hidden = !raw;
}

function enterRaw(text, name, note) {
  S.raw.on = true; S.raw.ok = false; S.raw.meta = null; S.raw.name = name || "phits.inp";
  $("#inpEditor").value = text;
  try { localStorage.setItem(RAW_KEY, JSON.stringify({ text, name: S.raw.name })); } catch (_) { /* noop */ }
  syncRunButtons();
  checkRaw();
  updateEstimate();
  if (note) toast(note);
}

function leaveRaw() {
  S.raw.on = false; S.raw.meta = null;
  try { localStorage.removeItem(RAW_KEY); } catch (_) { /* noop */ }
  $("#previewMsgs").replaceChildren();
  if (S.preview) $("#inpPreview").textContent = S.preview.input;
  syncRunButtons();
  schedulePreview();
  updateEstimate();
}

let rawTimer = null, rawSeq = 0;
function scheduleRawCheck() {
  S.raw.ok = false; syncRunButtons();
  const text = $("#inpEditor").value;
  try { localStorage.setItem(RAW_KEY, JSON.stringify({ text, name: S.raw.name })); } catch (_) { /* noop */ }
  clearTimeout(rawTimer);
  rawTimer = setTimeout(checkRaw, 400);
}
async function checkRaw() {
  const seq = ++rawSeq;
  const msgs = $("#previewMsgs");
  const text = $("#inpEditor").value;
  try {
    const r = await api("/api/inp/check", { body: { text } });
    if (seq !== rawSeq || !S.raw.on) return;
    msgs.replaceChildren();
    S.raw.ok = !!r.ok;
    S.raw.meta = r.ok ? r.meta : null;
    if (r.ok) {
      for (const w of r.meta.warnings) msgs.append(el("div", { class: "msg warn" }, w));
      const m = r.meta;
      $("#inpStat").textContent = `${r.lines} 行 ・ maxcas ${m.maxcas ?? "?"} × maxbch ${m.maxbch ?? "?"} ・ タリー出力 ${m.files.length ? m.files.map(f => f.file).join(", ") : "なし"}`;
    } else {
      msgs.append(el("div", { class: "msg bad" }, r.error));
      $("#inpStat").textContent = "";
    }
    syncRunButtons();
    updateEstimate();
  } catch (e) {
    if (seq !== rawSeq || !S.raw.on) return;
    msgs.replaceChildren(el("div", { class: "msg bad" }, `サーバに届きません（${e.message}）`));
  }
}

function decodeInp(buf) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch (_) { return new TextDecoder("shift_jis").decode(buf); }   // 日本語 Windows のエディタで保存した .inp
}
async function uploadInp(file) {
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast("2 MB を超えるファイルは読み込めません", true); return; }
  if (S.raw.on && $("#inpEditor").value.trim() && !confirm("編集中のテキストを、読み込んだファイルで置き換えますか？")) return;
  enterRaw(decodeInp(await file.arrayBuffer()), file.name, `${file.name} を読み込みました`);
}

function bindRawUi() {
  const ed = $("#inpEditor");
  $("#btnUploadInp").addEventListener("click", () => $("#fileInp").click());
  $("#fileInp").addEventListener("change", e => { uploadInp(e.target.files[0]); e.target.value = ""; });
  $("#btnEditInp").addEventListener("click", () => {
    if (!S.previewOk) { toast("いまの設定にエラーがあるため、入力を作れません。空のテンプレートから始めるにはファイルをアップロードしてください", true); return; }
    enterRaw(S.preview.input, "phits.inp", "テキスト編集に切り替えました");
  });
  $("#btnLeaveRaw").addEventListener("click", () => {
    if (ed.value.trim() && !confirm("編集したテキストは破棄され、UI の設定から入力を作り直します。よろしいですか？")) return;
    leaveRaw();
  });
  ed.addEventListener("input", scheduleRawCheck);
  ed.addEventListener("keydown", e => {
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {   // フォーカス移動ではなく字下げ
      e.preventDefault();
      ed.setRangeText("  ", ed.selectionStart, ed.selectionEnd, "end");
      scheduleRawCheck();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!$("#btnRun").disabled) startRun();
    }
  });
  const card = $("#inpCard");
  const hasFile = e => [...(e.dataTransfer?.types || [])].includes("Files");
  card.addEventListener("dragover", e => { if (hasFile(e)) { e.preventDefault(); card.classList.add("drop"); } });
  card.addEventListener("dragleave", e => { if (!card.contains(e.relatedTarget)) card.classList.remove("drop"); });
  card.addEventListener("drop", e => {
    card.classList.remove("drop");
    if (!hasFile(e)) return;
    e.preventDefault();
    uploadInp(e.dataTransfer.files[0]);
  });
}
function renderPropsCell() {
  // セル番号は preview で決まるので、選択中ならヘッダだけ直す
  const b = S.project.bodies.find(x => x.id === S.sel);
  const h = $("#props h3");
  if (b && h) { const cell = S.preview?.meta?.cells?.[b.id]; h.textContent = `${BODY_TYPES[b.type].label}${cell ? `  ·  cell ${cell}` : ""}`; }
}

function updateEstimate() {
  const e = $("#estimate");
  const pr = S.raw.on ? (S.raw.meta || {}) : S.project.parameters;
  const n = pr.maxcas * pr.maxbch;
  if (!Number.isFinite(n)) { e.textContent = ""; return; }
  // 直近の完了ランの 1 ヒストリーあたり CPU 時間から見積もる
  const last = S.runs.find(r => r.status === "done" && r.summary?.cpu_time_s && r.maxcas && r.maxbch);
  if (!last) { e.textContent = `総ヒストリー ${n.toLocaleString()}`; return; }
  const per = last.summary.cpu_time_s / (last.maxcas * last.maxbch);
  const sec = per * n;
  e.textContent = `総ヒストリー ${n.toLocaleString()} ・ 目安 ${sec < 60 ? sec.toFixed(1) + " 秒" : (sec / 60).toFixed(1) + " 分"}（直近の ${last.name} から、条件が違えば大きくずれます）`;
}

// ------------------------------------------------------------------ 実行

async function startRun() {
  if (!(S.raw.on ? S.raw.ok : S.previewOk)) { toast("入力にエラーがあります", true); return; }
  const name = $("#runName").value.trim() || undefined;
  try {
    const r = await api("/api/runs", { body: S.raw.on ? { name, inp: $("#inpEditor").value } : { name, project: S.project } });
    toast(`${r.job.name} を${r.job.status === "queued" ? "キューに入れました" : "開始しました"}`);
    $("#runName").value = "";
    followLog(r.job.name);
    await refreshRuns();
  } catch (e) { toast(e.message, true); }
}

function followLog(name) {
  S.logRun = name; S.logOffset = 0;
  $("#log").textContent = "";
  $("#logName").textContent = name;
  clearTimeout(pollLog._t);
  pollLog();
}
async function pollLog() {
  const name = S.logRun;
  if (!name) return;
  try {
    const j = await api(`/api/runs/${encodeURIComponent(name)}/log?offset=${S.logOffset}`);
    if (name !== S.logRun) return;
    const box = $("#log");
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
    box.textContent += j.data;
    if (atBottom) box.scrollTop = box.scrollHeight;
    S.logOffset = j.offset;
    const pg = $("#progress");
    if (j.progress && j.progress.total) {
      pg.hidden = false;
      const f = Math.min(1, j.progress.current / j.progress.total);
      pg.querySelector(".bar").style.width = `${f * 100}%`;
      pg.querySelector("span").textContent = `batch ${j.progress.current} / ${j.progress.total}  ·  ${j.status}`;
    }
    if (["running", "queued", "post"].includes(j.status)) pollLog._t = setTimeout(pollLog, 1000);
    else { refreshRuns(); if (S.openRun === name || !S.openRun) openResult(name); }
  } catch (e) { pollLog._t = setTimeout(pollLog, 3000); }
}

// ---- スイープ
function sweepParams() {
  const out = [];
  S.project.sources.forEach((s, i) => {
    const who = S.project.sources.length > 1 ? `線源 ${i + 1} の ` : "";
    if (s.kind === "cosmic") {
      out.push([`sources.${i}.cosmic.alt`, `高度 [km]（現在 ${s.cosmic.alt}）`], [`sources.${i}.cosmic.lat`, `緯度（現在 ${s.cosmic.lat}）`]);
      return;
    }
    if (s.kind === "ri") {
      out.push([`sources.${i}.nuclide`, `${who}核種（現在 ${s.nuclide}）`], [`sources.${i}.activity`, `${who}放射能 [Bq]（現在 ${s.activity}）`]);
    } else {
      if (s.energy?.mode === "mono") out.push([`sources.${i}.energy.e0`, `${who}線源エネルギー e0 [${energyUnit(s.proj)}]（現在 ${s.energy.e0}）`]);
      if (s.energy?.mode === "gauss") out.push([`sources.${i}.energy.eg0`, `${who}線源の中心エネルギー eg0（現在 ${s.energy.eg0}）`]);
      out.push([`sources.${i}.proj`, `${who}入射粒子 proj（現在 ${s.proj}）`]);
    }
  });
  S.project.bodies.forEach((b, i) => {
    BODY_TYPES[b.type].params.forEach((k, j) => out.push([`bodies.${i}.p.${j}`, `${b.name || b.id} の ${k}（現在 ${b.p[j]}）`]));
    out.push([`bodies.${i}.mat`, `${b.name || b.id} の材料番号（現在 ${b.mat}）`]);
    out.push([`bodies.${i}.density`, `${b.name || b.id} の密度（現在 ${b.density ?? "材料の値"}）`]);
  });
  out.push(["parameters.rseed", "乱数の種 rseed"]);
  return out;
}
function parseValues(s) {
  s = s.trim();
  const m = /^([-+\d.eE]+)\s*:\s*([-+\d.eE]+)\s*:\s*(\d+)$/.exec(s);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), n = Number(m[3]);
    if (n < 1 || n > 50) return null;
    return Array.from({ length: n }, (_, i) => n === 1 ? a : r4(a + (b - a) * i / (n - 1)));
  }
  const parts = s.split(/[,\s]+/).filter(Boolean);
  return parts.map(p => (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(p) ? Number(p) : p));
}
function openSweep() {
  const dlg = $("#sweepDlg");
  const sel = $("#swParam");
  sel.replaceChildren(...sweepParams().map(([v, l]) => el("option", { value: v }, l)));
  const pv = () => {
    const vals = parseValues($("#swValues").value);
    $("#swPreview").textContent = vals && vals.length ? `${vals.length} 本: ${vals.join(", ")}` : "値を入れてください";
    $("#swOk").disabled = !(vals && vals.length && vals.length <= 50);
  };
  $("#swValues").oninput = pv; pv();
  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;
    const values = parseValues($("#swValues").value);
    const label = sel.selectedOptions[0].textContent.replace(/（現在.*$/, "");
    try {
      const r = await api("/api/runs/sweep", { body: { base: $("#swBase").value.trim() || "sweep", project: S.project, param: sel.value, values, label } });
      toast(`${r.names.length} 本を積みました（${r.group}）`);
      followLog(r.names[0]);
      await refreshRuns();
    } catch (e) { toast(e.message, true); }
  };
  dlg.showModal();
}

// ---- ジオメトリ確認
async function geomCheck(mode) {
  const box = $("#geomResult");
  box.replaceChildren(el("div", { class: "small muted" }, "PHITS で描いています…"));
  const opts = mode === "gshow" ? { views: [editor.viewKey], slice: { [editor.view.d]: editor.slice } }
    : { ...(S.view3d ? S.view3d.eyeAngles() : {}), heaven: editor.view.v,
        cutaway: $("#chkClip").checked ? { view: editor.viewKey, slice: editor.slice } : null };
  try {
    const r = await api("/api/geomcheck", { body: { project: S.project, mode, options: opts } });
    box.replaceChildren();
    for (const e of r.errors || []) box.append(el("div", { class: "msg bad" }, e));
    for (const p of r.png) {
      const src = `${API}/api/geomcheck/${r.tag}/${p}`;
      box.append(el("img", { src, alt: p, onclick: () => lightbox(src, p) }));
    }
    if (!r.png.length) box.append(el("pre", { class: "log" }, r.log_tail));
  } catch (e) { box.replaceChildren(el("div", { class: "msg bad" }, e.message)); }
}

function lightbox(src, cap) {
  $("#lbImg").src = src; $("#lbCap").textContent = cap || "";
  $("#lightbox").showModal();
}

// ------------------------------------------------------------------ 環境・履歴

async function refreshEnv() {
  try {
    const e = await api("/api/env");
    S.env = e;
    const pills = [
      [e.phits_exe ? "ok" : "bad", e.phits_exe ? `PHITS ${e.os}` : "PHITS なし"],
      [e.ghostscript ? "ok" : "warn", e.ghostscript ? "Ghostscript" : "gs なし（png 化不可）"],
      [e.matplotlib ? "ok" : "warn", e.matplotlib ? `matplotlib ${e.matplotlib}` : "matplotlib なし"],
      [e.running.length ? "run" : "", `実行中 ${e.running.length} / ${e.max_concurrent}${e.queued.length ? ` ・ 待ち ${e.queued.length}` : ""}`],
    ];
    $("#env").replaceChildren(...pills.map(([c, t]) => el("span", { class: `pill ${c}` }, t)));
  } catch (_) {
    $("#env").replaceChildren(el("span", { class: "pill bad" }, "サーバ未接続（入力ファイルの作成だけできます）"));
  }
}

const STATUS_LABEL = { queued: ["待ち", ""], running: ["実行中", "run"], post: ["後処理", "run"], done: ["完了", "ok"], failed: ["失敗", "bad"], cancelled: ["中止", "warn"], broken: ["記録が壊れています", "warn"], unknown: ["不明", ""] };

function dur(a, b) {
  if (!a) return "";
  const s = ((b ? new Date(b) : new Date()) - new Date(a)) / 1000;
  if (!Number.isFinite(s) || s < 0) return "";
  return s < 60 ? `${s.toFixed(0)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分` : `${(s / 3600).toFixed(1)} 時間`;
}
function localTime(iso) { if (!iso) return ""; const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }

async function refreshRuns() {
  try {
    const r = await api("/api/runs");
    S.runs = r.runs;
    renderRuns();
    updateEstimate();
    if (S.openRun) {
      const cur = S.runs.find(x => x.name === S.openRun);
      if (cur && cur.status !== S._openStatus) openResult(S.openRun, true);
    }
  } catch (_) { /* サーバ未接続 */ }
}

function renderRuns() {
  const tb = $("#runRows");
  const q = $("#histFilter").value.trim().toLowerCase();
  const rows = S.runs.filter(r => !q || [r.name, r.title, r.notes, ...(r.tags || []), r.sweep?.group].join(" ").toLowerCase().includes(q));
  tb.replaceChildren();
  if (!rows.length) tb.append(el("tr", {}, el("td", { colspan: 7, class: "muted" }, S.runs.length ? "該当なし" : "まだ実行していません")));
  for (const r of rows) {
    const [lab, cls] = STATUS_LABEL[r.status] || STATUS_LABEL.unknown;
    const cb = el("input", { type: "checkbox", title: "比較に使う" });
    cb.checked = S.checked.has(r.name);
    cb.addEventListener("change", () => { cb.checked ? S.checked.add(r.name) : S.checked.delete(r.name); $("#btnCompare").disabled = S.checked.size < 2; });
    const prog = r.progress && r.progress.total ? ` ${r.progress.current}/${r.progress.total}` : "";
    const actions = el("div", { class: "btns" });
    actions.append(el("button", { class: "btn ghost small", title: "この設定をエディタに読み込む", onclick: () => loadRunProject(r.name) }, "設定を読込"));
    if (["running", "queued"].includes(r.status)) actions.append(el("button", { class: "btn ghost small danger", onclick: () => cancelRun(r.name) }, "中止"));
    else actions.append(el("button", { class: "btn ghost small danger", onclick: () => deleteRun(r.name) }, "削除"));
    if (r.sweep) actions.append(el("button", { class: "btn ghost small", title: "同じスイープの結果を並べる", onclick: () => { S.checked = new Set(S.runs.filter(x => x.sweep?.group === r.sweep.group).map(x => x.name)); renderRuns(); openCompare(); } }, "スイープ比較"));
    const tr = el("tr", { class: S.openRun === r.name ? "sel" : "" },
      el("td", {}, cb),
      el("td", { class: "nm", onclick: () => openResult(r.name) }, r.name),
      el("td", {}, el("span", { class: `pill ${cls}` }, lab + prog)),
      el("td", {}, r.title || "", r.raw ? el("span", { class: "tag", title: "UI の設定ではなく、.inp のテキストをそのまま実行" }, "直接入力") : null, r.sweep ? el("span", { class: "tag" }, `${r.sweep.label} = ${r.sweep.value}`) : null, ...(r.tags || []).map(t => el("span", { class: "tag" }, t))),
      el("td", { class: "mono small" }, localTime(r.started || r.queued)),
      el("td", { class: "mono small" }, r.summary?.cpu_time_s ? `${dur(r.started, r.finished)} (cpu ${r.summary.cpu_time_s.toFixed(1)} s)` : dur(r.started, r.finished)),
      el("td", {}, actions));
    tb.append(tr);
  }
  $("#btnCompare").disabled = S.checked.size < 2;
}

async function loadRunProject(name) {
  try {
    const r = await api(`/api/runs/${encodeURIComponent(name)}`);
    if (r.raw || !r.project) {   // 直接編集で実行したものと、設定の記録が無い・壊れているものは、入力テキストを読み戻す
      const inp = await api(`/api/runs/${encodeURIComponent(name)}/inp`);
      enterRaw(inp.text, `${name}.inp`, r.broken.includes("project.json") ? `設定の記録が壊れているので、${name} の入力ファイルを代わりに開きました` : `${name} の入力ファイルを読み込みました`);
    } else {
      if (S.raw.on) leaveRaw();
      loadProject(r.project, `${name} の設定`);
    }
  } catch (e) { toast(e.message, true); }
}
async function cancelRun(name) {
  if (!confirm(`${name} を中止しますか？`)) return;
  try { await api(`/api/runs/${encodeURIComponent(name)}/cancel`, { body: {} }); toast("中止しました"); refreshRuns(); } catch (e) { toast(e.message, true); }
}
async function deleteRun(name) {
  if (!confirm(`${name} を削除しますか？（出力ファイルもすべて消えます）`)) return;
  try {
    await api(`/api/runs/${encodeURIComponent(name)}/delete`, { body: { confirm: name } });
    S.checked.delete(name);
    if (S.openRun === name) { S.openRun = null; $("#result").hidden = true; }
    toast("削除しました"); refreshRuns();
  } catch (e) { toast(e.message, true); }
}

// ------------------------------------------------------------------ 結果の表示

const fileUrl = (name, f, dl) => `${API}/api/runs/${encodeURIComponent(name)}/files/${f}${dl ? "?dl=1" : ""}`;

async function openResult(name, quiet) {
  S.openRun = name;
  const box = $("#result");
  let r;
  try { r = await api(`/api/runs/${encodeURIComponent(name)}`); } catch (e) { if (!quiet) toast(e.message, true); return; }
  S._openStatus = r.status;
  renderRuns();
  box.hidden = false;
  box.replaceChildren();
  const [lab, cls] = STATUS_LABEL[r.status] || STATUS_LABEL.unknown;
  box.append(el("div", { class: "result-head" },
    el("div", {}, el("h2", {}, `${r.name}  `, el("span", { class: `pill ${cls}` }, lab)), el("div", { class: "small muted" }, r.title || "")),
    el("div", { class: "btns" },
      el("button", { class: "btn small", onclick: () => loadRunProject(name) }, r.raw ? "入力をエディタに読込" : "設定をエディタに読込"),
      el("button", { class: "btn small", onclick: () => followLog(name) }, "ログを表示"),
      el("a", { class: "btn small", href: fileUrl(name, "phits.inp"), target: "_blank" }, "入力ファイル"),
      el("a", { class: "btn small", href: fileUrl(name, "phits.out"), target: "_blank" }, "phits.out"),
      el("a", { class: "btn small", href: `${API}/api/runs/${encodeURIComponent(name)}/download` }, "ZIP"),
      el("button", { class: "btn ghost small", onclick: () => { box.hidden = true; S.openRun = null; renderRuns(); } }, "閉じる"))));
  const sm = r.summary || {};
  box.append(el("dl", { class: "kv" },
    el("dt", {}, "ヒストリー"), el("dd", {}, r.maxcas && r.maxbch ? `${r.maxcas} × ${r.maxbch} = ${(r.maxcas * r.maxbch).toLocaleString()}` : "–"),
    el("dt", {}, "CPU 時間"), el("dd", {}, sm.cpu_time_s != null ? `${sm.cpu_time_s} s` : "–"),
    el("dt", {}, "PHITS"), el("dd", {}, sm.version ? `ver. ${sm.version}${r.omp_threads ? ` ・ OpenMP ${r.omp_threads}` : ""}` : "–"),
    el("dt", {}, "ジオメトリエラー"), el("dd", {}, sm.geometry_errors ?? "–"),
    el("dt", {}, "開始 / 終了"), el("dd", {}, `${localTime(r.started)} → ${localTime(r.finished)}  (${dur(r.started, r.finished)})`)));
  if (r.error) box.append(el("div", { class: "msg bad" }, r.error));
  const lost = { "job.json": "計算の状態・時間・メモ", "project.json": "画面で決めた設定", "meta.json": "グラフの一覧" };
  if (r.broken.length) box.append(el("div", { class: "msg warn" }, `この計算の記録（${r.broken.join("、")}）が壊れていて、${r.broken.map(f => lost[f]).join("、")}を読めません。壊れたファイルは上書きせずに残しています。`,
    r.broken.includes("project.json") ? "「設定をエディタに読込」を押すと、入力ファイルを代わりに開きます。" : "", r.png.length ? "結果の図は、下に出ているものを使えます。" : ""));
  for (const w of r.warnings || []) box.append(el("div", { class: "msg warn" }, w));
  if (r.post?.eps_error) box.append(el("div", { class: "msg warn" }, `eps → png: ${r.post.eps_error}`));
  if (["running", "queued", "post"].includes(r.status)) {
    box.append(el("p", { class: "muted" }, "計算中です。終わると図がここに出ます。"));
    return;
  }
  // ANGEL の図
  const pngs = r.png.slice().sort((a, b) => (a.includes("_err") - b.includes("_err")) || a.localeCompare(b));
  if (pngs.length) {
    box.append(el("h3", {}, "ANGEL の図（PHITS 純正）"));
    const g = el("div", { class: "gallery" });
    for (const p of pngs) {
      const src = fileUrl(name, p) + `?t=${Date.now()}`;
      g.append(el("figure", {}, el("img", { src, alt: p, loading: "lazy", onclick: () => lightbox(src, p) }),
        el("figcaption", {}, p, "  ", el("a", { href: fileUrl(name, p.replace(/\.png$/, ".eps"), true) }, "eps"))));
    }
    box.append(g);
  }
  // インタラクティブな図
  if (r.tally_files?.length) {
    box.append(el("h3", {}, "インタラクティブ表示"));
    const pb = el("div", { class: "plotbox" });
    const sel = el("select", {}, ...r.tally_files.map(f => el("option", { value: f.file }, `${f.file}  (${[f.type, f.axis, f.unit].filter(Boolean).join(", ")})`)));
    pb.append(el("div", { class: "plot-controls" }, el("label", {}, "タリー ", sel)));
    const area = el("div");
    pb.append(area);
    sel.addEventListener("change", () => showTally(name, sel.value, area));
    box.append(pb);
    showTally(name, sel.value, area);
  }
  // matplotlib
  box.append(el("h3", {}, "matplotlib で書き出し"));
  const mp = el("div", { class: "plotbox" });
  const fmt = el("select", {}, ...["png", "pdf", "svg"].map(x => el("option", { value: x }, x)));
  const scale = el("select", {}, el("option", { value: "" }, "自動"), el("option", { value: "log" }, "対数"), el("option", { value: "linear" }, "線形"));
  const cmap = el("select", {}, ...["viridis", "turbo", "jet", "magma", "inferno", "plasma", "cividis", "gray"].map(x => el("option", { value: x }, x)));
  const csv = el("input", { type: "checkbox" });
  const xlog = el("input", { type: "checkbox" });
  const out = el("div", { class: "gallery" });
  const listPlots = files => {
    out.replaceChildren(...files.filter(f => !f.endsWith(".csv")).map(f => {
      const u = fileUrl(name, `plots/${f}`) + `?t=${Date.now()}`;
      return el("figure", {}, f.endsWith(".png") ? el("img", { src: u, onclick: () => lightbox(u, f) }) : el("div", { class: "pad" }, f),
        el("figcaption", {}, el("a", { href: fileUrl(name, `plots/${f}`, true) }, f), ...files.filter(c => c === f.replace(/\.\w+$/, ".csv")).map(c => ["  ", el("a", { href: fileUrl(name, `plots/${c}`, true) }, "csv")]).flat()));
    }));
  };
  mp.append(el("div", { class: "plot-controls" },
    el("label", {}, "形式 ", fmt), el("label", {}, "縦軸 ", scale), el("label", {}, "カラーマップ ", cmap),
    el("label", { class: "chk" }, xlog, "横軸を対数"), el("label", { class: "chk" }, csv, "CSV も"),
    el("button", { class: "btn small", onclick: async ev => {
      ev.target.disabled = true;
      try {
        const res = await api(`/api/runs/${encodeURIComponent(name)}/plot`, { body: { options: { format: fmt.value, scale: scale.value || undefined, cmap: cmap.value, csv: csv.checked, xlog: xlog.checked } } });
        if (res.errors?.length) toast(res.errors[0], true);
        const all = (await api(`/api/runs/${encodeURIComponent(name)}`)).plots;
        listPlots(all);
      } catch (e) { toast(e.message, true); }
      ev.target.disabled = false;
    } }, "図を作る")), out);
  box.append(mp);
  if (r.plots?.length) listPlots(r.plots);
  // メモ
  box.append(el("h3", {}, "メモ・タグ"));
  const notes = el("textarea", { class: "notes" }); notes.value = r.notes || "";
  const tags = el("input", { value: (r.tags || []).join(", "), placeholder: "カンマ区切り" });
  const noSave = r.broken.includes("job.json");
  notes.disabled = tags.disabled = noSave;
  if (noSave) notes.placeholder = "記録が壊れているので、メモは保存できません";
  box.append(notes, el("div", { class: "btns" }, el("label", { class: "field inline" }, el("span", {}, "タグ"), tags),
    el("button", { class: "btn small", disabled: noSave, onclick: async () => {
      try { await api(`/api/runs/${encodeURIComponent(name)}/notes`, { body: { notes: notes.value, tags: tags.value.split(",").map(s => s.trim()).filter(Boolean) } }); toast("保存しました"); refreshRuns(); }
      catch (e) { toast(e.message, true); }
    } }, "保存")));
}

const tallyCache = new Map();
async function fetchTally(name, file) {
  const key = `${name}/${file}`;
  if (tallyCache.has(key)) return tallyCache.get(key);
  const d = await api(`/api/runs/${encodeURIComponent(name)}/tally/${file}`);
  tallyCache.set(key, d);
  return d;
}

async function showTally(name, file, area) {
  area.replaceChildren(el("p", { class: "muted small" }, "読み込み中…"));
  let d;
  try { d = await fetchTally(name, file); } catch (e) { area.replaceChildren(el("div", { class: "msg bad" }, e.message)); return; }
  area.replaceChildren();
  if (!d.blocks.length) { area.append(el("p", { class: "muted" }, "データのブロックが見つかりませんでした")); return; }
  const page = el("select", {}, ...d.blocks.map((b, i) => el("option", { value: i }, b.page || `page ${i + 1}`)));
  const ctl = el("div", { class: "plot-controls" });
  if (d.blocks.length > 1) ctl.append(el("label", {}, "ページ ", page));
  const body = el("div");
  area.append(ctl, body);
  const draw = () => {
    const blk = d.blocks[Number(page.value)];
    body.replaceChildren();
    if (blk.coincidence) drawCoincidence(blk, S.runs.find(r => r.name === name)?.tally_files?.find(f => f.file === file), body);
    if (blk.kind === "2d") draw2d(blk, body); else draw1d(blk, body);
  };
  page.addEventListener("change", draw);
  draw();
}

// 同時計数の数え上げ。T-Deposit2 の表を、しきい値以上のビンで足す（誤差はビンごとに独立として合成）
function drawCoincidence(blk, info, body) {
  const [n1, n2] = info?.regs || ["検出器 1", "検出器 2"];
  const perSec = /\/s$/.test(info?.unit || "");
  const edges = blk.e1.filter((v, i) => i > 0 && i < 40 && blk.e2.includes(v));
  if (!edges.length) return;
  const def = edges.reduce((a, b) => Math.abs(b - 0.5) < Math.abs(a - 0.5) ? b : a);
  const thr = el("select", {}, ...edges.map(v => el("option", { value: v, selected: v === def }, `${fmtE(v)} MeV`)));
  const out = el("dl", { class: "kv coincidence", "aria-live": "polite" });
  const sum = (a, b) => {
    let v = 0, e2 = 0;
    blk.z.forEach((row, j) => row.forEach((q, i) => { if (blk.e1[i] >= a && blk.e2[j] >= b) { v += q; e2 += (q * blk.err[j][i]) ** 2; } }));
    return [v, Math.sqrt(e2)];
  };
  const text = ([v, e]) => {
    if (!v) return "0（この粒子数では 1 回も起きませんでした。粒子数を増やしてください）";
    // 誤差の 1 桁目までで丸めて、桁をそろえる
    const digits = Math.max(0, -Math.floor(Math.log10(e)));
    const pm = v >= 1e-4 && digits < 8 ? `${v.toFixed(digits)} ± ${e.toFixed(digits)}` : `${v.toExponential(2)} ± ${e.toExponential(0)}`;
    const main = `${pm} ${perSec ? "回 / 秒" : "回（線源 1 個あたり）"}`;
    return perSec ? `${main}  ＝ 1 時間に約 ${fmtE(Number((v * 3600).toPrecision(3)))} 回` : main;
  };
  const draw = () => {
    const t = Number(thr.value);
    out.replaceChildren(el("dt", {}, "両方が同時に鳴る"), el("dd", {}, el("strong", {}, text(sum(t, t)))),
      el("dt", {}, `${n1} が鳴る`), el("dd", {}, text(sum(t, -1))), el("dt", {}, `${n2} が鳴る`), el("dd", {}, text(sum(-1, t))));
  };
  thr.addEventListener("change", draw);
  body.append(el("div", { class: "plot-controls" }, el("label", {}, "しきい値（これ以上のエネルギーで「鳴った」とみなす） ", thr)), out,
    el("p", { class: "small muted" }, "下の図は、横が検出器 1、縦が検出器 2 に落としたエネルギーです。"));
  draw();
}

function draw2d(blk, body) {
  const ctl = el("div", { class: "plot-controls" });
  const scale = el("select", {}, el("option", { value: "log" }, "対数"), el("option", { value: "lin" }, "線形"));
  const cmap = el("select", {}, ...CMAP_NAMES.map(c => el("option", { value: c, selected: c === "turbo" }, c)));
  const lo = el("input", { type: "number", step: "any", placeholder: "自動" });
  const hi = el("input", { type: "number", step: "any", placeholder: "自動" });
  const bnd = el("input", { type: "checkbox" }); bnd.checked = true;
  ctl.append(el("label", {}, "スケール ", scale), el("label", {}, "色 ", cmap), el("label", {}, "下限 ", lo), el("label", {}, "上限 ", hi),
    el("label", { class: "chk" }, bnd, "境界線"), el("span", { class: "small muted" }, "クリックでその位置の横・縦プロファイル"));
  const cv = el("canvas", { class: "heat" });
  const ro = el("div", { class: "plot-readout" });
  const pcv = el("canvas", { class: "chart" });
  body.append(ctl, cv, ro, pcv);
  const chart = new Chart1D(pcv);
  let lastQ = null, dir = "h";
  const hm = new Heatmap(cv, {
    onHover: q => { ro.textContent = q ? `(${fmtE(q.xc)}, ${fmtE(q.yc)})  値 ${fmtE(q.v)}${q.err != null ? `  相対誤差 ${(q.err * 100).toFixed(1)}%` : ""}` : ""; },
    onClick: q => { dir = lastQ && lastQ.i === q.i && lastQ.j === q.j ? (dir === "h" ? "v" : "h") : "h"; lastQ = q; prof(); },
  });
  const prof = () => {
    if (!lastQ) { chart.set([]); return; }
    const p = hm.profile(lastQ, dir);
    chart.set([{ name: p.label + (dir === "h" ? "（横）" : "（縦）"), x: p.x, y: p.y, err: p.err }], { logy: scale.value === "log", xlabel: p.xlabel, ylabel: "" });
  };
  const apply = () => {
    hm.opts.log = scale.value === "log"; hm.opts.cmap = cmap.value; hm.opts.boundary = bnd.checked;
    hm.opts.lo = lo.value === "" ? null : Number(lo.value); hm.opts.hi = hi.value === "" ? null : Number(hi.value);
    hm.draw(); prof();
  };
  [scale, cmap, bnd].forEach(x => x.addEventListener("change", apply));
  [lo, hi].forEach(x => x.addEventListener("change", apply));
  hm.set(blk, { log: blk.log !== false, cmap: "turbo" });
  scale.value = blk.log !== false ? "log" : "lin";
  // 最初は最大値の位置のプロファイル
  let best = null;
  blk.z.forEach((row, j) => row.forEach((v, i) => { if (!best || v > best.v) best = { v, i, j }; }));
  if (best) { const j = blk.y0 > blk.y1 ? blk.z.length - 1 - best.j : best.j; lastQ = { i: best.i, j, xc: hm.ext[0] + (best.i + 0.5) * hm.dx, yc: hm.ext[2] + (j + 0.5) * hm.dy }; prof(); }
}

function draw1d(blk, body) {
  const ctl = el("div", { class: "plot-controls" });
  const logy = el("input", { type: "checkbox" }); logy.checked = blk.log !== false;
  const logx = el("input", { type: "checkbox" }); logx.checked = /energy/i.test(blk.xlabel || "");
  const errs = el("input", { type: "checkbox" }); errs.checked = true;
  ctl.append(el("label", { class: "chk" }, logy, "縦軸 対数"), el("label", { class: "chk" }, logx, "横軸 対数"), el("label", { class: "chk" }, errs, "誤差棒"));
  const cv = el("canvas", { class: "chart", style: "height:340px" });
  body.append(ctl, cv);
  const ch = new Chart1D(cv);
  const draw = () => ch.set(blockToSeries(blk), { logy: logy.checked, logx: logx.checked, errors: errs.checked, xlabel: blk.xlabel, ylabel: blk.ylabel });
  [logy, logx, errs].forEach(x => x.addEventListener("change", draw));
  draw();
}

// ---- 比較
async function openCompare() {
  const names = [...S.checked];
  if (names.length < 2) return;
  S.openRun = null;
  const box = $("#result");
  box.hidden = false;
  box.replaceChildren(el("div", { class: "result-head" }, el("h2", {}, `比較（${names.length} 件）`),
    el("button", { class: "btn ghost small", onclick: () => { box.hidden = true; } }, "閉じる")));
  const runs = names.map(n => S.runs.find(r => r.name === n)).filter(Boolean)
    .sort((a, b) => (a.sweep?.index ?? 1e9) - (b.sweep?.index ?? 1e9) || a.name.localeCompare(b.name));
  // 共通のタリーファイル
  const common = runs.reduce((acc, r) => acc.filter(f => r.tally_files.some(t => t.file === f.file)), runs[0].tally_files);
  if (!common.length) { box.append(el("p", { class: "muted" }, "共通のタリーファイルがありません")); return; }
  const label = r => r.sweep ? `${r.sweep.value}` : r.name;
  const sel = el("select", {}, ...common.map(f => el("option", { value: f.file }, `${f.file} (${f.type}, ${f.axis})`)));
  const area = el("div");
  box.append(el("div", { class: "plot-controls" }, el("label", {}, "タリー ", sel),
    el("button", { class: "btn small", onclick: async () => {
      try {
        const res = await api("/api/compare", { body: { names, file: sel.value, options: { labels: runs.map(label), xlog: /eng/.test(sel.value) } } });
        const u = `${API}/api/compare/${res.tag}/${res.files[0]}`;
        area.prepend(el("figure", { class: "gallery" }, el("img", { src: u, onclick: () => lightbox(u, "compare") })));
      } catch (e) { toast(e.message, true); }
    } }, "matplotlib で重ね描き")), area);
  const draw = async () => {
    area.replaceChildren(el("p", { class: "muted small" }, "読み込み中…"));
    const datas = await Promise.all(runs.map(r => fetchTally(r.name, sel.value).catch(() => null)));
    area.replaceChildren();
    const first = datas.find(Boolean)?.blocks?.[0];
    if (first && first.kind === "1d") {
      const cv = el("canvas", { class: "chart", style: "height:360px" });
      const logx = el("input", { type: "checkbox" }); logx.checked = /energy/i.test(first.xlabel || "");
      const logy = el("input", { type: "checkbox" }); logy.checked = first.log !== false;
      area.append(el("div", { class: "plot-controls" }, el("label", { class: "chk" }, logy, "縦軸 対数"), el("label", { class: "chk" }, logx, "横軸 対数")), cv);
      const ch = new Chart1D(cv);
      const series = [];
      datas.forEach((d, k) => { if (d?.blocks?.[0]?.kind === "1d") series.push(...blockToSeries(d.blocks[0], label(runs[k]))); });
      const dr = () => ch.set(series.slice(0, 20), { logy: logy.checked, logx: logx.checked, xlabel: first.xlabel, ylabel: first.ylabel, errors: false });
      [logx, logy].forEach(x => x.addEventListener("change", dr));
      dr();
    }
    // ANGEL の図を並べる
    const grid = el("div", { class: "sweep-grid" });
    for (const r of runs) {
      const png = sel.value.replace(/\.out$/, ".png");
      if (!r.png.includes(png)) continue;
      const u = fileUrl(r.name, png);
      grid.append(el("figure", { class: "gallery", style: "display:block;margin:0" }, el("img", { src: u, onclick: () => lightbox(u, r.name) }), el("figcaption", {}, `${r.name}${r.sweep ? `  (${r.sweep.label} = ${r.sweep.value})` : ""}`)));
    }
    area.append(grid);
  };
  sel.addEventListener("change", draw);
  draw();
}

// ------------------------------------------------------------------ 起動

function bindUi() {
  $$(".tabs button").forEach(b => b.addEventListener("click", () => {
    $$(".tabs button").forEach(x => x.classList.toggle("on", x === b));
    $$(".tabpanel").forEach(p => { p.hidden = p.dataset.panel !== b.dataset.tab; });
  }));
  $$("#toolbar [data-tool]").forEach(b => b.addEventListener("click", () => setTool(b.dataset.tool)));
  $$("#viewSeg button").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));
  $("#sliceRange").addEventListener("input", e => setSlice(Number(e.target.value)));
  $("#sliceNum").addEventListener("change", e => { const v = Number(e.target.value); if (Number.isFinite(v)) setSlice(v); });
  $("#snapSel").addEventListener("change", e => { editor.snap = Number(e.target.value); });
  $("#btnFit").addEventListener("click", () => editor.fit());
  $("#btnUndo").addEventListener("click", undo);
  $("#btnRedo").addEventListener("click", redo);
  $("#chk3d").addEventListener("change", e => { $("#views").classList.toggle("no3d", !e.target.checked); setTimeout(() => editor.resize(), 0); });
  $("#chkClip").addEventListener("change", e => S.view3d && S.view3d.setClip(e.target.checked));
  $("#btnFit3d").addEventListener("click", () => S.view3d && S.view3d.fit());
  $("#btnAddBody").addEventListener("click", openBodyDialog);
  $("#btnRun").addEventListener("click", startRun);
  $("#btnSweep").addEventListener("click", openSweep);
  $("#btnGshow").addEventListener("click", () => geomCheck("gshow"));
  $("#btnG3d").addEventListener("click", () => geomCheck("3dshow"));
  $("#btnCompare").addEventListener("click", openCompare);
  $("#histFilter").addEventListener("input", renderRuns);
  $("#btnCopyInp").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(currentInp()); toast("コピーしました"); } catch (_) { toast("コピーできませんでした", true); }
  });
  $("#btnDlInp").addEventListener("click", () => {
    const blob = new Blob([currentInp()], { type: "text/plain" });
    const a = el("a", { href: URL.createObjectURL(blob), download: S.raw.on ? S.raw.name : "phits.inp" }); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  bindRawUi();
  $("#btnTheme").addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("phitscon.theme", next); } catch (_) { /* noop */ }
    editor.invalidate(); S.view3d && S.view3d.update();
  });

  $$("#modeSeg button").forEach(b => b.addEventListener("click", () => chooseMode(b.dataset.mode)));
  window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (["easy", "detail"].includes(h)) setMode(h); });

  window.addEventListener("keydown", e => {
    if (document.body.dataset.mode === "easy") return;   // 隠れている図形を、キーで動かさない
    const tag = (e.target.tagName || "").toLowerCase();
    if (["input", "textarea", "select"].includes(tag) || e.target.isContentEditable) return;
    if (document.querySelector("dialog[open]")) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === "d") { e.preventDefault(); duplicateSel(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === " ") { editor.spaceDown = true; e.preventDefault(); return; }
    const tools = { v: "select", r: "rpp", s: "sph", c: "rcc", t: "trc", e: "ell", b: "source", m: "tally", d: "measure" };
    if (tools[k]) { setTool(tools[k]); return; }
    if (k === "escape") { setTool("select"); return; }
    if (k === "f") { editor.fit(); return; }
    if (k === "1") return setView("xz");
    if (k === "2") return setView("xy");
    if (k === "3") return setView("yz");
    if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSel(); return; }
    const st = e.shiftKey ? 10 * (editor.snap || 1) : (editor.snap || 1);
    if (k === "arrowleft") { e.preventDefault(); nudge(-st, 0); }
    if (k === "arrowright") { e.preventDefault(); nudge(st, 0); }
    if (k === "arrowup") { e.preventDefault(); nudge(0, st); }
    if (k === "arrowdown") { e.preventDefault(); nudge(0, -st); }
  });
  window.addEventListener("keyup", e => { if (e.key === " ") editor.spaceDown = false; });
}

// ------------------------------------------------------------------ 「かんたん」と「くわしい」

let easy = null;
function setMode(mode) {
  const was = document.body.dataset.mode;
  document.body.dataset.mode = mode;
  $$("#modeSeg button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  if (was === mode) return;
  if (mode === "easy") { easy && easy.refresh(); return; }
  requestAnimationFrame(() => { editor.resize(); editor.fit(); S.view3d && S.view3d.fit(); });
}

// 自分で切り替えたときだけ、次に開く画面として覚える。アドレスに #easy などがあれば、それも合わせる
function chooseMode(mode) {
  try { localStorage.setItem("phitscon.screen", mode); } catch (_) { /* noop */ }
  if (["#easy", "#detail"].includes(location.hash)) history.replaceState(null, "", `#${mode}`);
  setMode(mode);
}

// 「かんたん」の設定を「くわしい」で開く。いまの設定は「元に戻す」で戻せる
function openInDetail(project) {
  if (S.raw.on && !confirm("直接編集している入力ファイルを閉じて、この設定を開きますか？")) return;
  if (S.raw.on) leaveRaw();
  chooseMode("detail");
  loadProject(project, "「かんたん」の設定");
  window.scrollTo({ top: 0 });
}

async function init3d() {
  const { loadThree, View3D } = await import("./geom/view3d.js");
  const ok = await loadThree();
  if (!ok) {
    $("#threeMsg").hidden = false;
    $("#threeMsg").textContent = "Three.js を読み込めなかったので 3D プレビューは使えません。2D 編集はそのまま使えます。";
    return;
  }
  S.view3d = new View3D($("#three"), {
    project: () => S.project, selected: () => S.sel, matColor, extras: editor.host.extras,
    select: id => editor.host.select(id), view: () => editor.viewKey, slice: () => editor.slice,
  });
  S.view3d.update();
}

async function main() {
  try { const t = localStorage.getItem("phitscon.theme"); if (t) document.documentElement.dataset.theme = t; } catch (_) { /* noop */ }
  S.project = loadSaved();
  bindUi();
  setMode(document.body.dataset.mode);
  setTool("select");
  try {
    S.schema = await api("/api/schema");
  } catch (e) {
    toast("サーバに接続できません。python server.py を起動してください", true);
    $("#env").replaceChildren(el("span", { class: "pill bad" }, "サーバ未接続"));
    return;
  }
  await refreshEnv();
  renderAll();
  try {   // 前回、直接編集していたテキストを戻す
    const saved = JSON.parse(localStorage.getItem(RAW_KEY) || "null");
    if (saved && typeof saved.text === "string" && saved.text.trim()) enterRaw(saved.text, saved.name);
  } catch (_) { /* noop */ }
  loadPresets();
  updateSliceRange();
  requestAnimationFrame(() => editor.fit());
  init3d();
  await refreshRuns();
  easy = initEasy({ S, api, toast, openDetail: openInDetail });
  const running = S.runs.find(r => ["running", "queued"].includes(r.status));
  if (running) followLog(running.name);
  setInterval(refreshRuns, 3000);
  setInterval(refreshEnv, 10000);
}

main();
