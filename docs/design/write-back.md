# 設計: 書き戻し（自社のデータベースに入力する）

- 状態: **作っているところ**。2026-12-05 に作成。同じ日に、持ち主が [一般企業でよく要る機能の検討](business-features.md) の線引きで「SQL ファイルで書き戻す」を選びました。2026-12-06 に [14 章](#14-決めること)をすべて勧めのとおりに決め（見本は「予定の入力」に変更）、[13 章](#13-作る順番pr-の分け方)の順で PR に分けて作っています。2 の「サーバーの中心（Node、SQLite・PostgreSQL）」、3 の「SQL Server・Oracle・MySQL」、4 の「画面」を作りました。決まった形は [reference.md の「データベースに書き込む」](../reference.md#データベースに書き込む書き戻し) にあります（[deploying.md](../deploying.md) は 7 で書きます）。
- このフォルダ（`docs/design/`）のファイルは、ドキュメントのサイトのページになりません。
- 関係する設計: [行レベル制御](row-level-security.md)（利用者、`:user.`、`-- roles:`、開発サーバーの `devUsers` をそのまま使う）、[SQL のデータセット](sql-datasets.md)（`-- param:`、`-- key:`、表の `options` をそのまま使う）。
- 画面のイメージ（作りもののデータ、操作できる）: <https://claude.ai/artifact/KPQmakDdsbd2u6E2Jvcdhe>

## 1. 何をするか

ダッシュボードの画面から、**自社のデータベースに書き込めるようにします**。書き込みは、サーバーに置いた SQL ファイル（`actions/*.sql`）1 つにつき 1 つの操作（アクション）だけです。ブラウザが送るのは、操作の名前とパラメーターの値だけです。

```sql
-- actions/visit_result.sql
-- 訪問の結果を入れる。担当の本人だけ。
-- param: id integer hidden
-- param: version integer hidden
-- param: result text label=結果 values=visit_results
-- param: note text label=メモ optional max=400
-- roles: 営業
-- expect: 1
UPDATE visits
   SET result = :result, note = :note, status = '承認待ち',
       version = version + 1, updated_by = :user.id, updated_at = CURRENT_TIMESTAMP
 WHERE id = :id AND version = :version AND owner = :user.id
```

```json
{ "id": "my-visits", "type": "table", "title": "自分の訪問予定",
  "query": { "dataset": "my_visits" },
  "options": { "actions": [ { "label": "結果を入れる", "action": "visit_result", "when": { "status": ["未入力", "差し戻し"] } } ] } }
```

画面では 3 つの形で使います（[7 章](#7-画面)）。

1. **表の行のボタン**: 「結果を入れる」「承認」「差し戻し」。行の値をパラメーターに入れ、足りない値は入力欄で聞く。
2. **入力のタイル**（`"type": "form"`）: 新しい行の登録。入力欄は SQL ファイルの先頭の `-- param:` から作る。
3. **表の中で直す**: spreadsheet-grid のセルを直し、行ごとに操作を実行する。予算の数字のような、Excel のような一括の修正に。

**なぜ入れるか**は [business-features.md の 3.3 と 5.10](business-features.md#510-書き戻し自社のデータベースに入力する) に書きました。短く言うと、kintone・Salesforce はデータがそれぞれのクラウドにあるので、基幹システムと合わせるのに CSV と FTP のつなぎが要ります。DevBI は自社のデータベースを直接読んでいるので、入力も同じ場所に書けば、データの置き場所は 1 つのままです。

## 2. 前提

### 2.1 書く先は、いつも自社のデータベース

DevBI は、自分のデータの置き場所を持ちません。書く先は、`api/*.sql` が読んでいるのと同じ自社のデータベース（の、入力用の表かストアドプロシージャ）です。DevBI がデータベースの表を作ったり、列を足したりすることもしません（表はデータベースの側で作ります）。

### 2.2 守れるのはサーバーだけ

行レベル制御と同じく、ブラウザの中のもの（dash.json の `when`、ボタンを隠すこと、入力欄の候補）は守りになりません。ブラウザの開発者ツールから、どんな名前と値でも送れるからです。だれが・どの操作を・どの行に・どんな値で書けるかは、**すべてサーバーが決めます**（`-- roles:`、パラメーターの確かめ、SQL の `WHERE`）。

### 2.3 読み取りの約束は変えない

`api/*.sql` と `POST …/api/query` は、今と同じく読み取り専用です（SELECT と WITH だけ、読み取り専用のトランザクション）。書き込みは、別のフォルダ（`actions/`）、別の口（`POST …/api/action`）、別のデータベースのユーザー（`DEVBI_WRITE_DB`）で、読み取りの道とは混ぜません。`actions/` か `DEVBI_WRITE_DB` がなければ、今の DevBI とまったく同じです。

## 3. 範囲

v1 で作るもの:

- `actions/*.sql` の読み方と確かめ（先頭のコメント、書ける文、パラメーター）
- 書き込み用の接続（`DEVBI_WRITE_DB`）と、5 つのデータベースでの実行（トランザクション、変わった行の数）
- `POST …/api/action`、`GET …/api/schema` の `actions`
- 記録（だれが・いつ・どの操作を・どの値で・何行）
- 画面: 表の行のボタン、入力のタイル、表の中で直す、実行のあとの読み直し、自作タイル（JSX）からの `useDevbiAction`
- `devbi-serve`、Node（Next.js）、C#、開発サーバー（`devUsers`）
- `devbi-check`、`pnpm gen`（パラメーターの型）、GUI エディタ、管理画面（操作の一覧）
- `examples/sales` の見本（予定表からの予定の入力。[14 章](#14-決めること)の 8）

v1 で作らないもの（あとで考える）:

- ファイルの添付（画像、PDF。置き場所と大きさの管理が要る）
- 結果の行を返す操作（`INSERT … RETURNING`、`OUTPUT inserted.id`）。v1 は変わった行の数だけを返し、画面は読み直す
- 1 つの操作で 2 つ以上の文。込み入った処理はストアドプロシージャに書く
- CSV や Excel のファイルからの一括の取り込み
- ワークフローのエンジン（分岐する経路、代理、期限）、画面からアプリと表を作る仕組み（[business-features.md の 5.9](business-features.md#59-線の外作らないもの)）
- 静的なサイト（[deploying.md](../deploying.md) のパターン 1）での書き込み。サーバーがないので書けない
- オフラインでの入力

## 4. 全体の形

```
ブラウザ（表の行のボタン・入力のタイル・表の中で直す・useDevbiAction）
   │  POST …/api/action  { "name": "visit_result", "params": { "id": 12, "version": 3, "result": "受注見込み" } }
   │  （Content-Type: application/json、同じオリジン）
   ▼
サーバー（devbi-serve / Node・Next.js / C# / 開発サーバー）
   1. ほかのサイトからのリクエストを断る ……………………… 403
   2. 利用者（ホストが渡す）。いなければ ……………………… 401
   3. actions/<name>.sql を読み、書き方を確かめる ………… 404・500
   4. -- roles: を確かめる …………………………………………… 403
   5. パラメーターを型・候補・長さで確かめる ………………… 400
   6. 書き込み用の接続で、トランザクションを始め、1 文を実行
   7. 変わった行の数を -- expect: と比べ、違えば取り消す … 409
   8. 確定（コミット）し、記録を 1 行書く
   ▼
自社のデータベース（入力用の表、ストアドプロシージャ）
   │
   └─ 読み取りの API（api/*.sql）と基幹システムは、同じ表をそのまま読む
```

## 5. `actions/*.sql` の書き方

### 5.1 先頭のコメント

`api/*.sql` と同じく、ファイルの先頭から続く `--` のコメントに書きます。先頭のコメントより後ろに書くとエラーです（今の `-- param:` と同じ）。

| 行 | 中身 |
| --- | --- |
| （ふつうの文） | 操作の説明。管理画面と GUI エディタに出す |
| `-- param:` | パラメーター。書き方は今の `api/*.sql` と同じ（型、`label`、`default`、`values`、`optional`、`hidden`）。書き戻しでは、**SQL の中のパラメーターはすべて `-- param:` で型を書く**（型のないパラメーターはエラー）。`max` と `min` を足す（5.3） |
| `-- roles:` | この操作をしてよい役割。**必ず書く**（ないとエラー）。全員に許すときも、`-- roles: *`（ログインした人すべて）とわざと書く |
| `-- expect:` | 変わるはずの行の数（5.4）。UPDATE・DELETE・MERGE では**必ず書く** |
| `-- connection:` | 接続先の名前。今と同じ（`DEVBI_WRITE_DB_<名前>` を使う） |
| `-- log:` | `no-values` で、記録にパラメーターの値を書かない（名前だけ）。個人の情報を入れる操作に |

`-- snapshot:`、`-- key:`、`-- access:` は、書き戻しでは使えません（エラー）。

### 5.2 書ける文

1 つのファイルに 1 つの文です。最初の言葉で決めます。

| 最初の言葉 | データベース | 中身 |
| --- | --- | --- |
| `INSERT` | すべて | 新しい行。`INSERT … VALUES` と `INSERT … SELECT` |
| `UPDATE` | すべて | 行を変える。`WHERE` が要る |
| `DELETE` | すべて | 行を消す。`WHERE` が要る |
| `MERGE` | SQL Server・Oracle・PostgreSQL 15 以上 | あれば変え、なければ足す |
| `CALL` | PostgreSQL・Oracle・MySQL | ストアドプロシージャを呼ぶ（Oracle は `CALL 名前(…)` の形。`BEGIN … END;` は書けない） |
| `EXEC` / `EXECUTE` | SQL Server | ストアドプロシージャを呼ぶ（`EXEC dbo.approve_visit @id = :id`） |

断るもの（どこにあってもエラー）:

- 表の形と権限を変える言葉: `CREATE`、`ALTER`、`DROP`、`TRUNCATE`、`RENAME`、`GRANT`、`REVOKE`、`DENY`
- トランザクションを自分で動かす言葉: `BEGIN`、`COMMIT`、`ROLLBACK`、`SAVEPOINT`（DevBI が始めて、確定するため）
- 文を組み立てて実行するもの: `EXEC(`・`EXECUTE(`（文字の SQL）、`sp_executesql`、`EXECUTE IMMEDIATE`、`PREPARE`
- 外に出るもの、サーバーを動かすもの: `OPENROWSET`、`OPENDATASOURCE`、`OPENQUERY`、`xp_` で始まる名前、`USE`、`SHUTDOWN`、`KILL`、`BACKUP`、`RESTORE`、`DBCC`、`ATTACH`、`PRAGMA`
- `SELECT … INTO`、2 つ目の文（`;` のあとに文があるもの）
- `WHERE` のない `UPDATE`・`DELETE`（全部の行を変えたいときも `WHERE 1 = 1` とわざと書く）

これは「うっかり」を止めるための確かめです。いちばん確かな守りは、書き込み用のデータベースのユーザーの権限です（[6.1](#61-データベースのユーザーを分ける)）。

### 5.3 パラメーター

- 型（`text`・`integer`・`number`・`date`・`datetime`・`boolean`）の確かめは、今と同じです。合わない値は `400` です。
- `max` と `min` を足します。`text` は文字の数（既定は今と同じ 4,000）、数と日付は値の範囲です。
- **`values` の候補を、サーバーでも確かめます。** 読み取りでは、候補は入力欄に出すだけでした。書き戻しでは、候補のデータセット（`api/visit_results.sql`）を、同じ利用者として読み、その 1 列目にない値を `400` で断ります。候補のデータセットにパラメーターがあるとき（顧客によって候補が変わる、など）は、サーバーでは確かめられないので、`devbi-check` が注意を出します。そのときは SQL の側で確かめます（`WHERE … AND EXISTS (SELECT 1 FROM visit_results WHERE code = :result)`、か外部キー）。
- `optional` のないパラメーターに `null` や空の文字が来たら `400` です。
- 複数の値（`integer[]`）は、今と同じく `IN (:ids)` の形でだけ使えます。まとめて承認するときに（`WHERE id IN (:ids) AND status = '承認待ち'`）。
- `:user.id` と `:user.<属性>` は、行レベル制御と同じです。ブラウザから送ることはできません。
- パラメーターの名前は、画面の入力欄と、表の列から値を入れるときの名前です（[7.1](#71-表の行のボタン)）。

### 5.4 `-- expect:` と、2 人が同時に直したとき

`-- expect:` は、変わるはずの行の数です。実行のあと、変わった行の数がこれに合わなければ、**取り消して（ロールバック）** `409` を返し、画面は「ほかの人が先に直したか、もう対象ではありません。読み直してください」と出して表を読み直します。

| 書き方 | 意味 |
| --- | --- |
| `-- expect: 1` | ちょうど 1 行 |
| `-- expect: 0-1` | 0 行か 1 行（あれば変える） |
| `-- expect: 1+` | 1 行以上 |
| `-- expect: any` | 何行でもよい（わざと決めないしるし） |

- `INSERT … VALUES` は、書かなければ `1` とします（`ON CONFLICT` と `ON DUPLICATE KEY UPDATE` のあるものは、数が変わるので書かなければエラー）。`INSERT … SELECT` と、UPDATE・DELETE・MERGE は、書かなければエラーです。
- `CALL`・`EXEC` は、データベースが変わった行の数を正しく返さないので、`-- expect:` は書けません。確かめはストアドプロシージャの中に書き、合わなければエラーを出します（[5.5](#55-利用者に見せるエラー)）。

**同時に直したとき**は、版（`version`）の列で止めるのを勧めます。表を読むときに `version` も読み、操作に渡し、`WHERE … AND version = :version` で書き、`version = version + 1` で進めます。別の人が先に直していれば、変わる行が 0 になり、`-- expect: 1` で止まります。SQL Server の `rowversion` の列でも同じことができます。

### 5.5 利用者に見せるエラー

データベースのエラーは、今と同じく、ブラウザには短い文だけを返し、詳しいことはサーバーのログに書きます（表や列の名前を見せないため）。ただし、**SQL やストアドプロシージャがわざと出したエラーの文は、そのまま利用者に見せます**（`422`）。入力の決まり（「承認待ちのものだけ承認できます」「この日はもう予約があります」）を、データベースの側で書けるようにするためです。

| データベース | わざと出すエラー |
| --- | --- |
| SQL Server | `THROW 50001, N'この日はもう予約があります', 1;`（番号 50000 以上） |
| Oracle | `RAISE_APPLICATION_ERROR(-20001, 'この日はもう予約があります');`（-20000〜-20999） |
| PostgreSQL | `RAISE EXCEPTION 'この日はもう予約があります';`（SQLSTATE `P0001`） |
| MySQL・MariaDB | `SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'この日はもう予約があります';` |
| SQLite | トリガーの中の `RAISE(ABORT, 'この日はもう予約があります')` |

一意の制約（同じ番号の 2 つ目）や外部キーの違反は、「同じものがもうあります」「関係するデータがありません」のような決まった文にします。

### 5.6 よくある書き方

```sql
-- actions/visit_new.sql。訪問の予定を足す。
-- param: customer_id integer label=顧客 values=my_customers
-- param: visit_at datetime label=日時
-- param: purpose text label=目的 max=100
-- roles: 営業
INSERT INTO visits (customer_id, visit_at, purpose, owner, status, version, updated_by, updated_at)
VALUES (:customer_id, :visit_at, :purpose, :user.id, '未入力', 0, :user.id, CURRENT_TIMESTAMP)
```

```sql
-- actions/visit_approve.sql。まとめて承認する。課長だけ、自分の課の分だけ。
-- param: ids integer[] hidden
-- roles: 営業課長
-- expect: 1+
UPDATE visits SET status = '承認済み', approved_by = :user.id, approved_at = CURRENT_TIMESTAMP
 WHERE id IN (:ids) AND status = '承認待ち'
   AND owner IN (SELECT login FROM staff WHERE section = :user.section)
```

```sql
-- actions/order_reserve.sql。在庫の引き当ては基幹のストアドプロシージャに任せる（SQL Server）。
-- param: order_no text hidden
-- roles: 受注
EXEC dbo.reserve_stock @order_no = :order_no, @user = :user.id
```

あれば変え、なければ足す（予算の入力など）は、データベースごとに書き方が違います（SQL Server・Oracle は `MERGE`、PostgreSQL・SQLite は `INSERT … ON CONFLICT … DO UPDATE`、MySQL は `INSERT … ON DUPLICATE KEY UPDATE`）。PostgreSQL・SQLite・MySQL の形は `INSERT` で始まるので、`-- expect:` を書きます。PostgreSQL と SQLite は足しても変えても 1 行と数えるので `-- expect: 1`、MySQL の `ON DUPLICATE KEY UPDATE` は変えた行を 2 と数えるので `-- expect: 1+` にします（[9 章](#9-データベースごとの実行)）。

## 6. 守り

### 6.1 データベースのユーザーを分ける

| 接続 | 変数 | ユーザーに与える権限 |
| --- | --- | --- |
| 読み取り（今のまま） | `DEVBI_DB`、`DEVBI_DB_<名前>` | SELECT だけ |
| 書き込み（新しい） | `DEVBI_WRITE_DB`、`DEVBI_WRITE_DB_<名前>` | 入力用の表への INSERT・UPDATE（要るときだけ DELETE）と、決めたストアドプロシージャの EXECUTE だけ。SELECT は、`WHERE` と `values` で読む表だけ |

- 名前を `DEVBI_DB_WRITE` にしないのは、今の読み取りの `-- connection: write` が `DEVBI_DB_WRITE` を読むためです（ぶつからないように、前を変えます）。
- `actions/*.sql` の `-- connection: sales` は `DEVBI_WRITE_DB_SALES` を使います。**`DEVBI_DB` には戻りません。** 書き込み用の変数がなければ、その操作は使えません（`api/schema` に出さず、呼ぶと `404`。サーバーのログと `devbi-check` に理由を出す）。
- 書き込み用と読み取り用の URL が同じなら、`devbi-check` が注意を出します（読み取りのユーザーに書き込みの権限があることになるため）。SQLite は同じファイルでよい（読み取りは読み取り専用で開くため）。
- deploying.md に、SQL Server・PostgreSQL・Oracle・MySQL の権限の付け方（`GRANT INSERT, UPDATE ON visits TO devbi_write` など）を書きます。

### 6.2 書き込みの口が開く条件

- `actions/` のフォルダに SQL ファイルがあり、**かつ**その接続の `DEVBI_WRITE_DB` があるときだけです。
- `devbi-serve --no-actions` と Node の `actions: false` で、ファイルがあっても閉じられます。
- `actions/` の SQL は、`api/` と同じく、ビルドに入れず、開発サーバーもブラウザに渡しません（`server.fs.deny` に `**/actions/**/*.sql`）。

### 6.3 利用者と役割

- 書き戻しには、**いつも**ログインした利用者が要ります。行レベルのモードかどうかに関係なく、利用者がいなければ `401` です。
- `-- roles:` に書いた役割のどれかを持たない人には `403` を返し、`api/schema` の `actions` にも出しません。役割の比べ方は、行レベル制御と同じです。
- 「本人の行だけ」「自分の課の分だけ」は、SQL の `WHERE` に `:user.id`・`:user.<属性>` で書きます。合わない行は変わらないので、`-- expect:` で止まります。
- 属性と役割は、読み取りと同じく、ホストが渡したものか、`access/user.sql` で表から引いたものです。

### 6.4 ほかのサイトから勝手に書かせる攻撃（CSRF）

ログインが Cookie や Windows 認証のとき、ほかのサイトのページが、見ている人のブラウザから DevBI に書かせようとすることがあります。次の 3 つで止めます。

1. `Content-Type: application/json` だけを受け付ける（今の `api/query` と同じ。ほかのサイトのフォームからは送れず、スクリプトから送るとブラウザが先に確かめる）。
2. ブラウザの `Sec-Fetch-Site`（なければ `Origin` と宛先の `Host`）が同じオリジンでなければ `403`。埋め込みでほかのオリジンから呼ぶときは、`allowedOrigins` に書いたものだけを通す。（作ったときに順を入れ替えました。`Sec-Fetch-Site` はブラウザが決めて、ページからは変えられず、プロキシの後ろで `Host` が変わっても正しいため）
3. ホストの CSRF のトークンは、今の `mount` の `fetch` でヘッダーに足せる（ASP.NET の偽造防止トークンなど）。C# の見本は、トークンを確かめる形にする。（作ったときに足しました: `XSRF-TOKEN` の Cookie で渡したトークンは、画面が書き込みのたびに `X-XSRF-TOKEN` ヘッダーで送る。`fetch` は要らない）

### 6.5 記録

操作ごとに 1 行、JSON Lines で書きます。

```json
{"at":"2026-12-05T10:15:03+09:00","user":"sato","action":"visit_result","params":{"id":12,"version":3,"result":"受注見込み","note":"来週に正式な見積"},"rows":1,"status":200,"ms":42}
```

- 書く先: `devbi-serve --action-log <ファイル>`、Node の `actionLog(entry)`、C# の `DevBIOptions.ActionLog`（`ILogger` に渡す見本つき）。既定は、サーバーのログ（`log`）に 1 行。
- 断ったもの（`400`・`403`・`409`・`422`）も書きます。値は 1 つにつき 200 文字まで、`-- log: no-values` なら名前だけ（エラーの文にも値を書かない）。
- 記録はブラウザには返しません。管理画面（devbi-catalog）の閲覧数と同じく、数えて出すのはあとで考えます。
- データベースの中にも残したいときは、SQL に `updated_by = :user.id` を書く（5.6 の例）か、データベースのトリガーで履歴の表に書きます。

### 6.6 時間と大きさの上限

時間の上限は読み取りと同じ（既定 60 秒）、本文は 256 KB まで、1 つのリクエストで 1 つの操作です。同じボタンの二度押しは、画面が実行中のボタンを止めて防ぎます。サーバーでは止めないので、二度押しで困る `INSERT` は、データベースの一意の制約で止めます。

## 7. 画面

### 7.1 表の行のボタン

データセットの表（`query.dataset`）の `options.actions` に書きます。

| キー | 中身 |
| --- | --- |
| `label` | ボタンの文字 |
| `action` | `actions/<名前>.sql` の名前 |
| `params` | パラメーターに入れる列: `{ "id": "訪問ID" }`。書かなければ、パラメーターと同じ名前の列 |
| `when` | このボタンを出す行: `{ "status": ["未入力", "差し戻し"] }`。画面だけの決まりで、守りはサーバー（2.2） |
| `confirm` | 押したときの確かめの文（「承認しますか？」）。書かなければ聞かない |
| `kind` | `primary`（既定）か `danger`（消すとき。赤い枠） |

- 列から埋まらない、`hidden` でないパラメーターがあれば、押したときに小さな入力欄を開いて聞きます（「結果を入れる」の結果とメモ）。
- 行を選んで（チェック）まとめて実行するボタンは、`"multiple": true` で表の上に出します。パラメーターが `integer[]` のとき、選んだ行の値をまとめて渡します（5.6 のまとめて承認）。
- 指標ファイルの表（`query.dataset` のない表）には付けられません（行の元がわからないため）。

### 7.2 入力のタイル

```json
{ "id": "new-visit", "type": "form", "x": 8, "y": 0, "w": 4, "h": 5, "title": "訪問の予定を足す",
  "query": { "action": "visit_new" },
  "options": { "submit": "足す", "values": { "customer_id": "$customer" }, "after": "clear" } }
```

- 入力欄は、`-- param:` の順に、型に合う形で並べます（日付は日付の欄、`values` は選ぶ欄、`boolean` はチェック）。今のパラメーターの欄と同じ部品です。
- `values` は最初の値です。`"$customer"` はダッシュボードのパラメーター（パラメーターの欄）の値で、変われば入れ直します。
- `after` は保存のあと: `clear`（既定。最初の値に戻す）か `keep`。
- 印刷と Excel・CSV の書き出しには出しません。

### 7.3 表の中で直す

```json
"options": { "edit": { "action": "budget_set", "columns": ["予算"], "params": { "month": "月", "section": "課" } } }
```

- `columns` の列だけを、spreadsheet-grid で直せるようにします（ほかの列は今のまま読み取り専用）。
- 行を離れたとき（か Enter）、その行の値で操作を 1 回実行します。成功した行は印が消え、失敗した行は赤い印と理由をセルに出します。`409` の行は、その行を読み直します。
- データセットに `-- key:` が要ります（どの行かを見分けるため）。
- 貼り付け（Excel からの範囲の貼り付け）も、行ごとの実行になります。何行も貼ったときは、全部が終わってから成功と失敗の数を出します。

### 7.4 実行のあと

- 成功したら、タイルの上に「保存しました」を少し出し、**同じダッシュボードのデータを読み直します**（今の「更新」と同じ。スナップショットから読むタイルも、データベースから読み直す）。
- 埋め込み先には `mount(…, { onAction({ name, rows }) })` で知らせます（アプリの側の画面も直すとき）。

### 7.5 自作タイル（JSX）から

```tsx
import { useDevbiAction } from "@devbi/react";

const { run, running, error } = useDevbiAction("visit_result");
await run({ id: r.id, version: r.version, result: "受注見込み" }); // → { rows: 1 }。あとで読み直す
```

`pnpm gen` が、操作のパラメーターの名前と型を `.devbi/` に書き、`run` の引数に型を付けます（今のデータセットの行の型と同じ）。込み入った入力画面（明細の多い伝票）は、このフックで自作タイルとして書けます。

### 7.6 役割のない人と、古いサーバー

- `api/schema` の `actions` にない操作のボタンとタイルは、出しません（その人に役割がない）。
- サーバーが書き戻しを知らない（`api/schema` に `actions` がない、`api/action` が `404`）ときは、ボタンを出さず、入力のタイルには「このサーバーは入力に対応していません」と出します。

## 8. API の形

`POST …/api/action`:

```json
{ "name": "visit_result", "params": { "id": 12, "version": 3, "result": "受注見込み", "note": "来週に正式な見積" } }
```

| 状態 | 本文 | とき |
| --- | --- | --- |
| `200` | `{ "rows": 1 }` | 確定した |
| `400` | `{ "error": "…" }` | パラメーターの型・候補・長さが合わない |
| `401` | `{ "error": "…", "access": 1 }` | ログインしていない |
| `403` | `{ "error": "…" }` | 役割がない、ほかのサイトから |
| `404` | `{ "error": "…" }` | その操作がない、書き戻しが閉じている |
| `409` | `{ "error": "…", "rows": 0 }` | 変わった行の数が `-- expect:` に合わず、取り消した |
| `415` | `{ "error": "…" }` | JSON でない |
| `422` | `{ "error": "この日はもう予約があります" }` | SQL がわざと出したエラー（5.5） |
| `500` | `{ "error": "…" }` | そのほか（詳しくはサーバーのログ） |

`GET …/api/schema` に足すもの:

```json
{ "datasets": [ … ], "access": 1,
  "actions": [ { "name": "visit_result", "description": "訪問の結果を入れる。担当の本人だけ。",
                 "parameters": [ { "name": "result", "type": "text", "label": "結果", "values": "visit_results" }, … ] } ] }
```

`actions` は、その人が使える操作だけです。書き戻しが閉じているサーバーは、`actions` を出しません。

## 9. データベースごとの実行

| データベース | 書き込み用の接続 | トランザクション | 変わった行の数 | 気をつけること |
| --- | --- | --- | --- | --- |
| SQLite | 読み取りとは別に、書ける形でファイルを開く（`node:sqlite`） | `BEGIN IMMEDIATE` … `COMMIT` | `changes` | 待ち時間（`busy_timeout`）を 5 秒に。ファイルのある場所に書ける権限が要る |
| PostgreSQL | `pg` のプール | `BEGIN` … `COMMIT`、`SET LOCAL statement_timeout` | `rowCount` | `CALL` の `rowCount` は数でない（`-- expect:` を断るのはこのため） |
| SQL Server | `mssql` のプール | `Transaction` … `commit()` | `rowsAffected` の合計 | トリガーが別の表を変えると数が増える（`SET NOCOUNT ON` をトリガーに書く）。ストアドプロシージャは `SET NOCOUNT ON` を勧める |
| Oracle | `oracledb` のプール（`autoCommit: false`） | 文の実行 … `commit()` | `rowsAffected` | `CALL` はかっこが要る（`CALL p()`）。日付は今と同じく `TO_DATE` に書き換える |
| MySQL・MariaDB | `mysql2` のプール | `START TRANSACTION READ WRITE` … `COMMIT` | `affectedRows` | 既定では「値が変わった行」を数え、同じ値で UPDATE した行を 0 と数える。接続に `FOUND_ROWS` を付けて「合った行」を数える（ほかのデータベースと同じにする）。`ON DUPLICATE KEY UPDATE` は、変えた行を 2 と数える（5.6） |

パラメーターの渡し方（日付を文字で渡して SQL の側で日付にする、など）は、読み取りと同じ書き換えを使います。

## 10. ホストごと

- **`devbi-serve`**: `DEVBI_WRITE_DB` があれば書き戻しを開きます。足すオプションは `--action-log <ファイル>`、`--no-actions`、`--allowed-origin <オリジン>`。利用者は今の `--user-header`（前に置いた IIS や nginx がログインを確かめて渡す）で受け取ります。`--user-header` のない置き方では、書き戻しは使えません（全員 `401`。起動のときに「書き戻しには --user-header が要ります」と出す）。
- **Node（`@devbi/server`）、Next.js**: `createApiHandler({ …, actions?, actionLog?, allowedOrigins? })`。`handle`・`fetch` が `api/action` にも答え、`run` と同じく `action(name, params, { user })` を足します。Next.js の `route.ts` はそのまま（`fetch` を渡しているため）。
- **C#（ASP.NET）**: `MapDevBIApi` と `DevBIHttpHandler` に `api/action` を足します。利用者は今の `HttpContext.User`。ASP.NET Core では偽造防止トークン（`IAntiforgery`）を確かめる形を見本にします。WebForms・MVC 5 は `__RequestVerificationToken` を `mount` の `fetch` で送る見本にします。パリティのテストに、`actions/*.sql` の読み方と、書ける文の確かめを足します。
- **開発サーバー（Vite）**: `.env.local` の `DEVBI_WRITE_DB` に書きます。**開発用のデータベースを指すことを強く勧めます。** 書き戻しのあるプロジェクトでは、開発サーバーの画面の上に「書き込み先: devdb.example.local / sales」と出します。利用者は `devUsers` で選んだ人で、選んでいなければ `401`（「表示する利用者」で選ぶように出す）。`vite preview` は `devUsers` を読まないので、書き戻しは `401` です。
- **静的なサイト**: 書き戻しはありません（ボタンとタイルは 7.6 のとおり出さない）。

## 11. 今ある仕組みへの影響

- **`devbi-check`**: `actions/*.sql` の書き方（5.1〜5.4）、`-- roles:` の書き忘れ、型のないパラメーター、`values` のデータセットがあるか、`DEVBI_WRITE_DB` があるか、読み取りと同じ URL でないか、dash.json の `actions`・`form`・`edit` が指す操作とパラメーターがあるか、`edit` の表に `-- key:` があるか。データベースにつなげるときは、文を準備（prepare）だけして確かめ、実行はしない。
- **`pnpm gen`**: 操作のパラメーターの型（7.5）と、dash.json の補完（`action` の名前）。
- **GUI エディタ**: タイルの種類に「入力」を足し、設定欄で操作を選ぶ。表の `actions` と `edit` は、まず JSON で書く（今の `click` と同じ）。
- **管理画面（devbi-catalog）**: プロジェクトの画面に「操作」の一覧（説明、役割、書く表、使っているダッシュボード）を足す。書く操作は、どの役割の人が何を変えられるかを管理者が見る、いちばん大事な一覧になる。
- **行レベル制御**: 利用者、`:user.`、`-- roles:`、`access/user.sql`、`devUsers` をそのまま使う。行レベルのモードでないプロジェクトでも、書き戻しには利用者が要る（6.3）。`actions/*.sql` の `:user.` と `-- roles:` では、読み取りの行レベルのモードは入らない（モードは今と同じく `api/*.sql` と `access/` で決まる。書き戻しを足しただけで、全部の `api/*.sql` に `-- access: all` が要るようにはしない）。利用者を受け取っているのにモードでないときの注意（「本番では requireUser を付けます」）は、書き戻しのためだけに利用者を受け取っているプロジェクトでは出さない。
- **スナップショット**: 変わらない。書き戻しのあとの読み直しは、データベースから読む（7.4）。
- **ファイル出力・印刷**: ボタンと入力のタイルは出さない。
- **ドキュメント**: reference.md に「データベースに書き込む（書き戻し）」の節、deploying.md にデータベースのユーザーの分け方と権限、CSRF、開発用のデータベース、manual-check.md に見本での確かめ方。docs/index.md の「DevBI がしないこと」に、画面からアプリを作る仕組みとワークフローのエンジンを足す。
- **見本**: `examples/sales` の予定表（担当者の予定）から、予定を足す・直す・消す（[14 章](#14-決めること)の 8 で、受注の対応状況から変えた）。空いた日を押すと足し、予定を押すと直す・消す。担当者は自分の予定だけを直せる（`:user.id`）。`examples/sales` 全体を行レベルのモードにしないよう、開発サーバーの `devUsers` だけで利用者を渡す。ボタンを押すと git の `db/sales.sqlite` が変わってしまうので、見本は、git に入れない作業用のコピー（`db/work.sqlite`）を読み書きする形にする（作り方は作るときに決める）。

## 12. 落とし穴と対策（まとめ）

| 落とし穴 | 対策 |
| --- | --- |
| 読み取りのユーザーに書き込みの権限を付けてしまう | 書き込みは `DEVBI_WRITE_DB` だけ、`DEVBI_DB` に戻らない。同じ URL なら `devbi-check` が注意 |
| 開発サーバーから本番のデータベースに書いてしまう | 開発サーバーの画面に書き込み先を出す。deploying.md と AGENTS.md に、開発用のデータベースを使うよう書く |
| `WHERE` を書き忘れて全部の行を変える | `WHERE` のない UPDATE・DELETE はエラー。`-- expect:` で数を決める |
| 2 人が同時に直して、後の人が上書きする | 版の列と `-- expect: 1`（5.4） |
| 画面でボタンを隠しただけで守ったつもりになる | 役割と行の決まりは SQL とサーバー（2.2）。`devbi-check` が `-- roles:` の書き忘れを止める |
| ほかのサイトから書かせられる | JSON だけ、同じオリジンだけ、ホストの CSRF のトークン（6.4） |
| 基幹の表に直接書いて、基幹の決まりを飛ばす | 入力用の表に書くか、基幹の担当が用意したストアドプロシージャを呼ぶ（deploying.md に書く） |
| データベースのエラーで表の名前が見える | わざと出したエラーだけを見せ、ほかは短い文（5.5） |
| MySQL で同じ値の UPDATE が 0 行になり、`409` になる | `FOUND_ROWS` で「合った行」を数える（9 章） |
| 古いサーバー（コピーした C#）が書き戻しを知らない | `404` になり、画面はボタンを出さない（7.6）。書けないほうに倒れる |
| 記録に個人の情報が残る | `-- log: no-values`。記録のファイルの置き場所の権限を deploying.md に書く |

## 13. 作る順番（PR の分け方）

1. **この設計書**（と、[business-features.md](business-features.md) の決まったこと）。
2. **サーバーの中心（Node）**: `actions/*.sql` の読み方と書ける文の確かめ、`-- roles:`・`-- expect:`・`-- log:`、`values` の確かめ、書き込み用の接続（まず SQLite と PostgreSQL）、`POST api/action`、`api/schema` の `actions`、CSRF の確かめ、記録、`devbi-serve` のオプション、`server.fs.deny`。reference に節を足す。 **作りました。** 作るときに決めたこと:
   - `api/schema` の操作のパラメーターは、`params` ではなく `parameters`（データセットと同じ形に、`max`・`min` が足される。`datetime` の `max`・`min` は `2026-12-31 23:59:00` の形にそろえる）。
   - `-- expect:` は `1`・`0-1`・`1+`・`any` のほかに、`2`・`0-5` のような数も書ける。書かなくてよい INSERT は、1 行の `VALUES` のほかに `DEFAULT VALUES` と MySQL の `INSERT … SET`。`INSERT OR …`・`INSERT IGNORE`・2 行以上の `VALUES` は書く。
   - `optional` のテキストに来た空の文字と空白だけの文字は、NULL にする（入れなかったのと同じ。`min` も見ない）。`text` の `max` は 50,000 まで（本文の 256 KB に収まる数）。日付の `min`・`max` に `today` などの言葉は使えない（サーバーの日と見る人の日がずれることがあるため）。
   - 書ける文の確かめに足したもの: `INSERT`・`UPDATE`・`DELETE`・`MERGE`・`CALL`・`EXEC` は文の最初にだけ（MERGE の `THEN` のあと、Oracle の MERGE の `DELETE WHERE`、`ON CONFLICT … DO` と `ON DUPLICATE KEY` のあとの `UPDATE` は別。SQL Server で `;` なしに 2 つの文を続けたものを止めるため）。`INTO` は INSERT・MERGE の書き込む先だけ。`.` のあとの名前は列として読む（`t.backup`）が、`xp_`・`sp_executesql`・`OPENROWSET` などは `.` のあとでも断る。`LOCK`・`DECLARE`・`VACUUM` なども断る。UPDATE・DELETE の `WHERE` は、括弧の外に要る（副問い合わせの中の WHERE だけでは足りない）。MySQL の `/*! … */` の中も読む。
   - ほかのサイトからの確かめは、ブラウザの `Sec-Fetch-Site` を先に見る（前のサーバーが `Host` を変えても、ブラウザが見たオリジンで決められるため）。ないときだけ `Origin` と `Host` を比べる。どちらもないものは通す（ブラウザがほかのサイトのページから送るものには `Origin` が付くため）。名前を読む前に断ったもの（`403`・`401`・`415`）も、`action` のない行で記録する。
   - 表の決まりのうち、`CHECK` も `422`（「値がデータベースの決まりに合いません」）。NOT NULL は `500`（SQL の書き間違いのことが多いため）。SQLite の外部キーは、書き込み用の接続で確かめる（`node:sqlite` の既定）。SQLite のファイルがなければ、作らずにエラー。
   - ブラウザが途中でやめても、書き込みは止めない（最後まで行って、確定か取り消し）。
   - `CALL`・`EXEC` の答えは `{}`（`rows` なし）。Node の既定の記録は、サーバーのログに `書き戻し {…}` の 1 行。`createApiHandler` に `action(name, params, { user })` を足した（`run` と同じく、エラーに `status`）。
   - `devbi-serve --user-header` は、今までどおり読み取りを行レベルのモードにする（書き戻しのためだけにモードを外す形は作らなかった。要るとわかってから）。
   - 別の目でのレビューのあとに足したもの: PostgreSQL には、パラメーターのない文も拡張問い合わせで送る（`pg` 8.12 以降。PostgreSQL が 2 つ目の文を断るので、DevBI の読み違いがあっても 2 つ目は動かない）。PostgreSQL の `/* */` は入れ子で読み、`#`・`@`・数のあとの `$tag$` は引用符として読む（SQL Server の入れ子のコメントは、C# と一緒に 3 で）。SQLite のロック待ちは、サーバーを止めないように、少しずつ待ち直して 5 秒まで（だめなら `503`）、同じサーバーの書き込みは 1 つずつ。役割は、ファイルを読んですぐ確かめる（役割のない人に、接続先や書き間違いを見せない）。`-- log: no-values` では、記録の `error` にも値を書かない。数・日付・真偽の `optional` も、空の文字は NULL。`datetime` の範囲は、`…:00` と `…:00.000` を同じ時刻として比べる。文字の数は JavaScript の数え方のまま（SQL Server の `nvarchar` と同じで、列の長さを超えない）。
3. **SQL Server・Oracle・MySQL** の書き込み（9 章）。CI のデータベースで、同じ操作が同じ結果になることを確かめる。 **作りました。** 作るときに決めたこと:
   - SQL Server は、`;` がなくても続けて書いた文をすべて実行し、1 つの文だけを送る方法がない。そのため書ける文の確かめを SQL Server だけ強くした: 括弧の外の `SET`（UPDATE の最初の SET と MERGE の `UPDATE SET` 以外）、`SELECT`（`INSERT … SELECT` の最初と `UNION` などのあと以外）、`IF`・`WHILE`・`WAITFOR`・`PRINT`・`RAISERROR`・`RETURN`・`TRIGGER`・`TRAN` などを断る。入れ子のコメントも SQL Server と同じに読む（C# の読み方も一緒に変えた）。
   - SQL Server は `SET XACT_ABORT ON`（どこでエラーになっても全部を取り消す）と `SET NOCOUNT OFF` で始め、変わった行の数は最後の数（トリガーの数は前に来る）。`MERGE` の終わりの `;` は DevBI が足す（文の終わりが `--` のコメントでもよいように、次の行に）。わざと出すエラーは番号 50000 以上（`THROW`・`RAISERROR`）、2627・2601 は同じキー、547 は外部キーか `CHECK`（文の中の英語の `CHECK` で分ける）。
   - Oracle は `RAISE_APPLICATION_ERROR`（-20000〜-20999）の文だけを見せる。ORA-00001 は同じキー、ORA-02291・02292 は外部キー、ORA-02290 は `CHECK`。時間の上限で `break()` を送っても、ほかの人のロックを待つ文が止まらないことがある（帯域外の中断が届かないネットワーク）。そのときは 2 秒あとに答えを返し、文が終わってから取り消して接続を捨てる。
   - MySQL・MariaDB は `START TRANSACTION` とプリペアドステートメント（2 つ目の文は送れない）。`SIGNAL`（1644）はそのまま見せる、1062 は同じキー、1451・1452 は外部キー、3819（MySQL）・4025（MariaDB）は `CHECK`。変わった行は「合った行」の数（`FOUND_ROWS`。同じ値に変えた行も数える。ほかのデータベースと同じ）。
   - 外部キーの文は、両方の向き（ないものを指した、ほかから使われている行を消そうとした）に合う「関係するデータと合いません（ないものを指しているか、ほかのデータから使われています）」に変えた。データベースによって向きがわからないため。
   - `CALL`・`EXEC` の答えは、ドライバーが数を返しても `{}`（プロシージャの中の行の数ではないため）。
   - 別の目のレビューのあと（2026-12-06）: SQL Server が言葉をどこで区切るかを、SQL Server 2022 で BMP の全文字について確かめ、TypeScript と C# の読み方を合わせた（読み取りの確かめも）。数のすぐあとの言葉（`1DROP`、`1e1SELECT`、`1eSET`、`0xTRUNCATE`。SQL Server は `1e` も数と読む）、お金の記号のあと（`$1`、`¥` など通貨の記号 33 字）、SQL Server が空白と読む U+0085・U+200B のあとは、別の言葉。Oracle の `1f`・`1d`（`1fFOR UPDATE`）も数と読む。名前の中に続く文字は、空白と通貨の記号のほかの非 ASCII 文字（変えていない）。
   - SQL Server でさらに断るもの: 引用符で囲んだ名前（`[sp_executesql]`、`[master].[sys].[xp_cmdshell]`）と、`sp_execute`・`sp_prepexec`・`sp_cursor…`・`sp_MSforeach…`・`sp_OA…`・`sp_configure`・`sp_start_job` など。`INSERT … VALUES (…)` のあとの `SELECT`。文が終わりうるところ（数、文字、パラメーター、`[名前]`、`)`、`.*`、`NULL`・`END`・`DEFAULT`・`CURRENT_TIMESTAMP`・`@@…` など）のあとの `(SELECT …)`（実際に 2 つ目の文として動くことを確かめた。ふつうの言葉のあとの `(` は関数の呼び出しで、エラーになる）。`ADD`、`END CONVERSATION`。`SEND`・`RECEIVE` は予約語でないので、名前が来るところ（`SET`・`WHERE`・`,` などのあと）では断らない。
   - そのうえで、SQL Server の文が結果の行を返したら（`OUTPUT` 句の 1 つと `EXEC` は別）取り消してエラーにする。言葉の確かめで漏れた 2 つ目の文が `-- expect:` の数をごまかすのを止めるため（行の数は最後の文のものなので）。
   - 時間の上限で止めると決めたあとは、文がちょうど終わっていても確定しない（SQL Server の取り消し、MySQL の `KILL QUERY` が、確定の最中に届かないように）。Oracle は、文が終わった時点で 2 つのタイマーを止める（確定の最中に「2 秒あと」が来て接続が戻らない、を防ぐ）。Oracle の接続が空くのを待つのも上限のうちで、空かなければ `503`（止まらない文が 4 つ残っても、5 つ目が 60 秒待って `500` にならない）。
   - MySQL の `SIGNAL` で `MYSQL_ERRNO` を決めたもの（SQLSTATE `45000`）も `422`。SQL Server の 547 は、外部キーの言葉（`FOREIGN KEY`・`REFERENCE`）を先に見る（制約の名前に `CHECK` が入っていても間違えない）。
4. **画面**: 表の行のボタン、入力のタイル、実行のあとの読み直し、`useDevbiAction`、`onAction`、開発サーバー（書き込み先の表示、`devUsers`）、`examples/sales` の見本と e2e。 **作りました。** 作るときに決めたこと:
   - 見る人が実行してよい操作は、ページを開いたときに `api/schema` の `actions` から読む（人ごとに違うので、ビルドには入れない）。API と `fetch` ごとに 1 回で、開発サーバーで利用者を変えるとページを読み直す。`actions` のない答え・`404` は「書き戻しを知らないサーバー」、`401` は「ログインしていない」。
   - 行のボタンの `hidden` でないパラメーターは、列から埋まっても**いつも聞く**（その行の値を最初から入れた入力欄で。7.1 の「埋まらないものだけ聞く」から変えた）。直すボタンが、そのまま「今の値を見て直す」箱になるため。入力欄も `confirm` もないボタンは、押すとすぐに実行する。`hidden` で列のないものは、`optional` なら送らず、そうでなければ誤り。
   - `multiple` のボタン: 複数の値のパラメーターには、選んだ行の値を同じものは 1 つにして入れる。1 つの値の `hidden` のパラメーターを列から入れるのはエラー（行ごとに違いうるため。`hidden` でない 1 つの値は入力欄で 1 度聞く）。選んだ行がどれも `when` に合うときだけ押せる。検索や絞り込みを変えるとチェックを外す（見えない行まで実行しないため）。`"rows": "server"` の表では使えない（ブラウザが全部の行を持たないため）。
   - `params` にないパラメーター名、列のない `hidden`、`[]` のパラメーターに `multiple` がない、などの誤りは、表の上に文を出して、そのボタンだけを出さない（表は出す）。dash.json だけで決まる誤り（キーの名前や型）は、dash.json を読むときのエラー。
   - 入力のタイルは、見る人が実行してよくないとき、本番では出さない（何も置かない）。開発サーバーでは、わけ（利用者を選ぶ、役割がない）をタイルに出す。書き戻しを知らないサーバーでは「このサーバーは入力に対応していません」。`hidden` のパラメーターは `options.values` から（ないと誤り）。`"$<名前>"` はダッシュボードの欄にあるパラメーターだけで、欄が空なら「先に…を選んでください」。
   - 入力欄: `values=` は選ぶ欄（候補のデータセットのパラメーターは、同じ名前の入力欄、なければダッシュボードの欄の値）。`boolean` はチェック（`optional` なら はい・いいえ）。`text` で `max` が 100 より大きいものは何行もの欄。箱が開いたら、最初の入れられる欄にカーソル（入力欄のない `danger` は「キャンセル」）。
   - `409` のときも読み直し、答えの文に「画面のデータは、今のものに読み直しました。」を足す。行のボタンの箱は閉じて、その文を表の上に出す（箱が持つ版は古いまま。もう一度押せば読み直した行から始まる）。入力のタイルは入れた値のままその文を出す。サーバーにつながらないときは、保存できたかどうかわからないと出す（読み直して確かめる）。
   - 行のボタンの入力欄は、その行の列の値から始める。列が空なら欄も空（パラメーターの `default` は使わない）。`boolean` は列の 1・0 も読み、`when` の `true`・`false` も 1・0 の列に合う（SQLite・MySQL・Oracle は真偽を数で返すため）。`text` のパラメーターの候補は、数の列でも文字にして送る（サーバーは型を確かめる）。
   - 入力のタイルの `"$<名前>"`: 欄が空（`null`・選んでいない）なら、要るパラメーターは「先に…を選んでください」、`optional` なら NULL。いくつも選んだ欄を 1 つの値のパラメーターに入れるときは、最初の値を使わずに「…を 1 つだけ選んでください」。
   - 箱のキー: Escape と Tab は箱のもの（表の Enter には届かない）。日本語の変換中の Escape では閉じない。保存を待つ間のボタンは `disabled` でなく `aria-disabled`（`disabled` にするとフォーカスがページに落ち、Escape も Tab の閉じ込めも効かなくなる）。フォーカスがページに落ちても、Escape と Tab は箱に効く。閉じたら押したボタンに戻り、それが消えたか押せないとき（まとめて消すのあと）は表に戻る。
   - ダッシュボードは、読んだ結果をデータセットごとに 5 つまで覚える（前はダッシュボードで 5 つ。同じパラメーターを使う表が増えると、予定表の前の週を読み直していた）。
   - 印刷では、入力のタイル、行のボタン、「操作」の列（右に固定した列がほかにないとき）、まとめて実行するボタン、表の上の文を出さない。
   - `query.action` は入力のタイルだけ、入力のタイルの `query` は `action` だけ。自作タイルの `query` に `action` は書けず、`useDevbiAction` を使う。
   - GUI エディタで入力のタイルを足すこと、入力のタイルを「コードにする」こと、`pnpm gen` が操作のパラメーターに型を付けること（7.5）は、8 に回した。
   - `examples/sales` の見本は「担当者の予定」に、予定を足す入力のタイルと、直す・消す・まとめて消すボタンの表。開発サーバーだけが `.env.development` で作業用のコピー `db/work.sqlite` を読み書きし（`vite.config.ts` が初めに作る。git に入れない。自分のデータベースで試すときは `.env.development.local`）、`devUsers` は yamada（役割「予定の入力」）と tanaka（見るだけ）。`devbi-serve` とビルドしたサイトは今までどおり読むだけ。`copy-db` は `schedules.id` をデータベースが番号を振る列にする（SQL Server は IDENTITY、Oracle は IDENTITY、MySQL は AUTO_INCREMENT）。見本の書き込みの e2e は、`DEVBI_DB` と `DEVBI_WRITE_DB` を写した先にすると、SQL Server・Oracle・MySQL でも通る（手元で確かめた。CI は SQLite だけ）。
5. **表の中で直す**（spreadsheet-grid の編集、行ごとの実行、貼り付け）。
6. **C#**: `api/action`、偽造防止トークン、パリティのテスト。 **作りました。** 作るときに決めたこと:
   - 書き戻しは `DevBIOptions.ConnectWrite`（書き込みの接続を返す関数）を渡したときだけ開く。Node は `actions/` があれば開くが、C# はアプリに組み込むので、関数を足すまでは今までと同じ読み取りだけの API にした。読み取りの `Connect` には戻らない。
   - 確かめること、その順番（書き込みの接続を開くのは、ファイルを読み進める前）、状態コード、メッセージ、記録の形は Node と同じ。書ける文、`insertsOneRow`、`actions/*.sql` の読み方（`max`・`min`、`-- expect:`、`-- log:`）、送られた値の確かめ方、ほかのサイトの確かめ方は、`sqlserver-cases.json` に Node の答えを書き出して C# と比べる。違うのは、接続先がないとき、ほかのサイトを断るとき、時間切れの案内の文（C# の名前を書く）と、同時に書ける数の決まりがないこと（ADO.NET の接続プールが決める）。
   - 変わった行の数は、SqlClient の `StatementCompleted` で最後の文の数を取る（Node と同じく、トリガーの数は前に来る）。ライブラリは SqlClient を参照しないので、`SqlException` の番号と `StatementCompleted` は名前で読む（Microsoft.Data.SqlClient でも System.Data.SqlClient でも動く）。
   - 偽造防止トークンは、ライブラリに入れず、見本とドキュメントに書く（ホストによって方式が違うため）。画面は `XSRF-TOKEN` の Cookie があれば `X-XSRF-TOKEN` ヘッダーで送る（ASP.NET Core の SPA 向けの形。同じオリジンの API にだけ）。ASP.NET Core の見本は `api/schema` でトークンを渡し、`MapDevBIApi` の `mayWrite` で確かめる（`api/action` の口そのもので確かめる。パスを比べるミドルウェアでは、`api/action/` で抜けられた。別の目のレビューで見つかった）。WebForms・MVC 5 は `DevBIHttpHandler.MayWrite` を継いで確かめる。ホストが断った書き込みは API の確かめより先に `403` で、`ActionLog` には残らない（アプリのログに書く）。
   - ホストが API と同じ形のエラーを返せるように `DevBIApi.ErrorResponse` を、Node の `action()` に当たる `RunActionAsync` を足した。
   - 見本にはログインがないので、試すときだけ `DevBI:TryUser`・`DevBI:TryRoles` で、すべてのリクエストを決まった人にする（`ASPNETCORE_ENVIRONMENT=Development` のときだけ。ほかでは起動しない）。CI では、C# のテスト（SQL Server に書く例と、Node と同じ答えかの比べ）と、見本のトークンの確かめ（`csharp.test.ts`）を流す。
7. **Next.js の見本と deploying.md**（データベースのユーザーと権限、CSRF、開発用のデータベース、記録）。 **deploying.md に書きました**（「書き込みを使う（書き戻し）」と「社外やスマホから使う」）。作るときに決めたこと:
   - 書き込みのユーザーの権限は、見本の操作（足す・直す・消す・まとめて消す）を、その権限だけのユーザーで SQL Server・PostgreSQL・Oracle・MySQL・MariaDB に流して確かめた。`WHERE` のある UPDATE・DELETE には、どれも SELECT が要る（読む列だけでよい。Oracle は表の SELECT で、`READ` では足りない）。PostgreSQL の `serial` の列は sequence の `USAGE` も（`GENERATED … AS IDENTITY` は要らない）。ストアドプロシージャの EXECUTE だけで書けるのは、SQL Server（持ち主が同じ）・Oracle（`AUTHID DEFINER`）・MySQL（`SQL SECURITY DEFINER`）の既定と、PostgreSQL の `SECURITY DEFINER`。
   - PostgreSQL では、整数のパラメーターが `bigint` で渡るので、`integer` の引数のプロシージャは `CAST(:id AS integer)` と書く（リファレンスに書いた。渡し方は読み取りと同じままにした）。
   - 外から使う方法は、VPN と、ログインを挟む前のサーバー（認証付きのリバースプロキシ）の 2 つを並べ、どちらにするかは情報システムの部署が決めるとした。DevBI の側で要ること（インターネットに直接出さない、利用者の名前の渡し方、外と中で名前が違うときの `--allowed-origin`、待ち時間）を書いた。
   - Next.js の書き込みの見本は作らなかった。`route.ts` は `POST` も `createApiHandler` に渡すので、Node と同じに書ける（deploying.md の表に書いた）。見本は、使うところが出てから。
8. **`devbi-check`・`pnpm gen`・GUI エディタ・管理画面**。2 つに分けた: 8a は `devbi-check` と `pnpm gen`、8b は GUI エディタと管理画面。8a も 8b も **作りました。** 8a で決めたこと:
   - データベースに文を読ませる（準備だけで実行しない）方法は、ページの書き込みと同じ接続で、SQLite は `prepare`、PostgreSQL は読み取り専用のトランザクションの中で `PREPARE` と `DEALLOCATE`、SQL Server は `sp_describe_first_result_set`（ない名前のエラーは、前のエラーの 1 つ目に入る）、Oracle は `getStatementInfo`、MySQL・MariaDB は `prepare` と `unprepare`。6 つのデータベースで、ない表と列がエラーになり、何も書かないことを確かめた。PostgreSQL の `CALL` は `PREPARE` できないので確かめない（そう出す）。MariaDB と Oracle は、ないストアドプロシージャの `CALL` も通る（MySQL と SQL Server はエラー）。SQL Server の `EXEC` は、結果を説明できないプロシージャ（一時表、`sp_executesql`、分岐で結果が違う。エラー 11500〜11599 だけのとき）も通し、パラメーターの名前は見ない（`sp_describe_first_result_set` が見ないため）。権限は、データベースによって実行するときに見るので、ここではわからないことがある。時間の上限は 30 秒（MySQL・MariaDB はテーブルのロック待ちを `KILL QUERY` で止める。PostgreSQL の `PREPARE` も拡張問い合わせで送り、2 つ目の文を断らせる）。
   - 書き込みの接続先がないときは、読み取りの接続先のデータベースの書き方で SQL を読む（PostgreSQL の `$$…$$` を、すべての書き方では 2 つの文と読んでしまうため）。`pnpm gen` も同じ。別の目のレビューで見つかった。
   - パラメーターには型の見本の値（`integer` は 1、`date` は `2000-01-01`、複数の値は 1 つ）と、`:user.` には見本の利用者を渡す（`preparedText`）。
   - 書き込みの接続先（`DEVBI_WRITE_DB…`）がないのは、エラーでも注意でもなく、操作の行に「確かめていません」と出すだけ（読むだけのサーバーでは置かないので）。つなげないときは注意を 1 回。読み取りと同じ URL は注意を接続先ごとに 1 回（SQLite は、読み取りを読み取り専用で開くので出さない）。
   - 操作のファイルは、`devUsers` の人ごとに流すときも 1 回だけ読む（利用者で変わらないため）。dash.json の確かめ（入力のタイルの `query.action` と `options.values`、表と予定表の `options.actions`、予定表の `options.add`）は、画面と同じ関数（`formProblems`・`tableActionProblems`・`scheduleAddProblems`）で、データベースが列を答えたときはその列で。入力のタイルの確かめは、画面の中から `formProblems` に出した。
   - `pnpm gen` は、`.devbi/env.d.ts` に `ActionRegistry`（操作ごとのパラメーターと、`run` が送る値の型。日付は文字）を書き、`useDevbiAction` が名前と値を型で確かめる。`dash.schema.json` は、入力のタイルの `query.action` と、行のボタン・予定表の `options.add` の `action` を操作の名前に限る。データベースには聞かない。
   8b で決めたこと:
   - GUI エディタは、開発サーバーが `actions/` から読んだ操作の一覧（`project.dev.actions`。名前、説明、パラメーター、書き込み先の変数、役割、読めないわけ）を使う。`api/schema` は見る人が実行してよい操作だけを返すので、作る人に全部を見せるため。ビルドには入らない（`dev` は開発サーバーだけ）。
   - 「＋ タイルを追加」の「入力」は、`actions/` に操作があるときだけ出す（`actions/` を使わないプロジェクトに、使えない種類を出さないため）。足すときは、読める操作のうち名前の順で最初のものにし、見出しはその説明の最初の言葉（`。` やかっこの前まで）。入力はほかの種類と行き来しない（書くタイルと読むタイルで、`query` の形が違うため）。
   - 設定欄の「操作」の下には、入力欄、欄のない値（`hidden`。「最初の値」に書く）、使える役割、書き込み先を出す。設定の間違いはタイルが出す（画面と `devbi-check` と同じ `formProblems`）ので、設定欄では繰り返さない。行のボタンと予定表の `options.add` は、まだ「表示」の JSON で書く。
   - 管理画面は、操作ごとに文の種類と書き込む表（またはプロシージャ）を、データベースにつながずに SQL の文字から読む（`writeTarget`。`INSERT INTO`・`UPDATE`・`DELETE FROM`・`MERGE INTO`・`CALL`・`EXEC` の次の名前を、書いたまま）。SQL Server の `UPDATE o SET … FROM dbo.orders o` と `DELETE o FROM …` は、FROM で付けた名前から表をたどる（別の目のレビューで見つかった）。MySQL の `QUICK` や PostgreSQL の `ONLY` は、そのデータベースのときだけ飛ばす（`DELETE FROM quick` の表 quick を読み違えないため）。MySQL の `UPDATE a JOIN b … SET` は、SET が書く表を決めるので、出さない。表や列があるか、権限があるかは `devbi-check` の役目。
   - 入力欄の候補の SQL（操作の `values=`）は、ページが読むので、そのダッシュボードが読む SQL に入れる（変更の履歴、つながり、使っていない SQL）。
   - ダッシュボードとのつながりは dash.json から読む（入力のタイルの `query.action`、表と予定表の `options.actions`、予定表の `options.add`）。自作タイルの `useDevbiAction` はコードを読まないのでわからない。どのダッシュボードも使わない操作は「見ておきたいもの」に出す（API から直に呼ぶこともあるので、問題にはしない）。
   - 書き込み用の変数（`DEVBI_WRITE_DB…`）も接続先に入れ、種類は `.env` か設定の `connections` から。わからなければ、読み取りの変数の書き方で SQL を読む（8a と同じ）。

2 と 3 で、行レベル制御（PR 6 つ）と同じくらいの大きさです。

2026-12-06 からは、[予定表の置き換え](business-features.md#8-おすすめの順番)のために、次の順で作っています: 予定表のタイル（見るだけ）→ 2 → 3 → 4（表の行のボタン、入力のタイル、読み直し）→ 予定表からの入力（空いた日を押して足す、予定を押して直す・消す）とスマホの e2e → 6 → スマホの仕上げと 7 → 8。5（表の中で直す）は後に回します。

**スマホの仕上げ**: **作りました。** 指で触る画面（CSS の `pointer: coarse`）では、ボタンと入力欄を高さ 44px 以上、行のボタンのある表の行を 44px（ボタンは 36px）、入力欄の文字を 16px（iPhone の Safari が、文字の小さい欄を押すと拡大して戻さないため）にした。幅ではなく指かどうかで分けたのは、タブレットを大きく、マウスのパソコンの狭い窓を今までの大きさにするため。表の部品の中（検索の欄、列のメニュー）は spreadsheet-grid の大きさのまま。

**予定表からの入力**（予定表の `options.actions` と `options.add`）: **作りました。** 作るときに決めたこと:

- 直す・消すは、予定を開いたとき（詳しい中身）の下のボタン。マスの予定に直接ボタンを並べると、狭いマスと指では押し間違えるため。書き方は表の行のボタンと同じで、`multiple` は断る（予定は 1 つずつ開くため）。
- 足すのは 3 つの入口: パソコンはマスの予定のないところのクリック（その人とその日）、スマホは日の見出しの右の「＋」（その日と、選んでいる人）、どちらにも上の「＋ 予定を足す」（キーボードの入口。出ている最初の日、今日が出ていれば今日）。マスのクリックはマウスだけなので、キーボードの人は上のボタンを使う。
- 足すときは、入力欄がなくてもいつも箱を開き、上に日と人を出す（うっかりのクリックで書かないため。人を `hidden` にした操作では、だれの予定かが箱でわかるように）。
- `options.add.params` の値は、列の名前（その人の最初の行の列。予定のない人も `LEFT JOIN` で 1 行ある）、`{ "day": true }`、`{ "day": "09:00" }`、`{ "value": 値 }`。表の行のボタンと違い、書かないパラメーターに同じ名前の列は使わない（人の行はその人の予定の 1 つで、`id` や `title` の列はほかの予定のものだから）。日の値は日付のパラメーターにはその日、日時のパラメーターには `その日T時刻`（時刻を書かなければ 0:00）。日付のパラメーターに時刻を書くのは誤り。
- `hidden` のパラメーターに値がないとき（人を選ばずに押した）は、足せないわけ（「先に担当者を選んでください」）を出す。人を `hidden` にした操作では、上の「＋ 予定を足す」の代わりに、パソコンでは人の名前の横に「＋」を出す（キーボードの入口）。見本は担当者を `hidden` にせず、箱で選べるようにした。
- 操作のパラメーターに合わない `add`（ないパラメーター、日付でないパラメーターの `day`、型の違う `value`、何も入れない `hidden`）は予定表の上に文を出し、足す入口だけを出さない（直す・消すは使える）。
- 箱を閉じたら、開いた予定か押した「＋」に戻る。直して読み直し、その予定が動いたか消えたときは予定表に戻る（ページの先頭に飛ばない）。予定のボタンは、場所と値から作るキーで描き、直した予定がほかの予定のボタン（とカーソル）を引き継がないようにした。
- 見本の `api/schedules.sql` に `担当者ID` と `版` の列を足した（`details` には出さない）。
- ページの最初の読み込み（e2e の 560 KB の上限）から、タイルの種類の一覧（説明と `options` の JSON Schema。約 15 KB。GUI エディタと dash.schema.json のもの）を外した。「ファイル出力」のメニューが聞くのは `readsModelRows` だけになった。

## 14. 決めること

**2026-12-06 に、すべて勧めのとおりに決めました**（8 の見本だけ、「予定の入力」に変えました）。

1. **名前**: フォルダは `actions/`、口は `POST …/api/action`、接続の変数は `DEVBI_WRITE_DB`。勧め: このまま。→ **決まり**
2. **書き込み用の接続を必ず分けるか**: `DEVBI_WRITE_DB` がなければ書き戻しは閉じる（`DEVBI_DB` に戻らない）。勧め: 分ける（読み取りの約束を崩さないため）。→ **決まり**
3. **`-- roles:` を必ず書くか**: 全員に許すときも `-- roles: *` と書く。勧め: 必ず書く。→ **決まり**
4. **`values` の候補をサーバーでも確かめるか**: 1 回多くデータベースを読む。勧め: 確かめる。→ **決まり**
5. **記録の書き方**: ファイル（JSON Lines）と、ホストに渡す関数。値は既定で書き、`-- log: no-values` で外す。勧め: このまま。データベースの表に書く形は、要るとわかってから。→ **決まり**
6. **ストアドプロシージャ（`CALL`・`EXEC`）を許すか**: 勧め: 許す（基幹の決まりを飛ばさずに書く、いちばん安全な道のため）。→ **決まり**
7. **開発サーバーでも書けるようにするか**: 勧め: 書ける。ただし書き込み先を画面に出し、`devUsers` で選んだ人だけ。→ **決まり**
8. **見本**: `examples/sales` に「受注の対応状況」。勧め: このまま（今の受注のデータに足せて、ボタン・入力・承認のどれも見せられるため）。→ **予定の入力に変えて決まり**（予定表の置き換えが先になったため。[11 章](#11-今ある仕組みへの影響)の「見本」）

作るときに確かめること:

- spreadsheet-grid の編集の API（行を離れたときの知らせ、貼り付け、セルの印）が、7.3 の使い方に足りるか。足りなければ、表の中で直すのは後に回し、ライブラリに報告する。
- 各データベースのドライバで、変わった行の数とわざと出したエラーの番号が、9 章と 5.5 のとおりに取れるか（CI のデータベースで）。
- IIS の Windows 認証で、`Origin` と `Sec-Fetch-Site` が届くか（社内のブラウザの版によっては `Sec-Fetch-Site` がない）。
