// 「かんたん」画面の実験テーマ。選んだ条件 → project JSON の組み立てと、計算結果 → ことば・数値の読み取り。
// 画面（DOM）には触らない。tests/test_easy.py が node で全テーマを組み立てて inpgen に通す。
//
// テーマ 1 つの中身:
//   controls(p, schema) … 画面に並べる選択肢。kind は choice（ボタン）/ slider（値のリストから選ぶ）
//   histories(p)        … [おためし, ふつう, ていねい] の粒子数
//   build(p, schema)    … project（parameters と title は buildProject が足す）
//   analyze(p, tallies, run) … { big, text, notes, values, chart, dots }。values[0] がいちばん見てほしい量
//   next(p)             … 「次にやってみよう」。[ことば, 変える条件]

export const LEVELS = ["おためし", "ふつう", "ていねい"];

const COMMON = { rseed: 0, omp: 0 };
const box = (id, name, p, mat) => ({ id, name, type: "RPP", p, mat });
const range = (a, b, step) => Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => +(a + i * step).toFixed(6));
export const cm = t => t < 1 ? `${+(t * 10).toFixed(3)} mm` : `${t} cm`;
const sq = x => x * x;

// 値の「本当らしい桁」だけを出す。誤差の 1 桁目までで丸める
export function pm(v, e) {
  if (!(e > 0)) return { v: String(+v.toPrecision(3)), e: "" };
  const d = -Math.floor(Math.log10(e));
  const r = x => { const f = 10 ** d; const y = Math.round(x * f) / f; return d > 0 ? y.toFixed(Math.min(d, 12)) : y.toLocaleString("ja-JP"); };
  return { v: r(v), e: r(e) };
}

// T-Deposit2 の表から、検出器 1 が a 以上かつ検出器 2 が b 以上の回数。誤差はビンごとに独立として合成
export function coincidenceSum(blk, a, b) {
  let v = 0, e2 = 0;
  const eps = 1e-9;
  blk.z.forEach((row, j) => row.forEach((q, i) => {
    if (blk.e1[i] >= a - eps && blk.e2[j] >= b - eps) { v += q; e2 += sq(q * blk.err[j][i]); }
  }));
  return [v, Math.sqrt(e2)];
}

const fewNote = (v, e) => v > 0 && e > 0.2 * v ? ["数えた粒子が少ないので、ばらつきの大きい結果です。「ていねい」にすると、確かな数に近づきます。"] : [];

const sumBins = (y, err, keep) => {
  let v = 0, e2 = 0;
  y.forEach((q, i) => { if (keep(i)) { v += q; e2 += sq(q * (err?.[i] || 0)); } });
  return [v, Math.sqrt(e2)];
};

// ================================================================ 1. どこで止まる？

const RAYS = {
  proton: { label: "陽子", proj: "proton", es: range(50, 230, 5), e: 150, unit: "MeV", ion: true, note: "水素の原子核。がんの治療に使われます" },
  carbon: { label: "炭素の原子核", proj: "12C", es: range(100, 400, 10), e: 290, unit: "MeV/核子", ion: true, note: "陽子の 12 倍の重さ。エネルギーは核子 1 個あたり" },
  electron: { label: "電子", proj: "electron", es: range(5, 25, 1), e: 15, unit: "MeV", note: "とても軽いので、ジグザグに進みます" },
  photon: { label: "X線・ガンマ線", proj: "photon", es: range(1, 20, 1), e: 6, unit: "MeV", note: "光のなかま。電気を持っていません" },
};
const TARGETS = { water: "水", tissue: "体の組織", pmma: "アクリル", aluminum: "アルミ" };
const PLATES = { none: "はさまない", bone: "骨", aluminum: "アルミ", lead: "鉛", pmma: "アクリル" };
const LEN = 40, DZ = 0.2;
const plateT = p => p.plate === "none" ? 0 : p.t;

// 最大の frac 倍まで下がる深さ。山の右側で最初に下回る所を直線でつないで求める
export function falloff(z, y, frac, smooth = 0) {
  const s = y.map((_, i) => { let a = 0, n = 0; for (let k = i - smooth; k <= i + smooth; k++) if (y[k] !== undefined) { a += y[k]; n++; } return a / n; });
  const m = s.reduce((a, v, i) => v > s[a] ? i : a, 0);
  if (!(s[m] > 0)) return null;
  for (let i = m + 1; i < s.length; i++) {
    if (s[i] < frac * s[m]) return { peak: z[m], depth: z[i - 1] + (z[i] - z[i - 1]) * (s[i - 1] - frac * s[m]) / (s[i - 1] - s[i]) };
  }
  return { peak: z[m], depth: null };
}

const stop = {
  id: "stop", title: "放射線はどこで止まる？", sub: "水に当てて、届く深さを調べる", icon: "target",
  lead: "陽子や電子を水に打ちこむと、どこまで進むでしょう。種類やエネルギーを変えて、届く深さを調べます。",
  main: "e", guess: { label: "どのくらいの深さまで届くと思う？", unit: "cm" },
  defaults: { ray: "proton", e: 150, target: "water", plate: "none", t: 3 },
  controls: p => [
    { step: "何を飛ばす？", key: "ray", kind: "choice", label: "放射線の種類", options: Object.entries(RAYS).map(([k, r]) => [k, r.label]), help: RAYS[p.ray].note, also: v => ({ e: RAYS[v].e }) },
    { key: "e", kind: "slider", label: "エネルギー", values: RAYS[p.ray].es, unit: RAYS[p.ray].unit, help: "粒子の勢いの大きさ。MeV（メブ）は放射線でよく使うエネルギーの単位です" },
    { step: "何に当てる？", key: "target", kind: "choice", label: "当てる物", options: Object.entries(TARGETS), help: "厚さは 40 cm。体の大部分は水なので、水は体の代わりによく使われます" },
    { key: "plate", kind: "choice", label: "手前に板をはさむ", options: Object.entries(PLATES) },
    p.plate !== "none" && { key: "t", kind: "slider", label: "板の厚さ", values: range(1, 10, 1), unit: "cm" },
  ],
  histories: p => ({ proton: [3e3, 3e4, 2e5], carbon: [1e3, 6e3, 4e4], electron: [3e3, 3e4, 2e5], photon: [2e4, 2e5, 1e6] })[p.ray],
  describe: (p, skip) => [skip === "e" ? RAYS[p.ray].label : `${RAYS[p.ray].label} ${p.e} ${RAYS[p.ray].unit}`, `→ ${TARGETS[p.target]}`,
    p.plate !== "none" && (skip === "t" ? `手前に${PLATES[p.plate]}` : `手前に${PLATES[p.plate]} ${p.t} cm`)].filter(Boolean).join(" "),
  build(p) {
    const r = RAYS[p.ray], T = plateT(p);
    const bodies = [box("b1", "target", [-10, 10, -10, 10, 0, LEN], 1)];
    const materials = [{ id: 1, lib: p.target }];
    if (T) { bodies.push(box("b2", "plate", [-10, 10, -10, 10, -T, 0], 2)); materials.push({ id: 2, lib: p.plate }); }
    return {
      title: `Easy: ${p.ray} ${p.e} MeV on ${p.target}`,
      parameters: { negs: r.ion ? -1 : 1, e_mode: 0 },
      sources: [{ s_type: 1, proj: r.proj, energy: { mode: "mono", e0: p.e }, dir: 1, x0: 0, y0: 0, z0: -T - 5, z1: -T - 5, r0: 0.5, r1: 0 }],
      materials, bodies,
      tallies: [
        { type: "t-deposit", mesh: "xyz", axis: "z", part: ["all"], unit: 0, auto_range: false,
          x: { min: -10, max: 10, n: 1 }, y: { min: -10, max: 10, n: 1 }, z: { min: -T, max: LEN, n: Math.round((LEN + T) / DZ) } },
        { type: "t-track", mesh: "xyz", axis: "xz", part: [r.ion ? "all" : r.proj], unit: 1, gshow: 1, auto_range: false,
          x: { min: -10, max: 10, n: 80 }, y: { min: -0.5, max: 0.5, n: 1 }, z: { min: -T - 5, max: LEN, n: 180 } },
      ],
      world: { auto: true, margin: 5 },
    };
  },
  analyze(p, tallies) {
    const r = RAYS[p.ray], b = tallies[0][0], y = b.series[0].y;
    const z = b.x.map((v, i) => b.edges ? (v + b.x_hi[i]) / 2 : v);
    // 電子・X線は、当てる物の中だけで読む（板とのさかい目の段差を「止まった」と取りちがえない）
    const i0 = r.ion ? 0 : z.findIndex(v => v > 0);
    const f = falloff(z.slice(i0), y.slice(i0), r.ion ? 0.8 : 0.5, r.ion ? 0 : 3);
    const max = Math.max(...y), blocked = !r.ion && Math.max(...y.slice(i0)) < 0.01 * max;
    const notes = [];
    let big, text, val = null;
    const T = TARGETS[p.target];
    if (blocked) { big = "板の中でほぼ止まった"; text = `${r.label}は、ほとんど${PLATES[p.plate]}の板から出られず、${T}にはわずかしか届きませんでした。`; val = 0; }
    else if (!f) { big = "届かなかった"; text = "エネルギーを落とした場所が見つかりませんでした。"; }
    else if (f.depth === null) {
      big = `${LEN} cm より奥まで`; text = `${r.label}の強さは、${LEN} cm の${T}では半分まで下がりませんでした。はっきり「止まる場所」がありません。`;
    } else if (f.depth < 0) {
      big = "板の中で止まった"; text = `${r.label}は${PLATES[p.plate]}の板から出られず、${T}まで届きませんでした。`; val = 0;
    } else {
      val = f.depth;
      big = `${val.toFixed(1)} cm`;
      text = r.ion ? `${r.label}は、${T}の入り口から約 ${val.toFixed(1)} cm の所で止まりました。`
        : `${T}の入り口から約 ${val.toFixed(1)} cm で、${r.label}がエネルギーを落とす量が、${plateT(p) ? `${T}の中で` : ""}いちばん多い所の半分になりました。`;
    }
    if (r.ion && val > 0) notes.push(`止まる直前の ${Math.max(0, f.peak).toFixed(1)} cm 付近で、いちばん多くのエネルギーを落とします。この山を「ブラッグピーク」と言います。体の奥のがんだけをねらう治療に使われます。`);
    if (p.ray === "carbon" && val > 0) notes.push("止まった先にも、少しだけ線量が残ります。炭素の原子核がこわれてできた、軽いかけらが先へ進むためです。");
    if (p.ray === "photon") notes.push("X線・ガンマ線には、決まった「止まる場所」がありません。少しずつ数が減りながら、奥まで届きます。");
    if (p.ray === "electron") notes.push("電子は軽く、ぶつかるたびに向きが変わります。そのため、止まる深さが 1 個ずつばらばらです。");
    return {
      big, text, notes,
      values: [{ key: "depth", label: r.ion ? "止まった深さ" : "半分になる深さ", v: val, e: DZ / 2, unit: "cm" }],
      how: r.ion ? "山を過ぎて、線量がいちばん高い所の 80% まで下がった深さを「止まった深さ」としています。" : "当てる物の中で、線量がいちばん高い所の 50% まで下がった深さです（はさんだ板の中は数えません）。",
      chart: { title: "深さごとの線量（落としたエネルギー）", x0: -plateT(p), x1: LEN, x: z, y: y.map(v => v / max * 100), err: b.series[0].err,
        xlabel: `${T}の入り口からの深さ [cm]`, ylabel: "線量（いちばん高い所を 100）", marks: val > 0 ? [{ x: val, label: r.ion ? "ここで止まった" : "ここで半分" }] : [],
        bands: plateT(p) ? [{ a: -plateT(p), b: 0, label: `${PLATES[p.plate]}の板` }] : [], guess: true },
      heat: { tally: 1, title: `${r.label}の通り道`, text: `左から打ちこんでいます。${r.ion ? "まわりの細い線は、物の中で生まれた別の粒子です。" : "広がり方に注目してください。"}` },
    };
  },
  next: p => [
    p.ray === "proton" && (p.e < 200 ? ["エネルギーを 200 MeV に上げる", { e: 200 }] : ["エネルギーを 100 MeV に下げる", { e: 100 }]),
    p.plate === "none" ? ["骨の板をはさむ", { plate: "bone", t: 3 }] : ["板をはずす", { plate: "none" }],
    p.ray !== "photon" ? ["X線にかえる", { ray: "photon", e: 6 }] : ["陽子にかえる", { ray: "proton", e: 150 }],
    p.ray === "proton" && ["炭素の原子核にかえる", { ray: "carbon", e: 290 }],
  ],
};

// ================================================================ 2. どれだけ防げる？

const BEAMS = {
  alpha: { label: "アルファ線", proj: "alpha", e0: 1.375, desc: "5.5 MeV（アメリシウム241 くらい）", parts: ["alpha"], note: "ヘリウムの原子核。重くて、電気を持っています" },
  beta: { label: "ベータ線", proj: "electron", e0: 1, desc: "1 MeV", parts: ["electron", "photon"], other: "ガンマ線（X線）", note: "速い電子です" },
  gamma: { label: "ガンマ線", proj: "photon", e0: 0.662, desc: "0.662 MeV（セシウム137）", parts: ["photon"], keep: true, note: "光のなかま。電気を持っていません" },
  gamma2: { label: "強いガンマ線", proj: "photon", e0: 1.25, desc: "1.25 MeV（コバルト60 くらい）", parts: ["photon"], keep: true, note: "光のなかま。セシウム137 の約 2 倍のエネルギーです" },
  neutron: { label: "中性子", proj: "neutron", e0: 2, desc: "2 MeV（核分裂で出るくらい）", parts: ["neutron", "photon"], other: "ガンマ線", note: "電気を持たない、陽子と同じくらいの重さの粒子です" },
};
const WALLS = { air: "空気", water: "水", polyethylene: "ポリエチレン", aluminum: "アルミ", iron: "鉄", concrete: "コンクリート", lead: "鉛" };
const THICK = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 3, 4, 5, 7, 10, 15, 20, 30, 50, 100];
const wallHalf = T => Math.min(100, Math.max(10, T + 10));

const shield = {
  id: "shield", title: "どれだけ防げる？", sub: "板で放射線をさえぎる", icon: "shield",
  lead: "放射線の前に板を置いて、何個通り抜けるかを数えます。種類によって、よく防げる物がちがいます。",
  main: "t", guess: { label: "100 個のうち、何個が通り抜けると思う？", unit: "個", max: 100 },
  defaults: { ray: "gamma", wall: "lead", t: 1 },
  controls: p => [
    { step: "何を飛ばす？", key: "ray", kind: "choice", label: "放射線の種類", options: Object.entries(BEAMS).map(([k, r]) => [k, r.label]), help: `${BEAMS[p.ray].note}。エネルギーは ${BEAMS[p.ray].desc}` },
    { step: "何でさえぎる？", key: "wall", kind: "choice", label: "板の材料", options: Object.entries(WALLS) },
    { key: "t", kind: "slider", label: "板の厚さ", values: THICK, format: cm },
  ],
  histories: p => p.ray === "neutron" && p.t > 20 ? [2e3, 2e4, 1e5] : [1e4, 1e5, 1e6],
  describe: (p, skip) => `${BEAMS[p.ray].label} → ${WALLS[p.wall]}${skip === "t" ? "" : ` ${cm(p.t)}`}`,
  build(p) {
    const r = BEAMS[p.ray], T = p.t, W = wallHalf(T), pad = Math.max(0.5, T * 0.4);
    return {
      title: `Easy: ${p.ray} through ${p.wall} ${T} cm`,
      parameters: { negs: p.ray === "neutron" || p.ray === "alpha" ? -1 : 1, e_mode: 0 },
      sources: [{ s_type: 1, proj: r.proj, energy: { mode: "mono", e0: r.e0 }, dir: 1, x0: 0, y0: 0, z0: -pad, z1: -pad, r0: 0, r1: 0 }],
      materials: [{ id: 1, lib: p.wall }],
      bodies: [box("b1", "wall", [-W, W, -W, W, 0, T], 1)],
      tallies: [
        { type: "t-cross", mesh: "xyz", axis: "eng", part: r.parts, unit: 1, output: "current", auto_range: false,
          x: { min: -W, max: W, n: 1 }, y: { min: -W, max: W, n: 1 }, z: { min: T + 0.5, max: T + 1, n: 1 },
          e: { scale: "lin", min: 0, max: +(r.e0 * 1.02).toFixed(6), n: 102 } },
        { type: "t-track", mesh: "xyz", axis: "xz", part: [r.proj], unit: 1, gshow: 1, auto_range: false,
          x: { min: -(T / 2 + pad), max: T / 2 + pad, n: 100 }, y: { min: -(T / 2 + pad) / 20, max: (T / 2 + pad) / 20, n: 1 }, z: { min: -pad, max: T + pad, n: 150 } },
      ],
      world: { auto: true, margin: 5 },
    };
  },
  analyze(p, tallies, run) {
    const r = BEAMS[p.ray], b = tallies[0][0], area = sq(2 * wallHalf(p.t)), n = run.maxcas * run.maxbch;
    const of = (k, keep = () => true) => { const s = b.series[k]; return s ? sumBins(s.y, s.err, keep).map(v => v * area * 100) : [0, 0]; };
    const [v, e] = of(0);
    const [kv, ke] = r.keep ? of(0, i => (b.edges ? b.x[i] : b.x[i]) >= r.e0 * 0.985) : [null, null];
    const [ov] = of(1);
    const W = `${WALLS[p.wall]} ${cm(p.t)}`;
    const notes = [];
    let big, text;
    if (v === 0) { big = "0 個"; text = `飛ばした ${n.toLocaleString()} 個は、${W} をひとつも通り抜けませんでした。`; }
    else {
      const q = pm(v, e);
      big = `${q.v} 個`;
      text = `100 個飛ばすと、約 ${q.v} 個が ${W} を通り抜けました。`;
      if (v > 101) text += "物の中で新しい粒子が生まれて、飛ばした数より増えました。";
    }
    if (r.keep && v > 0) {
      const k = pm(kv, ke);
      notes.push(`そのうち ${kv > 0 ? k.v : 0} 個は、一度もぶつからず、元のエネルギーのまま出てきました。残りは、ぶつかって弱くなったガンマ線です。`);
      notes.push("板を厚くしても、減り方は「決まった割合ずつ」です。厚さを変えた結果を下でくらべると、それが見えます。");
    }
    if (r.other && ov > 0.05) notes.push(`代わりに、板の中で生まれた${r.other}が、100 個あたり ${+ov.toPrecision(2)} 個出てきました。`);
    notes.push(...fewNote(v, e));
    if (p.ray === "alpha") notes.push("アルファ線は重く、電気も持つので、すぐに止まります。体の外からなら皮ふの表面で止まりますが、吸いこむと体の中で強く働きます。");
    if (p.ray === "neutron") notes.push("中性子は、同じくらいの重さの水素にぶつかると、よく弱まります。水素の多い水やポリエチレンと、鉛をくらべてみましょう。");
    return {
      big, text, notes,
      values: [{ key: "pass", label: "通り抜けた数（100 個のうち）", v, e, unit: "個" },
        ...(r.keep ? [{ key: "keep", label: "ぶつからずに出た数（100 個のうち）", v: kv, e: ke, unit: "個" }] : [])],
      how: "板の裏側の面を、前向きに出ていった粒子を数えています。",
      dots: { pass: Math.min(100, v), keep: r.keep ? Math.min(100, kv) : null },
      heat: { tally: 1, title: `${r.label}の通り道`, text: "左から、板のまん中に打ちこんでいます。黒い線が板のふちです。" },
    };
  },
  next: p => [
    p.wall !== "lead" ? ["鉛にかえる", { wall: "lead" }] : ["アルミにかえる", { wall: "aluminum" }],
    p.t < 100 && ["もっと厚くする", { t: THICK[Math.min(THICK.length - 1, THICK.indexOf(p.t) + 2)] }],
    p.ray !== "neutron" ? ["中性子で、水 10 cm をためす", { ray: "neutron", wall: "water", t: 10 }]
      : p.wall === "lead" ? ["中性子で、水 10 cm をためす", { wall: "water", t: 10 }] : ["中性子で、鉛 10 cm をためす", { wall: "lead", t: 10 }],
    p.ray !== "alpha" && ["アルファ線を空気 3 cm に通す", { ray: "alpha", wall: "air", t: 3 }],
  ],
};

// ================================================================ 3. 宇宙線は何個来る？

const PLACES = ["tokyo", "sendai", "fuji", "plane", "equator"];
const ABSORBERS = { none: "はさまない", concrete: "コンクリート", iron: "鉄", lead: "鉛" };
const THRESHOLD = 0.5;
const absT = p => p.plate === "none" ? 0 : p.t;

const cosmic = {
  id: "cosmic", title: "宇宙線は何個来る？", sub: "検出器 2 枚で同時に数える", icon: "sky",
  lead: "空からは、いつも宇宙線がふっています。検出器を 2 枚重ね、両方が同時に光った回数を数えます。",
  main: "gap", guess: { label: "1 時間に何回、同時に光ると思う？", unit: "回" },
  defaults: { place: "tokyo", parts: "muon", size: 10, gap: 10, plate: "none", t: 5 },
  controls: (p, schema) => [
    { step: "どこで測る？", key: "place", kind: "choice", label: "場所", options: PLACES.map(k => [k, schema.sources.cosmic_places[k].label]) },
    { key: "parts", kind: "choice", label: "飛ばす粒子", options: [["muon", "ミューオンだけ（速い）"], ["all", "宇宙線ぜんぶ（時間がかかる）"]], help: "地上で 2 枚を貫くのは、ほとんどがミューオン。電子の 200 倍重い、電子のなかまです" },
    { step: "検出器の置き方は？", key: "size", kind: "choice", label: "検出器の大きさ", options: [[5, "5 cm 角"], [10, "10 cm 角"], [20, "20 cm 角"]], help: "厚さ 1 cm のプラスチックシンチレータ。放射線が通ると光ります" },
    { key: "gap", kind: "slider", label: "2 枚の間かく", values: [2, 5, 10, 15, 20, 30, 40, 50], unit: "cm" },
    { key: "plate", kind: "choice", label: "間に板をはさむ", options: Object.entries(ABSORBERS) },
    p.plate !== "none" && { key: "t", kind: "slider", label: "板の厚さ", values: [1, 2, 5, 10, 20, 40].filter(t => t < p.gap), unit: "cm" },
  ],
  // 2 枚を同時に通る割合をおおよそ見積もり、100・1000・10000 回くらい光る粒子数にする
  histories(p) {
    const R2 = (sq(p.size) * 2 + sq(p.gap + 2)) / 4 * 1.1;
    const f = sq(p.size) / (sq(p.size) + sq(p.gap + 1));
    const hit = sq(p.size) / (Math.PI * R2) * f * 0.8 * (p.parts === "all" ? 0.1 : 1);
    // 高い所や、板があるときは、1 個の計算が長い（板の中で粒子が増える）
    if (p.parts === "all" && (["plane", "fuji"].includes(p.place) || p.plate !== "none")) return [2e4, 6e4, 3e5];
    return [[100, 3e4, 1e5], [1000, 1e5, 1e6], [10000, 1e6, 5e6]].map(([k, lo, hi]) => Math.min(hi, Math.max(lo, k / hit)));
  },
  describe: (p, skip, schema) => [schema.sources.cosmic_places[p.place].label, `${p.size} cm 角`, skip !== "gap" && `間かく ${p.gap} cm`,
    p.plate !== "none" && (skip === "t" ? ABSORBERS[p.plate] : `${ABSORBERS[p.plate]} ${p.t} cm`), p.parts === "all" && "全粒子"].filter(Boolean).join("・"),
  build(p, schema) {
    const s = p.size / 2, g = p.gap / 2, T = absT(p), pl = schema.sources.cosmic_places[p.place];
    const bodies = [box("b1", "upper", [-s, s, -s, s, g, g + 1], 1), box("b2", "lower", [-s, s, -s, s, -g - 1, -g], 1)];
    const materials = [{ id: 1, lib: "plastic_scint" }];
    if (T) { bodies.push(box("b3", "absorber", [-s, s, -s, s, -T / 2, T / 2], 2)); materials.push({ id: 2, lib: p.plate }); }
    return {
      title: `Easy: cosmic coincidence at ${p.place}`,
      parameters: { negs: 2, e_mode: 2 },
      sources: [{ kind: "cosmic", parts: p.parts === "muon" ? ["muon+", "muon-"] : [...schema.sources.cosmic_parts],
        cosmic: { place: p.place, lat: pl.lat, lon: pl.lon, alt: pl.alt, env: pl.env, year: 2025, month: 1, day: 1 } }],
      materials, bodies,
      tallies: [{ type: "t-deposit2", mesh: "reg", axis: "e12", reg: ["b1", "b2"], part: ["all"], unit: 1, e: { max: 20, n: 40 } }],
      world: { auto: true, margin: 2 },
    };
  },
  analyze(p, tallies) {
    const b = tallies[0][0];
    const h = ([v, e]) => [v * 3600, e * 3600];
    const [v, e] = h(coincidenceSum(b, THRESHOLD, THRESHOLD)), [u, ue] = h(coincidenceSum(b, THRESHOLD, -1));
    const notes = [];
    let big, text;
    if (!v) { big = "0 回"; text = "この粒子数では、一度も同時に光りませんでした。「ていねい」で計算してみましょう。"; }
    else {
      const q = pm(v, e), gap = 3600 / v;
      big = `1 時間に ${q.v} 回`;
      text = `2 枚の検出器は、1 時間に約 ${q.v} 回、同時に光ります。平均すると ${gap < 60 ? `${+gap.toPrecision(2)} 秒` : `${+(gap / 60).toPrecision(2)} 分`}に 1 回です。`;
      notes.push(`上の検出器だけを見ると、1 時間に約 ${pm(u, ue).v} 回光ります。ななめに来て、下の検出器を通らない宇宙線が多いためです。`);
      notes.push(`本物の実験で 1 時間数えると、たまたまのばらつきで ±${Math.max(1, Math.round(Math.sqrt(v))).toLocaleString()} 回くらい変わります（回数の平方根）。`);
    }
    notes.push(...fewNote(v, e));
    if (p.parts === "muon" && p.place === "plane") notes.push("上空では、電子や陽子などもたくさん飛んでいます。「宇宙線ぜんぶ」にすると、回数が大きく増えます。");
    return {
      big, text, notes,
      values: [{ key: "coin", label: "同時に光った回数（1 時間）", v, e, unit: "回" }, { key: "single", label: "上の検出器が光った回数（1 時間）", v: u, e: ue, unit: "回" }],
      how: `検出器に ${THRESHOLD} MeV 以上のエネルギーを落としたら「光った」と数えています。宇宙線の数と向きは PHITS の PARMA モデル（2025 年 1 月 1 日）です。`,
    };
  },
  next: p => [
    p.gap < 40 && ["2 枚をもっとはなす（40 cm）", { gap: 40 }],
    p.place !== "fuji" && ["富士山頂で測る", { place: "fuji" }],
    p.plate === "none" ? ["間に鉛をはさむ", { plate: "lead", gap: Math.max(10, p.gap), t: 5 }] : ["板をはずす", { plate: "none" }],
    p.size < 20 && ["検出器を大きくする（20 cm 角）", { size: 20 }],
  ],
};

// ================================================================ 4. 検出器はどう見える？

// emax: グラフの右端 [MeV]、lines: 主なガンマ線・X線 [MeV]。先頭がいちばん見てほしい山
const NUCLIDES = {
  "Cs-137": { label: "セシウム137", emax: 0.8, lines: [0.662], note: "半減期 30 年。662 keV のガンマ線を出します" },
  "Co-60": { label: "コバルト60", emax: 1.5, lines: [1.173, 1.332], note: "半減期 5.3 年。2 種類のガンマ線を出します" },
  "Na-22": { label: "ナトリウム22", emax: 1.5, lines: [0.511, 1.275], note: "陽電子を出し、それが消えるときに 511 keV のガンマ線が出ます" },
  "K-40": { label: "カリウム40", emax: 1.6, lines: [1.461], note: "バナナや肥料、体の中にもある、自然の放射性物質です" },
  "Ba-133": { label: "バリウム133", emax: 0.5, lines: [0.356, 0.081], note: "いくつものエネルギーのガンマ線を出します" },
  "Am-241": { label: "アメリシウム241", emax: 0.1, lines: [0.0595], note: "煙感知器に使われていました。ここではガンマ線だけを飛ばします" },
};
// res: 662 keV での半値幅の割合（よく使われる検出器のおよその値）
const CRYSTALS = {
  nai: { label: "NaI", res: 0.07 }, csi: { label: "CsI", res: 0.08 }, bgo: { label: "BGO", res: 0.10 }, plastic_scint: { label: "プラスチック", res: 0.15 },
};
const SHIELDS = { none: "はさまない", aluminum: "アルミ", iron: "鉄", lead: "鉛" };
const shT = p => p.plate === "none" ? 0 : p.t;
const NBIN = 160;

export const comptonEdge = E => E * (2 * E / 0.511) / (1 + 2 * E / 0.511);

// 本物の検出器の「ぼけ」。幅はエネルギーの平方根に比例するとする
export function broaden(x, y, res) {
  const dx = x[1] - x[0];
  const out = y.map(() => 0);
  y.forEach((v, i) => {
    if (!v || x[i] <= 0) return;
    const s = Math.max(1e-6, res * Math.sqrt(0.662 * x[i]) / 2.355), k = Math.ceil(4 * s / dx);
    let norm = 0;
    for (let j = i - k; j <= i + k; j++) norm += Math.exp(-sq((j - i) * dx / s) / 2);
    for (let j = Math.max(0, i - k); j <= Math.min(y.length - 1, i + k); j++) out[j] += v * Math.exp(-sq((j - i) * dx / s) / 2) / norm;
  });
  return out;
}

const detect = {
  id: "detect", title: "検出器にはどう見える？", sub: "放射性物質のガンマ線を測る", icon: "atom",
  lead: "放射性物質の前に検出器を置くと、どんなグラフになるでしょう。山の位置から、放射性物質の種類がわかります。",
  main: "dist", guess: { label: "1 秒に何回、検出器が光ると思う？", unit: "回" },
  defaults: { nuc: "Cs-137", bq: 1000, det: "nai", size: 5, dist: 5, plate: "none", t: 1 },
  controls: p => [
    { step: "何を測る？", key: "nuc", kind: "choice", label: "放射性物質", options: Object.entries(NUCLIDES).map(([k, n]) => [k, n.label]), help: NUCLIDES[p.nuc].note },
    { key: "bq", kind: "choice", label: "放射能の強さ", options: [[100, "100 Bq"], [1000, "1,000 Bq"], [10000, "1 万 Bq"], [1000000, "100 万 Bq"]], help: "Bq（ベクレル）は、1 秒間に崩壊する原子の数。体の中のカリウム40 は約 4,000 Bq です" },
    { step: "何で測る？", key: "det", kind: "choice", label: "検出器の材料", options: Object.entries(CRYSTALS).map(([k, c]) => [k, c.label]), help: "放射線が当たると光る材料（シンチレータ）です" },
    { key: "size", kind: "choice", label: "検出器の大きさ", options: [[2.5, "小（2.5 cm）"], [5, "中（5 cm）"], [7.5, "大（7.5 cm）"]], help: "直径と長さが同じ円柱です" },
    { key: "dist", kind: "slider", label: "検出器までの距離", values: [1, 2, 3, 5, 7, 10, 15, 20, 30, 50], unit: "cm" },
    { key: "plate", kind: "choice", label: "間に板をはさむ", options: Object.entries(SHIELDS) },
    p.plate !== "none" && { key: "t", kind: "slider", label: "板の厚さ", values: [0.1, 0.5, 1, 2, 5, 10].filter(t => t < p.dist), format: cm },
  ],
  histories(p) {   // 検出器のほうへ飛ぶ割合（立体角）が小さいほど、たくさん飛ばす
    const f = (1 - p.dist / Math.hypot(p.dist, p.size / 2)) / 2;
    return [[1000, 2e4, 1e5], [10000, 1e5, 1e6], [100000, 1e6, 5e6]].map(([k, lo, hi]) => Math.min(hi, Math.max(lo, k / f)));
  },
  describe: (p, skip) => [`${NUCLIDES[p.nuc].label} ${p.bq.toLocaleString()} Bq`, `${CRYSTALS[p.det].label} ${p.size} cm`, skip !== "dist" && `距離 ${p.dist} cm`,
    p.plate !== "none" && (skip === "t" ? SHIELDS[p.plate] : `${SHIELDS[p.plate]} ${cm(p.t)}`)].filter(Boolean).join("・"),
  build(p) {
    const n = NUCLIDES[p.nuc], T = shT(p), D = p.size;
    const bodies = [{ id: "b1", name: "detector", type: "RCC", p: [0, 0, 0, 0, 0, D, D / 2], mat: 1 }];
    const materials = [{ id: 1, lib: p.det }];
    if (T) { bodies.push(box("b2", "plate", [-D, D, -D, D, -T, 0], 2)); materials.push({ id: 2, lib: p.plate }); }
    return {
      title: `Easy: ${p.nuc} measured with ${p.det}`,
      parameters: { negs: 1, e_mode: 0 },
      sources: [{ kind: "ri", nuclide: p.nuc, activity: p.bq, parts: ["photon"], daughters: p.nuc !== "Am-241", s_type: 1, x0: 0, y0: 0, z0: -p.dist, z1: -p.dist, r0: 0, r1: 0, dir: "all" }],
      materials, bodies,
      tallies: [{ type: "t-deposit", mesh: "reg", axis: "eng", reg: ["b1"], part: ["all"], unit: 3, e: { scale: "lin", min: 0, max: n.emax, n: NBIN } }],
      world: { auto: true, margin: 5 },
    };
  },
  analyze(p, tallies) {
    const n = NUCLIDES[p.nuc], b = tallies[0][0], { y, err } = b.series[0], dE = n.emax / NBIN;
    const x = y.map((_, i) => (i + 0.5) * dE);
    const low = Math.max(2 * dE, 0.01);
    const [v, e] = sumBins(y, err, i => x[i] > low);
    const at = E => { const [a, ae] = sumBins(y, err, i => Math.abs(x[i] - E) < 1.6 * dE); return { a, ae, side: sumBins(y, err, i => Math.abs(x[i] - E) >= 1.6 * dE && Math.abs(x[i] - E) < 4.6 * dE)[0] / 2 }; };
    const E1 = n.lines[0], main = at(E1);
    const seen = n.lines.filter(E => { const q = at(E); return q.a > 2 * q.side && q.a > 0; });
    const notes = [];
    const keV = E => `${Math.round(E * 1000)} keV`;
    let big, text;
    if (!v) { big = "0 回"; text = "この粒子数では、検出器が一度も光りませんでした。「ていねい」で計算してみましょう。"; }
    else {
      const q = pm(v, e);
      big = `1 秒に ${q.v} 回`;
      text = `検出器は 1 秒に約 ${q.v} 回光ります。${seen.length ? `${seen.map(keV).join(" と ")} の所に、はっきりした山が見えました。` : "はっきりした山は見えませんでした。"}`;
      if (seen.length) notes.push(`山は、ガンマ線がエネルギーを全部検出器に渡したときにできます。山の位置を見れば、${n.label}だとわかります。`);
      else if (p.det === "plastic_scint" && E1 > 0.1) notes.push("プラスチックは軽い元素でできているので、ガンマ線は一部のエネルギーだけを渡して出ていきます。そのため、山ができにくくなります。");
      if (p.nuc === "Am-241") notes.push("20 keV より左の山は、いっしょに出る弱いX線です。うすい板でも、すぐに消えます。");
      if (E1 > 0.2) notes.push(`${keV(comptonEdge(E1))} より左のなだらかな部分は、ガンマ線が検出器の中で一度だけはね返り、外へ逃げたときの信号です（コンプトン散乱）。`);
    }
    notes.push(...fewNote(v, e));
    return {
      big, text, notes,
      values: [{ key: "rate", label: "光った回数（1 秒）", v, e, unit: "回" }, { key: "peak", label: `${keV(E1)} の山の回数（1 秒）`, v: main.a, e: main.ae, unit: "回" }],
      how: `${keV(low)} より大きい信号を数えています。まわりの自然放射線や、机・壁ではね返るガンマ線は入っていません。`,
      chart: { title: "検出器が受け取ったエネルギー", x0: 0, x1: n.emax * 1000, x: x.map(q => q * 1000), y, err, xlabel: "受け取ったエネルギー [keV]", ylabel: "1 秒あたりの回数", hist: dE * 500,
        marks: seen.map(E => ({ x: E * 1000, label: keV(E) })), res: CRYSTALS[p.det].res },
    };
  },
  next: p => [
    p.nuc !== "Co-60" ? ["コバルト60 にかえる", { nuc: "Co-60" }] : ["セシウム137 にかえる", { nuc: "Cs-137" }],
    p.det !== "plastic_scint" ? ["プラスチックの検出器にかえる", { det: "plastic_scint" }] : ["NaI の検出器にかえる", { det: "nai" }],
    p.dist !== 10 && ["距離を 10 cm にする", { dist: 10 }],
    p.plate === "none" && ["鉛の板をはさむ", { plate: "lead", t: 1, dist: Math.max(5, p.dist) }],
  ],
};

export const THEMES = [stop, shield, cosmic, detect];
export const themeById = id => THEMES.find(t => t.id === id);

// 保存してあった条件や、選択肢が変わったあとの条件を、今ある選択肢に収める
export function normalize(theme, p, schema) {
  const q = { ...theme.defaults };
  for (const k of Object.keys(q)) if (p && typeof p[k] === typeof q[k]) q[k] = p[k];
  for (let pass = 0; pass < 2; pass++) {
    // 選択肢の作り方が別の条件によるので、まず choice を直してから slider を直す
    for (const kind of ["choice", "slider"]) {
      const base = { ...q };
      for (const [k, d] of Object.entries(theme.defaults)) if (base[k] === undefined) base[k] = d;
      let cs;
      try { cs = theme.controls(base, schema).filter(Boolean); } catch (_) { Object.assign(q, theme.defaults); cs = theme.controls(q, schema).filter(Boolean); }
      for (const c of cs) {
        if (c.kind !== kind) continue;
        const vals = kind === "choice" ? c.options.map(o => o[0]) : c.values;
        if (vals.includes(q[c.key])) continue;
        const d = theme.defaults[c.key];
        q[c.key] = kind === "slider" ? vals.reduce((a, v) => Math.abs(v - q[c.key]) < Math.abs(a - q[c.key]) ? v : a) : d;
      }
    }
  }
  return q;
}

// 粒子数は maxcas × maxbch。進み具合が見えるように 10 回に分ける
export function buildProject(theme, p, level, schema, guess) {
  const n = theme.histories(p)[level];
  const pr = theme.build(p, schema);
  const easy = { v: 1, theme: theme.id, p, level };
  if (Number.isFinite(guess)) easy.guess = guess;
  return { ...pr, parameters: { ...COMMON, ...pr.parameters, maxcas: Math.ceil(+(n / 10).toPrecision(2)), maxbch: 10 }, easy };
}
