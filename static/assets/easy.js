// 「かんたん」画面。テーマを選ぶ → 条件を変える → 計算する → 結果をことばと図で読む。
// 実験の中身は easy_recipes.js、絵とグラフは easy_draw.js。ここは画面の状態と流れだけを持つ。
// 計算は「くわしい」画面と同じ /api/runs を使い、名前を easy-<テーマ>-<日時> にする（履歴はここから拾う）。

import { el } from "./forms.js";
import { Heatmap } from "./plots.js";
import { LEVELS, THEMES, buildProject, broaden, normalize, pm, themeById } from "./easy_recipes.js";
import { drawChart, drawDots, drawSketch, drawTimeline, icon } from "./easy_draw.js";

const KEY = "phitscon.easy.v1";
const KEEP = 12;              // 「これまでの結果」に出す数
const OVERLAY = 3;            // 重ねられる数
const LEVEL_HELP = ["まず、ようすを見る", "くらべるなら、こちら", "ばらつきを小さくする。待ち時間は長い"];

// host: { S, api, toast, openDetail(project) }
export function initEasy(host) {
  const { S, api, toast } = host;
  const schema = S.schema;
  const box = document.querySelector("#easy");
  const E = {
    theme: "stop", level: 0, params: {}, guess: null,
    shown: {},              // テーマごとの、いま見ている結果の名前
    overlay: new Set(),     // 重ねる結果
    job: null,              // { name, theme, info, error, left（残り秒） }
    blur: true,
  };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (themeById(s.theme)) E.theme = s.theme;
    if ([0, 1, 2].includes(s.level)) E.level = s.level;
    if (s.params && typeof s.params === "object") E.params = s.params;
  } catch (_) { /* 保存領域が使えない環境 */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ theme: E.theme, level: E.level, params: E.params })); } catch (_) { /* noop */ } };
  const theme = () => themeById(E.theme);
  for (const t of THEMES) E.params[t.id] = normalize(t, E.params[t.id], schema);
  const P = () => E.params[E.theme];

  // -------------------------------------------------------------- 骨組み
  const ui = { themes: el("div", { class: "ez-themes" }), steps: el("section", { class: "card ez-steps", "aria-label": "条件" }),
    sketch: el("div", { class: "ez-sketch" }), job: el("div", { class: "ez-job", role: "status" }), result: el("section", { class: "card ez-result", "aria-label": "結果" }),
    history: el("section", { class: "card ez-history", "aria-label": "これまでの結果" }) };
  const lead = el("p", { class: "ez-lead" });
  box.replaceChildren(el("h2", { class: "ez-h" }, "何を調べる？"), ui.themes, lead,
    el("div", { class: "ez-cols" }, ui.steps, el("div", { class: "ez-main" }, el("section", { class: "card", "aria-label": "実験の図" }, ui.sketch), ui.job, ui.result, ui.history)));

  // 幅が変わったら、図を描き直す（文字の大きさを保つため）
  const drawn = new Map();   // 要素 → 描く関数
  const paint = (node, f) => { drawn.set(node, f); const w = Math.floor(node.clientWidth); if (w > 0) node.replaceChildren(f(w)); };
  let lastW = 0;
  new ResizeObserver(() => {
    const w = ui.sketch.clientWidth;
    if (w === lastW) return;
    lastW = w;
    for (const [n, f] of drawn) n.isConnected ? paint(n, f) : drawn.delete(n);
  }).observe(ui.sketch);

  // -------------------------------------------------------------- テーマと条件
  function renderThemes() {
    ui.themes.replaceChildren(...THEMES.map(t => el("button", { type: "button", class: "ez-theme", "aria-pressed": String(t.id === E.theme), onclick: () => pickTheme(t.id) },
      icon(t.icon), el("span", {}, el("b", {}, t.title), el("small", {}, t.sub)))));
    lead.textContent = theme().lead;
  }
  function pickTheme(id) {
    if (id === E.theme) return;
    E.theme = id; E.guess = null; E.overlay.clear();
    save(); renderAll();
    ui.themes.querySelector('[aria-pressed="true"]').focus();
  }

  function setParams(patch) {
    E.params[E.theme] = normalize(theme(), { ...P(), ...patch }, schema);
    E.guess = null;   // 予想は、その条件に対して立てるもの
    save(); renderSteps(); renderSketch();
  }

  function control(c) {
    const id = `ez-${c.key}`, help = c.help ? el("p", { class: "ez-help", id: `${id}-h` }, c.help) : null;
    if (c.kind === "choice") {
      return el("fieldset", { class: "ez-field", "aria-describedby": help && `${id}-h` }, el("legend", {}, c.label),
        el("div", { class: "ez-opts" }, c.options.map(([v, label]) => el("label", { class: "ez-opt" },
          el("input", { type: "radio", name: id, id: `${id}-${v}`, checked: P()[c.key] === v, onchange: () => setParams({ [c.key]: v, ...(c.also ? c.also(v) : {}) }) }),
          el("span", {}, label)))), help);
    }
    const fmt = c.format || (v => `${v} ${c.unit}`);
    const out = el("output", { for: id }, fmt(P()[c.key]));
    const r = el("input", { type: "range", id, min: 0, max: c.values.length - 1, step: 1, "aria-valuetext": fmt(P()[c.key]) });
    r.value = c.values.indexOf(P()[c.key]);
    r.addEventListener("input", () => {
      P()[c.key] = c.values[r.value]; out.textContent = fmt(P()[c.key]); r.setAttribute("aria-valuetext", out.textContent);
      renderSketch();
    });
    r.addEventListener("change", () => setParams({}));
    return el("div", { class: "ez-field" }, el("div", { class: "ez-slab" }, el("label", { for: id }, c.label), out), r,
      el("div", { class: "ez-ends" }, el("span", {}, fmt(c.values[0])), el("span", {}, fmt(c.values.at(-1)))), help);
  }

  function renderSteps() {
    const focus = document.activeElement?.id, inside = ui.steps.contains(document.activeElement);
    const t = theme(), parts = [];
    let n = 0, cur = null;
    for (const c of t.controls(P(), schema).filter(Boolean)) {
      if (c.step) { cur = el("div", { class: "ez-step" }, el("h3", {}, el("span", { class: "ez-n" }, ++n), c.step)); parts.push(cur); }
      cur.append(control(c));
    }
    const g = el("input", { type: "number", id: "ez-guess", min: 0, max: t.guess.max, step: "any", inputmode: "decimal", placeholder: "数を入れる" });
    if (E.guess !== null) g.value = E.guess;
    g.addEventListener("input", () => { const v = g.valueAsNumber; E.guess = Number.isFinite(v) && v >= 0 ? v : null; renderSketch(); });
    const run = el("button", { type: "button", class: "btn primary ez-run", id: "ez-run", onclick: start }, "計算する");
    parts.push(el("div", { class: "ez-step" }, el("h3", {}, el("span", { class: "ez-n" }, ++n), "予想して、計算する"),
      el("div", { class: "ez-field" }, el("label", { for: "ez-guess" }, t.guess.label), el("div", { class: "ez-guess" }, g, el("span", {}, t.guess.unit)), el("p", { class: "ez-help" }, "はずれても大丈夫。空のままでも計算できます")),
      el("fieldset", { class: "ez-field" }, el("legend", {}, "計算のていねいさ"),
        el("div", { class: "ez-opts" }, LEVELS.map((l, i) => el("label", { class: "ez-opt" }, el("input", { type: "radio", name: "ez-level", id: `ez-level-${i}`, checked: E.level === i, onchange: () => { E.level = i; save(); renderSteps(); } }), el("span", {}, l)))),
        el("p", { class: "ez-help" }, `${LEVEL_HELP[E.level]}。約 ${big(particles())} 個の粒子を飛ばします`))), el("div", { class: "ez-go" }, run));
    ui.steps.replaceChildren(...parts);
    if (inside && focus) document.getElementById(focus)?.focus({ preventScroll: true });
    syncRun();
  }
  const particles = () => { const q = buildProject(theme(), P(), E.level, schema).parameters; return q.maxcas * q.maxbch; };
  const big = n => n >= 1e4 ? `${+(n / 1e4).toPrecision(2)} 万` : n.toLocaleString();
  const renderSketch = () => paint(ui.sketch, w => drawSketch(E.theme, P(), w, schema, E.guess));

  // -------------------------------------------------------------- 計算
  const busy = () => E.job && !E.job.end;
  function syncRun() {
    const b = ui.steps.querySelector("#ez-run");
    if (!b) return;
    b.disabled = !!busy(); b.textContent = busy() ? "計算しています…" : "計算する";
  }
  const stamp = () => { const d = new Date(), z = v => String(v).padStart(2, "0"); return `${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

  async function start() {
    if (busy()) return;
    const t = theme(), project = buildProject(t, P(), E.level, schema, E.guess ?? undefined);
    E.job = { name: `easy-${t.id}-${stamp()}`, theme: t.id };
    syncRun(); renderJob();
    try {
      const r = await api("/api/runs", { body: { name: E.job.name, project } });
      E.job.name = r.job.name;
      follow();
    } catch (e) { E.job.end = true; E.job.error = e.message; syncRun(); renderJob(); }
    ui.job.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  const finished = r => r.status === "done" || (r.status === "post" && r.exit_code === 0);
  async function follow() {
    const job = E.job;
    let wait = 700;
    try {
      const r = job.info = await api(`/api/runs/${encodeURIComponent(job.name)}`);
      job.lost = false;
      // 残り時間は、最初の 1 回分（準備の時間を含む）を除いた速さから出す
      const pg = r.progress;
      if (pg?.current > 0) job.from ??= { t: Date.now(), n: pg.current };
      if (pg && job.from && pg.current > job.from.n && pg.current !== job.n) { job.n = pg.current; job.left = (Date.now() - job.from.t) / 1000 / (pg.current - job.from.n) * (pg.total - pg.current); job.at = Date.now(); }
      if (finished(r)) {
        job.end = true;
        E.shown[job.theme] = job.name;
        if (job.theme === E.theme) {
          E.job = null; syncRun(); renderJob();
          await renderResult(true);
          ui.result.scrollIntoView({ block: "nearest", behavior: "smooth" });
          await renderHistory();
          return;
        }
      } else if (["failed", "cancelled", "broken", "unknown"].includes(r.status)) {
        job.end = true; job.cancelled = r.status === "cancelled"; job.error = r.error || "理由の記録がありません";
      }
    } catch (_) { job.lost = true; wait = 3000; }
    syncRun(); renderJob();
    if (!job.end) setTimeout(follow, wait);
  }

  async function cancel() {
    try { await api(`/api/runs/${encodeURIComponent(E.job.name)}/cancel`, { body: {} }); } catch (e) { toast(e.message, true); }
  }

  function renderJob() {
    const j = E.job;
    if (!j) { ui.job.replaceChildren(); return; }
    const label = themeById(j.theme).title;
    if (j.cancelled) { ui.job.replaceChildren(el("p", { class: "msg warn" }, "計算をやめました。")); return; }
    if (j.error) {
      ui.job.replaceChildren(el("div", { class: "msg bad" }, /見つかりません/.test(j.error) ? "PHITS 本体が見つからないので、計算できませんでした。" : "計算が途中で止まりました。もう一度ためしても止まるときは、下の「くわしい理由」を先生に見せてください。",
        el("details", {}, el("summary", {}, "くわしい理由"), el("pre", {}, j.error))));
      return;
    }
    if (j.end) {
      ui.job.replaceChildren(el("div", { class: "msg ok ez-done" }, `「${label}」の計算が終わりました。`, el("button", { type: "button", class: "btn small", onclick: () => { const t = j.theme; E.job = null; renderJob(); pickTheme(t); } }, "結果を見る")));
      return;
    }
    const pg = j.info?.progress, f = pg?.total ? pg.current / pg.total : 0;
    let msg = "準備しています…";
    if (j.lost) msg = "サーバーと話せません。起動した窓が開いているか確かめてください。";
    else if (j.info?.status === "queued") msg = "ほかの計算が終わるのを待っています…";
    else if (f > 0) { const s = j.left === undefined ? null : Math.max(0, j.left - (Date.now() - j.at) / 1000); msg = f >= 1 ? "まとめています…" : s === null ? "計算しています…" : `計算しています… あと${s < 3 ? "少し" : s < 90 ? `約 ${Math.ceil(s / 5) * 5} 秒` : `約 ${Math.ceil(s / 60)} 分`}`; }
    else if (j.info?.status === "running") msg = "計算しています…";
    ui.job.replaceChildren(el("div", { class: "card ez-prog" }, el("div", { class: "ez-slab" }, el("span", {}, j.theme === E.theme ? msg : `「${label}」：${msg}`), el("button", { type: "button", class: "btn ghost small", onclick: cancel }, "やめる")),
      el("div", { class: "ez-bar" }, el("i", { style: `width:${Math.max(3, f * 100)}%` }))));
  }

  // -------------------------------------------------------------- 結果
  const cache = new Map();   // 名前 → { name, easy, info, theme, a, files }
  const tallies = new Map();
  const tally = async (name, file) => {
    const k = `${name}/${file}`;
    if (!tallies.has(k)) tallies.set(k, (await api(`/api/runs/${encodeURIComponent(name)}/tally/${file}`)).blocks);
    return tallies.get(k);
  };
  async function load(name) {
    if (cache.has(name)) return cache.get(name);
    const info = await api(`/api/runs/${encodeURIComponent(name)}`), easy = info.project?.easy, t = themeById(easy?.theme);
    if (!t || !finished(info)) return null;
    const p = normalize(t, easy.p, schema);
    const a = t.analyze(p, [await tally(name, info.tally_files[0].file)], info);
    const r = { name, easy: { ...easy, p }, info, theme: t, a };
    cache.set(name, r);
    return r;
  }
  const recent = id => S.runs.filter(r => r.name.startsWith(`easy-${id}-`) && finished(r)).map(r => r.name).slice(0, KEEP);
  async function loadAll(id) {
    const names = recent(id);
    if (E.shown[id] && !names.includes(E.shown[id])) names.unshift(E.shown[id]);
    const out = [];
    for (const n of names) { try { const r = await load(n); if (r) out.push(r); } catch (_) { /* 消された・読めない結果は出さない */ } }
    return out;
  }
  const shownRun = async () => { const n = E.shown[E.theme]; if (!n) return null; try { return await load(n); } catch (_) { return null; } };
  const fmtVal = v => v.v === null ? "–" : `${v.unit === "cm" ? v.v.toFixed(1) : pm(v.v, v.e).v} ${v.unit}`;

  function guessLine(r) {
    const g = r.easy.guess, v = r.a.values[0].v, u = r.a.values[0].unit;
    if (!Number.isFinite(g) || v === null) return null;
    const d = Math.abs(g - v), near = d <= Math.max(0.1 * v, r.a.values[0].e || 0), so = d <= 0.3 * v;
    return el("p", { class: "ez-guessline" }, `あなたの予想は ${g.toLocaleString()} ${u}。`, near ? "ほぼ当たりです。" : so ? `おしい。結果は、もう少し${v > g ? "大きい" : "小さい"}数でした。` : `結果は、予想よりかなり${v > g ? "大きい" : "小さい"}数でした。どうしてか、考えてみましょう。`);
  }

  function curve(r) {
    const c = r.a.chart, y = c.res && E.blur ? broaden(c.x.map(v => v / 1000), c.y, c.res) : c.y;
    return { name: r.theme.describe(r.easy.p, null, schema), x: c.x, y, hist: c.hist };
  }

  // 図の縦横比に合わせて高さを決める（せまい画面で、下が大きく空かないように）。余白は Heatmap の目もりの分
  const fitHeat = (cv, b) => { const r = Math.abs((b.y1 - b.y0) / (b.x1 - b.x0)); cv.style.height = `${Math.round(Math.min(300, Math.max(130, (cv.clientWidth - 142) * r + 58)))}px`; };

  let seq = 0;
  async function renderResult(fresh) {
    const my = ++seq, t = theme(), r = await shownRun();
    if (my !== seq || t !== theme()) return;
    if (!r) {
      ui.result.replaceChildren(el("p", { class: "ez-empty" }, "条件を決めて「計算する」を押すと、ここに結果が出ます。"));
      return;
    }
    const { a, easy } = r, p = easy.p, out = [];
    out.push(el("div", { class: "ez-cap" }, el("span", {}, t.describe(p, null, schema)), el("span", { class: "tag" }, LEVELS[easy.level])),
      el("p", { class: "ez-big" }, a.big), el("p", { class: "ez-text" }, a.text), guessLine(r));

    if (a.dots) {
      const d = el("div", { class: "ez-fig" });
      out.push(d, el("p", { class: "ez-legend" }, a.dots.keep !== null ? [el("i", { class: "k pass" }), "ぶつからずに通り抜けた ", el("i", { class: "k weak" }), "ぶつかってから出てきた "] : [el("i", { class: "k pass" }), "通り抜けた "], el("i", { class: "k" }), "出てこなかった"));
      requestAnimationFrame(() => paint(d, w => drawDots(a.dots, w)));
    }
    if (E.theme === "cosmic" && a.values[0].v > 0) {
      const d = el("div", { class: "ez-fig" }), n = el("p", { class: "ez-help" });
      out.push(el("h3", {}, "光るようすの例"), d, n);
      const roll = () => paint(d, w => { const q = drawTimeline(a.values[0].v, w); n.textContent = `この例では、${q.span}に ${q.n} 回光りました。光る間かくは、ばらばらです。`; return q.svg; });
      out.push(el("button", { type: "button", class: "btn small", onclick: roll }, "もう一度"));
      requestAnimationFrame(roll);
    }
    if (a.chart) {
      const c = a.chart, d = el("div", { class: "ez-fig" }), over = [];
      for (const n of E.overlay) if (n !== r.name) { try { const q = await load(n); if (q?.theme === t) over.push(q); } catch (_) { /* noop */ } }
      if (my !== seq) return;
      const series = [r, ...over].map(curve);
      out.push(el("h3", {}, c.title), d);
      if (over.length) out.push(el("p", { class: "ez-legend" }, series.map((s, i) => el("span", {}, el("i", { class: `k line s${i}` }), s.name))));
      if (c.res) {
        const cb = el("input", { type: "checkbox", id: "ez-blur", checked: E.blur, onchange: e => { E.blur = e.target.checked; renderResult().then(() => document.getElementById("ez-blur")?.focus({ preventScroll: true })); } });
        out.push(el("label", { class: "chk" }, cb, "本物の検出器らしく、ぼかす"), el("p", { class: "ez-help" }, "本物の検出器では、同じエネルギーでも信号が少しずつちがうので、山に幅がつきます。はずすと、計算したままの形が見えます。"));
      }
      requestAnimationFrame(() => paint(d, w => drawChart({ ...c, series, guess: c.guess ? easy.guess : undefined }, w)));
    }
    if (a.notes.length) out.push(el("h3", {}, "どう読む？"), el("ul", { class: "ez-notes" }, a.notes.map(n => el("li", {}, n))));
    if (a.heat) {
      const cv = el("canvas", { class: "ez-heat", role: "img", "aria-label": a.heat.title });
      out.push(el("h3", {}, a.heat.title), cv, el("p", { class: "ez-help" }, `${a.heat.text} 色は、通った粒子の多さです（青が少なく、赤が多い。色の目もり 1 つで 10 倍ちがいます）。`));
      tally(r.name, r.info.tally_files[a.heat.tally].file).then(b => { if (!cv.isConnected) return; fitHeat(cv, b[0]); new Heatmap(cv).set({ ...b[0], xlabel: "打ちこむ向きの位置 [cm]", ylabel: "横の位置 [cm]" }, { log: true, cmap: "turbo" }); }).catch(() => cv.replaceWith(el("p", { class: "muted" }, "図を読めませんでした。")));
    }
    out.push(el("h3", {}, "次にやってみよう"), el("div", { class: "ez-next" }, t.next(p).filter(Boolean).slice(0, 4).map(([label, patch]) => el("button", { type: "button", class: "btn", onclick: () => tryNext(p, patch) }, label))));
    out.push(el("details", { class: "ez-more" }, el("summary", {}, "数値と、計算のしかた"),
      el("dl", { class: "kv" }, a.values.filter(v => v.v !== null).flatMap(v => { const q = pm(v.v, v.e); return [el("dt", {}, v.label), el("dd", {}, v.unit === "cm" ? `${v.v.toFixed(1)} cm` : `${q.v}${q.e ? ` ± ${q.e}` : ""} ${v.unit}`)]; }),
        el("dt", {}, "飛ばした粒子"), el("dd", {}, `${(r.info.maxcas * r.info.maxbch).toLocaleString()} 個`)),
      el("p", { class: "ez-help" }, `${a.how} ± は計算のばらつきのめやすで、粒子を多く飛ばすほど小さくなります。`),
      el("button", { type: "button", class: "btn small", onclick: () => openDetail(r) }, "この設定を「くわしい」画面で開く")));
    ui.result.replaceChildren(...out.filter(Boolean));
    if (fresh) { ui.result.classList.remove("in"); void ui.result.offsetWidth; ui.result.classList.add("in"); }
  }

  // 見ていた結果の条件から、1 つだけ変える
  function tryNext(p, patch) {
    E.params[E.theme] = { ...p };
    setParams(patch);
    ui.steps.scrollIntoView({ block: "start", behavior: "smooth" });
    ui.steps.querySelector("#ez-guess").focus({ preventScroll: true });
    toast("条件を変えました。予想してから「計算する」を押しましょう");
  }

  function openDetail(r) {
    const { easy: _easy, ...project } = structuredClone(r.info.project);
    project.materials = project.materials.map(m => ({ ...m, density: schema.materials[m.lib].density, color: schema.materials[m.lib].color, name: m.lib }));
    host.openDetail(project);
  }

  // -------------------------------------------------------------- これまでの結果
  let hseq = 0;
  async function renderHistory() {
    const my = ++hseq, t = theme(), rows = await loadAll(t.id);
    if (my !== hseq || t !== theme()) return;
    ui.history.hidden = rows.length < 1;
    if (!rows.length) return;
    const now = rows.find(r => r.name === E.shown[t.id]), out = [el("h2", {}, "これまでの結果")];
    // いま見ている結果と、主な条件だけがちがう結果を集めて、変わり方のグラフにする
    if (now) {
      const c = t.controls(now.easy.p, schema).filter(Boolean).find(q => q.key === t.main);
      const same = rows.filter(r => Object.keys(now.easy.p).every(k => k === t.main || r.easy.p[k] === now.easy.p[k] || (k === "t" && t.main !== "t" && now.easy.p.plate === "none")) && r.a.values[0].v !== null);
      const best = new Map();
      for (const r of same) { const q = best.get(r.easy.p[t.main]); if (!q || r === now || (q !== now && r.easy.level > q.easy.level)) best.set(r.easy.p[t.main], r); }
      const pts = [...best.values()];
      if (pts.length >= 2) {
        const d = el("div", { class: "ez-fig" }), cols = now.a.values.map((v, i) => i).filter(i => t.id === "shield" || i === 0);
        out.push(el("h3", {}, `${c.label}を変えると、どう変わる？`), el("p", { class: "ez-help" }, `${t.describe(now.easy.p, t.main, schema)} の結果をならべました。大きい点が、いま見ている結果です。`), d);
        if (cols.length > 1) out.push(el("p", { class: "ez-legend" }, cols.map(i => el("span", {}, el("i", { class: `k line s${i}` }), now.a.values[i].label))));
        const unit = c.unit || "cm";
        requestAnimationFrame(() => paint(d, w => drawChart({ title: `${c.label}と${now.a.values[0].label}`, x0: 0, xlabel: `${c.label} [${unit}]`, ylabel: cols.length > 1 ? "100 個のうち [個]" : `${now.a.values[0].label} [${now.a.values[0].unit}]`,
          series: cols.map(i => ({ points: true, x: pts.map(r => r.easy.p[t.main]), y: pts.map(r => r.a.values[i].v), e: pts.map(r => r.a.values[i].e), now: pts.indexOf(now) })) }, w)));
      }
    }
    const chart = !!rows[0].a.chart;
    out.push(el("div", { class: "tbl-wrap" }, el("table", { class: "ez-table" },
      el("thead", {}, el("tr", {}, el("th", {}, "条件"), el("th", {}, "予想"), el("th", {}, "結果"), chart && el("th", {}, "グラフ"))),
      el("tbody", {}, rows.map(r => {
        const me = r === now;
        const cb = chart && el("input", { type: "checkbox", checked: me || E.overlay.has(r.name), disabled: me, "aria-label": `${t.describe(r.easy.p, null, schema)} を重ねる`,
          onchange: e => { if (e.target.checked && E.overlay.size >= OVERLAY) { e.target.checked = false; toast(`重ねられるのは ${OVERLAY} つまでです`); return; } e.target.checked ? E.overlay.add(r.name) : E.overlay.delete(r.name); renderResult(); } });
        return el("tr", { class: me ? "sel" : "" },
          el("td", {}, el("button", { type: "button", class: "ez-link", "aria-current": me && "true", onclick: () => show(r.name) }, t.describe(r.easy.p, null, schema)), " ", el("span", { class: "muted small" }, LEVELS[r.easy.level])),
          el("td", { class: "num" }, Number.isFinite(r.easy.guess) ? `${r.easy.guess.toLocaleString()} ${t.guess.unit}` : "–"),
          el("td", { class: "num" }, fmtVal(r.a.values[0])), chart && el("td", {}, el("label", { class: "chk" }, cb, me ? "表示中" : "重ねる")));
      })))), el("p", { class: "ez-help" }, `新しい ${KEEP} 件まで。全部の記録は「くわしい」画面の実行履歴にあり、そこで消せます。`));
    ui.history.replaceChildren(...out.filter(Boolean));
  }
  function show(name) {
    E.shown[E.theme] = name; E.overlay.delete(name);
    renderResult(true).then(renderHistory);
    ui.result.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function renderAll() {
    renderThemes(); renderSteps(); renderSketch(); renderJob();
    if (!E.shown[E.theme]) E.shown[E.theme] = recent(E.theme)[0];
    renderResult(); renderHistory();
  }

  // 計算中に開き直したときは、続きを追う
  const running = S.runs.find(r => r.name.startsWith("easy-") && ["queued", "running", "post"].includes(r.status));
  if (running) { E.job = { name: running.name, theme: running.name.split("-")[1] }; if (themeById(E.job.theme)) follow(); else E.job = null; }
  renderAll();
  return { refresh: renderAll };
}
