# DevBI リファレンス（v0）

DevBI のファイル形式と API の一覧です。v0 なので、1.0 までに名前や形が変わることがあります。使い方の流れは [README](../README.md)、画面での確かめ方は [manual-check.md](manual-check.md)、社内の人に見せる置き方（静的なサイト、`devbi-serve`、社内のアプリへの埋め込み）は [deploying.md](deploying.md) を見てください。

- [はじめる（create-devbi）](#はじめるcreate-devbi)
- [プロジェクトの形](#プロジェクトの形)
- [metrics.yaml](#metricsyaml)（指標と軸）
- [dash.json](#dashjson)（タイルの並び）
- [組み込みタイル](#組み込みタイル)
- [ファイル出力（Excel・CSV・PDF）](#ファイル出力)
- [自作タイル（JSX）](#自作タイルjsx)
- [エディタでの補完と型（pnpm gen）](#エディタでの補完と型pnpm-gen)
- [ファイルを確かめる（devbi-check）](#ファイルを確かめるdevbi-check)
- [AI に作らせる（AGENTS.md）](#ai-に作らせるagentsmd)
- [書式](#書式)
- [@devbi/vite](#devbivite)
- [GUI エディタ（@devbi/editor）](#gui-エディタdevbieditor)
- [データベースから読む（@devbi/server）](#データベースから読むdevbiserver)
- [ASP.NET（C#）で API を出す](#aspnetcで-api-を出す)
- [Next.js に置く](#nextjs-に置く)
- [ほかのアプリの画面に埋め込む](#ほかのアプリの画面に埋め込む)
- [管理画面（devbi-catalog）](#管理画面devbi-catalog)
- [@devbi/react](#devbireact)
- [devbi（コア）](#devbiコア)
- [見た目の変更（CSS 変数）](#見た目の変更css-変数)
- [コマンド](#コマンド)

## はじめる（create-devbi）

```sh
npm create devbi@latest my-reports     # pnpm create devbi my-reports / yarn create devbi my-reports / bun create devbi my-reports
cd my-reports
npm install
npm run dev                            # http://localhost:5173 。見出しの右の「編集」で GUI エディタ
```

`my-reports/` に、サンプルの売上ダッシュボード（架空の受注明細の Excel、自作タイル 1 つ）と、Vite・React・GUI エディタの設定が入ったプロジェクトができます。中身はこのリポジトリの `examples/sales` の売上ダッシュボードと同じです。

- フォルダは、ないか空のものにします（`.git` だけはあってよい）。名前を書かなければ聞かれます（ターミナルでないときは `my-reports`）
- AI 向けの作業手順 `AGENTS.md` と、Claude Code がそれを読むための `CLAUDE.md` も置きます（[AI に作らせる](#ai-に作らせるagentsmd)）
- `git init` もします。git のリポジトリの中（モノレポなど）ではしません。`--no-git` でしない（`npm create` では `npm create devbi@latest my-reports -- --no-git` のように `--` のあとに）
- Yarn 2 以降では、`node_modules` を作る `.yarnrc.yml`（`nodeLinker: node-modules`）も置きます（Plug'n'Play のままだと、`@devbi/vite` が GUI エディタを見つけられないため）
- package.json の名前はフォルダ名から作ります（英数字以外は `-`。残らなければ `devbi-reports`）
- DevBI のパッケージ（`devbi`、`@devbi/react`、`@devbi/vite`、`@devbi/editor`）は `create-devbi` と同じ版を `^` で入れます。React・Vite・TypeScript は、このリポジトリでテストしている版です
- できるスクリプト: `dev`（開発サーバー）、`build`（`dist/` に静的なサイト）、`preview`（ビルドしたものを開く）、`gen`（[補完と型](#エディタでの補完と型pnpm-gen)）、`typecheck`（`devbi-gen` と `tsc`）、`check`（[ファイルを確かめる](#ファイルを確かめるdevbi-check)）、`inspect`（[データの中を見る](#データの中を見るdevbi-inspect)）
- データベースから読むとき（[@devbi/server](#データベースから読むdevbiserver)）は、`npm install -D @devbi/server` とドライバー（`pg` など）を足します

## プロジェクトの形

```
dashboards/
  <名前>.dash.json        # ダッシュボード 1 つ。URL は #/<名前>
  <名前>/Xxx.tsx          # 自作タイル（dashboards/ の中の .tsx / .jsx）
models/
  <名前>.metrics.yaml     # 指標と軸。dash.json の "metrics" で名前を指す
data/
  *.xlsx / *.csv / *.arrows / *.parquet / *.json
api/
  <名前>.sql              # read_api('<名前>') でデータベースから読む SELECT。サーバーだけが使う（ビルドに入らず、開発サーバーもブラウザに渡さない）
actions/
  <名前>.sql              # 画面からデータベースに書き込む文（書き戻し）。サーバーだけが使う
dist/snapshots/           # 毎朝のスナップショット（devbi-serve / devbi-snapshot が作る。git に入れない）
.env                      # API の接続先（DEVBI_DB=...、書き戻しは DEVBI_WRITE_DB=...）。パスワードを含む本物の接続先は .env.local に書き、git に入れない
.devbi/                   # pnpm gen が作る（エディタの補完と TypeScript の型）。git に入れない（columns.json のほかは）
```

`@devbi/vite` がこの 3 つのフォルダを読み、検証してアプリに渡します。間違いがあると、ファイル名と項目つきの日本語のエラーが開発サーバーの画面に出ます。

## metrics.yaml

```yaml
# yaml-language-server: $schema=../.devbi/metrics.schema.json
label: 売上
model: SELECT * FROM read_xlsx('data/sales.xlsx', sheet = '明細')
time: { column: 受注日, fiscal_year_start: 4 }
dimensions:
  customer: { column: 顧客, label: 顧客 }
measures:
  revenue: { sql: SUM(金額), label: 売上, format: "¥#,##0" }
  revenue_yoy: { of: revenue, compare: previous_year, as: ratio }
```

### いちばん上のキー

| キー | 必須 | 中身 |
| --- | --- | --- |
| `model` | ○ | 元になる表を作る DuckDB の SQL。下の「データの読み方」を参照 |
| `measures` | ○ | 指標（集計する値）。名前 → 定義 |
| `dimensions` | | 軸（分けたり絞ったりする値）。名前 → 定義 |
| `time` | | 日付の列。期間の絞り込み、時間の粒度、前年比・累計に使う |
| `label` | | 表示名。既定はファイル名 |
| `description` | | 説明 |

名前（指標・軸）に使えるのは文字・数字・`_` で、先頭は数字以外です。日本語の名前も使えます。指標と軸で同じ名前は使えません。

### データの読み方（`model`）

| 関数 | 読むもの | 補足 |
| --- | --- | --- |
| `read_xlsx('data/x.xlsx', sheet = '明細', range = 'A3:K', header = true, all_varchar = false)` | Excel | DevBI が自前で読む。引数は `sheet` 以外は省略可 |
| `read_csv('data/x.csv')` / `read_csv_auto(...)` | CSV | DuckDB が読む |
| `read_arrow('data/x.arrows')` | Arrow IPC のストリーム形式 | DuckDB が読む。Arrow の file 形式（Feather v2。`.arrow` によく使う形）は読めない（「ArrowIpcDecoderDecodeHeader … failed」のエラー） |
| `read_parquet('data/x.parquet')` | Parquet | DuckDB の拡張が要る（[@devbi/vite](#devbivite) の `extensionRepository`） |
| `read_json(...)` / `read_ndjson(...)` | JSON | DuckDB の拡張（json）が要る（`extensionRepository`） |
| `read_api('orders', from = '2025-04-01')` | データベース | サーバーの `api/orders.sql` の結果を API から受け取る。[データベースから読む](#データベースから読むdevbiserver) |

パスはプロジェクトからの相対パスで、ブラウザが `data/` から取りに行きます。`https://` の URL も書けます。ブラウザではワイルドカード（`*`）は使えません。`model` の中では JOIN や WHERE、列の計算など、DuckDB の SQL が自由に書けます。

Excel の読み方: 見出しは最初の空でない行（`range` があればその中の。`header = false` なら見出しなしで、列名は `column1`、`column2`…）。表の上に表題やメモの行があるときは、`range` で見出しの行から読みます。`range` は `A3:K5000` のように書き、終わりの行を省くと最後の行まで（`A3:K`）、行を両方省くと列のすべて（`A:K`）です。同じ見出しが重なると `_2` を付けます。型は中身から決めます（文字・整数・数値・真偽・日付・日時）。日付はセルの表示形式（和暦の表示形式を含む）で見分けます。空の行は飛ばします。数式のセルは、Excel が最後に保存した値を使います。

### `time`

```yaml
time: 受注日                                   # 列名だけでもよい
time: { column: 受注日, label: 受注日, fiscal_year_start: 4 }
```

| キー | 中身 |
| --- | --- |
| `column` | 日付か日時の列 |
| `label` | 表示名。既定は列名 |
| `fiscal_year_start` | 年度の始まりの月（1〜12）。既定は 1。4 なら「2026年度」は 2026/4/1〜2027/3/31 |

### `dimensions`

```yaml
dimensions:
  region: 地域                                    # 列名だけ（表示名は region）
  customer: { column: 顧客, label: 顧客 }
  big: { sql: "金額 >= 100000", label: 大口 }     # 式も書ける
```

| キー | 中身 |
| --- | --- |
| `column` / `sql` | 列名か、`model` の列を使った SQL の式。どちらか一つ |
| `label` | 表示名。既定は名前 |
| `format` | 値の書式（[書式](#書式)） |
| `description` | 説明 |

### `measures`

指標には 3 種類あります。

**集計（`sql`）**

```yaml
revenue: { sql: SUM(金額), label: 売上, format: "¥#,##0" }
orders: COUNT(DISTINCT 受注番号)          # 文字列だけなら sql
avg_order: { sql: revenue / orders }      # ほかの集計の指標を名前で使える
complaints: { sql: COUNT(*), label: クレーム, better: lower }   # 少ないほうが良い指標
```

- 集計関数（`SUM`、`COUNT`、`AVG`、`MIN`、`MAX`、`MEDIAN` など）を使った DuckDB の式です。
- 式の中にほかの `sql` 指標の名前を書くと、その式に置き換えて 1 本の SQL にします（`avg_order` は `(SUM(金額)) / (COUNT(DISTINCT 受注番号))`）。循環するとエラーになります。
- 集計関数の括弧の中と、`FILTER (...)`、`OVER (...)`、`WITHIN GROUP (...)` の中の名前は、指標ではなく列として扱います。指標と同じ名前の列も、そこでは列として使えます（`amount: SUM(amount)`）。
- `"金額"` のように二重引用符で囲んだ名前、`t.金額` のような修飾された名前、文字列の中は置き換えません。
- `better: lower` は、少ないほうが良い指標（クレームの件数、不良の数、対応にかかった時間など）です。`kpi` の比較の色が逆になります（増えると赤）。既定は `higher` です。

**比較（`compare`）**

```yaml
revenue_yoy: { of: revenue, compare: previous_year, as: ratio }
revenue_pp:  { of: revenue, compare: previous_period, as: delta }
```

| キー | 中身 |
| --- | --- |
| `of` | 比べる `sql` 指標 |
| `compare` | `previous_year`（1 年前）か `previous_period`（1 つ前の期間） |
| `as` | `value`（比較先の値）、`delta`（差）、`ratio`（比、既定）、`change`（増減率 = 比 − 1） |
| `better` | 良い向き（`higher` か `lower`）。既定は `of` の指標の `better` |

- 既定の表示名は「売上 前年比」「売上 前期間差」などです。`ratio` と `change` の既定の書式は `0.0%` で、それ以外は `of` の書式を引き継ぎます。
- 値が出るのは、期間が決まっているときだけです。つまり、クエリに `time`（時間の粒度）があるか、期間の絞り込みがあるときです。全期間のままだと空（NULL、画面では「—」）になります。
- `previous_year` を時間の粒度で使うと、同じ月（同じ四半期・同じ年）の 1 年前と比べます。週は 52 週前（364 日前）です。日で比べるとき、前年の 2/29 には対応する日がないので比べません。期間の単位（下記）が週か日のときも同じです（`latest_week` の前年は 52 週前の同じ曜日から）。
- `previous_period` は、時間の粒度があればその 1 つ前（前月・前四半期など）と比べます。期間の絞り込みだけのときは、期間の単位で 1 つ前と比べます。
  - 単位があるのは、`date-range` の日・週・月・四半期・年・年度の期間と、時間のグラフでクリックした期間です（`filters` では `unit`）。前の単位の同じ日と比べます。たとえばデータが 10/30 までなら、`latest_month`（10/1〜10/30）は前の月の 9/1〜9/30、`latest_quarter`（10/1〜10/30）は前の四半期の 7/1〜7/30、`year_to_date` は前の年の同じ日までです。
  - 単位のない期間（`last_7_days`・`last_30_days`、日付の欄で選んだ期間、`unit` のない `between`）は、同じ日数だけ前と比べます（直近 7 日なら、その前の 7 日）。
  - 期間が重なるとき（年度を選び、さらに月の棒をクリック）は、いちばん短い期間（その月）の単位です。同じ長さなら細かいほうの単位で、クリックした順には左右されません。
- `kpi` では、2 つ目からの指標のうち `as` が `ratio`・`change`・`delta` のものに色が付きます（増えると緑、減ると赤。変わらなければ色なし）。`better: lower` の指標は逆で、増えると赤、減ると緑です。大きく出す最初の指標と `value` には付きません。

**累計（`running`）**

```yaml
revenue_cum:  { of: revenue, running: true }          # 全期間の累計（running: all とも書ける）
revenue_ytd:  { of: revenue, running: year }          # 1 月で戻る
revenue_fytd: { of: revenue, running: fiscal_year }   # 年度の始まりで戻る
```

時間の粒度があるクエリで、時間の順に足し上げます。軸があれば軸ごとに足します。時間の粒度がないと、`of` と同じ値になります。既定の表示名は「売上 累計」です。

比較と累計には `time` が必要です。比較と累計は `sql` 指標の式の中では使えません。

## dash.json

```json
{
  "$schema": "../.devbi/dash.schema.json",
  "title": "売上",
  "metrics": "sales",
  "tiles": [
    { "id": "monthly", "x": 0, "y": 0, "w": 8, "h": 4, "type": "bar", "title": "月別売上",
      "query": { "measures": ["revenue"], "time": "month" } },
    { "id": "top", "x": 8, "y": 0, "w": 4, "h": 4, "component": "./sales/TopCustomers.tsx" }
  ]
}
```

### いちばん上のキー

| キー | 中身 |
| --- | --- |
| `tiles` | タイルの配列（必須） |
| `title` / `description` | 見出しと説明。既定の見出しはファイル名 |
| `metrics` | タイルが使う指標ファイルの名前（`models/<名前>.metrics.yaml`）。指標ファイルが 1 つだけなら省略可 |
| `columns` | グリッドの列数。既定は 12 |
| `rowHeight` | 1 行の高さ（px）。既定は 80 |
| `params` | パラメーターの欄の設定（[レポート](#dashjson-の-params)） |
| `fiscalYearStart` | パラメーターの既定値の `fiscal_year_start`（年度の始まり）の月。1〜12。既定は 1 |
| `apply` | `"auto"`（既定。欄の値が決まるとすぐ表を読み直す）か `"button"`（「表示」を押したときに読み直す） |
| `onOpen` | `"read"`（既定。開くとすぐ既定値で表を読む）か `"wait"`（開いたときはデータセットの表を読まず、条件を入れて「表示」を押したときに初めて読む。`apply` は `"button"` になる。ほかのダッシュボードの表のセル（[`open`](#セルのクリックで別のダッシュボードを開くopen)）から開いたときは、渡された値ですぐ読む） |
| `$schema` | エディタの補完用（[下記](#エディタでの補完と型pnpm-gen)）。DevBI は中身を見ない |

### タイル

| キー | 中身 |
| --- | --- |
| `id` | タイルの名前。ダッシュボードの中で重複できない |
| `x`, `y`, `w`, `h` | グリッド上の位置と大きさ（列・行の数）。はみ出し（`x + w > columns`）と、ほかのタイルとの重なりはエラー |
| `type` | [組み込みタイル](#組み込みタイル)の種類。ない種類を書くと、そのタイルにエラーが出る（エディタでは波線） |
| `component` | [自作タイル](#自作タイルjsx)のファイル。dash.json からの相対パスか、`/dashboards/...` |
| `title` | タイルの見出し |
| `query` | 何を出すか（下記）。自作タイルはファイルの中に書いてもよい |
| `options` | タイルごとの設定 |

`type` か `component` のどちらか一つを書きます。

幅が 720px 以下の画面では、タイルは `y`、`x` の順に 1 列に並びます。

指で触る画面（スマホ、タブレット。CSS の `pointer: coarse`）では、ボタンと入力欄を高さ 44px 以上に、表の行のボタンのある表の行を 44px にします（マウスのパソコンは、幅が狭くても今までの大きさです）。入力欄の文字は 16px です（iPhone の Safari は、文字の小さい入力欄を押すとページを拡大し、戻しません）。期間のタイル（`date-range`）のボタンは、タブレットではタイルの高さを変えないように押せる範囲だけを広げ、スマホではタイルが中身に合わせて伸びます。表の中の検索の欄と列のメニュー（⋮）は、表の部品（spreadsheet-grid）の大きさのままです。

### `query`

| キー | 中身 |
| --- | --- |
| `measures` | 指標の名前の配列 |
| `dimensions` | 軸の名前の配列 |
| `time` | 時間の粒度。`day`、`week`（月曜始まり）、`month`、`quarter`、`year`、`fiscal_year`。結果の列名は `time` の列名 |
| `filters` | このタイルだけに常にかける絞り込み（下記） |
| `sort` | 並べ替えの配列（`["-revenue", "region"]`）。`"revenue"` は昇順、`"-revenue"` は降順。`{ "field": "revenue", "desc": true }` とも書ける |
| `limit` | 最大の行数 |
| `period` | `false` で、期間（`date-range` で選んだ期間と、時間のグラフでクリックした期間）で絞らない。「いま対応中のすべて」「全期間の累計」のように、期間に関係なく出すタイルに。ほかの選択（地域のクリックなど）はかかる |
| `metrics` | ダッシュボードとは別の指標ファイルを使うとき |
| `malloy` / `sql` | 指標と軸の名前で言えない集計を、Malloy か SQL で書く（[下記](#malloy-と-sql-で書く)） |
| `dataset` / `params` | サーバーの `api/<名前>.sql` の結果を、そのまま出す（[レポート](#データセットを読むタイルquerydataset)）。表（`table`）と自作タイルだけ |

`measures` か `dimensions` か `time` のどれかが要ります（`malloy` か `sql` か `dataset` を書くときは要らない）（[`explore`](#探索explore) は別で、`metrics`・`filters`・`limit`・`period` だけを使い、`query` は書かなくてもよい）。`sort` を書かないときは、`time` があれば時間の順、軸と指標があれば最初の指標の大きい順、軸だけなら軸の順です。`sort` を書いたときも書かないときも、同じ値の行は時間、軸の順に並べるので、どの PC でも同じ順になり、`limit` で残る行も変わりません。

絞り込み（`filters` の要素。クリックでの選択も同じ形）:

```json
{ "field": "region", "in": ["関東", "近畿", null] }
{ "field": "受注日", "between": ["2026-04-01", "2026-10-31"] }
{ "field": "受注日", "between": ["2026-10-01", "2026-11-01"], "unit": "month" }
```

- `field` は軸の名前か、`time` の列名です。
- `in` は値のどれかに一致する行です。`null` は空欄に一致します。
- `between` は「始まり ≦ 値 ＜ 終わり」で、終わりの日は含みません。どちらかを `null` にすると、その側は無制限です。
- `between` の `unit`（`day`・`week`・`month`・`quarter`・`year`・`fiscal_year`）は、その期間の単位です。`previous_period` の比較が、同じ日数ではなく、前の単位の同じ日になります（上の `measures` の比較）。
- タイルの `filters`、期間（`date-range`）、ほかのタイルのクリックでの選択は、すべて重ねてかかります（AND。期間どうしは重なる部分）。選択と期間は、その項目（期間なら `time` の列）を持つ指標ファイルのタイルにだけかかります。期間に関係なく出したいタイル（「いま対応中のすべて」など）は `"period": false` にします（期間だけが外れ、ほかの選択はかかります）。

### Malloy と SQL で書く

構成比や、多段の集計（顧客ごとに受注を数え、その回数ごとに顧客を数える）のような、指標と軸の名前では言えない集計は、`query` に [Malloy](https://www.malloydata.dev/)（MIT）か SQL（DuckDB）で書けます。組み込みタイルが、その結果をいつもどおりに描きます。

```json
{ "id": "region", "type": "barlist", "title": "地域別売上",
  "query": { "malloy": "run: sales -> { group_by: 地域; aggregate: revenue is 金額.sum() }" } }
{ "id": "repeat", "type": "bar", "title": "受注の回数ごとの顧客数",
  "query": { "malloy": "run: sales -> { group_by: 顧客; aggregate: 受注回数 is count(受注番号) } -> { group_by: 受注回数; aggregate: 顧客数 is count() }" } }
{ "id": "share", "type": "table", "title": "商品分類ごとの構成比",
  "query": { "sql": "SELECT 商品分類, SUM(金額) AS revenue, ROUND(100 * SUM(金額) / SUM(SUM(金額)) OVER (), 1) AS \"構成比（%）\" FROM sales GROUP BY ALL ORDER BY 2 DESC" } }
```

- 指標ファイルの名前（`models/sales.metrics.yaml` なら `sales`）が、その `model` の行（明細）です。Malloy では source（`->` の前、`extend` の前、`join_one:` などの後）、SQL では表（`FROM` と `JOIN` の後）として読みます。列の名前や別名（`AS sales`）は、指標ファイルの名前と同じでも読みません。2 つ以上の指標ファイルを読んでもよい。
- 読む行には、期間（`date-range`、時間のクリック）と、ほかのタイルの選択が、その指標ファイルの項目ならかかります（`"period": false` で期間を外せる）。期間で絞ったあとの行なので、前の期間と比べる集計は、指標ファイルの比較の指標（`compare:`）で書きます。`filters` も書けます（`metrics` の指標ファイル、なければ読む 1 つの指標ファイルの軸で）。
- 行の列は `model` の列と、式で書いた軸（`sql:` の軸）をその名前で。`column:` の軸は、その列のまま（`地域`）です。`model` の列と同じ名前の軸（大文字と小文字の違いだけのものも）は、その列の代わりに軸の値が軸の名前で入ります（元の列は読めなくなるので、読みたいときは軸の名前を変えます。`time` の列は置きかえません）。
- 結果の列のうち、指標ファイルの軸の列（`地域`）か軸の名前（`region`）の列は、その軸になります。見出しは軸の `label` で、クリックするとほかのタイルを絞ります。名前を変えた列（`group_by: エリア is 地域`）は、見出しだけがその名前です。Malloy では、`time` の列を月などで切った列（`group_by: 月 is 受注日.month`）も時間の軸になり、クリックでその月を選びます。SQL の日付の列と、Malloy の週（`.week`。Malloy の週は日曜始まりで、DevBI の週は月曜始まり）は、時間の軸にならず、クリックしても絞りません。
- 指標は、Malloy では `aggregate:` の列、SQL では数の列です。指標ファイルの指標と同じ名前（`revenue`）にすると、その `label` と `format`（`¥#,##0`）で出ます。
- `measures`・`dimensions`・`time`・`sort`・`limit` とは一緒に使えません（並べ替えと件数はクエリの中に書く）。`pivot` は、合計の行と列を出しません（集計のしかたをクエリが決めるため）。Malloy の `nest:` は表にならないので使えません。明細の行をそのまま読む `explore` のタイルでも使えません。
- Malloy の `run:` は省けます。Malloy の間違いは、何行目かとともにタイルに出ます（`Malloy: '地' is not defined（2 行目）`）。
- Malloy は、最初に Malloy のタイルを出すときに、別のファイルとして読みます（約 1.8MB、圧縮して約 440KB）。Malloy のタイルのないダッシュボードでは読みません。SQL は読み込むものがありません。
- `devbi-check` も、Malloy と SQL のタイルを実行して確かめます。

## 組み込みタイル

| `type` | 出すもの | クエリの使い方 | `options` | クリック |
| --- | --- | --- | --- | --- |
| `kpi` | 大きな数字 | 最初の指標を大きく、残りの指標をその下に。比較の指標は良し悪しで色が付く | | なし |
| `bar` | 棒グラフ | 横軸は `time`、なければ最初の軸。2 つ目の軸か 2 つ目以降の指標は色分けの系列 | | 棒でその値を選ぶ |
| `line` | 折れ線 | `bar` と同じ | | 点でその値を選ぶ |
| `area` | 積み上げ面グラフ | `bar` と同じ（系列は大きい順に積む） | | その値を選ぶ |
| `barlist` | 横棒のランキング | 最初の軸を最初の指標で | | 行でその値を選ぶ |
| `table` | 表（[spreadsheet-grid](https://github.com/ishibashi0112/datasheet-grid)、読み取り専用） | すべての列（数値の列は見出しも右寄せ）。列の見出しの ⋮（キーボードではセルで Alt+↓、Mac は Option+↓）で並べ替えと列幅の調整。セルを選んで Ctrl+C（Mac は ⌘+C）で、表示どおりの文字でコピーし、Excel に貼れる | | 行のクリック（またはセルで Enter かスペース）で、その行の軸と時間の値を選ぶ。もう一度で解除。Shift・⌘・Ctrl を押したままのクリックは、コピーする範囲を広げるだけ |
| `schedule` | 予定表（担当者 × 日の表。狭い画面では日ごとの一覧） | データセット（`query.dataset`）の 1 行が 1 つの予定（[下記](#予定表schedule)） | `lane`・`start`・`end`・`text`・`color`・`colors`・`details`・`period`・`view`・`actions`・`add` | 予定のクリックで、その行の列を出す（`actions` があれば、その下に「直す」「消す」）。`add` があれば、空いたところのクリックで予定を足す |
| `form` | 入力欄とボタン（[書き戻し](#画面から書き込む表の行のボタンと入力のタイル)の操作を 1 つ実行する） | `query` は `{ "action": "<名前>" }` だけ（`actions/<名前>.sql`）。入力欄はその `-- param:` から | `submit`・`values`・`after` | なし |
| `pivot` | クロス集計 | 1 つの項目を列に、残りの軸を行に、最初の指標をセルに。合計の行と列つき | `columns`: 列にする項目（既定は最後の軸か時間）。`totals: false` で合計を消す | 列見出し・行で選ぶ |
| `explore` | 明細を自由に集計する表とグラフ（[Perspective](https://perspective.finos.org/)） | 指標ファイルの `model` の行をそのまま（集計しない）。`query` は `metrics`・`filters`・`limit`・`period` だけ（[下記](#探索explore)） | `layout`: 開いたときの並べ方 | なし（ほかのタイルの選択と期間で絞られる） |
| `select` | 値の一覧から選ぶ | 最初の軸の値（指標があれば値も表示）。9 件以上で検索欄が出る | `multiple: false` で 1 つだけ選ぶ | チェックで選ぶ |
| `date-range` | 期間の選択 | `query` は書かない。`time` の列が対象 | `default`: 最初の期間（下記）。`metrics`: 指標ファイル | 期間で全タイルを絞る（`query.period` が `false` のタイルを除く） |
| `markdown` | 文章 | `query` は書かない | `text`: 本文（`**太字**`、`*斜体*`、`` `コード` ``、`[リンク](URL)`、`#` 見出し、`-` 箇条書き） | なし |

`date-range` の期間の名前（`options.default` に書く）:

| 名前 | 期間 | 出し方 |
| --- | --- | --- |
| `all` | 全期間 | ボタン |
| `latest_day` | 最新の日 | 一覧 |
| `last_7_days` / `last_30_days` | 直近 7 日 / 直近 30 日 | 一覧 |
| `latest_week` | 最新の週（月曜始まり） | 一覧 |
| `latest_month` / `previous_month` | 最新の月 / 前の月 | ボタン / 一覧 |
| `latest_quarter` / `previous_quarter` | 最新の四半期 / 前の四半期 | 一覧 |
| `last_12_months` | 直近 12 ヶ月 | ボタン |
| `latest_year` / `previous_year` / `year_to_date` | 最新の年 / 前の年 / 今年の累計 | ボタン |
| `latest_fiscal_year` / `previous_fiscal_year` | 最新の年度 / 前の年度（`time` に `fiscal_year_start` があるときだけ） | ボタン |

- 「一覧」の期間は、ボタンの横の「ほかの期間」から選びます。`default` に書いた期間は、一覧の期間でもボタンに出ます。
- 「最新」「直近」は、今日ではなく、データの最終日が基準です。最終日を含む期間は、その日で終わります（10/30 までなら `latest_month` は 10/1〜10/30）。

選択は、選んだタイル以外のすべてのタイルにかかります。選んだタイル自身は絞られず、選んだもの以外が薄くなります。選択は画面上のチップで外せます。

### 探索（`explore`）

指標ファイルの `model` の行（明細）を、見る人が自由に並べて集計するタイルです。中身は [Perspective](https://perspective.finos.org/)（Apache-2.0）で、行にする列・列に分ける列・出す列とその集計（合計、件数、異なり数、平均など）・並べ替え・絞り込みを、タイルの中の設定（左の欄）で変えられます。表のほか、棒・折れ線・散布図・ヒートマップなどのグラフにもできます。

```json
{
  "id": "explore",
  "x": 0, "y": 1, "w": 12, "h": 6,
  "type": "explore",
  "title": "明細",
  "query": { "filters": [{ "field": "region", "in": ["関東"] }] },
  "options": {
    "layout": {
      "group_by": ["商品分類"],
      "columns": ["金額", "数量", "受注番号"],
      "aggregates": { "金額": "sum", "数量": "sum", "受注番号": "distinct count" }
    }
  }
}
```

- 読むのは `model` の列そのままです（指標や軸の名前ではなく、`model` の SQL が出す列。`layout` にもその列名を書きます）。指標の式（`SUM(金額)` など）は使いません。
- 期間（`date-range`）とほかのタイルでの選択で絞ります。絞るのは、その項目（軸か `time` の列）の式で、ほかのタイルと同じです。`"period": false` なら期間では絞りません。タイルの中での絞り込みや並べ替えは、このタイルの中だけで、ほかのタイルは絞りません。タイルの中をクリックしても選択にはなりません。
- 行は新しいほう（`time` の列の大きいほう。同じ日時の行は、すべての列の順）から、`query.limit` 行（既定は 100,000 行）までです。多いときは、タイルの上に「新しいほうから 100,000 行だけを集計しています」と出ます（`time` のない指標ファイルでは、すべての列の順で先頭から）。画面、Excel、`devbi-check` で同じ行になります。期間で絞るか、`limit` を大きくしてください（すべてブラウザで集計するので、多いほど重くなります）。
- 期間や選択が変わると、行を読み直します。タイルの中で変えた並べ方は、そのまま残ります（ページを開き直すと `layout` に戻ります）。
- 暗い色の画面（`data-theme="dark"`、OS の設定）では、Perspective も暗い色になります。
- Perspective は最初の `explore` のタイルを出すときに読みます（JS 約 420KB・CSS 約 110KB と、WebAssembly 約 3.2MB）。`explore` のないダッシュボードでは読みません。WebAssembly の場所は `@devbi/vite` が `virtual:devbi` に入れます（`ProjectInput.perspective`。explore か自作タイルのあるとき）。

`options.layout`（Perspective の設定。どれも省略できる）:

| キー | 中身 |
| --- | --- |
| `group_by` | 行にする列の配列（`["地域", "商品分類"]` で地域ごと、その中を商品分類ごと）。合計の行が付く |
| `split_by` | 列に分ける列の配列 |
| `columns` | 出す列の配列。既定はすべての列 |
| `aggregates` | 列ごとの集計（`{ "金額": "sum" }`）。`sum`・`count`・`distinct count`・`avg`・`mean`・`min`・`max`・`median`・`first`・`last` など。既定は、数は `sum`、文字は `count` |
| `sort` | 並べ替え（`[["金額", "desc"]]`） |
| `filter` | タイルの中だけの絞り込み（`[["地域", "==", "関東"]]`） |
| `plugin` | 見せ方。`Datagrid`（表、既定）・`Y Bar`（縦棒）・`X Bar`（横棒）・`Y Line`（折れ線）・`Y Area`（面）・`X/Y Scatter`（散布図）・`Heatmap`・`Treemap`・`Sunburst` など |
| `settings` | `false` で、開いたときにタイルの中の設定の欄を閉じておく（既定は開いておく） |
| `columns_config` | 列ごとの表示（`{ "金額": { "number_format": { "maximumFractionDigits": 0 } } }`）。数の列は、既定で小数を 2 桁まで、整数は `.00` なしで出す |

Perspective が使えない `layout`（ない列の名前、ない `plugin`）は、タイルに「options.layout の並べ方を使えません（…）」「options.layout の plugin "…" はありません（…のどれかにしてください）」と出ます。GUI エディタで直せば、そのまま新しい並べ方になります。

いまの制限:

- タイルの中で変えた並べ方は保存しません（ページを開き直すと `layout` に戻ります）。残したい並べ方は、Perspective の設定の欄で作り、GUI エディタの「最初の並べ方」に JSON で貼ります（ブラウザの開発者ツールで `document.querySelector("perspective-viewer").save()` の結果）。
- 指標の `format`（`¥#,##0` など）は使いません（`model` の列を読むため）。
- 100,000 行を超えるデータを全部集計するには、`limit` を大きくします。ブラウザのメモリに乗る分だけです。

## ファイル出力

ダッシュボードの見出しの右に「ファイル出力 ▾」のメニューがあります（ビルドしたサイト、開発サーバー、埋め込み、`<Dashboard>` のどれでも）。どれも、いま画面に出ている状態（期間や選択での絞り込み、パラメーターの値）のままを書き出します。サーバーは使わず、ブラウザの中で作ります。

| メニュー | できるもの |
| --- | --- |
| Excel（.xlsx） | データを読むタイルすべてを、タイルごとのシートにしたブック（[Excel](#excel)） |
| 印刷・PDF | 画面のとおりのダッシュボードの印刷。印刷の画面の「PDF に保存」で PDF（[印刷・PDF](#印刷pdf)） |
| CSV（.csv）→ すべてのタイル（.zip） | タイルごとの CSV を 1 つにまとめた ZIP（[CSV](#csv)） |
| CSV（.csv）→ タイルの名前 | そのタイル 1 つの CSV |

メニューは、ボタンを押すか、ボタンで ↓（最後の項目から: ↑）を押すと開きます。↑↓・Home・End で選び、Enter で書き出し、Esc・Tab・メニューの外を押すと閉じます。CSV のタイルの一覧は、データを読むタイル（Excel でシートになるもの）だけで、ダッシュボードの並び順です（タイルが 1 つなら「すべてのタイル」はありません）。

### Excel

メニューの「Excel（.xlsx）」。ブラウザのダウンロードで `<ダッシュボードのタイトル>_<年月日>-<時分>.xlsx`（例: `売上ダッシュボード_20261108-1023.xlsx`）を保存します。

- 最初のシート「概要」: タイトル、説明、書き出した日時、データの時点（[スナップショット](#毎朝のスナップショット)を読むとき）、いまの絞り込み、タイルの一覧（名前を押すとそのシートへ。行数、メモ）
- データを読むタイル 1 つにつき 1 シート。ダッシュボードの並び順で、シートの名前はタイルの `title`（なければ `id`。Excel で使えない `[]:*?/\` は空白にし、31 文字まで、同じ名前には `(2)` を付ける）。1 行目にタイトル、2 行目にそのタイルにかかった絞り込み（`query.filters` と、ほかのタイルでの選択）、4 行目から表。表の見出しは固定され、オートフィルタが付きます
- 行は画面と同じです。ほかのタイルでの選択で絞り、選んだタイル自身は絞りません。`limit` もそのままです。表（`table`）の列のメニューでの並べ替えや絞り込みは入りません（クエリの `order` の順です）
- 数字は数値のままで、指標の `format` を Excel の表示形式にして付けます（`¥#,##0` → `"¥"#,##0`、`0.0%`・`#,##0"円"`・`正;負;ゼロ` はそのまま。色や条件の `[Red]`・`[>100]` は落とします）。`compact`（万・億）は Excel にないので `#,##0` です。`format` のない指標は `#,##0`（小数は `#,##0.0#`）
- 日付は日付のままで、時間の粒度の表示形式です（月は `2026年4月`、年は `2026年`、年度は `2026年度`、週は `2026/4/6週`、日は `2026/4/1`）。四半期は Excel に表示形式がないので、`2026年Q2` の文字です。真偽（はい・いいえ）も文字です。指標でない 16 桁以上の整数（コードや ID）は、Excel が 15 桁までしか持たないので文字で書きます
- `pivot` は画面と同じクロス集計で、合計の行と列が付きます（行の項目がないときは、1 行だけなので合計の行は付けません）。「概要」の行数は、クロス集計の行の数です
- `explore` は、読んでいる明細の行（期間とほかのタイルの選択で絞ったもの。`limit` まで）を書きます。Excel のピボットテーブルで集計し直すためのものです。タイルの中で並べた表は入りません（その表は、タイルの中の上にある「書き出し」のボタンで、CSV などで保存できます）。日付は日付、数は数値のままです（表示形式は整数が `#,##0`、小数が `#,##0.0#`。15 桁を超える整数のコードは文字）
- 自作タイル（JSX）は、`query` を export しているものだけ、その結果の表を書きます。自分でデータを読むタイルは、「概要」のメモに「書き出せません」と書いて飛ばします。`markdown` と `date-range` はシートを作りません
- エラーになったタイルは、「概要」のメモにエラーを書き、ほかのタイルは書き出します。1 シートは Excel の上限（1,048,576 行）までです。列の上限（16,384 列）を超える `pivot`（列の項目の値が多すぎるもの）は、メモに書いて飛ばします
- 大きな表は時間がかかります（12 列 10 万行で数秒）。書き出しているあいだ、メニューのボタンは「書き出し中…」です

### CSV

1 つのタイルは `<ダッシュボードのタイトル>_<タイルの名前>_<年月日>-<時分>.csv`（例: `売上ダッシュボード_月別売上_20261123-2033.csv`）、すべてのタイルは `<ダッシュボードのタイトル>_<年月日>-<時分>.zip` で、ZIP の中は `<タイルの名前>.csv` です（タイルの名前は `title`、なければ `id`。ファイル名に使えない `\ / : * ? " < > |` は `_` にし、同じ名前には ` (2)` を付けます。長いタイトルは、ファイル名が 255 バイトに収まるように切ります）。メニューでは、同じ `title` のタイルは `売上（kpi-a）` のように `id` を添えます。

- ほかのプログラムやデータベースに読ませるためのものです。値は表示形式を付けず、そのままです: 数は `2622450`・`0.1297`（`¥#,##0` や `0.0%` の書式は付けない。小数は有効数字 15 桁まで）、日付は `2026-04-01`、真偽は `true`・`false`、空は空欄。時刻のある列は、列ごとにそろえて `2026-04-01 09:30:00`（ミリ秒のある列は `2026-04-01 09:30:00.250`）。時間の粒度でまとめた列（月・四半期・年度など）は、その期間の最初の日です（`2026年4月` は `2026-04-01`、`2026年Q2` は `2026-04-01`）
- 整数は 9,007,199,254,740,991（2^53−1、16 桁）までそのままです。それより大きい整数（19 桁の ID など）は、画面と同じく丸まります（DevBI がブラウザの数で持つため）。そういう ID は、SQL で文字の列にしてください（`CAST(id AS VARCHAR)`）
- 1 行目は列の見出し（指標と軸の `label`）で、2 行目からデータです。タイトルや絞り込みのメモの行はありません
- 文字は UTF-8（BOM 付き。Excel で開いても文字化けしない）、改行は CRLF、区切りは `,` です。`,`・`"`・改行・前後の空白のある値は `"…"` で囲みます。`=`・`+`・`-`・`@`（とタブ・CR）で始まる文字の値と見出しは、表計算ソフトで式として動かないよう、先頭に `'` を付けます（`-12.5` のような数の形のものは付けません）
- 行と列は Excel のシートと同じです（ほかのタイルでの選択で絞り、選んだタイル自身は絞らない。`limit` もそのまま）。違うのは次のところです
  - `pivot` はクロス集計にせず、クエリの結果の行のまま（`地域,受注日,売上` の縦の形）です。合計の行と列もありません
  - レポートの表（`query.dataset`）は、画面のとおりの列と行（見る人の並べ替えと絞り込み）で、合計の行はありません
  - Excel の行数の上限はありません（`explore` は `limit` まで）
- 「すべてのタイル」で書き出せなかったタイル（エラーになったもの、自分でデータを読む自作タイル）は、ZIP の中の `書き出せなかったタイル.txt` に名前とわけを書き、ほかのタイルは書き出します。メニューのタイルの一覧には、書き出せるタイルだけが出ます
- Shift_JIS では書きません。Shift_JIS しか読めないシステムに入れるときは、Excel で開いて「CSV（コンマ区切り）」で保存し直してください

### 印刷・PDF

メニューの「印刷・PDF」。ブラウザの印刷の画面を開きます。送り先を「PDF に保存」（Safari は「PDF として保存」）にすると PDF になります。PDF の名前は `<タイトル>_<年月日>` です。

- 画面のとおりのダッシュボードを、見えない枠（iframe）に写して印刷します。埋め込んだダッシュボードでも、まわりのページは印刷しません。画面はそのままです
- 写すのは、ダッシュボード（`.devbi-root`）と、埋め込みならそれを置いた要素の `data-devbi…` 属性、それにページのスタイルすべて（`<style>`・`<link>`、CSS-in-JS が足したものも）です。ページの CSS の `:not([data-devbi] *)` は写しでも効きます。外側の要素に付けた指定（`#report-area .devbi-root { … }`、`html.dark .devbi-root { … }`）は写しに届かないので、色を変えるときは `.devbi-root` か `[data-devbi]` に書いてください
- 用紙は横向きです。画面の幅のまま並べて、紙の幅（A4 の横）に収まるように縮めます。ダークモードでも、白地の明るい色で印刷します。プロジェクトで変えた色（`.devbi-root { --devbi-accent: … }`）はそのままです
- 印刷するのは、ボタン（「ファイル出力」も）・チップの ×・「すべて解除」・一覧へのリンクを除いたものです。見出しの右に、印刷した時刻（「2026/11/8 10:23 の表示」）が付きます
- タイルがページの境目で切れないように、どのタイルもまたがない行の区切りで改ページします（1 ページより高いタイルの並びは途中で切れます）。幅が 720px より狭くタイルが 1 列のときは、どのタイルの間でも改ページします
- 読み込み中のタイルがあれば、読み終わるのを待ちます（20 秒まで）
- 表（`table`）とスクロールする一覧は、画面に見えている行だけです（スクロールした位置のまま）。全部の行は Excel で
- `explore` は、タイルの中でいま並べている表を、タイルに入るだけの行で印刷します（グラフにしているときも表で。Perspective の描いたものは写せないため）
- ブラウザのメニューの「印刷」（Ctrl+P・⌘+P）でも、白地の明るい色で、ボタンなしで印刷します。ただしページ全体を印刷し、グラフは画面の大きさのままです

### メニューを出さない・一部だけにする

`exports` に `false` でメニューを出さず、種類の配列でそれだけを出します。種類は `xlsx`（Excel）、`pdf`（印刷・PDF）、`csv`（CSV）です。

| 書くところ | 出さない | Excel と PDF だけ（CSV を出さない） |
| --- | --- | --- |
| `<Dashboard>`・`<DevbiApp>` | `exports={false}` | `exports={["xlsx", "pdf"]}` |
| `mountDashboard(要素, project, { … })`・`devbi-embed.js` の `mount(…, { … })` | `exports: false` | `exports: ["xlsx", "pdf"]` |
| 埋め込みの属性 | `data-devbi-exports="false"` | `data-devbi-exports="xlsx,pdf"` |

属性に知らない種類（`excel` など）を書くと、その種類は出さず、ブラウザのコンソールにエラーを出します。メニューを出さないのは、見せ方の設定です。権限ではありません（画面に出ている数字は写せます）。人によって見てはいけない行があるなら、SQL の側で絞る仕組みが要ります（[行レベル制御の設計](design/row-level-security.md)）。

## 自作タイル（JSX）

`dashboards/` の中に `.tsx` か `.jsx` を置き、dash.json の `component` で指します。GUI エディタの「[コードにする](#コードにする)」で、組み込みのタイルから同じ見た目のファイルを書き出して始めることもできます。

```tsx
import { defineQuery, type RowOf, type TileProps } from "devbi";

// 欲しいデータを宣言する（SQL は書かない）。dash.json の "query" が優先
export const query = defineQuery({ measures: ["revenue", "orders"], dimensions: ["customer"], limit: 10 });

export default function TopCustomers({ rows, format, select, selection }: TileProps<RowOf<typeof query>>) {
  return (
    <ol>
      {rows.map((r) => (
        <li key={String(r.customer)}>
          <button onClick={() => select({ field: "customer", in: [r.customer ?? null] })}>
            {format(r.customer, "customer")} {format(r.revenue, "revenue")}
          </button>
        </li>
      ))}
    </ol>
  );
}
```

- `defineQuery({...})` は、指標と軸の名前を `models/*.metrics.yaml` と照らし合わせます（[`pnpm gen`](#エディタでの補完と型pnpm-gen) のあと）。`"revenu"` と書くと、エディタに「`"revenue"` ではありませんか」と出ます。候補はすべての指標ファイルの名前をまとめたものなので、`metrics` で選んだファイルにない名前は、読み込み時にタイルのエラーになります。
- `RowOf<typeof query>` で `rows` の列に型が付きます（指標は `number | null`、軸は値、`time` を書いたときの時間の列は `Date | null`）。`r.` と打つと列の名前が補完されます。
- データセットを読むクエリ（`defineQuery({ dataset: "order_lines" })`）では、`RowOf<typeof query>` はデータベースが答えた列の型です（[データセットの行の型](#データセットの行の型)）。データセットの名前と `params` の名前も `api/` の SQL と照らし合わせます。
- `import type { Query } from "devbi"` で `export const query: Query = {...}` と書いてもかまいません。その場合、名前は読み込み時にだけ検証されます。
- データベースに書くときは、`@devbi/react` の `useDevbiAction("<名前>")` で `actions/<名前>.sql` を実行します（`const { run, running, error } = useDevbiAction("visit_result")`、`await run({ id: r.id, version: r.version, result: "受注見込み" })`。[画面から書き込む](#画面から書き込む表の行のボタンと入力のタイル)）。`query` に `action` は書けません。

### `TileProps`

組み込みタイルも同じものを受け取ります。`TileProps<行の型>` で `rows` の型を指定できます（既定は `Row`）。

| プロパティ | 型 | 中身 |
| --- | --- | --- |
| `rows` | `Row[]` | 集計済みの行。ほかのタイルの選択がかかった結果。キーは指標・軸・時間の名前 |
| `fields` | `FieldInfo[]` | 列の情報（`name`、`label`、`kind`: `dimension` / `time` / `measure`、`format`、`grain`、比較の指標なら `compare`、`better: lower` の指標なら `better`） |
| `query` | `Query` | 実際に使ったクエリ |
| `selection` | `Filter[]` | このタイルが選んでいるもの（強調表示に使う） |
| `filters` | `Filter[]` | ほかのタイルから `rows` にかかっている絞り込み |
| `select` | `(f: Filter \| Filter[] \| null) => void` | このタイルの選択を決める。ほかのタイルが絞られる。`null` で解除 |
| `format` | `(value, field) => string` | 値を書式どおりの文字にする（指標の書式、時間の粒度） |
| `label` | `(field) => string` | 列の表示名 |
| `loading` | `boolean` | 集計中 |
| `error` | `Error \| null` | 集計のエラー |
| `tile` | `TileSpec` | dash.json に書いたタイル（`options` など） |

値の型（`Row` の値）: 文字、数値、真偽、`null`、`Date`（日付は UTC の 0 時）。

自作タイルで使える関数（`@devbi/react` から import）:

- `useDevbiQuery(query, { tileId?, crossfilter? })` … 追加の集計。`tileId` を渡すと、そのタイル自身の選択を除いた絞り込みがかかります。`crossfilter: false` で絞り込みなし（`query` の `period: false` なら、期間だけを外す）。戻り値は `{ rows, fields, filters, loading, error }`。
- `useTileSize()` … タイルの中身の幅と高さ（px）。
- `useTimeExtent(metrics?)` … データの最初と最後の日付。

タイルの中でエラーが起きても、そのタイルにエラーが出るだけで、ほかのタイルは動き続けます。

## エディタでの補完と型（pnpm gen）

`pnpm gen`（中身は `@devbi/vite` の `devbi-gen`）が `models/*.metrics.yaml`・`api/*.sql`・`actions/*.sql` を読んで、`.devbi/` に次のファイルを書きます。`@devbi/vite` も、開発サーバーとビルドの開始時と、metrics.yaml と `api/`・`actions/` の SQL を保存したときに同じものを書き直します。

| ファイル | 使い道 |
| --- | --- |
| `.devbi/dash.schema.json` | dash.json の JSON Schema。タイルの種類（説明つき）、種類ごとの `options`、`query` の指標・軸・時間の名前、データセットの名前、[書き戻し](#データベースに書き込む書き戻し)の操作の名前（入力のタイルの `query.action`、行のボタンと予定表の `options.add` の `action`）を補完し、間違いに波線を出す |
| `.devbi/metrics.schema.json` | metrics.yaml の JSON Schema。キーの補完と説明、`compare` / `as` / `running` などの値の候補 |
| `.devbi/env.d.ts` | TypeScript 用の名前の一覧と、データセットの行の型（[`defineQuery` と `RowOf`](#自作タイルjsx) が使う）、操作のパラメーターの型（`useDevbiAction` が使う） |
| `.devbi/columns.json` | データセット（`api/*.sql`）の結果の列（名前・型・NULL になりうるか）を、データベースに最後に聞いたときのまま覚えておくもの。`env.d.ts` の行の型のもと。データセットがあって、データベースに聞いたときだけ書く。**これだけは git に入れます**（下） |

使うための設定（`pnpm try-xlsx` が作る下書きには最初から入っていて、`.devbi/` も作り直します）:

| ファイル | 書くこと |
| --- | --- |
| dash.json | 先頭に `"$schema": "../.devbi/dash.schema.json"`。VS Code はこれだけで補完が効く |
| metrics.yaml | 1 行目に `# yaml-language-server: $schema=../.devbi/metrics.schema.json`。VS Code は拡張機能「YAML」（`redhat.vscode-yaml`）が要る。このリポジトリか examples/sales を開くとおすすめに出る |
| tsconfig.json | `"include"` に `".devbi/*.d.ts"` を足す。`".devbi"` だけだと、点で始まるフォルダは読まれない。`".devbi/env.d.ts"` とファイル名で書くと、エディタを開いたあとにできたファイルに気づかない |

- 名前の候補は、すべての指標ファイルの分をまとめたものです。そのタイルの指標ファイルにある名前かどうかは、読み込み時に検証します。
- `.devbi/` は git に入れません（手元で試す `local_*` の名前が入るため）。clone した直後は `pnpm gen` か `pnpm example:dev` で作られます。ただし `.devbi/columns.json` は git に入れます。データベースにつながらない CI やほかの人の手元でも、同じ行の型になるようにです（`.gitignore` は `.devbi/*` と `!.devbi/columns.json`。`create-devbi` で作ったプロジェクトは最初からそうなっています）。データベースの列が変わると、このファイルの差分に出ます。
- 読めない metrics.yaml があると、エラーを出して、その分の名前を入れずに書きます。開発サーバーで書きかけのときは、そのファイルの最後に読めた名前を残します。
- 名前の入っていない共通の JSON Schema は、パッケージの `devbi/schema/dash.schema.json` と `devbi/schema/metrics.schema.json` にもあります。

### データセットの行の型

`pnpm gen` は、`api/*.sql` のデータセットごとに、接続先のデータベースに結果の列を聞きます。行は読みません（SQL Server は `sp_describe_first_result_set`、PostgreSQL は `LIMIT 0` に包んで読み取り専用で実行、Oracle・MySQL・SQLite は準備（prepare）だけ）。パラメーターは型の見本の値（日付なら `2000-01-01`）か `NULL` で聞きます。接続先は [`devbi-check`](#ファイルを確かめるdevbi-check) と同じく、環境変数とプロジェクトの `.env`・`.env.local` の `DEVBI_DB…` です。

```ts
// .devbi/env.d.ts（抜き出し）
interface DatasetRegistry {
  "order_lines": {
    params: "from" | "to" | "regions" | "customer";
    row: {
      "受注日": Date | null;
      "顧客": string | null;
      "数量": number | null;
      "金額": import("devbi").Scalar;
    };
  };
}
```

- 列の型は、ブラウザに来る値の型です。文字は `string`、整数と小数は `number`、真偽は `boolean`、日付と日時は `Date`。データベースが「NULL にならない」と答えた列（SQL Server・Oracle の `NOT NULL` の列、MySQL の日付と日時でない `NOT NULL` の列）のほかは `| null` が付きます（MySQL の `NOT NULL` の日付にも、0000-00-00 が入っていると `null` が来るため）。
- 値を見るまで型が決まらない列は `Scalar`（どの値でも）です。SQLite の計算した列（`SUM(…)` など）と、SQLite で `DATE`・`DATETIME`・`BOOLEAN` と宣言した列（SQLite は日付を文字で持つので、すべての値が `2026-04-01` の形のときだけ日付として来ます）がそうです。
- パラメーターの名前（`params`）は、データベースに聞かずに SQL ファイルから入ります。読めない SQL ファイルのあいだは、どの名前でも通します。
- データベースが答えないとき（接続先がない、つなげない、20 秒たっても答えない、SQL が間違っている）は、前に聞いた列（`.devbi/columns.json`）のままにして、「データセットの列を聞けませんでした」と、どれがなぜかを出します（終了コードは 0）。一度も聞けていないデータセットの行は、列の名前を決めない `Row` です。データセットは 1 つずつ聞き、つながらなかった接続先（`DEVBI_DB…`）のほかのデータセットには聞きに行きません。
- 20 秒は、データベースに止めさせる時間の上限です（表の作りを変えている途中で、そのロックを待つときなど。PostgreSQL は `statement_timeout`、SQL Server は取り消し、Oracle は `callTimeout`、MySQL は接続を閉じる）。PostgreSQL は、つなぐのにも 15 秒の上限があります（ページの読み込みも同じ）。
- 開発サーバーは、起動したときにすべてのデータセットに、`api/` の SQL を保存したときには中身が変わったデータセットに、裏で聞き直します（ページは待たせません）。ビルドと `vite preview` は聞かず、前に聞いた列を使います。データベースの表の列を変えたとき（SQL はそのまま）は、`pnpm gen` か開発サーバーの起動し直しで型が変わります。

`devbi-gen [--dir <フォルダ>] [--check] [--no-db]`:

| オプション | 中身 |
| --- | --- |
| `--dir` | `models/` か `api/` のあるフォルダ。既定は今のフォルダ |
| `--check` | 何も書かずに、古いファイルがあれば一覧を出して終了コード 1。データベースにも聞く（`--no-db` を付けなければ） |
| `--no-db` | データセットの列をデータベースに聞かない（前に聞いた列のまま） |

読めない metrics.yaml があったときも終了コード 1 です。フォルダに `models/` も `api/` もないときは、何も書かずに終了コード 2 です。

### 操作のパラメーターの型

`actions/*.sql`（[書き戻し](#データベースに書き込む書き戻し)）の `-- param:` から、操作ごとのパラメーターの型を書きます。自作タイルの `useDevbiAction("<名前>")` は、名前が `actions/` にあるものか、`run(値)` の値がパラメーターの型に合うかを、エディタと `tsc` で確かめます。

```ts
// .devbi/env.d.ts（抜き出し）
interface ActionRegistry {
  "schedule_edit": {
    params: {
      "id": number;
      "version": number;
      "starts_at": string;
      "note"?: string | null;
    };
  };
}
```

- 値の型は `run` が送る形です。`text` は `string`、`integer` と `number` は `number`、`boolean` は `boolean`。`date` と `datetime` は `string`（`"2026-12-08"`、`"2026-12-08 09:00"`。`Date` ではありません）。`integer[]` のような複数の値は配列です。
- `optional` のパラメーターは、書かなくてもよく、`null` も入れられます（`"note"?: string | null`）。`hidden` は型に関係しません（自作タイルは、入力欄を出すかを自分で決めるため）。
- データベースには聞きません（接続先がなくても書けます）。SQL は、書き込み用の接続先（`DEVBI_WRITE_DB…`）のデータベースの書き方で、なければ読み取りの接続先（`DEVBI_DB…`）の書き方で読みます（PostgreSQL の `$$…$$` など）。読めない SQL ファイルのあいだは、どの値でも通します（`Record<string, unknown>`）。
- `pnpm gen` を流す前と、`actions/` のないプロジェクトでは、名前も値も何でも通します。

## ファイルを確かめる（devbi-check）

`pnpm check`（中身は `@devbi/vite` の `devbi-check`）が、ブラウザを開かずに、ダッシュボードが表示できるかを確かめます。metrics.yaml や dash.json を書いたら（人でも AI でも）流し、出たものを直して、もう一度流します。

確かめること:

1. 開発サーバーが読むときと同じ検証。metrics.yaml・dash.json の書き方、`model` が読むデータのファイルと `api/` の SQL があるか、自作タイルのファイルがあるか。`api/*.sql` は、どのダッシュボードも使っていないものも読み、読めないもの（SELECT か WITH の文でない、`-- roles:`・`-- access:` の書き間違いなど）はその SQL ファイルのエラーにします（`devbi-serve` が `api/schema` でエラーを返すもの）。[データセットのタイル](#データセットを読むタイルquerydataset)の `api/` の SQL があって読めるか、`query.params` の名前、パラメーターの欄にまとめられるか（型の違い、候補の輪など）。[予定表](#予定表schedule)の `options` の書き方と、`period` のパラメーター（欄にあるか、`date` か、既定値があるか）
2. 指標ファイルごとに、`model` の SQL をデータに流す（行数を出し、0 行なら注意）。`time` の列（日付か日時になっているか）、軸を一つずつ、指標を一つずつ流す（`compare` と `running` の指標は `time: month` でも）
3. タイルごとに、`query` を SQL にしてデータに流す（行数を出し、0 行なら注意）。`date-range` に最初の期間（`options.default`）があれば、画面を開いたときと同じく、その `time` の列を持つ指標ファイルのタイルをその期間で流す（比較の指標にも値が出る）。`"period": false` のタイルは期間なしで流す。画面が使わない `default`（ない期間の名前や、`fiscal_year_start` のない指標ファイルでの年度）は注意。タイルの種類が要る形か（kpi には指標、bar・line・area には指標と時間か軸、barlist には軸と指標、select には軸、pivot には指標と `options.columns` の列）。自作タイルは、画面と同じく dash.json の `query`、なければファイルの `export const query`（Vite で読む）を流す。`explore` は明細の行を読む SQL を流し、行数を出す（`limit` を超えるときと、`query` に使わないキー（`measures` など）があるときは注意。`--values` では最初の行を `model` の列のまま出す）
4. [書き戻し](#データベースに書き込む書き戻し)の `actions/*.sql` を、サーバーと同じに読む（書ける文か、`-- roles:`、型のないパラメーター、`-- expect:` など。どのダッシュボードも使っていないものも）。`values=` のデータセットがあるか、書き込み用の接続先が読み取りと同じでないか、接続先があれば、そのデータベースに文を読ませて（実行はしない）、表・列・ストアドプロシージャがあるか。dash.json が使う操作（入力のタイルの `query.action` と `options.values`、表と予定表の `options.actions`、予定表の `options.add`）があって、パラメーターに合うか

SQL を流すのは、ブラウザと同じ DuckDB-wasm（Node で動かす）です。xlsx は画面と同じく DevBI が読み、`read_api` は `api/` の SQL を接続先で流します（`devbi-serve` と同じく、環境変数とプロジェクトの `.env`・`.env.local` の `DEVBI_DB…`。Vite の `.env.[mode]` は読みません）。ブラウザと同じく、データのファイルは `read_csv('data/…')` のように `read_` の関数に書いたものだけを読みます（`FROM 'data/x.csv'` はエラー）。

```
$ pnpm check
models/sales.metrics.yaml: 6,044 行、指標 7・軸 4
dashboards/sales.dash.json: タイル 14（クエリを実行 9、date-range の最初の期間: 受注日 2026年度（2026-04-01〜2026-10-30））
  kpi-revenue 1 行、kpi-avg 1 行、monthly 7 行、region 0 行、vs-last-year 7 行、…
  kpi-qty・products: quantity のエラーのため確かめていません

✗ models/sales.metrics.yaml: 指標 quantity: Binder Error: Referenced column "数" not found in FROM clause!
    Candidate bindings: "数量", "商品", "地域"
✗ dashboards/sales.dash.json: タイル kpi-orders（受注件数）: 指標 orderz は sales にありません（sales の指標: revenue・orders・quantity・…）
⚠ dashboards/sales.dash.json: タイル region（地域別売上）: 結果が 0 行です（date-range の最初の期間 受注日 2026年度（2026-04-01〜2026-10-30） で。query.filters や指標の式を確かめてください）

エラー 2 件、注意 1 件
```

- ✗（エラー）は、そのままだと画面でエラーになるもの。⚠（注意）は、表示はできるが見直したいものと、確かめられなかったもの
- 一つの間違いは一つのエラーにします。エラーのある指標を使う指標（`revenue / orders` や `of: revenue`）、エラーのある time の列を使う比較・累計の指標、それらを使うタイルは、「… のエラーのため確かめていません」とだけ出します。`model` が 0 行のときの注意も、指標ファイルに 1 つだけです
- DuckDB のエラー（`Binder Error` など）は DuckDB の英語のままです。`Candidate bindings` は、近い名前の列の候補です
- 期間は `date-range` の最初の期間だけです（`default` がない・`all` なら全期間）。ほかの期間を選んだときの数字と、ほかのタイルのクリックでの絞り込みは確かめません
- データセットのタイル（`query.dataset`）は、パラメーターの値でデータベースから読むので、流しません（行数の代わりに「データセット … を読むタイル」と出します）。`api/` と `dashboards/` があれば、`models/` のないプロジェクトでも動きます
- データベースにつながるときは、データセットの結果の列をデータベースに聞いて（[`pnpm gen`](#データセットの行の型) と同じく、行は読みません）、表の `options.columns`・`options.groupBy`・`options.click` と列の `open` の列の名前、予定表の `options` の列の名前（エラーはタイルに）と、SQL の `-- key:` の列の名前（エラーは SQL ファイルに 1 回）を確かめます。タイルの行は「列 6 個の名前はデータベースに聞いて確かめました。」のようになります。つながらないとき（接続先がない、つなげない、20 秒たっても答えない）は名前を確かめず、「データベースにつながらないため、列の名前は確かめていません。」と出します（同じ接続先のほかのデータセットには、もう聞きに行きません）。SQL が間違っていてデータベースが答えないときは、その SQL ファイルに注意を 1 回出します
- 書き戻しの操作は、1 つずつ「actions/schedule_edit.sql: 役割 予定の入力。DEVBI_WRITE_DB のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）」のように出します。書き込み用の接続先（`DEVBI_WRITE_DB…`）がないときは、データベースでは確かめず、そう出すだけです（エラーでも注意でもありません。読むだけのサーバーでは、その接続先を置かないため）。そのときの SQL は、読み取りの接続先（`DEVBI_DB…`）のデータベースの書き方で読みます。つなげないときは注意を 1 回出し、同じ接続先のほかの操作にはつなぎに行きません。
- データベースに文を読ませるのは、ページの書き込みと同じ接続です（SQLite は文の準備、PostgreSQL は読み取り専用のトランザクションの中で `PREPARE`、SQL Server は `sp_describe_first_result_set`、Oracle と MySQL・MariaDB は準備）。パラメーターには型の見本の値（`integer` なら 1、`date` なら `2000-01-01`）を渡します。何も書かず、トリガーも動きません。PostgreSQL の `CALL` は実行せずには読めないので、データベースでは確かめません（そう出します）。MariaDB と Oracle は、`CALL` のストアドプロシージャがなくても通ります。SQL Server の `EXEC` は、ストアドプロシージャがあるかだけを確かめます（パラメーターの名前と中の文は見ません。一時表や `sp_executesql` を使うものも通します）。権限が足りないことは、ここではわからないことがあります（PostgreSQL などは、実行するときに権限を見るため。置いたあとの確かめは [deploying.md](deploying.md#書き込みを置いたあとに確かめる)）。
- 読み取りと書き込みの接続先が同じ URL のとき（`DEVBI_WRITE_DB` と `DEVBI_DB`、`DEVBI_WRITE_DB_<名前>` と `DEVBI_DB_<名前>`）は注意です（接続先ごとに 1 回）。書き込みには、書く表の権限だけを持つデータベースのユーザーを分けます（[deploying.md の「書き込み用のデータベースのユーザー」](deploying.md#書き込み用のデータベースのユーザー)）。SQLite は、同じファイルでも注意しません（読み取りは読み取り専用で開くため）。
- 確かめないもの: 接続先がないときの `read_api`（注意）、URL のデータ、DuckDB の拡張（Parquet、JSON、`current_date` の icu など）をインターネットから取ってこられないときのその SQL（注意）、Node で読み込めない自作タイル（`window` を読むなど。プロジェクトの vite.config も使わないので、そこでの設定が要るものも。注意）、自作タイルが `query` の外で読むデータ、見た目（色・幅・高さ）

`--values` を付けると、タイルごとに、結果の最初の行を画面と同じ書式で出します。作ったダッシュボードの数字を、人が知っている数字や `devbi-inspect --sql` で別に数えた数字と比べるときに使います。

```
$ pnpm check -- --values 2
dashboards/sales.dash.json: タイル 14（クエリを実行 12、date-range の最初の期間: 受注日 2026年度（2026-04-01〜2026-10-30））
  kpi-revenue: 売上 ¥48,052,590、売上 前年 ¥48,138,860、売上 前年比 99.8%
  monthly 7 行:
    受注日 2026年4月、売上 ¥7,329,090
    受注日 2026年5月、売上 ¥7,855,210 …
```

### 行レベル制御のプロジェクトを確かめる

[行レベルのモード](#行レベルのモード絞り忘れを止める)のプロジェクトでは、データを読むのにログインした人が要ります。`devbi-check` は、`vite.config.ts` の [`devUsers`](#開発サーバーでこの人として見るdevusers) に書いた人ごとに、その人としてデータを流します（`--as suzuki` なら、その人だけ）。

```
$ pnpm exec devbi-check --dir e2e/rls --config e2e/rls.vite.config.ts
行レベルのモードです（access/ フォルダがあるため）。データを yamada・suzuki・sato として流しました
models/my_sales.metrics.yaml（yamada として）: 2,322 行、指標 2・軸 2
models/my_sales.metrics.yaml（suzuki として）: 1,325 行、指標 2・軸 2
models/my_sales.metrics.yaml（sato として）: 確かめていません（sato は API の orders を読めません: 利用者 sato に属性 region がありません（api/orders.sql の :user.region））
dashboards/my-sales.dash.json（yamada として）: タイル 3（クエリを実行 2）
  kpi-revenue 1 行、region 1 行
…

⚠ models/my_sales.metrics.yaml: sato として: 確かめていません: sato は API の orders を読めません: 利用者 sato に属性 region がありません（api/orders.sql の :user.region）

エラー 0 件、注意 1 件
```

- 最初の行に、行レベルのモードになったわけと、だれとして流したかを出します。人ごとに結果が違うので、指標ファイルとダッシュボードの行は人ごとに出します（`date-range` の最初の期間も、その人の行の最終日から数えるので人ごと）。エラーと注意は、一部の人だけのものに「sato として: 」を付けます（全員に出たものは 1 回）
- `devUsers` は、今のフォルダかプロジェクトのフォルダの `vite.config.*` の `devbi()` のうち、`--dir` のフォルダを指すもの（`devbi({ dir })` を Vite の root から）から読みます。ほかの名前や場所の設定ファイルは `--config` で指します。`devUsers` がないときはデータを読まず、指標ファイルとタイルは「確かめていません」（注意）です。ファイルの検査（下）はします
- その人が読めない SQL（`:user.region` の属性がない、`-- roles:` にない役割）は、その人の「確かめていません」の注意です。画面では、その人に 403 が出ます
- 行レベルのモードでの検査（データベースは使いません）:
  - だれにどの行を見せるかが書いていない `api/*.sql`（`:user.` も `-- access: all` もない）と、`:user` だけの名前はエラーです
  - `:user_id`・`:login`・`:社員番号` のような、ログインした人の値らしい名前のふつうのパラメーターは注意です。ブラウザが値を変えられるので、`:user.id` か `:user.<属性>` を使います
  - `model` が `read_api` の外のファイル（`read_xlsx('data/…')` など）を読むときは注意です。だれが開いても同じ行が届きます（マスタなら問題ありません）
  - `snapshots/` と `dist/snapshots/` に、今は作らないスナップショットのファイル（人で絞るようになった SQL の全員の行、`-- snapshot:` を消した SQL のものなど）があればエラーです（行レベルのモードでなければ注意）。`devbi-serve` か `devbi-snapshot` を動かすと消えます。IIS などに写したものは、写し先からも消します
- 二人以上として読めたときは、`:user.` を使う SQL（パラメーターのないもの）、`model` の `read_api`、ダッシュボードの最初の画面のデータセットを、人ごとに流して比べます。その人の値をくり返すだけの列（`SELECT :user.region AS 地域, …`）を除いて、全員に同じ行を返したら、その SQL に注意を出します（`:user.` を書いたのに `WHERE` で絞っていないなど。属性の値が同じ人どうしや、絞っても同じ行になるときは問題ありません。全員 0 行のときは比べません）
- `--url https://intra.example.com/devbi/` を付けると、置いた先の `api/schema` に、ログインせずに聞いて、API が行レベル制御を知っているか（`"access": 1`）を確かめます。DevBI の `401`（`{ "error": "ログインしていません", "access": 1 }`）なら、行レベルのモードで動いています。行レベルのモードのプロジェクトで、ログインしていない人に SQL の一覧を返したら、置いた先は行レベルのモードで動いていない（新しい `api/*.sql` を置いていない、ホストがログインした人を渡していない、など）ので、エラーです。知らない古い API（アプリにコピーしたままの C# など）は、行レベルのモードならエラー、そうでなければ注意です。DevBI の答えでないとき（サイトのログインの画面や、ほかのログインの `401` が返るなど）、つながらないとき（20 秒まで待ちます）は注意です。サイトのログインが要る場所は、`devbi-check` からは聞けません

`devbi-check [--dir <フォルダ>] [--values [行数]] [--as <devUsers の名前>] [--config <vite.config.ts>] [--url <置いた場所>] [--json]`:

| オプション | 中身 |
| --- | --- |
| `--dir` | `models/` のあるフォルダ。既定は今のフォルダ |
| `--values` | タイルごとに結果の最初の行を、画面と同じ書式で出す。既定は 5 行（`--values 1` で 1 行） |
| `--as` | `devUsers` のこの人としてだけデータを読む。行レベルのモードでは、付けなければ `devUsers` の全員 |
| `--config` | `devUsers` を読む Vite の設定ファイル。既定は今のフォルダかプロジェクトのフォルダの `vite.config.*` |
| `--url` | 置いた先の API が行レベル制御を知っているかを確かめる（上） |
| `--json` | 結果を JSON で出す。`findings`（`{ level: "error" \| "warning", file, message, as? }` の一覧。`as` は一部の人だけに出たときのその人たち）、`views`（指標ファイルごとの行数）、`tiles`（タイルごとの行数か、流さなかったわけ。`--values` なら `values` に最初の行）、`periods`（ダッシュボードごとの、流した期間の一覧）。行レベルのモードでは `rowLevel`（モードになったわけ）と `as`（流した人）、`views` と `tiles` にも `as`。二人以上なら、期間は `periodsAs`（人ごとの `periods`）で、`periods` は空。`--url` なら `url`（`{ url, access, status, note }`） |

エラーがあれば終了コード 1、注意だけなら 0 です。フォルダに `models/` がないときや、確かめること自体ができなかったとき（DuckDB が動かないなど）は 2 です。

### データの中を見る（devbi-inspect）

`pnpm inspect -- <ファイル>`（中身は `devbi-inspect`）が、データのファイルの列を出します。metrics.yaml を書く前に、列の名前と型、どんな値が入っているかを見ます（Excel を開けない AI にも使えます）。

```
$ pnpm inspect -- data/sales.xlsx
data/sales.xlsx（シート「明細」の A1:I6045）: 6,044 行、9 列
  シート: 明細・メモ（ほかのシートは --sheet <名前>）

受注日: DATE、2024-04-01 〜 2026-10-30、672 種類
顧客: VARCHAR、40 種類
  多い値: 青葉工業 (276)、三河工業 (256)、青葉商事 (244)、…
数量: BIGINT、1 〜 40、40 種類

最初の 10 行（6,044 行のうち。--rows <数> で変えられます）:
受注日 | 受注番号 | 顧客 | …
2024-04-01 | J10001 | 青葉商事 | …
```

- 列ごとに、`model` の SQL から見える型（xlsx は DevBI の読み方で決まる型）、範囲（文字の列は出さない）、種類の数、空のセルの数。文字と真偽の列は、多い値とその行数。そのあとに最初の行
- Excel は、読んだセルの範囲（見出しの行から）も出します。値のある列の半分以上に見出しがないとき（表の上の表題の行を見出しとして読んだとき。見出しも値もない列は数えない）は ⚠ を出し、`--range` で読む範囲（`A2:K` など）を示します
- ファイルの代わりに指標ファイルの名前（`pnpm inspect -- sales`）か、そのパス（`models/sales.metrics.yaml`。`models/` の外のものも）を書くと、その `model` の SQL の結果の列を出します。データのパスはプロジェクトからです
- `--sql "SELECT …"` で、ファイルの代わりに SELECT の結果を出します。`model` と同じく `read_xlsx('data/…')` などでデータを読みます。ファイルを書く前に型の直し方を試すときや、数字を別に数えて確かめるときに使います（`pnpm inspect -- --sql "SELECT 地域, SUM(金額) AS 売上 FROM read_xlsx('data/sales.xlsx', sheet = '明細') GROUP BY 1"`）
- ファイルは、今のフォルダからのパスか、プロジェクトのフォルダからのパスで書きます。プロジェクトの外のファイルも読めます。xlsx・CSV・TSV・Parquet・Arrow・JSON（Parquet と JSON は DuckDB の拡張をインターネットから取ってきます）
- 値がそのまま出ます。人に渡すときは気をつけてください（`pnpm try-xlsx` は値を出しません）

`devbi-inspect <ファイル | 指標ファイル> [--sheet <シート名>] [--range <セル範囲>] [--values <数>] [--rows <数>] [--as <devUsers の名前>] [--config <vite.config.ts>] [--dir <フォルダ>] [--json]`、`devbi-inspect --sql "<SELECT>" [...]`:

| オプション | 中身 |
| --- | --- |
| `--dir` | プロジェクトのフォルダ。指標ファイル、データ、`.env` をここから読む。既定は今のフォルダ |
| `--sheet` | Excel のシート。既定は最初のシート |
| `--range` | Excel の読むセルの範囲。`read_xlsx` の `range` と同じ（`A3:K`） |
| `--sql` | ファイルの代わりに、この SELECT の結果を見る |
| `--values` | 文字の列に出す多い値の数。既定は 8。0 で出さない |
| `--rows` | 出す最初の行の数。既定は 10。0 で出さない |
| `--as` | 行レベルのモードで、`model` の `read_api` を `devUsers` のこの人として読む（[`devbi-check` と同じ](#行レベル制御のプロジェクトを確かめる)）。付けないと、`read_api` の指標ファイルは読めません |
| `--config` | `devUsers` を読む Vite の設定ファイル（`devbi-check` と同じ） |
| `--json` | 結果を JSON で出す（`head` に最初の行、`notes` に ⚠ の中身） |

読めないときは終了コード 1 です。

## AI に作らせる（AGENTS.md）

`create-devbi` で作ったプロジェクトと `examples/sales` には、AI がダッシュボードを作るときの作業手順 `AGENTS.md` があります。Codex・Cursor など多くの AI が読み、Claude Code は `CLAUDE.md`（中身は `@AGENTS.md` の読み込み）から読みます。AI に「data/ の Excel から〇〇のダッシュボードを作って」と頼むと、この手順で進みます。

1. 調べる: `inspect` でデータの列と値と最初の行を見て（Excel の表の上の表題の行は `--range` で飛ばす）、今の `models/`・`dashboards/` を読み、`check` で今の状態を知る。型の直し方は `inspect --sql` で試す
2. 方針を伝える: 指標ファイル（読むデータ、日付の列、軸、指標）とタイルの並びを先に示す。データから決められないこと（何を数えるか、平均の対象、空欄の扱い、どの日付で期間を区切るか、年度の始まりなど）は、聞くことと置いた想定を並べる。答えがないと作れないときだけ、書かずに質問で終える
3. 書く: 書き方の決まり（`read_` の関数で読む、`time` は日付に、前年比は `compare` で、12 列のグリッドの並べ方の目安、自作タイルは最後の手段、など）に従う
4. 確かめる: `check` のエラーがなくなるまで直し、`check --values` でタイルの数字を見て、主な数字を `inspect --sql` で別に数えて比べる。作ったファイル・`check` の結果・`dev` で見てほしいところと出るはずの数字・置いた想定を伝える

- 手順の中のファイルの書き方は、`node_modules/devbi/docs/reference.md`（このリファレンスと同じもの。`devbi` のパッケージに入っていて、入れた版に合う）を見るように書いてあります
- プロジェクトに合わせて書き足してかまいません（データの意味、社内の言葉、ダッシュボードを見る人など）。`create-devbi` の版を上げても `AGENTS.md` は書き換わりません
- コマンドは作ったときのパッケージマネージャーに合わせてあります（`npm run check`、`pnpm check` など。Yarn は `yarn run check`。Yarn 1 の `yarn check` は Yarn 自身のコマンドのため）。`check` と `inspect` の引数は `--` のあとに書きます（`npm run inspect -- data/x.xlsx --sheet 明細`）

## 書式

指標と軸の `format` に書きます。Excel の表示形式の一部と同じ書き方です。

| 書き方 | 例 | 表示 |
| --- | --- | --- |
| `#,##0` | 1234567 | 1,234,567 |
| `#,##0.0` / `0.00` | 1234.5 | 1,234.5 / 1234.50 |
| `#,##0.##` | 1234.5 | 1,234.5（小数は必要なときだけ） |
| `0.0%` | 0.123 | 12.3% |
| `¥#,##0` / `#,##0"円"` | 1200 | ¥1,200 / 1,200円 |
| `#,##0,` / `#,##0,,` | 1234567 | 1,235 / 1（末尾の `,` 1 つで千、2 つで百万で割る） |
| `正;負;ゼロ` | `#,##0;▲#,##0;"なし"` | -500 → ▲500、0 → なし |
| `compact` | 123456789 | 1.2億 |
| `compact:¥:` / `compact::件` | 34000 | ¥3.4万 / 3.4万件 |

`format` がないときは、整数は桁区切り、小数は 2 桁までです。時間は粒度に合わせて「2026年5月」「2026年Q2」「2026年度」「2026/5/4週」「2026/5/1」と表示します。

「ファイル出力」の「Excel」で書き出すと、同じ書式が Excel の表示形式になります（[書き出し](#excel)）。CSV には書式を付けません（[CSV](#csv)）。

## @devbi/vite

```ts
// vite.config.ts
import devbi from "@devbi/vite";
import react from "@vitejs/plugin-react";
export default { base: "./", plugins: [react(), devbi()] };
```

```tsx
// src/main.tsx
import { DevbiApp } from "@devbi/react";
import project from "virtual:devbi";
createRoot(document.getElementById("root")!).render(<DevbiApp project={project} />);
```

`devbi(options)`:

| オプション | 中身 |
| --- | --- |
| `dir` | `dashboards/`、`models/`、`data/` のあるフォルダ。Vite の root からの相対パス。既定は root |
| `extensionRepository` | DuckDB の拡張（Parquet・JSON・`current_date` などの ICU）を取りに行く場所。社内のサーバーに置いた拡張を使うとき。ブラウザは `<場所>/v2.0.0/wasm_eh/<名前>.duckdb_extension.wasm` を読む。相対パスはページではなく `assets/` から数えるので、サーバーの根元からのパス（`/sales/duckdb-ext`）か URL で書く（[社外に出られないネットワーク](deploying.md#社外に出られないネットワーク)） |
| `embed` | `true` で、ビルドのときに `devbi-embed.js` も作る（[ほかのアプリの画面に埋め込む](#ほかのアプリの画面に埋め込む)）。`base` は `"./"` にしておく（`/` で始まると警告）。既定は `false` |
| `views` | `true` で、ビルドしたダッシュボードが、開いたときに `devbi-view.txt?…` を読む（Web サーバーのアクセスログから閲覧数を数えるため。[閲覧数](#閲覧数views)）。git のリポジトリの外でビルドするときは `{ project: "reports/sales" }`。既定は `false` |

- `virtual:devbi` は、検証済みのダッシュボードと指標、自作タイル、DuckDB-wasm のファイルの URL を `<DevbiApp>` に渡す形で出します。[`explore`](#探索explore) のタイルか自作タイル（`component`。「コードにする」で書き出した explore もこれ）のあるダッシュボードがあるとき（と開発サーバー）は、Perspective の WebAssembly の URL も入れます（ビルドでは、そのときだけ `dist/` に入ります。ブラウザが読むのは explore のタイルを出すときだけ）。TypeScript の型は tsconfig の `"types"` に `"@devbi/vite/client"` を足すと入ります。
- 開発サーバーでは、dash.json・metrics.yaml・data/・api/ のファイルを保存したときと、`dashboards/` に自作タイルのファイル（`.tsx`・`.jsx`）を足したり消したりしたときに、ページを読み込み直します（GUI エディタで編集中は[別の動き](#ほかで書き換えたとき)）。自作タイルのファイルを直したときは、Vite（React）の決まりどおりです（`export const query` のあるファイルは、ページを読み込み直します）。
- プロジェクトに `@devbi/editor` が入っていると、開発サーバーでだけ [GUI エディタ](#gui-エディタdevbieditor)を付けます（`vite.config.ts` や `main.tsx` は変えなくてよい）。ビルド、`vite preview` には入りません。
- 開発サーバーでは、npm から入れた `@devbi/editor`・`devbi`・`@devbi/react` を、Vite の `optimizeDeps.include` に足して先にまとめます（エディタを開いたときや、「コードにする」で書き出したファイルを読んだときに、Vite が新しい依存を見つけてページを読み込み直さないように）。DuckDB-wasm も、ほかと同じく先にまとめます（`optimizeDeps.exclude` に入れると、npm で入れたときは集計が動かず、pnpm で入れたときは開けません）。
- 開発サーバーとビルドの開始時、metrics.yaml と `api/` の SQL を保存したときに `.devbi/` を書き直します（[エディタでの補完と型](#エディタでの補完と型pnpm-gen)）。開発サーバーは、データセットの列もデータベースに裏で聞きます（[データセットの行の型](#データセットの行の型)）。
- コマンド `devbi-gen` と、同じことをする関数 `generate(dir, { check?, describe?, api?, env? })` も入っています（`describe` は `"all"`・`"changed"`・`false`。結果の `unasked` に、列を聞けなかったデータセットとわけ）。
- コマンド [`devbi-check`](#ファイルを確かめるdevbi-check) と [`devbi-inspect`](#データの中を見るdevbi-inspect) も入っています（DuckDB-wasm を Node で動かすので、`@duckdb/duckdb-wasm` と `apache-arrow` に依存します）。SSRS のレポートを書き出す [`devbi-ssrs`](#ssrs-のレポートを移すdevbi-ssrs) と、レポートサーバーからまとめて取り出す [`devbi-ssrs-pull`](#レポートサーバーからまとめて取り出すdevbi-ssrs-pull) も。
- ビルドでは、`model` が読むデータのファイルを `dist/` にコピーします。`base: "./"` にしておくと、`dist/` をどのフォルダに置いても動きます。`api/` の SQL はコピーしません。
- `api/` があると、開発サーバーと `vite preview` に読み取り API を付けます（[データベースから読む](#データベースから読むdevbiserver)）。`snapshots/` の下の `.arrows`（`devbi-serve` が `dist/snapshots/` に作ったものなど）は、API からだけ返し、静的なファイルとしては配りません。`api/` は起動したときにあるかを見るので、あとから作ったときは起動し直します。接続先は環境変数か、Vite のやり方で読む `.env` ファイル（Vite の `envDir`、ふつうは root の `.env`、`.env.local`、`.env.[mode]`）の `DEVBI_DB…` から読みます。
- `api/` の SQL の先頭の `-- snapshot:` の行を読み、どの SQL を[スナップショット](#毎朝のスナップショット)から読むかを `virtual:devbi` に入れます（SQL の中身は入れません）。開発サーバーと `vite preview` は、スナップショットのファイルを保存せず、聞かれるたびにデータベースから読んで返します。
- 開発サーバーと `vite preview` の読み取り API は、知らない `Host`（IP・localhost・`server.allowedHosts` / `preview.allowedHosts` 以外の名前）の要求に答えず、Vite の確認（403）に回します（ほかのサイトが自分の名前をこのパソコンに向けて API を読む DNS rebinding を防ぐ）。
- 開発サーバーは、`api/` の SQL、`access/` のファイル、SQLite のファイル（`*.sqlite`、`*.sqlite3`、`*.db` と、`DEVBI_DB…` の `sqlite:` が指すファイル）をブラウザに渡しません（Vite の `server.fs.deny` に足します。`.env` は Vite がもとから渡しません）。
- `devUsers`（`{ 名前: { id?, roles?, attrs? } }`）を書くと、開発サーバーの画面で、だれとして API を読むかを選べます（[開発サーバーで、この人として見る](#開発サーバーでこの人として見るdevusers)）。

## GUI エディタ（@devbi/editor）

開発サーバー（`vite`）の画面で、タイルを並べて dash.json に保存します。ビルドには入りません。

```sh
pnpm add -D @devbi/editor
```

入れると、`@devbi/vite` が開発サーバーでだけ読み込み、`<DevbiApp>` の見出しの右に「編集」と「＋ 新しいダッシュボード」が出ます。設定は要りません。

タイルを押すと、右の設定欄（プロパティパネル）に、そのタイルの種類・見出し・データ（指標・軸・期間の単位・絞り込み・並び順・件数）・表示の設定が出ます。何も選んでいないときは、ダッシュボードの見出し・説明・指標ファイルです。組み込みのタイルで足りない表示は、設定欄の「[コードにする](#コードにする)」で `.tsx` のファイルに書き出し、React で描けます。

### できること

| すること | やり方 |
| --- | --- |
| タイルを動かす | タイルをドラッグ。行き先にあるタイルは押し下げられ、空いた行には下のタイルが上がる |
| 大きさを変える | タイルの右端・下端・右下の角をドラッグ。列と行の単位で変わる |
| タイルを足す | 「＋ タイルを追加」で種類を選ぶ。いちばん下に、種類ごとの大きさで置く。最初からデータが出るように、指標ファイルの最初の指標を、時間の列があれば月別（なければ最初の軸別）で出す。「入力」は `actions/` に[操作](#データベースに書き込む書き戻し)があるときだけ出て、読める操作のうち名前の順で最初のもの（読めるものがなければ最初の操作）を実行するタイルを足す（見出しは、その操作のファイルの説明の最初の言葉。`。` やかっこの前まで） |
| タイルを消す | タイルの右上の ×。またはタイルを押して選び、Delete（設定欄やボタンを押したあとの Delete では消さない）。設定欄の「このタイルを消す」でも |
| タイルの設定を変える | タイルを押す。右の設定欄で変えると、そのタイルにすぐ出る（[設定欄](#設定欄プロパティパネル)） |
| ダッシュボードの設定を変える | タイルの間を押すか、設定欄の「ダッシュボード全体」。見出し・説明・指標ファイル |
| コードにする | タイルを押し、設定欄の「コードにする…」→「書き出す」。`dashboards/<ダッシュボード>/<名前>.tsx` に書き出し、タイルはそのファイルで描く（[コードにする](#コードにする)） |
| 元に戻す / やり直す | ボタンか ⌘Z / ⇧⌘Z（Windows は Ctrl+Z / Ctrl+Y）。100 回まで |
| 保存 | 「保存」か ⌘S（Windows は Ctrl+S） |
| 閉じる | 「閉じる」。保存していない変更があれば、保存するか捨てるかを聞く |
| 新しいダッシュボード | 「＋ 新しいダッシュボード」で、ファイル名（半角の英数字と `-` `_`）、見出し、指標ファイルを決める。`dashboards/<ファイル名>.dash.json` ができ、そのまま編集に入る |

編集中もタイルはデータを出したままです。クリックはタイルを選ぶのに使うので、クロスフィルタはしません（期間のタイルの最初の期間は効きます）。タイルを並べる部分の幅が 640px より狭いと編集できません。窓の幅が 940px 以下では、設定欄は画面の下に重なって出ます。

新しいタイルの種類ごとの大きさ（列 × 行、12 列のとき）: `kpi` 3×2、`bar`・`line`・`area` 6×4、`barlist` 4×4、`table` 12×5、`pivot` 8×5、`explore` 12×6、`select` 3×5、`schedule` 12×6、`form` 4×5、`date-range` 12×1、`markdown` 12×2。

### 設定欄（プロパティパネル）

| 欄 | dash.json に書くもの |
| --- | --- |
| 種類 | `type`。入力（`form`）はほかの種類にできず、ほかの種類も入力にはできない（入力は書き、ほかは読むため）。データを使う種類どうしなら `query` はそのまま（`explore` と、ほかのデータを使う種類の間では、`query` の `metrics`・`filters`・`period` だけを残し、ほかは新しいタイルと同じに）。`date-range`・`markdown` にすると `query` を消し、データを使う種類に戻すと、新しいタイルと同じ `query` から始める。`options` は新しい種類にもあるものだけ残し、ほかは新しいタイルと同じ。タイルが自分の指標ファイルを使っていれば、`query.metrics` と `date-range` の `options.metrics` の間で引き継ぐ |
| 見出し | `title`。空にするとキーを消す |
| 名前（id） | `id`。Enter を押すか、欄を出たとき（ほかのタイルを押したときも）に変わる。空や、ほかのタイルと同じ名前にはできない |
| データの元 | 表（`table`）で、`api/` に SQL があるときだけ。「指標ファイル（集計する）」か「データセット（api/ の SQL）」（[データセットを読むタイル](#データセットを読むタイルquerydataset)）。データセットにすると `query` を `{ "dataset": "<名前の順で最初のデータセット>" }` にし、指標ファイルに戻すと `query` を新しいタイルと同じに、`options` の列・グループ・合計・検索・行のクリックを消す |
| データセット | `query.dataset`（`schedule` は、いつもデータセット。足したときは名前の順で最初のデータセット）。ほかのデータセットにすると、`query.params` と、`options` の `columns`・`groupBy`・`click`（前のデータセットのパラメーターと列の名前）を消す。パラメーターは名前を出すだけで、値はダッシュボードの欄で変える（タイルだけの値や欄の名前は `query.params`、SQL と `-- param:` は `api/<名前>.sql` で書きかえる） |
| 列（データセット） | `options.columns` と `options.groupBy`。開発サーバーの [`api/describe`](#api-の形) で、データベースに結果の列（名前とデータベースの型）を聞いて並べる。チェックで出すか（全部外すことはできない）、↑ で 1 つ前へ、⋯ で列の見出し `label`・数の書式 `format`・集計 `agg`・はじめは隠す `hidden`・グループ（`groupBy` に足す・外す。出していない列でも）。チェックを外すと `columns` から消える（その列の見出しなどは、設定欄でほかのタイルを選ぶまでは、チェックし直すと戻る）。全部の列を SQL の順で何も書かないときは `columns` を消す。「全部の列を SQL の順に戻す」でも消す。`columns` に書いて結果にない列は「（結果にありません）」と出るので外す。データベースが答えないときは、わけと「もう一度」を出し、`options` の `columns`・`groupBy` に書いてある列だけ並べる（`columns` がなければ、答えるまで列は選べない）。書いてある列は、キーの順もそのまま（足したキーはいつもの順に入る）。`width`・`style` などほかのキーも残す（「表示」の「列」の JSON で書く） |
| 操作（入力） | `query.action`。`actions/` の操作から選ぶ（どの操作も出る。開発サーバーがファイルから読んだ一覧で、役割は問わない）。下に、その操作の入力欄（`-- param:` の順、`hidden` は除く）、欄のない値（`hidden` のパラメーター。「表示」の「最初の値」に書く）、使える役割（`-- roles:`。ほかの人にはタイルが出ない）、書き込み先の変数を出す。読めないファイルは、そのわけを出す。ほかの設定の間違い（「最初の値」に操作にないパラメーターがある、など）はタイルに出る |
| 書き方 | 「指標と軸を選ぶ」「Malloy で書く」「SQL で書く」。Malloy か SQL にすると、`query` の指標・軸・期間の単位・並び順・件数を消し、`query.malloy`（`query.sql`）に、指標ファイルの最初の軸ごとの件数（時間のグラフなら月ごと）を数えるクエリを書く。戻すと、新しいタイルと同じ指標と軸から始める（クエリが読んでいた指標ファイルがダッシュボードのものでなければ、`query.metrics` に書く）。`explore` では出ない |
| Malloy / SQL | `query.malloy` / `query.sql`。欄を出たとき（⌘Enter、⌘S、ほかのタイルを押したときも）に書き、タイルに出る。間違いはタイルに出る。空にはできない |
| 指標ファイル | `query.metrics`（指標ファイルが 2 つ以上あるときに出る）。「ダッシュボードと同じ」でキーを消す。Malloy・SQL では「絞り込みとクリックの指標ファイル」（2 つ以上を読むとき） |
| 指標 / 軸 | `query.measures` / `query.dimensions`。チェックした順に並び（横の数字が順番）、↑ で 1 つ前へ。最初のものがタイルの主役（KPI の大きな数字、ランキングの軸など）。指標ファイルにない名前は「（ありません）」と出るので外す |
| 期間の単位 | `query.time`。日・週（月曜始まり）・月・四半期・年・年度。「分けない」でキーを消す |
| 期間で絞るか | `query.period`。「絞らない（いつも全期間）」で `false`、「絞る」でキーを消す。指標ファイルに `time` があるときに出る |
| 絞り込み | `query.filters`。軸は、データにある値から選ぶ（`in`。9 件以上で検索欄）。時間の列は、始まりの日と終わりの日（終わりの日を含む。ファイルには次の日を書く: `between` は 始まり ≦ 値 ＜ 終わり）。値を 1 つも選んでいない・日付がない絞り込みは書かない（欄は「やめる」まで残る）。ほかの形の絞り込みは書いたまま見せ、消すことだけできる |
| 並び順 | `query.sort`。結果の列（選んだ指標・軸・時間）から。大きい順は `"-revenue"` のように先頭に `-` |
| 件数 | `query.limit`。空でキーを消す（`explore` では、空のとき 100,000 行まで） |
| 表示 | `options`。種類ごとの設定（`schedule` の列の名前・色・期間のパラメーター、`form` のボタンの文字・最初の値・保存のあと、`pivot` の列にする項目・合計の行と列、`select` の複数選べる、`date-range` の最初の期間・指標ファイル、`markdown` の本文、`explore` の最初の並べ方）。「既定」でキーを消す。`explore` の最初の並べ方は JSON で書き、欄を出たとき（ほかのタイルを押したとき、⌘S のときも）に、`{ }` の形の JSON なら書きます。書くと、タイルはその並べ方で始め直します（読めないときは、そのわけを欄の下に出し、ファイルは変えません。空にするとキーを消す） |
| ダッシュボード | 見出し `title`、説明 `description`、指標ファイル `metrics` |

- 変えると、そのタイルにすぐ出ます。集計し直すのは変えたタイルだけで、期間などの選択はそのままです（期間のタイルの「最初の期間」を変えたときは、その期間から始め直します）。
- 見出しなどの文字・数・日付の欄は、打ち始めてから欄を出るまでが 1 回の「元に戻す」です。
- キーを足すときは、手で書くときと同じ場所に入れます（タイルは `id`、`x`〜`h`、`type`、`title`、`query`、`options` の順、`query` は `metrics`、`measures`、`dimensions`、`time`、`filters`、`sort`、`limit`、`period`、`malloy`、`sql`、`dataset`、`params` の順。データセットの表の列は `field`、`label`、`format`、`width`、`align`、`pin`、`hidden`、`filter`、`agg`、`style` の順）。ファイルにあるキーは動かしません。
- タイルにデータが出ないとき（指標も軸もない、名前が指標ファイルにない、など）は、そのわけを設定欄の「データ」の下にも出します。指標も軸も外したときは `"query": {}` を残します（タイルがわけを出すように）。
- `explore` のタイルでは、データの欄は指標ファイル・期間で絞るか・絞り込み・件数だけです（指標・軸・期間の単位・並び順は使わないので出しません。ファイルに書いてあれば、そう出して「消す」で消せます）。
- 自作タイル（`component`）は、見出しと名前だけ変えられます（中身とデータの指定は、そのファイルで変えます）。

### コードにする

組み込みのタイルを、[自作タイル（JSX）](#自作タイルjsx)のファイルに書き出します。書き出した直後は組み込みのタイルで描くので、見た目は変わりません。そこから、そのファイルを VS Code や Claude Code で書き換えて、組み込みのタイルにない表示にします。

```tsx
// 「地域 × 四半期」のタイル。GUI エディタの「コードにする」で、組み込みのクロス集計から書き出したもの。
// このタイルのデータと描き方は、このファイルで変える（GUI で変えられるのは、位置・大きさ・見出し・名前）。
// 自作タイルの書き方: https://github.com/ishibashi0112/devbi/blob/main/docs/reference.md#自作タイルjsx
import { builtinTiles } from "@devbi/react";
import { defineQuery, type RowOf, type TileProps } from "devbi";

// 何を出すか（SQL は書かない）。指標と軸の名前は models/sales.metrics.yaml のもの
export const query = defineQuery({ measures: ["revenue"], dimensions: ["region"], time: "quarter" });

// クロス集計の設定（dash.json の "options" に書いていたもの）
const options = { columns: "受注日" };

// いまは組み込みのクロス集計で描いている
const Builtin = builtinTiles.pivot.component;

export default function RegionQuarter(props: TileProps<RowOf<typeof query>>) {
  // 自分で描くときは、下の return を書き換える。props.rows が集計済みの行（ほかのタイルの選択で絞ったもの）で、
  // 列は 受注日（四半期ごと）、region（地域）、revenue（売上）。例:
  //   return (
  //     <ul>
  //       {props.rows.map((r, i) => (
  //         <li key={i}>{props.format(r.受注日, "受注日")} {props.format(r.revenue, "revenue")}</li>
  //       ))}
  //     </ul>
  //   );
  // 値の書式は props.format、クリックでほかのタイルを絞るのは props.select。
  return <Builtin {...props} tile={{ ...props.tile, options }} />;
}
```

- ファイルは `dashboards/<ダッシュボードのファイル名>/` に、タイルの名前（id）を PascalCase にした名前で書きます（`region-quarter` → `RegionQuarter.tsx`。英数字がない名前は `KpiTile.tsx` のように種類から）。同じ名前のファイルがあれば `RegionQuarter2.tsx` のように次の名前にし、ほかのファイルを上書きすることはありません。
- dash.json のタイルは、`type`・`query`・`options` を消して `"component": "./<ダッシュボード>/<名前>.tsx"` を書きます。`id`・位置と大きさ・`title` はそのまま残り、GUI で変えられます。`query` と `options` はファイルに移ります（`query` は `defineQuery` で書くので、名前の補完と `rows` の型が付きます）。
- 書き出したら、そのままダッシュボードを保存します（保存していないほかの変更も、いっしょに保存します）。ページは読み込み直しません。保存してあるので、このあとファイルを直してページが読み込み直されても、なくなる変更はありません。
- 「元に戻す」で組み込みのタイルに戻ります（保存するまで dash.json は戻りません）。書き出したファイルは残り、同じタイルをもう一度書き出すと、内容が同じならそのファイルを使います。
- 書き出しているあいだにそのタイルを変えたときは、ファイルは書きますが、タイルはそのままにします（もう一度押すと、変えたあとのタイルで書き出します）。
- ダッシュボードのファイル名に `#` か `?` があるときは書き出せません（開発サーバーが、そのフォルダのファイルを読めないため）。
- データを使わない種類（`date-range`、`markdown`）は、`query` のないファイルになります。データが要るときは `useDevbiQuery` で集計します。
- `explore` は、`query` を export しないファイルになります（export すると集計のクエリとして読まれるため）。`query` はファイルの中の定数で、組み込みのタイルに渡します。自分で描くときは、`useDevbiRows(query, { tileId })` で明細の行（Arrow の表）を読みます。
- 書き出したファイルは、11 種類すべてで型チェック（`tsc`）が通る形です。

### 保存のしかた（git の差分）

手で書いたときと同じ形で書くので、タイルを 1 つ動かすと、そのタイルの 1 行だけが変わります。

```diff
     {
       "id": "region",
-      "x": 8, "y": 3, "w": 4, "h": 4,
+      "x": 6, "y": 3, "w": 4, "h": 4,
       "type": "barlist",
```

- キー 1 つに 1 行。タイルの `x`、`y`、`w`、`h` は 1 行にまとめる
- 1 行が 100 桁（全角の文字は 2 桁）に収まる値（`query`、`options`）は 1 行、収まらなければ中を 1 項目 1 行
- キーの順番はファイルのまま。ファイルにないキー（`columns` など）は足さない

この形で書く関数は `devbi` の `formatDashboardJson(spec)` です。リポジトリの見本の dash.json は、この関数に通しても 1 文字も変わりません。

開いたときに空いている行があると、タイルを上に詰めて表示し、そう知らせます（保存するまでファイルは変わりません）。

### ほかで書き換えたとき

| 変わったもの | 保存していない変更がないとき | あるとき |
| --- | --- | --- |
| 編集中の dash.json（VS Code、git など） | 読み込み直して「読み込み直しました」 | 知らせて、「ファイルの内容を読み込む（ここでの変更は捨てる）」か「ここでの内容で上書きする」を選ぶ。そのまま「保存」しても断られる |
| metrics.yaml・data/・api/・ほかの dash.json、`dashboards/` に足した・消した自作タイルのファイル | ページを読み込み直し、エディタが開き直る | 知らせるだけ（閉じるとページを読み込み直して反映される） |
| 自作タイルのファイルの中身 | Vite（React）の決まりどおり。`export const query` のあるファイルは、ページを読み込み直し、エディタが開き直る | ページを読み込み直す前に、ブラウザが「このページを離れますか」と聞く（離れると、保存していない変更はなくなる） |

- エディタで保存したファイルの変更では、保存したページは読み込み直しません（同じダッシュボードを開いているほかのタブは読み込み直します）。
- 編集中にファイルから読み込み直したときは、エディタを閉じるとページも読み込み直します。
- 読めないファイル（書きかけの JSON など）になったときは、画面はそのままで、読めない理由を出します。「ここでの内容で上書きする」は、読めないファイルにも書けます。
- 変更がないときの「保存」（⌘S）は何も書きません（ほかの形で手書きしたファイルを書き直さない）。
- ブラウザの「戻る」などでアドレスが変わっても、エディタは閉じません（保存していない変更は残る）。ページを読み込み直すと、そのダッシュボードのアドレスのときだけエディタが開き直ります。

### 書き込み口の守り

エディタは開発サーバーの `…/__devbi/editor/dashboards/<名前>` で dash.json を読み書きし、`…/__devbi/editor/dashboards/<名前>/tiles`（POST）で「コードにする」のファイルを書きます。

- 開発サーバー（`vite`）にだけあります。`vite preview`、`devbi-serve`、ビルドしたサイトにはありません
- 開発サーバーを動かしているパソコンからの要求にだけ答えます。`vite --host` でほかのパソコンやスマホから開いたページでは、見ることはできても保存できません（ブラウザと開発サーバーが別のパソコンになる Codespaces なども同じ）
- ほかのサイトからは書けません（専用のヘッダー `X-DevBI-Editor`、`Origin` がこの開発サーバーであること、`Host` が IP・localhost・Vite の `server.allowedHosts` の名前であることを見ます。HTTPS の開発サーバーでは、Vite と同じく `Host` は見ません）
- 書くのは `dashboards/<名前>.dash.json` だけで、ビルドと同じ検証（重なり、列数、指標ファイルと自作タイルのファイルがあるか）を通らないものは書きません。書くときは隣に一時ファイルを書いて置き換えるので、途中までのファイルを開発サーバーや VS Code が読むことはありません
- 開いたあとにファイルが変わっていたら、上書きせずに断ります（409）
- 「コードにする」で書くのは、`dashboards/<名前>/` の新しい `.tsx` だけです。中身は送られた組み込みのタイル（dash.json と同じ検証を通ったもの）から開発サーバーが作り、送られたコードを書くことはありません。見出しや指標ファイルのラベルはコメントに 1 行で入れ、`@` は全角の `＠` にします（`@jsxImportSource` のような、コンパイラーが読む指示にならないように）。あるファイルは上書きしません（2 つのタブから同時に書き出しても、別の名前になります）

## データベースから読む（@devbi/server）

データベースの表は、サーバーに置いた SQL ファイルを通して読みます。ブラウザは SQL を送らず、名前とパラメーターだけを送ります。

```
api/orders.sql（サーバー）  ──  SELECT を読み取り専用で実行  ──▶  Arrow で返す
        ▲                                                          │
read_api('orders', from = '2024-04-01')（metrics.yaml の model）  ◀──┘  ブラウザの DuckDB-wasm が集計
```

1 つのダッシュボードを開くと、`read_api` 1 つにつき 1 回だけ API を呼びます。そのあとの絞り込みや並べ替えは、ブラウザの中で集計し直します。

開くたびにデータベースへ行かず、毎朝決まった時刻に作ったものを読ませることもできます（[毎朝のスナップショット](#毎朝のスナップショット)）。

### `api/<名前>.sql`

```sql
-- 受注の明細（1 行 = 受注の 1 明細）。受注日が :from 以降のもの。
SELECT o.order_date AS 受注日, c.name AS 顧客, c.region AS 地域, l.qty * l.unit_price AS 金額
  FROM orders o
  JOIN order_lines l ON l.order_no = o.order_no
  JOIN customers c ON c.id = o.customer_id
 WHERE o.order_date >= :from
```

- 1 つのファイルに書けるのは、`SELECT` か `WITH` で始まる文 1 つだけです。最後の `;` はあってもなくてもかまいません。
- `INSERT`、`UPDATE`、`DELETE`、`SELECT ... INTO`、`FOR UPDATE` など、書き込みやロックにつながる言葉があると実行しません。同じ名前の列は `"update"` のように引用符で囲みます。
- `:名前` がパラメーターです。値は `read_api` の引数から来ます。同じ名前は何度でも使えます。大文字と小文字は区別しません。PostgreSQL の `::date` はパラメーターになりません。
- SELECT のすぐ上のコメントは、説明として `api/schema` に出ます。
- ファイルの先頭の `--` のコメントの中に `-- connection: erp` の行を書くと、接続先を `DEVBI_DB_ERP` にします（SELECT より前に書きます。間に空の行があってもかまいません）。
- 同じところに `-- snapshot: 06:00` の行を書くと、[スナップショット](#毎朝のスナップショット)から読むようになります。
- 同じところに `-- param:` の行（[パラメーターの型](#パラメーターの型---param)）と `-- key:` の行（[行を見分ける列](#行を見分ける列---key)）、`-- roles:` と `-- access:` の行（[利用者ごとに見える行を変える](#利用者ごとに見える行を変える行レベル制御)）も書けます。これらの行は、説明には入りません。
- `:user.region` や `:user.id` は、パラメーターではなく、ログインした人の値です（[利用者ごとに見える行を変える](#利用者ごとに見える行を変える行レベル制御)）。
- 引用符などの読み方は、接続先のデータベースに合わせます（SQLite と SQL Server の `[列名]`、PostgreSQL の `$$ … $$`）。
- ファイルを保存すると、開発サーバーではページを読み込み直します。`devbi-serve` は呼ばれるたびにファイルを読むので、止めなくても反映されます。

### パラメーターの型（`-- param:`）

SSRS のレポートのパラメーターのように、パラメーターに型・表示名・既定値・候補を付けます。ファイルの先頭のコメントに、1 つのパラメーターにつき 1 行書きます（サンプルの `examples/sales/api/order_lines.sql`）。

```sql
-- 受注の明細を、受注日と地域で絞る。
-- param: from date label=受注日（から） default=fiscal_year_start
-- param: to date label=受注日（まで） optional
-- param: regions text[] label=地域 values=regions default=all
-- key: 受注番号, 行番号
SELECT …
 WHERE o.order_date >= :from
   AND (:to IS NULL OR o.order_date <= :to)
   AND c.region IN (:regions)
```

- 形は `-- param: <名前> <型> <キー>=<値> …` です。値に空白を入れるときは `label="受注日 から"` と `"` で囲みます（`"` そのものは `""`）。`<名前>` は SQL の `:名前` と同じ（大文字と小文字は区別しない）です。
- 型を書いたパラメーターは、サーバーが値を型で確かめてから、データベースに型付きで渡します。合わない値は `400` と「パラメーター from には日付（'2024-04-01' の形の文字）を渡してください（"2024/04/01" が来ました）」のようなメッセージです。`read_api` の値も同じように確かめます。
- `-- param:` を書かないパラメーターは今までどおりです（型なし。文字・数値・真偽・null をそのまま渡す）。
- 書き方が違うと、`api/order_lines.sql（3 行目）: 型 day は使えません。…` のように、何行目の何が違うかを出します（`api/schema` のそのデータセットの `error` と、`api/query` の `400`）。SQL にない名前、型のない行、同じ名前の 2 行目、知らないキー、型に合わない既定値はエラーです。
- 名前が `user.` で始まるパラメーターは書けません（ログインした人の値のために取ってあります。大文字と小文字は問いません）。`user_id`、`username` などは使えます。
- `-- param:` と `-- key:` は、`-- connection:` と同じく、ファイルの先頭から続く `--` のコメント（空の行は入ってよい）の中に書きます。SQL や `/* … */` よりあとの行に書くと、何もしない代わりに「api/x.sql（5 行目）: -- param: は、ファイルの先頭から続く -- のコメントの中に書いてください…」のエラーになります。
- 0.1.1 までは、`-- param: …` や `-- key: …` で始まる行は、先頭なら説明の文、SQL の中ならただのコメントでした。今は指示として読む（SQL の中ではエラーになる）ので、そう書いていたら言い方を変えてください。

| 型 | 送る値 | 確かめること |
| --- | --- | --- |
| `text` | 文字 | 4,000 文字まで |
| `integer` | 数（整数） | 整数か（±9,007,199,254,740,991 まで） |
| `number` | 数 | 有限の数か |
| `date` | `"2024-04-01"` | 暦にある日付か |
| `datetime` | `"2024-04-01T09:00"`（`T` は空白でも。秒と 6 桁までの小数も書ける。時差は書かない） | 日時として読めるか。`"2024-04-01"` は 0:00 |
| `boolean` | `true` / `false` | 真偽か |

| キー | 中身 |
| --- | --- |
| `label` | 入力欄の名前。書かなければパラメーターの名前 |
| `default` | 既定値。`2024-04-01`、`10` のような値のほか、日付と日時では `today`・`tomorrow`・`yesterday`・`month_start`・`next_month_start`・`previous_month_start`・`year_start`・`fiscal_year_start` と、`today-30` のような日数の足し引き。複数の値では `関東,近畿`（`,` 区切り）と、候補（`values`）があれば `all`（候補の全部） |
| `values` | 候補の一覧を出すデータセットの名前（`api/regions.sql` なら `regions`）。1 列目が値、2 列目（あれば）が表示名 |
| `optional` | 空でもよい（`null` を受け付け、データベースには NULL を渡す）。書かなければ `null` は `400` |
| `hidden` | 入力欄を出さない |

`label`・`default`・`values`・`hidden` は、ダッシュボードの入力欄（[パラメーターの欄](#パラメーターの欄)）のためのものです（サーバーは `api/schema` に出すだけで、既定値を入れることはしません。値はいつも送る側が渡します）。

**複数の値**: 型に `[]` を付ける（`text[]`、`integer[]` など）と、値を配列で受け取ります（1 つの値だけ送ると、1 つの値の配列として読みます）。SQL では `IN (:regions)`（`NOT IN` も）の形でだけ使えます（ほかの場所に書くとエラー）。サーバーは値の数だけプレースホルダーを並べ（`IN (?, ?, ?)`）、値はすべてパラメーターで渡します。

- 1 つも選ばないことはできません（空の配列は `400`）。`optional` も付けられません。
- 1 つのパラメーターに 1,000 個まで、1 つの SQL の全体で 2,000 個まで（MySQL と SQLite は、同じパラメーターを 2 か所に書くと 2 つ分に数えます）です。超えるときは、候補を絞るか、「すべて」のときはこのパラメーターを使わない SQL にします。
- 「すべて」を候補の値の全部で送ると、その列が NULL の行と候補にない値の行は出ません。NULL の行も出したいときは、複数の値にせず、`optional` の 1 つの値で `(:customer IS NULL OR c.id = :customer)` と書きます。
- `read_api` からは配列を渡せないので、`read_api('order_lines', regions = '関東')` のように 1 つの値で読みます。

**データベースへの渡し方**: 日付と日時は `YYYY-MM-DD` と `YYYY-MM-DD HH:MM:SS` の文字で渡し、SQL の側で日付として読みます。データベースやセッションの日付の書き方の設定によらず同じに読めます。

| データベース | 型を書いたパラメーターの書き換え |
| --- | --- |
| PostgreSQL | どの型も `CAST($1 AS date)`（`timestamp`、`bigint`、`numeric`、`text`、`boolean`）。型の決まらない場所（`:customer IS NULL OR …`）でも「could not determine data type」にならない。`uuid` や列挙型の列と比べるときは `CAST(:id AS uuid)` か `id::text = :id` と書く |
| SQL Server | 日付は `CAST(@p1 AS date)`、日時は `CAST(@p1 AS datetime2)`。ほかは今までどおり |
| Oracle | 日付は `TO_DATE(:p1, 'YYYY-MM-DD')`、日時は `TO_DATE(:p1, 'YYYY-MM-DD HH24:MI:SS')`（秒の小数があるときだけ `TO_TIMESTAMP`。DATE の列の索引が使えるように） |
| MySQL / MariaDB | 日付は `CAST(? AS DATE)`、日時は `CAST(? AS DATETIME(6))` |
| SQLite | 書き換えない（日付を文字で持つため）。日時は `2024-04-01 09:00:00` の形（日付と時刻の間は空白。SQLite の `datetime()` や `CURRENT_TIMESTAMP` と同じ）で渡す。文字どうしで比べるので、列が `2024-04-01T08:00:00` のように `T` で持つときは `replace(ts, 'T', ' ') >= :since` と書くか、型を書かずに送られた文字のまま渡す。日付だけの列と日時のパラメーターは `'2024-04-03' < '2024-04-03 00:00:00'` になる |

### 行を見分ける列（`-- key:`）

```sql
-- key: 受注番号, 行番号
```

結果の 1 行を見分ける列（結果の列の名前）を `,` 区切りで書きます。名前に `,` があるときは `"行, 番号"` と囲みます。`api/schema` の `key` に出ます。表で行を選んだまま読み直したときと、サーバーでページを送る表（次の版から）に使います。

### `read_api`

```yaml
model: SELECT * FROM read_api('orders', from = '2024-04-01')
```

- 最初の引数は `api/` のファイル名（`.sql` なし）です。
- パラメーターは `名前 = 値` の形で書きます。値に書けるのは文字（`'…'`）、数値、`true` / `false`、`null` だけです。SQL のすべてのパラメーターに値が要ります。`-- param:` で型を書いたパラメーターは、その型で確かめます（`date` なら `from = '2024-04-01'`）。
- `read_api` の結果は、ほかの `read_*` と同じように `model` の SQL の中で表として使えます（JOIN、WHERE、`CAST` など）。
- ビルドの時に、`api/<名前>.sql` があるかを確かめます。

### 接続先

接続先の URL は環境変数に書きます。`devbi-serve` は、プロジェクトのフォルダ（`--dir`）の `.env` と `.env.local` も読みます（`.env.local` が優先、すでにある環境変数がさらに優先）。開発サーバーは Vite のやり方で `.env` ファイルを読みます（[@devbi/vite](#devbivite)）。ふつうはどちらも同じフォルダです。

| 変数 | 使うファイル |
| --- | --- |
| `DEVBI_DB` | ふつうの `api/*.sql` |
| `DEVBI_DB_<名前>` | `-- connection: <名前>` と書いた `api/*.sql`（名前は大文字、英数字以外は `_`） |

| データベース | URL の例 | 補足 |
| --- | --- | --- |
| SQLite | `sqlite:db/sales.sqlite` | 相対パスはプロジェクトのフォルダから。読み取り専用で開く。Node 22.16 以上。時間の上限はなく、重い SQL のあいだはほかのリクエストも待つ（手元や小さいデータ向け） |
| PostgreSQL | `postgres://user:pass@host:5432/db` | `pg` を入れる（`npm install pg`）。毎回 `BEGIN READ ONLY` の中で実行する。日付はデータベースの `DateStyle` によらず読める |
| SQL Server | `mssql://user:pass@host:1433/db` | `mssql` を入れる（`npm install mssql`）。SQL Server 認証（Windows のアカウントは `?domain=`。下）。名前付きインスタンスは `?instance=SQLEXPRESS`（ポートを書かなければ SQL Browser で探す）、暗号化は `?encrypt=true`（サーバーの証明書も確かめるときは `&trustServerCertificate=false`。書かなければ確かめない）、Always On の読み取り用のセカンダリは `?applicationIntent=ReadOnly`。読み取り専用のトランザクションがないので、毎回トランザクションの中で実行して、必ずロールバックする |
| Oracle | `oracle://user:pass@host:1521/サービス名` | `oracledb` を入れる（`npm install oracledb`）。Thin モードで、Oracle Instant Client は要らない。11g、古い形式のパスワード、ネットワークの暗号化が必須のサーバーは `?client=thick`（Instant Client が要る。場所は `&libDir=`）。ほかのユーザーの表を名前だけで読むときは `?schema=OWNER`。毎回 `SET TRANSACTION READ ONLY` の中で実行する（データの書き換えは止まるが、表を作る・消すなどの DDL はこのトランザクションの外で確定するので止まらない） |
| MySQL / MariaDB | `mysql://user:pass@host:3306/db`（`mariadb://` も可） | `mysql2` を入れる（`npm install mysql2`）。毎回、読み取り専用のセッション（`SET SESSION TRANSACTION READ ONLY`）で実行する。データの書き換えも DDL も、データベースが断る。終わるたびに接続をリセットする（ユーザー変数や `GET_LOCK()` のロックは残らない） |

- SQLite のほかは、時間の上限（`--timeout`、既定 60 秒）を過ぎるとデータベースに止めさせ、「60 秒を過ぎたので止めました」と返します。時間は、行を受け取り終えるまでの全体で数えます。行の上限（`--max-rows`）を超えた分は、データベースから読みません（SQL に `LIMIT 1000` や `TOP 1000` のような、もっと大きい上限が書いてあっても）。

- SQL Server に Windows のアカウントでつなぐときは、`mssql://taro:パスワード@dbserver/Sales?domain=CORP` のように、ドメインの名前を `?domain=` に書きます（NTLM。そのアカウントのパスワードが要ります）。ユーザーの部分に `CORP\taro` と書いても分けないので、ドメインは必ず `?domain=` に。ログインしている Windows のアカウントのまま（パスワードを書かずに）はつなげません。
- データベースのユーザーは SELECT の権限だけにしてください。いちばん確かな守りはこの権限です。DevBI の守り（SELECT か WITH で始まる文だけ通す、読み取り専用のトランザクション）は、その手前の守りです。たとえば Oracle では、`PRAGMA AUTONOMOUS_TRANSACTION` で書き込む関数を SELECT から呼ぶと、その書き込みは確定します。
- パスワードに `@` や `:` が入るときは、`%40`、`%3A` のように書きます。
- PostgreSQL の `timestamptz` は、接続のタイムゾーンでの時刻になります。変えるときは URL に `?options=-c%20TimeZone%3DAsia%2FTokyo` を足します。
- `devbi-serve` は、SQL Server の統合認証（ログインしている Windows のアカウントのまま、パスワードなしでつなぐ）にはまだつなげません。SELECT の権限だけの SQL Server 認証のユーザーを作るか、`?domain=` で Windows のアカウントとそのパスワードを書いてください。統合認証でつなぐときは、[ASP.NET（C#）の見本](#windows-認証で-sql-server-につなぐ)を使います。
- Oracle では、引用符で囲まない列名や別名は大文字になります（`AS amount` は `AMOUNT`）。metrics.yaml の SQL（DuckDB）は大文字と小文字を区別しないので、`amount` のまま書けます。`AS 金額` のような日本語の別名は、そのままです。
- Oracle は、接続ごとに日付の書き方（`NLS_DATE_FORMAT`）を `YYYY-MM-DD HH24:MI:SS` にします。`WHERE order_date >= :from` に `'2024-04-01'` を渡せます。
- Oracle の SQL には（23ai より前は）真偽がないので、パラメーターの `true` / `false` は `1` / `0` で渡します。
- Oracle の文字のパラメーターは `VARCHAR2` として渡るので、`CHAR(5)` の列とは、後ろの空白の分だけ一致しません（`code = :code` に `'A'` を渡しても `'A    '` に当たらない）。`TRIM(code) = :code` か、`code = CAST(:code AS CHAR(5))` と書きます。
- Oracle の `DATE` と `TIMESTAMP` は、ドライバーが DevBI のサーバーのタイムゾーンで日時にしてから読むので、夏時間のある地域では、夏時間が始まるときに飛ばされる 1 時間の値が 1 時間後になります。西暦 1〜99 年の日付は 1901〜1999 年になります（日本のタイムゾーンで動かすなら、1948〜1951 年の夏時間のほかは影響しません）。
- 同じ列名が 2 つある結果（`SELECT a.id, b.id`）はエラーにします。Oracle だけは、ドライバーが 2 つめを `ID_1` にします。

列の型は次のように受け取ります。

| データベースの型 | DuckDB での型 |
| --- | --- |
| 整数（Oracle は `NUMBER(10)` のように小数の桁が 0 のもの） | `BIGINT`（`BIGINT` に収まらない値がある列は `DOUBLE`。MySQL の `BIGINT UNSIGNED` の大きな値や、Oracle の `NUMBER(30)` など） |
| 小数（`numeric`、`decimal`、`money`、`real`、`float`、`double`、Oracle の `NUMBER(10,2)` など） | `DOUBLE` |
| 真偽（PostgreSQL の `boolean`、SQL Server の `bit`、MySQL の `BIT(1)`） | `BOOLEAN` |
| 日付 | `DATE` |
| 日時（`timestamp`、`timestamptz`、`datetime`、`datetime2`、`smalldatetime`、Oracle の `TIMESTAMP WITH TIME ZONE`） | `TIMESTAMP`（ミリ秒まで。データベースでの時刻のまま、時差は付けない） |
| そのほか（文字、`json`、時刻だけの `time`、`uniqueidentifier` など） | `VARCHAR` |
| バイナリ（`varbinary`、`RAW`、`BLOB` など） | `VARCHAR`（Base64） |

- MySQL の `BOOLEAN`（中身は `TINYINT(1)`）は整数のままです。
- SQL Server の `datetimeoffset` と、Oracle の `TIMESTAMP WITH TIME ZONE`・`TIMESTAMP WITH LOCAL TIME ZONE` は、UTC での時刻になります。
- SQL Server の `sql_variant` は中身から決めます（日時が入っていれば `TIMESTAMP`）。`FOR JSON` と `FOR XML` の結果は、1 つの文字の値です。
- MySQL の `'0000-00-00'` や、月か日が 0 の日付（`sql_mode` で許したとき）は、NULL になります。
- Oracle の `DATE` は時刻も持つので、結果の値がすべて 0:00 なら `DATE`、そうでなければ `TIMESTAMP` にします。
- Oracle の桁の指定のない `NUMBER` と、計算した列（`SUM(...)` など）は、中身から決めます（すべて整数なら `BIGINT`）。

SQLite は値と、表の列の宣言（`INTEGER`、`REAL`、`TEXT`、`DATE`、`DATETIME`、`BOOLEAN` など）から型を決めます。

- `DATE` / `DATETIME` の列の文字は、日付・日時として読みます。`Z` や `+09:00` が付いていても、書いてある時刻のままにします。
- 結果が 0 行のときや、列が全部 NULL のときは、宣言の型になります。
- `l.qty * l.unit_price` や `SUM(...)` などの計算した列には宣言がないので、中身から決めます。0 行や全部 NULL で決まらないときは DuckDB の `NULL` 型になります。`SUM()` も比較もそのまま通るので、タイルはエラーにならず空になります。
- パラメーターの整数は整数として渡します（`TEXT` の列に `code = :code` で `10` を渡すと、SQL に `code = 10` と書いたときと同じく `'10'` に当たります）。

### 毎朝のスナップショット

重い集計や、日に 1 回の更新で足りるデータは、決まった時刻に作ったものを読ませます。開くたびにデータベースへは行きません。

```sql
-- 日・地域・商品分類ごとの売上。受注日が :from 以降のもの。
-- snapshot: 06:00
SELECT o.order_date AS 受注日, c.region AS 地域, SUM(l.qty * l.unit_price) AS 金額
  FROM …
 WHERE o.order_date >= :from
 GROUP BY o.order_date, c.region
```

- `api/<名前>.sql` の先頭のコメントに `-- snapshot: 06:00` と書きます。時刻はサーバーの時計で、`-- snapshot: 06:00, 12:00` のように何回でも書けます。
- metrics.yaml の書き方は変わりません（`read_api('sales_daily', from = '2024-04-01')`）。
- 作るのは、`models/` の `read_api` で使っているものと、`dashboards/` の[レポート](#レポートパラメーターの欄とsql-の結果の表)の表と候補が、パラメーターを既定値のままで読むものです。パラメーターは `read_api` に書いた値（レポートでは既定値）で、値の組ごとに 1 つ作ります。
- レポートの表と候補は、既定値がどれも決まった 1 つの値（文字・数・真偽・`null`）のときだけ作ります。`today`・`fiscal_year_start` などの日付の言葉、`all`、複数の値があると作りません（いつもデータベースから読みます）。言葉は日によって値が変わり、`all` は候補を読むまで値が決まらないためです。パラメーターのない SQL（候補の一覧など）は 1 つ作ります。
- 中身は API の答えと同じ Arrow で、サイトの `snapshots/` に `<名前>.arrows`（パラメーターがあれば `<名前>~<16 桁>.arrows`。[ファイル名の決め方](#api-の形)）として置きます。
- ブラウザは API ではなくこのファイルを読みます。ダッシュボードの見出しの下に「データは 11月8日 6:00 の時点（毎日 6:00 に更新）」と出し、一覧には「毎日 6:00 の時点のデータ」と出します。レポートの表は、タイルの見出しの右に「11月8日 6:00 の時点」と出します。欄の値を変えるとデータベースから読み、既定値に戻すとまたファイルを読みます。「更新」を押したあとは、そのページではファイルを読みません（データベースから読み直すためのボタンなので）。
- どの SQL をファイルから読むかは、ビルドしたときに決まります。`-- snapshot:` の行を足したり消したり、`read_api` のパラメーターやレポートの既定値を変えたりしたら、ビルドし直します。
- `api/schema` の `snapshots` に、作るものの一覧が出ます（`models` にそれを読む指標ファイル、`dashboards` にそれで開くダッシュボード）。
- ファイルがないとき（`404`）は、API から読みます（そのときは「…の時点」は出しません）。API もないときは、タイルに「スナップショット（snapshots/…）がありません。サーバーで devbi-snapshot を実行するか…」と出ます。

作るのは次のどれかです。

- **`devbi-serve`**: 起動したときに、ないものと、最後の時刻より古いものを作ります。そのあとは毎日その時刻に作り直します。まだないファイルを聞かれたときは、その場で作ってから返します。`api/<名前>.sql` をファイルより後に保存したとき（列を減らした、`WHERE` を足したなど）も、次に聞かれたときと起動したときに作り直します（前の行と列を返し続けないため）。
- **`devbi-snapshot`**: いま作ります。`devbi-serve` を使わず、IIS などにサイトを置くときに、Windows のタスクスケジューラ（または cron）から毎朝動かします。
- **開発サーバー**: ファイルは作らず、聞かれるたびにデータベースから読みます。

```sh
npx devbi-snapshot --dir C:\reports\sales --out C:\inetpub\wwwroot\sales
```

| オプション | 中身 |
| --- | --- |
| `--dir` | プロジェクトのフォルダ（`api/`、`models/`、`.env` のある場所）。既定は今のフォルダ |
| `--out` | サイトのフォルダ。`<out>/snapshots/` に置く。既定は `<dir>/dist`（`@devbi/vite` の `dir` を変えたときは、ビルドの中のそのフォルダ） |
| `--max-rows` / `--timeout` / `--debug` | `devbi-serve` と同じ |
| `--require-user` | 行レベルのモードで作る（`-- access: all` の SQL のものだけ。[行レベルのモード](#行レベルのモード絞り忘れを止める)）。ファイルを配るホストを `requireUser`（C# は `DevBIOptions.RequireUser`）で行レベルのモードにしているときに付ける |
| `<名前>…` | その SQL のものだけ作る（`devbi-snapshot sales_daily`）。書かなければ全部 |

- 作れなかったものがあると、終了コードが 1 になります。前のファイルはそのまま残ります（新しいファイルは、書き終わってから置き換えます）。くわしい理由はログに出ます。
- IIS では `.arrows` も配れるように、`web.config` の `<staticContent>` に `<mimeMap fileExtension=".arrows" mimeType="application/vnd.apache.arrow.stream" />` を足します（[サーバーの設定](#5-サーバーの設定)）。
- `pnpm build` は `dist/` を作り直すので、`snapshots/` も消えます。`devbi-serve` は次に聞かれたときに作り直します。静的に置くときは、ビルドしたあとに `devbi-snapshot` を動かします。
- `devbi-serve`（起動したとき。`schedule: false` でも。それと決まった時刻）、`devbi-snapshot`、Node のホストの `createApiHandler`（最初にスナップショットを聞かれたとき）は、今は作らないスナップショットのファイル（`-- snapshot:` の行を消した SQL、`read_api` のパラメーターを変える前のもの、人で絞るようになった SQL のもの）を `snapshots/` から消し、ログに「スナップショット: 今は作らない orders.arrows を消しました」と書きます。消すのは `snapshots/` のすぐ下の `.arrows` のファイルと、1 時間より前に書きかけで残った `.tmp` のファイルだけです。読めない SQL ファイルや指標ファイルがあるあいだは、まだ `-- snapshot:` の行がある SQL のファイルは消しません（その SQL のファイルかもしれないため）。行レベルのモードで `-- access: all` がないために作らない SQL は、読めないファイルとは数えません。IIS に写すときは `robocopy /MIR`（写し先にしかないファイルを消す）を使います。
- `:user.` で絞る SQL と `-- roles:` のある SQL には、`-- snapshot:` を書けません（ファイルは全員に同じなので）。[行レベルのモード](#行レベルのモード絞り忘れを止める)では、`-- access: all` のある SQL のものだけを作ります。

### 利用者ごとに見える行を変える（行レベル制御）

ログインした人ごとに、見せてよい行だけを返します。ログインの仕組み（Windows 認証、Entra ID・Okta などの OpenID Connect、SAML）は DevBI にはなく、ホスト（ASP.NET や Next.js のアプリ、前に置いたサーバー）がログインを確かめて、だれが見ているか（利用者）を API に渡します。DevBI は、`api/*.sql` の中の `:user.region` のような名前にその人の値を入れて実行します。設計の考え方は [設計書](design/row-level-security.md) にあります。

```sql
-- 自分の地域の受注
SELECT o.order_date AS 受注日, c.name AS 顧客, c.region AS 地域, l.qty * l.unit_price AS 金額
  FROM orders o
  JOIN order_lines l ON l.order_no = o.order_no
  JOIN customers c ON c.id = o.customer_id
 WHERE o.order_date >= :from
   AND c.region = :user.region
```

- **絞り込みは、サーバーが実行する `api/*.sql` にだけ書きます。** `metrics.yaml` の `model`、`dash.json` の `filters`、パラメーターの欄は、ブラウザに届いた行の中で絞るだけなので、見せない行を守れません（開発者ツールで、届いた行はすべて見えます）。サーバーから出ていかない行は、ブラウザでどうやっても見えません。
- `metrics.yaml` と `dash.json` の書き方は変わりません。同じダッシュボードが、人ごとに違う行で動きます。
- いちばん確かな守りは、今と同じくデータベースの権限です（DevBI のユーザーは SELECT だけ）。

今は、Node のサーバー（`@devbi/server` の `createApiHandler`）、[ASP.NET（C#）](#aspnetcでログインした人を渡す)、[`devbi-serve`](#前のサーバーからユーザー名を受け取るdevbi-serve)（前に置いたサーバーからヘッダーで受け取る）、開発サーバーの「[この人として見る](#開発サーバーでこの人として見るdevusers)」、[`devbi-check` の確かめ](#行レベル制御のプロジェクトを確かめる)でこの形が動きます。Next.js の見本は、このあと足します（[設計書の作る順番](design/row-level-security.md#10-作る順番pr-の分け方)）。

#### `:user.<属性>` と `:user.id`

```sql
 WHERE c.region = :user.region
   AND o.sales_rep = :user.id
```

- `:user.id` はログインした人の ID、`:user.<名前>` はその人の属性です。ふつうのパラメーターと同じく、データベースのパラメーター（`$1`、`@p1`、`:p1`、`?`）で渡します。SQL の文字に値をつなげることはないので、値に `'` が入っていても SQL は変わりません。
- 値はサーバーだけが入れます。ブラウザから名前が `user.` で始まるパラメーターが来たら `400` です。`read_api('orders', user.region = '近畿')` のようには書けません。
- ログインしていない人には `401`（「ログインしていません」）、その属性がない人には `403`（「利用者 CORP\yamada に属性 region がありません（api/orders.sql の :user.region）」）を返し、SQL は実行しません。値が `null`、空の文字、空白だけの属性も、ないものとして `403` です（`(:user.region IS NULL OR …)` で全部の行が出てしまうのを防ぐため。Oracle は空の文字を `NULL` として扱います）。
- 属性の名前は、大文字と小文字を区別しません（`:USER.Region` も同じ）。`user` のところは半角の英字だけで比べます。`:user_id` や `:username` は、ブラウザが値を送るふつうのパラメーターです。
- 属性は 1 つの値（文字・数値・真偽）だけです。担当の地域が複数ある、のようなときは、権限の表を作って JOIN します（下の「よくある書き方」）。`',' || :user.regions || ',' LIKE …` のように文字でつないだ一覧にはしません（`%` や `_` を含む値、空の一覧で壊れます）。

#### `-- roles:` と `-- access: all`

```sql
-- 給与の明細。経理と管理者だけ。
-- roles: 経理, CORP\Managers
-- access: all
SELECT …
```

```sql
-- 商品のマスタ。ログインした人は全員、全部の行を見てよい。
-- access: all
SELECT code AS 商品コード, name AS 商品名 FROM products
```

- `-- roles:` に書いた役割のどれかを持つ人だけが、その SQL を読めます。ほかの人には `403` を返し、`api/schema` の一覧にも出しません。区切りは `,`（`、` も可）。名前は完全に一致したときだけ通します（大文字と小文字も区別します。Windows のグループのように区別しない名前は、ホストがそろえて渡します）。
- `-- access: all` は「この SQL は人で絞らない（ログインした人には全部の行を返す）」と、わざと決めたしるしです。書けるのは `all` だけです。`:user.` と同じファイルには書けません（どちらのつもりかわからないので）。
- どちらも、`-- connection:` と同じく、ファイルの先頭から続く `--` のコメントの中に書きます。
- 書き間違いで、守ったつもりの決まりが黙って効かなくなるのを防ぐため、次はエラーです（`api/schema` のそのデータセットの `error` と、`api/query` の `400`）: `-- role:`・`-- acess:` のような近い書き間違い、`:` のない `-- roles 経理`・`-- access all`、全角の `ｒｏｌｅｓ`・`：`、`--` のすぐあとでない `roles:`・`access:`（`--- roles:`、`-- @roles:`、`-- ※roles:`、説明の文の途中）、中身のない `-- roles:`、`all` 以外の `-- access:`、2 つ目の `-- roles:`・`-- access:`、先頭のコメントより後ろ（SQL の中や `/* … */` の中）の `roles:`・`access:`。説明の文が `-- Roles of …` で始まるときや、文の中に `access:` があるときも、この決まりに当たるので、言い回しを変えます。`--` のあとの空白は全角でもかまいません。`:` のない `access` は、ふつうの説明（`-- Access log`）として読みます（`-- access: all` を書き忘れても、断るほうに倒れるだけなので）。
- `-- roles:` と `-- access:` を知らない古いサーバー（アプリにコピーしたままの C# など）は、この行をただのコメントとして読み、だれにでも読ませます。置いた先のサーバーの `api/schema` に `"access": 1` があるかを確かめます。特に見せたくない SQL は、役割の確かめを SQL にも書いておくと、古いサーバーでも止まります（`AND EXISTS (SELECT 1 FROM devbi_user_roles r WHERE r.login = :user.id AND r.role = '経理')`）。

#### 行レベルのモード（絞り忘れを止める）

いちばん起こりやすい事故は、あとから足した `api/*.sql` で絞り忘れることです。そこで、プロジェクトが**行レベルのモード**のときは、次の決まりにします。

1. **すべての** `api/*.sql` に、`:user.` か `-- access: all` が要ります。どちらもないファイルは実行せず、`400` と「api/x.sql は、だれにどの行を見せるかが書いてありません。:user.… で絞るか、全員に全部の行を見せるなら -- access: all を書いてください（行レベルのモード: …）」を返します。`:user`（点なし）も、`:user.id` の書き間違いとしてエラーです。
2. **すべての**リクエスト（`api/schema`、`api/query`、`snapshots/`、ホストが呼ぶ `run`）に、ログインが要ります。利用者がなければ `401` です。ホストが利用者を渡し忘れても、行が出ていくことはありません。C# の API では `snapshots/` は IIS などが静的なファイルとして配るので、サイトのログインで守ります（[ASP.NET（C#）でログインした人を渡す](#aspnetcでログインした人を渡す)）。

行レベルのモードになるのは、次のどれかのときです。メッセージの最後の（ ）に、どれでなったかが出ます。

- **ホストの設定で決めたとき**（勧める形）: `createApiHandler({ requireUser: true })`（C# は `DevBIOptions.RequireUser = true`、`devbi-serve` と `devbi-snapshot` は `--require-user`）。ファイルを消したり書き間違えたりしても外れないので、本番では必ず付けます。
- **プロジェクトのファイルが行レベル制御を使っているとき**: `api/*.sql` のどれかの文字に `:user.` があるか、`--` のコメントの中に `roles:` か `access:` があるか（全角の文字と `：` も半角として読みます）、`access/` フォルダがあるとき。SQL として読んだ結果ではなく、ただの文字の検索で決めます（引用符の中や SQL の後ろのコメントでもモードにします。迷ったら守る側に倒すため）。`:` のない `-- Access log` のような説明では、モードになりません。

ホストが利用者を渡しているのに、どちらでもないときは、サーバーのログに 1 回だけ「利用者を受け取っていますが、行レベルのモードになっていません…」と書きます。

この決まりで止められるのは「書き忘れ」だけです。`SELECT :user.id AS 見ている人, …` のように、`:user.` を使っていても絞っていない SQL は止められないので、SQL はレビューします。

#### ホストから利用者を渡す

```ts
import { createApiHandler } from "@devbi/server";

const api = createApiHandler({ dir, requireUser: true });

// node:http や Express: ログインを確かめたあとで
await api.handle(req, res, { user: { id: req.user.id, roles: req.user.roles, attrs: { region: req.user.region } } });

// Web 標準の Request（Next.js の route.ts など。「Next.js でログインした人を渡す」の節）
const response = await api.fetch(request, { user });

// SQL を 1 つ実行する（テストや自分のジョブ）
await api.run("orders", { from: "2024-04-01" }, { user });
```

| 項目 | 中身 |
| --- | --- |
| `id` | 利用者の、**あとから変わらない、ほかの人が名乗れない** ID（文字）。SQL では `:user.id`。Entra ID なら `oid`、ほかの OpenID Connect なら `sub`、Windows 認証ならアカウント名（`CORP\yamada`）。メールアドレスは、本人が変えられたり確かめられていなかったりするので勧めません。前後の空白は除き、空ならログインしていない人です |
| `roles` | 役割（文字の配列）。`-- roles:` と比べます。Windows や Entra ID のグループは、属性ではなく役割として渡します |
| `attrs` | 属性（`{ 名前: 値 }`）。SQL では `:user.<名前>`。値は文字・数値・真偽。`null`・空の文字・空白だけは「その属性はない」です。`undefined` は渡していないのと同じです（`access/user.sql` の値を使います）。名前は文字・数字・`_`（`id` は使えません） |

- `user` を渡さない（`undefined` か `null`）のは、ログインしていない人です。
- 形の違うもの（`id` が文字でない、`attrs` に `id` がある、など）を渡すと、ホストの書き間違いとして `500` と、そのわけを返します。
- `api/query` の答えは、今と同じ `Cache-Control: no-store` です（人によって中身が違うので、どこのキャッシュにも残しません）。
- サーバーのログの 1 行に、利用者の ID が付きます（`CORP\yamada api/orders.sql: 1,234 行、85 ms`）。だれが何を読んだかの記録になります。
- 同じオリジンの API なら、アプリの Cookie や Windows 認証がそのまま API に届くので、ホストはそこから利用者を作ります。ほかのオリジンの API には Cookie が送られないので、行レベル制御は同じオリジンの API でだけ使えます。
- ページを読み込み直さずに利用者が変わるアプリ（SPA でログアウトして、別の人でログインする）では、ページの中に前の人の行が残ります。ログアウトしたら、ページを読み込み直します。
- `{ user }` と一緒に `signInHint` を渡すと、ログインしていないときの `401` のメッセージの（ ）に入ります（`{ user, signInHint: "社内ポータルからログインします" }` → 「ログインしていません（社内ポータルからログインします）」）。タイルにそのまま出ます。

#### ASP.NET（C#）でログインした人を渡す

```csharp
var api = new DevBIApi(new DevBIOptions { Directory = ..., Connect = ..., RequireUser = true });

// ASP.NET Core。ログインした人（HttpContext.User）が、そのまま利用者になる
app.MapDevBIApi("/reports", api).RequireAuthorization();

// OpenID Connect（Entra ID）などで、ID にするクレームを決めるとき
app.MapDevBIApi("/reports", api, user: context =>
{
    var id = context.User.FindFirst("http://schemas.microsoft.com/identity/claims/objectidentifier")?.Value;   // Entra ID の oid
    if (id == null) return null;   // ログインしていない
    var user = new DevBIUser { Id = id, IsInRole = context.User.IsInRole };
    // クレームがないときは足さない（null は「その属性はない」で、access/user.sql の値も使わない）
    if (context.User.FindFirst("region") is { } region) user.Attributes["region"] = region.Value;
    return user;
}).RequireAuthorization();
```

- `user` を書かなければ、`MapDevBIApi` は `HttpContext.User` から、ID を `User.Identity.Name`、役割を `User.IsInRole` にして渡します。Windows 認証なら `CORP\yamada` と AD のグループです（`-- roles:` の名前の比べ方は `IsInRole` のとおり）。ログインしていない人（`IsAuthenticated` でない）は、利用者なしです。OpenID Connect では、`Identity.Name` にどのクレームが入るかがアプリの設定（`NameClaimType`）で変わるので、上のように `user` で変わらない ID のクレームを選びます。
- `DevBIUser` の `Id`・`IsInRole`・`Attributes` は、Node の `id`・`roles`・`attrs` と同じ決まりです（上の表）。役割は一覧ではなく `IsInRole(名前)` で聞きます（Windows のグループは数が多いため）。`Attributes` にない名前は、[`access/user.sql`](#利用者の属性と役割を表から引くaccessusersql) の値を使い、`null` を入れた名前は「その属性はない」です。
- `DevBIOptions.RequireUser = true` で行レベルのモードにします（Node の `requireUser`）。`DevBIOptions.UserCache` は `access/user.sql` の結果を覚えておく時間です（既定 60 秒、`TimeSpan.Zero` で毎回読む）。
- **サイト全体にログインをかけます。** C# の API は `snapshots/` を配らず、`snapshots/` と `data/` のファイルは IIS や `UseStaticFiles` が静的なファイルとして配るので、API の `401` はそこには届きません。ASP.NET Core では、どこにも決まりのないリクエストにもログインを求め（`FallbackPolicy`）、`UseStaticFiles` を `UseAuthorization` のあとに置きます。IIS では匿名認証を無効にします（[社内に公開する](deploying.md#aspnet-core)）。
- C# の API はスナップショットを作らないので、`devbi-snapshot` をタスクスケジューラで動かします（[スナップショット](#毎朝のスナップショット)）。`RequireUser = true` にしたら、`devbi-snapshot` にも `--require-user` を付けます。付けないと、プロジェクトのファイルだけでは行レベルのモードにならないとき、`-- access: all` のない SQL のスナップショットも作ってしまい、IIS がそれをログインした人のだれにでも配ります。
- WebForms・MVC 5 の `DevBIHttpHandler` も、`HttpContext.User` から同じように作ります。作り方を変えるときは、`DevBIHttpHandler` を継承して `UserOf(HttpContext)` を書き換え、`web.config` にはその型を書きます。
- ホストが自分で SQL を実行するときは `api.RunAsync(name, parameters, user)`、ほかの Web の仕組みにつなぐときは `ApiRequest.User`（と、`401` の（ ）に入る `ApiRequest.SignInHint`）に入れます。
- メッセージ、`401` の `"access": 1`、`api/schema` の絞り込みと `"user"`、ログの ID は Node と同じです。`:user.`・`-- roles:`・`-- access:` の読み方が Node と同じことは、`packages/server/test/fixtures/sqlserver-cases.json` の同じ例で両方を確かめています。
- **`DevBI.Server` の `.cs` をアプリにコピーして使っているときは、コピーを新しくします（`Access.cs` が増えました）。** 古いコピーは `-- roles:` と `-- access:` をただのコメントとして読み、だれにでも読ませます。置いたあとに `devbi-check --url` で確かめられます（[行レベル制御のプロジェクトを確かめる](#行レベル制御のプロジェクトを確かめる)）。
- **IIS の Windows 認証で人ごとに行を変えるなら、この形を勧めます。** ログインした人を、何も足さずにそのまま受け取れるからです。

#### 前のサーバーからユーザー名を受け取る（`devbi-serve`）

`devbi-serve` はログインの仕組みを持たないので、前に置いた nginx・oauth2-proxy などが確かめたユーザー名を、ヘッダーで受け取ります。

```sh
npx devbi-serve --dir . --user-header X-DevBI-User
```

- ヘッダーの値が `:user.id` になります。役割と属性は [`access/user.sql`](#利用者の属性と役割を表から引くaccessusersql) から引きます。`--user-lowercase` で小文字にそろえます（Windows のアカウント名は、大文字と小文字が人や端末で変わることがあるため）。そのときは、`access/user.sql` の表のログイン名や、`:user.id` と比べる列も小文字で入れておきます（または SQL で `LOWER(u.login) = :user.id`）。全角の英字や K（ケルビンの記号。小文字にすると k）のような、ふつうと違う形の文字が入った名前は、ほかの人の名前と同じになることがあるので `400` で断ります
- `--user-header` を付けると、行レベルのモードです（ファイルを消したり書き間違えたりしても外れません）。`:user.` も `-- access: all` もない SQL は、だれにも返しません
- 信じるのは、`--trusted-proxy` の IP アドレス（既定は `127.0.0.1` と `::1`）からつながってきたリクエストのヘッダーだけです。`X-Forwarded-For` は見ません。ほかからのリクエストのヘッダーは使わず、ログインしていない人として `401` を返し、ログに書きます（同じ相手は 1 分に 1 回、全部で 1 分に 10 件まで）。`::ffff:10.0.0.5` は `10.0.0.5` として読みます。IPv4 のアドレスをすべて含んでしまう IPv6 の範囲（`::/8` など）と、`fe80::1%eth0` のようなゾーン付きのアドレスはエラーです。社内のほかのパソコンから `devbi-serve` に直接つないで、ヘッダーでほかの人になるのを止めるためです
- `127.0.0.1` を信じると、そのコンピューターで動くほかのプログラムや、リモート デスクトップでログインした人も信じることになります。サーバーをほかの用途と分けられないときは、`--proxy-secret-file` で合言葉を足し、前のサーバーが `X-DevBI-Proxy-Secret` ヘッダーに入れます。合言葉は半角の英数字と記号で書きます（UTF-8 で保存したファイル。全角の文字や UTF-16 のファイルはエラー）。合言葉のファイルと、合言葉を書いた前のサーバーの設定ファイルは、サービスのアカウントと管理者だけが読めるようにします
- 同じヘッダーが 2 つあるリクエストと、値に `,` があるリクエスト（2 つの値を 1 行にまとめたもの）は `400` で断ります（前のサーバーが、ブラウザから来たヘッダーを上書きせずに足しているため）。値が空や空白だけなら、ログインしていない人です（`401`）。値は UTF-8 で読みます（UTF-8 でなければ `400`）。前後の半角の空白とタブは除きます（全角の空白などは、名前の一部のまま）
- **前のサーバーは、ブラウザから来た同じ名前のヘッダーを、必ず消すか上書きします。** そうしないと、利用者が自分でヘッダーを付けて、ほかの人になれます。nginx の `proxy_set_header` は上書きします（ただし `location` の中に `proxy_set_header` を 1 つでも書くと、外側のものを引き継がないので、`devbi-serve` に送る `location` ごとに書きます）。IIS の ARR の転送（[deploying.md の例](deploying.md#前に-iis-や-nginx-を置く)）は、ブラウザから来たヘッダーをそのまま渡すので、そのままでは `--user-header` を付けません。IIS の Windows 認証で人ごとに行を変えるなら、ASP.NET のアプリに埋め込む形にします
- ヘッダーを見るのは API のリクエストだけです。サイトのファイル（`dist/`）は、だれにでも同じものを返します
- 置き方の例（nginx と oauth2-proxy）は [deploying.md](deploying.md#ログインした人ごとに見える行を変える) にあります

#### 開発サーバーで、この人として見る（`devUsers`）

```ts
// vite.config.ts
devbi({
  devUsers: {
    yamada: { id: "CORP\\yamada", roles: ["営業"], attrs: { region: "関東" } },
    suzuki: { roles: ["営業"], attrs: { region: "近畿" } },
    admin: { roles: ["管理"] },
  },
});
```

- `devUsers` を書くと、開発サーバー（`vite`）のダッシュボードの上と一覧に「表示する利用者 （ログインなし）▾」が出ます。選ぶとページを読み込み直し、API がその人として答えます（Power BI の「ロールとして表示」と同じ使い方）。前の人の行はページに残りません。選んだ人はブラウザに一つです。ほかのタブで選び直すと、前のタブも、戻ったときに読み込み直します（同じパソコンのほかの開発サーバーとも同じ選択です）。
- 最初は「（ログインなし）」で、行レベルのモードのプロジェクトでは、タイルに「API の orders を読めません（401）: ログインしていません（開発サーバーのダッシュボードの右上の『表示する利用者』で選びます）」と出ます。埋め込み（`embed`）や自作の `<Dashboard>` のページには選ぶ欄がないので、ダッシュボードのページで選んでから開きます。
- 形はホストが渡す利用者と同じ `{ id, roles, attrs }` です（[ホストから利用者を渡す](#ホストから利用者を渡す)）。`id` を書かないと、`devUsers` の名前（`suzuki`）が `:user.id` になります。`attrs` を書かない人は、`access/user.sql` があればそこから引きます（開発用のデータベースに表があれば）。形が違うと、開発サーバーが起動しません（「devbi: devUsers の yamada: …」）。名前は空でない文字で書きます。
- 選んだ人は、Cookie（`devbi-dev-user`）で開発サーバーに伝えます。開発サーバーはこの Cookie を、**開発サーバーを動かしているパソコンで開いたページからだけ**読みます（GUI エディタの保存と同じ確かめ方）。`vite --host` でほかのパソコンから開いた人が Cookie を自分で付けても、だれにもなれません（`.env` のデータベースを読まれないため）。
- 「このパソコンから」は、開発サーバーへのつながりがこのパソコンから来ていることです。プロキシーやトンネルを通ったしるしのヘッダー（`X-Forwarded-For`・`Forwarded`・`Via` など）があるリクエストの Cookie は読みません。`server.allowedHosts: true` のときは、localhost か IP アドレスで開いたページの Cookie だけを読みます（ほかのサイトが自分の名前をこのパソコンに向けて読むのを止めるため）。それでも、ターミナルサーバーのように何人もが使うパソコンでは、ほかの人もこのパソコンからつなげます。開発サーバーは、自分だけが使うパソコンで動かします
- `devUsers` の名前・ID・役割・属性はページに入るので、`vite --host` では、ほかのパソコンで開いたページにも見えます（選んでも読めません）。実在の人の情報は書かず、開発用の人を書きます
- `vite preview`、ビルドしたサイト、`devbi-serve`、C# は、この Cookie も `devUsers` も読みません。本番では、ホストがログインした人を渡します。
- 見本: `examples/sales/e2e/rls/`（`api/orders.sql` が `:user.region` で絞る小さなプロジェクト）を、`examples/sales` で `pnpm exec vite --config e2e/rls.vite.config.ts` で開きます（<http://127.0.0.1:5180>）。

#### 利用者の属性と役割を表から引く（`access/user.sql`）

ホストが `id` だけを渡すとき（Windows 認証のユーザー名だけ、など）は、属性と役割をデータベースの表から引きます。

```sql
-- 利用者の属性。:user.id はログイン名（CORP\yamada）。
-- connection: hr
SELECT u.region AS region, u.dept AS dept, u.roles AS roles
  FROM devbi_users u
 WHERE u.login = :user.id
```

- プロジェクトの `access/user.sql` に置きます。`api/` の外なので、ブラウザから名前で呼ばれることはありません。開発サーバーは `access/` のファイルをブラウザに配らず（`403`）、`pnpm build` も `dist/` に入れません。`access/` フォルダがあると、プロジェクトは行レベルのモードになります。
- `api/*.sql` と同じ決まり（SELECT か WITH の文 1 つ、読み取り専用、`-- connection:`）で実行します。使えるパラメーターは `:user.id` だけで、`:user.id` で行を選ぶことが要ります。
- 結果が 1 行なら、列が属性になります（列名は大文字と小文字を区別しない。`id` という列は使えません）。`roles` という列は、`,` で区切って役割にします。0 行なら、表には属性も役割もない人です。2 行以上なら `500` です（どちらの行の人か決められないため）。
- ホストが渡したものと両方あるときは、役割はどちらかにあれば持っていて、属性はホストが渡したものが先です。ホストが同じ名前で `null` や空を渡したら、その属性はありません（表の値も使いません）。`undefined`（`{ region: claims.region }` で、その値がないとき）は渡していないのと同じで、表の値を使います。
- 使うのは、SQL が `:user.id` のほかの属性か `-- roles:` を使うときだけです。結果は `createApiHandler({ userCacheMs })` の間（既定は 60,000 ミリ秒 = 60 秒）覚えておきます。表で役割を外しても、その間は前の役割のままです。
- ユーザー名の大文字と小文字は、SQL ごとに `LOWER()` を書かず、ホストがそろえて渡します。

#### よくある書き方

```sql
-- 担当の地域が 1 つ
 WHERE c.region = :user.region

-- 担当の地域が複数（権限の表を作って JOIN する）
 WHERE c.region IN (SELECT r.region FROM devbi_user_regions r WHERE r.login = :user.id)

-- 管理者は全部（全部を見てよい人も、SQL に書いて決める）
 WHERE c.region IN (SELECT r.region FROM devbi_user_regions r WHERE r.login = :user.id)
    OR EXISTS (SELECT 1 FROM devbi_admins a WHERE a.login = :user.id)

-- 自分の担当の受注だけ
 WHERE o.sales_rep = :user.id
```

- 「集計は見せるが明細は見せない」は、サーバーの SQL で `GROUP BY` して明細を送らないことでしか守れません（`-- access: all` を付けた集計の SQL にします）。ブラウザに届いた行は、探索のタイルや開発者ツールでそのまま見えます。
- 権限の表と比べる列（`login` など）が、大文字と小文字・全角と半角・アクセントを区別しない照合順序（SQL Server の `Japanese_CI_AS`、MySQL の `utf8mb4_0900_ai_ci` など）だと、`ｙａｍａｄａ` が `yamada` と一致します。利用者が自分で名前を決められる ID を使うときは、区別する照合順序の列にするか、変わらない ID を使います。

#### 行レベル制御の外にあるもの

- `data/` の Excel・CSV と、スナップショットのファイルは、だれが読んでも同じファイルです。人で絞る SQL（`:user.`、`-- roles:`）には `-- snapshot:` を書けず、行レベルのモードでは `-- access: all` の SQL のスナップショットだけを作ります（[毎朝のスナップショット](#毎朝のスナップショット)）。サイト全体にログインをかけて守ります。
- Malloy・SQL・探索のタイル、自作タイル、Excel・PDF・CSV への書き出しは、ブラウザに届いた行から作るので、そのままで人ごとの行になります。

### データベースに書き込む（書き戻し）

画面から自社のデータベースに書き込むときは、サーバーに置いた `actions/<名前>.sql` に、書き込む文を 1 つ書きます（1 つのファイルが 1 つの操作）。ブラウザが送るのは、操作の名前とパラメーターの値だけです。読み取りの `api/*.sql` とは、フォルダ（`actions/`）、口（`POST …/api/action`）、データベースのユーザー（`DEVBI_WRITE_DB`）を分けます。`actions/` がなければ、今までと同じ読み取りだけのサーバーです。設計の考え方は [設計書](design/write-back.md) にあります。

Node のサーバー（`createApiHandler`、`devbi-serve`、開発サーバー）は SQLite・PostgreSQL・SQL Server・Oracle・MySQL に、ASP.NET（C#）のサーバーは SQL Server に書けます（[ASP.NET で書き込む](#aspnet-で書き込む書き戻し)）。画面の部品は [表の行のボタンと入力のタイル、予定表](#画面から書き込む表の行のボタンと入力のタイル) です。

```sql
-- 訪問の結果を入れる。担当の本人だけ。
-- param: id integer hidden
-- param: version integer hidden
-- param: result text label=結果 values=visit_results
-- param: note text label=メモ optional max=400
-- roles: 営業
-- expect: 1
UPDATE visits
   SET result = :result, note = :note, version = version + 1, updated_by = :user.id
 WHERE id = :id AND version = :version AND owner = :user.id
```

```json
POST …/api/action
{ "name": "visit_result", "params": { "id": 12, "version": 3, "result": "受注見込み", "note": "来週に正式な見積" } }
→ 200 { "rows": 1 }
```

- **守れるのはサーバーだけです。** 画面でボタンを隠しても、ブラウザの開発者ツールからはどんな名前と値でも送れます。だれが・どの行に・どんな値で書けるかは、`-- roles:`、パラメーターの確かめ、SQL の `WHERE` で決めます。
- いちばん確かな守りは、書き込み用のデータベースのユーザーの権限です（入力用の表への INSERT・UPDATE と、決めたストアドプロシージャの EXECUTE だけを与える）。下の確かめは、うっかりを止めるためのものです。

#### 先頭のコメント

`api/*.sql` と同じく、ファイルの先頭から続く `--` のコメントに書きます。SQL や `/* */` よりあとに書くとエラーです。

| 行 | 中身 |
| --- | --- |
| （ふつうの文） | 操作の説明。`api/schema` に出る |
| `-- param:` | パラメーター（[パラメーターの型](#パラメーターの型---param)と同じ書き方）。**SQL のパラメーターはすべて、この行で型を書きます**（ない名前はエラー）。書き戻しでは `max` と `min` も書ける（下） |
| `-- roles:` | この操作をしてよい役割（`営業, 営業課長`）。**必ず書きます。** ログインした人ならだれでもよいときも、`-- roles: *` とわざと書きます（`*` はほかの役割と一緒には書けません） |
| `-- expect:` | 変わるはずの行の数（下）。UPDATE・DELETE・MERGE では必ず書きます |
| `-- log:` | `no-values` で、記録にパラメーターの値を書かない（名前だけ）。個人の情報を入れる操作に |
| `-- connection:` | 接続先の名前。`-- connection: erp` は `DEVBI_WRITE_DB_ERP` を使います |

`-- snapshot:`、`-- key:`、`-- access:` は書けません（エラー）。`-- expct:` のような書き間違い、全角で書いたものもエラーです（読まれずに素通りしないように）。

#### 書ける文

1 つのファイルに 1 つの文です。最初の言葉で決めます。

| 最初の言葉 | データベース | 中身 |
| --- | --- | --- |
| `INSERT` | すべて | 新しい行（`INSERT … VALUES`、`INSERT … SELECT`、`ON CONFLICT`・`ON DUPLICATE KEY UPDATE` も） |
| `UPDATE` | すべて | 行を変える。`WHERE` が要る |
| `DELETE` | すべて | 行を消す。`WHERE` が要る |
| `MERGE` | SQL Server・Oracle・PostgreSQL 15 以上 | あれば変え、なければ足す |
| `CALL` | PostgreSQL・Oracle・MySQL | ストアドプロシージャを呼ぶ |
| `EXEC` / `EXECUTE` | SQL Server | ストアドプロシージャを呼ぶ（`EXEC dbo.approve_visit @id = :id`） |

断るもの（引用符とコメントの外にあればエラー。同じ名前の列は `"drop"` のように引用符で囲みます）:

- 表の形と権限を変える言葉: `CREATE`、`ALTER`、`DROP`、`TRUNCATE`、`RENAME`、`GRANT`、`REVOKE`、`DENY`
- トランザクションを自分で動かす言葉: `BEGIN`、`COMMIT`、`ROLLBACK`、`SAVEPOINT`（DevBI が始めて、確定します）
- 文字から SQL を作って実行するもの: `EXEC (…)`・`EXEC '…'`、`sp_executesql`・`sp_execute`・`sp_prepexec` などと `sp_cursor`・`sp_MSforeach` で始まる名前、`EXECUTE IMMEDIATE`、`PREPARE`
- 外に出るもの、サーバーを動かすもの: `OPENROWSET`、`OPENDATASOURCE`、`OPENQUERY`、`xp_`・`sp_OA` で始まる名前、`sp_configure`、`sp_start_job`、`sp_addlinkedserver` など、`USE`、`SHUTDOWN`、`KILL`、`BACKUP`、`RESTORE`、`DBCC`、`ATTACH`、`PRAGMA`、`LOCK`、`DECLARE` など。名前は、`master.dbo.xp_cmdshell` のように点のあとでも、`[sp_executesql]` のように引用符で囲んでも断ります
- `SELECT … INTO`、`RETURNING … INTO`、2 つ目の文（`;` のあとの文や、SQL Server の `;` なしで続けた `UPDATE … DELETE …`。`INSERT`・`UPDATE`・`DELETE`・`MERGE`・`CALL`・`EXEC` は文の最初にだけ書けます。MERGE の `THEN UPDATE` や `ON CONFLICT DO UPDATE` は別です。`INSERT … EXEC` も断ります）
- SQL Server では、括弧の外の `SET`（UPDATE の最初の `SET` と、MERGE の `UPDATE SET` は別）、`SELECT`（`INSERT … SELECT` の最初と、`UNION` などのあとは別。`INSERT … VALUES (…)` のあとは別の文です）、`IF`・`WHILE`・`WAITFOR`・`PRINT`・`RAISERROR`・`RETURN`・`TRIGGER`・`ADD`・`END CONVERSATION` などの文を始める言葉も断ります。`SEND`・`RECEIVE` は、`SET`・`WHERE`・`,`・`=` などのあと（列の名前）でなければ断ります。SQL Server は `;` がなくても、続けて書いた文をすべて実行するためです
- SQL Server では、文が終わりうるところのあとの `(SELECT …)` も 2 つ目の文として断ります（`… WHERE id = 1 (SELECT …)`。数、文字、パラメーター、`[名前]`、`)`、`NULL`、`END`、`DEFAULT` などのあと）。`= (SELECT …)`、`IN (SELECT …)`、`ISNULL((SELECT …), 0)` のような副問い合わせと関数の引数、`INSERT INTO t (a, b) (SELECT …)` は書けます
- SQL Server が読むとおりに区切って確かめます: 数のすぐあとの言葉（`1DROP` は 1 と DROP、`1e1SELECT` は 1e1 と SELECT、`0xTRUNCATE` は 0x と TRUNCATE）、お金の記号のあと（`$1DELETE`、`¥DELETE`）、SQL Server が空白と読む U+0085・U+200B（見えない空白）のあとの言葉も 1 つの言葉です。読み取りの確かめ（`api/*.sql`）も同じです
- `WHERE` のない `UPDATE`・`DELETE`（全部の行を変えたいときも `WHERE 1 = 1` とわざと書きます）

込み入った処理（2 つ以上の表を順に変える、在庫を引き当てる）は、データベースの側のストアドプロシージャに書いて、`CALL` か `EXEC` で呼びます。書き込みのユーザーに、表の権限ではなくプロシージャの EXECUTE だけを与える形もとれます（[データベースごとの権限](deploying.md#書き込み用のデータベースのユーザー)）。PostgreSQL では、整数のパラメーターは `bigint` で渡るので、`integer` の引数のプロシージャは `CALL schedule_note_set(CAST(:id AS integer), :note, :user.id)` と書きます（書かないと「procedure … does not exist」）。

#### パラメーター

- 型の確かめは読み取りと同じです。合わない値は `400` です。複数の値（`integer[]`）は `IN (:ids)` の形でだけ使えます（まとめて承認する、など）。
- `max` と `min` を書けます。`text` は文字の数（`max` の既定は 4,000。`max=50000` まで）、`integer`・`number` は値の範囲、`date`・`datetime` は日付の範囲（`min=2026-04-01` の形。`today` などの言葉は使えません）です。合わない値は `400`。`boolean` には書けません。
- 文字の数は、読み取りと同じく JavaScript の数え方です。絵文字や一部の漢字（𠮷 など）は 2 文字と数えます。SQL Server の `nvarchar(50)` と同じ数え方なので、列の長さと同じ `max=50` で、データベースが長すぎると断ることはありません。
- `optional` のないパラメーターに `null`、空の文字、空白だけの文字が来たら `400` です。`optional` のものは、送らなくても、空の文字や空白だけの文字でも NULL になります（数や日付のパラメーターも。フォームの空の欄のため）。
- **`values=` の候補を、サーバーでも確かめます。** 候補のデータセット（`api/<名前>.sql`）を、同じ利用者として読み、その 1 列目にない値は `400` です。候補のデータセットにパラメーターがあるときは、サーバーでは確かめられないので確かめません。SQL の側で確かめます（`AND EXISTS (SELECT 1 FROM visit_results WHERE code = :result)`、か外部キー）。
- `:user.id` と `:user.<属性>` は、[行レベル制御](#user属性-と-userid)と同じく、ログインした人の値です。ブラウザからは送れません（`user.` で始まる名前は `400`）。`:user` そのものは、`:user.id` の書き間違いとしてエラーです。

#### 変わる行の数（`-- expect:`）と、2 人が同時に直したとき

実行したあと、変わった行の数が `-- expect:` に合わなければ、**取り消して（ロールバック）** `409` を返します。

| 書き方 | 意味 |
| --- | --- |
| `-- expect: 1` | ちょうど 1 行 |
| `-- expect: 0-1` | 0 行か 1 行（あれば変える） |
| `-- expect: 1+` | 1 行以上 |
| `-- expect: any` | 何行でもよい（わざと決めない） |

- `2` や `0-5` のような数も書けます。
- 1 行の `INSERT … VALUES (…)` は、書かなければ `1` です。`INSERT … SELECT`、`ON CONFLICT`、`ON DUPLICATE KEY UPDATE`、`INSERT OR IGNORE`・`INSERT IGNORE`、2 行以上の `VALUES` は、行の数が決まらないので書きます。UPDATE・DELETE・MERGE は、書かなければエラーです。
- `CALL`・`EXEC` には書けません（データベースが変わった行の数を正しく返さないため）。確かめはストアドプロシージャの中に書き、合わなければエラーを出します（下）。答えに `rows` はありません。
- **同時に直したとき**は、版の列で止めます。表を読むときに `version` も読み、操作に渡して `WHERE … AND version = :version` で書き、`version = version + 1` で進めます。別の人が先に直していれば変わる行が 0 になり、`-- expect: 1` で止まります。行が本人のものでない（`AND owner = :user.id`）ときも同じです。
- PostgreSQL と SQLite の `ON CONFLICT … DO UPDATE` は、足しても変えても 1 行です。MySQL の `ON DUPLICATE KEY UPDATE` は、変えた行を 2 と数えます（`-- expect: 1+`）。`MERGE` は、足した行と変えた行の数です。

#### 利用者に見せるエラー

データベースのエラーは、読み取りと同じく、ブラウザには短い文だけを返し、くわしいことはサーバーのログに書きます。ただし、SQL やストアドプロシージャが**わざと出したエラーの文は、そのまま利用者に見せます**（`422`）。入力の決まりを、データベースの側で書けます。

| データベース | わざと出すエラー |
| --- | --- |
| PostgreSQL | `RAISE EXCEPTION 'この日はもう予約があります';`（SQLSTATE `P0001`） |
| SQL Server | `THROW 50001, N'この日はもう予約があります', 1;`、`RAISERROR(N'…', 16, 1)`（エラー番号 50000 以上） |
| Oracle | `RAISE_APPLICATION_ERROR(-20001, 'この日はもう予約があります');`（-20000〜-20999。後ろの `ORA-06512` などの行は見せません） |
| MySQL・MariaDB | `SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'この日はもう予約があります';` |
| SQLite | トリガーの中の `RAISE(ABORT, 'この日はもう予約があります')` |

表の決まりに合わないときも `422` で、決まった文にします: 同じキーの 2 つ目は「同じものがもうあります」、外部キーは「関係するデータと合いません（ないものを指しているか、ほかのデータから使われています）」、`CHECK` は「値がデータベースの決まりに合いません」（データベースの文はサーバーのログに）。SQLite の外部キーは、書き込み用の接続で確かめます。

- MySQL の `SIGNAL` は、`SET MYSQL_ERRNO = 5001` のように番号を決めても、SQLSTATE が `45000` なら `422` です。
- 番号だけで見分けるので、データベースやそのパッケージが出す、その番号の範囲のエラー（SQL Server の 50000 以上、Oracle の -20000〜-20999）も、その文のまま見せます。

#### 接続先（`DEVBI_WRITE_DB`）

| 接続 | 変数 | データベースのユーザーに与える権限 |
| --- | --- | --- |
| 読み取り | `DEVBI_DB`、`DEVBI_DB_<名前>` | SELECT だけ |
| 書き込み | `DEVBI_WRITE_DB`、`DEVBI_WRITE_DB_<名前>` | 入力用の表への INSERT・UPDATE（要るときだけ DELETE）、決めたストアドプロシージャの EXECUTE。SELECT は `WHERE` で読む表（列）だけ（`WHERE` のある UPDATE・DELETE には要ります。データベースごとの例は [deploying.md](deploying.md#書き込み用のデータベースのユーザー)） |

- `actions/*.sql` は、書き込み用の変数だけを使います。**`DEVBI_DB` には戻りません。** その変数がなければ、その操作は使えません（`api/schema` に出さず、呼ぶと `404`。サーバーのログに 1 度だけ理由を出す）。ASP.NET（C#）では、この名前から `DevBIOptions.ConnectWrite` が接続を返します。
- 読み取りと同じ、SQLite・PostgreSQL・SQL Server・Oracle・MySQL（MariaDB）に書けます。
- 書き方は読み取りの[接続先](#接続先)と同じです（`sqlite:db/work.sqlite`、`postgres://…`）。SQLite は、読み取りと同じファイルでもかまいません（読み取りは読み取り専用で開くため）。ファイルがなければ作らずにエラーです。
- **開発サーバーの `.env.local` は、開発用のデータベースを指します。** 開発サーバーで画面を試すだけで、本物のデータが変わるためです。
- 操作ごとに 1 つのトランザクションで、変わった行の数を見てから確定か取り消しをします。

| データベース | トランザクション | 時間の上限 |
| --- | --- | --- |
| SQLite | `BEGIN IMMEDIATE`。同じサーバーの中の書き込みは 1 つずつ順に | ほかのプロセスの書き込みが終わるのを 5 秒まで待ち（そのあいだもサーバーはほかのリクエストに答えます）、終わらなければ何も書かずに `503` |
| PostgreSQL | `BEGIN` と `SET LOCAL statement_timeout` | 読み取りと同じ（`--timeout`） |
| SQL Server | `SET XACT_ABORT ON` で始め、どこかでエラーになれば全部を取り消す。`MERGE` の終わりの `;` は DevBI が足す | `--timeout` で止めて取り消す |
| Oracle | 文から確定（か取り消し）まで（`autoCommit` は使わない） | `--timeout` で止めて取り消す。ほかの人のロックを待っている文が止まらないとき（ネットワークによる）は、2 秒あとに答えを返し、文が終わったときに取り消して、接続を捨てる。接続が空くのを待つのも上限のうちで、空かなければ何も書かずに `503` |
| MySQL・MariaDB | `START TRANSACTION`。表は InnoDB が要る（MyISAM は取り消せません） | `--timeout` で止めて（`KILL QUERY`）取り消す |

- 止めると決めたあとは、文がちょうど終わっていても確定しません（取り消して、時間切れのエラー）。
- Node のサーバーの書き込みの接続は、接続先ごとに 4 本までです。同時に 5 つ目の書き込みが来ると、どれかが終わるまで待ちます。Oracle で止まらない文が 4 つ残ると、その文が終わるまで、ほかの書き込みは `503` です（ASP.NET では ADO.NET の接続プールが数を決めます）。
- 文は 1 つだけ送ります。PostgreSQL には 2 つ目の文を断る形（拡張問い合わせ。`pg` は 8.12 以降が要ります）で、MySQL にはプリペアドステートメントで送ります。Oracle も 1 つの文しか実行しません。SQL Server は続けて書いた文をすべて実行するので、上の「断るもの」で止めます。そのうえで、SQL Server の文が結果の行を返したら（`OUTPUT` 句の 1 つと、`EXEC` のプロシージャの結果は別）、2 つ目の文があったとみて、取り消してエラーにします。行を返すトリガー（SQL Server では古い書き方）があっても、このエラーになります。
- 変わった行の数は、条件に合った行の数です（MySQL も、同じ値に変えた行を数えます）。トリガーが変えた行は数えません。
- ブラウザが途中でやめても、書き込みは最後まで行って確定（か取り消し）します。

#### 利用者と役割

- 書き戻しには、**いつも**ログインした利用者が要ります（[ホストから利用者を渡す](#ホストから利用者を渡す)）。いなければ `401` です。行レベルのモードかどうかは関係ありません。
- `-- roles:` の役割を持たない人は `403` で、`api/schema` の `actions` にも出ません。役割は、ファイルを読んですぐ確かめます。役割のない人には、接続先がない、書き方が間違っている、などはわかりません。役割と属性は、ホストが渡したものか [`access/user.sql`](#利用者の属性と役割を表から引くaccessusersql) から引いたものです。
- 「本人の行だけ」「自分の課の分だけ」は、SQL の `WHERE` に `:user.id`・`:user.<属性>` で書きます。
- `actions/*.sql` の `:user.` と `-- roles:` で、読み取りが行レベルのモードになることはありません（モードは今までどおり `api/*.sql` と `access/` で決まります）。
- 開発サーバーでは、「表示する利用者」（`devUsers`）で選んだ人として書きます。選んでいなければ `401` です。`vite preview` は `devUsers` を読まないので、いつも `401` です。

#### ほかのサイトから書かせない

ログインが Cookie や Windows 認証のとき、ほかのサイトのページが、見ている人のブラウザから書かせようとすることがあります。

- `Content-Type: application/json` だけを受け付けます（ほかは `415`）。ほかのサイトのフォームからは送れず、スクリプトから送るとブラウザが先にサーバーに確かめ、DevBI は許さないためです。
- ブラウザの `Sec-Fetch-Site` が `same-origin` でなければ `403` です。それを送らない古いブラウザでは、`Origin` がリクエストの宛先（`Host`）と同じでなければ `403` です。どちらもないリクエスト（ブラウザでないもの）は通します。
- 埋め込みで、ほかのオリジンのページから書くときは、そのオリジンを `allowedOrigins`（`devbi-serve` は `--allowed-origin`、ASP.NET は `DevBIOptions.AllowedOrigins`）に書きます。
- ホストの偽造防止トークン（CSRF トークン）も使えます。`api/schema` の答えで `XSRF-TOKEN` という Cookie（スクリプトから読めるもの）を渡しておくと、画面は書き込み（`api/action`）のたびに、その値を `X-XSRF-TOKEN` ヘッダーで送ります（ページと同じオリジンの API にだけ。ほかのオリジンには送りません）。ほかの名前のトークンは `mount` の `fetch` でヘッダーに足します。ASP.NET での形は [偽造防止トークン（ASP.NET Core）](#偽造防止トークンaspnet-core) と [（WebForms・MVC 5）](#偽造防止トークンwebformsmvc-5) にあります。

#### 記録

操作ごとに 1 行、JSON で書きます。断ったもの（`400`・`401`・`403`・`404`・`409`・`422`・`500`・`503`）も書きます。

```json
{"at":"2026-12-05T10:15:03+09:00","user":"sato","action":"visit_result","params":{"id":12,"version":3,"result":"受注見込み","note":"来週に正式な見積"},"rows":1,"status":200,"ms":42}
```

- `at` はサーバーの時間帯の時刻、`params` は送られた値（文字は 1 つにつき 200 文字まで、パラメーターは 100 個まで）です。`-- log: no-values` の操作（と、読めなかった操作）は、`params` の代わりに `names`（パラメーターの名前だけ）です。断ったものには `error` が付きます。
- `-- log: no-values` の操作では、`error` にも値を書きません。値が合わない `400` は「パラメーター ids の値が合いません」とだけ書き（送った人への答えには値が入ります）、`422` と `500` はデータベースの文を書きません。ただし、`500` のときのサーバーのログには、データベースのエラーの文がそのまま出ます（値が入ることがあります）。
- 書く先は、`devbi-serve --action-log <ファイル>`（1 行ずつ足していく）、Node の `actionLog(entry)`、ASP.NET の `DevBIOptions.ActionLog` です。なければ、サーバーのログに `書き戻し {…}` の 1 行で書きます。
- 記録はブラウザには返しません。データベースの中にも残したいときは、SQL に `updated_by = :user.id` を書くか、データベースのトリガーで履歴の表に書きます。

#### 画面から書き込む（表の行のボタンと入力のタイル）

`actions/*.sql` は、ダッシュボードの 2 つの部品と[予定表](#予定表から足す直す消す)から実行します。書いたあとは、ダッシュボードのデータを（スナップショットではなく）データベースから読み直します。見本は `examples/sales` の「担当者の予定」（`dashboards/schedule.dash.json` と `actions/schedule_*.sql`）です。

```json
{
  "id": "add", "x": 0, "y": 10, "w": 4, "h": 9, "type": "form", "title": "予定を足す",
  "query": { "action": "schedule_add" },
  "options": { "submit": "足す" }
},
{
  "id": "entries", "x": 4, "y": 10, "w": 8, "h": 9, "type": "table", "title": "この期間の予定",
  "query": { "dataset": "schedule_entries" },
  "options": {
    "columns": ["担当者", "種類", "行き先", "開始", "終了", "メモ"],
    "actions": [
      { "label": "直す", "action": "schedule_edit",
        "params": { "id": "予定ID", "version": "版", "staff": "担当者ID", "kind": "種類", "title": "行き先", "starts_at": "開始", "ends_at": "終了", "note": "メモ" } },
      { "label": "消す", "action": "schedule_delete", "params": { "id": "予定ID", "version": "版" },
        "confirm": "この予定を消します。", "kind": "danger" },
      { "label": "まとめて消す", "action": "schedule_delete_many", "params": { "ids": "予定ID" },
        "confirm": "選んだ予定を消します。", "kind": "danger", "multiple": true }
    ]
  }
}
```

**表の行のボタン**（データセットの表の `options.actions`）:

| キー | 中身 |
| --- | --- |
| `label` | ボタンの文字（要る） |
| `action` | 実行する `actions/<名前>.sql` の名前（要る） |
| `params` | パラメーターの名前 → その値を取る列: `{ "id": "予定ID" }`。書かないパラメーターは、同じ名前の列（大文字と小文字は区別しない） |
| `when` | ボタンを出す行: `{ "状態": ["未対応", "対応中"] }`（その列がどれかの値の行だけ。`null` は空の行。`true`・`false` は 1・0 の列にも合う）。画面の決まりで、書いてよいかはサーバーが決めます |
| `confirm` | 実行する前に聞く文。「キャンセル」で何もしません |
| `kind` | `"primary"`（既定）か `"danger"`（赤いボタン。聞くときは「キャンセル」が先に選ばれている） |
| `multiple` | `true` で、行の左のチェックで選んだ行をまとめて実行するボタンを、表の上に 1 つ出す（「まとめて消す（2 行）」） |

- `hidden` のパラメーター（行の ID と版）は、押した行の列から送ります。列のない `hidden` のパラメーターは、`optional` なら送らず（NULL）、そうでなければエラーです。表の SQL に ID と版の列も出し、見せないなら `columns` に書きません。
- `hidden` でないパラメーターは、押すと開く入力欄で聞きます。その行の列の値（`params` の列か、同じ名前の列）が最初から入っています（その列が空なら欄も空。パラメーターの `default` は使いません）。入力欄がなく `confirm` もないボタンは、押すとすぐに実行します。
- `multiple` のボタンは、`integer[]` のような複数の値のパラメーターに、選んだ行のその列の値を（同じ値は 1 つにして）入れます。列から入れられるのは複数の値のパラメーターだけです（1 つの値の `hidden` のパラメーターを列から入れるとエラー。`hidden` でない 1 つの値のパラメーターは、入力欄で 1 度だけ聞きます）。選んだ行のどれかが `when` に合わなければ押せません。検索や絞り込みを変えると、チェックは外れます（見えない行まで実行しないため）。[サーバーで絞る表](#サーバーで絞る表rows-server)では使えません。
- ボタンは、見る人が実行してよい操作（`api/schema` の `actions`）のものだけです。役割のない人や、ログインしていない人には出ません。操作のファイルに誤りがあるときや、`params` の名前がパラメーターにないときは、表の上にその文が出ます。
- ボタンの列（「操作」）は右に固定され、Excel・CSV・印刷には出ません（ほかの列も右に固定したときは、印刷に空の列が残ります）。キーボードでは、その列のセルで Enter を押すと、ボタンが 1 つならそれを押し、いくつかなら最初のボタンに移ります。
- 結果は表の上に「保存しました」（2 行以上なら「保存しました（2 行）」）と出ます。

**入力のタイル**（`"type": "form"`）: `query` に `{ "action": "<名前>" }` だけを書きます。入力欄は、その操作の `hidden` でないパラメーターを、`-- param:` の順に並べます。

| パラメーター | 入力欄 |
| --- | --- |
| `values=` のあるもの | 候補から選ぶ（`[]` は複数選ぶ）。候補のデータセットにパラメーターがあれば、同じ名前の入力欄、なければダッシュボードの欄の値で読む |
| `boolean` | チェックボックス（`optional` なら「はい」「いいえ」を選ぶ） |
| `date`・`datetime` | 日付・日時の欄 |
| `text` で `max` が 100 より大きいもの | 何行も書ける欄 |
| ほか | 1 行の欄（`[]` は `,` で区切って書く） |

| `options` のキー | 中身 |
| --- | --- |
| `submit` | ボタンの文字。既定は「保存」 |
| `values` | 最初の値: `{ "kind": "訪問" }`、ダッシュボードのパラメーターの値なら `"$<名前>"`（`{ "staff": "$staff" }`。欄の値が変わると入れ直す。`$` で始まる文字そのものは `"$$…"`）。`hidden` のパラメーターは、ここに書いた値を送ります（書かなければエラー。`"$<名前>"` の欄が空なら「先に…を選んでください」） |
| `after` | 保存したあと: `"clear"`（既定。最初の値に戻す）か `"keep"`（入れたまま） |

- `optional` でない欄が空なら、送らずに「担当者、種類を入れてください」と出ます。`*` の付いた欄が要る欄です。
- 見る人が実行してよくない操作のタイルは出しません（開発サーバーでは、わけをタイルに出します）。書き戻しを知らないサーバー（今の C# のサーバー、`api/` のない静的なサイト）では「このサーバーは入力に対応していません」と出します。
- `options.values` の `"$<名前>"` は、ダッシュボードの欄にあるパラメーターです（ほかのデータセットのタイルが使うものか、dash.json の `params` に `type` を書いたもの）。

##### 予定表から（足す・直す・消す）

[予定表](#予定表schedule)の `options.actions` と `options.add` で、予定表の上から書き込みます。現場の人がスマホで予定を入れられます。

```json
"options": {
  "lane": "担当者", "start": "開始", "end": "終了", "text": "行き先",
  "actions": [
    { "label": "直す", "action": "schedule_edit",
      "params": { "id": "予定ID", "version": "版", "staff": "担当者ID", "kind": "種類", "title": "行き先", "starts_at": "開始", "ends_at": "終了", "note": "メモ" } },
    { "label": "消す", "action": "schedule_delete", "params": { "id": "予定ID", "version": "版" },
      "confirm": "この予定を消します。", "kind": "danger" }
  ],
  "add": { "action": "schedule_add", "params": { "staff": "担当者ID", "starts_at": { "day": "09:00" }, "ends_at": { "day": "10:00" } } }
}
```

- `actions` は、予定を開いたとき（詳しい中身）の下に並ぶボタンです。書き方は表の行のボタンと同じで、その予定の行の列から値を取ります（`multiple` は使えません）。
- `add` は、予定を足す操作です。パソコンでは、マスの予定のないところ（予定の横や下）をクリックすると、その人とその日で入力の箱を開きます（マスにカーソルを置くと、右下に ＋ が出ます）。スマホでは、日の見出しの右の「＋」で、その日で開きます（上で 1 人を選んでいれば、その人で）。上の「＋ 予定を足す」は、キーボードでも押せる入口で、出ている最初の日（今日が出ていれば今日）で開きます（人が 1 人だけのときや、スマホで 1 人を選んでいるときはその人。ほかは、人は入力欄で選びます）。
- 箱の上には、日と人（「12/8（火）、佐藤 健」）が出ます。入力欄のない操作でも、いつも箱を開き、箱の「予定を足す」を押すまで書きません（うっかりのクリックで足さないため）。

| `add` のキー | 中身 |
| --- | --- |
| `action` | 実行する `actions/<名前>.sql` の名前（要る） |
| `label` | ボタンと入力欄の見出しの文字。既定は「予定を足す」 |
| `params` | パラメーター → 入れる値: 列の名前（その人の行の列。担当者の ID など）、`{ "day": true }`（選んだ日）、`{ "day": "09:00" }`（選んだ日のその時刻。`datetime` のパラメーターだけ）、`{ "value": 値 }`（決まった値）。書かないパラメーターには何も入れません（人の行はその人の予定の 1 つなので、表の行のボタンと違い、同じ名前の列は使いません） |

- `hidden` のパラメーターは、`params` の値をそのまま送ります。値がないとき（人を選ばずに押した、その人の行の列が空）は、`optional` なら NULL を送り、そうでなければ足せないわけを予定表の上に出します（「担当者を決められないので、予定を足すはできません（先に担当者を選んでください）」）。`hidden` でないパラメーターは入力欄で聞き、`params` の値が最初から入っています。
- 人の ID を `hidden` にした操作（人は押したマスで決まり、箱では選ばない）では、人を決められない「＋ 予定を足す」を出さず、パソコンでは人の名前の横に小さな「＋」を出します（キーボードでも押せる入口。出ている最初の日で開きます）。スマホの「全員」で日の「＋」を押すと、先に人を選ぶように出ます。
- `hidden` と `value` の値も、ブラウザが送るものです。見る人は変えて送れるので、守りたい決まり（自分の予定だけ、ある課の人だけ）は SQL に書きます（`:user.id`、`values=`、`WHERE`。[利用者と役割](#利用者と役割)）。
- 列は、予定の SQL の結果の列です。人の ID と版の列を SQL に足しておきます（見本の `api/schedules.sql` の `担当者ID` と `版`。`details` に書かなければ、予定を開いても出ません）。人の行は、その人の最初の行です（予定のない人も、`LEFT JOIN` で 1 行あります）。
- ボタンと「＋」は、見る人が実行してよい操作のものだけです。役割のない人には出ず、マスをクリックしても何もしません（予定を開くことはできます）。操作のファイルの誤りや、`params` が操作のパラメーターに合わない（ないパラメーター、日付でないパラメーターに `day`、`date` に時刻、型の違う `value`、何も入れない `hidden`。`optional` でない `hidden` に `{ "value": null }` も）ときは、予定表の上にその文を出し、足す入口を出しません（直す・消すは使えます）。
- 保存できたら、予定表の上に「保存しました」と出し、予定を読み直します。`409`（ほかの人が先に直した）のときは、入力欄を閉じ、その文を予定表の上に出します。入力欄を閉じると、開いた予定か押した「＋」に戻ります（直して読み直し、その予定が動いたか消えたときは予定表に）。
- `devbi-check` は、`options.actions`・`options.add` の書き方、指す操作（`actions/<名前>.sql`）があってパラメーターに合うか、そこに書いた列が結果にあるか（データベースにつながるとき）を確かめます（[ファイルを確かめる](#ファイルを確かめるdevbi-check)）。

**書いたあと、うまくいかなかったとき**:

- 保存できたら、ダッシュボードのデータセットと候補をすべてデータベースから読み直します（「更新」と同じ）。
- サーバーの答えの文を、入力欄の下にそのまま出します（`400` の値の誤り、`403`、`422` の SQL がわざと出した文など）。
- `409`（ほかの人が先に直した）のときも読み直して、「画面のデータは、今のものに読み直しました。」と足します。表の行のボタンの入力欄は閉じて、この文を表の上に出します（読み直した行から、もう一度ボタンを押します）。入力のタイルは入れた値のまま、この文を出します。
- サーバーにつながらなかったときは、保存できたかどうかがわからないので、そう出します（読み直して確かめます）。
- 開発サーバーでは、入力のタイルの下に書き込み先の変数（`書き込み先: DEVBI_WRITE_DB`）を出します。ログインしていなければ、「表示する利用者」で選ぶように出します（`vite.config.ts` の `devbi({ devUsers })` に、`-- roles:` の役割を持つ人を書きます）。

**自作タイルとホストのページから**:

- 自作タイル（JSX）からは `useDevbiAction("<名前>")` で実行します（[`pnpm gen`](#操作のパラメーターの型) のあとは、名前と `run` の値の型をエディタが確かめます）。`run(values)` は `{ rows }` を返し（ダッシュボードは読み直す）、うまくいかなければ `ActionError`（`status` と、`409` なら `rows`）を投げます。ほかに `running`・`error`・`info`（`api/schema` のその操作。実行してよくなければ `undefined`）・`available` を返します。見る人が実行してよい操作の一覧は `useDevbiActions()` です。
- `<Dashboard onAction={(done) => …}>`（`mountDashboard` と埋め込みの `mount` では `onAction` のオプション）で、保存できた操作の名前と行の数（`{ name, rows? }`）を受け取れます。ホストのページのほかの部分を読み直すときに使います。
- [GUI エディタ](#gui-エディタdevbieditor)では、入力のタイルを足したり「コードにする」したりはできません（dash.json に書きます。`options.actions` は「表示」の JSON で書けます）。

#### 書き戻しを閉じる

- `devbi-serve --no-actions`、Node の `createApiHandler({ actions: false })` で、`actions/` があっても閉じます（`api/schema` に `actions` が出ず、`api/action` は `404`）。
- `actions/` の SQL は、`api/` と同じく、ビルドに入らず、開発サーバーもブラウザに渡しません。

### `devbi-serve`

ビルドしたサイト（`dist/`）と API を、1 つのプロセスで出します。社内のサーバーで動かすときの形です。

```sh
pnpm build                  # dist/ を作る
npx devbi-serve --dir .     # http://127.0.0.1:8080/
```

| オプション | 中身 |
| --- | --- |
| `--dir` | プロジェクトのフォルダ（`api/` と `.env` のある場所）。既定は今のフォルダ |
| `--static` | 出すサイトのフォルダ。既定は `<dir>/dist` |
| `--port` / `--host` | 既定は `8080` / `127.0.0.1`（このコンピューターからだけ） |
| `--allowed-hosts` | IP アドレスと `localhost` のほかに、ブラウザが使ってよいホスト名（カンマ区切り）。`.corp.local` はその下の名前すべて、`all` はどれでも。IIS などから転送するときは、利用者が開く名前（`reports.corp.local` など）を書く |
| `--max-rows` | 1 回に返す行の上限。既定は 1,000,000。超えると日本語のエラー |
| `--timeout` | 1 回の SQL の時間の上限（秒）。既定は 60（SQLite のほか） |
| `--debug` | データベースのエラーをそのままブラウザに返す。ふつうは「サーバーのログを見てください」とだけ返し、くわしい内容はログに書く |
| `--user-header` | 前に置いたサーバー（nginx など）が、ログインした人の名前を入れるヘッダー（`X-DevBI-User`）。[行レベル制御](#前のサーバーからユーザー名を受け取るdevbi-serve)で使う。付けると行レベルのモード（`--require-user`）になる |
| `--trusted-proxy` | `--user-header` を信じる、前のサーバーの IP アドレス（カンマ区切り。`10.0.0.0/24` のような範囲も）。既定は `127.0.0.1,::1`（同じコンピューターの nginx など） |
| `--proxy-secret-file` | 前のサーバーが `X-DevBI-Proxy-Secret` ヘッダーに入れる合言葉のファイル。あると、合言葉が合うリクエストのヘッダーだけを信じる |
| `--user-lowercase` | 受け取った名前を小文字にそろえる（`CORP\Yamada` と `corp\yamada` を同じ人にする）。表のログイン名も小文字で入れておく |
| `--user-cache` | `access/user.sql` の結果を覚えておく秒数。既定は 60。0 で毎回読む。`--user-header` と一緒に使う |
| `--require-user` | 行レベルのモードにする（[行レベルのモード](#行レベルのモード絞り忘れを止める)）。`--user-header` を付けたときは要らない |
| `--action-log` | [書き戻し](#データベースに書き込む書き戻し)の記録を、1 行 1 件の JSON で足していくファイル。なければサーバーのログに書く |
| `--no-actions` | `actions/` があっても、書き戻しを閉じる |
| `--allowed-origin` | 書き戻しを、ほかのオリジンのページ（埋め込み先）からも受け付ける（カンマ区切り。`https://portal.example.local`） |

- 社内の人に見せるときは、IIS などを前に置いて Windows 認証をかけ、`devbi-serve` には IIS から転送します。`devbi-serve` 自身はログインの仕組みを持ちません。人ごとに見える行を変えるときは、前のサーバーがログインした人の名前をヘッダーで渡します（`--user-header`。IIS の ARR の転送は、そのままでは使えません）。
- API はパスの最後が `/api/schema`、`/api/query`、`/api/action`、`/snapshots/<ファイル>.arrows` などのリクエストに答えます。前に何が付いていてもかまわないので、`/reports/` の下に転送しても動きます。
- [書き戻し](#データベースに書き込む書き戻し)には、ログインした人が要るので、`--user-header` を付けます（ないと全員 `401`。起動のときにそう出します）。`--user-header` を付けると、読み取りは行レベルのモードになります（どの `api/*.sql` にも `:user.` か `-- access: all` が要ります）。
- [スナップショット](#毎朝のスナップショット)を、決まった時刻に `<static>/snapshots/` に作ります。`snapshots/` の下のファイルは、API（`…/snapshots/<ファイル>.arrows`）からだけ返し、静的なファイルとしては返しません（`/snapshots//x.arrows` や `/snapshots/x.arrows/` のように書いても `404`）。API はだれが聞いているかを確かめ（[行レベル制御](#利用者ごとに見える行を変える行レベル制御)）、今は作らないファイルを返さないためです。
- 知らないホスト名で来たリクエストは `403` で断ります。ほかのサイトが自分の名前をこのコンピューターに向けて（DNS リバインディング）、ブラウザから API を読むのを防ぐためです。`--host 0.0.0.0` で社内に出すときも、名前で開くなら `--allowed-hosts` にその名前を書きます。
- `dist/assets/` のファイルは長くキャッシュさせ、ほかは毎回確かめさせます。Parquet などの部分読み（Range）にも答えます。
- 開発サーバー（`vite`）と `vite preview` にも、`@devbi/vite` が同じ API を付けます。こちらはデータベースのエラーをそのまま出します。

### API の形

ほかの言語のサーバーで同じ API を作るときの決まりです。ASP.NET には C# の見本があります（[ASP.NET（C#）で API を出す](#aspnetcで-api-を出す)）。

`GET <場所>/api/schema`

```json
{
  "datasets": [
    { "name": "order_lines", "description": "受注の明細を…", "params": ["from", "to", "regions", "customer"],
      "parameters": [
        { "name": "from", "type": "date", "label": "受注日（から）", "default": "fiscal_year_start" },
        { "name": "to", "type": "date", "label": "受注日（まで）", "optional": true },
        { "name": "regions", "type": "text", "multiple": true, "label": "地域", "default": "all", "values": "regions" },
        { "name": "customer", "type": "integer", "label": "顧客", "optional": true, "values": "customers" }
      ],
      "key": ["受注番号", "行番号"], "connection": "DEVBI_DB" },
    { "name": "orders", "description": "受注の明細…", "params": ["from"], "parameters": [{ "name": "from", "type": "date", "label": "受注日（から）" }], "connection": "DEVBI_DB" },
    { "name": "regions", "description": "地域の一覧…", "params": [], "parameters": [], "connection": "DEVBI_DB" },
    { "name": "sales_daily", "description": "…", "params": ["from"], "parameters": [{ "name": "from", "type": "date", "label": "受注日（から）" }],
      "connection": "DEVBI_DB", "snapshot": ["06:00"] }
  ],
  "snapshots": [
    { "file": "sales_daily~9e979dd94c517434.arrows", "name": "sales_daily", "params": { "from": "2024-04-01" },
      "times": ["06:00"], "models": ["sales_daily"], "updatedAt": "2026-11-08T21:00:00.000Z" }
  ]
}
```

- `params` はパラメーターの名前（SQL に出てくる順）です。
- `parameters` はパラメーターごとに 1 つで、`-- param:` を書いたものがその行の順に先、書いていないものがそのあとに SQL に出てくる順（`name` だけ）です。キーは書いたものだけが出ます（`multiple`、`optional`、`hidden` は `true` のときだけ。`label` と `default` は書いたとおりの文字）。
- `key` は `-- key:` の列で、書いていなければありません。
- 読めないファイルは `{ "name": …, "error": "…" }` です。
- `access` は `1` です（行レベル制御を知っているサーバーのしるし）。利用者を受け取ったときは `"user": { "id": "CORP\\yamada" }` も付きます（役割と属性は返しません）。
- [行レベルのモード](#行レベルのモード絞り忘れを止める)では、ログインしていないと `401` です。`-- roles:` の役割を持っていない SQL は、一覧に出しません。`params` と `parameters` に `:user.` のものは出ません（ブラウザが値を渡すものではないので）。
- `actions` は、その人が使える[書き戻し](#データベースに書き込む書き戻し)の操作です: `{ "name": "visit_result", "description": "訪問の結果を入れる。…", "parameters": [{ "name": "id", "type": "integer", "hidden": true }, { "name": "note", "type": "text", "label": "メモ", "optional": true, "max": "400" }, …], "connection": "DEVBI_WRITE_DB" }`。`parameters` はデータセットと同じ形で、`max` と `min` が付くことがあります（書いたとおりの文字。`datetime` は `2026-12-31 23:59:00` の形）。ログインしていなければ `[]`、役割のない操作と書き込み用の接続先のない操作は出ません。読めないファイルは `{ "name": …, "error": "…" }` です。書き戻しのないサーバー（`actions/` がない、閉じている）は、`actions` を出しません。

`snapshots` は、作るスナップショットと、最後に作った時刻（まだなければ `null`）です。作れなかったときは `error` も付きます。

`POST <場所>/api/query`（`Content-Type: application/json`）

```json
{ "name": "orders", "params": { "from": "2024-04-01" } }
{ "name": "order_lines", "params": { "from": "2024-04-01", "to": null, "regions": ["関東", "近畿"], "customer": null } }
```

- `params` の値は、文字・数値・`true` / `false`・`null` と、複数の値のパラメーター（`text[]` など）には配列です。本文は 256 KB まで（超えると `413`）。
- 名前が `user.` で始まるパラメーターは、いつも `400` です（ログインした人の値のために取ってあります）。行レベルのモードでは、名前が `user` そのもののパラメーターも `400` です。

- 成功: `200`、`Content-Type: application/vnd.apache.arrow.stream`（Arrow IPC のストリーム）。8 KB を超えて `Accept-Encoding: gzip` なら gzip で返す。行数は `X-DevBI-Rows` ヘッダー。
- 失敗: `{ "error": "日本語のメッセージ" }` と、`400`（パラメーターや SQL の決まり違反）、`401`（ログインしていない。`"access": 1` も付く）、`403`（その SQL を読む役割がない、`:user.` の属性がない）、`404`（その名前の SQL がない）、`405`、`413`、`415`（JSON 以外）、`422`（行が多すぎる）、`500`（データベースのエラー、接続先がない）、`503`（データベースが混んでいて、`queueTimeoutMs` のあいだ空かなかった）。ブラウザはこのメッセージをタイルに出します。
- `Content-Type: application/json` 以外は受け付けません。ほかのサイトのページから、ブラウザに確かめさせずに送ることができないようにするためです。

`POST <場所>/api/action`（`Content-Type: application/json`）

```json
{ "name": "visit_result", "params": { "id": 12, "version": 3, "result": "受注見込み", "note": "来週に正式な見積" } }
```

[書き戻し](#データベースに書き込む書き戻し)の操作を 1 つ実行します。

| 状態 | 本文 | とき |
| --- | --- | --- |
| `200` | `{ "rows": 1 }` | 確定した（`CALL`・`EXEC` は `{}`） |
| `400` | `{ "error": "…" }` | パラメーターの型・候補・長さ・範囲が合わない、知らない名前 |
| `401` | `{ "error": "…", "access": 1 }` | ログインしていない |
| `403` | `{ "error": "…" }` | 役割がない、`:user.` の属性がない、ほかのサイトのページから |
| `404` | `{ "error": "…" }` | その操作がない、書き込み用の接続先がない、書き戻しが閉じている |
| `409` | `{ "error": "…", "rows": 0 }` | 変わった行の数が `-- expect:` に合わず、取り消した |
| `413` | `{ "error": "…" }` | 本文が 256 KB より大きい |
| `415` | `{ "error": "…" }` | JSON でない |
| `422` | `{ "error": "この日はもう予約があります" }` | SQL がわざと出したエラー、表の決まり（同じキー、外部キー、`CHECK`） |
| `500` | `{ "error": "…" }` | `actions/*.sql` の書き方の間違い、時間の上限、そのほか（くわしくはサーバーのログ） |
| `503` | `{ "error": "…" }` | データベースが混んでいる（`queueTimeoutMs` のあいだ空かなかった、SQLite のほかの書き込みが 5 秒で終わらなかった）。何も書いていない |

- `params` の値は `api/query` と同じ形です。`optional` のパラメーターは送らなくてもかまいません（NULL）。本文は 256 KB まで。
- `409` の文は「ほかの人が先に直したか、もう対象ではありません。読み直してください（…）」です。画面はこれを出して読み直します。

`POST <場所>/api/rows`（`Content-Type: application/json`）

```json
{ "name": "order_lines", "params": { "from": "2024-04-01", "to": null, "regions": ["関東", "近畿"], "customer": null },
  "start": 0, "end": 100, "count": true,
  "columnFilters": {
    "地域": { "kind": "textSet", "set": { "mode": "include", "values": ["関東", ""] } },
    "金額": { "kind": "numberSet", "condition": { "mode": "comparison", "operator": ">=", "value": 10000 } }
  },
  "sort": [{ "columnKey": "金額", "direction": "desc" }],
  "globalText": "ベアリング" }
```

大きな結果の表を、データベースで絞り込み・並べ替えて、見えている範囲だけ読むための口です（`api/values`・`api/aggregate` も）。

- 絞り込んで並べ替えた結果の、`start` 行目から `end` 行目の前まで（0 から数える。`end - start` は 1,000 まで）を Arrow で返します。`count: true` なら、絞り込んだあとの行数も `X-DevBI-Total-Rows` ヘッダーで返します。
- データセットに `-- key:` の行が要ります（並べ替えのあとにその列で並べて、どのページも同じ順にするため。ないと `400`）。
- `columnFilters`・`sort`・`globalText` は spreadsheet-grid の `ServerSideQuery` と同じ名前と形です。ブラウザで持つ表と同じ結果になるように SQL にします。
  - 列の絞り込みの種類は `textSet`（文字と真偽の列）、`numberSet`（数の列）、`dateSet`（日付と日時の列）です。それぞれ `condition`（条件）と `set`（値の一覧。`mode` は `include` か `exclude`、`values` は文字の配列で、`""` は空白）を持てます。両方あれば両方を満たす行です。
  - 文字の条件: `contains`・`equals`・`startsWith`・`endsWith`（`value`。大文字と小文字は区別しない）、`blank`・`notBlank`。空白は NULL と、空白（半角・全角のスペース、タブ、改行）だけの文字です。
  - 数の条件: `comparison`（`operator` は `>`・`>=`・`<`・`<=`・`=`・`!=`、`value`）、`range`（`min`・`max`。両端を含む）、`blank`・`notBlank`。NULL は比べる条件（`!=` も）に入りません。
  - 日付の条件: `range`（`from`・`to`）、`onOrAfter`・`onOrBefore`・`equals`・`notEquals`（`value`）、`blank`・`notBlank`。日付は `"2026-04-01"` の形で、日時の列もその日全体で比べます（Oracle の `DATE` も）。`preset`（今日・今月など）は `400` です（ブラウザが日付の範囲にしてから送ります）。
  - 値の一覧の `exclude` は、NULL の行を残します（空白の `""` も外したときだけ消えます）。真偽の列の値は `true` / `false`（`はい` / `いいえ`、`1` / `0` も）。
  - `sort` は `[{ "columnKey": "列", "direction": "asc" | "desc" }]` です。空白はどちらの向きでも最後です。同じ値の行は、データセットの最後の `ORDER BY` の順（結果の列の名前か番号だけで書いてあるとき。`o.order_date` や式で書いてあると外からは使えません）、そのあと `-- key:` の列の順です。並べ替えがなければ、その `ORDER BY` と `-- key:` の順です。
  - `globalText` は、文字の列のどれかに、前後の空白を除いた文字を含む行です（大文字と小文字は区別しない。数と日付の列は探しません。SQLite の式の列のように、型が値を見るまで決まらない列は探します）。
  - 文字の比べ方（並びの順、大文字と小文字、かなの濁点、全角と半角）は、データベースの照合順序に従います。SQL Server の既定（`_CI_AS`）は大文字と小文字を区別せず、MySQL の既定（`utf8mb4_0900_ai_ci`）は濁点や全角・半角も区別しないので、値の一覧で「ABC」と「abc」が 1 つになり、選ぶと両方の行が出ます（ブラウザで持つ表は区別します）。
- 知らない列・種類・条件・演算子・向き、読めない値（数でない、日付でない）は `400` です。値はすべてパラメーターで渡し、SQL に書き込むのは結果の列の名前（データベースの引用符で囲む）と、ページの位置（サーバーが確かめた整数）だけです。値の数は、データセットのパラメーターと合わせて 1 つの文で 2,000 まで、1 つの列の値の一覧は 1,000 まで、文字は 1,000 文字までです。
- 中では、データセットの SQL を `SELECT * FROM (<データセット>) devbi_d WHERE … ORDER BY … <ページ>` の形に包みます。先頭の `WITH` は外へ出し、最後の `ORDER BY` は、`TOP`・`LIMIT`・`OFFSET`・`FETCH` がなければ外します（あれば、どの行が残るかを決めているので残します）。SQL Server の最後の `OPTION (…)` は包んだ文の最後へ移します。`FOR XML` / `FOR JSON` のデータセットは包めないので `400` です。
- 結果の列には名前が要り、同じ名前の列があってはいけません（`AS` で名前を付けます。ないと `400`）。結果の列は最初の要求でデータベースに聞いて（`api/describe` と同じ聞き方）、SQL の文ごとに覚えておきます。比べる値は列の型にして渡します（PostgreSQL の `real` や `char(5)`、SQL Server の `real` も、値の一覧で選んだ値がそのまま合う）。
- 並べ替えも等しいかも比べられない型（PostgreSQL の `json`・`xml`、Oracle の `CLOB`・`BLOB`、SQL Server の `text`・`ntext`・`image`・`xml`）の列は、並べ替え・値の一覧・`min` / `max` が `400` です（文字の条件は使えます）。
- ページは、PostgreSQL・MySQL・SQLite が `LIMIT … OFFSET …`、SQL Server（2012 以上）と Oracle（12c 以上）が `OFFSET … ROWS FETCH NEXT … ROWS ONLY` です。

`POST <場所>/api/values`

```json
{ "name": "order_lines", "params": { … }, "column": "地域", "columnFilters": { … }, "globalText": "", "search": "関", "limit": 1000 }
```

- 列の絞り込みの「値の一覧」です。ほかの列の絞り込み（その列自身のものは除く）と `globalText` を当てたあとの、その列の値を重ねずに並べて返します: `{ "values": ["", "関東", "近畿"], "truncated": false }`。
- 空白の行があれば、最初に `""` を 1 つ入れます（NULL、空の文字、空白だけの文字をまとめて）。日時の列の日は、DevBI が出す時刻の日です（SQL Server の `datetimeoffset` と Oracle の `TIMESTAMP WITH TIME ZONE` は UTC の日）。日時の列は日（`"2026-04-01"`）ごとです。数は数で返します。
- `search` は、その列（文字の列だけ）に含む値だけにします。`limit` は 1,000 まで（既定 1,000）で、それより多ければ `truncated: true` です。

`POST <場所>/api/aggregate`

```json
{ "name": "order_lines", "params": { … }, "columnFilters": { … }, "aggs": { "金額": ["sum", "avg", "min", "max", "count"] } }
```

- 絞り込んだあとの全部の行の集計です: `{ "金額": { "sum": 193161410, "avg": 31959.2, "min": 360, "max": 118260, "count": 6044 } }`。合計の行と、データバー・色の濃さの最小と最大に使います。
- 集計は `sum`・`avg`・`min`・`max`・`count` です。`sum` と `avg` は数の列だけ、`min` と `max` は真偽の列には使えません（`400`）。`count` は行の数（NULL の行も数える）。行が 1 つもなければ `sum` などは `null` です。SQL Server の整数の `SUM` は `bigint` で、`AVG` は小数で計算します。

`api/query` に `columnFilters`・`sort`・`globalText` のどれか（空でないもの）を付けると、`api/rows` と同じ形で絞り込み・並べ替えた全部の行を返します（この表の Excel への書き出し。行の上限は同じ）。付けなければ今までどおりです。

`api/rows`・`api/values`・`api/aggregate` と、絞り込みを付けた `api/query` は:

- 同じ人の SQL は、同時に 3 つまで実行し、ほかは順番を待ちます（速くスクロールしても、ほかの人のぶんの接続が残るように）。人はログインした人ごと、ログインしていなければ接続元のアドレスごとです（前にサーバーを置いていると、そのサーバーのアドレスで全員が 1 人になります。`X-Forwarded-For` は相手が書けるので使いません）。待つのは `queueTimeoutMs` まで（既定 30 秒。過ぎると `503`）。
- ブラウザが要求をやめると（スクロールで別の範囲に移った、絞り込みを変えた）、データベースでも SQL を止めます。SQL Server と Oracle は同じ接続で、PostgreSQL と MySQL は別の接続から取り消します。SQLite は最後まで走ります。止めた要求は `499` で、ログに「止めました」と書きます。
- 失敗は `api/query` と同じ `{ "error": … }` で、ほかに `499`（ブラウザがやめた。だれも読みません）、`501`（結果の列を聞けない接続）、`503`（混んでいる）があります。

どの口も、データベースへの文は接続先ごとに同時に 4 つまでです（ドライバーの接続の数）。空くのを待つのは `queueTimeoutMs`（既定 30 秒）までで、過ぎると `503` です（スナップショットを作るときは、空くまで待ちます）。

`POST <場所>/api/describe`（`Content-Type: application/json`。開発サーバーだけ）

```json
{ "name": "order_lines" }
```

- データセットの結果の列を、データベースに聞いて返します（行は読みません。聞き方は[データセットの行の型](#データセットの行の型)）。`devbi-check` と `pnpm gen` も、同じことを中で呼びます。
- 成功: `200` と `{ "name": "order_lines", "columns": [{ "name": "受注日", "type": "date", "dbType": "DATE", "nullable": false }, …] }`。`type` は `string`・`int`・`float`・`bool`・`date`・`timestamp`（値を見るまで決まらない列にはない）、`dbType` はデータベースの型の名前、`nullable` はデータベースが答えたときだけ（`false` は NULL にならない）。
- 失敗: API と同じ `{ "error": … }` と、`400`（`name` がない、SQL の決まり違反）、`404`、`405`（POST 以外）、`500`（データベースのエラー、接続先がない）、`501`（列を聞けない接続）。
- 開くのは開発サーバーだけです（`createApiHandler({ describe: true })`）。`devbi-serve`、`vite preview`、C# と Next.js の見本にはありません（`404` か `405`）。

`GET <サイト>/snapshots/<ファイル>.arrows`

- スナップショットのファイルです。ふつうの静的ファイルとして置けば足ります（API のサーバーでなくてよい）。ブラウザは `Last-Modified` を「何時点のデータか」として出します。
- ブラウザは毎回確かめに来ます（`Cache-Control: no-cache` と同じ。変わっていなければ `304` で足ります）。
- `404` のときは、ブラウザは `POST …/api/query` で読みます。
- `devbi-serve` では、まだなければ作ってから返し、`If-Modified-Since` に `304` で答えます。`models/` の `read_api` で使っていないものは `404` です。作れなかったときは、API と同じ `{ "error": … }` と、SQL の失敗なら同じ状態コード（行が多すぎれば `422`）を返します。行レベルのモードでは、ログインしていないと、作る前に `401` です。
- ファイル名は、`read_api` の名前とパラメーターから決めます。パラメーターがなければ `<名前>.arrows` です。あれば、引数の名前（小文字）を UTF-16 の順（JavaScript の `sort()`、C# の `StringComparer.Ordinal`）で並べた `[[名前, 値], …]` を JavaScript の `JSON.stringify` で書いた文字列（空白なし、日本語はそのまま）の UTF-8 に、FNV-1a（64 ビット）をかけた値を 16 桁の小文字の 16 進数にして、`<名前>~<16 桁>.arrows` とします。値は文字・数値・`true` / `false`・`null` で、数値は JavaScript の書き方です。`read_api('orders', from = '2024-04-01')` は `[["from","2024-04-01"]]` から `orders~9e979dd94c517434.arrows` になり、`read_api('売上', 地域 = '関東', n = 1.5, all = true, none = null)` は `[["all",true],["n",1.5],["none",null],["地域","関東"]]` から `売上~ada27a0b5a13b1c4.arrows` になります（devbi の `snapshotFile(name, params)`）。

`createApiHandler({ dir, env?, maxRows?, timeoutMs?, exposeErrors?, describe?, log?, snapshotDir?, requireUser?, userCacheMs?, queueTimeoutMs?, actions?, actionLog?, allowedOrigins? })` は、この API を Node の `http` のハンドラーとして返します（`handle(req, res)` が `false` なら API 以外のリクエスト）。Web 標準の `Request` / `Response` で書くサーバー（Next.js の `route.ts` など）では `fetch(request)` を使います（API 以外のリクエストなら `undefined`）。`fetch` は gzip で返しません（[Next.js に置く](#nextjs-に置く)）。どちらも、3 つめ（`fetch` は 2 つめ）の引数 `{ user, signInHint?, signal? }` でログインした人を渡します（[ホストから利用者を渡す](#ホストから利用者を渡す)）。`signal`（`AbortSignal`）が止まると、実行中の SQL もデータベースで止めます（`handle` はブラウザが接続を切ったとき、`fetch` は `request.signal` でも止めます）。`run(name, params, { user }?)` で SQL を 1 つ実行し（複数の値のパラメーターには配列を渡します。`api/query` と同じ確かめをし、エラーには `status` が付きます）、`describe(name)` でその結果の列を聞き（`describe: true` でなくても使えます。`describe: true` は `api/describe` の口を開けるだけ）、`action(name, params, { user })` で[書き戻し](#データベースに書き込む書き戻し)の操作を 1 つ実行し（`api/action` と同じ確かめと記録。ほかのサイトからかどうかは確かめません。`{ rows }` を返し、エラーには `status` が付きます）、`snapshots`（`make`、`catchUp`、`schedule`、`status` など）でスナップショットを扱えます。`snapshotDir` がなければ、スナップショットは聞かれるたびに作って保存しません。ホスト名の確認はしないので、自分のサーバーに組み込むときはそちらで確かめます（`isHostAllowed(req.headers.host, allowedHosts)` が使えます）。`serve(options)` は `devbi-serve` の中身で、`allowedHosts` も受け取ります。

## レポート（パラメーターの欄と、SQL の結果の表）

SSRS のレポートのように、`api/<名前>.sql`（データセット）の結果を、そのまま表のタイルに出します。ダッシュボードの見出しの下に、SQL の `-- param:` の行から作った入力欄（パラメーターの欄）が並び、値を変えると、サーバーがその値で SQL を実行し直します。ブラウザで集計はしないので、DuckDB-wasm を読みません（指標ファイルのタイルがないダッシュボードは、そのぶん軽く開きます）。表は spreadsheet-grid で、列・グループ・合計の行・行のクリックを `options` で決め（[表の options](#表の-options)）、見る人は見出しのメニューで並べ替えと絞り込みができます。サンプルは `examples/sales/dashboards/sales-report.dash.json`（「受注明細レポート」: 顧客別の表をクリックすると、下の明細がその顧客だけになる）と `api/customer_totals.sql`・`api/order_lines.sql` です。

```json
{
  "$schema": "../.devbi/dash.schema.json",
  "title": "受注明細レポート",
  "fiscalYearStart": 4,
  "tiles": [
    { "id": "lines", "x": 0, "y": 0, "w": 12, "h": 9, "type": "table", "title": "受注明細",
      "query": { "dataset": "order_lines" } }
  ]
}
```

指標ファイル（`models/`）がなくても動きます。API は `read_api` と同じもの（`devbi-serve`、開発サーバー、[C# の見本](#aspnetcで-api-を出す)、[Next.js](#nextjs-に置く)）です。パラメーターの定義は、ビルドのときに `@devbi/vite` が `api/*.sql` から読んでページに入れます（SQL は入れません。`api/schema` に出るものと同じ、パラメーターと `-- key:` だけ）。ビルドのあとにサーバーの SQL ファイルの `-- param:` を書きかえたときは、ビルドし直すまで欄は前のままです（合わない値はサーバーが `400` で断ります）。

### データセットを読むタイル（`query.dataset`）

- `query.dataset` に `api/` のファイル名（`.sql` なし）を書きます。今は表（`table`）、[予定表](#予定表schedule)（`schedule`）と自作タイルだけです。
- `query` には `dataset` と `params` だけを書きます。`measures`・`filters`・`sort`・`limit` などとは一緒に書けません（並べ替えと件数は SQL の中に書きます）。
- 列は、`options.columns`（[下](#表の-options)）を書かなければ SQL の結果のとおりの順と名前です。数の列は右寄せで 3 桁区切り、日付と日時の列は `2026/4/1` の形です。`-- key:` の列は、数でも区切りません。
- 期間（`date-range`）とほかのタイルのクリックでの選択は、データセットのタイルにはかかりません。データセットのタイルの行をクリックしても、ほかのタイルは絞りません。値で絞るのはパラメーターです（行のクリックで値を入れるのは `options.click`）。指標ファイルのタイルと同じダッシュボードに並べられます。
- 同じ値で読んだ結果は 5 組まで覚えておき、値を戻したときはデータベースへ行きません。見出しの右の「更新」で、表と候補をデータベースから読み直します。
- SQL に `-- snapshot:` の行があり、パラメーターの既定値がどれも決まった値なら、既定値のままのあいだは[毎朝のスナップショット](#毎朝のスナップショット)を読みます（[サーバーで絞る表](#サーバーで絞る表rows-server)は読みません）。
- 「Excel」では、表のシートの 2 行目に `パラメーター: 受注日（から） 2024-04-01、…` が、「概要」のシートにも同じ行が入ります。表は画面のとおりに書きます（見えている列とその順、見る人の並べ替えと絞り込み、合計の行。グループは閉じていても全部の行を、グループの列を先頭にして）。見る人が検索や列の絞り込みで絞っていれば、3 行目に「表の検索・列のフィルターで絞った行です」と入ります。「印刷・PDF」は、欄を今の値のまま、表は画面に見えている形で印刷します（「表示」のボタンは出しません）。

`query.params` は、データセットのパラメーターに何を入れるかです。書かなければ、パラメーターと同じ名前の欄の値です。

```json
"query": {
  "dataset": "order_lines",
  "params": { "from": { "param": "since" }, "regions": ["関東"] }
}
```

- `{ "param": "since" }`: ダッシュボードのパラメーター `since` の値です。2 つのデータセットの、名前の違うパラメーターを 1 つの欄にまとめるときに使います。
- 値（`"2024-04-01"`、`10`、`["関東"]`、`null`）: このタイルだけの決まった値です。欄は出ません。
- データセットにない名前はエラーです。

自作タイル（`component`）の `export const query` に `dataset` を書くこともできます（`defineQuery` で書くと、[行に型が付きます](#データセットの行の型)）が、欄は dash.json のタイルからだけ作ります。自作タイルが使うパラメーターは、dash.json のそのタイルの `query` に `dataset` を書くか、`params` に `type` を書いて欄を作ってください（ないと「パラメーター x の欄がありません」のエラーです）。

### 表の `options`

データセットの表（`"type": "table"` と `query.dataset`）は、[spreadsheet-grid](https://www.npmjs.com/package/@ishibashi0112/spreadsheet-grid) で出します。`options` で、どの列をどう出すか、グループ、合計の行、行のクリック、別のダッシュボードを開くセルを決めます。

```json
{
  "id": "customers", "x": 0, "y": 0, "w": 12, "h": 7, "type": "table", "title": "顧客別",
  "query": { "dataset": "customer_totals" },
  "options": {
    "columns": [
      { "field": "顧客ID", "hidden": true },
      "顧客",
      "受注数",
      { "field": "金額", "format": "¥#,##0", "style": "bar" }
    ],
    "groupBy": ["地域"],
    "totals": true,
    "click": { "params": { "customer": "顧客ID" } }
  }
}
```

| キー | 中身 |
| --- | --- |
| `columns` | 出す列とその順。列の名前か、`{ "field": "列の名前", … }`（下の表）。書かなければ全部の列を SQL の順に |
| `groupBy` | 行をまとめる列（`["地域", "顧客"]` で、地域の中に顧客）。グループの行に件数と、集計（`agg`）の列の小計が出て、▾ で閉じられる。`columns` になくてよい |
| `totals` | `true` で、表のいちばん下に合計の行。見る人が絞り込むと、残った行の合計 |
| `search` | 上の検索欄（どの列の文字でも探して、合う行だけにする）。既定は出す。`false` で出さない |
| `click` | 行をクリックすると、その行の列の値をダッシュボードのパラメーターに入れる: `{ "params": { "パラメーターの名前": "列の名前" } }`。同じ行をもう一度クリックすると、そのパラメーターを既定値に戻す |
| `rows` | 行の持ち方。`"client"`（既定）は結果を全部ブラウザへ。`"server"` はサーバーで絞り込み・並べ替え・合計をして、見えている分だけ読む（[下](#サーバーで絞る表rows-server)） |
| `actions` | 行のボタン（「直す」「消す」）。押すと `actions/<名前>.sql` をその行の値で実行し、表を読み直す（[画面から書き込む](#画面から書き込む表の行のボタンと入力のタイル)） |

`columns` の 1 つの列:

| キー | 中身 |
| --- | --- |
| `field` | SQL の結果の列の名前（要る） |
| `label` | 見出し。既定は列の名前 |
| `format` | 数の書式（`"¥#,##0"`、`"#,##0"`、`"0.0%"`）。日付の列は `2026/4/1` のまま |
| `width` | 幅（px）。書かなければ中身に合わせる |
| `align` | `left`・`center`・`right`。既定は数が右、ほかは左 |
| `pin` | `left`・`right`。横にスクロールしても、その端に残る |
| `hidden` | `true` で最初は隠す（見る人が列の見出しのメニュー「列の表示」で出せる）。クリックで使う ID の列など |
| `filter` | `false` で、その列の見出しのメニューに絞り込みを出さない |
| `agg` | グループと合計の行に出す集計: `sum`・`avg`・`min`・`max`・`count`（行の数）。どの列にも `agg` がなければ、数の列（`-- key:` の列を除く）を `sum` で出す。ある列に書けば、書いた列だけ（単価のように足しても意味のない列を除くとき） |
| `style` | `"bar"`（値の大きさの横棒）、`"scale"`（値の大きさで色の濃さ）、`{ "chips": { "遅れ": "critical", "完了": "good" } }`（値ごとの色の札。色は `neutral`・`info`・`good`・`warning`・`critical`） |
| `open` | この列のセルをリンクにして、クリックで別のダッシュボードをその行の値で開く: `{ "dashboard": "受注明細", "params": { "受注番号": "受注番号" } }`（[下](#セルのクリックで別のダッシュボードを開くopen)） |

- `columns`・`groupBy`・`click`・`actions`（と列の `open`）に書いた列が結果にないと、表の代わりに「options.columns の「顧客名」は結果の列にありません（列: …）」と出ます。書き方の誤り（`agg` の値など）は `pnpm check` でも出ます。
- `click` のパラメーターは、そのダッシュボードの欄にあるものです（ほかのデータセットの表が使うパラメーターか、dash.json の `params` に `type` を書いたもの）。値はパラメーターの型に直して入れます（`顧客ID` の `5` を `integer` のパラメーターに。複数の値のパラメーターには、その 1 つだけの値）。クリックした行は色が付きます。Enter か Space でも同じです。Shift・Ctrl（⌘）を押しながらのクリックは、コピーのためのセルの選択だけで、値は入れません。
- 見る人は、列の見出しのメニュー（⋮）で、並べ替え、値の一覧や条件での絞り込み（日付は年・月・日の一覧と範囲も）、この列でのグループ、列の固定、幅、隠した列の表示ができます。絞り込んだ列は、検索欄の下に札で出ます（× で外す）。表の中で Ctrl+F（⌘F）を押すと、行を減らさずに文字を探します。セルを選んで Ctrl+C（⌘C）でコピーすると、Excel に表示のとおり（`¥1,200`、`2026/4/1`）貼れます。これらはブラウザの中だけの操作で、データベースへは行きません（[サーバーで絞る表](#サーバーで絞る表rows-server)では、並べ替えと絞り込みはサーバーで）。パラメーターの値を変えても、列の並びや固定などはそのままです。
- 日付は、データベースの日付のまま絞り込みます（見る人の PC の時間帯で日がずれません）。
- 行は全部をブラウザに持ちます（サーバーの行数の上限まで。既定は 100 万行）。行がとても多い表は、パラメーターで絞るか、`"rows": "server"`（[下](#サーバーで絞る表rows-server)）にします。
- 指標ファイルの表（`query.dataset` のない表）では、この `options` は使えません（`pnpm check` のエラー）。その表は query の列をすべて出し、見出しで並べ替え、行のクリックでほかのタイルを絞ります。
- GUI エディタでは、データセットの表のときだけ、この `options` が「表示」に出ます（`columns`・`groupBy`・`click` は JSON で書きます。`columns` と `groupBy` は `[ ]` の配列、`click` は `{ }`）。出す列と順、見出し・書式・集計・隠す・グループは、「データ」の「列」でデータベースが答えた列から選べます（[設定欄](#設定欄プロパティパネル)）。「コードにする」で書き出した表も、`options` をファイルの中に持って同じように描き、Excel も画面のとおりに書きます。

### セルのクリックで別のダッシュボードを開く（`open`）

SSRS のドリルスルー（テキスト ボックスの「アクション」の「レポートに移動」）と同じく、表のセルのクリックで、別のダッシュボードをその行の値で開きます。開くセルの列に `open` を書きます。

```json
"columns": [
  { "field": "受注番号", "open": { "dashboard": "受注明細", "params": { "受注番号": "受注番号" } } },
  "受注日",
  "顧客名"
]
```

`dashboard` は開くダッシュボードの名前（`dashboards/<名前>.dash.json`）、`params` はそのダッシュボードのパラメーターの名前と、渡す値です:

| 書き方 | 渡す値 |
| --- | --- |
| `"受注番号"`（列の名前） | クリックした行の、その列の値。`columns` に出していない列（`hidden` の列や、書いていない列）でもよい |
| `{ "param": "開始日" }` | このダッシュボードのパラメーターの、今読んでいる値（「表示」を押したあとの値） |
| `{ "value": 1 }` | 書いた値（`1`、`"関東"`、`true`、日付は `"2026-04-01"`）。文字で書いても、開くダッシュボードのパラメーターの型で読む（`"1"` は `integer` なら 1） |

- 書かなかったパラメーターは、開いたダッシュボードの既定値です。値は開くダッシュボードのパラメーターの型に直して渡します（`integer` のパラメーターに `"5"` の列は `5`、`text` のパラメーターに数の列は `"1001"`、複数の値のパラメーターに列の値はその 1 つだけ）。`{ "param": … }` と `{ "value": … }` の値が型に合わないときは、そのパラメーターを既定値にします。
- リンクになるのは、値のあるセルで、その行に渡す列の値がそろっているものだけです。渡す列の値が空・NULL か、型に合わない行（`integer` のパラメーターに `"A-1"` など）のセルは、リンクにしません（既定値で開くと、その行のものより多くを読んでしまうため）。Enter か Space でも開きます（Shift などを押しながらでは開きません）。Shift・Ctrl（⌘）を押しながらのクリックは、コピーのためのセルの選択だけです。`click` もある表でも、リンクのセルのクリックは開くだけで、パラメーターに値は入れません（ほかのセルは `click` のとおり）。
- アプリ（`<DevbiApp>`）では、`#/受注明細?受注番号=J1001` に移ります。ブラウザの履歴に残るので、「戻る」で元のダッシュボードに元の値のまま戻ります。開いたダッシュボードは、`"onOpen": "wait"` でも「表示」を待たずにすぐ読みます（「戻る」「進む」でも同じ）。そのアドレスをリンクとして送って開いたときと、ページを読み込み直したとき（ブラウザがタブを開き直したときも）は、ふつうどおり「表示」を待ちます。
- 埋め込みと React の部品では、どこに開くかを置いたページが決めます。`mount(要素, { onOpenDashboard })`（[JavaScript から使う](#3-javascript-から使う)）か `<Dashboard onOpenDashboard={…}>`（[@devbi/react](#devbireact)）に、ダッシュボードの名前と値を受け取る関数を渡します。渡さなければ、セルはリンクになりません。同じ要素に開くときは、こう書きます:

  ```js
  const open = (dashboard, params) => DevBI.mount("#report", { dashboard, params, readAtOnce: true, onOpenDashboard: open });
  DevBI.mount("#report", { dashboard: "受注一覧", onOpenDashboard: open });
  ```

  `readAtOnce: true` の `mount` は、同じダッシュボードを出していても新しく出し直します（値は渡したものと既定値）。React の `<Dashboard>` で同じものを開き直すときは、開くたびに `key` を変えます。

- 開くダッシュボードがまだないとき（SSRS から 1 つずつ移していて、開く先を移す前など）は、表はそのまま出し、その列のセルをリンクにしません（開発者ツールのコンソールと [`devbi-check`](#ファイルを確かめるdevbi-check) に注意が出ます）。開くダッシュボードにないパラメーターを書いたときと、`{ "param": … }` のパラメーターがこのダッシュボードにないときは、表の代わりに「options.columns の「受注番号」の open: ダッシュボード 受注明細 にパラメーター 番号 がありません（あるのは 受注番号）」のように出します。`devbi-check` でも、これらと `{ "value": … }` の値の型を確かめます（エラー）。
- 渡した値は、開いたダッシュボードの欄の値になるだけです。見てよい行の制限には使えません（人によって見てはいけない行は `:user.` で絞ります）。

### サーバーで絞る表（`"rows": "server"`）

結果が数十万行になるレポートの表は、`options` に `"rows": "server"` と書きます。見る人の並べ替え・列の絞り込み・検索欄・合計の行を、ブラウザではなくサーバー（データベース）でして、表は見えている 100 行ずつだけを読みます。100 万行の結果でも、ブラウザに持つのは見たところだけです。サンプルは `examples/sales/dashboards/sales-search.dash.json`（「受注明細の検索」）です。

```json
"options": {
  "columns": ["受注日", "受注番号", "顧客", { "field": "金額", "format": "¥#,##0", "agg": "sum", "style": "bar" }],
  "totals": true,
  "rows": "server"
}
```

- データセットの SQL に [`-- key:`](#行を見分ける列---key) の行が要ります（どの行も毎回同じ順に並べ、100 行の境目で行が抜けたり重なったりしないように）。ないと `pnpm check` のエラーです。結果の列には、どれにも名前を付けます（`COUNT(*) AS 件数`）。
- 読む口は、`api/query` のほかに `api/rows`・`api/values`・`api/aggregate` です（[API の形](#api-の形)）。`devbi-serve`・開発サーバー・Next.js（`createApiHandler`）・[C# の見本](#aspnetcで-api-を出す)が答えます。答えないサーバー（古い版）では、表の代わりに「このサーバーはサーバーで絞る表（"rows": "server"）に対応していません」と出ます。
- 「表示」（パラメーターの値）で読むのは、最初の 100 行と全部の件数です。スクロールすると、その先の 100 行を読みます（速くスクロールして通り過ぎた分は、データベースでも止めます）。パラメーターを変えたときと「更新」では、先頭から読み直します。見る人の並べ替え・絞り込み・列の並びはそのままです。
- 並べ替え・列の絞り込み・検索欄を変えると、サーバーがデータセットの SQL にその条件を付けて実行し直し、件数を数え直します。見る人が並べ替えていないときの並びは、SQL の最後の `ORDER BY`（結果の列の名前で書いたもの）、そのあと `-- key:` の列です。
- 列の絞り込みの値の一覧は、サーバーがほかの列の絞り込みと検索欄で絞った値です（1,000 個まで。多いときは「先頭のみ」と出ます。それより多い列は、条件（含む・以上など）で絞ります）。日付の「今日」「今月」「過去 30 日」は、見る人の PC の日付で決めて送ります。
- 合計の行（`totals`）と、`style` の `"bar"`・`"scale"` の最小と最大は、サーバーが絞り込んだあとの全部の行で数えます（読み込んだ行だけではありません）。`agg` の `avg`・`min`・`max`・`count` は、値の前に「平均」「最小」「最大」「個数」と出ます。
- 検索欄（`search`）は、書かなければ出しません（どの文字の列も、全部の行で探す SQL（`LIKE`）になり、大きな表では重いため）。`"search": true` で出します。探すのは文字の列だけです（数と日付の列は、列の絞り込みで）。文字の比べ方（大文字と小文字、全角と半角）はデータベースの決まり（照合順序）のままです。
- 真偽の列の絞り込みは、値の一覧（はい・いいえ・空白）だけです。
- 使えないもの: グループ（`groupBy` はエラー。列のメニューにも「この列でグループ化」は出ません）、表の中の Ctrl+F（読み込んだ行しか探せないため。検索欄を使います）、スナップショット（いつもデータベースを読みます）。
- 列の幅は、`width` を書かなければ、見出しと最初の 100 行の文字に合わせます。
- 「Excel」「CSV」は、そのときの絞り込み・並べ替え・検索欄で、サーバーから全部の行を読んで書きます（見えている列とその順。合計の行はサーバーが数えたもの）。絞り込みも並べ替えもないときは、データセットの SQL をそのまま実行した順です（SQL の `ORDER BY` の順。同じ値の行どうしや、`ORDER BY` のない SQL では、表の順と違うことがあります）。サーバーの行数の上限（既定 100 万行）を超えると、「… 行を超えました。表の絞り込みかパラメーターで絞ってください」と出ます。「印刷・PDF」は、画面に見えている行です。
- サーバーが読めなかったとき（並べ替えられない型の列で並べ替えたなど）は、表の上にサーバーのメッセージが、表の下に「行の取得に失敗しました」と「再試行」が出ます。データベースが混んでいるときは 503 で、少し待って「再試行」を押します。
- スクロールや絞り込みのたびに SQL が走るので、データセットの SQL は、パラメーターで絞ったあとの行が数十万行くらいまでに収まる形にします（パラメーターの既定値で全部の年を読まないなど）。同じ人の要求は同時に 3 つまで、1 つの接続先で 4 つまでです（[API の形](#api-の形)）。

### 予定表（`schedule`）

担当者の訪問・作業の予定のような「だれが・いつ・何を」の行を、担当者 × 日の表に並べます。予定はデータセット（`api/<名前>.sql`）が会社のデータベースから読むので、予定を別のサービスに写して合わせる必要がありません。スマホのような狭い画面では、日ごとの一覧になります。サンプルは `examples/sales/dashboards/schedule.dash.json`（「担当者の予定」）と `api/schedules.sql` です。

```json
{
  "id": "plan", "x": 0, "y": 0, "w": 12, "h": 10, "type": "schedule", "title": "予定表",
  "query": { "dataset": "schedules" },
  "options": {
    "lane": "担当者",
    "start": "開始",
    "end": "終了",
    "text": "行き先",
    "color": "種類",
    "colors": { "訪問": "blue", "作業": "aqua", "社内": "yellow", "出張": "red", "休み": "gray" },
    "details": ["種類", "行き先", "開始", "終了", "顧客", "メモ", "課"],
    "period": { "from": "from", "until": "until" }
  }
}
```

```sql
-- param: from date label=期間（から） default=today hidden
-- param: until date label=期間（の次の日） default=today+7 hidden
-- param: section text label=課 optional values=sections
SELECT st.name AS 担当者, st.section AS 課, s.id AS 予定ID, s.kind AS 種類, s.title AS 行き先,
       s.starts_at AS 開始, s.ends_at AS 終了, c.name AS 顧客, s.note AS メモ
  FROM staff st
  LEFT JOIN schedules s ON s.staff_id = st.id AND s.starts_at < :until AND s.ends_at >= :from
  LEFT JOIN customers c ON c.id = s.customer_id
 WHERE (:section IS NULL OR st.section = :section)
 ORDER BY st.sort_order, s.starts_at
```

SQL の結果の 1 行が 1 つの予定です。`options` で、どの列を何に使うかを決めます。

| キー | 中身 |
| --- | --- |
| `lane` | 行にする列（担当者、車、部屋など。要る）。行は、その値が結果に出てきた順（SQL の `ORDER BY` の順）。空の値は「（空欄）」の行 |
| `start` | 予定の最初の日の列（要る）。日付か日時。時刻があれば、予定の前に `9:00–10:00` のように出す |
| `end` | 予定の最後の日の列。日付ならその日まで（その日を含む）、日時ならその時刻まで。何日も続く予定は、どの日のマスにも出す（最初の日は `9:00〜12/3 17:00`、次の日からは `〜12/3 17:00`）。書かなければ `start` の日だけ。`start` より前の値も `start` の日だけ |
| `text` | 予定に出す文字の列（行き先、件名）。書かなければ、ほかのキー（`lane`・`start`・`end`・`color`）で使っていない最初の列 |
| `color` | 予定を色分けする列（種類など）。上に、その期間に出てくる値と色の見本が並ぶ。色だけに頼らないよう、読み上げにも値を入れる |
| `colors` | 値ごとの色: `{ "訪問": "blue", "休み": "gray" }`（数の値は `"1000"` のように、3 桁の区切りなしで書く）。色は `blue`・`orange`・`aqua`・`yellow`・`magenta`・`green`・`violet`・`red`（グラフの系列の 8 色）と `gray`（目立たせないもの）。書かない値は、まだ使っていない色をこの順に、値が出てきた順に（8 色を使い切ったら `gray`）。ページを開いている間、値の色は変わらない。同じ日のマスにはどの色どうしも並ぶので、4 色くらいまでにします。`blue`・`aqua`・`yellow`・`red` は、色覚の多様性があっても見分けやすい組み合わせです（`blue` と `violet`、`orange` と `green` は見分けにくい） |
| `details` | 予定をクリックしたときに出す列とその順。書かなければ全部の列（`lane` の列は、いつもいちばん上） |
| `period` | 出す日を、ダッシュボードの日付のパラメーターから読み、日を動かすときに書きかえる: `{ "from": "from", "until": "until" }` か `{ "from": "from", "to": "to" }`（下記）。書かなければ、タイルが自分で日を持ち、読んだ行のうちその日の分を出す |
| `view` | `period` がないときの、開いたときの日の数: `week`（1 週。既定）・`two-weeks`（2 週）・`month`（月） |
| `actions` | 予定を開いたときの下のボタン（「直す」「消す」）。書き方は[表の行のボタン](#画面から書き込む表の行のボタンと入力のタイル)と同じ（`multiple` はなし）。[予定表から書き込む](#予定表から足す直す消す) |
| `add` | 空いたところのクリック（スマホは日の「＋」、上の「＋ 予定を足す」）で予定を足す操作: `{ "action": "schedule_add", "params": { "staff": "担当者ID", "starts_at": { "day": "09:00" } } }`（[予定表から書き込む](#予定表から足す直す消す)） |

**日の動かし方**: 上の ‹ と › で前と次の期間、「今日」で今日からの期間（月なら今月）、「1週」「2週」「月」で日の数を変えます。1 週と 2 週は 7 日と 14 日で、今日が出ているときは今日から、出ていないときは出ている最初の日からです。月は 1 日から末日までです。今日は見る人の PC の日付で、その日の列に色が付きます。土曜と日曜は日付の色が変わります。62 日より長い期間は、最初の 62 日だけを出し、そう書きます。

**期間のパラメーター（`period`）**: 何年分もある予定の表を全部読まないように、SQL が見ている期間の分だけを読むようにします。

- 出す日は、パラメーター `from` の日から、`to` の日まで（`to` は最後の日）か、`until` の前の日まで（`until` は最後の日の次の日）です。‹ › などで日を動かすと、タイルがこの 2 つのパラメーターを書きかえ、SQL がその期間で読み直します（同じ期間に戻したときは、覚えておいた結果を出します）。
- 日時の列の予定は、`until` で `s.starts_at < :until AND s.ends_at >= :from` と書くと、その期間にかかる予定を（前の期間から続く予定も）どのデータベースでも同じに読めます。日付の列なら `to` で `s.start_date <= :to AND s.end_date >= :from` と書けます。
- 2 つのパラメーターは 1 つの日付（`date`。`date[]` は使えません）にして、既定値（開いたときの日。`default=today` と `default=today+7`、`to` なら `default=today+6`）を書きます。ふつうは `hidden` で欄を出しません。ほかのパラメーター（上の課など）はふつうの欄に出ます。`devbi-check` がこれらを確かめます（パラメーターがない、1 つの日付でない、`hidden` か `optional` なのに既定値がない、既定値の期間が最後の日から始まる（`until` を `default=today` にしたなど）はエラー）。
- 日を動かすと、アドレスに 2 つのパラメーターがそろって残ります（`#/schedule?from=2026-12-07&until=2026-12-21`）。そのアドレスをリンクで送ると、同じ日が開きます。今日からの 1 週（どちらも既定値）のときは、アドレスに書かず、あとで開いてもその日からの 1 週です。埋め込みの `params` でも、開く期間を渡せます。
- 期間の値がおかしいとき（アドレスを手で書き、最後の日が最初の日より前など）は、予定表の代わりにそのわけと「今日」のボタンを出します（「今日」で今日からの期間に戻ります）。

**予定のない人も行に出す**: 予定の表から読むと、その期間に予定のない人の行が出ません。上の SQL のように、人の表から予定の表を `LEFT JOIN` し、期間の条件は `ON` に書きます（`WHERE` に書くと、予定のない人が消えます）。`start` が NULL の行は、行の名前だけになります。

**日付と時刻**: データベースの日付と時刻を、そのまま（見る人の PC の時間帯でずらさずに）使います。日付と時刻を文字で持つ列（SQLite など）は、`2026-12-07`、`2026-12-07 09:30`、`2026/12/7 9:30` の形を読みます。日付として読めない `start` の行は出さずに、何行あったかを表の上に書きます。終わりが 0:00 ちょうどの日時は、日付だけと同じに読んで、その日を含みます。終日の予定を「12/7 0:00〜12/8 0:00」のように次の日の 0:00 で持つデータベースでは、SQL で 1 秒引いた値を返します（SQL Server なら `DATEADD(second, -1, s.ends_at) AS 終了`）。

**狭い画面（スマホ）**: タイルの幅が 600px より狭いと、日ごとの一覧になります（横にスクロールしません）。「全員」では、その日の予定を、人の名前を付けて行の順に並べます。上の選び欄で 1 人を選ぶと、その人の予定だけになり、選んだ人はその端末に覚えておきます（現場の人が、毎回自分を選ばずに済むように）。予定のボタンは、指で押せる高さ（44px）です。

**予定の詳しい中身**: 予定をクリック（Enter・Space）すると、その行の `details` の列を画面の上に出します（スマホでは画面の下から）。Escape、「閉じる」、外側のクリックで閉じ、クリックした予定に戻ります。空の値は「—」です。`options.actions` があれば、その下に「直す」「消す」のボタンが並びます（Tab はこの中のボタンを回ります）。

**読んでいる間と、読めなかったとき**: 日を動かしてから答えが来るまでは、表を薄くし、「予定なし」とは出しません。データベースが答えなかったとき（時間切れ、行が多すぎるなど）は、表の上にそのわけを出します。‹ › や「1週」で、ほかの日を読み直せます。

- 「Excel」「CSV」は、今の期間で読んだ行を、SQL の結果のまま表で書きます（2 行目にパラメーターの値）。「印刷・PDF」は、画面に見えている表を印刷します（‹ › などのボタンは出しません）。
- 予定の入力（空いたマスで足す、予定を直す・消す）は、[予定表から（足す・直す・消す）](#予定表から足す直す消す)にあります。
- GUI エディタでは、「データ」でデータセットを選び、`lane` などの列の名前は「表示」に書きます。

### パラメーターの欄

- 欄は、データセットのタイルが使うパラメーターごとに 1 つです。並びは、dash.json の `params` に書いた順、そのあとタイルの順（上から、左から）に、SQL の `-- param:` の順です。
- 同じ名前のパラメーター（大文字と小文字は区別しない）は、データセットが違っても 1 つの欄です。型が違うとエラーです。表示名（`label`）や既定値が違うときは、dash.json の `params` でどちらかに決めます。
- 候補（`values`）のデータセットのパラメーターも欄になります。地域を選ぶと、その地域の顧客だけが候補になる、のような連動です。上の欄の値を変えて、下の欄の値が新しい候補にないときは、下の欄は既定値に戻ります（既定値がなければ空）。候補は 10,000 件まで出します。

| パラメーター | 欄 |
| --- | --- |
| `date` / `datetime` | ブラウザの日付（日時）の入力。選ぶか、打って Enter か、欄を離れると決まる |
| `text`・`integer`・`number` | 文字の入力。Enter か、欄を離れると決まる。型に合わない値は、欄の横に「整数を入れてください」など |
| `boolean` | はい / いいえ |
| 候補（`values`）あり | 一覧から選ぶ。`optional` なら「（指定なし）」もある |
| 複数の値で候補あり | チェックの一覧（「すべて選ぶ」「すべて外す」）。閉じたときに決まる。全部なら「すべて（6）」 |
| 複数の値で候補なし | `,` 区切りで打つ |
| `hidden` | 欄を出さない（値は既定値、URL、埋め込みから） |

- 既定値の日付の言葉（`today`、`month_start`、`fiscal_year_start` など）は、見ている人の PC の日付で決めます。`fiscal_year_start`（年度の始まり）の月は、dash.json の `fiscalYearStart`（既定は 1）です。
- `default=all`（候補の全部）は、候補を読み終えてから表を読みます。候補を読めないときは、表は「地域を入れてください」のように値を求めます。
- 複数の値は、1 つのパラメーターで 1,000 個まで送れます（サーバーの上限。「すべて」も同じ）。超えると表に「… 1,000 個までです」と出ます。候補が多いパラメーターは、`all` にせず、上の欄で候補を絞ります。
- 値がないパラメーター（`optional` でなく、既定値もない）があると、表は読まずに「受注日（から）を入れてください」と出します。
- 値は、欄で決まるとすぐに表を読み直します。dash.json に `"apply": "button"` と書くと、欄の右に「表示」のボタンが出て、押したときに読み直します（いくつも変えてから 1 回だけ読むとき）。候補の連動は、「表示」を押す前の欄の値で動きます。
- `"apply": "button"` でも、開いたときは既定値ですぐ表を読みます。社内の照会画面のように、条件を入れて押すまでデータベースを読まない形にするときは、`"onOpen": "wait"` と書きます（`apply` は書かなくても `"button"` になります。`"auto"` と一緒には書けません）。
  - 待つのは、データセットを読むタイル（`query.dataset` の表と、データセットを読む自作タイル）です。同じダッシュボードの指標ファイルのタイル（`read_api` で API を読むものも）は、開くとすぐ読みます。データセットを読むタイルがないダッシュボードには書けません（自作タイルがあれば書けます）。
  - 開くと、欄（候補の一覧は読みます）と「表示」のボタンが出て、表は「条件を入れて「表示」を押してください」と出します。「更新」は押せません。
  - 最初の「表示」は、欄を変えていなくても押せます。押したあとは `"apply": "button"` と同じです。
  - 値の入ったリンク（`#/sales-search?from=2024-04-01`）や埋め込みの `params` で開いても、欄にその値が入るだけで、「表示」を押すまで読みません。ほかのダッシュボードの表のセル（[`open`](#セルのクリックで別のダッシュボードを開くopen)）から開いたときだけは、渡された値ですぐ読みます。
  - GUI エディタのプレビューは、ボタンを待たずに既定値で読みます（列を選ぶため）。
- 欄の値は、見る人が選べる絞り込みです。見てよい行の制限（権限）ではありません。人によって見てはいけない行があるなら、SQL の中を `:user.` で絞ります（[利用者ごとに見える行を変える](#利用者ごとに見える行を変える行レベル制御)）。値は、サーバーでも型を確かめます。

### dash.json の `params`

欄の表示名や既定値を、このダッシュボードだけ変えるときに書きます。

```json
"params": {
  "from": { "label": "いつから", "default": "year_start" },
  "since": { "type": "date", "label": "いつから" },
  "customer": { "hidden": true }
}
```

- キーは `-- param:` の行と同じ（`type`・`label`・`default`・`values`・`optional`・`hidden`）で、SQL の行より優先します。`type` は `"date"` や `"text[]"` のように書き、SQL の行の型と違うとエラーです。
- どのデータセットのパラメーターでもない名前（`query.params` の `{ "param": … }` でだけ使う名前）には、`type` が要ります。
- `default` は値（複数の値なら配列）か、`-- param:` と同じ言葉（`"fiscal_year_start"`、`"today-30"`、`"all"`）です。
- `user` と、`user.` で始まる名前は使えません（ログインした人の値のために取ってあります）。
- 書いた順に欄が並びます。

### URL・埋め込み・React から値を渡す

- アプリ（`<DevbiApp>`）では、URL の `#/` のあとに値が入ります: `#/sales-report?from=2024-04-01&regions=関東&regions=近畿`。欄の値を変えると URL も変わる（ブラウザの履歴は増えない）ので、そのままリンクにして渡せます。既定値のままの値は入りません（`today` のような既定値は、リンクを開いた日の値になります）。空にした `optional` の値と、何も選ばない複数の値は `to=`・`regions=` です。型に合わない値は使わず、既定値で開きます（開発者ツールのコンソールに注意が出ます）。開いたあとにアドレスを書きかえたときは、書いていないパラメーターは既定値に戻ります。
- 埋め込み: `<div data-devbi="sales-report" data-devbi-params='{"from": "2024-04-01", "regions": ["関東"]}'>`（[属性](#2-画面に-2-行を足す)）。JavaScript からは `mount(el, { params, onParamsChange })`。埋め込みと React の部品は、置いたページの URL を変えません。
- React: `<Dashboard>` の `params` と `onParamsChange`（下の例）。`params` を変えると、その欄の値も変わります（ほかの欄はそのまま）。`onParamsChange` は、どれかの値が変わるたびに、全部の値で呼ばれます。

  ```tsx
  <Dashboard project={project} name="sales-report" params={{ customer: 1024 }} onParamsChange={(values) => setValues(values)} />
  ```

- 渡した値も型で確かめ、合わない値は使いません（コンソールに注意が出ます）。日付は `"2024-04-01"`、日時は `"2024-04-01T09:00"`、複数の値は配列です。

### SSRS のレポートを移す（devbi-ssrs）

SQL Server Reporting Services（SSRS）のレポート定義（`.rdl`）から、上のレポートのファイルを書き出します。データセットの SQL とパラメーター、表の列・グループ・合計を移し、移せなかったものは、レポートごとの「手で直すこと」の一覧に出します。コマンドは `@devbi/vite` に入っています。サンプルは `examples/sales/ssrs/受注一覧.rdl`（SSRS 2012 の形式）と、そこから書き出した `dashboards/受注一覧.dash.json`・`api/受注一覧.受注.sql`・`api/受注一覧.地域一覧.sql`・`ssrs/受注一覧.md` です。受注一覧の受注番号のクリックで開く `ssrs/受注明細.rdl`（ドリルスルー）と、そこから書き出したファイルもあります。

```
$ npx devbi-ssrs reports/ --connection 販売DB=
受注一覧: 4 個のファイル。手で直すこと 3 件（ssrs/受注一覧.md）
  dashboards/受注一覧.dash.json
  api/受注一覧.受注.sql
  api/受注一覧.地域一覧.sql
  ssrs/受注一覧.md

接続先の URL を .env.local（devbi-serve や C# なら、その置き場所の設定）に書きます:
  DEVBI_DB: データソース 販売DB（サーバー dbserver、データベース Sales、種類 SQL）

次に: devbi-check で SQL をデータベースに流して確かめ、ssrs/ のメモの「手で直すこと」を片付けます。
```

- `.rdl` は、レポートが多ければ [`devbi-ssrs-pull`](#レポートサーバーからまとめて取り出すdevbi-ssrs-pull) でレポートサーバーからまとめて取り出します。1 つずつなら、SSRS 2012 までのレポート マネージャーなら、レポートの ▾ のメニューの「ダウンロード」（またはレポートの「プロパティ」の「ダウンロード」）、2016 以降の Web ポータルなら「…」の「ダウンロード」で取り出します。Report Builder や Visual Studio のプロジェクトにある `.rdl` もそのまま読めます。2005・2008・2010（SSRS 2008 R2〜2014）・2016（SSRS 2016 以降）のどの形式も読みます。文字コードは UTF-8 と UTF-16、ほかのツールで保存し直したファイルなら XML の宣言にある文字コード（Shift_JIS など）。
- フォルダを渡すと、その中（下のフォルダも）の `.rdl` を全部書き出します。読めないファイルがあっても、ほかのレポートは書き出します（読めなかったファイルと理由を出し、終了コード 1）。ファイルは PC の外に出ません（データベースにもつなぎません）。
- 名前は `.rdl` のファイル名です（空白や `/`・`.`・`?` などは `_` に）。`dashboards/<名前>.dash.json`（`#/<名前>`）、データセットごとの `api/<名前>.<データセット>.sql`、メモの `ssrs/<名前>.md` を書きます。
- 書き出す先にもうファイルがあると、何も書かずに止まります（終了コード 1）。`--force` で書き直しますが、手で直したところも消えるので、直し始めたあとは使いません。書き出す先がシンボリックリンクのときは、`--force` でも何も書きません（リンクの先のファイルを書き換えないため）。
- 書き出したら、接続先を `.env.local` に書き、[`devbi-check`](#ファイルを確かめるdevbi-check) で SQL をデータベースに流して（列の名前も確かめます）、メモの「手で直すこと」を片付けます。済んだら `ssrs/` のメモは消してかまいません。

`devbi-ssrs <.rdl | フォルダ> … [オプション]`:

| オプション | 中身 |
| --- | --- |
| `--dir` | 書き出すプロジェクトのフォルダ。既定は今のフォルダ |
| `--name` | レポートの名前（`.rdl` が 1 つのときだけ）。既定はファイル名 |
| `--connection <データソース>=<接続名>` | SSRS のデータソースを、どの接続（`-- connection:`）で読むか。データソースは、レポートの中の名前・接続文字列のデータベースの名前・共有データソースの名前のどれでも（大文字と小文字は区別しない）。接続名を空にする（`販売DB=`）と、`-- connection:` の行を書かず `DEVBI_DB` で読む。何度でも書ける。どのデータソースにも当たらなかったものは、そう出す |
| `--dry-run` | 書き出さずに、できるファイルと「手で直すこと」の数、要る接続、もうあるファイルだけを出す |
| `--force` | もうあるファイルを書き直す |

同じ接続名（たとえば同じデータベースの名前 `Sales`）に、違うサーバーの埋め込みのデータソースがまとまったときは「注意」を出します。別のデータベースなら、`--connection` で分けます。

**移すもの**

| SSRS | DevBI |
| --- | --- |
| データセットのクエリ（テキスト） | `api/<名前>.<データセット>.sql` の SELECT。パラメーターの `@名前`（SQL Server）を `:名前` に書き換える。Oracle の `:名前`、OLE DB・ODBC の `?`（クエリのパラメーターの順）も。先頭の `SET NOCOUNT ON;` や `SET TRANSACTION ISOLATION LEVEL …;` は除く（`READ UNCOMMITTED` だったものは、メモに `WITH (NOLOCK)` の書き方を出す） |
| クエリのパラメーターの値 | `=Parameters!開始日.Value` は `:開始日`（レポートのパラメーターの名前）。決まった値は SQL に直接書く（`=10` は数、`01` や `="A"` は文字の `N'01'`・`N'A'`）。`=User!UserID` は `:user.id`（[行レベル制御](#利用者ごとに見える行を変える行レベル制御)） |
| データソース | `-- connection:` の行。名前は、埋め込みのデータソースなら接続文字列のデータベースの名前（`Initial Catalog`）、共有データソースならその名前。変えるときは `--connection` |
| レポートのパラメーター | 使うデータセットの [`-- param:`](#パラメーターの型---param) の行。型は String → `text`、Integer → `integer`、Float → `number`、DateTime → `date`（既定値に 0:00 でない時刻があれば `datetime`）、Boolean → `boolean`。複数の値は `text[]` など。プロンプト → `label`、Null 値を許可・空白を許可 → `optional`、非表示・内部 → `hidden`。並びは dash.json の `params` に SSRS の順で書く。DevBI で取ってある名前 `User` は `User_` に |
| 既定値 | 値（複数の値も）。`=Today()` → `today`、`=DateAdd("d", -7, Today())`・`=Today.AddDays(-7)` → `today-7`、`=DateSerial(Year(Today()), Month(Today()), 1)` → `month_start`（`Month(Today()) - 1` は `previous_month_start`、`+ 1` は `next_month_start`、日が `0` なら前の日 `month_start-1`）、`=DateSerial(Year(Today()), 1, 1)` → `year_start`。`="2025/04/01"` のような式の中の値も。`=Nothing` は既定値なし。候補と同じデータセットの全部を選ぶ既定値 → `all` |
| 使用できる値 | クエリから取るもの → `values=<名前>.<データセット>`（そのデータセットの 1 列目が値、2 列目が表示名になる並びのとき）。値を書いた一覧 → その一覧を返す `api/<名前>.<パラメーター>_values.sql`（そのパラメーターを読むデータセットと同じ接続） |
| 表（Tablix、2005 形式の Table） | 表のタイル（`"type": "table"`）1 つ。見出しの行の文字 → `label`、明細の行の `=Fields!列.Value` → `columns`（列はクエリの列の名前）、書式 `N0`・`C0`・`P1`・`F2`・`E2`・`#,##0`・`#,##0 kg` など → `format`（日付の書式は使わず、いつも `2026/4/1`。`d`・`f` は、フィールドの型が書いていないと日付か数字か分からないので使わない）、行のグループ → `groupBy`、グループと合計の行の `Sum`・`Avg`・`Min`・`Max`・`Count`・`CountRows` → `agg`、合計の行 → `totals`（明細の上にあった合計の行も、DevBI では表のいちばん下）、非表示の列 → `hidden`。表の名前がタイルの `id`。セルに画像やインジケーターのある表も表にし、そのセルだけを手で直すことに出す |
| ドリルスルー（明細の行のセルの「アクション」の「レポートに移動」） | その列の [`open`](#セルのクリックで別のダッシュボードを開くopen)。レポートの名前（パスの最後。`.rdl` は除き、大文字と小文字は区別しない）→ `dashboard`、パラメーターの値の `=Fields!列.Value` → 列の名前、`=Parameters!X.Value` → `{ "param": "X" }`、決まった値 → `{ "value": "…" }`（文字で。日付は `2024-04-01` の形）。「省略」にしたパラメーターと、開く先のダッシュボードに欄のないパラメーター（そのレポートのデータセットが使っていないもの）は渡さない。開く先のレポートも devbi-ssrs で移す（同じフォルダにあれば一緒に移る。前に移したものはプロジェクトから読む） |
| 「レポートの表示」のボタン | dash.json の `"apply": "button"`（既定値がそろっていれば、開いたときに読む。押すまで読まないなら `"onOpen": "wait"` を足す） |

`C`（通貨）の記号は、レポートの言語が日本語（`ja-JP`）か書いていなければ `¥`、`en-US` なら `$` です。

**手で直すこと（メモに出るもの）**

- ストアドプロシージャを呼ぶデータセット: DevBI は SELECT か WITH の文 1 つだけを読むので、中身の SELECT を書きます（データベースでインラインの表値関数にして `SELECT * FROM dbo.fn(:開始日)` と書く手もあります）。SQL ファイルには、パラメーターの行を `-- TODO param:` として書いておくので、SELECT を書いたら `-- param:` に直します。
- 式で組み立てるクエリ（`="SELECT … " & Parameters!X.Value`）、2 つ以上の文や変数（`DECLARE`）のあるクエリ、Analysis Services（MDX）や XML のデータソース、共有データセット（`.rsd`）。
- 式の値のクエリのパラメーター、上にない式の既定値、データセットから取る既定値（`all` のほか）、値と表示名の列の並びが違う候補。
- 計算フィールドの列と、`=Fields!…` だけでない式の列（SQL の列にします）。データセット・表・グループのフィルター（SQL の WHERE にします）。式で出し入れする列。
- マトリックス（列のグループのある表。データセットの列をそのまま並べた表にします）、グラフ・ゲージ・地図・サブレポート・一覧（リスト: 明細が四角形 1 つの Tablix）、表のセルの中の画像・インジケーター・データバー（列の `style` の `"bar"`・`"scale"` で近い形にできます）、ハイパーリンク（URL を開くアクション）、独自のコード（`Code.…`）。
- ドリルスルーのうち、開くレポートが式のもの、パラメーターの値が式のもの（SQL の列にすれば、列の名前で渡せます）、1 つのセルに 2 つ以上あるもの、グループと合計の行のセルのもの、SQL の列をそのまま出すのでないセル（「詳細」のような決まった文字、式、計算フィールドのセル）のもの、マトリックス・一覧（リスト）・グラフの中のもの（DevBI で開けるのは、表の明細の行の、SQL の列のセルから）。開く先のレポートをまだ移していないもの（そのレポートも devbi-ssrs で移します）。このレポートの欄にないパラメーターの値を渡していたもの、開く先に欄のないパラメーターに渡していたもの、「省略」が式のもの（DevBI ではいつも渡します）。
- `=User!UserID` で絞るデータセット: `:user.id` にしたので、プロジェクトが[行レベルのモード](#行レベルのモード絞り忘れを止める)になります。ホストからログインした人を渡し、ほかの `api/*.sql` にも `:user.` か `-- access: all` を書きます。SSRS の「内部」のパラメーターは `hidden` になりますが、URL や埋め込みから値を変えられます。
- 接続名に日本語があるとき（`DEVBI_DB_<名前>` は英数字だけを残すので、ほかの名前と重なることがあります）。`--connection 基幹DB=kikan` のように英数字の名前を付けて書き出し直します。

移さないもの（メモにも出しません）: 表の外の文字（表題など。ダッシュボードの見出しはレポートの名前）、ページのヘッダーとフッター、印刷の形（ページ切り・用紙）、色や罫線、表の並べ替え（最初の並びは SQL の `ORDER BY`）、グループを閉じた形で始めること。

#### レポートサーバーからまとめて取り出す（devbi-ssrs-pull）

レポートが多いときは、1 つずつダウンロードする代わりに、レポートサーバーのデータベース（`ReportServer`）から、全部の `.rdl` と棚卸しの表をまとめて取り出します。どれから移すか（よく使われているもの、もう使われていないもの、手で直すことが少ないもの）を決めるのに使います。コマンドは `@devbi/vite` に入っています。データベースは読むだけで（SELECT だけ）、サーバーのものは何も変えません。

```
$ npx devbi-ssrs-pull --db "mssql://devbi_ssrs:…@dbserver/ReportServer"
ReportServer のレポート 120 個（ほかに リンク レポート 5、共有データセット 3）
  実行ログ（2026-10-07 から。サーバーは 60 日分を残す）: 人が開いたもの 48 個、購読だけで動いたもの 2 個、どちらもないもの 75 個
  購読: 3 個のレポートに 4 個（配信: メール 3 個のレポート、ファイル共有 1 個のレポート）
  devbi-ssrs で手で直すこと（目安）: 0 件 30 個、1〜3 件 55 個、4 件以上 33 個、読めない 2 個

ssrs/rdl に 123 個のファイルと、棚卸しの ssrs/rdl/inventory.csv（Excel で開けます）を書きました。

次に: 移すレポートを選んで、devbi-ssrs ssrs/rdl/<フォルダか .rdl> で書き出します。
```

- レポートは、サーバーのフォルダのとおりに `ssrs/rdl/販売/受注一覧.rdl` のように書きます（共有データセットは `.rsd`）。中身はサーバーにあるそのままです。ファイル名に使えない文字は `_` に、Windows が使わせない名前（`CON`・`AUX`・`NUL`・`COM1` など）は後ろに `_` を足し、長すぎる名前は短くして見分けるための文字を足します。同じファイル名になるもの（SharePoint のモードの `受注.rdl` と `受注` など）は `受注 (2).rdl` のように番号を付けます。どのファイルになったかは `inventory.csv` の「ファイル」の列にあります。
- 中身は 50 個ずつ（大きいものは合わせて 32 MB までずつ、それより大きいものは 1 つずつ）読んで、読んだそばから書くので、レポートが多くてもメモリーを使い切りません。
- `inventory.csv`（UTF-8、Excel でそのまま開けます）は、1 行に 1 つのレポートで、パス、種類（レポート・リンク レポート・共有データセット）、人が最後に開いた日時、人が開いた回数、開いた人の数、購読での実行、1 回で読んだいちばん多い行数、購読の数と配信（メール・ファイル共有など）、devbi-ssrs で書き出したときの「手で直すこと」の数の目安、非表示、リンク レポートの元、ファイル、更新日時と更新した人、作成日時と作成した人、メモ（読めないレポート、中身がないもの、ほかのフォルダにある同じ名前のレポート、リンク レポートの移し方、リンク レポートから開かれているもの、ほかのレポートのサブレポートとして使われているもの）。
- 開いた回数は SSRS の実行ログ（表 `ExecutionLogStorage`。SSRS 2005 は `ExecutionLog`）から数えます。数えるのは人がレポートを開いた回数だけで、開いたあとのページ送り・並べ替え・Excel などへの書き出し（ログの `Source` が Session）や、キャッシュの更新は数えません。購読で動いた回数は「購読での実行」に分けて出します。サーバーが残すのは既定で 60 日分なので、それより前に使われたかは分かりません（いつからのログかと、サーバーが何日分残すかを最初の行に出します）。ログを読めないとき、サーバーがログを止めているとき（`EnableExecutionLogging` が False）は、そう出します。
- リンク レポートで開いた回数は、リンク レポートの行に出ます。元のレポートの行のメモに「リンク レポート N 個からも開かれています（人が開いた回数 M）」と出るので、元のレポートの回数が 0 でも使われていないとは限りません。サブレポートは親のレポートを開いたときに使われるので、そのメモ（「… の中にサブレポートとして出ます」）があれば親の回数を見ます。
- 「購読」は、メールやファイル共有に配信するものだけを数えます（キャッシュを更新する計画や、キャッシュを満たすだけの NULL の配信は数えません。止めてある購読は数えます）。
- 「手で直すこと」の数は目安です。サーバーのレポートを全部 devbi-ssrs で書き出すつもりで数えるので（ドリルスルー先のダッシュボードはあるものとする）、一部だけを書き出すと、それより多くなることがあります。
- 書き出す先にもうファイルがあると（`inventory.csv` も）、何も書かずに止まります（終了コード 1）。サーバーの新しい中身で書き直すときは `--force`。`--force` は、サーバーで消したり名前を変えたりしたレポートのファイルを消さず、同じ名前のレポートの `(2)` の付き方も変わることがあるので、取り出し直すなら空のフォルダに取り出すのが確かです。書き出す先のファイルや途中のフォルダがリンクなら、またフォルダを作るところにファイルがあれば、何も書かずに止まります（リンクの先のファイルを書き換えないため）。途中で書けなくなったら、それまでに何個書いたかを出して止まるので、直してから `--force` で取り出し直します。

`devbi-ssrs-pull [オプション]`:

| オプション | 中身 |
| --- | --- |
| `--db` | レポートサーバーのデータベースの URL（`mssql://ユーザー:パスワード@サーバー/ReportServer`。書き方は[接続先](#接続先)の SQL Server と同じ）。書かなければ、環境変数か今のフォルダの `.env.local` の `DEVBI_SSRS_DB` |
| `--out` | 書き出すフォルダ。既定は `ssrs/rdl` |
| `--force` | もうあるファイルを書き直す |

データベースのユーザーには、次の表を読む権限だけを付けます（`ReportServer` は、データベースの名前に合わせて読み替えます）。SQL Server 認証のユーザーか、Windows のアカウント（URL に `?domain=` とそのパスワードを書く）でつなぎます。

```sql
-- SQL Server 認証のログイン（Windows のアカウントなら CREATE LOGIN [CORP\taro] FROM WINDOWS; で、下の devbi_ssrs も [CORP\taro] に）
CREATE LOGIN devbi_ssrs WITH PASSWORD = N'…';
USE ReportServer;
CREATE USER devbi_ssrs FOR LOGIN devbi_ssrs;
GRANT SELECT ON dbo.Catalog TO devbi_ssrs;
GRANT SELECT ON dbo.Users TO devbi_ssrs;
GRANT SELECT ON dbo.ExecutionLogStorage TO devbi_ssrs;  -- SSRS 2005 は dbo.ExecutionLog
GRANT SELECT ON dbo.ConfigurationInfo TO devbi_ssrs;
-- 購読は、配信のしかたと種類だけ（宛先や設定の列は読ませない）
GRANT SELECT ON dbo.Subscriptions (Report_OID, DeliveryExtension, EventType) TO devbi_ssrs;
```

- 取り出す中身はネットワークを通るので、`--db` の URL に `?encrypt=true`（`?domain=` と並べるなら `&encrypt=true`）を付けることを勧めます。TLS 1.2 を使えない古いサーバー（更新を当てていない SQL Server 2012 など）は、これでつなげないことがあります。

- `Catalog` の中身には、レポートのクエリ（SQL）と、レポートに埋め込んだデータソースの接続文字列が入っています（保存した資格情報は SSRS が別の表に暗号化して持つので入りませんが、接続文字列に直接パスワードを書いたレポートは、そのまま入ります）。取り出したフォルダは、レポートと同じように社内だけで扱います。`inventory.csv` には、レポートを作った人・更新した人のアカウント名も入ります。

## ASP.NET（C#）で API を出す

`devbi-serve` を別に動かさず、ASP.NET のアプリに同じ API（[API の形](#api-の形)）を足す見本です（`dotnet/`）。データベースは SQL Server だけです。アプリのログイン（Windows 認証など）がそのまま API にもかかります。

| プロジェクト | 中身 |
| --- | --- |
| `dotnet/src/DevBI.Server` | API の本体。`api/*.sql` を読んで確かめ、SQL Server で実行し、Arrow で返す。[書き戻し](#aspnet-で書き込む書き戻し)の `actions/*.sql` も。Web の仕組みには依存しない（netstandard2.0 と net10.0。.NET Framework 4.7.2 以降でも動く） |
| `dotnet/src/DevBI.Server.AspNetCore` | ASP.NET Core（.NET 10）用。`app.MapDevBIApi(...)` |
| `dotnet/src/DevBI.Server.SystemWeb` | .NET Framework の ASP.NET（WebForms、MVC 5）用。`DevBIHttpHandler`（`IHttpHandler`） |
| `dotnet/samples/DevBI.Sample` | サンプル（`examples/sales`）を `devbi-serve` の代わりに ASP.NET Core で出す。書き戻しと偽造防止トークンの形も（ログインはないので、試すときだけ決まった人にする `DevBI:TryUser` がある） |

NuGet にはまだ出していません。アプリのソリューションにプロジェクトを足して参照するか、`DevBI.Server` の 14 の `.cs` をアプリにコピーして、NuGet で `Apache.Arrow` と（.NET Framework では）`System.Text.Json` を入れます。コピーするときは、C# 8 以降の書き方を使っているので、古い形式の `.csproj`（.NET Framework の既定は C# 7.3）に `<LangVersion>latest</LangVersion>` を足します（Visual Studio 2019 以降）。

### ASP.NET Core

```csharp
using DevBI.Server;
using DevBI.Server.AspNetCore;
using Microsoft.Data.SqlClient;

var api = new DevBIApi(new DevBIOptions
{
    // devbi/api/*.sql。wwwroot の外に置く（SQL をブラウザから読ませない）
    Directory = Path.Combine(builder.Environment.ContentRootPath, "devbi"),
    // DEVBI_DB（-- connection: erp なら DEVBI_DB_ERP）の接続。appsettings.json の ConnectionStrings から
    Connect = name => builder.Configuration.GetConnectionString(name) is { Length: > 0 } cs ? new SqlConnection(cs) : null,
});
app.MapDevBIApi("/reports", api).RequireAuthorization();   // /reports/api/schema、/reports/api/query、サーバーで絞る表の api/rows など
```

- ビルドした `dist/` を `wwwroot/reports/` に置くと、ダッシュボードは `/reports/` で開け、API は既定の場所（`/reports/api/`）で答えます。
- `.arrows`（[スナップショット](#毎朝のスナップショット)と、データの Arrow）と、データに使うなら `.parquet` は、ASP.NET Core の静的ファイルが型を知らないので、`FileExtensionContentTypeProvider` に足します（`dotnet/samples/DevBI.Sample/Program.cs`）。
- `MapDevBIApi` の戻り値には、`.RequireAuthorization()` などのふつうの設定が付けられます。
- ログインした人（`HttpContext.User`）は、そのまま API の利用者になります。人ごとに見える行を変えるときは [ASP.NET（C#）でログインした人を渡す](#aspnetcでログインした人を渡す)。

### WebForms・MVC 5（.NET Framework 4.7.2 以降）

`Global.asax` で API を作り、`web.config` で `api/` の下のリクエストを渡します。

```csharp
protected void Application_Start(object sender, EventArgs e)
{
    DevBIHttpHandler.Api = new DevBIApi(new DevBIOptions
    {
        Directory = Server.MapPath("~/App_Data/devbi"),   // ~/App_Data/devbi/api/orders.sql など
        Connect = name => name == "DEVBI_DB" ? new SqlConnection(ConfigurationManager.ConnectionStrings["DevBI"].ConnectionString) : null,
        Log = line => System.Diagnostics.Trace.WriteLine(line),
    });
}
```

```xml
<location path="Scripts/devbi/api">
  <system.webServer>
    <handlers>
      <add name="DevBI" path="*" verb="*" type="DevBI.Server.SystemWeb.DevBIHttpHandler, DevBI.Server.SystemWeb" preCondition="integratedMode" />
    </handlers>
  </system.webServer>
</location>
```

- `dist/` は `~/Scripts/devbi/` に置きます。埋め込みの API の既定の場所（`devbi-embed.js` と同じ場所の `api/`）が `~/Scripts/devbi/api/` なので、`data-devbi-api` は要りません。
- `api/*.sql` は `App_Data` の下に置きます。IIS は `App_Data` のファイルを配りません。
- IIS の統合パイプライン（既定）で、`web.config` に `<httpRuntime targetFramework="4.5" />` 以降があるアプリで動きます（Visual Studio で作ったアプリにはあります）。`System.Data.SqlClient` でも `Microsoft.Data.SqlClient` でもかまいません。
- 書き戻しで偽造防止トークンを確かめるときは、`DevBIHttpHandler` を継いだ型を書きます（[偽造防止トークン（WebForms・MVC 5）](#偽造防止トークンwebformsmvc-5)）。
- MVC 5 のアプリでは、既定のルート（`{controller}/{action}/{id}`）が `web.config` のハンドラーより先に `Scripts/devbi/api/query` をつかむので、`RouteConfig` の `MapRoute` より前に `routes.IgnoreRoute("Scripts/devbi/api/{*pathInfo}");` を足します。
- `web.config` の `<httpErrors existingResponse="Replace">` は、API の日本語のエラーも IIS のエラーページに置き換えます。その設定があるときは、`location` の中で `<httpErrors existingResponse="PassThrough" />` にします。
- 古い形式のプロジェクト（`packages.config`）で `System.Text.Json` を入れると、NuGet が `web.config` にバインド リダイレクトを足します。足されていないと「アセンブリが見つからない」エラーになるので、そのときは NuGet で入れ直します。

### Windows 認証で SQL Server につなぐ

接続文字列に `Integrated Security=true`（`Server=db01;Database=sales;Integrated Security=true;TrustServerCertificate=true`）と書くと、Windows のアカウントで SQL Server につながります。IIS では、アプリケーション プールのアカウント（`IIS AppPool\<プール名>`、ほかのコンピューターの SQL Server からは `<ドメイン>\<Web サーバー名>$`）です。そのアカウントに、読ませる表の SELECT の権限だけを付けます。利用者ひとりひとりのアカウントではつなぎません（人ごとに見える行は、[行レベル制御](#利用者ごとに見える行を変える行レベル制御)で `api/*.sql` の中で絞ります）。

`<identity impersonate="true" />` にしている WebForms のアプリでは、開いた利用者のアカウントでつながることがあります。そのときは利用者ごとの権限になり、ほかのコンピューターの SQL Server には Kerberos の委任の設定が要ります。アプリケーション プールのアカウントでつなぐなら、SQL Server 認証のユーザーを使うのがかんたんです。

### ASP.NET で書き込む（書き戻し）

[書き戻し](#データベースに書き込む書き戻し)の `actions/*.sql` を、ASP.NET のアプリでも動かせます（SQL Server だけ）。`DevBIOptions.ConnectWrite` に、書き込み用の接続を返す関数を渡すと開きます。渡さなければ、今までと同じ読み取りだけの API です（`api/schema` に `actions` がなく、`api/action` は `404`）。

```csharp
var api = new DevBIApi(new DevBIOptions
{
    // devbi/api/*.sql と devbi/actions/*.sql。wwwroot の外に置く
    Directory = Path.Combine(builder.Environment.ContentRootPath, "devbi"),
    Connect = name => builder.Configuration.GetConnectionString(name) is { Length: > 0 } cs ? new SqlConnection(cs) : null,
    // DEVBI_WRITE_DB（-- connection: erp なら DEVBI_WRITE_DB_ERP）。入力用の表にだけ書けるログインにする
    ConnectWrite = name => builder.Configuration.GetConnectionString(name) is { Length: > 0 } cs ? new SqlConnection(cs) : null,
    // 操作ごとの記録（だれが、いつ、どの操作を、どの値で、何行）
    ActionLog = entry => app.Logger.LogInformation("書き戻し {Action} {User} {Status} {Entry}", entry.Action, entry.User, entry.Status, entry.ToJson()),
});
```

- 書き込みには、いつもログインした人が要ります（`HttpContext.User`。Windows 認証なら `CORP\yamada` と AD のグループ）。`-- roles:` の役割は `User.IsInRole` で確かめます。
- `actions/` は `api/` と同じく、ブラウザに配らない場所（`wwwroot` の外、`App_Data`）に置きます。
- 書き込みの接続は、読み取りの接続とは別のログインにします（[接続先](#接続先devbi_write_db)の表の権限）。読み取りが `Integrated Security=true`（アプリケーション プールのアカウント）なら、書き込みは SQL Server 認証のログインにします。同じアカウントに書き込みの権限を付けると、読み取りの API の接続でも書けることになります（[書き込み用のデータベースのユーザー](deploying.md#書き込み用のデータベースのユーザー)）。

#### 偽造防止トークン（ASP.NET Core）

DevBI は、ほかのサイトのページからの書き込みを `Sec-Fetch-Site`・`Origin` で断ります（[ほかのサイトから書かせない](#ほかのサイトから書かせない)）。そのうえで ASP.NET Core の偽造防止トークン（`IAntiforgery`）も確かめるときは、次のようにします（`dotnet/samples/DevBI.Sample/Program.cs`）。

```csharp
builder.Services.AddAntiforgery(o => o.HeaderName = "X-XSRF-TOKEN");
// …
var antiforgery = app.Services.GetRequiredService<IAntiforgery>();
app.Use((context, next) =>
{
    // 画面は書く前に api/schema を読む。そのときに、スクリプトから読める Cookie でトークンを渡す
    if (HttpMethods.IsGet(context.Request.Method) && context.Request.Path.Equals("/reports/api/schema"))
    {
        var tokens = antiforgery.GetAndStoreTokens(context);
        context.Response.Cookies.Append("XSRF-TOKEN", tokens.RequestToken!, new CookieOptions { HttpOnly = false, SameSite = SameSiteMode.Strict, Secure = context.Request.IsHttps });
    }
    return next(context);
});
// 書き込み（POST api/action）は、トークンが合うときだけ API に渡す
app.MapDevBIApi("/reports", api, mayWrite: antiforgery.IsRequestValidAsync).RequireAuthorization();
```

- `MapDevBIApi` の `mayWrite` は、書き込みを API に渡してよいかを答える関数です。`false` なら API に渡さず、`DevBIApi.WriteRefused`（「書き込みの確認（偽造防止のトークン）が合わないので断りました。…」）の `403` を返します。`api/action` の口そのもので確かめるので、`api/action/` のような別の書き方の URL でも抜けられません（パスを比べるミドルウェアで確かめると、抜けられることがあります）。
- DevBI の画面は、`XSRF-TOKEN` の Cookie があれば、書き込みのたびにその値を `X-XSRF-TOKEN` ヘッダーで送ります。`mount` の `fetch` は要りません。
- トークンはログインした人のものです。別の人でログインし直したら、ページを読み直します（画面は開いたときに `api/schema` を読みます）。
- `mayWrite` は API の確かめより先なので、トークンのない書き込みは、ログインしていなくても、書き戻しが閉じていても `403` です。
- ホストがほかのところで断るときは、`DevBIApi.ErrorResponse(status, message)` で API と同じ形（`{"error": …}`）の答えを返せます。画面は入力の箱にその文を出します。

#### 偽造防止トークン（WebForms・MVC 5）

`DevBIHttpHandler` を継いで `MayWrite` でトークンを確かめ、`web.config` の `type` にはその型を書きます。`false` なら API に渡さず、上と同じ文の `403` を返します。

```csharp
using System.Web;
using System.Web.Helpers;
using DevBI.Server.SystemWeb;

public class DevBIHandler : DevBIHttpHandler
{
    protected override bool MayWrite(HttpContext context)
    {
        try
        {
            AntiForgery.Validate(context.Request.Cookies[AntiForgeryConfig.CookieName]?.Value, context.Request.Headers["RequestVerificationToken"]);
            return true;
        }
        catch (HttpAntiForgeryException)
        {
            return false;
        }
    }
}
```

ページには、MVC 5 のビューなら `@Html.AntiForgeryToken()`、WebForms なら `<%= System.Web.Helpers.AntiForgery.GetHtml() %>` でトークンを出し（`__RequestVerificationToken` の隠し欄と Cookie）、`mount` の `fetch` でヘッダーに足します。トークンは、ページと同じオリジンの API にだけ送ります。

```js
const token = document.querySelector("input[name=__RequestVerificationToken]").value;
mount("#schedule", {
  dashboard: "schedule",
  fetch: (url, init) =>
    new URL(url, location.href).origin === location.origin
      ? fetch(url, { ...init, headers: { ...init?.headers, RequestVerificationToken: token } })
      : fetch(url, init),
});
```

`MayWrite` は、メソッドが POST の `api/action` のたびに（API の確かめより先に）呼ばれます。

### `DevBIOptions`

| 名前 | 中身 |
| --- | --- |
| `Directory` | `api/` のあるフォルダ |
| `Connect` | 接続の名前（`DEVBI_DB`、`DEVBI_DB_ERP` など）から、新しい、まだ開いていない `DbConnection` を返す関数。ないときは `null`（「接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください」の `500`）。1 回の API ごとに呼び、使い終わると閉じる（ADO.NET の接続プールが使い回す） |
| `MaxRows` | 1 回に返す行の上限。既定は 1,000,000 |
| `Timeout` | 1 回の SQL の時間の上限。既定は 60 秒。`TimeSpan.Zero` で上限なし |
| `ExposeErrors` | データベースのエラーをそのままブラウザに返す（`devbi-serve` の `--debug`）。既定は `false` |
| `Log` | 1 回ごとの行（`api/orders.sql: 6,044 行、381 ms`。ログインした人がいれば前に ID）と、エラーのくわしい内容を受け取る関数。改行や制御文字は `?` にして 1 行で渡す |
| `RequireUser` | 行レベルのモードにする（[行レベル制御](#aspnetcでログインした人を渡す)）。既定は `false`（ファイルの中身で決まる） |
| `UserCache` | `access/user.sql` の結果を覚えておく時間。既定は 60 秒。`TimeSpan.Zero` で毎回読む |
| `QueueTimeout` | サーバーで絞る表（`api/rows`・`api/values`・`api/aggregate`、絞り込みを付けた `api/query`）で、同じ人の 4 つめからの SQL が順番を待つ時間。既定は 30 秒で、過ぎると `503`（`devbi-serve` の `queueTimeoutMs`） |
| `ConnectWrite` | [書き戻し](#aspnet-で書き込む書き戻し)の接続の名前（`DEVBI_WRITE_DB`、`DEVBI_WRITE_DB_ERP` など）から、新しい、まだ開いていない `DbConnection` を返す関数。その名前の接続がないときは `null`（その操作は `api/schema` に出さず、呼ぶと `404`）。`Connect` の接続は使わない。渡さなければ書き戻しは閉じたまま（`api/schema` に `actions` がなく、`api/action` は `404`） |
| `ActionLog` | 書き戻しの操作ごとの[記録](#記録)（`ActionLogEntry`。`ToJson()` で `devbi-serve` の記録と同じ 1 行の JSON）を受け取る関数。断ったものも来る。既定は `Log` に `書き戻し {…}` の 1 行。関数がエラーを投げても、書き込みはそのまま（`Log` に `ActionLog: …`） |
| `AllowedOrigins` | ほかのオリジンのページから書かせるときの、そのオリジン（`https://portal.example.local`）。オリジンとして読めないものは、`DevBIApi` を作るときに `ArgumentException` |

`api.RunAsync(name, parameters)` で SQL を 1 つ実行できます（戻り値は Arrow のバイト列と行数。複数の値のパラメーターには `string[]` などの配列を渡します。ログインした人として実行するときは `api.RunAsync(name, parameters, user)`）。`Dataset.Parse(name, text)` の `Parameters` と `Key` で、`-- param:` と `-- key:` の中身を読めます。`api.HandleAsync(request)` は HTTP の 1 回分で、ほかの Web の仕組みにつなぐときに使います（パスから `schema`・`query`・`rows`・`values`・`aggregate`・`action` を取るのは `DevBIApi.ActionOf(path)`。`ApiRequest.Client` には接続元のアドレスを入れます。ログインしていない人の、サーバーで絞る表の順番に使います。書き戻しには `ApiRequest.Origin`・`SecFetchSite`・`Host` に、リクエストの `Origin`・`Sec-Fetch-Site`・`Host` ヘッダーを入れます）。`api.RunActionAsync(name, parameters, user)` で書き戻しの操作を 1 つ実行できます（`api/action` と同じ確かめと記録。ほかのサイトからかどうかは確かめません。変わった行の数を返し、ストアドプロシージャでは `null`。`ApiException`（`409` は `ActionConflictException` で、変わるはずだった行の数が `Rows`）か `DatasetException`、`user` の属性が読めないときは `ArgumentException` を投げます）。

### `devbi-serve` との違い

- SQL Server だけです。SQL は SQL Server の書き方（`[名前]` の引用符など）で確かめ、パラメーターは `@p1`、`@p2` … で渡します。`-- param:` の型の確かめ方とメッセージ、日付の渡し方（`CAST(@p1 AS date)`）、複数の値の広げ方も `devbi-serve` と同じです。型の受け取り方（[接続先](#接続先)の表）、状態コード、メッセージは `devbi-serve` と同じです。違うメッセージは、接続先がないとき（「DEVBI_DB の接続を DevBIOptions.Connect で返してください」）と、時間切れの案内（「`DevBIOptions.Timeout` で延ばせます」）だけです。
- `geography`・`geometry`・`hierarchyid` の列は、読めずにエラーになります。`location.STAsText() AS location` や `node.ToString() AS node` のように、SQL で文字にしてください。
- スナップショットは作りません。`api/schema` の `snapshots` はいつも空です。`-- snapshot:` の行がある SQL のダッシュボードは、`devbi-snapshot`（Node）でサイトの `snapshots/` に作ったファイルがあればそれを、なければ API を読みます。
- 知らないホスト名を断る仕組み（DNS リバインディングの対策）は持ちません。ASP.NET Core では `AllowedHosts`（appsettings.json）、IIS ではサイトのバインドにホスト名を書きます。
- パスの前に何が付いても答える `devbi-serve` と違い、`MapDevBIApi` に渡した場所（WebForms では `web.config` の `location`）でだけ答えます。
- サーバーで絞る表（[API の形](#api-の形)の `api/rows` など）は、同じ SQL、同じメッセージで答えます（`packages/server/test/csharp.test.ts` が、`devbi-serve` と同じ例を C# の見本に流して比べます）。違うのは次の 2 つです。
  - 接続先ごとに同時に 4 つまでの決まりはありません。ADO.NET の接続プール（接続文字列の `Max Pool Size`、既定 100）が数を決めます。同じ人の SQL が同時に 3 つまでなのは同じです。
  - ブラウザが要求をやめると、SQL Server でも SQL を止めて、ログに「止めました」と書きますが、`499` は返しません（ASP.NET が要求を `OperationCanceledException` で終わらせます。だれも読まない答えです）。
- 書き戻し（`api/action`）は、確かめること、その順番、状態コード、メッセージ、記録が `devbi-serve` と同じです（書ける文の確かめ方と、パラメーターの値の確かめ方は、`packages/server/test/fixtures/sqlserver-cases.json` で Node と比べています）。違うのは次の 3 つです。
  - 書き込みの数の決まり（接続先ごとに 4 本、Oracle の `503`）はありません。ADO.NET の接続プールが数を決めます。
  - C# の名前を書いた文: 書き込みの接続先がないとき（「DEVBI_WRITE_DB の接続を DevBIOptions.ConnectWrite で返します」）、ほかのサイトのページを断るときの案内（「DevBIOptions.AllowedOrigins に書きます」）、時間切れの案内（「DevBIOptions.Timeout で延ばせます」）。
  - ホストが偽造防止トークンで断った書き込み（`mayWrite`、`MayWrite`）は、API の確かめより先に `403` になり、API に届かないので `ActionLog` には残りません。アプリのログに書きます。

## Next.js に置く

Next.js（App Router、16 で確かめています）のアプリに、ダッシュボードと API を足す形です。見本は `examples/nextjs` です。API は `route.ts` 1 つで、`createApiHandler` の `fetch(request)` が答えます。ダッシュボードは `devbi-embed.js` で出すので、アプリの React の版や、Turbopack・webpack の設定とは関係ありません。

```
アプリ/
  public/devbi/                    DevBI のプロジェクトの dist/ を写したもの（devbi-embed.js、assets/、data/、views: true なら devbi-view.txt。snapshots/ は写さない）
  app/devbi/[...path]/route.ts     /devbi/api/schema、/devbi/api/query、/devbi/snapshots/<ファイル>
  lib/devbi.ts                     createApiHandler（サーバー全体で 1 つ）
  instrumentation.ts               起動したときと毎朝の時刻に、スナップショットを作る
  components/devbi-dashboard.tsx   ダッシュボードを出す部品（"use client"）
```

アプリに `@devbi/server`（Node 22.16 以上）と、使うデータベースのドライバ（`mssql` など。[接続先](#接続先)）を入れます。`npm install @devbi/server` で入れます（見本の `examples/nextjs` は、このリポジトリの pnpm のワークスペースでつないでいる）。

```ts
// next.config.ts: node_modules の @devbi/server をバンドルせず、Node でそのまま動かす
const config: NextConfig = { serverExternalPackages: ["@devbi/server"] };
```

```ts
// lib/devbi.ts
import path from "node:path";
import { createApiHandler, loadEnv, type ApiHandler } from "@devbi/server";

// DevBI のプロジェクト（api/*.sql、models/、DEVBI_DB の書いてある .env）
const dir = path.resolve(/* turbopackIgnore: true */ process.env.DEVBI_DIR ?? "../reports");
const shared = globalThis as typeof globalThis & { devbi?: ApiHandler };
export const devbi = (shared.devbi ??= createApiHandler({
  dir,
  env: loadEnv(dir),
  snapshotDir: path.resolve(/* turbopackIgnore: true */ "snapshots"),
  log: (line) => console.log(`[devbi] ${line}`),
}));
```

```ts
// app/devbi/[...path]/route.ts
import { isHostAllowed } from "@devbi/server";
import { devbi } from "@/lib/devbi";

const allowedHosts = (process.env.DEVBI_ALLOWED_HOSTS ?? "").split(",").filter(Boolean);

async function answer(request: Request): Promise<Response> {
  if (!isHostAllowed(request.headers.get("host") ?? undefined, allowedHosts)) {
    return Response.json({ error: "このホスト名では開けません" }, { status: 403 });
  }
  // アプリのログインの確かめ方をここに（ほかの route と同じもの）
  return (await devbi.fetch(request)) ?? Response.json({ error: "見つかりません" }, { status: 404 });
}

export { answer as GET, answer as HEAD, answer as POST };
```

```ts
// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { devbi } = await import("./lib/devbi");
  devbi.snapshots.schedule();
  void devbi.snapshots.catchUp().catch((e: Error) => console.error(`[devbi] スナップショット: ${e.message}`));
}
```

部品は、[React のアプリに置く](#react-のアプリに置く)の `DevbiDashboard` と同じで、URL を `/devbi/devbi-embed.js` にし、ファイルの先頭に `"use client";` を書きます（`import()` には `/* webpackIgnore: true */ /* turbopackIgnore: true */` を付けます）。ページでは `<DevbiDashboard name="sales" />` のように置きます。

- `dist/` は `public/devbi/` に、`next build` の前に写します（見本は `prebuild` で写す）。ダッシュボードの API の既定の場所は `devbi-embed.js` と同じ場所の `api/`（`/devbi/api/`）なので、`data-devbi-api` は要りません。`public/` のファイルは route より先に配られ、残りの `/devbi/…` に route が答えます。
- `dist/snapshots/` は写しません（`devbi-snapshot` の既定の置き場所なので、あることがあります）。写すと、route より先に `public/` の古いファイルが配られます。`dist/index.html` も、DevBI だけのページなので要りません（見本は写さない）。
- スナップショットは `public/` に置きません（`next start` は、動き始めたあとで `public/` に足したファイルを配りません）。サーバーのフォルダ（`snapshotDir`）に作り、route が返します。まだなければ作ってから返し、`If-Modified-Since` に `304` で答えるのは `devbi-serve` と同じです。いつも動いているサーバーがない置き方では、`instrumentation.ts` の代わりに `devbi-snapshot --dir <プロジェクト> --out <フォルダ>` をタスクスケジューラや cron で動かし、`snapshotDir` を `<フォルダ>/snapshots` にします。
- `fetch` は gzip で返しません。Next.js は route の答えの `Content-Encoding` を消してしまい、Arrow の型（`application/vnd.apache.arrow.stream`）は自分では圧縮しないためです。行が多いときは、前に置く IIS や nginx で、この型も圧縮させます（nginx なら `gzip_types` に足す）。
- ログイン: 同じオリジンなので、アプリの Cookie はそのまま API に届きます。route の中で、アプリのほかの route と同じように確かめます。ただし `public/devbi/` のファイル（`devbi-embed.js`、`data/` の Excel や CSV など）は route を通らずに配られます。データのファイルもログインで守るときは、`proxy.ts` の `matcher` に `/devbi/:path*` を入れます（`proxy.ts` は `public/` のファイルの前にも動きます）。
- ホスト名: `devbi-serve` と同じく、IP アドレスと `localhost` のほかは `DEVBI_ALLOWED_HOSTS`（カンマ区切り。`.corp.local` はその下の名前すべて）に書いた名前だけを通します。IP アドレスでは開けるので、手元で試すときは `next dev --hostname 127.0.0.1` のように、このコンピューターだけで待ち受けます（見本の `dev` と `start` はそうしている。Next.js の既定はすべてのネットワークから）。
- バンドル: `serverExternalPackages` は、`node_modules` にある `@devbi/server` にだけ効きます。ワークスペースでつないだもの（見本）はバンドルされますが、データベースのドライバは `import()` を Node に任せて読むので、どちらでも動きます。ドライバはアプリの `node_modules` から探します。
- Next.js は、`next build` と `next dev` のたびに、匿名の利用データを Vercel に送ります（既定でそうなっている）。社外に出さないときは、アプリの `.env` に `NEXT_TELEMETRY_DISABLED=1` を書きます（見本はそうしている）。
- `lib/devbi.ts` で `globalThis` に置くのは、`next dev` がファイルを直すたびに読み込み直しても、データベースの接続を作り直さないためです。`next dev` でもそのまま動きます。
- `path.resolve` の `/* turbopackIgnore: true */` は、「サーバーが動いてから読むフォルダで、ビルドに含めるファイルではない」という印です。付けないと、`next build` が「プロジェクト全体をたどる」警告を出します。

### Next.js でログインした人を渡す

人ごとに見える行を変える（[行レベル制御](#利用者ごとに見える行を変える行レベル制御)）ときは、`lib/devbi.ts` の `createApiHandler` に `requireUser: true` を足し、route でアプリのセッションから利用者を作って `fetch` に渡します。

```ts
// app/devbi/[...path]/route.ts
import { auth } from "@/auth"; // アプリのログイン（Auth.js など）

async function answer(request: Request): Promise<Response> {
  // （ホスト名の確かめは上と同じ）
  const session = await auth();
  // id は変わらない ID（OpenID Connect の sub、Entra ID の oid など）。メールアドレスは勧めない
  const user = session?.user?.id ? { id: session.user.id, roles: session.user.roles, attrs: { region: session.user.region } } : null;
  const response = await devbi.fetch(request, { user, signInHint: "ポータルからログインします" });
  return response ?? Response.json({ error: "見つかりません" }, { status: 404 });
}
```

- 利用者は、サーバーが確かめたセッションから作ります。ブラウザが送る値（パラメーター、ヘッダー、署名のない Cookie）から作ってはいけません。ログインしていなければ `null` を渡すと、`401` と「ログインしていません（`signInHint`）」が返ります。
- 見本の `examples/nextjs` の「担当の売上」（`/my`）がこの形です。ログインは、パスワードなしで人を選ぶだけの見本のもの（`lib/session.ts`。サーバーが署名した Cookie。期限も取り消しもないので、アプリには写しません）で、本物のアプリではアプリのログインに置き換えます。ダッシュボードの API の場所は `mount` の `apiUrl`（`/devbi-rls/api/`）で渡しています（`e2e/rls` は Vite の root の下のフォルダなので、ビルドの中では `api/` が `devbi-embed.js` の隣ではなく `e2e/rls/api/` になるため）。ダッシュボードは `examples/sales/e2e/rls`（`api/orders.sql` が `:user.region` で絞る）のビルドを `public/devbi-rls/` に写したもの、API は `app/devbi-rls/[...path]/route.ts` と `lib/devbi.ts` の `devbiRls`（`requireUser: true`）です。1 つのアプリに、行レベル制御を使うプロジェクトと使わないプロジェクトを並べるときは、このように別の handler と別の場所にします。
- ログアウトしたときと、別の人でログインしたときは、ページを読み込み直します（見本は、ふつうのフォームの POST に `303` で答えて、新しいページにする）。`Link` で移るだけだと、前の人の行がページの中に残ります。
- `public/devbi/` のファイル（`data/` の Excel や CSV）は、route を通らず、URL を知っていればだれにでも同じものが配られます（`proxy.ts` で守らなければ、ログインしていない人にも）。人で絞る行は、`data/` に置かず、`api/*.sql` から読みます。スナップショットも、行レベルのモードでは `-- access: all` の SQL のものだけです。

## ほかのアプリの画面に埋め込む

ダッシュボードを、社内の既存のアプリ（ASP.NET の WebForms や MVC、ほかの React のアプリなど）の画面の中に出せます。要るのは、ビルドでできる `devbi-embed.js` と、画面に足す 2 行だけです。

### 1. ビルドで `devbi-embed.js` を作る

```ts
// vite.config.ts
export default { base: "./", plugins: [react(), devbi({ embed: true })] };
```

- `pnpm build` で、`dist/` に `devbi-embed.js` ができます。名前は毎回同じです。
- `dist/` を丸ごと、アプリから配れる場所（例: `/Scripts/devbi/`）に置きます。
- データ（`data/`）、エンジン（`assets/`）、API は、`devbi-embed.js` のある場所を基準に探します。
- `base` は `"./"` にします。書かないとき（Vite の既定の `"/"`）や、`base: "/reports/"` のように `/` で始めたときは、サイトを同じサーバーのその場所に置いたページからしか動かないので、ビルドで警告を出します。`https://…` で始まる URL ならどこからでも動きます。
- ほかに、ビルドで警告を出すもの: `build.cssCodeSplit: false`（表の CSS が埋め込みに付かない）、`preserveEntrySignatures: false`（`"exports-only"` に直す）。入口（`build.rolldownOptions.input`）に `devbi-embed` という名前があるとエラーです。
- 開発サーバー（`pnpm dev`）では作られません。試すときは、ビルドして `devbi-serve` か `vite preview` で開きます。サンプルの `examples/sales/public/embed-demo.html` がその例です。

### 2. 画面に 2 行を足す

```html
<div data-devbi="sales" data-devbi-theme="light"></div>
<script type="module" src="/Scripts/devbi/devbi-embed.js"></script>
```

| 属性 | 中身 |
| --- | --- |
| `data-devbi` | ダッシュボードの名前（`dashboards/<名前>.dash.json`）。ダッシュボードが 1 つだけなら空でよい |
| `data-devbi-theme` | `light`、`dark`、`auto`（既定。OS の設定に合わせる）。明るい画面に置くときは `light` |
| `data-devbi-exports` | `false` で「ファイル出力」のメニューを出さない。`xlsx,pdf` のように種類を並べると、それだけを出す（[ファイル出力](#メニューを出さない一部だけにする)） |
| `data-devbi-params` | パラメーターの値の JSON（`'{"from": "2024-04-01", "regions": ["関東"]}'`）。[レポート](#url埋め込みreact-から値を渡す)の欄の値になる。JSON として読めないときはコンソールにエラーを出して使わない |
| `data-devbi-api` | 読み取り API の場所（`read_api` を使うとき）。既定は `devbi-embed.js` と同じ場所の `api/`。アプリに API を足したときは、その場所（例: `/MyApp/devbi/api/`）。相対パス（`api2/`）は、ページではなく `devbi-embed.js` のある場所からです。ページとも `devbi-embed.js` とも違うサーバーは使いません（要るときは JavaScript の `mount` に `apiUrl` で渡します） |

- `<script type="module">` は、ページを読み終わってから動きます。`<head>` に書いても、div より前に書いてもかまいません。
- 1 つのページに、いくつでも置けます。DuckDB のエンジンは `devbi-embed.js` 1 本につき 1 つで、API の場所が違うダッシュボードも同じエンジンを使います。
- 「ファイル出力」の「印刷・PDF」は、ダッシュボードだけを印刷します（まわりのページは入りません）。ページの CSS は写しにも入りますが、外側の要素に付けた指定は届きません（[印刷・PDF](#印刷pdf)）。
- 幅は置いた場所いっぱいです。高さはタイルの並びで決まり、スクロールはページのものです。置いた場所の幅が 720px より狭いと、スマートフォンと同じようにタイルを 1 列に並べます（画面の幅ではなく、ダッシュボードの幅で決めます）。
- ページの CSS のうち、要素の名前だけの指定（`h1 { … }`、`td { … }`、`ul { … }`、`button { … }` など）は、ダッシュボードの中ではブラウザの既定に戻します。文字の揃えや字間など、ページから引き継ぐ指定も戻します。ページの CSS が `@layer` の中にあれば、どれだけ強くても戻します。
- 戻せないもの: ID・クラス・属性・疑似クラスの付いた指定（`#main td { … }`、`.content h2 { … }`、`tr:nth-child(odd) td { … }`、`a:link { … }`）は DevBI の打ち消しより強いので、ダッシュボードの中にも届きます。そのときはページの CSS の側で、`:not([data-devbi] *)` を付けるなどして `[data-devbi]` の中を外してください。`div`、`span`、`svg`、`img` への指定も戻しません。
- 埋め込むダッシュボードの自作タイルの CSS を `@layer` に入れると（Tailwind など）、`div` と `span` 以外の要素への指定は、同じ理由で戻されます。DevBI のアプリ（`<DevbiApp>`）の中では戻しません。
- 同じページに、ほかのプロジェクトの `devbi-embed.js` があってもかまいません。それぞれ自分の持っているダッシュボードだけを出し、どれも持っていない名前のときだけ「ダッシュボード … がありません」を出します。同じ `devbi-embed.js` を 2 回読み込んでも（URL の `?v=…` 違いなど）、出したものはそのままです。

### 3. JavaScript から使う

```html
<script type="module">
  import { dashboards, mount } from "/Scripts/devbi/devbi-embed.js";
  mount("#report", { dashboard: "sales" });
</script>
```

同じものが `window.DevBI` にも入ります。`devbi-embed.js` が動き始めると（`window.DevBI` ができると）、`window` に `devbi:ready` イベントが出ます。ダッシュボードのデータを読み終わったという意味ではありません。あとから動くスクリプトでは、先に `window.DevBI` があるかを見てください。

| 名前 | 中身 |
| --- | --- |
| `dashboards` | ダッシュボードの一覧（`name`、`title`、`description`）。画面のメニューを作るとき |
| `mount(要素かセレクタ, { dashboard?, theme?, apiUrl?, fetch?, isolate?, exports?, params?, onParamsChange?, onOpenDashboard?, readAtOnce? })` | ダッシュボードを出す。`params` はパラメーターの値（同じ要素にもう一度呼ぶと、ほかはそのままで値だけ変わる）、`onParamsChange` は値が変わったときに全部の値で呼ばれる関数（[レポート](#url埋め込みreact-から値を渡す)）。`onOpenDashboard(名前, 値)` は表のセルの [`open`](#セルのクリックで別のダッシュボードを開くopen) で別のダッシュボードを開くときに呼ばれる関数（渡さなければセルはリンクにならない）、`readAtOnce: true` は `"onOpen": "wait"` のダッシュボードでも「表示」を待たずに読み、同じダッシュボードでも新しく出し直す（`onOpenDashboard` から開くとき）。書かなかったものは要素の `data-devbi…` 属性から取る。`isolate: false` で、ページの CSS を打ち消さない（既定は `true`）。`exports: false` で「ファイル出力」のメニューを出さない（`["xlsx", "pdf"]` のように種類を並べると、それだけ）。同じ要素にもう一度呼ぶと切り替わる（ダッシュボード・API・`fetch` が変わると最初から、`theme` だけなら絞り込みはそのまま）。戻り値の `unmount()` は、そのあと同じ要素に `mount` し直していたら何もしない。`fetch` は API を呼ぶときに使う関数（ヘッダーを足すとき） |
| `mountAll(root?)` | `data-devbi` の付いた要素のうち、まだ出していないものに出す。ページから消えた要素のものは片付ける。`unmount` で消した要素には出さない。ページにほかのプロジェクトの `devbi-embed.js` があれば、そちらのダッシュボードもそちらが出す。戻り値は新しく出した数 |
| `unmount(要素かセレクタ)` | ダッシュボードを消す（ページのどの `devbi-embed.js` が出したものでも）。もう一度出すときは `mount` |

ASP.NET の UpdatePanel のように画面の一部を入れ替えるページでは、入れ替えのあとに `mountAll()` を呼びます。

```js
Sys.WebForms.PageRequestManager.getInstance().add_endRequest(() => window.DevBI?.mountAll());
```

### 4. API とログイン

- `read_api` を使うダッシュボードには、読み取り API が要ります。`devbi-serve` を同じサーバーで動かすか、アプリに同じ形の API（[API の形](#api-の形)）を足して、`data-devbi-api` でその場所を指します。ASP.NET のアプリには、[C# の見本](#aspnetcで-api-を出す)をそのまま足せます。
- アプリのログイン（Cookie、Windows 認証）は、同じオリジンならそのまま API に届きます。
- CSRF のトークンなど、ヘッダーが要るときは `mount` の `fetch` で足します。ただし、`XSRF-TOKEN` という Cookie で渡すトークンは、画面が書き込みのたびに `X-XSRF-TOKEN` ヘッダーで送るので、`fetch` は要りません（[ほかのサイトから書かせない](#ほかのサイトから書かせない)）。

```js
mount("#report", { dashboard: "sales", fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, "X-CSRF-Token": token } }) });
```

### 5. サーバーの設定

- `dist/` は、ページと同じオリジン（スキーム・ホスト・ポートが同じ）から配るのがかんたんです。ほかのオリジンから配るときは、そのサーバーがすべてのファイルに CORS のヘッダー（`Access-Control-Allow-Origin`）を付ける必要があります。API がほかのオリジンにあるときは、API にも CORS が要り、Cookie は送られません。
- IIS は `.wasm` を配らないことがあります。`dist/` に `web.config` を置いて足します（`.arrows` は[スナップショット](#毎朝のスナップショット)のファイル）。

```xml
<configuration>
  <system.webServer>
    <staticContent>
      <remove fileExtension=".wasm" />
      <mimeMap fileExtension=".wasm" mimeType="application/wasm" />
      <remove fileExtension=".arrows" />
      <mimeMap fileExtension=".arrows" mimeType="application/vnd.apache.arrow.stream" />
    </staticContent>
  </system.webServer>
</configuration>
```

- ページに Content Security Policy があるときは、次を許します: `script-src` に DevBI の場所と `'wasm-unsafe-eval'`（DuckDB の WebAssembly）、`style-src` に `'unsafe-inline'`（DevBI とグラフが `<style>` を足す）、`worker-src` に DevBI の場所（ほかのオリジンから配るときは `blob:`）、`connect-src` に DevBI の場所と API の場所。

### 色を変える

[CSS 変数](#見た目の変更css-変数)は、ページの CSS に書きます（`devbi-embed.js` は、DevBI のアプリの `app.css` などを読みません）。DevBI の CSS はページの `<head>` のいちばん前に入るので、同じセレクタで書けばページの CSS が勝ちます。

### React のアプリに置く

DevBI の Vite プラグインを入れた React 19 のアプリでは、部品として置けます。`project` は 1 回だけ作って、毎回同じものを渡します（別のものを渡すと、ダッシュボードが最初からになります）。アプリの CSS を打ち消すときは `isolate` を付けます。

```tsx
import { Dashboard, loadProject } from "@devbi/react";
import input from "virtual:devbi";
const project = loadProject(input);
// …
<Dashboard project={project} name="sales" theme="light" isolate />
```

ほかの React のアプリ（Vite でない、React 18 など）では、`devbi-embed.js` を使います（Next.js は [Next.js に置く](#nextjs-に置く)）。DevBI は自分の React で動くので、アプリの React の版は関係ありません。URL は変数にして `import()` に渡します（文字列をそのまま書くと、TypeScript やバンドラーがそのファイルを探しに行きます）。

```tsx
const DEVBI = "/Scripts/devbi/devbi-embed.js";

function DevbiDashboard({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    let unmount = () => {};
    import(/* @vite-ignore */ /* webpackIgnore: true */ DEVBI).then((devbi) => {
      if (alive && ref.current) unmount = devbi.mount(ref.current, { dashboard: name, theme: "light" }).unmount;
    });
    return () => {
      alive = false;
      unmount();
    };
  }, [name]);
  return <div ref={ref} />;
}
```

## 管理画面（devbi-catalog）

管理者向けに、リポジトリの中の DevBI のプロジェクト（ダッシュボード、SQL、データのファイル、つながり、だれが何を変えたか）を 1 か所で見るためのものです。設計は [管理画面の設計書](design/admin-console.md)。パッケージは `@devbi/catalog`（コマンド `devbi-catalog`。npm には次の公開（0.1.1 の次の版）から出るので、そのあと `npm i -D @devbi/catalog` で入れます）。このリポジトリでは `pnpm catalog`（パッケージをビルドしてから動かす）で試せます。置き方（見せる相手、CI やサーバーのタスクでの作り方、IIS の承認規則）は [社内に公開する](deploying.md#管理画面を置くdevbi-catalog) にあります。このリポジトリの管理画面は、ドキュメントのサイトの [/catalog/](https://ishibashi0112.github.io/devbi/catalog/) にあります（`.github/workflows/pages.yml` が毎日作ります。公開している OSS なので置いていますが、社内のリポジトリの管理画面は、社内の人だけが見られる場所に置きます）。

```
$ devbi-catalog --out catalog --open
catalog/index.html: プロジェクト 4、ダッシュボード 9、変更 32、問題 0（main の dfabddc）
```

`--out` のフォルダに、管理画面の `index.html` と、同じ中身の `catalog.json` を書きます。

- `index.html` は 1 つのファイルで、画面のスクリプトとスタイルとデータが中に入っています。ほかのファイルを読まないので、Web サーバーに置いても、ファイル共有に置いても、手元で開いても（`file://`）、同じに見えます。インターネットにはつなぎません
- 画面は 4 つです。**全体**（数、問題、プロジェクトの一覧、閲覧数、見ておきたいもの、最近の変更）、**プロジェクト**（担当、本番の場所、パッケージの版、接続先と、ダッシュボード・指標ファイル・SQL・書き込み・データのファイル・行レベル制御・変更の履歴のタブ）、**ダッシュボード**（タイルの並び、つながり（書き込むタイルは、操作と書き込む表まで）、閲覧数、タイル、変更の履歴、直すときの手順）、**変更の履歴**（プロジェクト・人・期間で絞る）。場所は URL の `#/…` に入るので、リンクを貼れます（`#/project?path=examples/sales&tab=sql`、`#/dashboard?project=examples/sales&name=sales`、`#/history?author=山田`）
- 日時は、見る人のブラウザの時間帯で出します。期間（「この 30 日」）は、管理画面を作った時から数えます
- リポジトリの文字（コミットの見出し、ダッシュボードの見出し、SQL）は、いつも文字として出します（HTML として読みません）。`index.html` には Content-Security-Policy を書き、中のスクリプトとスタイル（ハッシュで決めたもの）のほかは動かさず、どこにもつなぎません（`connect-src 'none'`）。リモートや本番へのリンクは新しいタブで開き、どこから来たかを送りません（`rel="noopener noreferrer"`、`referrer` は `no-referrer`）

- 作業フォルダではなく、**コミット（既定は `HEAD`）の中身**を git から読みます。コミットしていない変更、`.env.local`、`.gitignore` したファイルは入りません。作業フォルダのない bare リポジトリでも動きます（`--repo C:\git\reports.git --ref main`）。git が要ります
- **`dashboards/` の直下に `*.dash.json` が 1 つ以上あるフォルダ**を、1 つのプロジェクトにします（`@devbi/vite` の `dir` と同じ場所。設定は要りません）。プロジェクトの中のプロジェクト（`examples/sales/e2e/rls`）は別のプロジェクトで、そのファイルは内側のものです。`node_modules/` の中は見ません
- ファイルは、開発サーバーと `devbi-check` と同じ確かめに通します。読めないファイルがあっても止まらず、そのファイルの問題として入れます（`--strict` なら、終了コード 1）。git のコミットの中では、シンボリックリンクとサブモジュールの中身は読みません
- 指標ファイルが読むデータのファイルで、コミットにないもの（ビルドのときに作るもの）は、問題ではなく「コミットにない」（`committed: false`）として入れます。Git LFS のファイル（コミットにあるのは小さな印だけ）は `lfs: true` です
- 接続先は、コミットした `.env`（プロジェクトのフォルダ、なければいちばん近い `package.json` のフォルダ）から、変数の名前（`DEVBI_DB`、`DEVBI_DB_HR`、書き込み用の `DEVBI_WRITE_DB`、`DEVBI_WRITE_DB_HR`）とデータベースの種類（URL の先頭）だけを読みます。URL の残り（サーバー、ユーザー、パスワード）は入れません。本物の接続先は `.env.local` にあることが多いので、種類は設定の `connections` にも書けます（設定が先）。SQL ファイルは、その種類の読み方（SQL Server の `[列]` など）で読みます
- **書き込み**（`actions/*.sql`、[書き戻し](#データベースに書き込む書き戻し)）は、操作ごとに、説明、書き込み先の変数、文の種類（追加・更新・削除・MERGE・プロシージャ）と書き込む表（またはプロシージャ。書いたままの名前）、パラメーター、使う `:user.` の属性、`-- roles:`、どのダッシュボードのどのタイルから実行するか（入力のタイルの `query.action`、表と予定表の `options.actions`・`options.add`）を出します。実行するタイルのない操作は「見ておきたいもの」に出します（自作タイルの `useDevbiAction` と API から直に呼ぶものは、ファイルからはわからないので、入りません）。書き込み先の変数の種類（`.env` か設定の `connections`）がわからなければ、読む変数の種類で読みます。読めない操作、タイルが実行するのにない操作、`values=` のない SQL は、問題に出します。データベースにはつながないので、表や列があるか、権限があるかは `devbi-check` で確かめます。ダッシュボードの変更の履歴には、そのタイルが実行する操作のファイルと、その入力欄の候補の SQL（`values=`）の変更も入ります。ダッシュボードの「つながり」には、入力欄の候補の SQL を「入力の候補」として出します。行レベル制御のタブには、操作ごとの役割も出します
- 行レベル制御は、ファイルから見たモード（`access/` フォルダ、`api/*.sql` の `:user.`・`-- roles:`・`-- access:`。[行レベルのモード](#行レベルのモード絞り忘れを止める)と同じ決め方）です。ホストの `requireUser` はファイルにないので入りません
- **直すときの手順**（ダッシュボードの画面）は、Vite の設定（`vite.config.*` と `e2e/rls.vite.config.ts` のような `*.vite.config.*`）のうち、`devbi({ dir })` と `root` がそのプロジェクトのフォルダを指すものから出します。設定は動かさず、文字として読みます（リポジトリのコードは動かさないため）。分かるのは書いたままの値だけです: 書き出している設定（`export default defineConfig({ … })`、`export default { … }`、`defineConfig(({ mode }) => ({ … }))`）の、`dir` と `root` の文字列（`root` は `path.resolve(import.meta.dirname, "..")` と `fileURLToPath(new URL("..", import.meta.url))` も）、`server.host`・`server.port`・`server.https`、`base`。コマンドは、package.json のスクリプトのうち、その設定で Vite の開発サーバーを動かすもの（`dev` が先。`vite.config.*` なら `--config` なし、ほかの名前ならその `--config`。`cd` のあとや、`vite src` のように root を渡すものは使いません。ポートと `base` はスクリプトの `--port`・`--base` が先）、なければ `pnpm exec vite`（ほかの名前の設定なら `--config <設定>` を付けて。npm・pnpm・yarn・bun はロックファイルから）。値が変数や式のとき、`...` で足しているとき、`mergeConfig` のときなど、ひとつでも分からなければ、ほかの設定から推し量らずに、ふつうの手順（`npm run dev` など）を出します
- リモートの URL は入れません（CI ではトークンが入っていることがあるため）。入れるのは、URL から見分けた種類と Web の場所（ユーザー名とパスワードを除いたもの）、リンクの形だけです
- **変更の履歴**は、`git log --first-parent` を 1 回読んで、プロジェクトとダッシュボードに振り分けます。1 行は main に入った単位です（マージ コミットなら PR 全体、squash なら 1 PR が 1 コミット。fast-forward で入れたものは、中のコミットが 1 行ずつ）。プロジェクトのファイルを変えたコミットだけを、新しいほうから `--max-commits`（既定 5,000）個まで入れます。Git 2.31 以上が要ります（古ければ、履歴なしで作って問題に出します）
  - 日時は committer の日時（GitHub や Azure DevOps の画面でマージしたなら、main に入った時刻）です。名前は `.mailmap` で直したもので、書いた人と入れた人が違えば両方です。メールアドレスは `--emails` のときだけ入れます。コミットの本文は PR の番号を探すためだけに読み、入れません
  - PR の番号は、見出しの `(#41)`（GitHub の squash）、`Merge pull request #41`、`Merged PR 41:`（Azure DevOps）、本文の `See merge request group/project!41`（GitLab）から読みます
  - ダッシュボードの履歴は、自分のファイル（dash.json、`dashboards/<名前>/`、自作タイル）の変更（`own: true`）と、読んでいるファイル（今の指標ファイル、SQL、データのファイル）の変更です。dash.json の名前の変更は古いほうへたどり（`renamedFrom`）、ダッシュボードを足したコミット（`added`）より前は入れません。消したダッシュボードは、プロジェクトの `deleted` に、消したコミットとその 1 つ前のコミット（ファイルがまだある）と入ります
  - プロジェクトのフォルダを動かしても（`git mv old/sales reports/sales`）、ダッシュボードの名前の変更から見つけて、動かす前の履歴もそのプロジェクトのものにします（前のフォルダにダッシュボードが残っていれば、動かしたのはそのダッシュボードだけとみなします）
  - git の設定（`log.showRoot`、`i18n.logOutputEncoding`、`diff.relative` など）には左右されません
  - **浅い clone**（GitHub Actions の `actions/checkout` の既定は 1 コミットだけ）では履歴が途中までなので、`--max-commits` 個に届く前に clone の端に着いたら、問題に出します（`--strict` なら終了コード 1）。CI では `fetch-depth: 0`（GitHub Actions）か `fetchDepth: 0`（Azure Pipelines）で clone してください。clone の端のコミットは、親がないので全部のファイルを足したように見えるため、入れません
  - ファイルの中身を後から取りに行く clone（`--filter=blob:none`、Azure Pipelines の `fetchFilter`）では、名前の変更を探すときに git がファイルを取りに行くので、時間がかかることがあります（メモを出します）

| オプション | 中身 |
| --- | --- |
| `--repo <フォルダ>` | リポジトリ（作業フォルダのどこか、または bare リポジトリ）。既定はいまのフォルダ |
| `--ref <ref>` | 読むコミット（ブランチの名前、`origin/main`、コミットの番号）。既定は `HEAD` |
| `--branch <名前>` | ブランチの名前（ブランチの今の中身へのリンクと、画面の「main の 3f2a1c9」に使う）。なければ `--ref` がブランチならその名前、CI の環境変数（GitHub Actions の `GITHUB_REF`、Azure Pipelines の `BUILD_SOURCEBRANCH` が `refs/heads/…` のとき）、`HEAD` のブランチの順。CI はコミットを直に取り出す（detached HEAD）ので、git からはわからないことが多い |
| `--remote <名前>` | リンクを作るリモート。既定は `origin`（なければリンクなし）。書いたリモートがなければエラー |
| `--config <ファイル>` | 設定ファイル。既定は、コミットの中のルートの `devbi-catalog.yaml`（なくても動きます） |
| `--out <フォルダ>` | 書き出すフォルダ。管理画面の `index.html` と、同じ中身の `catalog.json` を書きます。既定は `catalog` |
| `--open` | 作った `index.html` をブラウザで開く（macOS は `open`、Windows は `explorer.exe`、ほかは `xdg-open`）。そのプログラムがない、またはすぐにエラーで終わったら（ブラウザのないサーバー）、そう出します（終了コードは 0 のまま）。`--json` とは一緒に使えません |
| `--json` | ファイルに書かず、`catalog.json` の中身をそのまま出す |
| `--no-sql` | SQL のファイルの中身（`datasets[].sql`）を入れない。中身は画面の「SQL を見る」にそのまま出るので、SQL に鍵や署名付きの URL を書いているなら、これで外す |
| `--max-commits <数>` | 変更の履歴に入れるコミットの数（プロジェクトのファイルを変えた、main に入った単位のコミットで、新しいほうから）。既定は 5000。`0` で履歴を読まない。プロジェクトの「よく変えた人」もこの範囲で数えます |
| `--emails` | 変更の履歴に、書いた人と入れた人のメールアドレスも入れる（既定は名前だけ） |
| `--strict` | 問題（読めないファイル、設定に書いたのにないプロジェクト、浅い clone、閲覧数の問題など）があれば、終了コード 1。作れなかったとき（git や設定ファイルのエラー）は、いつも 2 |
| `--access-log <フォルダかファイル>` | Web サーバーのアクセスログ（IIS の W3C の形、nginx の `combined` の形）から、ダッシュボードの閲覧数を数えて入れる。何度でも書けます（Web サーバーが 2 台なら 2 つ）。[閲覧数](#閲覧数views) |

### 設定ファイル（devbi-catalog.yaml）

リポジトリのルートに置いてコミットします。なくても動きます（プロジェクトの名前はフォルダの名前、リンクはリモートから見分けたもの、本番へのリンクはなし）。JSON Schema は `@devbi/catalog/catalog.schema.json` です（`# yaml-language-server: $schema=…` で補完）。

```yaml
title: 社内レポートの管理画面
exclude:
  - packages/create-devbi/template
links: auto             # auto（既定）/ none / { commit, file, folder, branchFile, branchFolder, pr }
connections:
  DEVBI_DB: mssql
projects:
  examples/sales:
    title: 売上
    owner: 営業企画 山田
    site: https://reports.corp.local/sales/
  reports/hr:
    url:
      本番: https://app.corp.local/Reports/Hr.aspx?d={dashboard}
      検証: https://app-test.corp.local/Reports/Hr.aspx?d={dashboard}
  examples/sales/e2e/rls:
    dashboards:
      my-sales: https://app.corp.local/my
views: ../catalog-views/views.json
```

| キー | 中身 |
| --- | --- |
| `title` | 管理画面の見出し。既定は「DevBI 管理画面」 |
| `notice` | どの画面にも、見出しの上に出す文（「社内の人だけに見せてください」など）。改行もそのまま出します |
| `exclude` | プロジェクトにしないフォルダ（雛形、テストの材料など）。そのフォルダと、その中のフォルダを外します。`*`（フォルダの名前の中）・`**`（いくつのフォルダでも）・`?` が使えます |
| `links` | リモートへのリンクの形（下の表）。`none` でリンクを出しません。自分で書くときは `{sha}`（コミットの番号）・`{path}`（リポジトリのルートから見たファイルやフォルダ）・`{branch}`・`{pr}` を入れます。`commit` には `{sha}`、`file`・`folder` には `{sha}` と `{path}`、`branchFile`・`branchFolder` には `{branch}` と `{path}`、`pr` には `{pr}` が要ります。書かなかったリンクは出しません |
| `connections.<変数>` | 接続先のデータベースの種類（`mssql`・`oracle`・`mysql`・`pg`・`sqlite`）。`.env` より先に使います。変数は `DEVBI_DB`・`DEVBI_DB_<名前>`・`DEVBI_WRITE_DB`・`DEVBI_WRITE_DB_<名前>` |
| `projects.<フォルダ>` | プロジェクトごとの設定。フォルダはリポジトリのルートから（ルートは `.`）。ないフォルダや `exclude` で外したフォルダを書くと、問題として出します |
| `projects.<フォルダ>.title` / `owner` / `description` | 名前（既定はフォルダの名前）、担当、説明 |
| `projects.<フォルダ>.site` | `dist/` をそのまま置いた場所。ダッシュボードは `<site>#/<名前>`。いくつもあれば `{ 本番: …, 検証: … }` |
| `projects.<フォルダ>.url` | 埋め込んだ画面の URL。`{dashboard}` をダッシュボードの名前（`encodeURIComponent` したもの）に置き換えます。`{dashboard}` がなければエラー |
| `projects.<フォルダ>.dashboards.<名前>` | ダッシュボードごとの本番の場所。書いたダッシュボードは、`site`・`url` ではなくこれを使います。ないダッシュボードを書くと、問題として出します |
| `views` | 管理画面から見た `views.json` の場所（ほかのところで数えた閲覧数を読むため。これから作ります。いまは `--access-log` で数えます） |

URL を書くところ（`links`、`site`、`url`、`dashboards`、`views`）は、`https://`・`http://` で始まるものか、相対の場所だけです。ほかの形（`javascript:` など。空白や制御文字の入ったものも）は、設定を読むときにエラーにします。`{dashboard}` や `{branch}` を入れたあとの URL ももう一度確かめ、通らないリンク（`{dashboard}:…` に `javascript` という名前のダッシュボードなど）は出しません。

リモートの URL（`git remote get-url origin`）から、次のリンクを作ります。

| リモート | 見分け方 | リンク |
| --- | --- | --- |
| GitHub | `github.com` | `/commit/{sha}`、`/blob/{sha}/{path}`、`/tree/{sha}/{path}`、`/pull/{pr}` |
| Azure DevOps | `dev.azure.com`、`ssh.dev.azure.com`、`*.visualstudio.com`、パスに `/_git/` のある URL（社内に置く Azure DevOps Server） | `/commit/{sha}`、`?path=/{path}&version=GC{sha}`、`/pullrequest/{pr}` |
| GitLab | `gitlab.com` | `/-/commit/{sha}`、`/-/blob/{sha}/{path}`、`/-/tree/{sha}/{path}`、`/-/merge_requests/{pr}` |
| bare リポジトリ | フォルダ、ファイル共有、`file://`、`ssh://server/…` や `user@server:/…`（`git@` でない SSH） | なし |
| そのほか | GitHub Enterprise Server、社内の GitLab、Gitea、Bitbucket など（SSH の `git@…` も） | なし（`links` に書く） |

ブランチの今の中身へのリンク（`branchFile`・`branchFolder`）は、`{sha}` の代わりに `{branch}` を入れたものです（Azure DevOps は `version=GB{branch}`）。`{path}` と `{branch}` は、`/` で区切った 1 つずつを URL の形にします（日本語のファイル名のため）。

### catalog.json

画面が読む形で、ほかの道具からも読めます。v0 なので、形が変わることがあります（変えたら `format` を上げます。いまは `1`）。

| キー | 中身 |
| --- | --- |
| `title`・`generatedAt` | 見出しと、作った日時（UTC） |
| `notice` | 設定の `notice`（書いたときだけ） |
| `repo` | `ref`、`commit`（40 桁）、`date`（コミットの日時）、`branch`、`remote`（`name`・`kind`・`web`）、`links`（リンクの形。なければ `null`） |
| `projects[]` | プロジェクトごと: `path`（ルートは `""`）、`title`・`owner`・`description`、`package`（いちばん近い `package.json` の `name` と、`devbi`・`@devbi/*` に書いた版）、`connections`（`variable`・`kind`・`from`・`usedBy`、書き込み用の変数なら、それで書き込む操作 `actions`）、`rowLevel`（`on`・`why`）、`access`（`access/` のファイル）、`dashboards`・`metrics`・`datasets`・`actions`・`data`、`problems`、`history`（ファイルを変えたコミット。`commits` の何番目か、新しい順）、`owners`（コミットの日時から 1 年の間によく変えた人、上から 3 人まで: `name`・`commits`。設定に `owner` がないときに出す）、`deleted`（消したダッシュボード: `name`・`file`・リポジトリのルートからの `path`・消した `commit`・その前のコミット `before`・ほかの場所へ動かしたなら `movedTo`）、`open`（設定の `site`: `label`・`url`）、`dev`（「直すとき」の開発サーバー: 実行するフォルダ `folder`・`command`・開く `url`・それを読んだ Vite の設定 `config`。上の「直すときの手順」） |
| `projects[].dashboards[]` | `name`（画面の `#/<名前>`）、`file`、`title`、`description`、`columns`（グリッドの列数。dash.json の `columns`、なければ 12。dash.json を読めたときだけ）、`tiles`（`id`・`type` か `component`・`title`・`x`・`y`・`w`・`h`・`metrics`・`measures`・`dimensions`・`time`・`dataset`・`lang`・実行する `actions`）、読む `metrics`・`datasets`・`data`、実行する `actions`、`connections`（書き込む操作のものも）、自作タイルの `components`、本番の場所 `open`（`label`・`url`）、`problems`、`history`（`commit` と、自分のファイルの変更か `own`）、`renamedFrom`（前の名前: `name`・`file`・`commit`。新しい順）、`added`（足したコミット）。`datasets` は、指標ファイルの `read_api`、データセットのタイル、パラメーターの欄の候補（画面と同じく、dash.json の `params.<名前>.values`、なければ SQL の `values=`）、タイルが実行する操作の入力欄の候補（操作の `values=`）の SQL。`metrics` は、タイルが読むもの（date-range は `options.metrics`、なければダッシュボードの指標ファイル）。自作タイルは、dash.json に書いた `query` の分だけ（`.tsx` の中の `query` は読みません） |
| `projects[].metrics[]` | `name`、`file`、`label`、`description`、`measures`・`dimensions`（名前）、`time`、`model` が読む `data`・`datasets`（`read_api`）・`urls`（ユーザー名・パスワード・クエリ・`#…` を除いたもの。署名付きの URL の鍵を入れないため）、`usedBy`（ダッシュボード）、`problems`、`lastCommit`（最後に変えたコミット） |
| `projects[].datasets[]` | `name`、`file`、`description`、`connection`（変数）、`snapshot`、`parameters`（`-- param:`）、`user`（`:user.` の属性）、`roles`、`access`、`key`、`values`（候補の一覧の SQL）、`usedBy`（どのダッシュボードも使っていなければ空。API からは読めます）、`valuesOf`、`valuesOfActions`（このファイルを `values=` に書いた操作）、`sql`（中身）、`problems`、`lastCommit` |
| `projects[].actions[]` | `name`、`file`、`description`、`connection`（書き込み用の変数）、`kind`（`insert`・`update`・`delete`・`merge`・`call`・`exec`）、`target`（書き込む表かプロシージャ。書いたままの名前。SQL Server の `UPDATE o SET … FROM dbo.orders o` のように FROM で付けた名前なら、その表。MySQL の `DELETE a, b FROM …` は `a, b`。MySQL の `UPDATE a JOIN b … SET` のように SQL の始めからわからないときは入れない）、`parameters`（`-- param:`）、`user`（`:user.` の属性）、`roles`（`-- roles:`。`*` はログインした人みな）、`values`（候補の一覧の SQL）、`usedBy`（実行するタイルのあるダッシュボード）、`sql`（中身。`--no-sql` なら入れない）、`problems`、`lastCommit` |
| `projects[].data[]` | `file`、`size`（ファイルを後から取りに行く clone で、まだ取ってきていないものは入りません）、`committed`、`lfs`、`symlink`（リンクか、リンクのフォルダの中）、`usedBy`（指標ファイル）、`lastCommit`（Excel をコミットして新しくしているなら、データを新しくした日） |
| `excluded` | `exclude` で外したプロジェクトのフォルダ |
| `views` | 設定の `views` |
| `history` | 履歴の読み方: `max`（`--max-commits`。`--max-commits 0` なら `0`）、`truncated`（それより前のコミットもある）、`shallow`（浅い clone の端で止まった）、`partial`（ファイルを後から取りに行く clone）、`unavailable`（Git が古いか `git log` が失敗して、読めなかった。わけは `problems`） |
| `commits[]` | 変更の履歴（新しい順）: `sha`、`date`（committer の日時）、`author`、`email`（`--emails` のとき）、`committer`・`committerEmail`（書いた人と違うとき）、`subject`、`pr`、`files`（プロジェクトのファイルの変更: `project`・`status`（`A`・`M`・`D`・`R`・`T`）・`path`・`from`（名前の変更の前）・`fromProject`（ほかのプロジェクトから動かしたとき）） |
| `problems` | プロジェクトのものでない問題（設定に書いたのにないプロジェクト、浅い clone、履歴を読めないなど） |
| `viewCounts` | 閲覧数（`--access-log` のときだけ）: `from`・`to`（ログの最初と最後の行の時刻）、`timeZone`（日付を区切った時間帯）・`today`（管理画面を作った日）、`files`（読めたログのファイルの数）、`users`（ログに名前があったか。なければ人数は入れない）、`total`（数えた閲覧。管理画面にない名前も入れて）、`projects[]`（ログに行のあったプロジェクト: `project`・`views`・最初の行の時刻 `from`）、`dashboards[]`（`project`・`name`・`periods`（`"7"`・`"30"`・`"90"` 日の `views` と `users`）・`days`（日ごとの `date`・`views`・`users`。400 日まで）・`via`（`app`・`embed`・`react` ごとの回数）・`last`（最後に開かれた時刻））、`unknown`（管理画面にない名前の `views` と、多いほうから 10 の `top`。`top[].project` はルートなら `""`）、`problems`、`notes`（数が足りないわけ）。だれが開いたか（ID）は入れません |

### 閲覧数（views）

ダッシュボードがどれだけ開かれているかを、Web サーバー（IIS、nginx など）のアクセスログから数えます（[設計書の 10.7](design/admin-console.md#107-web-サーバーのアクセスログから数える)）。ダッシュボードの切り替えは URL の `#` のあと（`#/sales`）で、`#` のあとはサーバーに届かずログに残らないので、ダッシュボードのほうから「開いた」をサーバーに知らせます。

```ts
// vite.config.ts
plugins: [react(), devbi({ views: true })],
```

- `views: true` でビルドしたダッシュボードは、開いたときに 1 回、データの隣の `devbi-view.txt` を読みます（`GET devbi-view.txt?project=examples%2Fsales&dashboard=sales&via=app`）。`?` のあとは、アクセスログ（IIS の `cs-uri-query`）に残ります
  - 送るのは、`<DevbiApp>` でそのダッシュボードに移ったとき（`via=app`）、`devbi-embed.js` と `mountDashboard` で置いたとき（`via=embed`）、React の `<Dashboard>` を置いたとき（`via=react`）です。パラメーター、期間、クロスフィルタ、「更新」では送りません。ページを読み込み直したときは、また開いたことになります
  - `project` は、git のリポジトリのルートから見たプロジェクトのフォルダ（`devbi({ dir })` の場所）で、管理画面のプロジェクトの名前と同じです（ルートなら `.`）。ビルドのときに、上の `.git` から決めます。git の外でビルドする（`.git` を写さない Docker など）ときは `views: { project: "reports/sales" }` と書きます。書かなければ、ビルドが止まります
  - ブラウザのキャッシュで 2 回目からが届かないことがないよう、キャッシュを使わずに読みます（`cache: "no-store"`）。答えは待たず、失敗しても画面には何も出しません（ブラウザの開発者ツールのコンソールには、読めなかったことが出ます。ページのコンソールのエラーを確かめるテストがあれば、`devbi-view.txt` も置いてください）
- ビルドは、`devbi-view.txt`（1 行の説明の文だけのファイル）をデータの隣に書きます（`dir` が Vite の root なら `dist/` の直下で、`devbi-embed.js` の隣）。`dist/` と一緒に置いてください。ないと、ログに `404` の行が残るだけで数えられません
- 開発サーバー（`vite`）では送りません（作っている人の閲覧で数が増えないように）。`vite preview` と `devbi-serve` では送りますが、ファイルを返すだけで、数えるのはアクセスログです（`devbi-serve` だけではアクセスログが残らないので、前に IIS か nginx を置いたときに数えられます）
- **だれが見たかが、Web サーバーのログに残ります。** Windows 認証の IIS なら、ログの `cs-username` に、どのダッシュボードをだれが開いたかが ID のまま（`CORP\yamada`）入ります。ログを読める人と残す期間は、Web サーバーの決まりのままです。社員の閲覧の記録になるので、社内の決まりに合わせて知らせてください
- 閲覧数は目安です。ほかのページからでも、`<img src=".../devbi-view.txt?project=…">` で数を増やせます

#### ログを数える（`--access-log`）

```
$ devbi-catalog --repo C:\git\reports.git --ref main --out C:\inetpub\catalog --access-log C:\inetpub\logs\LogFiles\W3SVC1
C:\inetpub\catalog\index.html: プロジェクト 3、ダッシュボード 8、変更 33、閲覧 374（ログ 81 ファイル）、問題 0（main の 3f2a1c9）
```

- `--access-log` に Web サーバーのアクセスログのフォルダかファイルを渡すと、`devbi-view.txt` の行を数えて管理画面に入れます。フォルダの中は 3 段下のフォルダまで、名前が `.log`・`_log` で終わるファイル（IIS の `u_ex261203.log`、nginx の `access.log`、`access.log.1`、`access.log.2.gz`、logrotate の日付の付いた `access.log-20261202`・`access.log-20261201.gz`）を読みます（シンボリックリンクも辿ります）。`error.log` などのエラーのログは読みません。管理画面を作った時より 400 日より前に書いたファイル（更新日時で見ます）と、400 日より前の行は数えません
- 読めるのは、IIS の W3C の形と、nginx の `combined` の形です
  - W3C の形は、ファイルの中の `#Fields:` の行で列を決めます（管理者が項目を変えても、ファイルの途中で変わっても読めます）。`devbi-view.txt` の行には `cs-uri-query`（どのダッシュボードか）が要ります。`cs-username`（だれか）がなければ、回数だけを数えます。どちらも IIS の既定の項目です（FTP のログのように、`devbi-view.txt` の行のないファイルには、なくてもかまいません）。時刻は UTC です。IIS が空白を `+` と書くので、パスと名前の `+` は空白として読みます
  - nginx は、名前を `$remote_user` の場所から読みます（`\xE5…` と書かれた日本語も戻します。名前に空白があると、形のわからない行になります）。時刻は、書いてある時差のとおりに読みます
- 数えるのは、状態が `2xx` と `304` の行の `GET` だけです（Windows 認証で先に出る `401` は数えません）。`404` の行は、この 7 日のもので、このリポジトリのプロジェクトの `project` で、そのあと同じ場所で読めていないとき（コピーしている間に開かれた、を除くため）だけ、`devbi-view.txt` を置き忘れたこととして問題に出します
- 名前のある行は、同じ人（大文字・小文字は同じ）の同じダッシュボードを、時計の 1 分に 1 回まで数えます。名前のない行（匿名でも入れるサイト）は、1 行を 1 回とします
- 日付は、このコンピューターの時間帯で区切ります（`TZ` で変えられます）。期間（この 7・30・90 日）は、管理画面を作った時から数えます
- ログの `project` と `dashboard` を、管理画面のプロジェクトとダッシュボードに合わせます。dash.json の名前を変えたもの（`renamedFrom`）は、前の名前の閲覧も今のダッシュボードに入れます。名前の変更は変更の履歴から見つけるので、`--max-commits 0` や、履歴が途中までのとき（浅い clone）は、変える前の名前の閲覧は「管理画面にない名前」になります。どれにも合わないもの（消したダッシュボード、ほかのリポジトリのもの）は、「管理画面にない名前」として、多いほうから 10 まで出します（見分けるのは 1 万の名前まで。それより多ければ、数だけ）
- 設定の `site` があるプロジェクトは、その URL のフォルダ（`https://reports.corp.local/sales/` なら `/sales/`）の下の `devbi-view.txt` だけを数えます（1 つの Web サーバーに、いくつものリポジトリのサイトがあるとき）。`url`（アプリに埋め込んだ画面）では、`devbi-view.txt` はアプリの中の `dist/` を置いた場所にあるので、絞りません。`site` のあるプロジェクトの `dist/` をアプリにも置いているときは、アプリのほうの閲覧は数えません。`site` が相対の場所（`../sales/`）なら、絞りません
- 数えられないこと（ログがない、読めない、`devbi-view.txt` の行に `cs-uri-query` がない、`404`）は「問題」に、数が足りないわけ（名前がない、ログが 90 日より短い、形のわからない行、`site` の外の行）は「メモ」に出します。コマンドは、`閲覧数:` と `閲覧数のメモ:` で始まる行に出します（ログの文字のうち、制御文字、改行、文字の向きを変える文字は `?` にします）。途中で読めなくなったファイル（途中で切れた `.gz`）は、読めたところまでを数えて、問題に出します
- 管理画面には、回数と人数だけを入れます。だれが開いたか（`CORP\yamada`）は入れません
- 画面: 「全体」に、この 30 日の閲覧の数と、よく開かれているダッシュボード（10 まで）。ダッシュボードの画面に、7・30・90 日の回数と人数、90 日の日ごとの数、開かれた場所（ダッシュボードのサイト、ほかのアプリへの埋め込み、React のアプリ）。プロジェクトの一覧に、この 30 日の閲覧。「見ておきたいもの」に、この 90 日（そのプロジェクトの閲覧がログに出てくるのがそれより後なら、そこから。あとで足したダッシュボードは、足してから）に開かれていないダッシュボード。出すのは、その期間が 30 日以上あり、閲覧数に問題がなく、そのプロジェクトの行がログにあるときだけです（`views: true` でビルドしていないプロジェクトや、ほかの Web サーバーに置いたプロジェクトは、ログに行がないので出しません。ダッシュボードの画面にも、そう出します）
- ログは、Web サーバーの上で読みます（CI からは見えないので、管理画面をサーバーのタスクで作ります）。ログのフォルダを読めるアカウントと、IIS を管理する人に確かめることは、[社内に公開する](deploying.md#閲覧数を数えるアクセスログ)にあります

ファイルの場所（`file`、`data[].file`、`deleted[].file`）はプロジェクトから、`path`（`deleted[].path` も）と `package.file` と `connections[].from`、`commits[].files` と `renamedFrom[].file` と `movedTo` はリポジトリのルートからです。リンクは `@devbi/catalog` の `linkTo(links, "file", { sha, path })` で作れます。`catalog.json` から `index.html` を作るのは `renderPage(catalog, await pageAssets())` です（データの JSON は `scriptJson` で、`<` などを `\u003c` にして入れます）。

## @devbi/react

| 名前 | 中身 |
| --- | --- |
| `<DevbiApp project={…} theme? exports? />` | アプリ全体。`#/<名前>` でダッシュボード、複数あれば一覧を出す。開発サーバーで `@devbi/editor` が入っていると、「編集」と「＋ 新しいダッシュボード」を出す（[GUI エディタ](#gui-エディタdevbieditor)）。`exports={false}` で「ファイル出力」のメニューを出さない（`exports={["xlsx", "pdf"]}` でそれだけ） |
| `<Dashboard project={…} name="sales" back?="#/" theme? isolate? exports? actions? params? onParamsChange? paramsInUrl? onOpenDashboard? readAtOnce? via? onAction? />` | ダッシュボード 1 つ。`params` と `onParamsChange` は[パラメーターの値](#url埋め込みreact-から値を渡す)を渡す口と聞く口。`paramsInUrl` で値を URL（`#/<名前>?from=…`）に読み書きする（`<DevbiApp>` が付ける。表のセルの `open` は `#/<名前>?…` に移る）。`onOpenDashboard(name, params)` は表のセルの [`open`](#セルのクリックで別のダッシュボードを開くopen) で別のダッシュボードを開く関数（`paramsInUrl` がなく、これもなければ、セルはリンクにならない）。`readAtOnce` で、`"onOpen": "wait"` でも「表示」を待たずに読む（そうして開いた `<Dashboard>` に付ける。開いたときに決まるので、同じダッシュボードを開き直すときは `key` を変える）。見出しの右に「ファイル出力」のメニュー（[ファイル出力](#ファイル出力)。`exports={false}` で出さない、`exports={["xlsx", "pdf"]}` でそれだけ）。`actions` はその右に置くボタンなど。`project` は `loadProject()` の戻り値で、毎回同じものを渡す（別のものだと最初から）。`theme` は `"auto"`（既定。OS の設定）、`"light"`、`"dark"`。`isolate` で、ページの CSS の要素の名前だけの指定を打ち消す（[埋め込み](#2-画面に-2-行を足す)と同じ）。幅が 720px より狭いとタイルを 1 列に並べる。`via` は[閲覧数](#閲覧数views)の「開かれた場所」（`"react"` が既定。`<DevbiApp>` は `"app"`、`mountDashboard` は `"embed"` を付ける）。`onAction({ name, rows? })` は、[画面から書き込んだ](#画面から書き込む表の行のボタンと入力のタイル)操作が保存できたときに呼ぶ |
| `mountDashboard(要素, project, { dashboard?, theme?, apiUrl?, fetch?, isolate?, exports?, params?, onParamsChange?, onOpenDashboard?, readAtOnce?, onAction? })` / `unmountDashboard(要素)` | React を使っていないページの要素に、ダッシュボードを出す / 消す。`devbi-embed.js` の `mount` の中身 |
| `startEmbed(input, { auto?, global? })` | `devbi-embed.js` の中身。`data-devbi` の要素に出し（`auto: false` で出さない）、`window.DevBI` を作って `devbi:ready` を出す（`global: false` でしない）。ふつうは `@devbi/vite` の `embed` が使う |
| `loadProject(input)` | `virtual:devbi` の中身（`ProjectInput`）を検証して `Project` にする。`<DevbiApp>` は中でこれを呼ぶ。`ProjectInput.snapshots` は、`-- snapshot:` の行がある SQL の名前と時刻（`@devbi/vite` が入れる）。`ProjectInput.datasets` は、`api/*.sql` ごとのパラメーターと `-- key:`（`{ parameters, key? }`。`@devbi/vite` が入れる）。`ProjectInput.perspective` は Perspective の WebAssembly の URL（`{ server, client }`。`explore` が使う。`@devbi/vite` が入れる）。`ProjectInput.views` は閲覧数のためのプロジェクトの場所（`{ project }`。`views: true` のビルドで `@devbi/vite` が入れる。[閲覧数](#閲覧数views)）。`ProjectInput.dev` は開発サーバーでだけ `@devbi/vite` が入れる（GUI エディタ、ファイルの変更の知らせ、ページを開いたあとに書き出した自作タイルを読む `importTile(path)`、`devUsers` の一覧 `users`（`{ name, note? }[]`。`<DevbiApp>` の「表示する利用者」）、`actions/` の操作の一覧 `actions`（`{ name, description?, parameters, connection, roles?, error? }[]`。読めないファイルは `error` だけで `roles` なし。GUI エディタの入力のタイルが使う。役割を問わず全部。ビルドには入らない）。型は `DevServer`） |
| `EXPORT_KINDS` / `ExportKind` | 「ファイル出力」の種類（`"xlsx"`・`"pdf"`・`"csv"`）。`exports` に並べる |
| `themeAttribute(theme)` / `injectStyles()` | `.devbi-root` に付ける `data-theme` / DevBI の CSS をページに入れる（`<Dashboard>` は自分で入れる）。GUI エディタが使う |
| `snapshotTimesOf(project, dashboard)` | そのダッシュボードが読むスナップショットの時刻（`["06:00"]` など。なければ空）。一覧の「毎日 6:00 の時点のデータ」に使っている |
| `useDevbiQuery`、`useTileSize`、`useTimeExtent` | [自作タイル](#自作タイルjsx)を参照 |
| `useDevbiAction(name)` / `useDevbiActions()` | [書き戻し](#画面から書き込む表の行のボタンと入力のタイル)の操作を自作タイルから実行する（`{ run, running, error, info, available }`。`run(values)` は `{ rows }` を返し、ダッシュボードを読み直す）/ 見る人が実行してよい操作の一覧（`{ list, error }`。`list` は `{ supported, signedIn, actions }`） |
| `ActionError` | 操作がうまくいかなかったときのエラー（`status`。`409` なら `rows`） |
| `forgetActions()` | 読んだ操作の一覧（`api/schema`。ページごとに 1 回読む）を忘れる。ページを読み込み直さずにログインする人が変わるホストのページで、次のダッシュボードが読み直すように呼ぶ |
| `useDevbiRows(query, { tileId? })` | `model` の行をそのまま読む（`explore` のタイルが使う）。期間とほかのタイルの選択（`tileId` のタイルのもの以外）で絞る。戻り値は `{ table, limit, truncated, newest, filters, loading, error }`（`table` は Apache Arrow の表で、新しいほうから `limit` 行まで。`truncated` は、それより多かったか） |
| `useDevbi()` | ダッシュボードの文脈（`project`、`dashboard`、`engine`、`selection`、`view(name?)`、`params`（パラメーターの欄の値）、`readDataset(name, values)`、`refresh()`（「更新」）、`actions()`（実行してよい操作の一覧）、`runAction(name, values)`（操作を実行して読み直す）、`openDashboard`（表のセルの `open` で別のダッシュボードを開く関数。開けないところでは `undefined`））。`engine` は、はじめて読んだときに DuckDB-wasm を立ち上げる（データセットだけのダッシュボードは立ち上げない） |
| `DevbiProvider` | `<Dashboard>` の中で使っている文脈。自分でタイルを並べるとき用。`waitForApply` を付けると、データセットのタイルは `applyDraft()`（パラメーターの欄の「表示」）が呼ばれるまで読まない（`<Dashboard>` は `"onOpen": "wait"` のときに付ける）。`onOpenDashboard` は表のセルの `open` で呼ぶ関数 |
| `createEngine({ bundle, baseUrl?, apiUrl?, fetch?, snapshots?, extensionRepository?, debug? })` | DuckDB-wasm を立ち上げる。`apiUrl` は `read_api` の API の場所（既定は `baseUrl` の下の `api/`。最後の `/` はなくてもよい）、`fetch` は API を呼ぶときに使う関数（ヘッダーを足すときなど）。`query(sql)`（結果はキャッシュする）、`table(sql)`（Arrow の表だけ。キャッシュしない。多い行用）と `loadView(view, { apiUrl?, fetch? })` を持つ（`loadView` に渡すと、そのビューだけほかの API から読む。同じエンジンで、API ごとに別の表になる。`useDevbi().engine` の `loadView(view)` は、そのダッシュボードの API と `fetch` で読む）。`snapshots` は[スナップショット](#毎朝のスナップショット)から読む SQL の名前と時刻で、`snapshotsOf(view)` はそのビューが読んだスナップショットと、作られた時刻を返す。ふつうは `<DevbiApp>` が自動で作る。エンジンのコード（DuckDB-wasm の JS と Apache Arrow）は最初の呼び出しで別のファイルとして読む |
| `DashboardSelection` | クロスフィルタの状態（`set`、`clear`、`own`、`filtersFor`、`entries`、`subscribe`） |
| `builtinTiles` | 組み込みタイルの一覧（`type` → `{ component }`。キーは組み込みの種類の名前だけなので `builtinTiles.bar.component` と書ける）。グラフ（`bar`、`line`、`area`）と `table`、`schedule` は `React.lazy` で、Observable Plot と spreadsheet-grid と予定表は、はじめて使うときに読む。自分で描くときは `<C {...props} />` の形で、`<Suspense>` の中に置く（関数として呼ばない。自作タイルは、もとから `<Suspense>` の中）。「[コードにする](#コードにする)」で書き出したファイルが使う |
| `renderMarkdown(text)` | `markdown` タイルの描画を React の要素で返す（HTML は解釈しない） |

DuckDB-wasm のエンジンはページに 1 つで、ダッシュボードを切り替えても、API の場所が違うダッシュボードを並べても使い回します。同じ SQL の結果はページを開いている間キャッシュします。

## devbi（コア）

ブラウザでも Node でも動きます。テストやスクリプト、ほかのツールから使えます。

| 名前 | 中身 |
| --- | --- |
| `parseMetricsYaml(text, name)` / `defineMetricsView(obj, name)` | metrics.yaml を検証して `MetricsView` にする。間違いは `MetricsError`（`issues` に項目ごと） |
| `parseDashboardJson(text, name)` / `defineDashboard(obj, name)` | dash.json を検証する。間違いは `DashboardError` |
| `formatDashboardJson(spec)` | dash.json を、手で書いたときと同じ形の文字にする（[保存のしかた](#保存のしかたgit-の差分)）。GUI エディタが保存に使う |
| `checkQuery(obj, source)` | クエリだけを検証する |
| `compileQuery(view, query, { filters?, model? })` | クエリを DuckDB の SQL にする。戻り値は `{ sql, fields }`。名前の間違いは `QueryError` |
| `compileRows(view, query, { filters?, model? })` | `model` の行をそのまま読む SQL（`explore`）。`query` の `filters`・`limit`（既定は `EXPLORE_ROWS` = 100,000）だけを使い、新しいほうから（同じ日時は、すべての列の順で）`limit + 1` 行を読む（多かったかが分かるように）。戻り値は `{ sql, limit, newest }`（`newest` は `time` の列で並べたか）。`malloy`・`sql` のクエリは `QueryError`（`ROWS_CUSTOM`） |
| `compileTimeExtent(view)` | 日付の最初と最後を出す SQL |
| `customQuery(query)` / `customViews(query, names)` / `customMainView(query, views)` | `malloy` か `sql` のクエリか（`{ lang, text }`）/ それが表（source）として読む指標ファイルの名前 / その絞り込みとクリックの指標ファイル |
| `compileSource(view, { columns, filters?, model? })` | Malloy・SQL のクエリが読む行の SQL（`model` の列 `columns` と式の軸、絞り込み。列と同じ名前の軸は、その列を置きかえる） |
| `compileMalloy(text, [{ name, table, schema }])` | Malloy を DuckDB の SQL にする（Malloy はこのとき読み込む）。戻り値は `{ sql, columns }`。間違いは `QueryError` |
| `withSources(sql, [{ table, sql }])` / `customTable(lang, name)` | SQL の前に、指標ファイルの行を CTE として足す / その名前 |
| `customFields(lang, columns, view)` / `sqlColumns(columns)` / `customSelectable(fields, view)` | 結果の列を、指標ファイルの軸・時間・指標の `fields` にする（軸の列はその軸の名前に）/ DuckDB の型から列の種類 / クリックでほかのタイルを絞る列（指標ファイルの軸と、粒度のある時間） |
| `scanSources(sql)` / `apiParams(source)` | `model` の中の `read_*(...)` と `read_api(...)` を見つける / `read_api` の引数をパラメーターの値にする |
| `apiCalls(sql)` / `snapshotFile(name, params)` | `model` の中の `read_api` の名前とパラメーター / そのスナップショットのファイル名（ブラウザとサーバーで同じ） |
| `readXlsx(bytes, { sheet?, range?, header?, allVarchar? })` | Excel を型つきの列で読む。戻り値は `{ sheet, rowCount, columns: [{ name, type, values }], range? }`（`range` は読んだセルの範囲で、見出しの行を含む。`A1:K3068`） |
| `listSheets(bytes)` | シートの名前 |
| `writeXlsx([{ name, rows }])` | Excel を書く（テストやサンプルデータ用。シートごとに表 1 つ、日付は Excel の日付） |
| `Workbook` | 書式つきの Excel を書く（依存なし）。`new Workbook({ font? })`（既定は游ゴシック）、`book.sheet(名前)`（Excel で使える名前にして、重なれば `(2)` を付ける）、`sheet.add(...セル)` で 1 行（セルは値か `{ v, s?, link?, text?, noWidth? }`。`s` は `{ bold, italic, underline, strike, size, color, fill, border, wrap, format }`、`format` は Excel の表示形式。`link` は `'シート'!A1` のようなブックの中の場所。`text` は列幅を決める表示の文字）、`sheet.skip(n?)`、`sheet.freeze = { rows, cols? }`、`sheet.filter = [見出しの行, 最後の行, 列の数]`（0 から数える）、`sheet.widths`（列幅を決めるとき）、`await book.toBytes()`。日付は Excel の日付になる（表示形式がなければ `yyyy/m/d`、時刻があれば `yyyy/m/d h:mm`）。数値はどれも数値で書く（Excel は 15 桁まで）。列幅は中身から（全角は 2 文字ぶん、60 まで）。印刷は A4 横で幅に合わせる。1 シートは 1,048,576 行・16,384 列まで（`MAX_ROWS`・`MAX_COLS`。超えると `add` がエラー） |
| `addResultTable(sheet, rows, fields, { fiscalYearStart? })` / `resultCell(value, field, fiscalYearStart?, style?)` | クエリの結果（`rows` と `fields`）を、見出しつきの表で書く（見出しを固定し、オートフィルタを付ける）/ 結果の値 1 つをセルにする。数値と日付はそのままで、[書き出し](#excel)と同じ表示形式になる。「ファイル出力」の「Excel」が使う |
| `csvParts(rows, fields)` / `csvValue(value, time?)` / `csvTimeFormat(values)` / `CSV_BOM` | クエリの結果を CSV にする（見出しは `fields` の `label`。UTF-8 の BOM で始まり、改行は CRLF。日時は列ごとにそろえる）。戻り値は文字の配列で、そのまま `new Blob(parts)` に渡せる（100 万行でも 1 つの文字にしない）/ 値 1 つを CSV のセルの文字にする（[CSV](#csv)と同じ。`time` は `"date"`・`"time"`・`"ms"`）/ 列の値から、その列の日時の形を決める。「ファイル出力」の CSV が使う |
| `writeZip([{ name, data, modified? }])` | ZIP を作る（依存なし。deflate は `CompressionStream`）。`data` は `Uint8Array`・文字・文字の配列、`modified` は展開したときのファイルの日時。名前は UTF-8 |
| `excelNumberFormat(format)` / `excelTimeFormat(grain, fiscalYearStart?, withTime?)` | [書式](#書式)を Excel の表示形式にする / 時間の粒度を Excel の表示形式にする（四半期は `undefined`） |
| `formatNumber(value, format?)` / `formatTime(date, grain?, fiscalYearStart?)` / `formatValue(value, field?)` | [書式](#書式)どおりの文字にする |
| `getMeasure(view, name)` / `getDimension(view, name)` | 名前で引く |
| `defineQuery(query)` / `RowOf<typeof query>` | 名前を検査するクエリと、その行の型（[自作タイル](#自作タイルjsx)） |
| `dashboardJsonSchema(names?)` / `metricsJsonSchema()` | dash.json と metrics.yaml の JSON Schema。`names`（`{ metrics, measures, dimensions, fields, datasets?, actions? }`）を渡すと、その名前だけを許す（`actions` は入力のタイルの `query.action` と、ボタンの `action`） |
| `scheduleOptions(options)` / `scheduleColumnProblems(options, columns)` / `scheduleAddProblems(add, action)` / `schedulePeriodParams(options)` / `scheduleLayout(rows, options, days)` / `scheduleColor(value, colors, assigned)` | [予定表](#予定表schedule)の `options` の読み取りと間違い（`{ options, problems }`）/ 結果にない列（`actions`・`add` の列も）/ `options.add` が操作（`api/schema` の `actions` の 1 つ）のパラメーターに合わないところ / `period` のパラメーターの名前 / どの予定をどのマスに出すか（`{ lanes, cells, invalid }`）/ 値の色。日付は `YYYY-MM-DD` の文字で扱う（`dayAndTime(value)`、`addDays`、`daysOf`、`periodOf(view, day)`、`shiftPeriod`、`viewOf` も）。画面と `devbi-check` が使う |
| `dateRangePresets(max, fiscalYearStart?)` | `date-range` の期間の一覧（`{ key, label, range: [始まり, 終わり) \| null }`）。データの最終日 `max` から数える。画面と `devbi-check` が使う |
| `TILE_TYPES` / `TILE_TYPE_NAMES` / `DATE_RANGE_PRESETS` | 組み込みタイルの種類（`label` は短い名前、`description`、`options`、`size` は GUI エディタで足したときの大きさ）、`date-range` の期間の名前。`options` のそれぞれ（`TileOptionSchema`）には、GUI エディタの設定欄の名前 `label`、`enum` の値の名前 `enumLabels`（JSON Schema の `enumDescriptions` にもなり、VS Code の補完に出る）、入れ方 `input`（`text` は複数行、`field` は軸か時間の列、`metrics` は指標ファイル、`json` は JSON で書くオブジェクト）がある。`rows: true` の種類（`explore`）は、`model` の行を読み、`query` は `metrics`・`filters`・`limit`・`period` だけを使う |
| 型 | `Query`、`Filter`、`Row`、`Scalar`、`FieldInfo`、`TileSpec`、`TileProps`、`Grain`、`MetricsView`、`Dashboard`、`MetricsRegistry`・`DatasetRegistry`・`ActionRegistry`（`.devbi/env.d.ts` が名前と行の型、操作の値の型を足す）、`DatasetName`・`DatasetRow<名前>`・`ActionName`・`ActionParams<名前>` など |

## 見た目の変更（CSS 変数）

次の CSS 変数を上書きすると色を変えられます。DevBI の CSS より後に読み込まれるように、同じセレクタで書いてください。

```css
.devbi-root { --devbi-accent: #0a7f6f; }
@media (prefers-color-scheme: dark) {
  .devbi-root:not([data-theme="light"]) { --devbi-accent: #4fd1c0; }
}
.devbi-root[data-theme="dark"] { --devbi-accent: #4fd1c0; }
```

ライト / ダークは、ふつうは OS の設定に合わせます。`.devbi-root` の `data-theme` が `"light"` ならいつもライト、`"dark"` ならいつもダークです（`<Dashboard theme>` や埋め込みの `data-devbi-theme` で付きます）。日付の入力などのブラウザの部品も、`color-scheme` で同じ側に合わせます。

埋め込んだダッシュボード（`mount`、`devbi-embed.js`、`<Dashboard isolate>`）の `.devbi-root` には `data-devbi-isolate` が付き、中の `h1`、`td`、`ul`、`button` などは、ページの CSS の要素の名前だけの指定を受けず、ブラウザの既定から始まります（[埋め込み](#2-画面に-2-行を足す)）。埋め込む自作タイルの CSS は、要素の名前だけでなくクラスを付けて、`@layer` の外に書いてください（`.my-tile td { … }`）。幅が 720px より狭いダッシュボードには `data-devbi-narrow` が付き、タイルが 1 列になります。

| 変数 | 使い道 | ライト / ダークの既定 |
| --- | --- | --- |
| `--devbi-bg` | ページの背景 | `#f6f7f9` / `#12151b` |
| `--devbi-card` | タイルの背景（グラフのツールチップも） | `#ffffff` / `#1b1f27` |
| `--devbi-text` | 文字 | `#1d2330` / `#e6e8ec` |
| `--devbi-muted` | 補足の文字 | `#667085` / `#98a2b3` |
| `--devbi-border` | 枠線 | `#e3e6eb` / `#2c323d` |
| `--devbi-accent` / `--devbi-accent-soft` | 強調と選択 | `#3b6fe0` / `#7c9cf5` |
| `--devbi-up` / `--devbi-down` | 前年比などの良し悪し | `#12805c`・`#c4320a` / `#4cc38a`・`#ff8a65` |
| `--devbi-radius` | タイルの角の丸み | `10px` |
| `--devbi-blue`・`--devbi-orange`・`--devbi-aqua`・`--devbi-yellow`・`--devbi-magenta`・`--devbi-green`・`--devbi-violet`・`--devbi-red`・`--devbi-gray` | [予定表](#予定表schedule)の予定の色（`options.colors` の名前） | `#257de0`・`#f47230`・`#00b894`・`#f2a600`・`#ee7fac`・`#008a17`・`#6a4ce2`・`#ec4647`・`#8a8f98` / `#338ced`・`#e76624`・`#00a888`・`#d28e05`・`#e24d8b`・`#0aac23`・`#9887ef`・`#eb6263`・`#7d8590` |
| `--devbi-saturday` / `--devbi-sunday` | 予定表の土曜と日曜の日付 | `#2f6fd0`・`#d1373a` / `#79a8f5`・`#ff7b72` |

印刷（「印刷・PDF」とブラウザの印刷）では、背景を白（`--devbi-bg: #ffffff`）にし、ダークの色が効くところ（OS のダークモードや `data-theme="dark"`）にはライトの色を入れます。上のように `.devbi-root` で変えた色は、紙の上でもそのままです。紙の上だけ色を変えるときは、`@media print { .devbi-root.devbi-root { --devbi-accent: …; } }` のように書きます（クラスを 2 つ重ねると、ダークモードから印刷するときも効きます）。

自作タイルでもこの変数を使えば、ダークモードに合わせて色が変わります。

`table` タイルの表（spreadsheet-grid）は、背景・文字・枠線・強調の色をこの変数から取ります。ライト / ダークは `.devbi-root` に合わせます（`data-theme` が `"light"` か `"dark"` ならそれ、ほかは OS の設定）。列見出しの ⋮ のメニューも、タイルと同じ色と書体です（メニューは表の外に出ますが、開くときに表の変数を写します）。表だけを変えるときは、`.devbi-root .devbi-table-grid` に spreadsheet-grid の変数（`--ssg-*`。メニューは `--ssg-panel-*`）を書きます。

## コマンド

リポジトリのルートで実行します。

| コマンド | 中身 |
| --- | --- |
| `pnpm example:dev` | パッケージをビルドして、サンプルの開発サーバーを開く（<http://localhost:5173>）。「編集」で GUI エディタ（保存するとサンプルの dash.json が変わるので、試したあとは `git checkout examples/sales/dashboards`） |
| `pnpm example:preview` | サンプルを静的ビルドして開く（<http://localhost:4173>） |
| `pnpm example:serve` | サンプルをビルドして、`devbi-serve` で開く（<http://localhost:8080>）。「売上ダッシュボード（DB から）」はサンプルの SQLite を API から読み、「売上の日次集計」は起動したときに作ったスナップショットを読む |
| `pnpm example:nextjs` | サンプルのダッシュボードを、Next.js のアプリ（`examples/nextjs`）に置いて開く（<http://127.0.0.1:3000>）。API は `app/devbi/[...path]/route.ts`。`DEVBI_DB` を付けて起動すると、そのデータベースから読む（SQL Server は `copy-db` で表を写してから） |
| `pnpm --filter devbi-example-sales exec devbi-snapshot` | サンプルのスナップショットを、いま `dist/snapshots/` に作る（先にビルド） |
| `pnpm try-xlsx <Excel> [--sheet 名前] [--name local_名前] [--force]` | 手元の Excel から下書きのダッシュボードを作る。ファイルは git に入らない |
| `pnpm gen` | パッケージをビルドして、サンプルの `.devbi/`（補完と型）を作り直す。開発サーバーを動かしている間は自動 |
| `pnpm --filter devbi-example-sales exec devbi-ssrs ssrs/受注一覧.rdl --connection 販売DB= --force` | サンプルの SSRS のレポート（`examples/sales/ssrs/受注一覧.rdl`）から、`dashboards/受注一覧.dash.json` などを書き出し直す（先にビルド。[devbi-ssrs](#ssrs-のレポートを移すdevbi-ssrs)）。書き出すものが変わったら、これで直して一緒にコミットする（`pnpm test` が比べる） |
| `pnpm example:check` | パッケージをビルドして、サンプルの指標とすべてのタイルのクエリをデータに流して確かめる（[devbi-check](#ファイルを確かめるdevbi-check)） |
| `pnpm catalog [--out catalog] [--open]` | パッケージをビルドして、このリポジトリの管理画面（`catalog/index.html` と `catalog.json`）を、`HEAD` のコミットから作る（[devbi-catalog](#管理画面devbi-catalog)）。`catalog/` は git に入らない |
| `pnpm --filter devbi-example-sales inspect <ファイル>` | サンプルのフォルダで、データのファイルの列を見る（[devbi-inspect](#データの中を見るdevbi-inspect)） |
| `pnpm test` | 単体テスト（指標 → SQL を DuckDB で実際に流す、xlsx、書式、API）。パッケージのソースを直接読むので、先にビルドしなくてよい。`DEVBI_TEST_PG`、`DEVBI_TEST_MSSQL`、`DEVBI_TEST_MYSQL`、`DEVBI_TEST_MARIADB`、`DEVBI_TEST_ORACLE` に URL を入れると、そのデータベースのテストも流す（表を作り直すので、テスト用のデータベースで） |
| `pnpm e2e` | パッケージとサンプルをビルドして `devbi-serve` で開き、ブラウザで操作を確かめる。GUI エディタは、サンプルを `examples/sales/e2e-work/` に写して Vite の開発サーバー（ポート 5179）で確かめる（git に入らない） |
| `pnpm e2e:nextjs` | Next.js の見本をビルドして `next start` で開き、ブラウザで確かめる |
| `pnpm --filter devbi-example-sales gen:db` | `data/sales.xlsx` から、サンプルの SQLite（`db/sales.sqlite`）を作り直す |
| `pnpm --filter devbi-example-sales copy-db <URL>` | サンプルの表（受注の 4 つと、担当者と予定）を、SQL Server・Oracle・MySQL に写す（先に同じ名前の表を消す）。`DEVBI_DB` をその URL にすると、「DB から」のダッシュボードがそのデータベースから読む。`DEVBI_WRITE_DB` もその URL にすると、予定の入力がそこに書く（予定の番号はデータベースが振る） |
| `pnpm typecheck` / `pnpm build` | 型チェック（サンプルは `.devbi/` を作ってから） / パッケージのビルド |
| `pnpm check:packed` | （Mac・Linux）パッケージを npm に出す形（`pnpm pack`）に固め、`create-devbi` で作ったプロジェクトに npm と pnpm で入れて、型チェック・`check`・ビルド・開発サーバーと GUI エディタ（「コードにする」でページが読み込み直されないこと）を確かめる。作ったプロジェクトは一時フォルダに残る（場所が最後に出る）。`DEVBI_PACKED_DIR` で場所を決められる |
| `node scripts/version.mjs <版>` | 公開する 7 つのパッケージの版をそろえて変える。公開のしかたは [releasing.md](releasing.md) |
| `pnpm release [--dry-run] [--yes]` | 7 つのパッケージを、手元から npm に出す（[releasing.md](releasing.md)）。main と同じで変更がないこと・その CI が通っていること・版がそろっていること・npm のログイン・Organization `devbi` のメンバーであることを確かめ、ビルドしてパックし（git にないファイルが入っていたら止まる）、一覧を見せて `y` を待ってから `npm publish`（passkey で確認）。npm にもうある版は飛ばす（それがこのコミットより前に出たものなら、版を上げるように言って止まる）。`--dry-run` はアップロードだけしない（ログイン不要）、`--yes` は `y` を待たない |
| `pnpm docs:dev` / `pnpm docs:build` | ドキュメントのサイト（README.md と docs/*.md、VitePress）を開発サーバーで開く（<http://localhost:5173/devbi/>） / `docs/.vitepress/dist/` にビルドする。ページ・ファイル・見出し（`#…`）へのリンクが切れていると、ビルドが止まる。公開は `.github/workflows/pages.yml` が、ライブデモ（`/demo/`）といっしょにする |
| `dotnet test dotnet/DevBI.sln` | C# の見本のテスト（.NET 10 SDK）。SQL ファイルの読み方と、サーバーで絞る表の SQL が TypeScript と同じか（`packages/server/test/fixtures/sqlserver-cases.json` と比べる）と、HTTP の答え方。`DEVBI_TEST_MSSQL` があれば SQL Server でも流す（要求をやめたら SQL Server でも止まるか、同じ人の 4 つめが待つか） |
| `DEVBI_TEST_CSHARP=http://127.0.0.1:4180 DEVBI_TEST_CSHARP_DIR=<フォルダ> pnpm --filter @devbi/server exec vitest run test/csharp.test.ts` | サーバーで絞る表の例（`devbi-serve` と同じもの）を、動いている C# の見本に HTTP で流す。見本は `DevBI__Example=<フォルダ>`（中に空の `dist/` と `api/`）で動かし、例の SQL はテストがそのフォルダの `api/` に書く。データベースには `copy-db` で表を写しておく（CI の `dotnet` ジョブが流す） |
| `dotnet run --project dotnet/samples/DevBI.Sample -- --urls http://127.0.0.1:4179` | サンプルのビルド（`dist/`）と API を ASP.NET Core で出す。接続は環境変数 `ConnectionStrings__DEVBI_DB` に ADO.NET の接続文字列で（先に `copy-db` で SQL Server に表を写す） |
| `E2E_BASE_URL=http://127.0.0.1:4179 pnpm --filter devbi-example-sales exec playwright test` | e2e を、`devbi-serve` ではなく、そこで動いているサーバーに向けて流す |
