// 左パネルのフォーム（線源・材料・タリー・計算条件・プリセット）。
// どのフォームも ctx.S.project を直接書き換え、ctx.changed("forms") で知らせる。

import { BODY_TYPES } from "./geom/shapes.js";

export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else if (v === true) e.setAttribute(k, "");
    else e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

export function numInput(value, onValid, attrs = {}) {
  const inp = el("input", { type: "text", inputmode: "decimal", value: value ?? "", spellcheck: "false", ...attrs });
  inp.addEventListener("input", () => {
    const s = inp.value.trim();
    const ok = s !== "" && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);
    inp.classList.toggle("bad", !ok);
    if (ok) onValid(Number(s));
  });
  return inp;
}

function select(options, value, onChange, attrs = {}) {
  const s = el("select", attrs);
  for (const o of options) {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    const opt = el("option", { value: String(v) }, label);
    if (String(v) === String(value)) opt.selected = true;
    s.append(opt);
  }
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

function field(label, control, cls = "field") {
  return el("label", { class: cls }, el("span", {}, label), control);
}

const IONS_PER_NUCLEON = new Set(["proton", "neutron", "deuteron", "triton", "3he", "alpha"]);
export function energyUnit(proj) {
  if (IONS_PER_NUCLEON.has(proj) || /^\d+[A-Z]/.test(proj || "")) return "MeV/n";
  return "MeV";
}

const PARTICLE_LABELS = {
  proton: "陽子 proton", neutron: "中性子 neutron", photon: "光子 photon", electron: "電子 electron",
  positron: "陽電子 positron", deuteron: "重陽子 deuteron", triton: "三重陽子 triton", "3he": "ヘリウム3 3he",
  alpha: "アルファ alpha", "pion+": "π+ pion+", "pion-": "π− pion-", "muon+": "μ+ muon+", "muon-": "μ− muon-",
};

const S_TYPE_INFO = {
  1: { label: "1: 円柱・円盤・ペンシル", help: "z 軸に平行な円柱（z0 = z1 なら円盤、r0 = 0 ならペンシルビーム）",
       names: { x0: "中心 x0", y0: "中心 y0", z0: "z0（下端）", z1: "z1（上端）", r0: "半径 r0", r1: "中空半径 r1" } },
  2: { label: "2: 直方体・長方形", help: "x0〜x1, y0〜y1, z0〜z1 の中で一様（z0 = z1 なら長方形の面）",
       names: { x0: "x0", x1: "x1", y0: "y0", y1: "y1", z0: "z0", z1: "z1" } },
  3: { label: "3: ガウス（xyz 独立）", help: "中心 (x0, y0, z0)、各方向の半値全幅 x1, y1, z1",
       names: { x0: "中心 x0", y0: "中心 y0", z0: "中心 z0", x1: "FWHM x1", y1: "FWHM y1", z1: "FWHM z1" } },
  13: { label: "13: ガウス（xy 平面）", help: "xy 平面内でガウス分布（r1 = 半値全幅）、z0〜z1",
        names: { x0: "中心 x0", y0: "中心 y0", z0: "z0", z1: "z1", r1: "FWHM r1" } },
  9: { label: "9: 球・球殻", help: "中心 (x0, y0, z0)、内半径 r1・外半径 r2。dir は外向き法線に対する余弦",
       names: { x0: "中心 x0", y0: "中心 y0", z0: "中心 z0", r1: "内半径 r1", r2: "外半径 r2" } },
};

// ================================================================ 線源

export function renderSource(ctx, root) {
  const { S } = ctx;
  const src = S.project.sources[0];
  root.replaceChildren();
  const up = () => ctx.changed("forms");
  const redo = () => { renderSource(ctx, root); up(); };

  root.append(el("h3", {}, "粒子"));
  const known = S.schema.particles.includes(src.proj);
  const partSel = select([...S.schema.particles.map(p => [p, PARTICLE_LABELS[p] || p]), ["__nuc", "原子核（12C など）"]],
    known ? src.proj : "__nuc", v => { if (v !== "__nuc") { src.proj = v; redo(); } else { src.proj = "12C"; redo(); } });
  root.append(field("入射粒子 proj", partSel));
  if (!known) {
    const t = el("input", { value: src.proj, placeholder: "12C, 208Pb など" });
    t.addEventListener("input", () => { src.proj = t.value.trim(); up(); });
    root.append(field("核種（質量数 + 元素記号）", t));
  }

  root.append(el("h3", {}, "エネルギー"));
  const e = src.energy || (src.energy = { mode: "mono", e0: 100 });
  const unit = energyUnit(src.proj);
  const modes = el("div", { class: "seg" });
  for (const [m, lab] of [["mono", "単色"], ["gauss", "ガウス"], ["hist", "ヒストグラム"]]) {
    modes.append(el("button", { type: "button", class: e.mode === m ? "on" : "", onclick: () => {
      if (m === "mono") src.energy = { mode: "mono", e0: e.e0 ?? e.eg0 ?? 100 };
      if (m === "gauss") { const c = e.e0 ?? e.eg0 ?? 100; src.energy = { mode: "gauss", eg0: c, eg1: c * 0.05, eg2: 0, eg3: c * 2 }; }
      if (m === "hist") src.energy = { mode: "hist", bins: [[0, 1], [50, 2], [100, 1]], emax: 150 };
      redo();
    } }, lab));
  }
  root.append(el("div", { class: "field" }, modes));
  if (e.mode === "mono") {
    root.append(field(`e0 [${unit}]`, numInput(e.e0, v => { e.e0 = v; up(); })));
  } else if (e.mode === "gauss") {
    const g = el("div", { class: "param-grid" });
    for (const [k, lab] of [["eg0", "中心"], ["eg1", "FWHM"], ["eg2", "下限"], ["eg3", "上限"]]) {
      g.append(el("label", {}, `${lab} ${k}`, numInput(e[k], v => { e[k] = v; up(); })));
    }
    root.append(g, el("p", { class: "small muted" }, `単位は ${unit}`));
  } else {
    const ta = el("textarea", { rows: 5, class: "mono", spellcheck: "false" });
    ta.value = e.bins.map(b => `${b[0]} ${b[1]}`).join("\n");
    ta.addEventListener("input", () => {
      const rows = ta.value.split(/\n/).map(l => l.trim()).filter(Boolean).map(l => l.split(/[\s,]+/).map(Number));
      const ok = rows.length && rows.every(r => r.length === 2 && r.every(Number.isFinite));
      ta.classList.toggle("bad", !ok);
      if (ok) { e.bins = rows; up(); }
    });
    root.append(field(`各ビンの 下端 重み（1 行 1 ビン, ${unit}）`, ta),
      field(`最後のビンの上端 [${unit}]`, numInput(e.emax, v => { e.emax = v; up(); })));
  }

  root.append(el("h3", {}, "形状と位置"));
  const st = Number(src.s_type);
  root.append(field("s-type", select(Object.entries(S_TYPE_INFO).map(([k, v]) => [k, v.label]), st, v => {
    const nv = Number(v);
    const keep = { proj: src.proj, energy: src.energy, dir: src.dir };
    const defs = { 1: { x0: 0, y0: 0, z0: src.z0 ?? -10, z1: src.z0 ?? -10, r0: 0.5, r1: 0 },
      2: { x0: -1, x1: 1, y0: -1, y1: 1, z0: src.z0 ?? -10, z1: src.z0 ?? -10 },
      3: { x0: 0, y0: 0, z0: src.z0 ?? -10, x1: 1, y1: 1, z1: 0 },
      13: { x0: 0, y0: 0, z0: src.z0 ?? -10, z1: src.z0 ?? -10, r1: 1 },
      9: { x0: 0, y0: 0, z0: 0, r1: 0, r2: 1 } }[nv];
    S.project.sources[0] = { s_type: nv, ...keep, ...defs };
    if (nv === 9 && typeof keep.dir !== "string") S.project.sources[0].dir = "all";
    if (nv !== 9 && (keep.dir === "-all" || keep.dir === "iso")) S.project.sources[0].dir = 1;
    redo();
  })));
  root.append(el("p", { class: "small muted" }, S_TYPE_INFO[st].help));
  const g = el("div", { class: "param-grid" });
  for (const k of S.schema.s_types[String(st)]) {
    g.append(el("label", {}, S_TYPE_INFO[st].names[k] || k, numInput(src[k] ?? 0, v => { src[k] = v; up(); })));
  }
  root.append(g);
  root.append(el("p", { class: "small muted" }, "キャンバスの「線源」ツールでも位置と大きさを描けます。単位は cm。"));

  root.append(el("h3", {}, "方向"));
  const dirOpts = [["1", "+z 方向（dir = 1）"], ["-1", "−z 方向（dir = −1）"], ["all", "等方（dir = all）"]];
  if (st === 9) dirOpts.push(["-all", "外から内向き（dir = -all）"], ["iso", "外から一様（dir = iso）"]);
  dirOpts.push(["cos", "余弦を指定"]);
  const dv = typeof src.dir === "string" ? src.dir : (src.dir === 1 || src.dir === -1 ? String(src.dir) : "cos");
  root.append(field("dir", select(dirOpts, dv, v => {
    src.dir = v === "cos" ? 0.9 : (v === "1" || v === "-1" ? Number(v) : v); redo();
  })));
  if (dv === "cos") root.append(field("z 軸との方向余弦", numInput(src.dir, v => { src.dir = v; up(); })));
  root.append(field("広がり角 dom [度]（0 = 平行）", numInput(src.dom ?? 0, v => { src.dom = v; up(); })));
}

// ================================================================ 材料

export function renderMaterials(ctx, root) {
  const { S } = ctx;
  root.replaceChildren();
  const up = () => ctx.changed("forms");
  const redo = () => { renderMaterials(ctx, root); up(); };
  const lib = S.schema.materials;
  root.append(el("p", { class: "small muted" }, "body に割り当てる材料。密度は body ごとに上書きもできます。"));
  for (const m of S.project.materials) {
    const used = S.project.bodies.filter(b => Number(b.mat) === m.id).length;
    const blk = el("div", { class: "block" });
    const libSel = select([...Object.entries(lib).map(([k, v]) => [k, v.label]), ["custom", "カスタム組成"]], m.lib || "custom", v => {
      if (v === "custom") { m.lib = "custom"; m.comp = m.comp || (lib[m.lib]?.comp || [["H", 2], ["O", 1]]); m.density = m.density ?? 1; m.name = m.name || `mat${m.id}`; }
      else { m.lib = v; delete m.comp; m.density = lib[v].density; m.color = lib[v].color; m.name = v; }
      redo();
    });
    blk.append(el("div", { class: "block-head" },
      el("strong", { class: "mono" }, `mat[${m.id}]`),
      el("span", { class: "small muted" }, used ? `${used} 個の body で使用中` : "未使用"),
      el("button", { class: "btn ghost small danger", type: "button", disabled: used > 0, title: used ? "使用中は消せません" : "削除",
        onclick: () => { S.project.materials = S.project.materials.filter(x => x !== m); redo(); } }, "削除")));
    blk.append(field("種類", libSel));
    const color = el("input", { type: "color", value: m.color || lib[m.lib]?.color || "#bbbbbb" });
    color.addEventListener("input", () => { m.color = color.value; up(); });
    const dens = numInput(m.density ?? lib[m.lib]?.density, v => { m.density = v; up(); });
    const row = el("div", { class: "param-grid" },
      el("label", {}, "密度 g/cm³", dens), el("label", {}, "表示色", color));
    blk.append(row);
    if (!m.lib || m.lib === "custom") {
      const nm = el("input", { value: m.name || "", placeholder: "名前（英数字）" });
      nm.addEventListener("input", () => { m.name = nm.value; up(); });
      blk.append(field("名前", nm));
      const tbl = el("div", { class: "param-grid" });
      m.comp.forEach((c, i) => {
        const e1 = el("input", { value: c[0], class: "mono", placeholder: "H / 10B" });
        e1.addEventListener("input", () => { c[0] = e1.value.trim(); up(); });
        tbl.append(el("label", {}, `元素 ${i + 1}`, e1), el("label", {}, "比", numInput(c[1], v => { c[1] = v; up(); })));
      });
      blk.append(el("div", { class: "small muted" }, "正の値 = 原子数比、負の値 = 質量比（混ぜない）"), tbl,
        el("div", { class: "btns" },
          el("button", { class: "btn ghost small", type: "button", onclick: () => { m.comp.push(["H", 1]); redo(); } }, "＋ 元素"),
          m.comp.length > 1 ? el("button", { class: "btn ghost small", type: "button", onclick: () => { m.comp.pop(); redo(); } }, "− 最後を削除") : null));
    } else {
      blk.append(el("div", { class: "small muted mono" }, lib[m.lib].comp.map(c => `${c[0]} ${c[1]}`).join("  ")));
    }
    root.append(blk);
  }
  root.append(el("button", { class: "btn", type: "button", onclick: () => {
    const id = Math.max(0, ...S.project.materials.map(m => m.id)) + 1;
    S.project.materials.push({ id, lib: "water", density: lib.water.density, color: lib.water.color, name: "water" });
    redo();
  } }, "＋ 材料を追加"));
}

// ================================================================ タリー

const TALLY_LABELS = { "t-track": "T-Track（フルエンス・飛跡）", "t-deposit": "T-Deposit（線量・付与エネルギー）", "t-cross": "T-Cross（面を横切る粒子）" };
const AXIS_LABELS = { xz: "xz（2D）", xy: "xy（2D）", yz: "yz（2D）", rz: "rz（2D）", x: "x", y: "y", z: "z", r: "r", eng: "エネルギー", reg: "領域ごと" };

export function tallyTemplates() {
  return [
    { label: "2D 飛跡（xz）", t: { type: "t-track", mesh: "xyz", axis: "xz", part: ["all"], unit: 1, auto_range: true, gshow: 3 } },
    { label: "深部線量（z）", t: { type: "t-deposit", mesh: "xyz", axis: "z", part: ["all"], unit: 0, auto_range: true } },
    { label: "2D 線量（xz）", t: { type: "t-deposit", mesh: "xyz", axis: "xz", part: ["all"], unit: 0, auto_range: true, gshow: 1 } },
    { label: "エネルギースペクトル", t: { type: "t-cross", mesh: "r-z", axis: "eng", part: ["neutron", "photon"], unit: 2, auto_range: true, e: { scale: "log", min: 1e-3, max: 1000, n: 50 } } },
  ];
}

export function renderTallies(ctx, root) {
  const { S } = ctx;
  root.replaceChildren();
  const up = () => ctx.changed("forms");
  const redo = () => { renderTallies(ctx, root); up(); };
  const sch = S.schema.tallies;
  const add = el("div", { class: "btns" }, el("span", { class: "small muted" }, "追加:"));
  for (const tp of tallyTemplates()) add.append(el("button", { class: "btn small", type: "button", onclick: () => {
    S.project.tallies.push(structuredClone(tp.t)); S.selTally = S.project.tallies.length - 1; redo();
  } }, tp.label));
  root.append(add, el("hr", { class: "sep" }));
  if (!S.project.tallies.length) root.append(el("p", { class: "small muted" }, "タリーがありません。実行時には既定の [T-Track]（xz）が自動で入ります。"));

  S.project.tallies.forEach((t, k) => {
    const spec = sch[t.type];
    const blk = el("div", { class: "block" + (S.selTally === k ? " sel" : ""), onclick: e => {
      if (S.selTally !== k) { S.selTally = k; root.querySelectorAll(".block").forEach((b, i) => b.classList.toggle("sel", i === k)); ctx.changed("tallysel"); }
    } });
    const file = ctx.tallyFile(k);
    blk.append(el("div", { class: "block-head" },
      el("strong", {}, `#${k + 1}`), el("span", { class: "small muted mono", "data-tfile": k }, file || ""),
      el("button", { class: "btn ghost small danger", type: "button", onclick: ev => { ev.stopPropagation(); S.project.tallies.splice(k, 1); S.selTally = Math.max(0, Math.min(S.selTally, S.project.tallies.length - 1)); redo(); } }, "削除")));
    blk.append(field("種類", select(Object.keys(sch).map(x => [x, TALLY_LABELS[x]]), t.type, v => {
      t.type = v; const s2 = sch[v];
      if (!s2.mesh.includes(t.mesh)) t.mesh = s2.mesh[0];
      if (!s2.axis[t.mesh].includes(t.axis)) t.axis = s2.axis[t.mesh][0];
      if (!s2.units.includes(Number(t.unit))) t.unit = s2.units[0];
      redo();
    })));
    const row = el("div", { class: "param-grid" });
    row.append(el("label", {}, "mesh", select(spec.mesh, t.mesh, v => {
      t.mesh = v; if (!spec.axis[v].includes(t.axis)) t.axis = spec.axis[v][0];
      if (v === "reg" && !t.reg) t.reg = S.project.bodies.slice(0, 1).map(b => b.id);
      redo();
    })));
    row.append(el("label", {}, "axis", select(spec.axis[t.mesh].map(a => [a, AXIS_LABELS[a] || a]), t.axis, v => { t.axis = v; redo(); })));
    const units = S.schema.unit_labels[t.type];
    row.append(el("label", {}, "unit", select(spec.units.filter(u => !(t.type === "t-deposit" && (u === 3) !== (t.axis === "eng"))).map(u => [u, `${u}: ${units[u]}`]),
      t.unit, v => { t.unit = Number(v); up(); })));
    blk.append(row);

    // 粒子
    const chips = el("div", { class: "chips" });
    for (const p of S.schema.tally_parts) {
      const on = (t.part || ["all"]).includes(p);
      chips.append(el("span", { class: "chip" + (on ? " on" : ""), onclick: e => {
        e.stopPropagation();
        let ps = t.part || ["all"];
        if (p === "all") ps = ["all"];
        else { ps = ps.filter(x => x !== "all"); ps = on ? ps.filter(x => x !== p) : [...ps, p]; if (!ps.length) ps = ["all"]; }
        t.part = ps.slice(0, 6); redo();
      } }, p));
    }
    blk.append(el("div", { class: "field" }, el("span", {}, "粒子 part（最大 6）"), chips));

    // エネルギー範囲
    const needsE = t.axis === "eng" || t.type !== "t-deposit";
    if (needsE) {
      const e = t.e || (t.e = t.axis === "eng" ? { scale: "log", min: 1e-3, max: 1000, n: 50 } : { scale: "lin", min: 0, max: ctx.defaultEmax(), n: 1 });
      const eg = el("div", { class: "param-grid" });
      eg.append(el("label", {}, "emin [MeV]", numInput(e.min, v => { e.min = v; up(); })),
        el("label", {}, "emax [MeV]", numInput(e.max, v => { e.max = v; up(); })),
        el("label", {}, "ne", numInput(e.n, v => { e.n = v; up(); })),
        el("label", {}, "刻み", select([["log", "対数"], ["lin", "線形"]], e.scale, v => { e.scale = v; up(); })));
      blk.append(el("div", { class: "field" }, el("span", {}, "エネルギー範囲"), eg));
    }

    // 空間範囲
    if (t.mesh === "reg") {
      const list = el("div", { class: "chips" });
      for (const b of S.project.bodies) {
        const on = (t.reg || []).includes(b.id);
        list.append(el("span", { class: "chip" + (on ? " on" : ""), onclick: e => {
          e.stopPropagation(); t.reg = on ? t.reg.filter(x => x !== b.id) : [...(t.reg || []), b.id]; redo();
        } }, b.name || b.id));
      }
      blk.append(el("div", { class: "field" }, el("span", {}, "対象の body"), list));
    } else {
      const auto = el("input", { type: "checkbox" }); auto.checked = t.auto_range !== false;
      auto.addEventListener("change", () => {
        t.auto_range = auto.checked;
        if (!auto.checked) ctx.freezeTallyRange(k);
        redo();
      });
      blk.append(el("label", { class: "chk small" }, auto, "範囲をジオメトリから自動で決める"));
      const g = el("div", { class: "param-grid" });
      if (t.auto_range !== false) {
        if (t.mesh === "xyz") {
          for (const a of "xyz") {
            if (t.axis.includes(a) || (t.axis.length === 1 && t.axis === a)) {
              t[a] = t[a] || {};
              g.append(el("label", {}, `n${a}`, numInput(t[a].n ?? 100, v => { t[a].n = v; up(); })));
            }
          }
          const slab = t.slab || (t.slab = {});
          if (t.axis !== "eng") g.append(el("label", {}, "奥行き幅 [cm]", numInput(slab.width ?? "", v => { slab.width = v; up(); }, { placeholder: "自動" })));
        } else {
          t.r = t.r || {}; t.z = t.z || {};
          g.append(el("label", {}, "nr", numInput(t.r.n ?? (t.axis === "r" ? 50 : 1), v => { t.r.n = v; up(); })),
            el("label", {}, "rmax", numInput(t.r.max ?? "", v => { t.r.max = v; up(); }, { placeholder: "自動" })),
            el("label", {}, "nz", numInput(t.z.n ?? (["z", "rz"].includes(t.axis) ? 100 : 1), v => { t.z.n = v; up(); })));
        }
      } else if (t.mesh === "xyz") {
        for (const a of "xyz") {
          t[a] = t[a] || { min: -10, max: 10, n: 1 };
          g.append(el("label", {}, `${a}min`, numInput(t[a].min, v => { t[a].min = v; up(); })),
            el("label", {}, `${a}max`, numInput(t[a].max, v => { t[a].max = v; up(); })),
            el("label", {}, `n${a}`, numInput(t[a].n, v => { t[a].n = v; up(); })));
        }
      } else {
        t.r = t.r || { min: 0, max: 10, n: 1 }; t.z = t.z || { min: -10, max: 10, n: 1 };
        g.append(el("label", {}, "x0", numInput(t.x0 ?? 0, v => { t.x0 = v; up(); })),
          el("label", {}, "y0", numInput(t.y0 ?? 0, v => { t.y0 = v; up(); })),
          el("label", {}, "rmax", numInput(t.r.max, v => { t.r.max = v; t.r.min = 0; up(); })),
          el("label", {}, "nr", numInput(t.r.n, v => { t.r.n = v; up(); })),
          el("label", {}, "zmin", numInput(t.z.min, v => { t.z.min = v; up(); })),
          el("label", {}, "zmax", numInput(t.z.max, v => { t.z.max = v; up(); })),
          el("label", {}, "nz", numInput(t.z.n, v => { t.z.n = v; up(); })));
      }
      blk.append(g);
      if (t.auto_range === false) blk.append(el("p", { class: "small muted" }, "キャンバスの「タリー範囲」ツールで範囲を描けます。"));
    }
    if (["xy", "yz", "xz"].includes(t.axis) && t.mesh === "xyz") {
      blk.append(field("境界線 gshow", select([[0, "なし"], [1, "境界"], [2, "境界 + 材料"], [3, "境界 + 領域番号"]], t.gshow ?? 3, v => { t.gshow = Number(v); up(); })));
    }
    if (t.type === "t-cross") {
      blk.append(field("output", select([["flux", "flux（フルエンス）"], ["current", "current（通過数）"]], t.output || "flux", v => { t.output = v; up(); })));
    }
    const ti = el("input", { value: t.title || "", placeholder: "図のタイトル（半角英数字）", maxlength: 80 });
    ti.addEventListener("input", () => { t.title = ti.value; up(); });
    blk.append(field("タイトル", ti));
    root.append(blk);
  });
}

// ================================================================ 計算条件

export function renderParams(ctx, root) {
  const { S } = ctx;
  const pr = S.project.parameters;
  root.replaceChildren();
  const up = () => { ctx.changed("forms"); total.textContent = `総ヒストリー数 ${(pr.maxcas * pr.maxbch).toLocaleString()}`; ctx.updateEstimate(); };
  const title = el("input", { value: S.project.title || "", maxlength: 80, placeholder: "PHITS console run" });
  title.addEventListener("input", () => { S.project.title = title.value; ctx.changed("forms"); });
  root.append(field("タイトル（半角英数字）", title));
  const g = el("div", { class: "param-grid" },
    el("label", {}, "maxcas", numInput(pr.maxcas, v => { pr.maxcas = v; up(); })),
    el("label", {}, "maxbch", numInput(pr.maxbch, v => { pr.maxbch = v; up(); })));
  root.append(g);
  const total = el("p", { class: "small mono" }, `総ヒストリー数 ${(pr.maxcas * pr.maxbch).toLocaleString()}`);
  root.append(total, el("p", { class: "small muted" }, "maxcas = 1 バッチあたりの粒子数、maxbch = バッチ数。進捗はバッチ単位で出ます。"));
  root.append(el("h3", {}, "物理"));
  root.append(field("電子・光子 negs", select([[-1, "−1: 光子のみ（既定）"], [0, "0: 電子・光子を追わない"], [1, "1: EGS5（電子・陽電子・光子）"]], pr.negs ?? -1, v => { pr.negs = Number(v); up(); })));
  root.append(field("イベントジェネレータ e-mode", select([[0, "0: 使わない（既定）"], [1, "1"], [2, "2: 推奨（波高分布など）"]], pr.e_mode ?? 0, v => { pr.e_mode = Number(v); up(); })));
  root.append(field("中性子のカットオフ emin(2) [MeV]", numInput(pr.emin_n ?? 1e-10, v => { pr.emin_n = v; up(); })));
  root.append(el("h3", {}, "実行"));
  root.append(field("乱数の種 rseed（0 = 既定）", numInput(pr.rseed ?? 0, v => { pr.rseed = v; up(); })));
  const cpu = S.env?.cpu_count || 8;
  root.append(field("OpenMP スレッド数（0 = シングル版）", select([0, 2, 4, 8, 12, 16, 24, 32].filter(n => n <= cpu).map(n => [n, n ? `${n} スレッド` : "0: シングル"]), pr.omp ?? 0, v => { pr.omp = Number(v); up(); })));
  root.append(el("h3", {}, "world"));
  const w = S.project.world || (S.project.world = { auto: true, margin: 10 });
  root.append(field("world の余白 [cm]", numInput(w.margin ?? 10, v => { w.margin = v; up(); })));
  root.append(el("p", { class: "small muted" }, "world（外側の真空との境界）は全 body・線源・タリー範囲を囲む直方体を自動で作ります。"));
}

// ================================================================ プリセット

export function renderPresets(ctx, root) {
  const { S } = ctx;
  root.replaceChildren();
  root.append(el("p", { class: "small muted" }, "読み込むと現在の設定を置き換えます（元に戻す で戻せます）。"));
  for (const p of S.presets || []) {
    root.append(el("div", { class: "block" },
      el("div", { class: "block-head" }, el("strong", {}, p.label), p.builtin ? el("span", { class: "small muted" }, "組み込み") : null),
      p.note ? el("p", { class: "small muted" }, p.note) : null,
      el("div", { class: "btns" },
        el("button", { class: "btn small", type: "button", onclick: () => ctx.loadProject(p.project, `プリセット「${p.label}」`) }, "読み込む"),
        !p.builtin ? el("button", { class: "btn ghost small danger", type: "button", onclick: () => ctx.deletePreset(p.id) }, "削除") : null)));
  }
  root.append(el("hr", { class: "sep" }), el("h3", {}, "現在の設定を保存"));
  const lab = el("input", { placeholder: "名前" });
  const note = el("input", { placeholder: "メモ（任意）" });
  root.append(field("名前", lab), field("メモ", note),
    el("button", { class: "btn", type: "button", onclick: () => ctx.savePreset(lab.value, note.value) }, "プリセットとして保存"));
  root.append(el("hr", { class: "sep" }), el("h3", {}, "ファイル"));
  const file = el("input", { type: "file", accept: ".json,application/json", hidden: true });
  file.addEventListener("change", async () => {
    const f = file.files[0]; if (!f) return;
    try { ctx.loadProject(JSON.parse(await f.text()), f.name); } catch (e) { ctx.toast(`読めませんでした: ${e.message}`, true); }
  });
  root.append(file, el("div", { class: "btns" },
    el("button", { class: "btn small", type: "button", onclick: () => ctx.exportProject() }, "JSON に書き出す"),
    el("button", { class: "btn small", type: "button", onclick: () => file.click() }, "JSON を読み込む")));
}

export { BODY_TYPES };
