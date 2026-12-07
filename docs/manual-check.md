# 動作チェックの手順

手元の Mac（または Windows / Linux）で DevBI のランタイムを動かして、画面を触って確かめるための手順です。所要時間は 45 分ほど。

## 1. 準備（最初の一回だけ）

- Node.js 22.16 以上（`node -v` で確認。Vite 8 は 22.12 以上、サンプルの SQLite を読むには 22.16 以上が要ります）
- pnpm 10.28（`pnpm -v` で確認）。入っていなければ、Node 24 までは `corepack enable` で入ります。Node 25 以降は corepack が付いてこないので `npm i -g pnpm@10.28.0` で入れます

```sh
git clone https://github.com/ishibashi0112/devbi.git
cd devbi
git checkout main                            # PR を試すときは、その PR のブランチ
pnpm install
```

## 2. 起動

```sh
pnpm example:dev
```

パッケージをビルドしてから、サンプル（`examples/sales`）の開発サーバーが立ち上がります。ブラウザで <http://localhost:5173> を開きます。止めるときは Ctrl+C。

## このサンプルの中身：ライブラリと自作の分かれ目

画面のほとんどは DevBI（`@devbi/react`）が出しています。サンプルのアプリが書いているのは、設定のファイル 2 つと、自作のタイル 1 つだけです。

| 画面の部分 | 出しているもの | ファイル |
| --- | --- | --- |
| ページの枠（タイトル、絞り込みのチップ、「すべて解除」、12 列のグリッド、ダークモード、スマホで 1 列） | DevBI | — |
| 期間、KPI ×4、月別売上、地域別売上、売上と前年同月、商品分類別の推移、地域 × 四半期、商品分類、商品別、説明の文 | DevBI の組み込みタイル。何をどこに出すかだけを JSON で書く | `dashboards/sales.dash.json` |
| 売上・件数・前年比などの計算の定義 | 利用者が YAML で書く。SQL への変換と集計は DevBI | `models/sales.metrics.yaml` |
| 「明細を自由に集計」のダッシュボードの「明細」（行・列・集計を見る人が選ぶ表とグラフ） | DevBI の組み込みタイル `explore`。中身は [Perspective](https://perspective.finos.org/)（オープンソース、Apache-2.0）で、DevBI は明細の行を期間と選択で絞って渡す | `dashboards/sales-explore.dash.json` |
| 「Malloy と SQL で集計」のダッシュボードの各タイル（指標と軸の名前では言えない集計） | 利用者が Malloy か SQL で書く。[Malloy](https://www.malloydata.dev/)（オープンソース、MIT）から SQL への変換、明細の行を期間と選択で絞ること、列の名前を指標ファイルの名前・書式にそろえること、描画は DevBI | `dashboards/sales-malloy.dash.json` |
| 「受注明細レポート」（SQL の結果をそのまま表に、見出しの下にパラメーターの欄） | 利用者が SQL（`api/order_lines.sql`）と、その先頭の `-- param:` の行を書く。欄、値を変えたときの読み直し、表、URL への値の読み書きは DevBI。集計はしない（DuckDB-wasm を読まない） | `dashboards/sales-report.dash.json` |
| 「上位顧客（自作タイル）」 | **自作**。React で 60 行ほど。データの取得と絞り込みは DevBI が渡す | `dashboards/sales/TopCustomers.tsx` |
| アプリの入口 | `<DevbiApp>` を置くだけ（10 行） | `src/main.tsx`、`src/app.css` |

組み込みタイルの中では、棒・折れ線・面グラフの描画に [Observable Plot](https://observablehq.com/plot/)（オープンソースのグラフライブラリ）を使っています。データの形を整える、軸を「万・億」で表示する、クリックで絞り込む、といった部分は DevBI が書いています。表のタイルは [spreadsheet-grid](https://github.com/ishibashi0112/datasheet-grid)（`@ishibashi0112/spreadsheet-grid`）を読み取り専用で使っています。探索（`explore`）のタイルは [Perspective](https://perspective.finos.org/) をそのまま使っています。KPI、ランキング、ピボット、期間、選択、文章のタイルは、DevBI が React と CSS だけで書いたものです。集計は DuckDB-wasm がブラウザの中で行います。

どのタイルも、同じ `TileProps`（集計済みの行、書式、絞り込みの関数）を受け取る自作タイルに差し替えられます。好きなグラフライブラリで描いてかまいません。

## 3. 画面で確かめること

数字はサンプルデータ（`examples/sales/data/sales.xlsx`、2024年4月〜2026年10月の架空の受注 6,044 行）のものです。

### 開いたとき

| # | やること | こうなれば OK |
| --- | --- | --- |
| 1 | ページを開く | 「売上ダッシュボード」に 13 個のタイルが並び、赤いエラーが出ていない。期間は「2026年度」が選ばれている |
| 2 | 左上の KPI「売上」を見る | 金額の下に「前年」「前年比」が出ている（2026/4/1 からデータの最終日 2026/10/30 までと、1 年前の同じ日付 2025/4/1〜10/30 の比較） |

### 期間

| # | やること | こうなれば OK |
| --- | --- | --- |
| 3 | 期間の「全期間」を押す | すべてのタイルが全期間の数字になる。前年・前年比は「—」になる（比べる期間が決まらないため。仕様どおり） |
| 4 | 「2025年度」を押す | 2025年4月〜2026年3月の数字になる |
| 5 | 日付の欄に開始日と終了日を入れる | その期間で絞られる。終了日の日も含む |

### クリックで絞り込む（クロスフィルタ）

| # | やること | こうなれば OK |
| --- | --- | --- |
| 6 | 「地域別売上」の「関東」を押す | 上に「地域: 関東」のチップが出て、ほかのタイル（KPI・グラフ・表）が関東だけの数字になる。「地域別売上」自身は全地域のまま、関東以外が薄くなる |
| 7 | 「月別売上」の棒を一本押す | その月で絞られる（上のチップにその月の期間が出る）。もう一度押すと外れる |
| 8 | 「商品分類」のチェックを二つ付ける | 二つの分類で絞られる |
| 9 | 「上位顧客」の行を押す | その顧客で絞られる。このタイルは `dashboards/sales/TopCustomers.tsx` に JSX で書いたもの |
| 10 | 「地域 × 四半期」の列の見出し（四半期）を押す | その四半期で絞られる |
| 11 | 「商品別」の表で、列の見出しにマウスを乗せて ⋮ →「昇順で並び替え」。行を押す。セルをドラッグして選び、⌘+C（Windows は Ctrl+C）で Excel に貼る | その列で並べ替わる。行を押すとその商品で絞られ、表のほかの行は薄くなる（もう一度押すと外れる）。Excel には、画面に出ている文字のまま表の形で貼れる |
| 12 | チップの ×、「すべて解除」、タイル右上の「解除」 | 絞り込みが外れて元に戻る |

### 見た目

| # | やること | こうなれば OK |
| --- | --- | --- |
| 13 | ブラウザの幅を狭くする（720px 以下） | タイルが 1 列に並ぶ。横スクロールが出ない |
| 14 | Mac をダークモードにする | 暗い配色になる。「商品別」の表の ⋮ のメニューも、タイルと同じ暗い色で出る |
| 15 | スマホで見る（`pnpm --filter devbi-example-sales dev --host` で起動し、同じ Wi-Fi のスマホから表示された Network の URL を開く） | 1 列で表示され、タップで絞り込める |

### ファイルを直すと

保存するとすぐ画面に反映されます（`examples/sales/` の中のファイル）。試したあとは `git checkout .` で元に戻せます。

| # | やること | こうなれば OK |
| --- | --- | --- |
| 16 | `dashboards/sales.dash.json` の `"title": "月別売上"` を別の言葉にして保存 | タイトルが変わる |
| 17 | 同じファイルで `"monthly"` タイルの `"w": 8` を `10` にして保存 | 画面に「タイル region が monthly と重なっています」と日本語で出る。戻すと直る |
| 18 | `models/sales.metrics.yaml` の `of: revenue` を `of: revenu` にして保存 | 画面に「指標 revenu がありません」とファイル名つきで出る。戻すと直る |
| 19 | `dashboards/sales/TopCustomers.tsx` の `limit: 10` を `5` にして保存 | 上位顧客が 5 社になる |
| 20 | `data/sales.xlsx` を Excel で開き、数字を変えて保存 | ページが読み込み直され、新しい数字になる |

### 配布用のビルド

| # | やること | こうなれば OK |
| --- | --- | --- |
| 21 | `pnpm example:preview` を実行して <http://localhost:4173> を開く | 開発サーバーと同じものが動く。`examples/sales/dist/` をそのまま社内の Web サーバー（IIS など）に置けば、この形で見られる（`index.html` を直接開くのは不可。置き方は [deploying.md](deploying.md)）（ただし「DB から」のダッシュボードは API が要るので、下の 28 の形で動かす） |

### エディタでの補完（VS Code）

`examples/sales` を VS Code で開きます（リポジトリのルートを開いてもよい）。補完に使う `examples/sales/.devbi/` は `pnpm example:dev` を動かすと作られます（開発サーバーなしなら `pnpm gen`）。

表の Ctrl+Space は、VS Code で候補を出すキーです（Windows / Linux）。**Mac では option + esc** を押してください。Mac の control + スペースは、たいてい日本語と英字の切り替えに使われていて、VS Code まで届きません。コマンドパレット（command + shift + P）の「候補をトリガー」（Trigger Suggest）でも同じです。JSON で `"` の中に文字を打つと、キーを押さなくても候補が出ることがあります。

| # | やること | こうなれば OK |
| --- | --- | --- |
| 22 | `dashboards/sales.dash.json` で、どれかのタイルの `"type": "bar"` の `bar` を消して Ctrl+Space | `kpi`、`bar`、`pivot` などの候補が説明つきで出る |
| 23 | 同じファイルの `"measures": ["revenue"]` の中で Ctrl+Space。次に `"revenue"` を `"revenu"` にする | 候補に `revenue`、`orders`、`revenue_yoy` などが出る。`"revenu"` には波線が出る |
| 24 | `"pivot"` タイルの `options` の中で Ctrl+Space | `totals` が候補に出る（`columns` はもう書いてあるので出ない）。`"totals": "no"` にすると波線 |
| 25 | `models/sales.metrics.yaml` の項目にマウスを乗せる。`compare:` の値を消して Ctrl+Space | 項目の説明が出る。`previous_year`、`previous_period` が候補に出る（拡張機能「YAML」を入れたとき。入っていなければ、開くと右下におすすめが出る） |
| 26 | `dashboards/sales/TopCustomers.tsx` の `defineQuery` の `"revenue"` を `"revenu"` にする | 赤い波線と「`"revenue"` ではありませんか」の旨のメッセージが出る。`r.` と打つと `revenue`、`orders`、`customer` などが候補に出る |
| 27 | 開発サーバーを動かしたまま、`sales.metrics.yaml` の `measures:` に `max_price: MAX(単価)` を足して保存 | 23 と 26 の候補に `max_price` が加わる（エディタによっては数秒かかる） |

試したあとは `git checkout .` で元に戻せます。

### データベースから読む（API）

サンプルには、Excel と同じ受注を SQLite（`examples/sales/db/sales.sqlite`）に入れたデータベースがあります。「売上ダッシュボード（DB から）」は、それをサーバーの SQL（`examples/sales/api/orders.sql`）から読みます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 28 | `pnpm example:serve` を実行して <http://localhost:8080> を開き、「売上ダッシュボード（DB から）」を開く。期間の「全期間」を押す | 売上が ¥193,161,410 で、Excel の「売上ダッシュボード」の全期間と同じ。ターミナルに `api/orders.sql: 6,044 行` のような行が出る |
| 29 | ブラウザの開発者ツールの「ネットワーク」で `query` を見る | 送っているのは `{"name":"orders","params":{"from":"2024-04-01"}}` だけで、SQL はブラウザに出てこない。絞り込みをしても `query` は増えない（ブラウザの中で集計し直している） |
| 30 | <http://localhost:8080/api/schema> を開く | `order_lines`・`orders`・`regions`・`sales_daily` の 4 つの説明とパラメーターが JSON で出る。`orders` は `"params": ["from"]` と `"parameters": [{"name": "from", "type": "date", "label": "受注日（から）"}]`、`order_lines` は `"key": ["受注番号", "行番号"]` も持つ（型の書き方は 150〜154） |
| 31 | `pnpm example:dev` で開き、`examples/sales/api/orders.sql` の最後の行の下に `AND c.region = '関東'` を足して保存 | ページが読み込み直され、DB 版のダッシュボードが関東だけの数字になる。消すと元に戻る |
| 32 | 同じファイルの `SELECT` を `DELETE FROM orders` に変えて保存 | タイルに「API の orders を読めません（400）: api/orders.sql: SELECT か WITH で始まる文だけ使えます（DELETE で始まっています）」と出る。戻すと直る |
| 33 | `pnpm example:dev` を動かしたまま <http://localhost:5173/api/orders.sql> と <http://localhost:5173/db/sales.sqlite> を開く | どちらも 403 で、中身は出ない（SQL とデータベースはサーバーだけが使う） |
| 34 | `pnpm example:serve` を動かしたまま、ターミナルで `curl -i -H "Host: example.com" http://localhost:8080/api/schema` | `403` と「この名前 (example.com) では開けません…」が返る。`Host` を付けなければ 200 |

### ほかのアプリの画面に埋め込む

`examples/sales/public/embed-demo.html` は、DevBI の外の「販売管理システム」のつもりのページです。自分の CSS を持ち、そこに `data-devbi="sales-db"` の div と `devbi-embed.js` の script を 1 本ずつ足しただけです。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 35 | `pnpm example:serve` を実行して <http://localhost:8080/embed-demo.html> を開く | 紺色のヘッダーと左のメニューの中に「売上ダッシュボード（DB から）」が出る。ページの見出し「売上の集計」は赤のまま、ダッシュボードの中の見出しやタイルの見出しは DevBI の見た目のまま（ページの CSS が入り込まない） |
| 36 | OS（またはブラウザ）をダークモードにして開き直す | ダッシュボードは明るいまま（`data-devbi-theme="light"`）。同じ状態で <http://localhost:8080/#/sales-db> を開くと、こちらはダークになる |
| 37 | 「レポート」で「売上ダッシュボード」を選ぶ | 同じ場所が Excel 版のダッシュボードに切り替わり、「上位顧客（自作タイル）」も出る（ページの JavaScript が `mount()` を呼んでいる） |
| 38 | 開発者ツールのコンソールで `DevBI.dashboards` と打つ | `sales`、`sales-daily`、`sales-db`、`sales-explore`、`sales-malloy`、`sales-report`、`sales-search`、`受注一覧`、`受注明細` の 9 つが、タイトルつきで出る |
| 39 | 開発者ツールの「ネットワーク」で `devbi-embed.js` を見る | 4KB ほど。残りは `assets/` のファイルを読んでいる（`_` で始まるファイルはない） |
| 40 | ブラウザの窓を 900px くらいまで狭くする | 左のメニューのぶん、ダッシュボードの幅は 720px より狭くなり、タイルが 1 列に並ぶ（窓はスマートフォンより広いまま） |
| 41 | 「地域別売上」の地域を 1 つクリックしてから、コンソールで `DevBI.mount("#report-area", { theme: "dark" })` | ダッシュボードがダークになり、上の絞り込みのチップは残る |
| 42 | コンソールで `DevBI.unmount("#report-area")`、続けて `DevBI.mountAll()` | ダッシュボードが消え、`mountAll()` は `0` を返して空のまま。`DevBI.mount("#report-area")` でまた出る（属性のとおり「売上ダッシュボード（DB から）」で明るい） |

### 毎朝のスナップショット

「売上の日次集計」は、データベースで日・地域・商品分類ごとに集計した SQL（`examples/sales/api/sales_daily.sql`）を、毎朝 6:00 に作ったファイルから読みます。SQL の先頭に `-- snapshot: 06:00` と書いてあるだけで、metrics.yaml は「DB から」と同じ書き方です。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 43 | `pnpm example:serve` を実行する | ターミナルに `スナップショット: sales_daily（06:00）` と `スナップショット sales_daily~9e979dd94c517434.arrows（api/sales_daily.sql）: 4,014 行` が出る。`examples/sales/dist/snapshots/` にそのファイルができる |
| 44 | <http://localhost:8080> の一覧を見る | 「売上の日次集計（毎朝のスナップショット）」の下にだけ「毎日 6:00 の時点のデータ」と出る |
| 45 | それを開き、期間の「全期間」を押す | 売上が ¥193,161,410 で、ほかの 2 つと同じ。見出しの下に「データは 11月8日 8:14 の時点（毎日 6:00 に更新）」のように、ファイルを作った時刻が出る |
| 46 | 開発者ツールの「ネットワーク」で読み込み直す | `query` はなく、`sales_daily~9e979dd94c517434.arrows` を GET で読んでいるだけ（2 回目からは `304`） |
| 47 | <http://localhost:8080/api/schema> を開く | `sales_daily` に `"snapshot": ["06:00"]`、最後の `snapshots` にファイル名と作った時刻（`updatedAt`）が出る |
| 48 | `devbi-serve` を動かしたまま、別のターミナルで `pnpm --filter devbi-example-sales exec devbi-snapshot` | `1 個を …/dist/snapshots に作りました` と出る。ページを読み込み直すと、見出しの時刻がいまの時刻に変わる（IIS などに置くときは、これをタスクスケジューラで毎朝動かす） |
| 49 | `pnpm example:dev` で「売上の日次集計」を開く | 開発サーバーはファイルを作らず、毎回データベースから読む。見出しの時刻は開いた時刻 |

### SQL Server・Oracle・MySQL から読む（Docker があるとき）

サンプルの SQLite と同じ 4 つの表を、Docker で動かしたデータベースに写して、同じ `api/*.sql` で読みます。どのデータベースも、ドライバー（`mssql`、`oracledb`、`mysql2`）はサンプルに入っています。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 50 | `docker run -d --name devbi-mssql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=DevBI_test1 -p 1433:1433 mcr.microsoft.com/mssql/server:2022-latest` を実行し、20 秒ほど待って `pnpm --filter devbi-example-sales copy-db mssql://sa:DevBI_test1@127.0.0.1:1433/master` | `customers 40 行、products 10 行、orders 3029 行、order_lines 6044 行、staff 9 行、schedules 5008 行 を mssql://127.0.0.1:1433/master に写しました` と出る（Apple シリコンの Mac は、Docker Desktop の設定で Rosetta を使う） |
| 51 | `DEVBI_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/master pnpm example:serve` で開き、「売上ダッシュボード（DB から）」で「全期間」を押す | 売上が ¥193,161,410。ターミナルに `api/orders.sql: 6,044 行` が出る。「売上の日次集計」も同じ金額 |
| 52 | MySQL: `docker run -d --name devbi-mysql -e MYSQL_ROOT_PASSWORD=devbi -e MYSQL_DATABASE=devbi -p 3306:3306 mysql:8.4`、`copy-db mysql://root:devbi@127.0.0.1:3306/devbi`、`DEVBI_DB=` をその URL にして 51 と同じ | 同じく ¥193,161,410 |
| 53 | Oracle: `docker run -d --name devbi-oracle -e ORACLE_PASSWORD=devbi -e APP_USER=devbi -e APP_USER_PASSWORD=devbi -p 1521:1521 gvenzl/oracle-free:23-slim-faststart`（`docker logs devbi-oracle` に `DATABASE IS READY TO USE!` が出るまで待つ）、`copy-db oracle://devbi:devbi@127.0.0.1:1521/FREEPDB1`、51 と同じ | 同じく ¥193,161,410 |
| 54 | 51 のまま、`examples/sales/api/orders.sql` の `SELECT` を `DELETE FROM orders` に変えて開き直す | 「SELECT か WITH で始まる文だけ使えます」と出て、表は消えない。戻すと直る |

終わったら `docker rm -f devbi-mssql devbi-mysql devbi-oracle` で消せます。

### ASP.NET（C#）の見本（.NET 10 SDK があるとき）

`devbi-serve` の代わりに、ASP.NET Core のサンプル（`dotnet/samples/DevBI.Sample`）で同じダッシュボードを出します。データベースは 50 の SQL Server です（`copy-db` まで済ませておく）。.NET 10 SDK は <https://dotnet.microsoft.com/download> から入れます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 55 | `pnpm example:build` のあと、`ConnectionStrings__DEVBI_DB="Server=127.0.0.1,1433;Database=master;User Id=sa;Password=DevBI_test1;TrustServerCertificate=true" dotnet run --project dotnet/samples/DevBI.Sample -- --urls http://127.0.0.1:4179`（Windows の PowerShell では `$env:ConnectionStrings__DEVBI_DB="…"` を先に実行） | `Now listening on: http://127.0.0.1:4179` と出る |
| 56 | <http://127.0.0.1:4179/#/sales-db> を開き、「全期間」を押す | 売上が ¥193,161,410。ターミナルに `api/orders.sql: 6,044 行、… ms` が出る |
| 57 | <http://127.0.0.1:4179/api/schema> を開く | `order_lines`・`orders`・`regions`・`sales_daily` が 30 と同じ `parameters` と `key` で並び、`snapshots` は `[]`（C# の見本はスナップショットを作らない）、最後に `"access":1`（行レベル制御を知っているサーバー）。「売上の日次集計」は API から読むので、見出しの下の「…の時点」は出ない |
| 58 | 55 の `ConnectionStrings__DEVBI_DB` を付けずに起動し、56 を開く | タイルに「接続先がありません。DEVBI_DB の接続を DevBIOptions.Connect で返してください」 |
| 59 | `DEVBI_TEST_MSSQL=mssql://sa:DevBI_test1@127.0.0.1:1433/master dotnet test dotnet/DevBI.sln` | `Passed!` と出て、`Failed:` が 0 |

WebForms（.NET Framework）の `DevBIHttpHandler` は、Windows の IIS でだけ動きます。手元のアプリで試すときは、リファレンスの「[WebForms・MVC 5](reference.md#webformsmvc-5net-framework-472-以降)」のとおり `Global.asax` と `web.config` に足し、`dist/` を `~/Scripts/devbi/` に置いて、ページに `<div data-devbi="sales-db" data-devbi-theme="light"></div>` と `devbi-embed.js` の 2 行を足します。56 と同じ金額が出れば動いています。

### Next.js のアプリに置く

同じダッシュボードを、Next.js 16 のアプリ（`examples/nextjs`）の画面に置きます。API は `app/devbi/[...path]/route.ts` が答えます（`devbi-serve` は使わない）。データベースはサンプルの SQLite です。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 60 | `pnpm example:nextjs` | `examples/sales/dist` を `public/devbi` に写し、`next build` のあと `Ready` と出る。初回は `[devbi] スナップショット sales_daily~9e979dd94c517434.arrows（api/sales_daily.sql）: 4,014 行、… ms` も出る |
| 61 | <http://127.0.0.1:3000/> を開き、ダッシュボードの「全期間」を押す | 紺の帯（社内ポータル）の下に赤い見出し「売上」と、「売上ダッシュボード（DB から）」。売上が ¥193,161,410。ダッシュボードの見出しは赤くならない。ターミナルに `[devbi] api/orders.sql: 6,044 行、… ms` |
| 62 | 上の帯の「日次集計（毎朝）」を押す | ページを読み込み直さずに「売上の日次集計」に変わり、見出しの下に「データは …の時点（毎日 6:00 に更新）」。「全期間」で ¥193,161,410。ブラウザの「戻る」で 61 のダッシュボードに戻る |
| 63 | <http://127.0.0.1:3000/devbi/api/schema> を開く | `order_lines`・`orders`・`regions`・`sales_daily` が並び、`snapshots` に `updatedAt`（60 で作った時刻）がある |
| 64 | 60 を止め、`pnpm --filter devbi-example-nextjs dev` で開発サーバーを動かし、61 を開く | 同じ金額が出る（開発サーバーでも route.ts の API が動く） |
| 65 | （SQL Server があるとき）50 の `copy-db` と `pnpm --filter devbi-example-nextjs build` のあと、`DEVBI_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/master DEVBI_SNAPSHOTS=snapshots-mssql pnpm --filter devbi-example-nextjs start` で起動し、61 を開く | 同じ ¥193,161,410。ターミナルに `[devbi] api/orders.sql: 6,044 行` が出て、「mssql が要ります」は出ない |
| 66 | `pnpm e2e:nextjs` | `4 passed` |

### GUI エディタ（開発サーバー）

`pnpm example:dev` で開きます。保存するとサンプルのファイル（`examples/sales/dashboards/`）が書き換わるので、最後の 77 で元に戻します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 67 | <http://localhost:5173/#/sales> を開き、見出しの右の「編集」を押す | 上に「売上ダッシュボード dashboards/sales.dash.json」と、「＋ タイルを追加」「元に戻す」「やり直す」「保存」「閉じる」の帯が出る。タイルは数字やグラフを出したまま。マウスを乗せると青い枠と「monthly · 棒グラフ」のような名札、右上に × が出る |
| 68 | 「地域別売上」をつかんで、左の「月別売上」の上へドラッグ | 動かしている間は行き先に青い点線の枠が出て、「月別売上」が押し下げられる。離すとそこに収まり、「未保存の変更があります」と出る |
| 69 | 「元に戻す」を押し、「月別売上」の右端をつかんで左へドラッグ | 68 の前に戻る。「月別売上」の幅が列の単位で狭くなる（グラフも描き直される） |
| 70 | ⌘S（Windows は Ctrl+S）。ターミナルで `git diff examples/sales/dashboards` | 「保存しました（dashboards/sales.dash.json）」と出る。差分は `"id": "monthly"` の下の `"x": 0, "y": 3, "w": …` の 1 行だけ。ページは読み込み直されない |
| 71 | 「＋ タイルを追加」で「数字（KPI）」を選ぶ | いちばん下に「売上」の KPI が金額つきで出て、そこまでスクロールする |
| 72 | 足したタイルの右上の × を押す。続けて ⌘Z | 消えて、⌘Z で戻る。タイルを押して選び Delete を押しても消える |
| 73 | 「閉じる」 | 「保存していない変更があります」と、「保存して閉じる」「保存せずに閉じる」「編集を続ける」が出る。「保存せずに閉じる」で、70 で保存した形のダッシュボードに戻る |
| 74 | もう一度「編集」を押し、VS Code で `sales.dash.json` の `"title"` を変えて保存 | エディタの見出しがその言葉に変わり、「読み込み直しました」と出る |
| 75 | エディタでタイルを 1 つ動かしてから、VS Code で `"title"` をもう一度変えて保存 | 「dashboards/sales.dash.json が、ほかで書き換えられました」と、「ファイルの内容を読み込む（ここでの変更は捨てる）」「ここでの内容で上書きする」が出る。「保存」を押しても「エディタで開いたあとに書き換えられています」で断られる。「ファイルの内容を読み込む」で VS Code で直した内容になる |
| 76 | 「閉じる」→「＋ 新しいダッシュボード」。ファイル名に `月次` と入れる。次に `monthly`、見出しに「月次の売上」と入れて「作って編集する」。「＋ タイルを追加」で「棒グラフ」を選んで保存し、「閉じる」 | `月次` では「半角の英数字と - _ で書いてください」と出て押せない。作ると空の編集画面（「＋ タイルを追加」から…）になり、棒グラフの月別売上が出る。`examples/sales/dashboards/monthly.dash.json` ができ、閉じると「月次の売上」のダッシュボードが出て、「← 一覧へ」の一覧に 8 つ並ぶ |
| 77 | ターミナルで `git checkout examples/sales/dashboards && rm examples/sales/dashboards/monthly.dash.json` | ページが読み込み直され、一覧が元の 7 つに戻る |
| 78 | `pnpm example:preview` で <http://localhost:4173> を開く | 「編集」も「＋ 新しいダッシュボード」も出ない（ビルドにはエディタが入らない） |

#### 設定欄（プロパティパネル）

続けて `pnpm example:dev` で <http://localhost:5173/#/sales> を開き、「編集」を押します。最後の 87 で元に戻します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 79 | 何も押さずに右の設定欄を見る | 「ダッシュボード」の見出し・説明・指標ファイルが出る。見出しを「売上（会議用）」に変えると、上の帯の見出しもすぐ変わる |
| 80 | 「月別売上」のタイルを押す | 設定欄が「月別売上」になり、種類「棒グラフ」、指標は「売上」にチェック、期間の単位は「月」 |
| 81 | 種類を「折れ線グラフ」、指標の「受注件数」にもチェック、期間の単位を「四半期」 | 変えるたびにタイルがすぐ変わる（折れ線、受注件数の線が増える、四半期ごと）。ほかのタイルは読み込み直さない |
| 82 | 見出しの欄の最後に「（税込）」と打ち、「元に戻す」を 1 回 | 打っている間タイルの見出しも変わる。「元に戻す」1 回で「月別売上」に戻る（1 文字ずつではない） |
| 83 | 「地域別売上」を押し、「＋ 絞り込みを追加」で「商品分類」→「保守」にチェック | 商品分類の値（保守・工具・部品・消耗品）がデータから出る。チェックすると地域別の金額が保守だけの数字になる |
| 84 | 「＋ 並び順を追加」で「地域」、向きを「大きい順」、件数に 3 | ランキングが 3 件（関東、近畿、北海道・東北）になる。地域の名前の文字の大きい順 |
| 85 | 「地域 × 四半期」を押し、表示の「合計の行と列」を「いいえ」。次に一番上の期間のタイルを押し、「最初の期間」を「前の年度」 | 合計の行と列が消える。期間のタイルが前の年度を選んだ状態になり、ほかのタイルもその期間になる |
| 86 | ⌘S。ターミナルで `git diff examples/sales/dashboards` | 変えたキーだけが差分に出る（`"title"`、`"type"`、`"query"`、`"options"` の行）。足したキーは手で書くときと同じ場所（例: `query` の `"filters"` は `"dimensions"` の後） |
| 87 | ターミナルで `git checkout examples/sales/dashboards` | ページが読み込み直され、元のダッシュボードに戻る |

#### コードにする

続けて `pnpm example:dev` で <http://localhost:5173/#/sales> を開き、「編集」を押します。最後の 92 で元に戻します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 88 | 「地域 × 四半期」を押し、設定欄のいちばん下の「コードにする…」を押す | 「dashboards/sales/ に .tsx ファイルを書き出し、このタイルはそのファイルで描くようにして、ダッシュボードを保存します」と、「書き出す」「やめる」が出る |
| 89 | 「書き出す」 | ページの上のほう（帯の下）に「dashboards/sales/RegionQuarter.tsx に書き出して、保存しました」と出る。タイルは同じ表のままで、名札が「region-quarter · ./sales/RegionQuarter.tsx」になる。設定欄は見出しと名前だけになる。ページは読み込み直されない |
| 90 | ターミナルで `git diff examples/sales/dashboards` と `cat examples/sales/dashboards/sales/RegionQuarter.tsx` | dash.json は「地域 × 四半期」の `"type"`・`"query"`・`"options"` の行が消え、`"component": "./sales/RegionQuarter.tsx"` が入っただけ。.tsx には `export const query = defineQuery({ measures: ["revenue"], dimensions: ["region"], time: "quarter" })`、`const options = { columns: "受注日" }`、自分で描くときの例（コメント）がある |
| 91 | 「閉じる」。VS Code で RegionQuarter.tsx を開き、例の 7 行（`//   return (` から `//   );` まで）の先頭の `//` を外し、いちばん下の `return <Builtin … />;` の行を消して保存 | ページが読み込み直され、「地域 × 四半期」が「2026年Q2 ¥8,530,630」のような箇条書きになる。ほかのタイルで地域を選ぶと、箇条書きも絞られる |
| 92 | ターミナルで `git checkout examples/sales/dashboards && rm examples/sales/dashboards/sales/RegionQuarter.tsx` | ページが読み込み直され、元の表に戻る |

### 雛形（create-devbi）と npm に出す前の確かめ

npm にある版ではなく、いまのコードを npm に出す形に固めたもの（tarball）で確かめます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 93 | `pnpm build && node packages/create-devbi/bin/create-devbi.js ~/devbi-try` | 「/Users/〜/devbi-try に DevBI のプロジェクトを作りました（git init 済み）。」と、`cd`・`npm install`・`npm run dev` が出る。`ls -a ~/devbi-try` で `.gitignore`、`README.md`、`dashboards/`、`models/`、`data/sales.xlsx`、`src/`、`vite.config.ts` があり、`package.json` の `devbi` などは `^` + いまの版（`packages/create-devbi/package.json` の版。その版を npm に出す前は、ここで `npm install` はできません。確かめたら `rm -rf ~/devbi-try`） |
| 94 | もう一度 93 と同じコマンド | 「/Users/〜/devbi-try は空ではありません」と出て、何も書かない |
| 95 | `pnpm check:packed`（Mac・Linux。5 分ほど。初回は React や Vite を npm から取ってきます） | npm で入れたものと pnpm で入れたもの、それぞれで型チェック・ビルドが通り、「1 passed」が 2 回出る。最後に、作ったプロジェクトの場所（`…/app-npm`、`…/app-pnpm`）が出る |
| 96 | 95 で出た `app-npm` のフォルダで `npm run dev`、<http://localhost:5173> を開く | 売上ダッシュボードが出る（確かめのため「上位顧客」の自作タイルは外してあり、「地域 × 四半期」は「コードにする」で書き出したあとの形）。「編集」で GUI エディタが開く |

### ファイル出力（Excel・PDF）

`pnpm example:dev`（または `pnpm example:serve`）で開いた売上ダッシュボードで確かめます。見出しの右の「ファイル出力」のメニューから選びます。メニューそのものと CSV は、下の「[ファイル出力の CSV](#ファイル出力の-csv)」（193〜198）で確かめます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 97 | 「地域別売上」の「関東」を押してから、見出しの右の「ファイル出力」→「Excel（.xlsx）」を押す | `売上ダッシュボード_20261108-1023.xlsx` のような名前でダウンロードされる。Excel で開くと、最初のシート「概要」に、タイトル・書き出した日時・「絞り込み　受注日: 2026/4/1〜2026/10/30、地域: 関東」と、タイルの一覧がある。一覧のタイルの名前を押すと、そのシートに移る |
| 98 | Excel で「月別売上」「上位顧客（自作タイル）」「地域 × 四半期」「商品別」のシートを見る | 2 行目にそのタイルの絞り込み（「地域: 関東」）。表の見出しは下にスクロールしても残り、フィルタのボタンが付いている。売上は「¥2,622,450」、前年比は「129.8%」のように画面と同じ表示で、セルを選ぶと数式バーには数値（2622450、1.2975…）。月は「2026年4月」と出て、セルの中身は日付（2026/4/1）。「地域 × 四半期」は画面と同じ形のクロス集計で、合計の行と列がある |
| 99 | 「ファイル出力」→「印刷・PDF」を押す | ブラウザの印刷の画面が開き、プレビューは横向きでダッシュボードだけ（「ファイル出力」などのボタン、チップの × はない。見出しの右に「2026/11/8 10:23 の表示」）。タイルがページの境目で切れていない。送り先を「PDF に保存」にして保存すると、`売上ダッシュボード_20261108.pdf` ができる |
| 100 | Mac をダークモードにして、もう一度「印刷・PDF」 | 画面は暗いまま、印刷のプレビューは白地の明るい色 |
| 101 | 埋め込みの見本（上の 35）で「印刷・PDF」を押す | 紺色のヘッダーや左のメニューは入らず、ダッシュボードだけが印刷のプレビューに出る |
| 102 | ブラウザの幅を狭くして（タイルが 1 列になるまで）「印刷・PDF」 | 1 列のままで、どのタイルもページの境目で切れない（高いタイルは 1 ページに 1 つ） |

### ファイルを確かめる（devbi-check・devbi-inspect）と AI 向けの手順

ブラウザを開かずに、ターミナルで確かめます。`pnpm build` のあと、`examples/sales` のフォルダで動かします（`cd examples/sales`）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 103 | `pnpm check` | 指標ファイル 3 つの行数（`models/sales.metrics.yaml: 6,044 行、指標 7・軸 4` など）と、ダッシュボードごとのタイルの行数が出て、最後に「問題はありません」。ダッシュボードの行には「date-range の最初の期間: 受注日 2026年度（2026-04-01〜2026-10-30）」（画面を開いたときと同じ期間で流す）。2 秒ほど |
| 104 | `models/sales.metrics.yaml` の `SUM(数量)` を `SUM(数)` にして、もう一度 `pnpm check` | `✗ models/sales.metrics.yaml: 指標 quantity: Binder Error: Referenced column "数" not found …` と、次の行に `Candidate bindings: "数量", …`。売上ダッシュボードの `kpi-qty`（数量）と `products`（商品別）のタイルは「quantity のエラーのため確かめていません」。最後に「エラー 1 件、注意 0 件」で、`echo $?` は 1 |
| 105 | 104 を戻し、`dashboards/sales.dash.json` の `"measures": ["orders"]` を `["orderz"]` にして `pnpm check` | `✗ dashboards/sales.dash.json: タイル kpi-orders（受注件数）: 指標 orderz は sales にありません（sales の指標: revenue・orders・…）` |
| 106 | `pnpm inspect -- data/sales.xlsx` | `data/sales.xlsx（シート「明細」の A1:I6045）: 6,044 行、9 列` と、列ごとの型・範囲・種類の数。`地域` には「多い値: 関東 (2,322)、近畿 (1,325)、…」。2 行目に「シート: 明細・メモ」。最後に「最初の 10 行」の表（`受注日 \| 受注番号 \| …` の見出しと 10 行） |
| 107 | `pnpm inspect -- sales_daily` | 指標ファイル `sales_daily` の `model` の結果（受注日・地域・商品分類・金額・数量・明細数の 6 列、4,014 行）。サンプルの SQLite から読む |
| 108 | `pnpm inspect -- data/sales.xlsx --range C1:D --rows 2` | `（シート「明細」の C1:D6045）: 6,044 行、2 列` で、列は `顧客` と `地域` だけ。最初の行は 2 行 |
| 109 | `pnpm inspect -- --sql "SELECT 地域, SUM(金額) AS 売上 FROM read_xlsx('data/sales.xlsx', sheet = '明細') GROUP BY 1 ORDER BY 2 DESC"` | `SQL: 6 行、2 列` と、「最初の 6 行」に `関東 \| 72393280`、`近畿 \| 42290840`、…（地域ごとの売上の合計、大きい順）。`FROM 'data/sales.csv'` のように `read_` の関数を使わないと、「データのファイルは read_csv('data/…') のように read_ の関数で読んでください」 |
| 110 | `pnpm check -- --values 2` | タイルごとに、画面と同じ書式の最初の 2 行。`kpi-revenue: 売上 ¥48,052,590、売上 前年 ¥48,138,860、売上 前年比 99.8%` は、`pnpm dev` で売上ダッシュボードを開いたとき（2026年度）の「売上」のタイルと同じ数字 |
| 111 | `examples/sales` を Claude Code（か、AGENTS.md を読むほかの AI）で開き、「data/sales.xlsx から、商品分類ごとの売上と数量を見るダッシュボードを作って」と頼む | AI が `pnpm inspect` でデータを見て、作る指標とタイルを先に示す（売上の列や件数の数え方を聞いてくることもある）。ファイルを書いたあと `pnpm check` を流し、最後に作ったファイル、check の結果、開く URL（`http://localhost:5173/#/…`）と、そこに出るはずの数字を伝える。開くとダッシュボードが出て、その数字と同じ |

試したあとは `git checkout .` で元に戻せます。

### 期間の名前、前の期間との比較、期間で絞らないタイル

`pnpm example:dev` で売上ダッシュボードを開いて確かめます。ファイルを変えたものは、試したあと `git checkout .` で戻せます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 112 | 期間のボタンの横の「ほかの期間」を開く | 「2026/10/30」「直近7日」「直近30日」「2026/10/26週」「2026年9月」「2026年Q4」「2026年Q3」が並ぶ（データの最終日 2026/10/30 が基準） |
| 113 | 「ほかの期間」で「直近7日」を選ぶ。次に「全期間」を押す | 一覧が青くなり、ボタンはどれも押されていない。上のチップは「受注日: 2026/10/24〜2026/10/30」。「全期間」を押すと、一覧は「ほかの期間」に戻る |
| 114 | `models/sales.metrics.yaml` の `measures` に `revenue_pp: { of: revenue, compare: previous_period, as: value }` を足し、`dashboards/sales.dash.json` の `kpi-revenue` の `measures` の最後に `"revenue_pp"` を足す。期間の「2026年10月」を押し、次に「ほかの期間」で「2026年Q4」を選ぶ | 2026年10月: 売上 ¥5,689,340、「売上 前期間」は 9/1〜9/30 の ¥5,591,360。2026年Q4（10/1〜10/30）: 「売上 前期間」は前の四半期の同じ日 7/1〜7/30 の ¥7,575,910（30 日前の 9 月ではない） |
| 115 | `models/sales.metrics.yaml` の `revenue` に `better: lower` を足す（`{ sql: SUM(金額), label: 売上, format: "¥#,##0", better: lower }`）。「2026年度」を押す | 「売上 前年比 99.8%」（減った）が、赤から緑になる。`better` を消すと赤に戻る |
| 116 | `dashboards/sales.dash.json` の `kpi-orders` の `query` を `{ "measures": ["orders"], "period": false }` にする | 「受注件数」は、どの期間を選んでも全期間の 3,029。「地域別売上」の「関東」を押すと 1,153（期間以外の選択はかかる）。`examples/sales` で `pnpm check -- --values 1` を流しても `kpi-orders: 受注件数 3,029` |
| 117 | 116 を戻し、`pnpm example:dev` の GUI エディタ（上の「GUI エディタ」と同じく開く）で「受注件数」のタイルを選び、設定欄の「期間で絞るか」を「絞らない（いつも全期間）」にして保存 | タイルが 3,029 になり、dash.json のそのタイルの `query` に `"period": false` が入る（ほかの行は変わらない）。「絞る」に戻すとキーが消える |

### 明細を自由に集計（探索タイル・Perspective）

`pnpm example:dev` で <http://localhost:5173/#/sales-explore>（一覧の「明細を自由に集計」）を開きます。期間は「2026年度」から始まります。ファイルを変えたものは、試したあと `git checkout .` で戻せます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 118 | 開く | 右の「明細」に表が出て、いちばん上の合計の行が 金額 48,052,590・数量 15,335・受注番号 767（異なり数）、その下に商品分類ごと（保守・工具・消耗品・部品）。金額に「.00」は付かない。右に設定の欄（行・列・並べ替え・絞り込み・値・すべての列）が日本語で出る。合計は「地域別売上」の 6 地域の合計と同じ |
| 119 | 「地域別売上」の「関東」を押す。もう一度押す | 明細の合計が 18,599,290・6,167・292 になる（関東だけ）。もう一度押すと 118 に戻る |
| 120 | 設定の欄の「行」の「商品分類」を外し、「すべての列」の「顧客」を「行」へドラッグ。次に期間の「2025年度」を押す | 顧客ごとの行になる。期間を変えても顧客ごとのまま（並べ方は残る。ページを開き直すと商品分類ごとに戻る） |
| 121 | 設定の欄のいちばん上の「表」を押し、「縦棒」を選ぶ | 顧客ごとの縦棒のグラフになる |
| 122 | OS（またはブラウザ）をダークモードにする | Perspective の表と設定の欄も暗い色になる |
| 123 | 期間を「2026年度」に戻し、「ファイル出力」→「Excel（.xlsx）」 | シートは「概要」「地域別売上」「明細」。「明細」は 3 行目に「明細の行です。…」、5 行目から 受注日・受注番号・顧客・地域・商品分類・商品・数量・単価・金額 の 1,532 行（関東を選んでいれば 595 行）。日付は日付、金額は数値で、金額の合計は 118 の合計と同じ |
| 124 | 「ファイル出力」→「印刷・PDF」 | 印刷の画面の「明細」のタイルに、いまの並べ方の表（合計の行と、行ごとの数字）が出る。グラフにしているときも表で、「グラフは印刷では表で出します」と書いてある |
| 125 | `examples/sales` で `pnpm check -- --values 1` | `dashboards/sales-explore.dash.json` の行に `explore 1,532 行:` と、最初の行「受注日 2026-10-30、受注番号 J13027、…、金額 67,300」 |
| 126 | `dashboards/sales-explore.dash.json` の explore の `"query": {}` を `"query": { "limit": 1000 }` にして保存 | タイルの上に「新しいほうから 1,000 行だけを集計しています。期間で絞るか、query の limit を大きくしてください」と出て、合計が小さくなる。`pnpm check` でも「明細が 1,000 行を超えるため…」の注意が出る |
| 127 | 126 を戻し、売上ダッシュボードで「編集」→「商品別」のタイルを押し、種類を「探索（自由に集計）」 | タイルに Perspective の表が出る。データの欄は「指標ファイル」「期間で絞るか」「絞り込み」「件数」だけ（指標・軸・期間の単位・並び順は出ない）。表示に「最初の並べ方」の欄が出る |
| 128 | 「最初の並べ方」に `{ group_by: 地域 }` と入れて欄を出る。次に `{ "group_by": ["地域"], "columns": ["金額"] }` にして欄を出る。保存して `git diff examples/sales/dashboards` | 1 つ目は「JSON として読めません（…）」と出て、タイルもファイルも変わらない。2 つ目でタイルが地域ごとの金額になる。差分は「商品別」の `"type": "explore"` と `"options": { "layout": … }` で、`query` は消える（明細のタイルが使わない指標・軸・件数だったため）。`git checkout examples/sales/dashboards` で戻す |
| 129 | 127 と同じく「商品別」を「探索（自由に集計）」にして、「最初の並べ方」を `{ "plugin": "Bar" }` にして欄を出る。次に `{ "group_by": ["地"] }`、最後に `{ "group_by": ["地域"], "columns": ["金額"] }` にして、そのつど欄を出る | 1 つ目はタイルに「options.layout の plugin "Bar" はありません（Datagrid、X Bar、…のどれかにしてください）」、2 つ目は「options.layout の並べ方を使えません（Unknown column "地" …）」と出る（どちらもタイルが「読み込み中」のまま止まらない）。3 つ目でエラーが消え、地域ごとの金額になる |

### Malloy と SQL で書いたタイル

`pnpm example:dev` で「Malloy と SQL で集計」（`#/sales-malloy`）を開いて確かめます。ファイルを変えたものは、試したあと `git checkout .` で戻せます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 130 | 開く（期間は 2026年度） | 「地域別売上」（Malloy）は 関東 ¥18,599,290 から 6 地域で、売上ダッシュボードの「地域別売上」と同じ。「商品分類ごとの売上と構成比（SQL）」は 工具 ¥15,440,040・32.1、保守 ¥15,370,350・32、部品 ¥12,781,900・26.6、消耗品 ¥4,460,300・9.3。「受注の回数ごとの顧客数」は横軸が受注の回数（3〜39）の縦棒。「月別売上（大口の受注だけ）」は 2026年4月〜10月の折れ線 |
| 131 | 「地域別売上」の「関東」を押す | 上に「地域: 関東」が出て、ほかの 3 つのタイルが関東だけになる（SQL の表の売上の合計が ¥18,599,290） |
| 132 | 「すべて解除」を押し、「月別売上（大口の受注だけ）」の月の点を押す | 上に「受注日: 2025年6月」のような月のチップが出て、ほかのタイルがその月だけになる |
| 133 | 「受注の回数ごとの顧客数」の棒を押す | 何も絞られない（受注回数は指標ファイルの軸ではないため） |
| 134 | `pnpm check -- --values 1` | `dashboards/sales-malloy.dash.json` の行に `region 6 行: 地域 関東、売上 ¥18,599,290`、`share 4 行: 商品分類 工具、売上 ¥15,440,040、構成比（%） 32.1` など |
| 135 | 売上ダッシュボードで「編集」→「地域別売上」を押し、「書き方」を「Malloy で書く」 | 欄に `run: sales -> { group_by: 顧客 … aggregate: 件数 is count() }` が入り、タイルが顧客ごとの件数になる。指標・軸の欄は消える |
| 136 | Malloy の欄を `run: sales -> {`・`  group_by: 地`・`}` の 3 行にして欄を出る。次に `run: sales -> { group_by: 地域; aggregate: revenue is 金額.sum() }` にして ⌘Enter | 1 つ目はタイルに「Malloy: '地' is not defined（2 行目）」。2 つ目で関東 ¥18,599,290 からの地域別売上に戻る（`revenue` の名前なので ¥ の書式） |
| 137 | 「書き方」を「SQL で書く」、次に「指標と軸を選ぶ」。保存して `git diff examples/sales/dashboards` | SQL では `SELECT 顧客, COUNT(*) AS 件数 …` が入り、タイルが顧客ごとの件数になる。戻すと指標「売上」・軸「顧客」がチェックされた状態になり、差分は `"dimensions": ["customer"]` だけ。`git checkout examples/sales/dashboards` で戻す |

### ライブデモ（OSS の npm と GitHub）

`examples/oss` は、作者の npm パッケージの日ごとのダウンロード数と、GitHub のリポジトリのいまのスター・フォーク・issue の数のダッシュボードです（スターが付いた日は、GitHub がサインインした人にしか出さないので取りません）。公開するデモは GitHub Actions（`.github/workflows/pages.yml`）が毎朝本物の数字を取ってビルドし、ドキュメントのサイトの `/demo/` に置きます。手元では、作りものの数字（`pnpm --filter devbi-example-oss fixture`）で確かめます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 138 | `pnpm --filter devbi-example-oss fixture` のあと `pnpm demo:dev` で <http://localhost:5173> を開く | 一覧を通らずに「OSS の npm と GitHub」が開く（ダッシュボードが 1 つだけのため）。期間は「直近30日」（2026/10/10〜2026/11/8）。「ダウンロード」12,451（前期間増減率 7.7%、1 日あたり 415）、「ダウンロードの累計（全期間）」61,199、「いまのスター」49 |
| 139 | 「パッケージ別」の「example-cli」を押す | 上に「パッケージ: example-cli」が出て、日ごとの折れ線、「パッケージ別の累計（全期間）」、「リポジトリ別（Malloy）」が example-cli だけになる（example/cli 1,353）。「いまのスター」と「リポジトリ（いまの数字）」は変わらない（パッケージの軸がないため） |
| 140 | 「すべて解除」を押し、「リポジトリ別（Malloy）」の「example/grid」の行を押す | 上に「リポジトリ: example/grid」が出て、「いまのスター」が 42、「リポジトリ（いまの数字）」が example/grid の 1 行になる |
| 141 | 「曜日ごとの 1 日あたり（SQL）」を見る | 月〜日の 7 本の棒で、土・日が低い |
| 142 | ネットワークのある所で `pnpm demo:fetch` のあと `pnpm --filter devbi-example-oss check` | 作者のパッケージごとのダウンロード数とリポジトリのスターが出て、最後に「data/ に書きました」。check は「問題はありません」 |
| 143 | GitHub のリポジトリの Settings → Pages で Source を「GitHub Actions」にし、Actions の「Pages」を「Run workflow」で動かす | <https://ishibashi0112.github.io/devbi/demo/> にデモ、<https://ishibashi0112.github.io/devbi/> にドキュメントのサイトが出る。前のデモのアドレス（<https://ishibashi0112.github.io/devbi/#/oss>）はデモに移る。Pages が有効でないあいだは、Pages のワークフローは公開せずに「GitHub Pages が有効ではないため…」とだけ出す。GitHub は、60 日コミットのないリポジトリの毎朝の実行を止める。止まったら Actions の「Pages」で「Enable workflow」を押す |

### ドキュメントのサイト

README.md と docs/*.md（`handoff.md` を除く）を、VitePress（`docs/.vitepress/`）で 1 つのサイトにします。ページはこれらのファイルそのもので、サイトのためにほかに書くのはトップページ（`docs/index.md`）だけです。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 144 | `pnpm docs:dev` で <http://localhost:5173/devbi/> を開く | トップに「開発者が自社アプリ・社内システムに組み込む、コードで管理する BI」と 6 つの特長、「はじめる」のコマンド、「向いているとき」「DevBI がしないこと」。上の左にロゴと検索、右に「はじめる」「リファレンス」「社内に公開する」「開発」「ライブデモ」と、外観の切り替え・GitHub・npm |
| 145 | 上の「リファレンス」を押し、左の「リファレンス」の下の「dash.json」を押す | その見出しまで動き、左の「dash.json」と、右の「このページの内容」の「dash.json」が強調される。本文の最初の目次の「自作タイル（JSX）」を押すと、その見出しに動き、左の「自作タイル（JSX）」が強調される |
| 146 | 「リファレンス」の最初の段落の「README」と「manual-check.md」、「社内に公開する」の「GitHub Pages」の節の「pages.yml」を押す | README と manual-check.md は、サイトの中の「リポジトリと開発」「動作チェックの手順」が開く。pages.yml はサイトのページではないので、GitHub のそのファイルが別のタブで開く |
| 147 | 上の検索（Ctrl+K、Mac は ⌘K）に「スナップショット」、次に「埋め込む」と入れる | どちらもリファレンス・社内に公開する・動作チェックの手順の見出しが出て、押すとその見出しに動く（日本語の単語で引ける） |
| 148 | 「ライブデモ」を押す | `pnpm docs:dev` では 404（デモはサイトに入っていないため）。公開したサイトではデモが開く（143） |
| 149 | `pnpm docs:build` | 「build complete」で `docs/.vitepress/dist/` にできる。ページ・ファイル・見出し（`#…`）へのリンクが切れていると、どのファイルのどのリンクかを出して止まる |

### SQL のパラメーターの型と複数の値

`examples/sales/api/order_lines.sql` は、先頭の `-- param:` の行でパラメーターの型を決めています（受注日の「から」「まで」は日付、地域は複数の文字。書き方は[リファレンス](reference.md#パラメーターの型---param)）。サーバーは、型に合わない値を SQL に渡す前に断ります。下の curl は、どれも `pnpm example:serve` を動かしたまま、次のコマンドの `-d '…'` の中身を表のとおりに変えて実行します。

```sh
curl -s -X POST -H "Content-Type: application/json" -d '{"name":"order_lines","params":{"from":"2024-04-01","to":null,"regions":["関東","近畿"],"customer":null}}' http://localhost:8080/api/query -o /dev/null -w "%{http_code} %header{x-devbi-rows}\n"
```

| # | すること | 期待する結果 |
| --- | --- | --- |
| 150 | 上のコマンドをそのまま実行し、次に `"regions":["関東","近畿"]` を `"regions":"関東"` にする | `200 3647`（関東と近畿の 2024/4/1 からの明細）、次は `200 2322`（配列でない 1 つの値は、1 つだけの一覧として読む） |
| 151 | `"from":"2024-04-01"` を `"from":"2024/04/01"` に、次に `"to":null` を `"to":"2024-04-31"` にする（`-o /dev/null` を外すと文も出る） | どちらも `400`。文は「api/order_lines.sql: パラメーター from には日付（'2024-04-01' の形の文字）を渡してください（"2024/04/01" が来ました）」と、`to` の同じ文（4 月 31 日はない日） |
| 152 | `"regions":[]` にする | `400` で「パラメーター regions に 1 つ以上の値を渡してください」 |
| 153 | `params` の中に `"user.region":"関東"` を足す | `400` で「パラメーター user.region は渡せません（user. で始まる名前は、ログインした人の値のために取ってあります）」（ブラウザから、ログインした人の値を装えない） |
| 154 | `order_lines.sql` の `-- param: to date` を `-- param: to day` に変えて保存し、<http://localhost:8080/api/schema> を開く。150 のコマンドも実行する | `order_lines` は `error` だけになり「api/order_lines.sql（4 行目）: 型 day は使えません。text・integer・number・date・datetime・boolean のどれかを書いてください（複数の値は text[] のように）」。curl も `400`。`date` に戻すと直る |

ASP.NET（C#）の見本（55）でも、アドレスを `http://127.0.0.1:4179/api/query` にして 150〜153 が同じ結果になります。Next.js の見本（61）では `http://127.0.0.1:3000/devbi/api/query` です。SQL Server・Oracle・MySQL（50〜53）でも同じ行数です。

### レポート（パラメーターの欄と SQL の結果の表）

「受注明細レポート」（`examples/sales/dashboards/sales-report.dash.json`）は、上に `api/customer_totals.sql`（顧客別）、下に `api/order_lines.sql`（受注明細）の結果をそのまま表に出します。見出しの下の欄は、SQL の `-- param:` の行から作られます（書き方は[リファレンス](reference.md#レポートパラメーターの欄とsql-の結果の表)）。`pnpm example:serve` を動かして、<http://localhost:8080/#/sales-report> を開きます。行数は、ターミナルの `api/order_lines.sql: … 行` の行で見ます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 155 | 開く | 見出しの下に「受注日（から）」（今年度の始まり。2027 年 3 月までは 2026/04/01）、「受注日（まで）」（空）、「地域」（「すべて（6）」）、「顧客」（「（指定なし）」）の 4 つの欄。下の表は 2026/4/1 からの明細で、`1,532 行` |
| 156 | 開発者ツールの「ネットワーク」を見る | 地域の候補は `snapshots/regions.arrows`（毎朝のスナップショット。175）。`query` は 3 つ: `customers`（顧客の候補。地域の 6 つ）、`customer_totals` と `order_lines`（`{"from":"2026-04-01","to":null,"regions":[…6 つ],"customer":null}`）。`duckdb` や `.wasm` のファイルは読んでいない |
| 157 | 「地域」を押し、「すべて外す」を押して「関東」にチェックし、欄の外を押す | 欄が「関東」になり、表を読み直す（`595 行`）。アドレスが `#/sales-report?regions=…`（関東）になる |
| 158 | 「受注日（から）」を 2024/04/01、「受注日（まで）」を 2024/04/30 にし、「地域」で「近畿」にもチェックする | `95 行`。アドレスは `from=2024-04-01&to=2024-04-30&regions=近畿&regions=関東`。このアドレスを新しいタブで開くと、同じ値の欄と表で開く |
| 159 | 「ファイル出力」→「Excel（.xlsx）」を押す | 「受注明細」のシートの 2 行目が「パラメーター: 受注日（から） 2024-04-01、受注日（まで） 2024-04-30、地域 近畿・関東、顧客 （指定なし）」（「顧客別」のシートは顧客なし）。「概要」のシートにも同じ値の行。受注日の列は Excel の日付で、いちばん下に太字の「合計」の行 |
| 160 | 「更新」を押す | 同じ値でもう一度読む（ターミナルに `95 行` がもう 1 行）。「地域」を一度「関東」だけにしてから戻したときは、読み直さない（覚えている） |
| 161 | 「受注日（から）」を消して、欄の外を押す | 表に「受注日（から）を入れてください」と出て、`query` は増えない。日付を入れると戻る |
| 162 | アドレスの `from=2024-04-01` を `from=2024/04/01` にして開き直す | 「受注日（から）」は今年度の始まりで開く。コンソールに「アドレスのパラメーター from の値 "2024/04/01" は日付（2024-04-01 の形）ではないので使いません」 |
| 163 | 埋め込みのページ <http://localhost:8080/embed-demo.html> のコンソールで `DevBI.mount("#report-area", { dashboard: "sales-report", params: { from: "2024-04-01", regions: ["九州・沖縄"] } })` | 受注明細レポートに替わり、地域が「九州・沖縄」、表はその地域だけ。ページのアドレスは変わらない |
| 164 | `pnpm example:dev` で <http://localhost:5173/#/sales-report> を開き、`dashboards/sales-report.dash.json` の `"fiscalYearStart": 4,` の下に `"apply": "button",` を足して保存 | 欄の右に「表示」のボタン。値を変えても表は変わらず、「表示」を押すと読み直す。戻す |
| 165 | 同じく、`api/order_lines.sql` の `label=受注日（から）` を `label=開始日` に変えて保存 | ページが読み込み直され、欄の名前が「開始日」になる。戻す |
| 166 | `pnpm example:check` | `dashboards/sales-report.dash.json: タイル 3（クエリを実行 0）` と、`customers: データセット customer_totals（api/customer_totals.sql）を読むタイル。列 6 個の名前はデータベースに聞いて確かめました。行はデータベースから読むため数えていません`、`lines` の同じ行（列 10 個）。最後は「問題はありません」 |

#### 開いたときは読まない（`"onOpen": "wait"`）

「受注明細の検索」（`examples/sales/dashboards/sales-search.dash.json`）は、上と同じ `api/order_lines.sql` を、条件を入れて「表示」を押すまで読まない形で出します（社内の照会画面の形。[リファレンス](reference.md#パラメーターの欄)）。`pnpm example:serve` で <http://localhost:8080/#/sales-search> を開きます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 239 | 開き、開発者ツールの「ネットワーク」を見る | 欄が 4 つと「表示」のボタン（押せる）。表は「条件を入れて「表示」を押してください」。見出しの「更新」は押せない。`query` は顧客の候補（`customers`）だけで、`order_lines` を読む要求（`query`・`rows`）はない |
| 240 | 「受注日（から）」を 2024/04/01、「地域」を「関東」だけにする | まだ読まない（表はそのまま、`order_lines` の要求はない） |
| 241 | 「表示」を押す | `order_lines` の `rows` を 1 回（最初の 100 行と件数。この表はサーバーで絞る表）と `aggregate` を 1 回読み、2024/4/1 からの関東の明細が出る。「表示」は押せなくなり、「更新」が押せる |
| 242 | 「受注日（まで）」を 2024/04/30 にし、「表示」を押す。そのあとページを読み込み直す | 「表示」を押したときだけ読み直す。読み込み直すと、欄はアドレスの値（から 2024/04/01、まで 2024/04/30、関東）のまま、表はまた「条件を入れて「表示」を押してください」で、押すと読む |

#### サーバーで絞る表の口（api/rows・api/values・api/aggregate）

大きな結果を、データベースで絞り込み・並べ替えて、見えている範囲だけ読む口です（[リファレンス](reference.md#api-の形)）。`pnpm example:serve` を動かしたまま、別のターミナルで試します。先に、送るパラメーターを変数に入れておきます。

```sh
P='"name":"order_lines","params":{"from":"2024-04-01","to":null,"regions":["関東","近畿","中部","九州・沖縄","中国・四国","北海道・東北"],"customer":null}'
post() { local what=$1 body=$2; shift 2; curl -s -D - -X POST -H "Content-Type: application/json" -d "{$P,$body}" "$@" "http://localhost:8080/api/$what"; echo; }
```

| # | すること | 期待する結果 |
| --- | --- | --- |
| 243 | `post rows '"start":0,"end":100,"count":true' \| grep -i x-devbi` | `X-DevBI-Rows: 100` と `X-DevBI-Total-Rows: 6044`。`pnpm example:serve` のターミナルに `api/order_lines.sql 0–100: 100 行（全部で 6,044 行）、… ms` |
| 244 | `post rows '"start":0,"end":3,"count":true,"columnFilters":{"地域":{"kind":"textSet","set":{"mode":"include","values":["関東"]}},"商品":{"kind":"textSet","condition":{"mode":"contains","value":"グリス"}}}' \| grep -i x-devbi` | `X-DevBI-Rows: 3` と `X-DevBI-Total-Rows: 237`（関東のグリスの明細） |
| 245 | `post values '"column":"地域"'`、続けて `post values '"column":"商品","search":"ベア"'` | 最後の行が `{"values":["中国・四国","中部","九州・沖縄","北海道・東北","近畿","関東"],"truncated":false}`（並びは DB の照合順序）と `{"values":["ベアリング A","ベアリング B"],"truncated":false}` |
| 246 | `post aggregate '"columnFilters":{"地域":{"kind":"textSet","set":{"values":["関東"]}}},"aggs":{"金額":["sum","max"],"数量":["sum"]}'` | 最後の行が `{"金額":{"sum":72393280,"max":118260},"数量":{"sum":22946}}` |
| 247 | `post query '"columnFilters":{"地域":{"kind":"textSet","set":{"values":["関東"]}}},"sort":[{"columnKey":"金額","direction":"desc"}]' -o /dev/null \| grep -i x-devbi-rows` | `X-DevBI-Rows: 2322`（関東の明細を全部。Excel への書き出しに使う形）。ターミナルに `api/order_lines.sql query: 2,322 行（表の絞り込み付き）、… ms` |
| 248 | `post rows '"start":0,"end":10,"columnFilters":{"金額":{"kind":"numberSet","condition":{"mode":"comparison","operator":">","value":"1; DROP TABLE orders"}}}'` | `400` と `{"error":"api/order_lines.sql: 列 金額 の条件: \"1; DROP TABLE orders\" は数ではありません"}`。値は SQL に入らない |
| 249 | `post rows '"start":0,"end":10,"columnFilters":{"受注日":{"kind":"dateSet","condition":{"mode":"preset","preset":"today"}}}'`、`post rows '"start":0,"end":1001'`、`post rows '"start":0,"end":10,"sort":[{"columnKey":"顧客名","direction":"asc"}]'` | どれも `400`。「今日・今月などは、ブラウザで日付の範囲にしてから送ってください」、「一度に読めるのは 1,000 行までです（end - start）」、「並べ替えの列 "顧客名" は結果の列にありません（列: 受注日, 受注番号, …）」 |
| 250 | `curl -s -X POST -H "Content-Type: application/json" -d '{"name":"regions","start":0,"end":10}' http://localhost:8080/api/rows` | `{"error":"api/regions.sql: サーバーで絞る表には -- key: の行が要ります（どの行も同じ順に並べるため）"}` |

C# の見本（[55](#aspnetcの見本net-10-sdk-があるとき) の 4179）でも同じ答えになるかを、`post` の行き先を変えて確かめます。

```sh
post() { local what=$1 body=$2; shift 2; curl -s -D - -X POST -H "Content-Type: application/json" -d "{$P,$body}" "$@" "http://127.0.0.1:4179/api/$what"; echo; }
```

| # | すること | 期待する結果 |
| --- | --- | --- |
| 251 | 243 から 250 を、もう一度送る（250 の URL も `http://127.0.0.1:4179/api/rows` にする） | ヘッダーの行数、JSON（245 の並びも）、`400` のメッセージが 243–250 と同じ。55 のターミナルに `api/order_lines.sql 0–100: 100 行（全部で 6,044 行）、… ms` など、`devbi-serve` と同じ形のログ |
| 252 | `DEVBI_TEST_MSSQL=mssql://sa:DevBI_test1@127.0.0.1:1433/master dotnet test dotnet/DevBI.sln --filter "FullyQualifiedName~ServerSideTests"` | `Passed!` と `Failed: 0, Passed: 4`（要求をやめると SQL Server でも SQL が止まる。同じ人の 4 つめは待ってから `503` で、ほかの人は待たない。答えのヘッダーと JSON。BIGINT のいちばん小さい値や同じ名前の列など、変わった要求とデータ）。テストは表を作り直すので、あとで 56 を見るときは `copy-db` をもう一度 |
| 253 | `mkdir -p /tmp/devbi-cs/dist /tmp/devbi-cs/api` のあと、55 のコマンドの前に `DevBI__Example=/tmp/devbi-cs` を足し、`--urls http://127.0.0.1:4180` で 2 つめを動かす。別のターミナルで `DEVBI_TEST_CSHARP=http://127.0.0.1:4180 DEVBI_TEST_CSHARP_DIR=/tmp/devbi-cs pnpm --filter @devbi/server exec vitest run test/csharp.test.ts` | `Tests  11 passed`（`devbi-serve` と同じ例を C# の見本に流す）。4180 のターミナルに `api/ss_slow.sql 0–100: 止めました（見る人が要求を取り消しました）、… ms` |

#### サーバーで絞る表（`"rows": "server"`）

「受注明細の検索」の表は `"rows": "server"` です（[リファレンス](reference.md#サーバーで絞る表rows-server)）。<http://localhost:8080/#/sales-search?from=2024-04-01> を開き、「表示」を押してから、開発者ツールの「ネットワーク」を見ながら試します（全期間の 6 地域で 6,044 行）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 254 | 「表示」を押したあとの要求を見る | `rows`（`"start":0,"end":100,"count":true`）と `aggregate` が 1 回ずつで、`query` の `order_lines` はない。いちばん下の合計の行は「59,421 ¥193,161,410」、金額に横棒 |
| 255 | 表のスクロールバーをいちばん下まで動かし、上に戻す | 一番下の行（6,044 行目）まで行き、そのあたりの `rows` だけを読む（`count` なし）。読む間は灰色の行。上に戻ると、読んだ行はそのまま |
| 256 | 検索欄に「グリス」 | `rows`（`"globalText":"グリス"` と `count`）と `aggregate` を読み直し、商品がグリスの行だけ、合計の行もその合計 |
| 257 | 「地域」の見出しの ⋮ →「フィルター…」 | 値の一覧を `values` で読む（`"column":"地域"` と検索欄の「グリス」）。「（すべて選択）」を外して「関東」だけにすると、関東のグリスの明細（237 行）だけ。検索欄の下に「地域」の札 |
| 258 | 「金額」の見出しの ⋮ →「降順で並び替え」 | `rows` に `"sort":[{"columnKey":"金額","direction":"desc"}]` が付き、金額の大きい順。件数は数え直さない（`count` なし） |
| 259 | ファイル出力 →「Excel（.xlsx）」 | `query` に絞り込みと並べ替えを付けて 1 回読む。「受注明細」のシートは 237 行が金額の大きい順で、3 行目に「表の検索・列のフィルターで絞った行です」、最後に合計の行 |
| 260 | 「受注日（まで）」を 2024/04/30 にして「表示」 | 先頭から読み直し（`rows` の `count` と `aggregate`）、地域の絞り込み・検索欄・並べ替えはそのまま |
| 261 | 開発者ツールのネットワークを「オフライン」にして、検索欄を「ウエス」に変える。オンラインに戻して「再試行」 | 表の上に「サーバーにつながりません（Failed to fetch）。…」、下に「行の取得に失敗しました（1 ブロック）」と「再試行」。押すと読めて、メッセージも消える |
| 262 | `dashboards/sales-search.dash.json` の `"rows": "server"` を消して開き直し、「表示」 | `rows` ではなく `query` で全部の行を 1 回読む（ブラウザで持つ表）。戻す |

#### 表の options（列・グループ・合計・クリック）

<http://localhost:8080/#/sales-report?from=2024-04-01> を開きます（全期間。「顧客別」は 40 顧客、「受注明細」は 6,044 行）。表の書き方は[リファレンス](reference.md#表の-options)にあります。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 167 | 「顧客別」の表を見る | 列は「地域・顧客・受注数・数量・金額」（`顧客ID` は隠してある）。地域ごとのグループの行（「▾ 九州・沖縄 (3件)」で ¥19,293,490 など）があり、▾ で閉じられる。金額に横棒。いちばん下に「合計 3,029 59,421 ¥193,161,410」 |
| 168 | 「青葉工業」の行をクリック | その行に色が付き、欄の「顧客」が「青葉工業」、アドレスに `customer=5`。下の「受注明細」は青葉工業だけ（`276 行`）で、合計の行は「2,673 ¥10,012,620」。「顧客別」は読み直さない |
| 169 | もう一度「青葉工業」の行をクリック | 色が消え、「顧客」が「（指定なし）」、アドレスから `customer` が消え、明細は全員に戻る（覚えているので読み直さない）。欄の「顧客」で選んでも同じように絞れる |
| 170 | 「受注明細」を横にスクロールする | 受注日の列は左に残る。合計の行は「数量」と「金額」だけ（「単価」は足さない: `agg` を書いた列だけ） |
| 171 | アドレスを `#/sales-report?from=2024-04-01&to=2024-04-30` にして、「受注明細」の検索欄に `グリス` と打つ | 商品がグリスの行だけ（`172 行` → 23 行）。合計の行もその行の合計。データベースへは行かない（ターミナルの行数は増えない） |
| 172 | 「地域」の見出しにマウスを置いて ⋮ →「フィルター…」→「（すべて選択）」を外して「関東」にチェック →「閉じる」 | 関東のグリスだけ 8 行、合計は「100 ¥86,800」。検索欄の下に絞り込みの札（× で外れる） |
| 173 | そのまま「ファイル出力」→「Excel（.xlsx）」を押す | 「受注明細」のシートの 3 行目が「表の検索・列のフィルターで絞った行です」、その下に画面と同じ 8 行と「合計 … 100 … 86800」。「顧客別」のシートは「地域」の列が先頭で、`顧客ID` の列はない |
| 174 | 「受注日」の ⋮ →「フィルター…」 | 値の一覧が「2024 年」の下に月と日。「4 月」→「1 日」だけにすると、2024/4/1 の 7 行（日付は 1 日もずれない）。「範囲」でも絞れる |
| 175 | 「顧客別」の ⋮ →「列の表示」 | 右に「フィルター・列・並び替え」のパネル。「列」に、隠した「顧客ID」（チェックなし）と「地域（グループ化中）」。顧客ID にチェックすると出る。そのあとパラメーターを変えても、列の並び・固定・表示はそのまま。「受注日（まで）」を「受注日（から）」より前にして行が 0 件（「行がありません」）になってから戻しても、そのまま |
| 176 | `pnpm example:serve` のターミナルと <http://localhost:8080/api/schema> を見る | 起動したときに「スナップショット: sales_daily（06:00）、regions（06:00）」。`snapshots` に `regions`（`"dashboards":["sales-report"]`。受注明細レポートの地域の候補）。`order_lines` と `customer_totals` は既定値に `fiscal_year_start` と `all` があるので作らない |
| 177 | `examples/sales/dashboards/` に `try.dash.json` を `{"title": "地域の一覧", "tiles": [{"id": "r", "x": 0, "y": 0, "w": 6, "h": 4, "type": "table", "title": "地域", "query": {"dataset": "regions"}}]}` で置き、`pnpm example:serve` で開き直す | 一覧の「地域の一覧」に「毎日 6:00 の時点のデータ」。開くと、表の見出しの右に「11月23日 6:00 の時点」のような時刻（マウスを置くと説明）。「更新」を押すと時刻が消え、データベースから読む。確かめたら `try.dash.json` を消す |
| 178 | `dashboards/sales-report.dash.json` の明細の `"agg": "sum"` を `"agg": "median"` にして `pnpm example:check` | `タイル lines: options.columns[7].agg は sum・avg・min・max・count のどれかです` のエラー。画面の表にも同じ文が出る。戻す |
| 179 | `pnpm example:dev` で <http://localhost:5173/#/sales-report> を開き、「編集」で「顧客別」の表を選ぶ | 設定欄の「表示」に「列」「グループ」「合計の行」「検索欄」「行のクリック」。「売上ダッシュボード」の表（指標ファイルの表）を選んだときは、これらは出ない |
| 180 | 続けて「グループ」を `{}` にして欄の外を押し、次に `["地域", "顧客"]` にして欄の外を押す | `{}` では欄の下に「[ ] で囲んだ JSON の配列にしてください」と出て、表は変わらない。`["地域", "顧客"]` では、地域の中に顧客のグループ。保存せずに閉じる |

#### 列を聞く（devbi-check・pnpm gen・api/describe）

データセットの結果の列を、行を読まずにデータベースに聞きます（[リファレンス](reference.md#データセットの行の型)）。サンプルの接続先は `examples/sales/.env` の SQLite です。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 181 | `dashboards/sales-report.dash.json` の顧客別（`customers`）の `options.columns` の `"顧客",` を `"顧客名",` にして `pnpm example:check` | `✗ dashboards/sales-report.dash.json: タイル customers（顧客別（…））: options.columns の「顧客名」は結果の列にありません（列: 顧客ID、地域、顧客、受注数、数量、金額）`。戻す |
| 182 | `api/order_lines.sql` の `-- key: 受注番号, 行番号` を `-- key: 受注番号, 行` にして `pnpm example:check` | `✗ api/order_lines.sql: -- key: の 行 は結果の列にありません（列: 受注日、受注番号、行番号、…）` が 1 回だけ。戻す |
| 183 | `DEVBI_DB=postgres://devbi@127.0.0.1:1/x pnpm example:check`（つながらない接続先） | レポートのタイルの行が「データベースにつながらないため、列の名前は確かめていません。」で、列の名前のエラーや注意は出ない（DB 版の指標ファイルの `read_api` は、いつもどおりエラー） |
| 184 | `pnpm gen` のあと `examples/sales/.devbi/env.d.ts` を開く | `interface DatasetRegistry` に `"order_lines"` の `params: "from" \| "to" \| "regions" \| "customer";` と `row: {` の下に `"受注番号": string \| null;`、`"数量": number \| null;` など。計算した列（`"金額"`）と SQLite の `DATE` の列（`"受注日"`）は `import("devbi").Scalar`。`.devbi/columns.json`（git に入っているもの）は変わらない（`git status` に出ない） |
| 185 | `DEVBI_DB=postgres://devbi@127.0.0.1:1/x pnpm --filter devbi-example-sales gen` | 「データセットの列を聞けませんでした（行の型は前に聞いたまま。…）」と、6 つのデータセットごとに `api/orders.sql: connect ECONNREFUSED 127.0.0.1:1` のような理由。終了コードは 0 で、`env.d.ts` の `row` は 184 のまま |
| 186 | `pnpm example:dev` を動かしたまま、`api/regions.sql` の `SELECT DISTINCT region AS 地域` を `SELECT DISTINCT region AS 地域, 1 AS one` にして保存 | 1〜2 秒で `.devbi/env.d.ts` の `"regions"` の `row` に `"one": import("devbi").Scalar;` が加わる。戻すと消える |
| 187 | 開発サーバーを動かしたまま、`curl -s -X POST -H "Content-Type: application/json" -d '{"name":"order_lines"}' http://localhost:5173/api/describe` | `{"name":"order_lines","columns":[{"name":"受注日","type":"date","dbType":"DATE"},…]}`（10 列）。`pnpm example:serve` の `http://localhost:8080/api/describe` には同じものを送っても `405`（開発サーバーだけ） |

#### GUI エディタでデータセットの列を選ぶ

GUI エディタの設定欄で、データセットの表の列を、データベースが答えた列から選びます（[リファレンス](reference.md#設定欄プロパティパネル)）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 188 | `pnpm example:dev` で <http://localhost:5173/#/sales-report> を開き、「編集」で「顧客別」の表を選ぶ | 設定欄の「データ」に「データの元」（データセット（api/ の SQL））、「データセット」（customer_totals）、「パラメーター: 受注日（から）、受注日（まで）、地域」。その下の「列」に、顧客ID（`INTEGER`、「隠す」）・顧客・受注数・数量・金額のチェックと、チェックのない「地域」（「グループ」）。数秒たっても「データベースに列を聞いています…」のままにならない |
| 189 | 続けて「受注数」のチェックを外し、「金額」の ⋯ で「列の見出し」を「売上」にし、「売上」の ↑ を押す | 表の列が「地域・顧客・売上・数量」の順になり、すぐ表に出る。「地域」の ⋯ には「この列の値で行をまとめる（グループ）」だけがあり、外すと地域のまとまりが消える。⌘Z で 1 つずつ戻る。保存せずに閉じる |
| 190 | 「顧客別」を選び、「データセット」を `regions` にする。次に「データの元」を「指標ファイル（集計する）」にする | `regions` では「列」が「地域」だけになり、表も地域の列だけ（「グループ」「行のクリック」は消える）。指標ファイルにすると、データの欄が「書き方」「指標」「軸」になり、表は指標の表になる。保存せずに閉じる |
| 191 | `DEVBI_DB=postgres://devbi@127.0.0.1:1/x pnpm --filter devbi-example-sales dev`（つながらない接続先）で開き、188 と同じく「顧客別」を選ぶ | 「列」に「列を聞けませんでした（api/customer_totals.sql: connect ECONNREFUSED 127.0.0.1:1）」と「もう一度」。dash.json に書いてある列（顧客ID・顧客・受注数・数量・金額）とグループの地域だけが、型なしで並ぶ。チェックや ⋯ はそのまま使える |
| 192 | <http://localhost:5173/#/sales> で「編集」、「商品別」の表を選び、「データの元」を「データセット（api/ の SQL）」にする | データセットは customer_totals になり、表がすぐ顧客ID・地域・顧客・受注数・数量・金額の列になる（受注日と地域のパラメーターは既定値。「パラメーター from の欄がありません」は出ない）。保存せずに閉じる |

#### SSRS のレポートを移す（devbi-ssrs）

`examples/sales/ssrs/受注一覧.rdl` は、SSRS 2012 の形式のレポート定義です（受注の表を地域でまとめ、合計の行、受注番号のクリックで別のレポート、グラフ、計算フィールドの列）。`受注明細.rdl` は、その受注番号のクリックで開くレポート（ドリルスルーの先）です。書き方は[リファレンス](reference.md#ssrs-のレポートを移すdevbi-ssrs)にあります。先に `pnpm install`（新しいコマンド `devbi-ssrs` をつなぐ）と `pnpm build` をして、`examples/sales` で試します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 263 | `mkdir -p /tmp/ssrs-try && pnpm exec devbi-ssrs ssrs/ --connection 販売DB= --dir /tmp/ssrs-try` | 「受注一覧: 4 個のファイル。手で直すこと 2 件（ssrs/受注一覧.md）」と 4 つのファイル、「受注明細: 3 個のファイル。手で直すこと 0 件（ssrs/受注明細.md）」と 3 つのファイル、「DEVBI_DB: データソース 販売DB（サーバー dbserver、データベース Sales、種類 SQL）」。`diff /tmp/ssrs-try/api/受注一覧.受注.sql api/受注一覧.受注.sql` などで、サンプルにあるものと同じ |
| 264 | 263 と同じコマンドをもう一度 | 「次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:」とファイルの一覧で終わる（`echo $?` が 1）。`/tmp/ssrs-try` は変わらない |
| 265 | `--connection 販売DB=` を外し、`--force` を付けてもう一度 | `api/受注一覧.受注.sql` の 2 行目が `-- connection: Sales`。最後に「DEVBI_DB_SALES: データソース 販売DB（…）」と「1 つのデータベースだけなら、--connection <データソースの名前>= で DEVBI_DB にできます」 |
| 266 | `ssrs/受注一覧.md` を開く | 書き出したファイル、接続、パラメーターの表（開始日・終了日・地域の型・表示名・既定値・候補）と、「手で直すこと」2 件: グラフ「地域別の金額」、計算フィールド「税込金額」。「移し方のメモ」に、受注番号の列をクリックでダッシュボード 受注明細 を開く形（open）にしたこと |
| 267 | `pnpm example:serve` で <http://localhost:8080/#/受注一覧> を開く | 欄が「受注日（から）」2025/04/01・「受注日（まで）」今日・「地域」すべて（6）と「表示」のボタン。表は地域でまとまり（▾ 北海道・東北 (341件) など）、列は「受注日・受注番号・顧客名・商品・数量・単価・金額」、数量は 3 桁区切り、単価と金額は ¥。いちばん下に合計の行（数量と金額だけ） |
| 268 | 「受注日（まで）」を 2026/10/30 にして「表示」 | 合計の行が「37,266 ¥120,950,040」。アドレスに `終了日=2026-10-30`（日本語の名前のまま） |
| 269 | 自社の `.rdl` があれば、`pnpm exec devbi-ssrs <その .rdl> --dir /tmp/ssrs-mine --dry-run` | 何も書かずに、できるファイルと「手で直すこと」の数、要る接続（サーバーとデータベースの名前）を出す。ファイルは PC の外に出ない。出力にはサーバーの名前が入るので、外に貼るときは消す |
| 270 | 263 のコマンドに `--dry-run` を付けてもう一度 | 7 つのファイルの後ろに「（もうあります: 書くには --force）」。何も書かない（`echo $?` が 0） |
| 271 | `mkdir -p /tmp/ssrs-one && pnpm exec devbi-ssrs ssrs/受注一覧.rdl --connection 販売DB= --dir /tmp/ssrs-one` で、受注一覧だけを空のフォルダに書き出す | 「手で直すこと 3 件」。`/tmp/ssrs-one/ssrs/受注一覧.md` の「手で直すこと」に「表 受注の表 の「受注番号」の列: クリックでレポート 受注明細 を開きます。そのレポートも devbi-ssrs で移してください（dashboards/受注明細.dash.json）」 |
| 272 | 268 の受注一覧で、受注番号の列を見る | 受注番号だけが下線の付いた色の文字（リンク）。1 つをクリックすると、アドレスが `#/受注明細?受注番号=J…` になり、「受注明細」の欄に同じ受注番号が入って、「表示」を押さずに明細の表（行・受注日・顧客名・商品分類・商品・数量・単価・金額と合計の行）が出る |
| 273 | ブラウザの「戻る」 | 受注一覧に戻り、アドレスは `終了日=2026-10-30` のまま、合計の行も「37,266 ¥120,950,040」のまま。「進む」で受注明細にまた移る |
| 274 | 受注一覧で、受注番号のセルを Shift を押しながらクリックしてから Enter | Shift のクリックではセルを選ぶだけで移らない。Enter で受注明細を開く |
| 275 | <http://localhost:8080/#/sales-report> の「顧客別」の表で、受注数（下線の付いた数）をクリックする | 「受注明細の検索」に移り、欄の「顧客」にその顧客、受注日と地域は受注明細レポートと同じ値が入って、「表示」を押さずに明細が出る（受注明細の検索はふだん「表示」を待つ）。行のほかのセルのクリックは、今までどおり欄の「顧客」に入れるだけ |
| 276 | 275 で移ったアドレスをコピーし、新しいタブに貼って開く。もとのタブは読み込み直す | どちらも「表示」を待つ（表に「条件を入れて「表示」を押してください」）。リンクを人に送って開いたときと同じ |
| 277 | `dashboards/受注一覧.dash.json` の `"dashboard": "受注明細"` を `"受注明細2"` に変えて保存し、`pnpm check`。ブラウザの受注一覧も開き直す | ⚠「options.columns の「受注番号」の open: ダッシュボード 受注明細2 がありません（dashboards/受注明細2.dash.json）。作るまで、この列のセルはリンクになりません」。ブラウザでは表は出て、受注番号はリンクにならない（コンソールに同じ注意） |
| 278 | 277 を戻し、`"params": { "受注番号": "受注番号" }` を `{ "番号": "受注番号" }` に変えて `pnpm check` と開き直し | ✗「… open: ダッシュボード 受注明細 にパラメーター 番号 がありません（あるのは 受注番号）」。ブラウザでも表の代わりに同じ文が出る。戻す |
| 279 | 社内の SSRS があれば: レポートサーバーのデータベースに、読むだけのユーザーを作る（[リファレンス](reference.md#レポートサーバーからまとめて取り出すdevbi-ssrs-pull)の `GRANT SELECT`）。`examples/sales/.env.local` に `DEVBI_SSRS_DB=mssql://devbi_ssrs:<パスワード>@<サーバー>/ReportServer` を書き、`pnpm exec devbi-ssrs-pull --out /tmp/ssrs-pull` | 「ReportServer のレポート N 個」、実行ログの期間（「… から。サーバーは 60 日分を残す」）と「人が開いたもの・購読だけで動いたもの・どちらもないもの」の数、購読の数と配信、「手で直すこと（目安）」の件数ごとのレポートの数。`/tmp/ssrs-pull` に、サーバーのフォルダのとおりに `.rdl` が並ぶ。サーバーのレポートは何も変わらない |
| 280 | `/tmp/ssrs-pull/inventory.csv` を Excel で開く | 文字化けせずに開き、1 行に 1 つのレポート。「人が開いた回数」で並べ替えると、よく使われているものが上に来る（レポート マネージャーの「実行ログ」などで見た感じと合う。ページ送りや書き出しは数えない）。リンク レポートには元のレポート（元のレポートのメモに「リンク レポート N 個からも開かれています」）、サブレポートには「… の中にサブレポートとして出ます」、購読のあるものには「メール」など |
| 281 | 279 のコマンドをもう一度。そのあと `--force` を付けてもう一度 | 1 回目は「次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:」に `inventory.csv` も並ぶ（`echo $?` が 1）。`--force` では書き直す |
| 282 | `pnpm exec devbi-ssrs /tmp/ssrs-pull/<よく使われているフォルダ> --dir /tmp/ssrs-mine --dry-run` | そのフォルダのレポートを、まとめて書き出せる（ファイルと手で直すことの数。開く先のレポートを一緒に書き出さないと、ドリルスルーの分だけ `inventory.csv` の数より多い） |
| 283 | SQL Server 認証のユーザーを作れないとき: URL を `mssql://<Windows のユーザー名>:<パスワード>@<サーバー>/ReportServer?domain=<ドメイン>&encrypt=true` にして 279 | Windows のアカウントでつながり、同じ結果になる（古いサーバーで `encrypt=true` がつながらなければ、それを外して試し、そう記録する） |

### 予定表（schedule）

`pnpm example:serve` で、見本の「担当者の予定」（`dashboards/schedule.dash.json`、`api/schedules.sql`）を開きます。営業とサービスの 9 人の、2026 年 10 月から 2027 年 12 月までの訪問・作業・社内・出張・休みの予定です（データは作りもの）。書き方は[リファレンス](reference.md#予定表schedule)にあります。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 284 | <http://localhost:8080/#/schedule?from=2026-12-07&until=2026-12-14> を開く | 見出し「担当者の予定」、欄は「課」だけ（期間の欄は出ない）。予定表の上に ‹ 今日 › と「2026年12月7日（月）〜13日（日）」、「1週」が押された形、色の見本「休み・作業・社内・訪問」。行は 佐藤 健 から 小林 誠 までの 9 人（小林 誠 の行は空）。佐藤 健 の 12/7 は「9:00–10:00 週次会議」（黄色）、伊藤 翔太 の 12/7 は「9:00–12:00 南海製作所 点検」「13:30–17:00 三河物産 納品」の順。土曜は青、日曜は赤の日付 |
| 285 | 「›」を押し、「‹」で戻る | 「2026年12月14日（月）〜20日（日）」になり、アドレスが `from=2026-12-14&until=2026-12-21`。戻るとすぐに 12/7 の週が出る（読んだ結果を覚えている） |
| 286 | 「2週」を押し、アドレスをコピーして、新しいタブに貼って開く | 同じ 14 日が開く（アドレスに `from` と `until` の 2 つがそろっている）。「今日」を押すと、アドレスから `from` と `until` が消える（今日からの 1 週は書かない） |
| 287 | <http://localhost:8080/#/schedule?from=2026-12-14&until=2026-12-07> を開く | 予定表の代わりに「期間の最後の日（2026-12-06）が最初の日（2026-12-14）より前です。「今日」で今日からの期間にします」と「今日」のボタン。押すと今日からの 1 週が出る |
| 288 | 「月」を押し、横にスクロールする。そのあと「›」 | 「2026年12月」の 31 日が並び、横にスクロールしても担当者の列と日付の行は残る。「›」で「2027年1月」、小林 誠 の行に 1/4 から予定が入る |
| 289 | <http://localhost:8080/#/schedule?from=2026-12-01&until=2026-12-08> を開く | 伊藤 翔太 の 12/1 は「9:00〜12/3 17:00 青葉物産 設置作業」、12/2 と 12/3 は「〜12/3 17:00 青葉物産 設置作業」（続いている形）。休み（灰色）の予定は時刻なし |
| 290 | 「今日」、「1週」 | 「今日」で今日を含む期間、「1週」で今日からの 7 日。今日の日付の列に色が付く（PC の日付） |
| 291 | 予定を 1 つクリックし、Esc。次に Tab で別の予定に動き、Enter、「閉じる」 | 予定の中身（担当者・種類・行き先・開始・終了・顧客・メモ・課。空の値は「—」）が画面の真ん中に出る。Tab を押しても中身の外には出ない。Esc で閉じて、クリックした予定に戻る。キーボードでも開ける。中身の外側をクリックしても閉じる |
| 292 | 「課」を「サービス」にする | 行が サービスの 5 人（伊藤 翔太 … 小林 誠）だけになる。期間はそのまま |
| 293 | 「ファイル出力」→「Excel（.xlsx）」 | 「予定表」のシートに、今の期間の行が SQL の結果のまま（担当者・課・予定ID・種類・行き先・開始・終了・顧客・メモ）並び、2 行目に「パラメーター: 期間（から） 2026-12-…、期間（の次の日） …、課 …」 |
| 294 | 「ファイル出力」→「印刷・PDF」 | 予定表が印刷され、‹ 今日 ›・1週 2週 月 のボタンは出ない |
| 295 | OS をダークモードにする | 予定の色、土日の日付、今日の列が読める |
| 296 | 開発者ツールでスマートフォンの表示（幅 400px くらい）にする | 日ごとの一覧（横にスクロールしない）。日付の見出しの下に、その日の予定が担当者の名前付きで並ぶ（予定のない日は「予定なし」）。上の選び欄で「伊藤 翔太」を選ぶと、その人の予定だけになる |
| 297 | 296 のまま、ページを読み込み直す。予定を 1 つ押す | 選び欄は「伊藤 翔太」のまま（その端末に覚えている）。予定の中身が画面の下から出て、「閉じる」で閉じる |
| 298 | スマートフォンが同じネットワークにあれば、`pnpm example:serve -- --host 0.0.0.0` で動かし（家や試験用のネットワークでだけ。ログインなしで見えます）、スマートフォンのブラウザで `http://<PC の IP アドレス>:8080/#/schedule` を開く | 296・297 と同じ。指で予定を押しやすい（ボタンの高さ 44px） |
| 299 | `dashboards/schedule.dash.json` の `"lane": "担当者"` を `"担当"` にして `pnpm check`。ブラウザも開き直す | ✗「タイル plan（予定表）: options.lane の「担当」は結果の列にありません（列: 担当者、課、予定ID、…）」。ブラウザでも予定表の代わりに同じ文。戻す |
| 300 | `api/schedules.sql` の `default=today+7` を消して `pnpm check`。戻す | ✗「options.period の until に既定値がありません。開いたときの日を、SQL の -- param: に default=today（until なら default=today+7）のように書いてください」 |
| 301 | 開発サーバー（`pnpm --filter devbi-example-sales dev`）の <http://localhost:5173/#/schedule> で「編集」、「＋」から「予定表」を足す | 新しいタイルは「予定表」の見出しで、設定欄の「データ」に「データセット」の選び欄（名前の順で最初のデータセット）。タイルには「options.lane に、行に並べる列（担当者など）の名前を書いてください…」。「データセット」を schedules にし、「表示」の「行にする列」に `担当者`、「開始の列」に `開始` を書くと予定表が出る。保存せずに閉じる |

### 書き戻し（サーバーの中心）

画面から自社のデータベースに書く仕組みの、サーバーの部分です（[リファレンス](reference.md#データベースに書き込む書き戻し)）。ここでは `devbi-serve` に curl で送って確かめます（画面の部品は、下の「[書き戻し（画面）](#書き戻し画面表の行のボタンと入力のタイル)」）。前のサーバーの代わりに curl でユーザー名のヘッダーを付けます。`pnpm build` のあと、まず下のコマンドで `/tmp/devbi-wb` に試しのプロジェクトを作ります（SQLite のファイル、読む SQL、書く SQL、役割の表）。

```sh
mkdir -p /tmp/devbi-wb/api /tmp/devbi-wb/actions /tmp/devbi-wb/access /tmp/devbi-wb/dist && cd /tmp/devbi-wb
echo '<!doctype html><title>wb</title>' > dist/index.html
node --input-type=module -e '
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("work.sqlite");
db.exec(`DROP TABLE IF EXISTS visits; DROP TABLE IF EXISTS results;
  CREATE TABLE visits (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, result TEXT, version INTEGER NOT NULL);
  INSERT INTO visits VALUES (1, \x27sato\x27, NULL, 0), (2, \x27suzuki\x27, NULL, 0);
  CREATE TABLE results (code TEXT PRIMARY KEY); INSERT INTO results VALUES (\x27受注見込み\x27), (\x27不在\x27);`);'
printf -- '-- access: all\nSELECT code FROM results\n' > api/results.sql
printf -- '-- access: all\nSELECT id, owner, result, version FROM visits\n' > api/visits.sql
printf -- "SELECT '営業' AS roles WHERE :user.id IN ('sato', 'suzuki')\n" > access/user.sql
printf -- '-- 訪問の結果を入れる。担当の本人だけ。\n-- param: id integer hidden\n-- param: version integer hidden\n-- param: result text label=結果 values=results\n-- roles: 営業\n-- expect: 1\nUPDATE visits SET result = :result, version = version + 1 WHERE id = :id AND version = :version AND owner = :user.id\n' > actions/visit_result.sql
printf 'DEVBI_DB=sqlite:work.sqlite\nDEVBI_WRITE_DB=sqlite:work.sqlite\n' > .env
cd -
```

そのあと、`examples/sales` のフォルダで `pnpm exec devbi-serve --dir /tmp/devbi-wb --user-header X-DevBI-User --action-log /tmp/devbi-wb/actions.jsonl` を動かします。curl は別のターミナルで実行します（`A='-H Content-Type:application/json'` としておくと短く書けます）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 302 | 起動したときのターミナル | 「ログインした人: …行レベルのモードです」と「書き戻し: actions/ の 1 個の操作（書き込み用の接続先 DEVBI_WRITE_DB）。記録は /tmp/devbi-wb/actions.jsonl」 |
| 303 | `curl -s -H 'X-DevBI-User: sato' http://127.0.0.1:8080/api/schema`、次に `X-DevBI-User: tanaka` で同じもの | sato には `"actions":[{"name":"visit_result","description":"訪問の結果を入れる。担当の本人だけ。","parameters":[{"name":"id","type":"integer","hidden":true},…,{"name":"result","type":"text","label":"結果","values":"results"}],"connection":"DEVBI_WRITE_DB"}]`。tanaka（役割がない）には `"actions":[]` |
| 304 | `curl -s $A -H 'X-DevBI-User: sato' -d '{"name":"visit_result","params":{"id":1,"version":0,"result":"受注見込み"}}' http://127.0.0.1:8080/api/action` を 2 回 | 1 回目は `{"rows":1}`。2 回目は `{"error":"ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が 0 行で、actions/visit_result.sql の -- expect: 1 に合わないので取り消しました）","rows":0}`（版が 1 に進んだため） |
| 305 | 304 の `"id":1` を `"id":2`（suzuki の訪問）にする。次に、ヘッダーを `X-DevBI-User: tanaka` にする | 1 つ目は 304 の 2 回目と同じ `409`（本人の行でないので 0 行。何も変わらない）。2 つ目は `{"error":"actions/visit_result.sql をする役割がありません（利用者 tanaka）"}` |
| 306 | 304 の `"result":"受注見込み"` を `"result":"成約"` にし、`"version":1` にする | `{"error":"actions/visit_result.sql: パラメーター result の \"成約\" は候補（api/results.sql）にありません"}` |
| 307 | 306 に `-H 'Sec-Fetch-Site: cross-site' -H 'Origin: https://evil.example'` を足す。次に `-H` の 2 つを外し、`-H Content-Type:application/json` を `-H Content-Type:text/plain` にする | 1 つ目は `{"error":"ほかのサイトのページからの書き込みなので断りました（Sec-Fetch-Site: cross-site、Origin: https://evil.example）。…"}`、2 つ目は `{"error":"Content-Type: application/json で送ってください"}` |
| 308 | `cat /tmp/devbi-wb/actions.jsonl` | 304〜307 の 1 回につき 1 行の JSON。`{"at":"…+09:00","user":"sato","action":"visit_result","params":{"id":1,"version":0,"result":"受注見込み"},"rows":1,"status":200,"ms":…}` のあとに `409`・`409`・`403`・`400` の行（`error` 付き）。307 の 2 つ（`403` と `415`）は、名前を読む前に断ったので `action` のない行 |
| 309 | `curl -s -H 'X-DevBI-User: sato' -H 'Content-Type: application/json' -d '{"name":"visits"}' http://127.0.0.1:8080/api/query \| wc -c` | 数百バイトの Arrow（読み取りの道はそのまま）。<br>`node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; console.log(new DatabaseSync("/tmp/devbi-wb/work.sqlite").prepare("SELECT * FROM visits").all())'` で、id 1 だけが `result: '受注見込み', version: 1` |
| 310 | `/tmp/devbi-wb/actions/visit_result.sql` の `-- expect: 1` の行を消して、304 の 1 回目を送る。戻す | `{"error":"actions/visit_result.sql: -- expect: がありません。変わるはずの行の数を -- expect: 1 のように書きます（…）"}`。止めなくても、次のリクエストからファイルを読み直す |
| 311 | `devbi-serve` を止め、`/tmp/devbi-wb/.env` から `DEVBI_WRITE_DB` の行を消して動かし直す。303 と 304 | 起動のときに「…DEVBI_WRITE_DB がないので、その接続先の操作は使えません」。`api/schema` の `actions` は `[]`、`api/action` は `{"error":"actions/visit_result.sql は使えません。書き込み用の接続先がありません（環境変数 DEVBI_WRITE_DB）"}`（読み取りの `DEVBI_DB` は使わない）。`.env` を戻す |
| 312 | `--no-actions` を付けて動かし直し、303 と 304。次に `--user-header` と `--action-log` を外して動かし直す | `--no-actions`: `api/schema` に `actions` がなく、`api/action` は `{"error":"このサーバーでは書き戻し（actions/）を使えません"}`。`--user-header` なし: 起動のときに「書き戻しには、ログインした人が要ります（--user-header）。今はだれも書き込めません（401）」 |
| 313 | 開発サーバー（`pnpm --filter devbi-example-sales dev`）を動かし、`curl -s -o /dev/null -w "%{http_code}\n" http://localhost:5173/actions/schedule_add.sql` と `…/actions/schedule_add.sql?raw`、`…/.env.development` | どれも `403`（書き戻しの SQL と接続先はブラウザに渡さない） |
| 314 | `/tmp/devbi-wb/actions/visit_result.sql` の `-- expect: 1` の下に `-- log: no-values` を足し、304 の `"version":0` を `"version":"x0"` にして送る。`tail -1 /tmp/devbi-wb/actions.jsonl`。足した行を消す | 答えは `{"error":"actions/visit_result.sql: パラメーター version には整数を渡してください（\"x0\" が来ました）"}`（送った人には値が見える）。記録の行は `"names":["id","version","result"]` で、`"error":"actions/visit_result.sql: パラメーター version の値が合いません（-- log: no-values なので、値は記録しません）"`（`x0` がどこにもない） |
| 315 | ほかのプロセスに SQLite を 3 秒つかませる: `node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync("/tmp/devbi-wb/work.sqlite"); db.exec("BEGIN IMMEDIATE"); setTimeout(() => db.exec("COMMIT"), 3000)' &`。すぐに、304 を版を合わせて送り（別のターミナル）、そのあいだに 309 の読み取りも送る。次に `3000` を `8000` にして、もう一度 | 3 秒: 読み取りはすぐに答え（書き込みを待つあいだもサーバーは止まらない）、書き込みは 3 秒ほどで `{"rows":1}`。8 秒: 5 秒ほどで `{"error":"ほかの書き込みが終わらないので、書けませんでした。少し待ってから、もう一度してください"}`（`503`。何も変わらない。記録にも `503` の行） |

### 書き戻し（SQL Server）

同じ書き戻しを SQL Server で確かめます。Oracle・MySQL・MariaDB は、同じ確かめを CI のデータベースで自動のテストが行います。手元の SQL Server を使うか、なければ docker で動かします（`docker run -d --name devbi-wb-mssql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=DevBI_test1 -p 1433:1433 mcr.microsoft.com/mssql/server:2022-latest`）。`pnpm build` のあと、下のコマンドで、データベース `devbi_wb` と、試しのプロジェクト `/tmp/devbi-wb-ms` を作ります（ユーザー名とパスワードは、手元の SQL Server に合わせて直します）。

```sh
mkdir -p /tmp/devbi-wb-ms/api /tmp/devbi-wb-ms/actions /tmp/devbi-wb-ms/access /tmp/devbi-wb-ms/dist
echo '<!doctype html><title>wb</title>' > /tmp/devbi-wb-ms/dist/index.html
cd examples/sales
node --input-type=module -e '
import mssql from "mssql";
const cfg = (database) => ({ server: "127.0.0.1", port: 1433, user: "sa", password: "DevBI_test1", database, options: { encrypt: false, trustServerCertificate: true } });
let pool = await new mssql.ConnectionPool(cfg("master")).connect();
await pool.request().batch("IF DB_ID(\x27devbi_wb\x27) IS NULL CREATE DATABASE devbi_wb");
await pool.close();
pool = await new mssql.ConnectionPool(cfg("devbi_wb")).connect();
await pool.request().batch(`DROP TABLE IF EXISTS visits; DROP TABLE IF EXISTS results;
  CREATE TABLE visits (id int PRIMARY KEY, owner nvarchar(20) NOT NULL, result nvarchar(40), note nvarchar(40), version int NOT NULL);
  INSERT INTO visits VALUES (1, N\x27sato\x27, NULL, NULL, 0), (2, N\x27suzuki\x27, NULL, NULL, 0);
  CREATE TABLE results (code nvarchar(40) PRIMARY KEY); INSERT INTO results VALUES (N\x27受注見込み\x27), (N\x27不在\x27);`);
await pool.request().batch(`CREATE OR ALTER TRIGGER visits_ng ON visits AFTER UPDATE AS IF EXISTS (SELECT 1 FROM inserted WHERE note = N\x27ng\x27) THROW 50001, N\x27この日はもう予約があります\x27, 1;`);
await pool.close();'
cd -
cd /tmp/devbi-wb-ms
printf -- '-- access: all\nSELECT code FROM results\n' > api/results.sql
printf -- '-- access: all\nSELECT id, owner, result, note, version FROM visits\n' > api/visits.sql
printf -- "SELECT N'営業' AS roles WHERE :user.id IN ('sato', 'suzuki')\n" > access/user.sql
printf -- '-- 訪問の結果を入れる。担当の本人だけ。\n-- param: id integer hidden\n-- param: version integer hidden\n-- param: result text label=結果 values=results\n-- param: note text label=メモ optional max=40\n-- roles: 営業\n-- expect: 1\nUPDATE visits SET result = :result, note = :note, version = version + 1 WHERE id = :id AND version = :version AND owner = :user.id\n' > actions/visit_result.sql
printf -- '-- 結果の候補を足す（もうあれば何もしない）\n-- param: code text max=40\n-- roles: 営業\n-- expect: 0-1\nMERGE INTO results AS t USING (SELECT CAST(:code AS nvarchar(40)) AS code) AS s ON t.code = s.code\nWHEN NOT MATCHED THEN INSERT (code) VALUES (s.code)\n' > actions/result_add.sql
printf 'DEVBI_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/devbi_wb\nDEVBI_WRITE_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/devbi_wb\n' > .env
cd -
```

そのあと、`examples/sales` のフォルダで `pnpm exec devbi-serve --dir /tmp/devbi-wb-ms --user-header X-DevBI-User --timeout 3` を動かし、別のターミナルで curl を送ります（`A='-H Content-Type:application/json'`、`P=http://127.0.0.1:8080/api/action`）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 316 | 起動したときのターミナル | 「書き戻し: actions/ の 2 個の操作（書き込み用の接続先 DEVBI_WRITE_DB）。記録はこのログ」 |
| 317 | `curl -s $A -H 'X-DevBI-User: sato' -d '{"name":"visit_result","params":{"id":1,"version":0,"result":"受注見込み"}}' $P` を 2 回 | 1 回目は `{"rows":1}`、2 回目は `409` の「ほかの人が先に直したか、…（変わる行が 0 行で、…）」と `"rows":0` |
| 318 | `"version":1,"result":"不在","note":"ng"` にして送る | `{"error":"この日はもう予約があります"}`（トリガーの `THROW 50001` の文。`422`）。309 と同じように `api/query` で `visits` を読むと、id 1 は `version` 1 のまま |
| 319 | `-d '{"name":"result_add","params":{"code":"成約"}}'` を 2 回。次に 317 を `"version":1,"result":"成約"` で送る | `{"rows":1}`、`{"rows":0}`（MERGE。終わりの `;` は DevBI が足す）。そのあと `{"rows":1}`（足した候補が使える） |
| 320 | `/tmp/devbi-wb-ms/actions/visit_result.sql` の最後の行の終わりに ` SET XACT_ABORT OFF` を足して、317 を `"version":2,"result":"不在"` で送る。足したものを消す | `{"error":"actions/visit_result.sql: SET は文の最初にだけ書けます（…）"}`（SQL Server は `;` なしで続けた 2 つ目の文も実行するので断る） |
| 321 | 別のターミナルで、10 秒のあいだ行をつかむ: `examples/sales` で `node --input-type=module -e 'import mssql from "mssql"; const p = await new mssql.ConnectionPool({ server: "127.0.0.1", user: "sa", password: "DevBI_test1", database: "devbi_wb", options: { encrypt: false, trustServerCertificate: true } }).connect(); await p.request().batch("BEGIN TRAN; UPDATE visits SET note = note WHERE id = 1; WAITFOR DELAY \x2700:00:10\x27; ROLLBACK"); await p.close();'`。すぐに 320 の最後の curl を送る。10 秒たったら、もう一度 | 3 秒ほどで `{"error":"actions/visit_result.sql を実行できませんでした（くわしくはサーバーのログにあります）"}`（`500`）。サーバーのログに「3 秒を過ぎたので止めました」。10 秒のあとは `{"rows":1}`（止めた書き込みは何も残っていない） |
| 322 | 320 と同じように、最後の行の終わりに ` (SELECT 1)` を足して送る。次に、` (SELECT 1)` のかわりに、`:user.id` のすぐあとに続けて `1DELETE FROM visits WHERE 1 = 1` を足して（`:user.id1DELETE` ではなく ` AND 1 = 1DELETE FROM visits WHERE 1 = 1`）送る。足したものを消す | 1 つ目は `{"error":"actions/visit_result.sql: この (SELECT …) は 2 つ目の文になります（…）"}`、2 つ目は `DELETE は文の最初にだけ書けます（…）`（SQL Server は、文が終わったあとの `(SELECT …)` と、数にくっつけた `1DELETE` の DELETE を、別の文として実行するので断る） |

### 書き戻し（画面：表の行のボタンと入力のタイル）

画面から書き込む部品です（[リファレンス](reference.md#画面から書き込む表の行のボタンと入力のタイル)）。`pnpm --filter devbi-example-sales dev` を動かし、<http://localhost:5173/#/schedule?from=2026-12-07&until=2026-12-14> を開きます。開発サーバーは、サンプルの SQLite の作業用のコピー `examples/sales/db/work.sqlite` を読み書きします（`.env.development`。初めて動かしたときに `db/sales.sqlite` から作り、git には入りません。消せば、次に動かしたときに作り直します）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 323 | 開く（右上の「表示する利用者」は空のまま） | 予定表の下に「予定を足す」と「この期間の予定」。「予定を足す」には「書き込むには利用者が要ります。上の「表示する利用者」で選んでください（開発サーバーだけの表示です）」。表には「操作」の列も「まとめて消す」もない。`examples/sales/db/work.sqlite` ができていて、`git status` に出ない |
| 324 | 「表示する利用者」で yamada | 入力欄が 担当者・種類・行き先・開始・終了・メモ の順（メモ以外に赤い `*`）、「足す」のボタン、その下に「書き込み先: DEVBI_WRITE_DB（開発サーバーだけの表示です）」。担当者の候補は 9 人、種類は 作業・訪問・社内・休み・出張。表の右に「操作」の列（直す・消す）、表の上に押せない「まとめて消す」と「行の左のチェックで選びます」 |
| 325 | 何も入れずに「足す」 | 「担当者、種類、行き先、開始、終了を入れてください」。何も送らない（開発者ツールの Network に `action` がない） |
| 326 | 担当者「佐藤 健」、種類「訪問」、行き先「東雲商会」、開始 2026/12/9 15:00、終了 2026/12/9 16:30 で「足す」 | 「保存しました」が出て 5 秒ほどで消え、入力欄が空に戻る。予定表の佐藤 健の 12/9 に「15:00–16:30 東雲商会」、表の検索欄に「東雲」と入れると 1 行 |
| 327 | その行の「直す」 | 「直す」の箱が開き、担当者に「佐藤 健」（ここにカーソル）、種類・行き先・開始・終了も入っている。Tab では箱の中だけを回る。行き先に日本語を入れて変換している間の Esc では閉じない（変換を取り消すだけ）。Esc で閉じ、押した「直す」のボタンに戻る |
| 328 | もう一度「直す」で、行き先を「東雲商会 打合せ」、メモに「資料を持っていく」として「直す」 | 箱が閉じ、表の上に「保存しました」。表と予定表が新しい行き先になる（予定をクリックするとメモも）。`examples/sales` で `node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; console.log(new DatabaseSync("db/work.sqlite").prepare("SELECT title, version, updated_by FROM schedules WHERE title LIKE \x27東雲%\x27").all())'` が `version: 1, updated_by: 'CORP\\yamada'` |
| 329 | 同じ URL をもう 1 つのタブで開き、その行の「直す」を開いたままにする。最初のタブで行き先を「東雲商会 午前」に直してから、2 つ目のタブで「東雲商会 午後」にして「直す」 | 2 つ目のタブの箱が閉じ、表の上に「ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が 0 行で、…）」と「画面のデータは、今のものに読み直しました。」。表は「東雲商会 午前」。もう一度「直す」を押すと、今度は保存できる |
| 330 | その行の「消す」。「キャンセル」。もう一度「消す」→ 箱の「消す」 | 箱に「この予定を消します。」、赤い「消す」と「キャンセル」（キャンセルが選ばれている）。キャンセルでは何も変わらない。2 回目で行が消え、予定表からも消える |
| 331 | 326 と同じように「まとめ A」「まとめ B」を足し、表の検索欄に「まとめ」。2 行の左のチェックを付けて「まとめて消す（2 行）」→ 箱の「まとめて消す」 | チェックの数でボタンの文字が変わる。箱の見出しは「まとめて消す（2 行）」で「選んだ予定を消します。」。表の上に「保存しました（2 行）」、2 行とも消え、ボタンはまた押せなくなる。チェックを付けてから検索欄の文字を変えると、チェックが外れる |
| 376 | 326 と同じように行き先「検索の確かめ」を足し、表の検索欄に「検索の確かめ」と入れる。その行の「直す」で行き先を「確かめ済み」にして「直す」。続けて開発者ツールのコンソールで `document.activeElement.className` | 箱が閉じ、表の上に「保存しました」。読み直した行は検索に合わなくなり、表は「一致する行がありません」。コンソールは `'ssg-shell'`（カーソルが表に残っていて、ページに落ちていない） |
| 332 | 「表示する利用者」で tanaka | 「予定を足す」に「操作 schedule_add がないか、この利用者にはその役割がありません（actions/schedule_add.sql の -- roles:）。開発サーバーだけの表示です」。表にボタンがない |
| 333 | yamada に戻し、ブラウザの幅をスマートフォンほどに狭くして「直す」 | 箱が画面の下からのシートになり、入力欄が幅いっぱい。画面が横にはみ出さない |
| 334 | 「ファイル出力」→「Excel（.xlsx）」と「印刷・PDF」のプレビュー | Excel の「この期間の予定」のシートに「操作」の列がない。印刷のプレビューに「予定を足す」のタイル、「操作」の列、「まとめて消す」がない |
| 335 | `examples/sales/actions/schedule_add.sql` の `-- roles: 予定の入力` を `-- roles: 営業` にして保存し、ページを読み直す。戻して、もう一度読み直す | 「予定を足す」が 332 と同じ文になり、戻すと入力欄に戻る |
| 336 | `examples/sales/dashboards/schedule.dash.json` の「直す」の `"id": "予定ID"` を `"ident": "予定ID"` にして保存する。戻す | 表の上に「options.actions の「直す」: params の ident は actions/schedule_edit.sql のパラメーターにありません（id・version・staff・…）」と「… id は hidden なので、列から入れます …」。「直す」のボタンが出ない（「消す」は出る） |
| 337 | `pnpm example:serve`（`devbi-serve`。`.env` の `db/sales.sqlite` を読むだけ）で <http://localhost:8080/#/schedule?from=2026-12-07&until=2026-12-14> | 「予定を足す」のタイルが出ず、表にボタンがない（書き込み用の接続先も、ログインした人もない）。予定表と表はそのまま |
| 338 | （SQL Server があるとき）上の 50 の `copy-db` のあと、`DEVBI_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/master DEVBI_WRITE_DB=mssql://sa:DevBI_test1@127.0.0.1:1433/master pnpm --filter devbi-example-sales dev` で 324〜331 | SQLite と同じに足せて、直せて、消せる（足した予定の番号は 5009 から。Oracle・MySQL も 52・53 の URL で同じ）。済んだら `copy-db` をもう一度 |

### 書き戻し（画面：予定表から足す・直す・消す）

予定表の `options.actions` と `options.add` です（[リファレンス](reference.md#予定表から足す直す消す)）。上と同じく `pnpm --filter devbi-example-sales dev` で <http://localhost:5173/#/schedule?from=2026-12-07&until=2026-12-14> を開き、「表示する利用者」で yamada を選びます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 339 | ブラウザの幅を 1400px くらいにして見る | 予定表の上の「1週」「2週」「月」の右に「＋ 予定を足す」。マスにマウスを置くと薄い色になり、右下に ＋、カーソルが ＋ の付いた形。予定の上では指の形 |
| 340 | 佐藤 健 の 12/8 のマスの、予定のないところ（マスの下の方）をクリック | 「予定を足す」の箱が開き、上に「12/8（火）、佐藤 健」。担当者「佐藤 健」、開始 2026/12/08 9:00、終了 2026/12/08 10:00 が入っている。種類「作業」、行き先「西東物産 納品」で「予定を足す」を押すと、箱が閉じ、予定表の上に「保存しました」（5 秒ほどで消える）。12/8 のマスに「9:00–10:00 西東物産 納品」、下の表にも 1 行 |
| 341 | その予定をクリック。Tab を何回か | 詳しい中身の下に「直す」と「消す」（赤い枠）。Tab で 閉じる → 直す → 消す → 閉じる と回る。予定をクリックしても「予定を足す」の箱は開かない |
| 342 | 「直す」を押し、開始を 12/9 13:00、終了を 12/9 14:00 にして「直す」 | 詳しい中身が閉じて「直す」の箱が開き、担当者・種類・行き先・開始・終了が入っている（メモは空）。保存すると、予定が 12/9 のマスに「13:00–14:00 西東物産 納品」として移り、カーソルは予定表にある（ほかの予定には移らない。ページの先頭に飛ばない） |
| 343 | その予定を開いて「消す」→「キャンセル」。もう一度開いて「消す」→ 箱の「消す」 | 箱に「この予定を消します。」。キャンセルでは何も変わらない。2 回目で予定表と下の表から消える |
| 344 | Tab で「＋ 予定を足す」に移り Enter。Esc | 箱の上に「12/7（月）」。担当者は「選んでください」、開始は 2026/12/07 9:00（出ている最初の日。今日が出ている期間なら今日）。Esc で閉じ、「＋ 予定を足す」に戻る |
| 345 | 同じ URL をもう 1 つのタブで開く。2 つのタブで同じ予定を開いて「直す」を押し、1 つ目で行き先を変えて「直す」、2 つ目でも行き先を変えて「直す」 | 2 つ目のタブの箱が閉じ、予定表の上に「ほかの人が先に直したか、もう対象ではありません。読み直してください（…）」と「画面のデータは、今のものに読み直しました。」。予定表は 1 つ目の行き先 |
| 346 | 「表示する利用者」で tanaka | 「＋ 予定を足す」がなく、マスにマウスを置いても ＋ が出ず、クリックしても何も開かない。予定を開くと「閉じる」だけ |
| 347 | yamada に戻し、ブラウザの幅をスマートフォンほどにする（開発者ツールの端末の表示で Pixel 7 など）。上の選び欄で「佐藤 健」 | 日ごとの一覧で、日の見出しの右に「＋」（指で押せる大きさ）。上に「＋ 予定を足す」 |
| 348 | 12/10 の「＋」を押し、種類と行き先を入れて「予定を足す」 | 箱が画面の下からのシートで開き、担当者「佐藤 健」、開始 2026/12/10 9:00。保存すると 12/10 に予定が出る |
| 349 | その予定を押し、「直す」でメモを入れて「直す」。もう一度開いて「消す」→「消す」 | シートの下に「直す」「消す」が幅いっぱいに並ぶ（指で押せる高さ）。直せて、消せる |
| 350 | 選び欄を「全員」に戻して、日の「＋」 | 担当者は「選んでください」（人は箱で選ぶ）。開始はその日の 9:00 |
| 351 | `examples/sales/dashboards/schedule.dash.json` の `add` の `"staff": "担当者ID"` を `"staff": { "day": true }` にして保存する。戻す | 予定表の上に「options.add: staff は integer なので、選んだ日（day）は入れられません（date か datetime のパラメーターに）」。「＋ 予定を足す」とマスの ＋ が出ない（直す・消すは使える）。戻すと元どおり |
| 352 | 「ファイル出力」→「印刷・PDF」のプレビュー | 「＋ 予定を足す」とマスの ＋ が出ない |
| 353 | （SQL Server があるとき）338 と同じように起動して 340〜343 | SQLite と同じに足せて、直せて、消せる。済んだら `copy-db` をもう一度 |
| 354 | `examples/sales/actions/schedule_add.sql` の `-- param: staff …` の行の終わりに ` hidden` を足して保存し、ページを読み直す。Tab で人の名前の横の「＋」に移って Enter。次にスマートフォンほどの幅で、選び欄を「全員」にして日の「＋」。終わったら戻す | 「＋ 予定を足す」がなくなり、人の名前の横に小さな「＋」。Enter で、その人と出ている最初の日の箱（上に「12/7（月）、佐藤 健」のように出て、担当者の欄はない）。スマホの「全員」の日の「＋」では、予定表の上に「担当者を決められないので、予定を足すはできません（先に担当者を選んでください）」。戻すと元どおり |

### 書き戻し（ASP.NET（C#））

ASP.NET Core の見本（[55](#aspnetcの見本net-10-sdk-があるとき)）で、予定表から SQL Server に書きます（[リファレンス](reference.md#aspnet-で書き込む書き戻し)）。50 の `copy-db` と `pnpm example:build` を済ませておきます。見本にはログインがないので、試すときだけ `DevBI__TryUser` で、すべてのリクエストをその人にします（`ASPNETCORE_ENVIRONMENT=Development` のときだけ使えます）。PowerShell では、それぞれ `$env:名前="値"` を先に実行します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 355 | 55 のコマンドの前に `ConnectionStrings__DEVBI_WRITE_DB="（DEVBI_DB と同じ）" DevBI__TryUser='CORP\yamada' DevBI__TryRoles=予定の入力 ASPNETCORE_ENVIRONMENT=Development` を足して起動する | `Now listening on: http://127.0.0.1:4179` |
| 356 | <http://127.0.0.1:4179/api/schema> を開き、開発者ツールの「アプリケーション」で Cookie を見る | `"actions"` に schedule_add・schedule_delete・schedule_delete_many・schedule_edit、`"user":{"id":"CORP\\yamada"}`。Cookie に `XSRF-TOKEN` と `.AspNetCore.Antiforgery.…` |
| 357 | <http://127.0.0.1:4179/#/schedule?from=2026-12-07&until=2026-12-14> で 340〜343（足す・直す・消す） | 開発サーバーと同じに足せて、直せて、消せる。ターミナルに `書き戻し schedule_add CORP\yamada 200 {"at":…}` の行。開発者ツールのネットワークで、`api/action` の要求ヘッダーに `X-XSRF-TOKEN` |
| 358 | 開発者ツールで `XSRF-TOKEN` の Cookie を消し、「＋ 予定を足す」で予定を足す | 箱に「書き込みの確認（偽造防止のトークン）が合わないので断りました。ページを読み直してから、もう一度送ってください」。ページを読み直すと足せる |
| 359 | 345 と同じく、2 つのタブで同じ予定を直す | 2 つ目のタブに「ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が 0 行で、…）」。ターミナルに `409` の記録 |
| 360 | `DevBI__TryRoles` を外して起動し直し、ページを読み直す | 「＋ 予定を足す」がなく、予定を開くと「閉じる」だけ。<http://127.0.0.1:4179/api/schema> は `"actions":[]` |
| 361 | 55 のコマンドだけで起動し直す（書き込みの接続なし） | 予定表は見られるが、書き込みのボタンがない。`api/schema` に `actions` がない（書き戻しが閉じている） |
| 362 | `ASPNETCORE_ENVIRONMENT=Development` を外し、`DevBI__TryUser` を付けたまま起動する | 起動せずに「DevBI:TryUser は試すとき（ASPNETCORE_ENVIRONMENT=Development）だけ使えます」 |
| 363 | 済んだら 50 の `copy-db` をもう一度 | 予定が元に戻る |

### スマホ・タブレット（指で押せる大きさ）

指で触る画面（スマートフォン、タブレット）では、ボタンと入力欄を指で押せる大きさにします（[リファレンス](reference.md#タイル)の「指で触る画面」）。`pnpm --filter devbi-example-sales dev` で <http://localhost:5173/#/schedule?from=2026-12-07&until=2026-12-14> を開きます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 364 | 「表示する利用者」で yamada を選ぶ。開発者ツールの端末の表示（Chrome・Edge は Ctrl+Shift+M、Mac は Cmd+Shift+M）で Pixel 7 などのスマートフォンを選び、ページを読み直す | 「更新」「ファイル出力」、予定表の ‹ 今日 ›・1週・2週・月・「＋ 予定を足す」・担当者の選び欄、「課」の欄が、前より高い（開発者ツールで選ぶと高さ 44）。1週・2週・月は丸に近い形 |
| 365 | 下の「この期間の予定」まで下げる | 表の行が高く（44）、「直す」「消す」が指で押せる大きさ（高さ 36）。「予定を足す」の入力欄も高さ 44 で、「足す」は幅いっぱい。足すと「保存しました」は「足す」の下に出て、ボタンは縮まない |
| 366 | 予定を押して「直す」 | 画面の下からのシートで、入力欄の文字が大きい（16px。iPhone の Safari は、これより小さい文字の欄を押すと画面を拡大して戻さない）。「直す」「キャンセル」は幅を分け合い、高さ 44 |
| 367 | 端末の表示を外し、ブラウザの幅だけを 720px より狭く（マウスのまま） | 1 列と日ごとの一覧はそのまま。ボタンと欄は前の大きさ（高さ 30 ほど）に戻る |
| 368 | （手元にスマートフォンがあるとき）開発サーバーを止め、`pnpm --filter devbi-example-sales exec vite --host` で起動し直す。同じ Wi-Fi のスマートフォンで、出てくる `Network:` の URL のあとに `#/schedule` を付けて開く | 予定表が日ごとの一覧で出て、‹ 今日 › や担当者の選び欄を指で押せる。選び欄を押しても画面が拡大しない（iPhone）。書き込みのボタンは出ず、「予定を足す」には「書き込むには利用者が要ります。上の「表示する利用者」で選んでください（開発サーバーだけの表示です）」と出るが、スマートフォンで選んでも変わらない（開発サーバーの「表示する利用者」は、そのサーバーを動かしているパソコンで開いたページからだけ効く） |

### 書き戻しの確かめ（devbi-check と pnpm gen）

`actions/*.sql` と、dash.json がそれを使うところを、ブラウザを開かずに確かめます（[リファレンス](reference.md#ファイルを確かめるdevbi-check)）。`pnpm build` のあと、`examples/sales` で試します。書き込み用のデータベースの `db/work.sqlite` は、開発サーバーを一度動かすとできます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 369 | `pnpm --filter devbi-example-sales check` | 終わりのほうに `actions/schedule_add.sql: 役割 予定の入力。DEVBI_WRITE_DB がないため、データベースでは確かめていません（…）` が 4 つの操作の分。最後は「問題はありません」（`.env` には書き込みの接続先がないため。エラーにも注意にもならない） |
| 370 | `cd examples/sales && DEVBI_WRITE_DB=sqlite:db/work.sqlite pnpm check` | 4 つの操作が「DEVBI_WRITE_DB のデータベースで、実行せずに確かめました（表・列・ストアドプロシージャがあるか）」。「問題はありません」。開発サーバーで見る予定は変わっていない（何も書かない） |
| 371 | `actions/schedule_edit.sql` の `note = :note` を `memo = :note` に変えて、370 をもう一度 | `✗ actions/schedule_edit.sql: データベースがこの文を受け付けません: no such column: memo`。元に戻す |
| 372 | `dashboards/schedule.dash.json` の入力のタイル（`"id": "add"`）の `"action": "schedule_add"` を `"schedule_ad"` に変えて、369 をもう一度 | `✗ dashboards/schedule.dash.json: タイル add（予定を足す）: query.action: 操作 actions/schedule_ad.sql がありません（あるのは schedule_add・schedule_delete・schedule_delete_many・schedule_edit）`。VS Code では `"schedule_ad"` に波線が出て、`"action": ""` の中で補完すると 4 つの名前が出る（`pnpm gen` のあと）。元に戻す |
| 373 | 同じファイルの表の「消す」ボタンの `"params": { "id": "予定ID", "version": "版" }` から `"version": "版"` を消して、370 をもう一度 | `✗ … タイル entries（この期間の予定）: options.actions の「消す」: actions/schedule_delete.sql の version は hidden なので、列から入れます（…）`（列の名前はデータベースに聞いて確かめる）。元に戻す |
| 374 | `cd examples/sales && DEVBI_DB=postgres://u:p@127.0.0.1:1/x DEVBI_WRITE_DB=postgres://u:p@127.0.0.1:1/x pnpm check` | `⚠ actions/schedule_add.sql: DEVBI_WRITE_DB が読み取りの DEVBI_DB と同じ接続先です。…` が 1 回と、`DEVBI_WRITE_DB につながらないため、データベースでは確かめていません（connect ECONNREFUSED 127.0.0.1:1）` が 1 回（ほかの操作の行にも同じ理由）。読み取りもつながらないので、`read_api` の指標ファイル 2 つのエラーも出る |
| 375 | `pnpm gen` のあと、`examples/sales/dashboards/try.tsx` に `import { useDevbiAction } from "@devbi/react"; export default function T() { const del = useDevbiAction("schedule_delete"); void del.run({ id: "1", version: 0 }); return null; }` と書き、`pnpm --filter devbi-example-sales typecheck` | `Type 'string' is not assignable to type 'number'`（`id` は `integer`）。`"schedule_remove"` と書くと、ない名前のエラー。VS Code でも同じ波線。済んだらファイルを消す |

### 書き戻し（GUI エディタと管理画面）

GUI エディタで入力のタイルを足し、管理画面で書き込み（`actions/*.sql`）を見ます（[GUI エディタ](reference.md#gui-エディタdevbieditor)、[管理画面](reference.md#管理画面devbi-catalog)）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 377 | `pnpm example:dev` で <http://localhost:5173/#/schedule> を開き、「表示する利用者」で yamada を選んでから「編集」。「＋ タイルを追加」で「入力」 | いちばん下に「予定を 1 つ足す」のタイル（横 4・縦 5）。中に担当者・種類・行き先・開始・終了・メモの欄と「保存」、下に「書き込み先: DEVBI_WRITE_DB（開発サーバーだけの表示です）」。右の設定欄の「書き込み」の「操作」は `schedule_add（予定を 1 つ足す）`（名前の順で最初の操作。見出しはファイルの説明の最初の言葉）で、4 つの操作から選べる。その下に「入力欄: 担当者、種類、行き先、開始、終了、メモ」「使える役割: 予定の入力（ほかの人には、このタイルは出ません）」「書き込み先: DEVBI_WRITE_DB」 |
| 378 | 「操作」を `schedule_delete（予定を消す）` に変える | 設定欄が「入力欄: なし（ボタンだけ）」「欄のない値: id、version（下の「最初の値」に { "id": 値 } か、ダッシュボードのパラメーターの "$名前" で書きます）」。タイルには「actions/schedule_delete.sql の id は hidden なので、options.values に値か "$ダッシュボードのパラメーター" を書きます」が id と version の 2 行。見出しは「予定を 1 つ足す」のまま（自分で直す） |
| 379 | 設定欄の「最初の値」に `{ "id": 1, "version": 0 }` と書き、欄の外を押す。続けて「閉じる」→「保存せずに閉じる」 | タイルのエラーが消え、「保存」のボタンだけになる（押さない）。閉じると、ダッシュボードはタイルを足す前のまま。`git status` で `dashboards/schedule.dash.json` は変わっていない |
| 380 | `pnpm catalog --open` で、左の「売上のサンプル」→「書き込み」のタブ | `actions/schedule_add.sql`・`schedule_delete.sql`・`schedule_delete_many.sql`・`schedule_edit.sql` の 4 つ。それぞれに `DEVBI_WRITE_DB`、「役割: 予定の入力」、足すと直すには `:user.id`、ファイルの説明、「すること」（「行を足す（INSERT） 表 schedules」「行を消す（DELETE） 表 schedules」「行を直す（UPDATE） 表 schedules」）、パラメーター（`staff integer「担当者」 候補: staff`、`id integer 欄なし`、`ids integer[] 欄なし`、`note text「メモ」 省略できる`）、使っているダッシュボード `schedule`、「SQL を見る」。上の「接続先」に `DEVBI_DB（sqlite）` と `DEVBI_WRITE_DB（sqlite）`（書き込み用は `devbi-catalog.yaml` の `connections` から）。「全体」のプロジェクトの一覧の「書き込み」の列が、`examples/sales` だけ 4 |
| 381 | 「ダッシュボード」のタブ（一覧の「書き込み」の列）と、`#/schedule` を押した画面 | 一覧の `#/schedule` の行だけ、「書き込み」に 4 つ。画面の「つながり」の下に「書き込み actions/schedule_edit.sql → 書き込む表 schedules → 接続先 DEVBI_WRITE_DB（sqlite）」の形が 4 つと、「入力の候補 api/staff.sql → 接続先 DEVBI_DB（sqlite）」（`schedule_kinds.sql` も。足す・直すの箱の欄の候補）。「タイルの並び」の「予定を足す」は黄色（凡例「入力」）。「タイル」の表の `add`（form）に「書き込み actions/schedule_add.sql」、`plan`（schedule）に 3 つ、`entries`（table）に 3 つ |
| 382 | 「売上のサンプル」の「行レベル制御」のタブ | SQL の表の下に「書き込み（actions/*.sql）を実行できる人」の表（4 つとも「予定の入力」、足すと直すは「ログインした人の値」が `:user.id`）と、「役割ごとに実行できる書き込み」の「予定の入力」に 4 つ |

### ファイル出力の CSV

`pnpm example:serve` で <http://localhost:8080/#/sales>（売上ダッシュボード）を開きます。CSV は、ほかのプログラムに読ませるための、表示形式のない値です（[リファレンス](reference.md#csv)）。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 193 | 見出しの右の「ファイル出力」を押す。Esc を押し（ボタンが選ばれたまま）、↓ を押して、↓・↑ を押す。メニューの中の「CSV（.csv）」の見出しを押してから Esc | メニューが開き、上から「Excel（.xlsx）」、線、「印刷・PDF」、線、「CSV（.csv）」の見出しと「すべてのタイル（.zip）」、そのあとにタイルの名前（売上・受注件数 … 商品別の 12。期間の欄と説明の文はない）。Esc で閉じ、↓ でまた開いて、矢印で選んでいるもの（枠と色）が動く。見出しを押してもメニューは開いたままで、Esc で閉じる。メニューの外を押しても閉じる。ダークモードでも読める色 |
| 194 | 「地域別売上」の「関東」を押してから、「ファイル出力」→「月別売上」 | `売上ダッシュボード_月別売上_20261123-2033.csv` のような名前でダウンロードされる。Excel で開くと文字化けせず、A 列「受注日」は 2026/4/1 から月の初めの日付、B 列「売上」は ¥ もカンマもない数（関東だけの値。97 の Excel の「月別売上」のシートと同じ数）。テキストエディタで開くと 1 行目が `受注日,売上`、2 行目が `2026-04-01,2622450` のような形 |
| 195 | そのまま「ファイル出力」→「すべてのタイル（.zip）」 | `売上ダッシュボード_20261123-2033.zip` のような名前。開く（Mac はダブルクリック、Windows はエクスプローラーで右クリック →「すべて展開」）と、`売上.csv`・`受注件数.csv` … `商品別.csv` の 12 個で、名前が文字化けしていない。ファイルの日時は書き出した時刻。`地域 × 四半期.csv` は `地域,受注日,売上` の縦の形（クロス集計ではない。合計の行もない）、`売上.csv` の「売上 前年比」は `1.29…` のような比の値（% ではない）、`地域別売上.csv` は 6 地域（自分の選択では絞らない） |
| 196 | <http://localhost:8080/#/sales-report?from=2024-04-01&to=2024-04-30> で、171・172 のように「グリス」と「関東」で絞り、「ファイル出力」→「受注明細」 | `受注明細レポート_受注明細_….csv`。画面と同じ列と 8 行で、合計の行はない。受注日は `2024-04-..` の形 |
| 197 | ブラウザの幅をスマートフォンほどに狭くし、「ファイル出力」→「Excel（.xlsx）」のあと、もう一度「ファイル出力」を押す（エラーが出てボタンが左に寄ったときも） | メニューが画面の左右からはみ出さない（ボタンが左にあるときは、ボタンの左端から右に開く） |
| 198 | 埋め込みの見本（上の 35）で、ブラウザのコンソールに `DevBI.mount("#report-area", { exports: ["xlsx", "pdf"] })`。次に `DevBI.mount("#report-area", { exports: false })` | 1 つ目で、「ファイル出力」のメニューから CSV がなくなる（Excel と印刷・PDF だけ）。2 つ目で「ファイル出力」のボタンがなくなる |

### 行レベル制御（サーバーの中心）

ログインした人ごとに見える行を変える仕組みの、サーバーの部分です（[リファレンス](reference.md#利用者ごとに見える行を変える行レベル制御)）。ここでは、スナップショットの直しと、Node から利用者を渡したときの答えを確かめます（開発サーバーの「この人として見る」画面、`devbi-serve`、ASP.NET は、このあとの節です）。199〜202 は `pnpm example:serve` を動かしたまま、203 は `pnpm build` のあとで実行します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 199 | `curl -s -o /dev/null -w "%{http_code}\n" --path-as-is "http://localhost:8080/snapshots//sales_daily~9e979dd94c517434.arrows"`、次に `//` を `/` にして同じコマンド | 1 つ目は `404`（前は `dist/snapshots/` のファイルがそのまま返っていた）、2 つ目は `200`。スナップショットは API の口からだけ返る |
| 200 | `devbi-serve` を止め、`examples/sales/dist/snapshots/` に `old.arrows` という名前の空のファイルを置いてから、`pnpm --filter devbi-example-sales serve` で動かし直す | ターミナルに `スナップショット: 今は作らない old.arrows を消しました` と出て、ファイルがなくなる（`sales_daily~….arrows` と `regions.arrows` は残る） |
| 201 | `examples/sales/api/regions.sql` の 2 行目（`-- snapshot: 06:00`）の下に `-- access: all` を足して保存し、<http://localhost:8080/api/schema> と <http://localhost:8080/#/sales-db> を開き直す | `{"error":"ログインしていません"}`。ダッシュボードのタイルにも「API の orders を読めません（401）: ログインしていません」。ファイルが行レベル制御を使い始めたので、ログインしていない人には何も返さない。足した行を消すと、どちらも元に戻る |
| 202 | `examples/sales/api/regions.sql` の 1 行目の下に `-- Access log の件数も見る` を足して保存し、<http://localhost:8080/api/schema> を開く。次にその行を `--- roles: 経理` に変えて開き直し、最後に足した行を消す | 1 つ目はいつもどおり一覧が出る（`:` のない説明では行レベルのモードにならない）。2 つ目は `{"error":"ログインしていません"}`（`--` のすぐあとでない `roles:` も、黙って読み飛ばさず守る側に倒れる） |
| 203 | 下のコマンドを実行する（地域で絞る SQL を一時的に足し、利用者を渡して読み、最後に消す） | `関東 16`、`近畿 10`、`' OR 1=1 -- 0`（値に `'` があっても SQL は変わらない）、`401 ログインしていません`、`400 api/orders.sql は、だれにどの行を見せるかが書いてありません。…（行レベルのモード: api/my_customers.sql に :user. があるため）` の 5 行 |

```sh
cd examples/sales
printf -- "-- 自分の地域の顧客\nSELECT id FROM customers WHERE region = :user.region\n" > api/my_customers.sql
node --input-type=module -e '
import { createApiHandler, loadEnv } from "@devbi/server";
const api = createApiHandler({ dir: ".", env: loadEnv(".") });
for (const region of ["関東", "近畿", "\x27 OR 1=1 --"]) {
  const { rows } = await api.run("my_customers", {}, { user: { id: "yamada", attrs: { region } } });
  console.log(region, rows);
}
await api.run("my_customers").catch((e) => console.log(e.status, e.message));
await api.run("orders", { from: "2024-04-01" }, { user: { id: "yamada" } }).catch((e) => console.log(e.status, e.message));
await api.close();'
rm api/my_customers.sql
cd ../..
```

### 行レベル制御（開発サーバーで、この人として見る）

`vite.config.ts` の `devbi({ devUsers })` に書いた人として、開発サーバーの API を読む画面です（[リファレンス](reference.md#開発サーバーでこの人として見るdevusers)）。見本は、`api/orders.sql` が `:user.region` で絞る小さなプロジェクト（`examples/sales/e2e/rls/`）です。`examples/sales` で `pnpm exec vite --config e2e/rls.vite.config.ts` を動かし、<http://127.0.0.1:5180> を開きます。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 204 | 開いたまま、何も選ばない | 右上に「表示する利用者 （ログインなし）」。タイルに「API の orders を読めません（401）: ログインしていません（開発サーバーのダッシュボードの右上の『表示する利用者』で選びます）」 |
| 205 | 「表示する利用者」で `yamada（CORP\yamada・営業・region 関東）` を選ぶ | ページが読み込み直され、「担当の売上」が ¥72,393,280、「地域別」は関東だけ。「全社の地域別」（`-- access: all`）は 6 つの地域が全部出る。ターミナルに `devbi: CORP\yamada api/orders.sql: 2,322 行、… ms` |
| 206 | `suzuki` を選び、次に `sato` を選ぶ | suzuki は ¥42,290,840 で近畿だけ。sato は「API の orders を読めません（403）: 利用者 sato に属性 region がありません（api/orders.sql の :user.region）」 |
| 207 | 開発サーバーを止め、`pnpm exec vite --config e2e/rls.vite.config.ts --host` で動かし直して、同じネットワークのスマホかほかのパソコンで、ターミナルに出た Network の URL を開き、yamada を選ぶ | 「…ログインしていません（『表示する利用者』は、開発サーバーを動かしているパソコンで開いたページからだけ使えます）」。このパソコンで開いたページでは今までどおり読める |
| 208 | yamada を選んだまま、同じブラウザでもう一つタブを開いて suzuki を選び、前のタブに戻る | 前のタブも読み込み直され、「表示する利用者」が suzuki になり、近畿だけ（前のタブに yamada の行が残らない） |

### 行レベル制御（devbi-check・devbi-inspect で確かめる）

行レベルのモードのプロジェクトを、`devUsers` の人として確かめます（[リファレンス](reference.md#行レベル制御のプロジェクトを確かめる)）。`pnpm build` のあと、`examples/sales` のフォルダで動かします。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 209 | `pnpm exec devbi-check --dir e2e/rls` | 最初の行が「行レベルのモードです（access/ フォルダがあるため）。データは読んでいません（devUsers を書くか --as を付けます）」。指標ファイルとタイル kpi-revenue・region は「確かめていません（… ログインした人が要ります …）」で、注意 1 件。`examples/sales/vite.config.ts` の `devbi()` は `e2e/rls` を指さないので、`devUsers` を読まない |
| 210 | `pnpm exec devbi-check --dir e2e/rls --config e2e/rls.vite.config.ts` | 「データを yamada・suzuki・sato として流しました」。`models/my_sales.metrics.yaml（yamada として）: 2,322 行`、`（suzuki として）: 1,325 行`、sato は「確かめていません（sato は API の orders を読めません: 利用者 sato に属性 region がありません …）」。ダッシュボードも人ごとに 3 つ。最後に「⚠ models/my_sales.metrics.yaml: sato として: 確かめていません: …」と「エラー 0 件、注意 1 件」 |
| 211 | `pnpm exec devbi-check --dir e2e/rls --config e2e/rls.vite.config.ts --as suzuki --values 3` | 「データを suzuki として流しました」。`kpi-revenue: 売上 ¥42,290,840`、`region: 地域 近畿、売上 ¥42,290,840`。最後に「問題はありません」。`--as tanaka` にすると「devUsers に tanaka がありません（e2e/rls.vite.config.ts にあるのは yamada・suzuki・sato）」で終了コード 2 |
| 212 | `pnpm exec devbi-inspect --dir e2e/rls --config e2e/rls.vite.config.ts --as yamada my_sales`、次に `--config` と `--as` を外して同じコマンド | 1 つ目は「2,322 行、9 列」で、地域は「1 種類 関東 (2,322)」。2 つ目は「API の orders を読んでいません: 行レベルのモードなので、ログインした人が要ります。…」 |
| 213 | `pnpm exec vite --config e2e/rls.vite.config.ts` を動かしたまま、別のターミナルで `pnpm exec devbi-check --dir e2e/rls --config e2e/rls.vite.config.ts --as yamada --url http://127.0.0.1:5180/` | 2 行目に「置いた先 http://127.0.0.1:5180/: ログインが要る API です（行レベルのモードで動いています）」。開発サーバーを止めて `pnpm serve`（行レベル制御を使っていないサンプルの `devbi-serve`）を動かし、`--url http://localhost:8080/` にすると、「✗ --url: http://localhost:8080/api/schema が、ログインしていない人に SQL の一覧を返しました。置いた先は行レベルのモードで動いていません …」で、終了コード 1 |

### 行レベル制御（devbi-serve で、前のサーバーから受け取る）

前に置いたサーバー（IIS・nginx）がヘッダーで渡すユーザー名で、`devbi-serve` が人ごとに行を返すかを確かめます（[リファレンス](reference.md#前のサーバーからユーザー名を受け取るdevbi-serve)）。前のサーバーの代わりに curl でヘッダーを付けます。`pnpm build` のあと、`examples/sales` のフォルダで、見本の小さなプロジェクトをビルドして動かします。

```sh
pnpm exec vite build --config e2e/rls.vite.config.ts
pnpm exec devbi-serve --dir e2e/rls --user-header X-DevBI-User
```

| # | すること | 期待する結果 |
| --- | --- | --- |
| 214 | 起動したときのターミナル | 「ログインした人: 127.0.0.1・::1 からのリクエストの X-DevBI-User。行レベルのモードです」 |
| 215 | 別のターミナルで `curl -s http://127.0.0.1:8080/api/schema`、次に `curl -s -H 'X-DevBI-User: CORP\yamada' http://127.0.0.1:8080/api/schema` | 1 つ目は `{"error":"ログインしていません（前のサーバーから X-DevBI-User が届いていません）","access":1}`。2 つ目は SQL の一覧と、最後に `"access":1,"user":{"id":"CORP\\yamada"}` |
| 216 | `curl -s -o /dev/null -w "%{http_code}\n" -H 'X-DevBI-User: CORP\yamada' -H 'Content-Type: application/json' -d '{"name":"orders","params":{"from":"2024-04-01"}}' http://127.0.0.1:8080/api/query` | `200`。`devbi-serve` のターミナルに `CORP\yamada api/orders.sql: 2,322 行、… ms`（関東の行だけ。地域は `e2e/rls/access/user.sql` から） |
| 217 | 216 の `CORP\yamada` を `CORP\sato` にする（`-o /dev/null -w …` を外す） | `{"error":"利用者 CORP\\sato に属性 region がありません（api/orders.sql の :user.region）"}`（`access/user.sql` にいない人） |
| 218 | `curl -s -H 'X-DevBI-User: a' -H 'X-DevBI-User: b' http://127.0.0.1:8080/api/schema`、次に `curl -s -H 'X-DevBI-User: a, b' http://127.0.0.1:8080/api/schema` | 1 つ目は `{"error":"X-DevBI-User が 2 つあります。前のサーバーは、ブラウザから来た X-DevBI-User を上書きします（足しません）"}`、2 つ目は `{"error":"X-DevBI-User の値に , があります（2 つの値を 1 行にしたもののようです）。…"}`。ターミナルに「リクエストを断りました: …」 |
| 219 | `devbi-serve` を止め、`--trusted-proxy 10.0.0.1` を足して動かし直し、215 の 2 つ目を 2 回 | 2 回とも `{"error":"ログインしていません（このサーバーは、前に置いたサーバーを通して開きます）","access":1}`。ターミナルには「X-DevBI-User を使いませんでした（127.0.0.1 は --trusted-proxy にありません）。…」が 1 回だけ |
| 220 | `devbi-serve` を止め、`printf s3cret > /tmp/devbi-secret` のあと、`--trusted-proxy` の代わりに `--proxy-secret-file /tmp/devbi-secret` を付けて動かし直す。215 の 2 つ目と、それに `-H 'X-DevBI-Proxy-Secret: s3cret'` を足したもの | 1 つ目は「…前に置いたサーバーを通して開きます」、2 つ目は 215 と同じ `"user":{"id":"CORP\\yamada"}` |

### 行レベル制御（ASP.NET（C#））

ASP.NET Core と WebForms の API が、ログインした人（`HttpContext.User`）を利用者として受け取るかを確かめます（[リファレンス](reference.md#aspnetcでログインした人を渡す)）。55 の SQL Server と .NET 10 SDK を使います。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 221 | `DEVBI_TEST_MSSQL=mssql://sa:DevBI_test1@127.0.0.1:1433/master dotnet test dotnet/DevBI.sln --filter "FullyQualifiedName~User"` | `Passed!` と出て、`Failed: 0, Passed: 10`（SQL Server で人ごとの行と `access/user.sql`（日付の列も）、ASP.NET Core の `HttpContext.User` と `user:`、形の違う利用者の断り方など、名前に User を含むテスト）。`:user.`・`-- roles:`・`-- access:` の読み方が Node と同じことは、59 の `ParityTests` が確かめる |
| 222 | 55 のコマンドの前に `DevBI__RequireUser=true` を足して起動し（PowerShell では `$env:DevBI__RequireUser="true"`）、<http://127.0.0.1:4179/api/schema> と <http://127.0.0.1:4179/#/sales-db> を開く | `{"error":"ログインしていません","access":1}`。タイルにも「API の orders を読めません（401）: ログインしていません」。見本にはログインがないので、行レベルのモードではだれにも行を返さない |
| 223 | （Windows の IIS があるとき）WebForms のアプリで `RequireUser = true` にし、IIS で Windows 認証をかけて、`~/App_Data/devbi/api/` に `SELECT :user.id AS 見ている人` だけの `whoami.sql` を置く。ダッシュボードのページを開いたまま、ブラウザの開発者ツールのコンソールで `(await fetch("Scripts/devbi/api/query", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({name: "whoami"})})).status` | `200`（ログインした人として読めた）。`DevBIOptions.Log` に渡したログに `CORP\<自分> api/whoami.sql: 1 行、… ms`。IIS の Windows 認証を外して匿名認証にすると `401` |

### 行レベル制御（Next.js で、アプリのログインから渡す）

Next.js のアプリ（`examples/nextjs`）の「担当の売上」で、アプリのセッションから利用者を渡します（[リファレンス](reference.md#nextjs-でログインした人を渡す)）。ログインは、パスワードなしで人を選ぶだけの見本のものです。ダッシュボードは `examples/sales/e2e/rls` のもので、`pnpm example:build` が一緒にビルドします。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 224 | `pnpm example:nextjs` のあと、<http://127.0.0.1:3000/> の上の帯の「担当の売上（ログイン）」を押す | 「山田（関東の担当）としてログイン」「鈴木（近畿の担当）としてログイン」「田中（中部の担当）としてログイン」「佐藤（担当の地域なし）としてログイン」の 4 つのボタン。ダッシュボードはまだ出ない |
| 225 | 「山田（関東の担当）としてログイン」を押す | 「山田（関東の担当）（CORP\yamada）でログインしています」。「担当の売上」が ¥72,393,280、「地域別」は関東だけ、「全社の地域別」（`-- access: all`）は 6 つの地域。ターミナルに `[devbi-rls] CORP\yamada api/orders.sql: 2,322 行、… ms` |
| 226 | 「ログアウト」を押し、「鈴木（近畿の担当）としてログイン」を押す。次にログアウトして田中、もう一度ログアウトして佐藤でログインする | 鈴木は ¥42,290,840 で近畿だけ（山田の行は残らない）。田中は ¥33,850,780 で中部だけ（`access/user.sql` にいない人。地域はアプリのセッションから）。佐藤はタイルに「API の orders を読めません（403）: 利用者 CORP\sato に属性 region がありません（api/orders.sql の :user.region）」 |
| 227 | 別のターミナルで `curl -s http://127.0.0.1:3000/devbi-rls/api/schema`、次に `curl -s -b 'portal_session=yamada.AAAA' http://127.0.0.1:3000/devbi-rls/api/schema` | 2 つとも `{"error":"ログインしていません（ポータルの「担当の売上（ログイン）」からログインします）","access":1}`（サーバーが署名していない Cookie は、だれでもない）。61〜63 の「売上」と「日次集計」は、今までどおりログインなしで出る |

### 管理画面（devbi-catalog）

このリポジトリの DevBI のプロジェクトを、管理画面で見ます（[リファレンス](reference.md#管理画面devbi-catalog)）。管理画面は、作業フォルダではなくコミットした中身を読むので、変えたものを見るときはコミットしてから作り直します。

| # | すること | 期待する結果 |
| --- | --- | --- |
| 228 | `pnpm catalog --open` | 最後に `catalog/index.html: プロジェクト 3、ダッシュボード 12、変更 …、問題 0（main の …）` と出て、ブラウザで管理画面が開く。上に、青い帯で「DevBI のリポジトリ（公開している OSS）の管理画面を、見本として…」の 2 行（`devbi-catalog.yaml` の `notice`）。左に「全体」「変更の履歴」と、プロジェクトの `examples/oss`・`examples/sales`・その下の `examples/sales/e2e/rls`（`packages/create-devbi/template` は `exclude` で出ない） |
| 229 | 「全体」の数とプロジェクトの一覧 | プロジェクト 3、ダッシュボード 12、問題 0。一覧の名前は設定の `title`（「売上のサンプル」「担当別の売上（行レベル制御のテスト）」「ライブデモ（npm と GitHub の数）」）。「最近の変更」に、main に入った PR が新しい順に並び、`#43` のような番号は GitHub の PR へのリンク |
| 230 | 左の「売上のサンプル」を押し、タブを順に押す | 「ダッシュボード」に `#/sales` など 10、「指標ファイル」「SQL」（`api/*.sql` と、どのダッシュボードが使うか）「書き込み」（`actions/*.sql`。380）「データのファイル」「行レベル制御」「変更の履歴」。タブを変えると URL の `tab=…` が変わり、ブラウザの「戻る」で前のタブに戻る |
| 231 | 「ダッシュボード」のタブで `#/sales` を押す | タイルの並び（小さな図）、つながり（タイル → 指標ファイル → `data/sales.xlsx`）、タイルの一覧、変更の履歴。下の「直すとき」が「リポジトリの `examples/sales` で `pnpm run dev` を実行して、開発サーバーを開く」「`http://localhost:5173/#/sales` を開いて「編集」」で、「コマンドと URL は `examples/sales/vite.config.ts` と package.json から読みました」 |
| 232 | `examples/sales/e2e/rls` の `#/my-sales` を開く | 「直すとき」が「`examples/sales` で `pnpm exec vite --config e2e/rls.vite.config.ts`」と「`http://127.0.0.1:5180/#/my-sales`」（`e2e/rls.vite.config.ts` の `root`・`dir`・`server.port` から） |
| 233 | 左の「変更の履歴」で、プロジェクトに `examples/sales`、人に自分の名前、期間に「90 日」を選ぶ | 選ぶたびに一覧が絞られ、URL の `#/history?project=…&author=…&days=90` が変わる。その URL を別のタブに貼っても同じ絞り方で開く |
| 234 | 「ライブデモ（npm と GitHub の数）」の見出しの「本番で開く」と、`#/oss` の行の「本番」 | <https://ishibashi0112.github.io/devbi/demo/> と、その `#/oss` が新しいタブで開く（設定の `site`） |
| 235 | `catalog/index.html` をテキストエディタで開き、`DEVBI_DB` と `sqlite:db` を探す | `DEVBI_DB` は変数の名前とデータベースの種類（`sqlite`）だけで、`.env` の URL（`sqlite:db/sales.sqlite`）は入っていない |
| 236 | 公開したサイト <https://ishibashi0112.github.io/devbi/> の上の「開発」→「このリポジトリの管理画面」 | <https://ishibashi0112.github.io/devbi/catalog/> で、228 と同じ管理画面が開く（`.github/workflows/pages.yml` が毎朝と main に入るたびに作る）。`pnpm docs:dev` では 404 |
| 237 | `pnpm example:serve` で <http://localhost:8080/embed-demo.html> を開き、開発者ツールの「ネットワーク」で `devbi-view` を探す。「レポート」で「売上ダッシュボード」を選び、地域を 1 つクリックする | 開いたときに `devbi-view.txt?project=examples%2Fsales&dashboard=sales-db&via=embed` が 1 回（`200`）。選び直すと `dashboard=sales` でもう 1 回。地域のクリックでは増えない。<http://localhost:8080/#/sales> では `via=app`（`examples/sales/vite.config.ts` の `views: true`。[閲覧数](reference.md#閲覧数views)）。`pnpm example:dev` の開発サーバーでは出ない |
| 238 | ターミナルで `printf '#Fields: date time cs-method cs-uri-stem cs-uri-query cs-username sc-status\n%s GET /devbi-view.txt project=examples%%2Fsales&dashboard=sales&via=app CORP\\yamada 200\n' "$(date -u '+%F %T')" > /tmp/u_ex.log`（IIS のログの 1 行の見本）のあと、`pnpm catalog --open --access-log /tmp/u_ex.log` | 最後の行に `、閲覧 1（ログ 1 ファイル）、問題 0`、その下に `閲覧数のメモ: ログは <今日> からなので、90 日の数はそれより後の分だけです`。「全体」に「この 30 日の閲覧 1」と「閲覧数」の欄（`#/sales` が 1 回・1 人）、「見ておきたいもの」に「開かれていない」は出ない（ログが 30 日より短いので）。`examples/oss` の `#/oss` の画面の「閲覧数」は「このプロジェクトの閲覧は、読んだアクセスログにありません」。`#/sales` の画面に「閲覧数」（この 7 日 1 回・1 人、棒が 1 本、「開かれた場所（ログの全期間）: ダッシュボードのサイト 1 回」）。[閲覧数](reference.md#ログを数える--access-log) |

## 4. 自分の Excel で試す

会社の Excel でも試せます。**ファイルは PC の外に出ません**（ブラウザはこの PC の開発サーバーから読むだけで、作ったファイルは git にも入りません）。

```sh
pnpm try-xlsx ~/Desktop/売上一覧.xlsx --sheet 明細
```

- Excel を `examples/sales/data/local/` にコピーし、列の型を見て `models/local_〜.metrics.yaml` と `dashboards/local_〜.dash.json` の下書きを作ります。
- 文字の列は軸、数値の列は合計（単価や率は平均）、日付の列は期間になります。金額・売上らしい列が主役になります。
- 最後に表示される URL（`http://localhost:5173/#/local_売上一覧` など）を開きます。開発サーバーは別のターミナルで `pnpm example:dev`。
- 下書きの yaml / json は自由に直してください。保存するとすぐ反映されます。エディタでの補完（上の 22〜25）も効きます。

ターミナルに出る「シート・行数・列名と型・入っている行数・種類の数」には**値が入っていない**ので、そのまま共有できます。これを貼ってもらえれば、候補 A のサンプルデータを同じ形で作れます。

うまく読めないとき:

- 表の上に表題や空行がある → `model` の `read_xlsx(...)` に `range = 'A3:K5000'` のように表の範囲を足す
- 見出しが 2 段になっている、セルが結合されている → いまは 1 段の見出しだけ読めます。1 段にしたコピーで試してください
- `.xls` / `.xlsm` → Excel で `.xlsx` に保存し直す

## 5. 自動テスト

```sh
pnpm test        # 指標 → SQL、xlsx、書式（DuckDB Node で実際に SQL を流す）、API（SQLite）。パッケージのソースを直接読むので、ビルドは要らない
pnpm e2e         # パッケージとサンプルをビルドして devbi-serve で開き、ブラウザ（Playwright）で上の主な操作を確認。GUI エディタは Vite の開発サーバーで、サンプルのコピー（examples/sales/e2e-work/）を相手に確認
pnpm e2e:nextjs  # Next.js の見本（examples/nextjs）を next start で開いて確認
pnpm example:check  # サンプルの指標とすべてのタイルのクエリをデータに流して確認（上の 103）
pnpm check:packed  # パッケージを npm に出す形に固め、create-devbi で作ったプロジェクトに npm と pnpm で入れて確認（上の 95）
dotnet test dotnet/DevBI.sln   # C# の見本（.NET 10 SDK があるとき）
```

`pnpm e2e` は初回だけ `pnpm --filter devbi-example-sales exec playwright install chromium` でブラウザを入れます。

## いまの制限（v0）

- GUI エディタでは、タイルの配置、設定欄（種類・見出し・データ・表示、ダッシュボードの見出しなど）、新しいダッシュボード、組み込みのタイルを .tsx に書き出す「コードにする」ができます。編集は、開発サーバーを動かしているパソコンのブラウザで、タイルを並べる部分の幅が 640px 以上あるときにできます
- 自作タイルのファイル（`export const query` のあるもの）を直すと、ページ全体を読み込み直します（そのタイルだけの差し替えにはなりません）

- グラフの棒や点はマウス・タップでしか選べません（キーボード操作は未対応。リストとチップはキーボードで操作でき、表はセルを矢印キーで動かして Enter かスペースで選べ、Alt+↓（Mac は Option+↓）で列のメニューを開けます）
- 探索（`explore`）のタイルは、最初に出すときに Perspective（JS 約 420KB・CSS 約 110KB と WebAssembly 約 3.2MB）を読みます。タイルの中で変えた並べ方は保存しません（開き直すと `layout` に戻る）。明細は新しいほうから 100,000 行まで（`query.limit` で変える）で、ブラウザのメモリに乗る分だけです。合計の行の「TOTAL」と集計の名前（sum など）は Perspective の英語のままです
- 初回の読み込みが重めです。重いのは DuckDB-wasm（約 34MB、圧縮して 8.5MB）で、2 回目以降はブラウザのキャッシュから読みます。画面の JavaScript は最初に約 440KB を読み、グラフ（約 280KB）、表（約 290KB と CSS 約 79KB）、DuckDB を動かす部分（約 220KB）は使うときに別のファイルとして読みます
- `dist/` を新しいビルドで置き換えたときは、開いたままのページを読み込み直してください。まだ読んでいなかったグラフなどのファイルが見つからず、タイルに「ページを読み込み直してください」と出ます
- Parquet は DuckDB の拡張をインターネットから取りに行きます。社内で外に出られないときは xlsx / CSV で試してください
- `devbi-serve` は、SQL Server の Windows 認証（統合認証）にはまだつなげません（SQL Server 認証のユーザーで試してください）。Windows 認証は ASP.NET（C#）の見本でつなげます。C# の見本は SQL Server だけで、スナップショットは作りません
- スナップショットは Arrow の形で保存します（handoff では Parquet でしたが、DuckDB-wasm が Parquet の拡張をインターネットから取りに行くため）。時刻はサーバーの時計で、`devbi-serve` が止まっていた間の分は、次に起動したときに作ります
- どの SQL をスナップショットから読むかは、ビルドしたときに決まります。`-- snapshot:` の行を足したり消したりしたら、ビルドし直してください（ファイルが見つからないときは、API から読みます）
- `pnpm build` は `dist/` を作り直すので、スナップショットも消えます。`devbi-serve` は次に開かれたときに作り直しますが、IIS などに静的に置くときは、ビルドのあとに `devbi-snapshot` を動かしてください
- 埋め込みの `devbi-embed.js` は、ビルドしたときだけできます（開発サーバーの <http://localhost:5173/embed-demo.html> では出ません）。埋め込むページとほかのオリジンから配るときは CORS の設定が要ります（[リファレンス](reference.md#5-サーバーの設定)）
- 埋め込んだダッシュボードには、ページの CSS のうち要素の名前だけの指定は入りませんが、ID・クラス・疑似クラスの付いた指定（`#main td { … }`、`tr:nth-child(odd) td { … }`）は入ります（Shadow DOM での完全な切り離しはしていません）
- `read_api` のパラメーターは metrics.yaml に固定で書きます。期間を変えたときにデータベースから読み直す仕組みはまだありません。読む行は 100 万行までで、それより多いときは SQL の WHERE で絞ります
