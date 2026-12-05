# SQL データセットを表に繋ぐ（設計）

状態: 設計（実装はまだ）。2026-11-23 作成、同日に利用者が [14 章](#14-決めたこと)を決めた。
関連: 行レベル制御の設計（`docs/design/row-level-security.md`、PR #29）。パラメーターの予約名 `:user.*`、権限の確かめ、スナップショットの扱いはそちらに合わせる（[9 章](#9-守りと行レベル制御)）。

このファイルはドキュメントサイトのページにはならない（`docs/` の下のフォルダは載せない）。実装した分は、その PR で [reference.md](../reference.md) と [manual-check.md](../manual-check.md) に書く。

## 1. 何を作るか

SSRS（SQL Server Reporting Services）のように、

1. SQL を名前を付けて「データセット」として置き、
2. タイル（まず表）に「このデータセット」と書けば、
3. DevBI が SQL の列とパラメーターを読み取り、パラメーターの入力欄と表を出す。

表には spreadsheet-grid（作者のライブラリ、MIT）を使う。SSRS の表（Tablix）は HTML を描いて終わりだが、こちらは画面の中で並べ替え・列ごとの絞り込み・グループと小計・合計・範囲を選んで Excel へのコピー・100 万行のスクロールができる。ここを差別化の中心に置く。

ねらいの形（いちばん短い書き方）:

```sql
-- api/order_lines.sql
-- 受注の明細。受注日が :from から :to の前まで、選んだ地域のもの。
-- param: from date label=受注日（から） default=month_start
-- param: to date label=受注日（まで） default=tomorrow
-- param: regions text[] label=地域 values=regions default=all
-- key: 受注番号, 行番号
SELECT o.order_date AS 受注日, o.order_no AS 受注番号, l.line_no AS 行番号, c.name AS 顧客, c.region AS 地域,
       p.name AS 商品, l.qty AS 数量, l.qty * l.unit_price AS 金額
  FROM orders o
  JOIN order_lines l ON l.order_no = o.order_no
  JOIN customers c ON c.id = o.customer_id
  JOIN products p ON p.id = l.product_id
 WHERE o.order_date >= :from AND o.order_date < :to
   AND c.region IN (:regions)
```

```json
{ "id": "lines", "type": "table", "x": 0, "y": 0, "w": 12, "h": 8, "title": "受注明細",
  "query": { "dataset": "order_lines" } }
```

これだけで、ダッシュボードの見出しの下に「受注日（から）」「受注日（まで）」「地域」の入力欄が出て、値を変えるとサーバーが SQL を実行し直し、表が入れ替わる。

## 2. SSRS の流れと、いまの DevBI

### 2.1 SSRS

| SSRS | 中身 |
| --- | --- |
| データソース | 接続先（共有できる） |
| データセット（共有データセット `.rsd`） | SQL とクエリのパラメーター（`@from`）。フィールド（列）はクエリから自動で決まる |
| レポートのパラメーター | 型、表示名、既定値、候補の一覧（別のデータセットから）、複数の値、NULL を許す、隠す。候補の一覧は前のパラメーターに連動できる（カスケード） |
| Tablix（表） | データセットに結び付ける。行グループと小計、並べ替えのボタン、表示の切り替え（開閉） |
| 実行 | パラメーターを入れて「レポートの表示」で、サーバーが SQL を実行して描く。ページに分けて出す |
| そのほか | ドリルスルー（行から別のレポートへ値を渡す）、サブレポート、購読（メール配信）、印刷向けのページのレイアウト、URL にパラメーターを書いて開く |

### 2.2 いまの DevBI にあるもの

- `api/<名前>.sql`: サーバーに置く SELECT 1 文。`:名前` がパラメーター、`-- connection:` で接続先、`-- snapshot:` で毎朝のファイル。書き込みにつながる文は通さず、読み取りだけの形で実行する（PostgreSQL・Oracle・MySQL は読み取り専用のトランザクション、SQL Server は毎回ロールバックするトランザクション、SQLite は読み取り専用で開く）。コードの中でもこれを `Dataset` と呼んでいて、`GET api/schema` は `datasets` を返す。つまり **SSRS の共有データセットにあたるものは、もうある**。
- `read_api('<名前>', from = '2024-04-01')`: metrics.yaml の `model` から読む。パラメーターは**書いた値で固定**。ページを開くと 1 回だけ読み、あとはブラウザの DuckDB-wasm で集計する。
- ブラウザは `api/schema` を読まない。どの `read_api` をスナップショットから読むかは、ビルドのときに `@devbi/vite` が `api/*.sql` を読んで埋め込む。
- `table` タイル: spreadsheet-grid（`/lite` に列メニューと列幅の自動調整だけ）。中身は指標ファイルの集計の結果か、`query.sql`（ブラウザの DuckDB の SQL）の結果。
- `query.sql` / `query.malloy`: 指標ファイルの行（明細）を、ブラウザの中で SQL / Malloy で集計する。

### 2.3 足りないもの

| SSRS にあるもの | いまの DevBI | 足りないもの |
| --- | --- | --- |
| データセット | `api/<名前>.sql` | パラメーターの型・表示名・既定値・候補・複数の値 |
| フィールド（列）の自動 | 実行した結果の Arrow の列 | 実行する前に列が分からない（エディタで列を選べない、`devbi-check` で列名を確かめられない） |
| レポートのパラメーター | なし（`read_api` に値を書くだけ） | 入力欄、値を変えたら読み直す、URL・埋め込みから値を渡す |
| 表をデータセットに結ぶ | SQL → metrics.yaml（指標が 1 つは要る）→ dash.json の 3 段 | データセットを直接タイルに書けない |
| 大きな結果 | 全部をブラウザへ（上限 100 万行） | サーバーで絞ってページごとに読む形 |
| 行グループと小計 | `pivot` タイル | 表の中のグループと小計、合計の行（spreadsheet-grid にはある） |
| ドリルスルー | なし | 行をクリックして別の表のパラメーターに入れる |

### 2.4 SQL を書ける場所の整理

この設計で、SQL を書く場所は 3 つになる。混ざらないように役目を分ける。

| 場所 | どこで動く | 何の SQL | 何に使う |
| --- | --- | --- | --- |
| `api/<名前>.sql`（データセット） | サーバー（社内の DB） | その DB の SQL | DB から行を取る。パラメーターで DB 側で絞る。**表に直接つなぐのはこれ** |
| metrics.yaml の `model` | ブラウザ（DuckDB-wasm） | DuckDB の SQL | ファイルや `read_api` の行をまとめて 1 つの表にする。指標と軸の元 |
| タイルの `query.sql` | ブラウザ（DuckDB-wasm） | DuckDB の SQL | 指標ファイルの行を、名前では言えない形で集計する |

## 3. 全体の形

```
api/order_lines.sql ── -- param: の行（型・表示名・既定値・候補）
        │                -- key: の行（行を見分ける列）
        │
        ├─ ビルドのとき（@devbi/vite）: パラメーターの定義をダッシュボードに埋め込む
        │        ▼
        │   ブラウザ: パラメーターの欄を作る（dash.json の params で上書き）
        │        │ 値が決まる・変わる
        │        ▼
        ├─ POST api/query {name, params} ◀── 表（ブラウザで持つ）: 結果を全部受け取り、grid が並べ替え・絞り込み・小計
        └─ POST api/rows  {name, params, start, end, columnFilters, sort, globalText} ◀── 表（サーバーで絞る）: 見えている分だけ
                 │
                 ▼
サーバー: `-- param:` で値を検査 → データセットの SQL（中に :user.* の行レベル制御）→ 表の絞り込み・並べ替え・ページ → 読み取りだけで実行 → Arrow
```

パラメーターの定義は、スナップショットの一覧と同じく**ビルドのときに埋め込む**（ページを開くたびに `api/schema` を読みに行かない）。理由: 往復が 1 つ減る、API を置かずにスナップショットを静的に配る形でも欄が作れる、今のブラウザの作りと同じ。サーバーも同じ `-- param:` を読んで値を検査する（ブラウザの検査は使い勝手のため、守りはサーバー）。ビルドのあとにサーバーの SQL ファイルを書きかえると、今のスナップショットの一覧と同じく、ビルドし直すまで欄は古いまま（サーバーの検査で違いはエラーになる）。

## 4. データセット（`api/<名前>.sql`）

### 4.1 `-- param:` の行

`-- connection:` と `-- snapshot:` と同じく、ファイルの先頭のコメント（最初の SQL の文字より前）に書く。1 つのパラメーターに 1 行。

```sql
-- param: from date label=受注日（から） default=month_start
-- param: regions text[] label=地域 values=regions default=all
-- param: customer integer label=顧客 optional
-- param: status text label=状態 values=statuses default=受付
```

- 形: `-- param: <名前> <型> <キー>=<値> …`。値に空白を入れるときは `label="受注日 から"` と `"` で囲む。
- `<名前>` は SQL の `:名前` と同じ（大文字と小文字は区別しない）。SQL にない名前を書く、型を書かない、同じ名前を 2 回書く、知らないキーを書くのはエラー（何行目の何が違うかを出す）。
- `-- param:` を書かないパラメーターは、いまと同じ（型なし。文字・数値・真偽・null をそのまま渡す）。入力欄は文字の欄になる。
- 名前が `user.` で始まるものと、行レベル制御を使うプロジェクトでは名前が `user` そのものも、書けない（行レベル制御の予約名。先頭の `user` は大文字と小文字を問わない。[9 章](#9-守りと行レベル制御)）。`user_id`、`username` などは今までどおり使える。
- `-- param:` と `-- key:` の行は、`-- connection:` などと同じく `api/schema` の説明文には出さない。

| キー | 中身 |
| --- | --- |
| `label` | 入力欄の名前。既定はパラメーターの名前 |
| `default` | 既定値（[4.5](#45-既定値)） |
| `values` | 候補の一覧を出すデータセットの名前（[4.4](#44-候補の一覧と連動)） |
| `optional` | 空でもよい。空のときは NULL を渡す。書かなければ、値が入るまで表を出さず「受注日（から）を入れてください」と出す。複数の値（`[]`）には付けられない |
| `hidden` | 入力欄を出さない（URL・埋め込み・クリックからだけ入る） |

今の `api/*.sql` と `read_api` はそのまま動く。ただし、先頭のコメントに説明として `-- param: …` や `-- key: …` で始まる行を書いていたファイルは、指示として読まれて（形が違えば）エラーになる。v0 の変更として reference と変更の一覧に書き、`devbi-check` がその行を指して知らせる。

別ファイル（`api/<名前>.yaml`）に書く案も考えたが、SQL と 2 つのファイルがずれやすいので、1 つのファイルに書く（[14 章](#14-決めたこと)の 1）。

### 4.2 型と値の渡し方

| 型 | 入力欄 | ブラウザから送る値 | サーバーの検査 |
| --- | --- | --- | --- |
| `text` | 文字の欄（候補があれば選ぶ欄） | 文字 | 長さの上限（4,000 文字） |
| `integer` | 数の欄 | 数 | 整数か |
| `number` | 数の欄 | 数 | 有限の数か |
| `date` | 日付の欄 | `'2026-04-01'` | 日付として読めるか |
| `datetime` | 日時の欄 | `'2026-04-01T09:00'`（時差なし） | 日時として読めるか |
| `boolean` | チェック | `true` / `false` | 真偽か |

- サーバーは、ブラウザの値を型で検査してから渡す。型に合わない値は 400 と日本語のメッセージ。metrics.yaml の `read_api('orders', from = '2024-04-01')` の値も同じ検査を通る。
- 型を書いたパラメーターは、DB にも型付きで渡す。
  - PostgreSQL: 今は型を付けずに渡していて、`:customer IS NULL OR …` のように型の決まらない場所が先に来ると「could not determine data type of parameter $1」になる。型を書いたパラメーターは、出てくる場所ごとに `$1::integer`（`date`、`timestamp`、`text`、`numeric`、`boolean`、`bigint`）と書いて渡す。
  - 日付をドライバーにどの形で渡すか（文字か、ドライバーの日付の型か）は DB ごとに決める。Oracle の Thin モードは JavaScript の日付をサーバーの時差で読む問題がある（[reference.md の Oracle の注意](../reference.md#接続先)）ので、`NLS_DATE_FORMAT` に合わせた文字で渡す案が有力。5 つの DB のテストで決める。
- 真偽は、Oracle と SQLite には今と同じく `1` / `0` で渡す。

### 4.3 複数の値（`text[]` など）

型に `[]` を付けると複数の値。SQL では `IN (:regions)` の形でだけ使える（それ以外の場所に書くと、読み込むときにエラー）。

- サーバーが値の数だけ広げる: `IN (:regions)` → `IN (?, ?, ?)`（PostgreSQL なら `$2, $3, $4`）。値はすべてパラメーターで渡し、SQL に値を書き込まない。
- 1 つも選ばないことはできない（`IN ()` は書けないので）。必須のパラメーターと同じく、選ぶまで表を出さず「地域を 1 つ以上選んでください」と出す。
- 「すべて」は候補の値を全部送る（SSRS の「すべて選択」と同じ）。つまり、その列が NULL の行と、候補にない値の行は出ない。NULL の行も出したいとき、候補が多いときは、複数の値のパラメーターにせず、`optional` の 1 つの値（`(:customer IS NULL OR c.id = :customer)`）か、パラメーターで絞らない SQL にする。reference にこの書き方を載せる。
- 上限は 1 つの文の全体で数える。SQL Server は 1 つの文のパラメーターが 2,100 まで、Oracle は 1 つの `IN` が 1,000 まで。MySQL と SQLite は `?` を出てくる場所ごとに使うので、同じパラメーターを 2 か所に書くと 2 つ分になる。DevBI は、1 つの `IN` を 1,000 まで、文の全体（表の絞り込みの値も含む）を 2,000 までにし、超えるときは「候補を絞るか、すべてのときはこのパラメーターを使わない SQL にしてください」と出す。
- リクエストの本文は今 64 KB まで。複数の値を送る口は 256 KB にし、それを超えるときはブラウザが送る前に知らせる。

### 4.4 候補の一覧と連動

`values=regions` は、`api/regions.sql` の結果を候補にする。1 列目が値、2 列目（あれば）が表示名。

```sql
-- api/regions.sql
-- 地域の一覧（受注のある地域だけ）。
SELECT DISTINCT region AS 値 FROM customers ORDER BY 1
```

- 候補のデータセットにもパラメーターがあれば、同じ名前のパラメーターの値で実行する。たとえば `api/customers_in.sql` が `WHERE region IN (:regions)` なら、地域を変えると顧客の候補が読み直される（SSRS のカスケード）。
- 連動は名前でたどる。輪になる（A の候補が B を使い、B の候補が A を使う）とエラー。
- 上の値が変わって、下の値が候補から外れたら外す（既定値があれば既定値に戻す）。
- 候補は 10,000 件まで。超えたら打ち切って「ほかにもあります」と出す。

### 4.5 既定値

| 書き方 | 使える型 | 意味 |
| --- | --- | --- |
| `default=2024-04-01`、`default=10`、`default=受付` | どれでも | その値 |
| `default=today` / `tomorrow` / `yesterday` | `date`、`datetime` | 今日 / 明日 / 昨日（日時なら 0:00） |
| `default=month_start` / `next_month_start` / `previous_month_start` | 同上 | 今月 / 来月 / 先月の 1 日 |
| `default=year_start` / `fiscal_year_start` | 同上 | 今年の 1/1 / 今年度の初日（年度の始まりの月は dash.json の `fiscalYearStart`。既定は 1） |
| `default=today-30` | 同上 | 30 日前（`+` も書ける） |
| `default=all` | 複数の値で `values` のあるもの | 候補の全部 |
| `default=関東,近畿` | 複数の値 | その値（`,` 区切り） |

- `today` などの言葉は日付と日時の型だけ、`all` は候補のある複数の値だけの意味で、ほかの型では書いた文字のまま。候補のある複数の値で、文字の `all` そのものを既定にしたいときは、dash.json の `params` に配列で `["all"]` と書く。
- 「今日」は**見ている人のブラウザの日付**。`date-range` の「最新の月」（データの最終日が基準）とは違う。データベースから取る前なので、データの最終日はまだ分からないため。
- 既定値のないパラメーターは、入れるまで表を出さない（`optional` なら NULL）。

### 4.6 `-- key:` の行

```sql
-- key: 受注番号, 行番号
```

結果の 1 行を見分ける列（結果の列の名前）。次のことに使う。

- 表の行の見分け（行を選んだまま読み直しても、同じ行に選択が残る）。
- サーバーで絞る表（[7.3](#73-サーバーで絞ってページ送りrows-server)）の並べ替えの最後に足す。同じ値の行の並びが毎回同じでないと、ページの境目で行が重なったり抜けたりするため。サーバーで絞る表には `-- key:` が要る（ないと `devbi-check` とタイルでエラー）。並べ替えの列と同じ列は足さない（SQL Server は `ORDER BY` に同じ列が 2 回あるとエラー）。

### 4.7 SQL を読み取る（列とパラメーターの型）

「SQL を解析して表示する」のうち、列の名前と型は、**DevBI が SQL を自前で読むのではなく、データベースに聞く**。5 つの DB の書き方の違い（Oracle の大文字の別名、SQL Server の `[列]`、計算した列の型）を自前で正しく読むのは無理があり、DB に聞けば実際に返る列と同じになるため。

| DB | 結果の列の名前と型 | パラメーターの型 |
| --- | --- | --- |
| SQL Server | `sp_describe_first_result_set`（実行しない） | `sp_describe_undeclared_parameters` |
| PostgreSQL | 今の `limited()` で `LIMIT 0` に包んで実行し、`fields` を読む（`pg_prepared_statements.result_types` は型だけで列名がないので使わない） | `PREPARE` して `pg_prepared_statements.parameter_types` を読み、すぐ `DEALLOCATE`（プールの接続に残さない） |
| Oracle | node-oracledb の `getStatementInfo()`（実行しない） | なし |
| MySQL / MariaDB | mysql2 の `prepare()` の `columns`（実行しない） | なし（数だけ） |
| SQLite | `prepare()` の `columns()`（実行しない） | なし |

- これを「列を聞く」口（`POST api/describe`）として @devbi/server に足す。口を開けるのは開発のときだけ（GUI エディタの列の一覧、`devbi-check` の列名の確かめ、`pnpm gen` の行の型）。`devbi-serve` と C# の見本では口を出さない。
- ページを開いたときの表の列は、いまと同じく返ってきた Arrow の列から決める（聞きに行く往復を増やさない）。サーバーで絞る表で、ブラウザから来た列の名前を照らすための列の一覧は、サーバーが中で（口とは別に）同じ方法で聞き、SQL の文の中身ごとに覚えておく（[8.5](#85-表の絞り込みから-where-へ)）。
- パラメーターの型を DB が教えてくれるとき（SQL Server、PostgreSQL）は、`-- param:` がないパラメーターに「`-- param: from date` と書くと日付の欄になります」と `devbi-check` が教える。勝手に型を決めはしない（書いたものだけが動きを決める）。
- Oracle の桁の指定のない `NUMBER` や SQLite の計算した列のように、型が中身で決まる列は「実行するまで分からない」として扱う。
- 列の名前の照らし方（`-- key:`、`options.columns`、`click`、ブラウザから来る列の名前）: まず同じ名前、なければ大文字と小文字を区別せずに 1 つだけ当たる名前。Oracle の `AS amount` は `AMOUNT` で返るので、`amount` と書いても当たる。2 つ以上に当たるときはエラー。

### 4.8 参考: reylo

[reylo](https://github.com/reylosql/reylo)（MIT）は、`.sql` ファイルを TypeScript から import し、開発用の DB に SQL を prepare させて（実行はしない）、列とパラメーターの型と NULL になりうるかを読み取る道具（2026-11-23 に利用者が共有）。「SQL を自前で読まず DB に聞く」という [4.7](#47-sql-を読み取る列とパラメーターの型) の考え方は同じなので、裏付けとして参考にする。依存はしない。

- 依存しない理由: 対応する DB が PostgreSQL・MySQL（8.0.22 以上）・SQLite だけで、社内で多い SQL Server と Oracle がない。Node 24 以上と TypeScript 7.1（ベータ）の content mapper が要る（DevBI は Node 22 から）。使い方も、アプリの TypeScript から SQL を呼ぶ形で、DevBI の「サーバーが名前で SQL ファイルを実行し、ブラウザは名前と値だけ送る」形と違う。複数の値（`IN` の一覧）もない。
- 取り入れること:
  - **`-- param:` を DB から書き足す**: パラメーターの型を DB が教えてくれるとき（PostgreSQL・SQL Server）は、`devbi-check --write-params`（と GUI エディタのボタン）で、足りない `-- param:` の行を SQL ファイルに書き足す。型は実行のたびに DB に聞くのではなく、書いた行が決める（ビルドする環境に DB がなくても同じ動きになるように）。手で書く手間を減らしつつ、ファイルが正本で git の差分に出る、という今の約束を保つ。
  - **NULL になりうる列**: `describe` で、列が NULL になりうるかも聞く（SQL Server の `is_nullable`、Oracle と MySQL の列の情報、PostgreSQL は元の表の列の `NOT NULL`。外部結合や式は「なりうる」とする）。`pnpm gen` の行の型（`string | null`）と、表の絞り込みに「(空白)」を出すかに使う。
- 同じ SQL ファイルを両方で使えるように、データセットの本体には SQL として正しい書き方だけを使う（パラメーターは reylo と同じ `:名前`。DevBI の指示はコメントの行だけ）。ただし複数の値の `IN (:regions)` は DevBI だけの広げ方。

## 5. ダッシュボードのパラメーター（dash.json の `params`）

### 5.1 書かなくても出る

ダッシュボードのタイルが読むデータセットの `-- param:` から、パラメーターの欄を作る。同じ名前のパラメーターは 1 つの欄にまとめる（明細の表と、地域別の小計の表が同じ `from` を使えば、欄は 1 つ）。

- まとめる 2 つのデータセットで型が違うときはエラー。表示名・既定値・候補・`optional` が違うときは、dash.json の `params` にそのパラメーターを書いて決めるよう、エラーで知らせる。
- `-- param:` のないパラメーター（型なし）と、型のあるパラメーターをまとめるときは、型のあるほうに合わせる。

### 5.2 書いて変える

```json
{
  "title": "受注明細",
  "fiscalYearStart": 4,
  "params": {
    "from": { "label": "期間（から）", "default": "fiscal_year_start" },
    "to": { "label": "期間（まで）", "default": "tomorrow" },
    "regions": { "default": ["関東"] },
    "customer": { "type": "integer", "hidden": true }
  },
  "tiles": [ … ]
}
```

- キーは `-- param:` と同じ（`type`、`label`、`default`、`values`、`optional`、`hidden`）。`type` の複数の値は `"text[]"`。`default` の複数の値は配列で書く。
- 書いたものが `-- param:` より勝つ。`type` が `-- param:` と食い違うとエラー。
- どのデータセットの `-- param:` にもない名前（タイルの `{ "param": "start" }` だけで使う名前など）は、ここに `type` を書く（書かなければエラー）。
- `fiscalYearStart` は、既定値の `fiscal_year_start` が使う年度の始まりの月（1〜12、既定は 1）。
- 欄の並びは `params` に書いた順、そのあとに書いていないものをタイルの順に。

### 5.3 タイルとのつなぎ方

タイルの `query.params` で、データセットのパラメーターに何を入れるかを書く。書かなければ同じ名前のダッシュボードのパラメーター。

```json
"query": {
  "dataset": "order_lines",
  "params": {
    "from": { "param": "start" },
    "status": "出荷済み"
  }
}
```

- `{ "param": "<名前>" }` はダッシュボードのパラメーター、それ以外（文字・数・真偽・null・配列）は固定の値。固定の値を入れたパラメーターは欄に出ない。
- 同じデータセットを、固定の値を変えて 2 つのタイルに置ける（「受付」の表と「出荷済み」の表）。

### 5.4 欄の見た目と、読み直すとき

- 欄はダッシュボードの見出しの下に横に並べる（SSRS のツールバーの位置）。狭い画面では 1 列。`date-range` などのタイルとは別の場所で、タイルの並び（x, y）には入らない。
- 値を変えたら、決まった時点ですぐ読み直す（日付は選び終えたとき、文字は Enter か欄を離れたとき、複数の値は一覧を閉じたとき）。SSRS のように「表示」ボタンを押してから読む形も選べるようにする（`"apply": "button"`。重い SQL のダッシュボード向け。[14 章](#14-決めたこと)の 3）。
- 読み直している間は前の表を薄くして残す（空にしない）。
- 見出しの横に「更新」（同じパラメーターで DB から読み直す）。
- 必須のパラメーターが空のタイルは、表の代わりに「受注日（から）を入れてください」。

### 5.5 URL・埋め込み・React から値を渡す

- URL（DevBI のサイトだけ。`DevbiApp` のとき）: `#/sales-report?from=2026-04-01&regions=関東&regions=近畿`（複数の値は同じキーを繰り返す。値の `,` もそのまま書ける）。値を変えると URL も変わるので、その URL を送れば同じ表が開く（SSRS の URL アクセスと同じ）。今は `#/` のあと全部をダッシュボードの名前として読んでいるので、`?` からあとを分けるように変える。
- 埋め込みと React の部品は、置いた先のアプリのルーティングとぶつかるので URL を書きかえない。代わりに値を渡す口を使う。
  - 埋め込み: `<div data-devbi="sales-report" data-devbi-params='{"customer": 1024}'>`、`DevBI.mount(el, { params })`。
  - React: `<Dashboard params={{ customer: 1024 }} onParamsChange={…} />`。社内アプリの画面で選んでいる顧客を渡す、といった使い方。
- `hidden` のパラメーターも、これらからは入る。**パラメーターは見る人が変えられる値なので、権限には使わない**（URL や開発者ツールで書き換えれば別の顧客になる）。見せてよい行を決めるのは行レベル制御（`:user.*`）の役目（[9 章](#9-守りと行レベル制御)）。

## 6. タイルから読む（`query.dataset`）

### 6.1 書き方

`query.sql` / `query.malloy` と同じく、`query` の中に書く。

| キー | 中身 |
| --- | --- |
| `dataset` | `api/<名前>.sql` の名前 |
| `params` | データセットのパラメーターに入れるもの（[5.3](#53-タイルとのつなぎ方)） |

- `measures`・`dimensions`・`time`・`sort`・`limit`・`malloy`・`sql`・`metrics`・`filters`・`period` とは一緒に使えない（並べ替えと件数は SQL か表の操作で）。
- 自作タイル（JSX）も `export const query = { dataset: "order_lines" }` で、`rows` と `fields` を受け取れる。

### 6.2 列（`fields`）の決め方

返ってきた Arrow の列から、`query.sql` のタイルと同じ考え方で決める。

| 列の型 | `fields` の `kind` | 既定の書式 |
| --- | --- | --- |
| 数（整数・小数） | `measure` | 数の書式（`#,##0`。小数は `#,##0.##`） |
| 日付・日時 | `time`（粒度なし。`query.sql` の日付の列と同じ） | `2026/04/01`、`2026/04/01 9:00` |
| 文字・真偽 | `dimension` | そのまま |

- `-- key:` の列は数でも `dimension`（受注番号に 3 桁の区切りを付けない）。
- 表の `options.columns`（[7.1](#71-表の-options)）で、表示名・書式・種類を列ごとに変えられる。

### 6.3 表のほかのタイル

`rows` と `fields` で描くタイル（`kpi`、`bar`、`line`、`area`、`barlist`、`pivot`）は、そのままデータセットの結果も描ける。`explore`（Perspective）にデータセットの明細を入れるのも同じ仕組みでできる。ただし最初に作るのは表で、ほかのタイルは表のあと（[13 章](#13-進め方)）。

`select` と `date-range` は指標ファイルのためのタイルなので、データセットには使わない。データセットを絞るのはパラメーターの欄。

### 6.4 ほかのタイルとの絞り込み（クロスフィルタ）

最初の版では、データセットのタイルはクロスフィルタに入らない（ほかのタイルのクリックで絞られず、表のクリックもほかを絞らない）。データセットの列と指標ファイルの軸は名前も意味も別なので、勝手に結ぶと間違える。代わりに次の 2 つを用意する。

- **行のクリックでパラメーターを入れる**（SSRS のドリルスルーの代わり）: `"options": { "click": { "params": { "customer": "顧客ID" } } }` で、行をクリックすると、その行の `顧客ID` の列の値がダッシュボードのパラメーター `customer` に入る。`customer` を使う別の表（その顧客の明細）が読み直される。もう一度クリックで外す。
- 後で: 列と軸を明示して結ぶ（`"options": { "columns": [{ "field": "地域", "dimension": "region" }] }`）。クリックで指標ファイルのタイルを絞り、ほかのタイルの選択をこの表の絞り込みに入れる。

## 7. 表（spreadsheet-grid）

### 7.1 表の `options`

データセットの表で使える `options`（指標ファイルの表では今と同じ）。

```json
"options": {
  "columns": [
    "受注日",
    { "field": "顧客", "width": 200, "pin": "left" },
    { "field": "金額", "label": "金額（円）", "format": "¥#,##0", "agg": "sum", "style": "bar" },
    { "field": "受注番号", "hidden": true }
  ],
  "groupBy": ["地域"],
  "totals": true,
  "click": { "params": { "customer": "顧客ID" } },
  "rows": "client"
}
```

| キー | 中身 | spreadsheet-grid の機能 |
| --- | --- | --- |
| `columns` | 出す列と順。文字は列の名前だけ、`{ field, … }` で細かく。書かなければ全部の列を SQL の順に | `columns` |
| `columns[].label` / `format` / `width` / `align` / `hidden` | 見出し、[書式](../reference.md#書式)、幅、寄せ、隠す | `title`、`valueFormatter`、`width`、`align` |
| `columns[].pin` | `left` / `right` に固定 | 3 つのペインの固定列 |
| `columns[].filter` | 列の絞り込み。`true`（既定）/ `false`。種類は DevBI が列の型から決める（数は `numberSet`、日付と日時は `dateSet`、文字と真偽は `textSet`。条件と、値の一覧から選ぶ欄の両方がある） | `filterType` |
| `columns[].agg` | グループと合計の行の集計（`sum` / `avg` / `min` / `max` / `count`。`count` は行の数） | `aggFunc` |
| `columns[].style` | `bar`（データバー）/ `scale`（色の濃さ）/ `{ "chips": { "遅れ": "critical", … } }` | `conditionalFormat` |
| `groupBy` | 行グループにする列（順に階層）。小計は `agg` の列。ブラウザで持つ表だけ | `rowGroup` |
| `totals` | 表の下に合計の行 | `totalRow` |
| `search` | 上の検索欄（全部の列から探して絞る）。既定はブラウザで持つ表で `true` | グローバルフィルター、`find`（Ctrl+F） |
| `click` | 行のクリックで入れるパラメーター（[6.4](#64-ほかのタイルとの絞り込みクロスフィルタ)） | `onCellClick` |
| `rows` | `client`（既定。結果を全部ブラウザへ）/ `server`（サーバーで絞ってページごと） | `rows` / `dataSource`（SSRM） |

いまの表タイルと同じく、読み取り専用、Ctrl+C（Mac は ⌘+C）で表示どおりの文字をコピー、ライト・ダーク、列の見出しの ⋮ で並べ替えと列幅。

grid の絞り込みの種類を `auto` にしないのは、`auto` が行の中身から種類を決め、サーバーで絞る表では文字の部分一致に落ちるため。DevBI は Arrow の型を知っているので、自分で決めて渡す。

spreadsheet-grid は `/lite` で使う機能だけを選んで組み込んでいる。データセットの表は機能が多い（絞り込み、グループ、合計、条件付き書式、検索、SSRM）ので、今の表タイルとは別のファイル（別の JS のまとまり）にして、データセットの表のあるページだけで読む。今の表タイルの大きさは変えない。

### 7.2 ブラウザで持つ（`rows: "client"`）

- パラメーターが決まるたびに `POST api/query` を 1 回。結果（Arrow）を行にして表に渡す。並べ替え・列の絞り込み・グループ・合計・検索はブラウザの中なので、DB へは行かず、すぐ変わる。
- 上限はいまと同じ 1,000,000 行（`--max-rows`）。目安として 10 万行くらいまではこちら。
- 日付と日時は、grid が見る人の時刻の年月日として読める形で渡す。今の DevBI の行の日時は「DB での時刻をそのまま UTC として持つ Date」なので、そのまま渡すと日本では 15:00 以降の日時が次の日として絞り込まれる。`'2026-04-01'` / `'2026-04-01 09:00'` の文字で渡す（並べ替えも文字の順で正しい）か、見る人の時刻の Date にするかを、実装の PR のテストで決める。
- このタイルの行は DuckDB-wasm を通さない。データセットのタイルだけのダッシュボードは、DuckDB-wasm（数 MB）を読まずに開けるようにする。今は `DevbiProvider` がどのダッシュボードでもすぐエンジンを作り、API とスナップショットを読む処理も DuckDB-wasm を読み込む `engine.ts` の中にあるので、読む処理をエンジンの外に出し、エンジンは指標ファイルのタイルが要るときだけ作るように作り替える（[13 章](#13-進め方)の 2 に入れる）。

### 7.3 サーバーで絞ってページ送り（`rows: "server"`）

spreadsheet-grid の SSRM（`dataSource.getRows({ startIndex, endIndex, query, signal })`）をそのまま使う。

- 表が見えている範囲のブロック（100 行ずつ）だけを `POST api/rows` で読む。列の絞り込み・並べ替え・検索の欄は、grid がサーバーへ送る記述子（`ServerSideQuery`）を DevBI のサーバーが WHERE と ORDER BY にする（[8.5](#85-表の絞り込みから-where-へ)）。
- grid は答えのたびに件数（`totalRowCount`）が要る。DevBI のブラウザ側は、絞り込みが変わったあとの最初のブロックでだけサーバーに件数も聞き（`count: true`）、同じ絞り込みのあいだは覚えた件数を返す。
- 相対の日付の期間（今日・今月・過去 30 日）は、ブラウザが見る人の日付で範囲にしてから送る（パラメーターの「今日」と同じ時計）。
- 列の絞り込みの候補（値の一覧から選ぶ）は `POST api/values`（`DISTINCT`、1,000 件で打ち切り）。
- 合計の行は `POST api/aggregate`（絞り込んだあとの全体の `SUM` など）。データバーと色の濃さ（`style`）の最小・最大も、ここで聞いて grid に渡す（渡さないと、grid は読み込んだ範囲の最小・最大を使うので、スクロールで帯の長さが変わる）。
- グループと小計は使えない（spreadsheet-grid のグループはブラウザで持つ表だけ。[15 章](#15-spreadsheet-grid-の穴)）。
- Excel への書き出しは、絞り込みと並べ替えを付けた `POST api/query` で全部の行を読んで書く（上限 1,000,000 行。Excel の行の上限は 1,048,576）。
- スナップショットからは読まない（DB に SQL を投げる形なので）。
- `-- key:` が要る（[4.6](#46----key-の行)）。
- 速くスクロールすると、ブロックごとにデータセットの SQL 全体・並べ替え・OFFSET が走る。止めた要求は DB でも止める（[9 章](#9-守りと行レベル制御)）。

既定はブラウザで持つ表（[14 章](#14-決めたこと)の 2）。

### 7.4 SSRS の表と比べて

| | SSRS の Tablix | DevBI のデータセットの表 |
| --- | --- | --- |
| 並べ替え | 見出しのボタンで描き直し（サーバー） | 見出しのメニュー。ブラウザで持つ表ならその場で |
| 列ごとの絞り込み | なし（パラメーターで作る） | 文字・数・日付の条件と、値の一覧から選ぶ |
| グループと小計 | レイアウトで作る | `groupBy` と `agg`。見る人が開閉、列メニューからグループを変えられる |
| コピー | なし（Excel に書き出す） | 範囲を選んで Ctrl+C、そのまま Excel に貼れる |
| 大きな結果 | ページに分けて描く | 100 万行まで 1 つの表でスクロール、それより大きければサーバーで絞る表 |
| 条件付きの見た目 | 式で色を書く | データバー、色の濃さ、状態のチップ |
| 埋め込み | Report Viewer（iframe） | 社内アプリの画面に React 部品か script 1 本 |
| 定義 | RDL（XML、Report Builder で作る） | SQL ファイルと JSON（git の差分が読める、AI にも書かせやすい） |

## 8. サーバーの API

API の形は C#（ASP.NET）の見本と、Next.js の `createApiHandler` も同じに保つ（[reference.md の API の形](../reference.md#api-の形)）。

### 8.1 `GET api/schema`

各データセットに `parameters` と `key` を足す。今の `params`（名前の配列）は残す（今の使い手と C# の見本を壊さないため）。ブラウザのダッシュボードはここを読まない（定義はビルドのときに埋め込む。[3 章](#3-全体の形)）。エディタや、ほかの道具がデータセットの一覧を知るための口。

```json
{ "name": "order_lines", "description": "受注の明細…", "params": ["from", "to", "regions"],
  "parameters": [
    { "name": "from", "type": "date", "label": "受注日（から）", "default": "month_start" },
    { "name": "regions", "type": "text", "multiple": true, "label": "地域", "values": "regions", "default": "all" }
  ],
  "key": ["受注番号", "行番号"], "connection": "DEVBI_DB" }
```

### 8.2 `POST api/query`

- `params` の値に配列（複数の値のパラメーター）が書けるようになる。`-- param:` の型で検査する。
- サーバーで絞る表の書き出しのために、`columnFilters`・`sort`・`globalText`（grid の `ServerSideQuery` と同じ名前と形）を足せる。

### 8.3 足す口

| 口 | 送るもの | 返すもの |
| --- | --- | --- |
| `POST api/rows` | `{ name, params, start, end, columnFilters?, sort?, globalText?, count? }`（`end` は含まない。`end - start` は 1,000 まで） | Arrow（その範囲の行）。`count: true` なら `X-DevBI-Total-Rows` に絞り込んだあとの件数 |
| `POST api/values` | `{ name, params, column, columnFilters?, globalText?, search?, limit? }`（`limit` は 1,000 まで） | `{ "values": […], "truncated": false }`。空白（NULL か空の文字）の行があれば `""` も入れる |
| `POST api/aggregate` | `{ name, params, columnFilters?, globalText?, aggs: { "金額": ["sum", "min", "max"] } }` | `{ "金額": { "sum": 1234567, "min": 0, "max": 98000 } }` |
| `POST api/describe`（開発のときだけ） | `{ name }` | `{ "columns": [{ "name": "受注日", "type": "DATE" }, …], "params": { "from": "date" } }` |

- どれも `api/query` と同じく `Content-Type: application/json` だけを受け付け、同じ時間の上限・行の上限で、同じ入口（行レベル制御の `run`。[9 章](#9-守りと行レベル制御)）を通る。
- ブラウザから来るものは、決まった形と照らしてから使う。知らない `kind`・`mode`・`operator`・並べ替えの向き・集計の名前は 400。
- サーバーが新しい口に答えないとき（古い版の C# の見本など。404 か 405）は、サーバーで絞る表だけが「このサーバーはサーバーで絞る表に対応していません」と出し、ブラウザで持つ表は `api/query` だけで動く。

### 8.4 包み方

`api/rows`・`api/values`・`api/aggregate` と、絞り込みのある `api/query` は、データセットの SQL を包んで実行する。

```sql
WITH <データセットの先頭の WITH の中身>      ← データセットに WITH があるときだけ
SELECT * FROM (
<データセットの本体（WITH のあと全部。UNION なども含む）>
) devbi_d
 WHERE <表の絞り込み>
 ORDER BY <並べ替え>, <-- key: の列>
 <ページ>
```

- データセットの先頭の `WITH` は外へ出し、本体は派生表にする。SQL Server は派生表の中に `WITH` を書けないため。どの DB でもこの形にそろえる（DB ごとに形を変えると、テストの組み合わせが増えるので）。派生表の形なので、`WITH` のない MySQL 5.7 でも、データセット自身が `WITH` を使わなければ動く。
- 派生表の名前は `devbi_d`（Oracle は引用符のない名前を英字で始めないといけないので、`__` で始めない）。本体と閉じ括弧のあいだには改行を入れる（本体が `--` のコメントで終わっていても閉じ括弧が消えないように。今の `limited()` と同じ）。
- 本体の最後の `ORDER BY`:
  - 本体に `TOP`・`LIMIT`・`OFFSET`・`FETCH` がなければ、どの DB でも外す（派生表の中の並びは外の並びを決めず、SQL Server はそもそも書けない。DB ごとに形を変えない）。あれば外さない（`TOP 10 … ORDER BY` から外すと、どの 10 行が残るかが変わってしまう）。
  - 表で並べ替えていないときの外の並びには、その `ORDER BY` が結果の列の名前か列の番号だけで書いてあれば、それを使う。`o.order_date` や式で書いてあると外からは見えないので、`-- key:` の並びにし、`devbi-check` が「結果の列の名前で書くと、サーバーで絞る表でも同じ並びになります」と知らせる。
- SQL Server の最後の `OPTION (…)` は外の SQL の最後へ移す。`FOR XML` / `FOR JSON` のデータセットは包めないので、サーバーで絞る表ではエラー。
- SQL Server は、派生表の列に名前のない列（`COUNT(*)`）と同じ名前の列を許さない。サーバーで絞る表のデータセットは、すべての列に `AS` で名前を付ける（`devbi-check` が確かめる）。
- 先頭の `WITH`、最後の `ORDER BY`・`TOP`・`OFFSET`・`LIMIT`・`FETCH`・`OPTION` の場所は、今の `sqltext.ts`（引用符とコメントを読み分ける部分）で、括弧の外のものを探す。DevBI が SQL の文法を全部読むのではなく、この場所だけを探す。
- ページ: PostgreSQL・MySQL・SQLite は `LIMIT n OFFSET m`、SQL Server（2012 以上）と Oracle（12c 以上）は `OFFSET m ROWS FETCH NEXT n ROWS ONLY`。数は、サーバーが整数と確かめた値を SQL に書き込む（MySQL は、mysql2 がプリペアドステートメントの数を DOUBLE で送り、MySQL 8.0.22 以降が `LIMIT ?` の DOUBLE を断るため。ほかの DB もそろえる）。SQL Server と Oracle は 0 行を取れないので、件数だけの要求（`end = start`）は 1 行読んで捨てる。Oracle 11g（Thick モード）ではサーバーで絞る表は使えない（ブラウザで持つ表は使える）。
- MySQL は、今の `sql_select_limit`（行の上限）より SQL に書いた `LIMIT` が勝つ。ページの `LIMIT` は 1,000 以下なので、上限を超えることはない。
- 読み取り専用の確かめ（SELECT か WITH で始まる 1 文だけ）は、いまと同じくデータセットのファイルに対して行う。包む部分は DevBI が作る文で、ブラウザから来たもの（列の名前と値など）は [8.5](#85-表の絞り込みから-where-へ) の形でしか入らない。

### 8.5 表の絞り込みから WHERE へ

grid が送る `ColumnFilterValue`（`kind` で分かれる）を、DB ごとの WHERE にする。DevBI の表は種類を `numberSet`・`textSet`・`dateSet` にしか設定しない（[7.1](#71-表の-options)）ので、受け付けるのはこの 3 つと、その中の条件の形だけ。

| 絞り込み | WHERE |
| --- | --- |
| 値の一覧から選ぶ（`set` の部分。`include`） | `x IN (?, …)`。空白（`''`）を選んでいれば `OR x IS NULL`（文字の列なら `OR x = ''` も） |
| 値の一覧で外す（`exclude`） | `(x IS NULL OR x NOT IN (?, …))`（`NOT IN` だけだと NULL の行も消えるため）。空白を外したときは `x IS NOT NULL AND …`（文字の列なら `x <> ''` も） |
| 数の条件（比較・範囲・空・空でない） | `x >= ?`、`x BETWEEN ? AND ?`、`x IS NULL` … |
| 文字の条件（含む・等しい・始まる・終わる・空） | `LOWER(x) LIKE LOWER(?) ESCAPE '!'`。値の `!`・`%`・`_`（SQL Server は `[` も）は `!` でエスケープする。`\` は MySQL の引用符の読み方で意味が変わるので使わない |
| 日付の条件（範囲・以降・以前・等しい） | 日付の列も日時の列も、日の範囲にする: `x >= ? AND x < ?`（終わりの日の次の日の 0:00 の前まで） |
| 日付の値の一覧（`'YYYY-MM-DD'` の日付キー） | 日付の列は `x IN (?, …)`、日時の列（と時刻を持つ Oracle の `DATE`）は、日ごとの範囲を `OR` で |
| 相対の日付（今日・今月・過去 30 日） | ブラウザが見る人の日付で範囲にしてから送る（[7.3](#73-サーバーで絞ってページ送りrows-server)） |
| 検索の欄（`globalText`） | 文字の列ごとの部分一致を `OR` で（数と日付の列は探さない。DB ごとに文字にした形が画面の書式と違うため） |
| 並べ替え（`sort`） | `ORDER BY "列" ASC / DESC`。空は向きによらず最後（spreadsheet-grid と同じ）。PostgreSQL・Oracle・SQLite（3.30 以上）は `NULLS LAST`、SQL Server と MySQL は `CASE WHEN x IS NULL THEN 1 ELSE 0 END` を先に。文字の列では `''` も空として最後にする |
| 集計（`api/aggregate`） | `sum` は桁あふれしないよう BIGINT か DECIMAL で（SQL Server の `SUM(int)` は int を超えるとエラー）、`avg` は `AVG(CAST(x AS FLOAT))`（SQL Server の整数の `AVG` は切り捨て）、`count` は `COUNT(*)`（grid の `count` は行の数）、`min` / `max` はそのまま |

- 列の名前は、そのデータセットの結果の列と照らしてから（[4.7](#47-sql-を読み取る列とパラメーターの型) の照らし方）、DB の書き方で引用符に囲む（引用符の文字は二重にする）。知らない列の名前は 400。
- 値はすべてパラメーターで渡す。grid の値の一覧（`set`）の値はいつも文字なので、列の型（数・日付）にしてから渡す。読めない値は 400。
- 値の数は、データセットのパラメーターと合わせて 1 つの文で 2,000 まで（[4.3](#43-複数の値text-など)）。

### 8.6 ASP.NET・Next.js

- C# の見本（`dotnet/`）にも、`-- param:` の読み方と検査、複数の値の展開、PostgreSQL の型付きのパラメーター、新しい口と包み方を足す（今の `ApiPath` は `schema` と `query` だけ）。テストは Node の側と同じ答えになるかを比べる（スナップショットのファイル名のときと同じやり方）。
- handoff の「既存アプリの API に `schema` と `query` の 2 本を足す」は、ブラウザで持つ表なら今のまま 2 本で足りる。サーバーで絞る表を使うときだけ、`rows`・`values`・`aggregate` の 3 本と包み方が要る、と reference に書き分ける。
- Next.js は `createApiHandler` の `fetch` がそのまま新しい口に答える。

## 9. 守りと行レベル制御

- ブラウザから SQL は来ない、という今の約束は変えない。来るのはデータセットの名前、パラメーターの値、表の絞り込み・並べ替え・範囲・集計の記述子だけ。どれも決まった形と照らし（[8.3](#83-足す口)）、列の名前は結果の列と照らして引用符に囲み、値はパラメーターで渡す。
- パラメーターは見る人が変えられる値。権限には使わない。見せてよい行は、行レベル制御の設計どおりデータセットの SQL に `WHERE c.region = :user.region` と書く（値はサーバーがログインした人から入れる）。
  - ブラウザから来るパラメーターの名前が `user.` で始まるものは、いつも 400。名前が `user` そのものは、行レベル制御を使うプロジェクトでだけ 400（使わないプロジェクトでは、今までどおりのパラメーター）。先頭の `user` は大文字と小文字を問わない。
  - `-- param:` と dash.json の `params` にも、その名前は書けない。
  - `:user.region` のように `.` を含む名前の読み方は、行レベル制御の PR で `parameters()` に入る（今は `.` の前までを名前として読む）。
- `api/query`・`rows`・`values`・`aggregate` は、どれも行レベル制御と同じ入口（ログインの確かめ 401、`-- roles:` の 403、`:user.*` の値）を通る。件数・候補・合計も、`:user.*` で絞ったあとの SQL を包んで出すので、見えない行は数にも候補にも出ない。`-- roles:` に入らない人には `api/schema` にもデータセットが出ない（行レベル制御の設計）。
  - 入口は `run(name, params, { user, wrap })`。今の `run(name, params)` の 3 つめの引数に、行レベル制御が `user` を、この設計が包み方（絞り込み・範囲・集計）の `wrap` を並べる（2 つの設計で合意済み）。後から入る PR が合わせる。
- 人ごとに中身が変わる答えは `Cache-Control: no-store`。
- サーバーで絞る表は、スクロールと絞り込みのたびに SQL を投げる。1 人でも DB を詰まらせられるので、3 の PR で次を入れる（どれも要る。2026-12-05 にサーバーの側を入れた。[14 章](#14-決めたこと)の 2026-12-05）。
  - 止めた要求を DB でも止める。今の `run` は止める合図を受け取らず、ブラウザが要求を止めても DB の SQL は最後まで走る。リクエストが切れたら（Node の `res` の `close` で、答えを送り終わる前のもの。`fetch` の `request.signal`）、SQL Server は `cancel()`、Oracle は `break()`、MySQL は `KILL QUERY`、PostgreSQL は `pg_cancel_backend` で止める。
  - 接続のプール（今はどの DB も 4 本で全員が分け合う）の空きを待つ時間の上限。今の時間の上限（`--timeout`）は接続を取ったあとから数えるので、待つ時間は入らない。
  - 1 人（行レベル制御でログインした人。なければ接続元）とデータセットごとの同時に走る数の上限。
  - 1 回に読む範囲の上限（`end - start` は 1,000 まで）。
- パラメーターの値は URL に出る。人に見せたくない値（社員番号など）を、パラメーターで渡す形にしない（`:user.*` で）。

## 10. スナップショットとキャッシュ

- ブラウザ: 結果は（API の場所と `fetch`、データセット、パラメーターの値）ごとに覚える（サーバーで絞る表は、さらに絞り込み・並べ替え・範囲ごと）。前の値に戻したときは読み直さない。覚えるのは直近の 5 組まで（ブラウザで持つ表は 1 組で 100 万行になりうるので）。「更新」で捨てて読み直す。
- スナップショット（`-- snapshot:`）は、データセットのタイルでは、**既定値がすべて固定の 1 つの値（文字・数・真偽・null）のときだけ**、その組を作る。パラメーターが既定のままならファイルを読み、変えたら API で読む（ファイルがない・違うときに API で読むのは今と同じ）。
  - 既定値に「今日」などの言葉、`all`、複数の値があるデータセットのタイルは、スナップショットにしない（いつも API）。言葉は日ごとにファイルの名前が変わって古いファイルが溜まり、`all` は作る時点で候補を実行しないと値が決まらず、配列はファイルの名前の決め方（`snapshotFile`）がまだ決めていないため。
  - 作るものの一覧は、今の「models/ の `read_api`」に「dashboards/ のデータセットのタイル（既定のパラメーター）」を足す。
  - `:user.*` を使うデータセットと `-- roles:` のデータセットは、`-- access: all` のほかはスナップショットにできない（行レベル制御の設計）。
- サーバーで絞る表は、スナップショットを使わない。

## 11. エディタ・devbi-check・pnpm gen・書き出し

- **GUI エディタ**: 設定欄の「データ」で「指標ファイル」と「データセット」を選べる。データセットを選ぶと、`describe` で列の一覧が出て、出す列・順・表示名・書式・グループ・合計を選べる。パラメーターの欄は既定値で動く。SQL ファイルそのものはエディタでは書かない（VS Code や Claude Code で書く。エディタは dash.json だけを書く今の約束のまま）。
- **コードにする**: データセットの表も TSX にできる（`export const query = { dataset: "order_lines" }` と組み込みの表）。
- **devbi-check**: データセットの名前、パラメーターのつなぎ方、`-- param:` と `-- key:` の書き方（今のファイルで説明として書いていた行を含む）、`IN (:複数)` 以外での複数の値、連動の輪、まとめるパラメーターの食い違い、`user` の名前を確かめる。サーバーで絞る表のデータセットは、名前のない列と、結果の列の名前で書いていない最後の `ORDER BY` も知らせる。DB につながるときは `describe` で列の名前（`options.columns`、`-- key:`、`click`）も確かめる。つながらないときは書き方だけ。
- **pnpm gen**: データセットの名前とパラメーターの名前を補完に出す（dash.json の JSON Schema）。DB につながるときは、列から行の型を作る（`RowOf<typeof query>` が使える）。
- **Excel と PDF**: Excel は、ブラウザで持つ表なら grid の今の表示（絞り込み・並べ替え・グループのあと。`getExportData`）を、サーバーで絞る表なら絞り込みを付けて全部の行を読んで書く。シートの注記にパラメーターの値を書く。印刷は今の表と同じく、見えている行を表にする（サーバーで絞る表は読み込んだ分だけで、そう注記する）。

## 12. 作らないもの

- 帳票（印刷のページのレイアウト、ページの切れ目、ヘッダーとフッター）と、メールの配信（購読）。handoff の範囲外のまま。
- RDL（SSRS のファイル）を読んで描くこと。代わりに、後で「`.rsd` / `.rdl` から SQL とパラメーターを取り出して `api/*.sql` を作る」移行の道具は考えられる（候補だけ）。
- セルの式の言語（`=Fields!金額.Value * 1.1`）。計算した列は SQL で書く。足りなければ自作タイル。
- 表からの書き込み（spreadsheet-grid には書き戻しの仕組みがあるが、DevBI は読み取り専用の約束）。
- サブレポート（表の中に別の表）。行のクリックでパラメーターを入れる（[6.4](#64-ほかのタイルとの絞り込みクロスフィルタ)）と、後で展開行（spreadsheet-grid の Master/Detail）で足りるかを見る。

## 13. 進め方

それぞれ 1 つの PR。各 PR で reference.md と manual-check.md を直し、サンプル（examples/sales）に SSRS 風のダッシュボードを 1 つ足す。

1. **データセットのパラメーター（サーバー）**: `-- param:` と `-- key:` の読み込み（説明文から外す）、型の検査と渡し方（PostgreSQL の型付きのパラメーター）、複数の値の展開と数の上限、`api/schema` の `parameters`・`key`、`user` の名前を弾く、C# の見本も同じに。5 つの DB でテスト。行レベル制御の PR と同じ `run` と `parameters()` を触るので、先に入ったほうに合わせる。
2. **パラメーターの欄とデータセットの表（ブラウザで持つ）**: ビルドのときのパラメーターの定義の埋め込み、dash.json の `params` と `fiscalYearStart`、欄（見出しの下）、`query.dataset`、`query.params`、URL・埋め込み・React からの値、「更新」、表の `options`（`columns`・`groupBy`・`totals`・`search`・列の絞り込み・`style`）、日付を grid に渡す形、候補の一覧と連動（`values`）、行のクリックでパラメーター（`click`）、Excel・印刷、スナップショットの既定の組、`devbi-check`、DuckDB-wasm を要るときだけ作る作り替え。大きいので「欄と `query.dataset`（と作り替え）」と「表の `options` と候補」の 2 つに分ける。
3. **サーバーで絞る表（SSRM）**: `api/rows`・`api/values`・`api/aggregate`、包み方、絞り込みから WHERE、5 つの DB のページの書き方、止めた要求を DB でも止める仕組みと同時に走る数の上限、C# の見本。2026-12-05 に始めた。サーバーの口、C# の見本、ブラウザの表（`rows: "server"` と Excel）の 3 つの PR に分ける（C# の見本を先に: CI はサンプルのダッシュボードの画面のテストを C# の見本でも回すので、ブラウザの表が入る前にその口が要る）。
4. **列を聞く（describe）とエディタ**: 5 つの DB の `describe`、GUI エディタのデータセットの選択と列の一覧、`devbi-check` の列の確かめ、`pnpm gen` の行の型。
5. 後で（決まってから）: 表のほかのタイル（`bar` など）と `explore` にデータセット、列と軸を結ぶクロスフィルタ、metrics.yaml の `read_api` からパラメーターを使う（`read_api('orders', from = $from)`。ページを開いている間にデータが変わらないという今の前提を変えるので、別に設計する）、展開行、表のことばで絞り込み（spreadsheet-grid の `/ai`）、`.rsd` / `.rdl` からの移行。

## 14. 決めたこと

2026-11-23 に利用者が決めた（4 つともおすすめの案）。

1. **パラメーターの書き場所**: SQL ファイルの先頭のコメント（`-- param:`）。1 つのファイルで済み、今の `-- connection:` / `-- snapshot:` と同じ書き方。別ファイル（`api/<名前>.yaml`）にはしない（JSON Schema の補完は効くが、SQL とずれやすい）。
2. **表の既定の読み方**: ブラウザで持つ（`rows: "client"`）を既定にし、大きな表だけ `rows: "server"` を書く。絞り込みとグループがその場で効き、作りも簡単で、DB への負担も 1 回の SQL だけ。
3. **読み直すとき**: 値が決まったらすぐ読み直す。重い SQL のダッシュボードだけ `"apply": "button"` で SSRS と同じ「表示」ボタンにできる。
4. **最初に作る範囲**: [13 章](#13-進め方)の 1 と 2（ブラウザで持つ表まで）。サーバーで絞る表（3）は、実際の表の大きさを見てから。

2026-12-05: 置き換えたい社内のレポートの結果が数十万行になることがあると分かり、利用者がサーバーで絞る表（3）を次に作ると決めた。その前に、開いただけでは読まず、条件を入れて「表示」を押してから読む設定（dash.json の `"onOpen": "wait"`）を入れた。サーバーの口を作るときに決めたこと:

- 本体の最後の `ORDER BY` は、`TOP` などがなければどの DB でも外す（[8.4](#84-包み方)）。
- 値の一覧（`api/values`）は、空白（NULL・空の文字・空白だけの文字）を DB の側で 1 つにまとめ、NULL を先に並べる（打ち切っても空白があることが分かるように）。日時の列は日ごと。
- `globalText` は文字の列と、型が値を見るまで決まらない列（SQLite の式）を探す。
- 平均は小数で（SQL Server は `AVG(CAST(x AS float))`、MySQL は `AVG(x + 0e0)`。MySQL の整数の `AVG` は小数 4 桁で切れる）。
- 結果の列（型）は、データセットの SQL の文ごとに `describe` で聞いて覚える（200 文まで）。名前のない列と同じ名前の列は 400。
- 件数（`count: true`）とそのブロックの行は、同時に 2 つの文で読む（片方が失敗したらもう片方も止める）。
- 接続ごとに同時に 4 つ（どのドライバーもプールは 4 本）。空きを待つのは `queueTimeoutMs`（既定 30 秒）まで、過ぎたら 503（スナップショットの仕事は待ち続ける）。サーバーで絞る表の文は、同じ人（ログインした人、なければ接続元のアドレス。`X-Forwarded-For` は相手が書けるので使わない）ごとに同時に 3 つまで（データセットごとではなく文ごと: 件数と行の 2 つの文で 1 人が 4 本を埋めないように）。
- 空白は、grid（JavaScript の `trim()`）に合わせて、半角・全角のスペース、タブ、改行だけの文字も。DB の側は `REPLACE` でそれらを消して空になるかで見る（SQL Server 2012 に `TRIM` がなく、`= N''` は `time` や `uniqueidentifier` で困るため）。
- 見る人が並べ替えたときの同点は、データセットの `ORDER BY`、そのあと `-- key:`（grid の並べ替えは元の順を保つので）。
- 比べる値は列の型で渡す（`describe` の型の名前で: PostgreSQL の整数は `bigint`（索引が効く）、`real`、`char(n)`。SQL Server の `real`）。並べ替えられない型（PostgreSQL の `json`、Oracle の `CLOB`、SQL Server の `ntext` など）は 400。
- `TOP` は SQL Server の、`UNION` などのない文の最初の `SELECT` のものだけ、`LIMIT`・`OFFSET`・`FETCH` は最後の `ORDER BY` のあとのものだけを見る（SQL Server では `limit` や `offset` は列の名前になれる）。PostgreSQL の `DISTINCT ON` も `ORDER BY` を外さない。
- 文字の比べ方は DB の照合順序のまま（SQL Server や MySQL の既定では、値の一覧で大文字と小文字、MySQL では濁点や全角・半角が 1 つになる）。reference.md に書いた。
- 止めた要求は 499 と「止めました」のログ。SQL Server は `cancel()`、Oracle は `break()` のあと接続を捨てる、MySQL は別の接続から `KILL QUERY` して接続を捨てる、PostgreSQL は別の接続から `pg_cancel_backend` して接続を捨てる。SQLite は始まる前だけ確かめる。

C# の見本を作るときに決めたこと:

- SQL とメッセージは TypeScript と 1 文字も違えない。包み方の 33 の SQL と、口ごとの 81 の要求の SQL と値を `sqlserver-cases.json` で比べ（`ParityTests`）、`server-side-cases.ts` の例を C# の見本に HTTP で流す（`csharp.test.ts`、CI の `dotnet` ジョブ）。
- 結果の列は `sp_describe_first_result_set` で聞く（TypeScript の SQL Server と同じ。20 秒まで）。パラメーターは型に合う見本の値で宣言し、`:user.` の属性は見本の利用者（ID と属性が `"1"`）で埋める。
- 接続ごとに 4 つまでの決まりは持たない。ADO.NET の接続プール（`Max Pool Size`）に任せる。同じ人の 3 つまでと `QueueTimeout`（既定 30 秒）は同じ。人はログインした人ごと、なければ `ApiRequest.Client`（接続元のアドレス）ごと。
- ブラウザが要求をやめたら、`CancellationToken` で SqlClient が SQL Server の文を止める。答えは返さず（ASP.NET が `OperationCanceledException` で終える）、ログに「止めました」。
- 作っているときに TypeScript の側の穴も直した: 要求に欄がない（`column` や `mode` がない）と 500 になっていた（「（なし）」と出す 400 に）。全角スペースのあとの語を前の語とつなげて読み、`ORDER　BY` を見落としていた。同じ名前の列が 2 つあると、ドライバーが自分で確かめる DB（SQL Server・MySQL・Oracle）では 400 でなく 500 だった（Oracle 23 は SQL そのものを ORA-00918 で断るので 500 のまま）。数の条件の `"1e999"` は 400（数ではない）に。SQL Server で BIGINT に入らない整数（`1e20`）は float で渡す（ドライバーが BIGINT と見て断っていた）。
- 送られた JSON の文字に、対になっていないサロゲート（`"\ud800"`）があると、C# は「リクエストの JSON を読めません」の 400（`devbi-serve` は受け取る）。ブラウザの `JSON.stringify` は受け取った文字をそのまま書くだけなので、ふつうは起きない。

## 15. spreadsheet-grid の穴

この設計で見つかった、spreadsheet-grid（1.3.0）にないもの。DevBI の側で困る順。

- **SSRM で行グループと小計**: グループはブラウザで持つ表だけ。サーバーで絞る表で SSRS の行グループの形を出せない。AG Grid Enterprise の SSRM はグループの行をサーバーに聞く形（グループの値の一覧 → 開いたグループの中の行）を持っている。DevBI のサーバーは `GROUP BY` で答えられる。
- **多段の列見出し**: SSRS の列グループ（月ごとに「数量・金額」を並べる）の見出し。ライブラリの「大きな未実装」に既にある。
- **SSRM の件数を毎回返さなくてよい形**: `getRows` の答えに毎回 `totalRowCount` が要る。DevBI はブラウザで覚えて返すので困らないが、「件数は最初のブロックだけ」「件数が分からないまま（もっと読む）」が選べると、大きな表で `COUNT(*)` を省ける。

これらは DevBI の側の工夫で避けられるので、急がない。
