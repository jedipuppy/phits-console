# PHITS Simulation Console

ブラウザから PHITS の計算を組み立てて走らせ、出力画像を見るためのローカル用コンソール。
`corsika-simulation-console` と同じ作り（Python 標準ライブラリのサーバ ＋ ビルド不要の Vanilla JS）。
設計の全体像は [plan.html](plan.html) を参照。

## 2 つの画面

上の「かんたん / くわしい」で切り替える。選んだほうは、次に開いたときも出る。

- **かんたん**: 高校生や、はじめての人のための画面。4 つのテーマから選び、条件を変えて「計算する」を押すと、
  結果がことばと図で出る。PHITS の用語や入力ファイルは出てこない。
  - 放射線はどこで止まる？ / どれだけ防げる？ / 宇宙線は何個来る？ / 検出器にはどう見える？
  - 計算の前に予想を入れておくと、結果とくらべられる。前の結果をグラフに重ねたり、条件を変えたときの変わり方を見たりもできる。
  - 結果の「数値と、計算のしかた」から、同じ設定を「くわしい」画面で開ける。
- **くわしい**: 図形・材料・線源・タリーを自分で組み立てる画面。下の「できること」はこちらの説明。

はじめて開いたときは「かんたん」、前の設定が残っているときは「くわしい」が出る。
アドレスの最後に `#easy` / `#detail` を付けると、出す画面を決められる（例 `http://localhost:8766/#detail`）。

## できること

- **ジオメトリの描画**: XZ / XY / YZ の断面キャンバスで直方体・球・円柱・円錐台・回転楕円体を描き、
  ハンドルで寸法を変える。数値パネルで正確な値も入れられる。Three.js の 3D プレビューが同期する。
  - セルの式は書かなくてよい。レイヤーの上にある body ほど優先（前面）で、重なりからセルを自動で作る。
  - 画面の塗り分けは PHITS と同じ内外判定・優先ルールで計算しているので、描いた形がそのまま入力になる。
  - 「断面図」「3D 図」ボタンで PHITS（icntl=7 / 11）に実際に描かせて確認できる（3D は断面で切り欠く）。
- **設定フォーム**: 線源、材料（組み込み 22 種 ＋ カスタム組成。プラスチックシンチレータ、NaI、CsI、BGO を含む）、
  タリー（T-Track / T-Deposit / T-Cross / T-Deposit2、xyz / r-z / reg メッシュ）、計算条件（maxcas, maxbch, EGS5, OpenMP ほか）。
- **線源は 3 種類**
  - ビーム・点線源: s-type 1/2/3/9/13、単色・ガウス・ヒストグラム。向きは ±x / ±y / ±z、等方、角度指定。複数を強さの比つきで置ける。
  - 放射性物質（e-type = 28）: 核種と放射能 [Bq] を選ぶ。結果は 1 秒あたり。
  - 宇宙線（e-type = 25、PARMA/EXPACS）: 場所と日付を選ぶ。図の +z が真上。結果は 1 秒あたり。
- **同時計数**: 2 つの検出器が同時に鳴る回数（T-Deposit2）。しきい値は計算のあとで画面から変えられる。
- **PHITS の文の書き足し**: 画面に無い機能（T-Product、T-LET、T-Time、T-Yield、磁場など）を、
  図形と材料は画面で作ったまま、ひな形から足せる（「計算条件」のいちばん下）。
- **入力ファイルのライブプレビュー**: フォームやキャンバスを触るたびにサーバが `phits.inp` を作り直して表示する。
- **実行と履歴**: キュー（同時実行数の上限つき）、進捗バー（バッチ数）、ログ、中止、削除、ZIP ダウンロード、メモ・タグ。
- **出力画像**
  - ANGEL の eps（`epsout=1`）を Ghostscript で png にして一覧表示（横向きの図は正立させる）。
  - `.out` を解析してブラウザ内で対話表示（2D ヒートマップ・プロファイル、1D グラフ、誤差）。
  - matplotlib で png / pdf / svg と CSV を書き出し。
- **スイープと比較**: 1 つのパラメータ（エネルギー、寸法、材料など）を値のリストで振って N 本実行し、
  1D は重ね描き、ANGEL の図は横並びで比べる。

## 必要なもの

| もの | 用途 | 備考 |
|---|---|---|
| Python 3.8+ | サーバ | 標準ライブラリだけで動く |
| PHITS 3.3x | 計算 | `PHITSPATH` か `config.json` の `phits_path` |
| Ghostscript | eps → png | Windows: `gswin64c`、Linux: `gs` |
| numpy / matplotlib / Pillow | matplotlib の図、eps の回転 | 無くても計算と ANGEL 図の表示はできる |

画面と 3D プレビューは、インターネットが無くても使える（文字のフォントだけは、つながるときに Google Fonts から読む）。
3D に使う Three.js 0.169.0 は `static/assets/vendor/` に入れてある（MIT License）。

## 起動

```sh
python server.py            # → http://localhost:8766
python server.py 8800       # ポート指定
```

同じポートで 2 つは起動できない。もう動いているときは、そのアドレスを表示して終わる。

設定を変えるときは `config.example.json` を `config.json` にコピーして編集する（null は自動検出）。

| キー | 意味 |
|---|---|
| `phits_path` | PHITS のインストール先（既定: `$PHITSPATH`、Windows は `C:/phits`） |
| `phits_exe` | 実行ファイルを固定したいとき（既定は OS に合わせて自動: `phits_win.exe` / `phits_lin` / `phits_mac`、OpenMP 版は `*_openmp_win.exe` / `phits_omp_*`） |
| `runs_dir` | 実行結果の置き場（既定 `runs/`） |
| `ghostscript` / `plot_python` | Ghostscript と matplotlib 入り Python のパス |
| `max_concurrent` | 同時に走らせる本数 |
| `run_timeout_s` | 1 本あたりの時間制限（0 = なし） |
| `host` / `port` | 待ち受けるアドレスとポート（既定 `127.0.0.1` / `8766`） |
| `allowed_hosts` | `host` を変えて LAN に出すとき、`localhost`・PC 名・IP アドレス以外の名前で開くなら、その名前のリスト（例 `["phits.example.lan"]`） |

Windows と Linux の違い（実行ファイル名、プロセスの止め方、Ghostscript の名前）は `phitscon/platform_.py` に閉じ込めている。

## 画面の使い方（要点）

- ツール: `V` 選択 / `R` 直方体 / `S` 球 / `C` 円柱 / `T` 円錐台 / `E` 楕円体 / `B` 線源 / `M` タリー範囲 / `D` 計測
- `F` 全体表示、`1` `2` `3` でビュー切替、`Del` 削除、`Ctrl+D` 複製、`Ctrl+Z` / `Ctrl+Y` 元に戻す / やり直す、矢印で微動
- 右ドラッグ・中ドラッグ・Space+ドラッグでパン、ホイールで拡大縮小、`Alt` でスナップ無効
- 同じ場所を続けてクリックすると奥の body に選択が移る

## 構成

```
server.py              HTTP サーバ（API と静的ファイル）
phitscon/
  config.py            config.json と既定値
  guard.py             要求の送り元の確認（ほかのサイトからの操作を断る）
  platform_.py         Windows / Linux の差分
  inpgen.py            project JSON → phits.inp（許可リストで検証）
  srckinds.py          放射性物質・宇宙線の線源
  extra.py             PHITS の文の書き足し
  jobs.py              キュー・起動・キャンセル・後処理・履歴・スイープ
  outparse.py          ANGEL 形式 .out のパーサ
  materials.py         組み込み材料
plot_phits.py          eps → png、matplotlib の図（CLI）
static/                画面（index.html, assets/）
presets/               組み込みプリセット
tests/                 python -m unittest discover -s tests
```

各実行は `runs/<名前>/` に `project.json`（画面の設定）、`phits.inp`、`job.json`、`run.log`、
タリー出力（`*.out`, `*.eps`, `*.png`）、`plots/` として残る。

## 安全のために

- 既定では 127.0.0.1 にしか bind しない。認証は無いので LAN に公開しないこと。
- 同じブラウザで開いたほかのサイトのページから操作されないように、送り元（`Host` と `Origin`）を確かめ、
  コンソール自身の画面から来た要求だけを通す。断った要求は、起動した窓に「断りました」と出る。
- 画面の設定から作る入力は、サーバ側で組み立てる。数値・粒子名・ファイル名は許可リストで検証する。
- 直接編集・アップロードした `.inp` は、中身をほぼそのまま PHITS に渡す。`file =` や `infl:` の
  絶対パスと `..` は断るが、PHITS の書き方をすべて調べるわけではない。出どころのわからない `.inp` は実行しないこと。
- ファイル配信は各実行ディレクトリ直下（と `plots/`）の決まった拡張子だけ。

## 既知の制限

- ビーム・放射性物質・宇宙線は、1 つの計算で混ぜられない（1 個あたりと 1 秒あたりの結果が混ざるため）。
- 放射性物質の線源は放射線を 1 個ずつ別々に飛ばすので、1 回の崩壊で同時に出る放射線（Co-60 の 2 本のガンマ線など）の
  同時計数は再現できない。
- 宇宙線では、速くするためにミューオンの制動放射・電子対生成・光核反応と、止まったミューオンの捕獲を省いている。
  厚い岩や鉛を通すときは、線源タブの「ミューオンの細かい反応も計算する」を入れる。
- 斜めの軸を持つ円柱などは、キャンバスでは移動のみ。寸法は数値パネルで変える。
- lattice / universe、DCHAIN、MPI には未対応。
- `mesh = reg` の体積は形状単体の値（重なりで削られた分は考慮しない）。警告を出す。
- Linux は Ubuntu 26.04 ＋ PHITS 3.36（配布版の `phits_lin` / `phits_omp_lin`）、Ghostscript 10.06 で動作を確認した。

## ライセンス

[MIT License](LICENSE)（© 2026 Accel Kitchen LLC）。同梱の Three.js も MIT License（`static/assets/vendor/`）。
PHITS 本体と核データは含まない。使うには、PHITS の利用許諾を別に受ける必要がある。
