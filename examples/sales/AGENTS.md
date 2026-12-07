# 作業手順（AI 向け）

このフォルダは [DevBI](https://github.com/ishibashi0112/devbi) のダッシュボードのプロジェクトです。AI（Claude Code、Codex、Cursor など）がここでダッシュボードや指標を作る・直すときは、この手順に従ってください。

## プロジェクトの形

| 場所 | 中身 |
| --- | --- |
| `data/` | データのファイル（xlsx・csv など）。入力なので、頼まれないかぎり変えない |
| `models/<名前>.metrics.yaml` | 指標と軸。SQL はここ（`model` と指標の `sql`）にだけ書く |
| `dashboards/<名前>.dash.json` | タイルの並び。指標と軸を名前で指す（名前で言えない集計だけ、`query` に Malloy か SQL で書く）。画面の URL は `#/<名前>` |
| `dashboards/<名前>/*.tsx` | 自作タイル。組み込みのタイルで表せないときだけ |
| `api/<名前>.sql` | データベースから読むとき（`read_api('<名前>')`）。接続先は `.env.local` |
| `actions/<名前>.sql` | 画面からデータベースに書くとき（書き戻し）。1 ファイルに 1 文。接続先は `.env.local` の `DEVBI_WRITE_DB`（開発用のデータベースを指す） |
| `.devbi/`・`dist/`・`node_modules/` | 作られるもの。手で書かない |

`.env.development` があるときは、開発サーバーはその接続先を `.env.local` より先に使います。自分の接続先は `.env.development.local` に書きます（git に入れない）。

ファイルの書き方の正本は `node_modules/devbi/docs/reference.md` です（入っている DevBI の版のもの）。ここにないキーや値を推測で使わず、そこで確かめてください。キーの一覧は `.devbi/dash.schema.json` と `.devbi/metrics.schema.json` にもあります（なければ `pnpm gen` で作られます）。

## 手順

### 1. 調べる

- 使うデータのファイルごとに `pnpm inspect -- data/<ファイル>` を実行し、列の名前・型・範囲・空の数・多い値・最初の行を見る。Excel を開かなくても中身が分かります。ほかのシートは `--sheet <シート名>`
- Excel の表の上に表題やメモの行があると、それを見出しとして読み、列の名前が `column2`… になり、どの列も文字（VARCHAR）になります。inspect が ⚠ で示す `--range`（例: `--range A2:K`）で読み直し、指標ファイルの `read_xlsx` にも同じ `range` を書きます
- 型の直し方や絞り込みは、ファイルを書く前に `pnpm inspect -- --sql "SELECT … FROM read_xlsx('data/<ファイル>', sheet = '<シート>')"` で試せます（`models/` に試しのファイルを置かない）。指標ファイルの `model` が返す列は `pnpm inspect -- <指標ファイルの名前>`
- `models/` と `dashboards/` の今のファイルを読む。新しく作るときも書き方の手本にする
- `pnpm check` を実行して、今の状態を知る（もとからあるエラーと、自分が足したエラーを分けるため）

### 2. 方針を決めて伝える

ファイルを書く前に、次を短く伝えます。

- 指標ファイル: 読むデータ（`model`）、`time` にする日付の列、軸、指標（集計の式と表示名）
- ダッシュボード: 誰が何のために見るものか、どのタイルをどこに置くか、`date-range` の最初の期間

データだけでは決められないことは、推測で済ませず、聞くことと置いた想定を並べます。たとえば:

- 何を数えるか（行の数か、伝票の数か）、どの列が金額か
- 合計か平均か、平均の対象（完了したものだけか、すべてか）、空欄の扱い（未回答を除くか）
- どの日付で期間を区切るか（受付日か完了日か）、年度の始まりの月
- 除く値（返品・テストデータなど）
- 誰が、いつ、何を判断するために見るか

どのデータを使うかが分からないなど、答えがないと作れないときは、ファイルを書かずに質問で終えます。想定を置けば作れるときは、その想定で作り、最後の報告で確かめてほしいこととして並べます。

### 3. 書く

下の「書き方の決まり」に従って書きます。

### 4. 確かめる

1. `pnpm check` を実行し、✗（エラー）がなくなるまで直す。⚠（注意）も読み、意図どおりかを確かめる（0 行の結果、確かめられなかったもの）
2. `pnpm check -- --values` で、タイルが画面に出す数字を見る（`date-range` に最初の期間があれば、その期間で流します）。主な数字（kpi など）は、`pnpm inspect -- --sql "…"` でデータから別に数えて、同じになるかを確かめる
3. `.tsx` を書いた・変えたときは `pnpm typecheck` も
4. 終わったら、次を伝える
   - 作った・変えたファイル
   - `pnpm check` の最後の行（「問題はありません」か、残した注意とその理由）
   - 確かめられなかったこと（見た目、最初の期間以外の数字など）
   - `pnpm dev` で開いて見てほしいところ（`http://localhost:5173/#/<ダッシュボードの名前>`）と、そこに出るはずの数字（「2026年10月の問い合わせ件数は 150 件」など、人が知っている数字と比べられるもの）
   - 聞きたいことと、置いた想定

`check` が通っても、数字が業務として正しいかまでは分かりません。

## 書き方の決まり

### 指標ファイル（metrics.yaml）

- 1 行目は `# yaml-language-server: $schema=../.devbi/metrics.schema.json`
- データは `read_xlsx('data/x.xlsx', sheet = 'シート名')`、`read_csv('data/x.csv')` のように `read_` の関数で、プロジェクトからの相対パスで読む。`FROM 'data/x.csv'` はブラウザで読めない
- Excel の表の上に表題などの行があれば、`range = 'A2:K'` のように見出しの行から読む（終わりの行は書かない。最後の行まで読みます）
- 型は `model` で直す（`CAST(列 AS DATE)`、`strptime(列, '%Y/%m/%d')::DATE`、`TRY_CAST(列 AS DOUBLE)`）。`time` の列は日付か日時にする
- 指標と軸の名前は英小文字と `_`（`revenue`、`order_count`）。表示名は `label` に、書式は `format` に（`"¥#,##0"`、`"#,##0"`、`"0.0%"`）
- 指標は `revenue: { sql: SUM(金額), label: 売上, format: "¥#,##0" }` の 1 行で書けるが、式に `,`・`"`・`{ }`・`[ ]` があるとき（`COALESCE(SUM(金額), 0)` など）は、行を分けて書く。行を分けても、式に `: ` か ` #` があるとき、`'` か `"` で始まるときは、式全体を `'…'` で囲む（式の中の `'` は `''` に）

  ```yaml
  measures:
    done_rate:
      sql: COUNT(*) FILTER (WHERE 状態 = '完了') / COUNT(*)
      label: 完了率
      format: "0.0%"
  ```

- SQL（`model` と `sql`）の中の列の名前は、日本語や全角の括弧があってもそのまま書ける。空白（全角も）や半角の記号（`-`・`/` など）があるとき、数字で始まるとき（`1月`）は `"対応 時間"` のように `"` で囲む（`column:` と `time:` に書く列の名前は囲まない）
- 前年比・前年差・累計は SQL で書かず、`{ of: revenue, compare: previous_year, as: ratio }` や `{ of: revenue, running: fiscal_year }` にする（`time` が要る）
- 単価や率は、合計どうしの割り算にする（`avg_price: { sql: revenue / quantity }`）。行ごとの比を `AVG` しない。1 行に 1 つの点数（満足度など）の平均は `AVG(列)` でよい（`AVG` と `COUNT(列)` は空欄を数えない）
- 件数は、数えるものに合わせる（明細の行なら `COUNT(*)`、伝票なら `COUNT(DISTINCT 伝票番号)`）
- 少ないほうが良い指標（クレームの件数、不良の数、対応にかかった時間など）には `better: lower` を書く。kpi の比較の色が逆になる（増えると赤）。その指標の比較（`of`）にも引き継がれる

### ダッシュボード（dash.json）

- 最初のキーは `"$schema": "../.devbi/dash.schema.json"`。`"metrics"` に指標ファイルの名前
- グリッドは 12 列。`x + w` は 12 まで、タイルは重ねない
- 並べ方の目安（上から）: 期間 `date-range`（`w` 12・`h` 1）、数字 `kpi`（`w` 3・`h` 2 を 4 つずつ）、推移とランキング（`bar`・`line` は `w` 8・`h` 4、`barlist` は `w` 4・`h` 4）、表 `table`・`pivot`（`h` 5）、説明の `markdown`（`w` 12・`h` 2）
- 種類の選び方: 1 つの数字は `kpi`、時間の推移は `bar`（比べる系列があれば `line`）、内訳の推移は `area`、順位は `barlist`（`limit` 10 ほど）、2 つの項目の掛け合わせは `pivot`、一覧は `table`（`limit` を付ける）、値で絞る入口は `select`、見る人が明細を自由に並べて集計する場は `explore`（`w` 12・`h` 6。`model` の列をそのまま読み、`query` は `filters`・`limit`・`period` だけ。`options.layout` の列名も `model` の列名。Perspective を読むので重く、1 つのダッシュボードに 1 つまで）
- `date-range` の最初の期間（`options.default`）は、見る人の使い方に合わせる。毎日見るなら `latest_day`・`last_7_days`・`latest_week`、月の会議なら `latest_month`・`previous_month`、四半期なら `latest_quarter`、年度なら `latest_fiscal_year`（`time` に `fiscal_year_start` が要る）。「最新」「直近」は、今日ではなくデータの最終日が基準
- `date-range` の期間は、その `time` の列を持つ指標ファイルのタイルすべてにかかる。「いま対応中のすべて」「全期間の累計」のように期間に関係なく出すタイルは、`query` に `"period": false` を書く（期間だけが外れ、地域のクリックなどほかの選択はかかる）
- 比較の指標（`compare`）は、`time` のあるクエリか、`date-range` のあるダッシュボードで使う（全期間のままだと空になる）。`previous_period` は、月・週・四半期・年の期間なら前の月（週…）の同じ日と、`last_7_days` などなら同じ日数だけ前と比べる。kpi の 2 つ目からの指標は、`as` が `ratio`・`change`・`delta` だと、増えると緑・減ると赤になる（`better: lower` の指標は逆）
- `sort` は配列（`["-revenue"]`。`-` で大きい順）
- 指標と軸の名前で言えない集計（顧客ごとの回数の分布のような 2 段の集計、構成比、順位の中の割合など）は、自作タイルにする前に `query` の `malloy`（Malloy）か `sql`（DuckDB の SQL）で書く。指標ファイルの名前（`sales`）が、その明細の行（期間と選択で絞ったもの）。指標ファイルの指標と軸で言えるものは、名前で書く（`measures`・`dimensions`）。結果の列の名前を指標の名前（`revenue`）か軸の列（`地域`）にすると、その見出しと書式になり、軸の列はクリックでほかのタイルを絞る。`measures`・`sort`・`limit` などとは一緒に書かない（並べ替えと件数はクエリの中に）
- データベースの明細をそのまま一覧で見せるレポート（SSRS のように、値を選んで読む）は、集計しないので指標ファイルを使わない。`api/<名前>.sql` に SELECT と、先頭のコメントに `-- param: from date label=受注日（から） default=month_start` のような行を書き、表（`table`）の `query` を `{ "dataset": "<名前>" }` だけにする。パラメーターの欄は見出しの下に自動で出る。出す列と順・表示名・数の書式・グループ・合計の行は、表の `options`（`columns`・`groupBy`・`totals`）に書く。単価のように足しても意味のない列があるときは、足す列に `"agg": "sum"` を書く。一覧の行をクリックして別の表を絞る（顧客 → その顧客の明細）ときは、明細の SQL に `optional` のパラメーターを足し、一覧の表に `"click": { "params": { "<パラメーター>": "<列>" } }` を書く。セルのクリックで別のダッシュボードをその行の値で開く（SSRS のドリルスルー。受注番号 → 受注明細のレポート）ときは、その列を `{ "field": "<列>", "open": { "dashboard": "<開くダッシュボード>", "params": { "<そのパラメーター>": "<列>" } } }` にする（このダッシュボードの値を渡すなら `{ "param": "<パラメーター>" }`。開いた先は「表示」を待たずに読み、ブラウザの戻るで戻れる）。条件を入れて「表示」を押すまでデータベースを読まない照会画面にする（開いただけで重い SQL を流さない）ときは、dash.json に `"onOpen": "wait"` を書く。結果が数十万行になる表は、表の `options` に `"rows": "server"` を書く（サーバーで絞り込み・並べ替え・合計をして、見えている分だけ読む。SQL に `-- key:` の行が要り、`groupBy` は使えない）。`pnpm check` は、データベースにつながれば結果の列の名前（`options` の列と `-- key:`）を確かめるが、行は読まないので、`pnpm dev` で開いても確かめる（接続先は `.env.local` の `DEVBI_DB`。書き方はリファレンスの「レポート」と「表の options」）
- SSRS のレポート（`.rdl`）を移すときは、SQL やパラメーターを手で書き写さずに `npx devbi-ssrs <ファイルかフォルダ>` で書き出す（`api/<レポート>.<データセット>.sql`・`dashboards/<レポート>.dash.json`・`ssrs/<レポート>.md`）。`ssrs/<レポート>.md` の「手で直すこと」（ストアドプロシージャの中身の SELECT、計算フィールドの列、グラフなど）を片付けて `pnpm check` を通し、済んだらそのメモを消す。直したあとに `--force` で書き出し直さない（直したところが消える）。書き方はリファレンスの「SSRS のレポートを移す」
- 担当者・車・部屋などの予定（だれが・いつ・何を）を日ごとに見せるときは、予定表（`schedule`）にする。`api/<名前>.sql` が 1 行に 1 つの予定を返し（担当者・開始・終了・件名・種類など）、タイルは `"type": "schedule"`、`query` は `{ "dataset": "<名前>" }` だけ、`options` に `lane`（行にする列）・`start`・`end`・`text`・`color`（色分けする種類の列）を書く。何年分もある予定の表は、SQL を期間のパラメーターで絞り（`-- param: from date default=today hidden` と `-- param: until date default=today+7 hidden`、`開始 < :until AND 終了 >= :from`）、`options.period` に `{ "from": "from", "until": "until" }` と書く（‹ › で日を動かすと、タイルがそのパラメーターを書きかえて読み直す）。予定のない人も行に出すときは、人の表から予定の表を `LEFT JOIN` し、期間の条件は `ON` に書く。色は `colors` に 4 色くらいまで（`blue`・`aqua`・`yellow`・`red`、目立たせないものは `gray`）。大きさは `w` 12・`h` 8 ほど。スマホの幅では日ごとの一覧になる。予定表から入力させるときは、`options.add`（空いたマスで足す。`{ "action": "schedule_add", "params": { "staff": "担当者ID", "starts_at": { "day": "09:00" } } }`）と `options.actions`（予定を開いたときの「直す」「消す」。書き方は表の行のボタンと同じ）を書き、SQL に人の ID と版の列も出す（書き方はリファレンスの「予定表」と「予定表から（足す・直す・消す）」）
- 画面から自社のデータベースに書く（書き戻し）SQL は `actions/<名前>.sql` に 1 文だけ書く（INSERT・UPDATE・DELETE、込み入った処理はストアドプロシージャを CALL / EXEC）。SQL のパラメーターはすべて `-- param:` で型を書き（`max=`・`min=` も書ける）、`-- roles:` を必ず書く（だれでもよいときも `-- roles: *`）。UPDATE・DELETE には `WHERE` と `-- expect: 1` を書き、版の列（`AND version = :version`、`version = version + 1`）と `:user.id`（本人の行だけ）で絞る。接続先は `DEVBI_WRITE_DB` で、`DEVBI_DB` は使わない。開発では開発用のデータベースを指す。画面からは、表の行のボタンか入力のタイルで実行し、書いたあとはダッシュボードが読み直す。行のボタンは、データセットの表の `options.actions` に `{ "label": "直す", "action": "<名前>", "params": { "<パラメーター>": "<列>" } }` と書く（`hidden` のパラメーターはその行の列から送り、ほかはその行の値を入れた入力欄で聞く。表の SQL に行の ID と版の列も出し、見せないなら `columns` に書かない。消すものは `"confirm"` と `"kind": "danger"`。チェックした行をまとめて実行するなら `"multiple": true` と `integer[]` のパラメーター）。新しく足すときは入力のタイル（`"type": "form"`、`query` は `{ "action": "<名前>" }` だけ）にする。`pnpm dev` で試すときは、`vite.config.ts` の `devbi({ devUsers })` に `-- roles:` の役割を持つ人を書き、画面の「表示する利用者」で選ぶ（書き方はリファレンスの「データベースに書き込む」と「画面から書き込む」）
- タイルの `id` は英小文字と `-`、`title` は日本語

### 自作タイル（.tsx）

- 組み込みのタイルで表せないときだけ書く
- `export const query = defineQuery({ ... })` でデータを宣言し、`TileProps<RowOf<typeof query>>` を受け取る。`fetch` や SQL で別にデータを読まない
- データセット（`api/<名前>.sql`）を読むときは `defineQuery({ dataset: "<名前>" })`。`pnpm gen` がデータベースに聞いた列の型が `RowOf` に付く（つながらないときは列の名前を決めない行）
- 値は `format(値, 列の名前)` で表示し、クリックでの絞り込みは `select(...)` で

### しないこと

- `data/` のファイルを変える・消す（頼まれたときを除く）
- `.devbi/`・`dist/` を手で書く
- 接続先やパスワードを、git に入るファイルに書く（`.env.local` に書く）
- 頼まれていない指標・軸・ダッシュボードを消す、名前を変える（ほかのダッシュボードや自作タイルが名前で使っている）
- `pnpm check` を通さずに終える
