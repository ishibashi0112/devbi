// Write-back (actions/*.sql, docs/design/write-back.md) on a real database: the same cases on SQLite and PostgreSQL
// (actions.test.ts), and on SQL Server, Oracle and MySQL as they come. Each database gets the same small tables
// (wb_visits, wb_results) and a way to raise its own error; the API reads through DEVBI_DB and writes through
// DEVBI_WRITE_DB.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectWrite, createApiHandler, parseAction, preparedText, readActionText, type ActionLogEntry, type ApiHandler, type DevBIUser, type Dialect } from "../src/index.js";

export interface WriteDatabase {
  dialect: Dialect;
  /** The URLs for DEVBI_DB and DEVBI_WRITE_DB (a relative SQLite path is read from the project folder). */
  read: string;
  write: string;
  /** Run statements as the owner of the tables (to set them up and to look at them). */
  exec(sql: string): Promise<void>;
  /** The rows of a query, as arrays. */
  rows(sql: string): Promise<unknown[][]>;
  /** The trigger that raises "この日はもう予約があります" when a visit is entered with the note 'ng'. */
  raising: string[];
  /** A MERGE that adds `:code` to wb_results when it is not there (none where the database has no MERGE). */
  merge?: string;
  /** A stored procedure `wb_close(id)` that closes a visit (none where the database has none). */
  procedure?: { create: string[]; call: string };
  close(): Promise<void>;
}

const USERS: Record<string, DevBIUser> = {
  sato: { id: "sato", roles: ["営業"], attrs: { section: "東京" } },
  suzuki: { id: "suzuki", roles: ["営業"] },
  admin: { id: "admin", roles: ["管理"] },
  tanaka: { id: "tanaka" },
};

/** The project's files: datasets to read and actions to write, on DEVBI_DB and DEVBI_WRITE_DB. */
function writeProject(dir: string, db: WriteDatabase): void {
  mkdirSync(path.join(dir, "api"), { recursive: true });
  mkdirSync(path.join(dir, "actions"), { recursive: true });
  const api: Record<string, string> = {
    results: "SELECT code FROM wb_results",
    // with a parameter: the candidates depend on it, so the server cannot check them (the SQL does)
    results_from: "-- param: prefix text\nSELECT code FROM wb_results WHERE code LIKE :prefix",
    visits: "SELECT id, owner, result, note, status, version FROM wb_visits ORDER BY id",
  };
  const actions: Record<string, string> = {
    visit_result: [
      "-- 訪問の結果を入れる。担当の本人だけ。",
      "-- param: id integer hidden",
      "-- param: version integer hidden",
      "-- param: result text label=結果 values=results",
      "-- param: note text label=メモ optional max=10",
      "-- roles: 営業",
      "-- expect: 1",
      "UPDATE wb_visits SET result = :result, note = :note, version = version + 1, updated_by = :user.id",
      " WHERE id = :id AND version = :version AND owner = :user.id",
    ].join("\n"),
    visit_new: [
      "-- 訪問の予定を足す。",
      "-- param: id integer",
      "-- param: visit_on date min=2026-01-01 max=2026-12-31",
      "-- param: note text optional",
      "-- param: section text optional values=results_from",
      "-- roles: *",
      "INSERT INTO wb_visits (id, owner, status, version, visit_on, note, result)",
      "VALUES (:id, :user.id, '未入力', 0, :visit_on, :note, :section)",
    ].join("\n"),
    visit_delete: ["-- param: ids integer[]", "-- roles: 管理", "-- expect: any", "-- log: no-values", "DELETE FROM wb_visits WHERE id IN (:ids)"].join("\n"),
    visit_section: [
      "-- 自分の課の印を付ける（属性 section から）",
      "-- param: id integer",
      "-- roles: 営業",
      "-- expect: 0-1",
      "UPDATE wb_visits SET status = :user.section WHERE id = :id",
    ].join("\n"),
    // meant for one row, but the WHERE finds every row not yet entered
    visit_mark: ["-- param: status text", "-- roles: 管理", "-- expect: 1", "UPDATE wb_visits SET status = :status, version = version + 1 WHERE status = '未入力'"].join("\n"),
    broken: "-- roles: *\nUPDATE wb_visits SET status = 'x'",
    elsewhere: "-- connection: other\n-- roles: *\n-- expect: any\nDELETE FROM wb_visits WHERE 1 = 1",
    elsewhere_admin: "-- connection: other\n-- roles: 管理\n-- expect: any\nDELETE FROM wb_visits WHERE 1 = 1",
  };
  if (db.procedure) actions.visit_close = `-- param: id integer\n-- roles: 営業\n${db.procedure.call}`;
  if (db.merge) actions.result_add = `-- 結果の候補を足す（もうあれば何もしない）\n-- param: code text max=40\n-- roles: 管理\n-- expect: 0-1\n${db.merge}`;
  for (const [name, text] of Object.entries(api)) writeFileSync(path.join(dir, "api", `${name}.sql`), text);
  for (const [name, text] of Object.entries(actions)) writeFileSync(path.join(dir, "actions", `${name}.sql`), text);
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/app/api/action", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

/** The write-back cases on one database. `connect()` gives a fresh database with the tables made (or undefined: skip). */
export function writeBackTests(label: string, connect: () => Promise<WriteDatabase>): void {
  describe(label, () => {
    let db: WriteDatabase;
    let dir = "";
    let api: ApiHandler;
    const records: ActionLogEntry[] = [];
    const lines: string[] = [];
    const ask = async (body: unknown, user?: keyof typeof USERS, headers?: Record<string, string>) => {
      const res = (await api.fetch(json(body, headers), user ? { user: USERS[user]! } : {}))!;
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const visits = () => db.rows("SELECT id, owner, result, note, status, version, updated_by FROM wb_visits ORDER BY id");

    beforeAll(async () => {
      db = await connect();
      dir = mkdtempSync(path.join(tmpdir(), "devbi-write-"));
      writeProject(dir, db);
      api = createApiHandler({ dir, env: { DEVBI_DB: db.read, DEVBI_WRITE_DB: db.write }, actionLog: (e) => records.push(e), log: (l) => lines.push(l) });
    });
    afterAll(async () => {
      await api?.close();
      await db?.close();
    });
    beforeEach(async () => {
      records.length = 0;
      lines.length = 0;
      await db.exec("DELETE FROM wb_visits");
      await db.exec("DELETE FROM wb_results");
      await db.exec("INSERT INTO wb_results (code) VALUES ('受注見込み')");
      await db.exec("INSERT INTO wb_results (code) VALUES ('不在')");
      await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (1, 'sato', '未入力', 0)");
      await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (2, 'suzuki', '未入力', 0)");
    });

    it("reads an action's statement without running it (devbi-check), and throws what the database says of a missing table or column", async () => {
      if (db.procedure) for (const sql of db.procedure.create) await db.exec(sql);
      const conn = await connectWrite(db.write, dir);
      try {
        const names = ["visit_result", "visit_new", "visit_delete", "visit_section", ...(db.procedure ? ["visit_close"] : []), ...(db.merge ? ["result_add"] : [])];
        for (const name of names) {
          const a = parseAction(name, await readActionText(dir, name), db.dialect);
          const { sql, params } = preparedText(a, db.dialect);
          // PostgreSQL cannot prepare a CALL: not read (false), rather than run
          expect(await conn.prepare(sql, params, { kind: a.kind }), name).toBe(!(a.kind === "call" && db.dialect === "postgres"));
        }
        for (const [text, word] of [
          ["UPDATE wb_visits SET nope = :id WHERE id = :id", /nope/i],
          ["DELETE FROM wb_gone WHERE id = :id", /wb_gone/i],
        ] as const) {
          const a = parseAction("wrong", `-- param: id integer\n-- roles: *\n-- expect: 1\n${text}`, db.dialect);
          const { sql, params } = preparedText(a, db.dialect);
          await expect(conn.prepare(sql, params, { kind: a.kind }), text).rejects.toThrow(word);
        }
      } finally {
        await conn.close();
      }
      // nothing ran
      expect(await visits()).toEqual([
        [1, "sato", null, null, "未入力", 0, null],
        [2, "suzuki", null, null, "未入力", 0, null],
      ]);
    });

    it("runs an UPDATE as the signed-in user, in its transaction, and records it", async () => {
      const first = await ask({ name: "visit_result", params: { id: 1, version: 0, result: "受注見込み", note: "来週" } }, "sato");
      // (the server's log says why, when it is not)
      expect(first, lines.join("\n")).toEqual({ status: 200, body: { rows: 1 } });
      expect(await visits()).toEqual([
        [1, "sato", "受注見込み", "来週", "未入力", 1, "sato"],
        [2, "suzuki", null, null, "未入力", 0, null],
      ]);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ user: "sato", action: "visit_result", params: { id: 1, version: 0, result: "受注見込み", note: "来週" }, rows: 1, status: 200 });
      expect(records[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
      // and the read side sees it
      const read = await api.fetch(new Request("http://localhost/app/api/query", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "visits" }) }));
      expect(read!.status).toBe(200);
    });

    it("rolls back and answers 409 when the rows changed are not the ones -- expect: says (someone was first)", async () => {
      expect((await ask({ name: "visit_result", params: { id: 1, version: 0, result: "不在" } }, "sato")).status).toBe(200);
      // the same version again: 0 rows
      const again = await ask({ name: "visit_result", params: { id: 1, version: 0, result: "受注見込み" } }, "sato");
      expect(again.status).toBe(409);
      expect(again.body).toEqual({ error: expect.stringMatching(/^ほかの人が先に直したか、もう対象ではありません。読み直してください（変わる行が 0 行で、actions\/visit_result\.sql の -- expect: 1 に合わないので取り消しました）$/), rows: 0 });
      // another person's row: 0 rows, nothing changed
      expect((await ask({ name: "visit_result", params: { id: 2, version: 0, result: "不在" } }, "sato")).status).toBe(409);
      expect((await visits()).map((r) => r[2])).toEqual(["不在", null]);
      expect(records.map((r) => [r.status, r.rows])).toEqual([
        [200, 1],
        [409, 0],
        [409, 0],
      ]);
      // DELETE … -- expect: any: as many rows as there are
      await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (3, 'sato', '未入力', 0)");
      expect(await ask({ name: "visit_delete", params: { ids: [2, 3] } }, "admin")).toEqual({ status: 200, body: { rows: 2 } });
    });

    it("rolls back rows the statement did change when they are more than -- expect: says", async () => {
      await db.exec("INSERT INTO wb_visits (id, owner, status, version) VALUES (3, 'sato', '未入力', 0)");
      const before = await visits();
      const many = await ask({ name: "visit_mark", params: { status: "確認" } }, "admin");
      expect(many).toEqual({ status: 409, body: { error: expect.stringContaining("変わる行が 3 行で、actions/visit_mark.sql の -- expect: 1 に合わないので取り消しました"), rows: 3 } });
      expect(await visits()).toEqual(before);
      // and the connection is not left in a transaction: the next write is kept
      await db.exec("UPDATE wb_visits SET status = '済' WHERE id IN (2, 3)");
      expect(await ask({ name: "visit_mark", params: { status: "確認" } }, "admin")).toEqual({ status: 200, body: { rows: 1 } });
      expect((await visits()).map((r) => r[4])).toEqual(["確認", "済", "済"]);
    });

    it("INSERT: one row expected without -- expect:, optional values left out are NULL, dates checked against min and max", async () => {
      expect(await ask({ name: "visit_new", params: { id: 10, visit_on: "2026-12-07" } }, "tanaka")).toEqual({ status: 200, body: { rows: 1 } });
      expect((await visits()).find((r) => r[0] === 10)).toEqual([10, "tanaka", null, null, "未入力", 0, null]);
      const early = await ask({ name: "visit_new", params: { id: 11, visit_on: "2025-12-31" } }, "tanaka");
      expect(early).toEqual({ status: 400, body: { error: 'actions/visit_new.sql: パラメーター visit_on は 2026-01-01 以降にしてください（"2025-12-31" が来ました）' } });
      expect((await ask({ name: "visit_new", params: { id: 11, visit_on: "2027-01-01" } }, "tanaka")).body.error).toMatch(/2026-12-31 以前にしてください/);
      expect((await ask({ name: "visit_new", params: { id: 11, visit_on: "12/7" } }, "tanaka")).body.error).toMatch(/visit_on には日付/);
    });

    it("checks the values: type, max, empty text, unknown names, the user's names", async () => {
      const t = (params: Record<string, unknown>) => ask({ name: "visit_result", params: { id: 1, version: 0, result: "不在", ...params } }, "sato");
      expect((await t({ id: "1" })).body.error).toMatch(/id には整数/);
      expect((await t({ note: "12345678901" })).body.error).toBe("actions/visit_result.sql: パラメーター note の文字が長すぎます（10 文字まで）");
      expect((await t({ result: " " })).body.error).toMatch(/result に値を入れてください/);
      expect((await t({ result: null })).body.error).toMatch(/result の値がありません/);
      expect((await t({ owner: "suzuki" })).body.error).toMatch(/owner はありません（使えるのは id, version, result, note）/);
      expect((await t({ "user.id": "suzuki" })).body.error).toMatch(/user\.id は渡せません/);
      expect((await ask({ name: "visit_result", params: { version: 0, result: "不在" } }, "sato")).body.error).toMatch(/id の値がありません/);
      expect((await visits())[0]![5]).toBe(0);
      expect(records.every((r) => r.status === 400)).toBe(true);
    });

    it("checks a values= parameter against its dataset's first column, read as the user; not when that dataset has parameters", async () => {
      const r = await ask({ name: "visit_result", params: { id: 1, version: 0, result: "成約" } }, "sato");
      expect(r).toEqual({ status: 400, body: { error: 'actions/visit_result.sql: パラメーター result の "成約" は候補（api/results.sql）にありません' } });
      // results_from has a parameter: not checked here
      expect((await ask({ name: "visit_new", params: { id: 12, visit_on: "2026-12-07", section: "どれでも" } }, "tanaka")).status).toBe(200);
    });

    it("needs a signed-in user, and one of the roles -- roles: names (* is everyone signed in)", async () => {
      const none = await ask({ name: "visit_result", params: { id: 1, version: 0, result: "不在" } });
      expect(none).toEqual({ status: 401, body: { error: "ログインしていません", access: 1 } });
      const tanaka = await ask({ name: "visit_result", params: { id: 1, version: 0, result: "不在" } }, "tanaka");
      expect(tanaka).toEqual({ status: 403, body: { error: "actions/visit_result.sql をする役割がありません（利用者 tanaka）" } });
      expect((await ask({ name: "visit_delete", params: { ids: [1] } }, "sato")).status).toBe(403);
      expect((await visits()).length).toBe(2);
      expect(records.map((r) => [r.status, r.user])).toEqual([
        [401, undefined],
        [403, "tanaka"],
        [403, "sato"],
      ]);
    });

    it(":user.<attribute> comes from the user, and a user without it is refused", async () => {
      expect(await ask({ name: "visit_section", params: { id: 2 } }, "sato")).toEqual({ status: 200, body: { rows: 1 } });
      expect((await visits())[1]![4]).toBe("東京");
      expect(await ask({ name: "visit_section", params: { id: 2 } }, "suzuki")).toEqual({ status: 403, body: { error: "利用者 suzuki に属性 section がありません（actions/visit_section.sql の :user.section）" } });
    });

    it("shows the database's own refusals (422): an error the SQL raises, the same key twice", async () => {
      for (const sql of db.raising) await db.exec(sql);
      const raised = await ask({ name: "visit_new", params: { id: 20, visit_on: "2026-12-07", note: "ng" } }, "tanaka");
      expect(raised).toEqual({ status: 422, body: { error: "この日はもう予約があります" } });
      const twice = await ask({ name: "visit_new", params: { id: 1, visit_on: "2026-12-07" } }, "tanaka");
      expect(twice).toEqual({ status: 422, body: { error: "同じものがもうあります" } });
      expect((await visits()).length).toBe(2);
      // the database's words for the key go to the server's log only
      expect(lines.some((l) => l.startsWith("actions/visit_new.sql: "))).toBe(true);
    });

    it("refuses another site's page (403), unless its origin is allowed", async () => {
      const body = { name: "visit_result", params: { id: 1, version: 0, result: "不在" } };
      expect((await ask(body, "sato", { "sec-fetch-site": "cross-site", origin: "https://evil.example" })).status).toBe(403);
      expect((await ask(body, "sato", { "sec-fetch-site": "same-site", origin: "https://other.localhost" })).status).toBe(403);
      expect((await ask(body, "sato", { origin: "https://evil.example" })).body.error).toBe(
        "ほかのサイトのページからの書き込みなので断りました（Origin: https://evil.example）。埋め込み先のページから書くときは、そのオリジンを allowedOrigins（devbi-serve は --allowed-origin）に書きます",
      );
      expect((await visits())[0]![5]).toBe(0);
      // the same origin (by the browser's word, or the Host) is fine
      expect((await ask(body, "sato", { "sec-fetch-site": "same-origin", origin: "https://reports.example" })).status).toBe(200);
      expect((await ask({ ...body, params: { ...body.params, version: 1 } }, "sato", { origin: "http://localhost" })).status).toBe(200);
      const allowed = createApiHandler({ dir, env: { DEVBI_DB: db.read, DEVBI_WRITE_DB: db.write }, allowedOrigins: ["https://Portal.example:443/"], actionLog: () => undefined });
      try {
        const res = await allowed.fetch(json({ ...body, params: { ...body.params, version: 2 } }, { "sec-fetch-site": "cross-site", origin: "https://portal.example" }), { user: USERS.sato! });
        expect(res!.status).toBe(200);
      } finally {
        await allowed.close();
      }
    });

    it("JSON only; unknown, broken and unconnected actions", async () => {
      const text = await api.fetch(new Request("http://localhost/api/action", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), { user: USERS.sato! });
      expect(text!.status).toBe(415);
      expect((await api.fetch(new Request("http://localhost/api/action"), { user: USERS.sato! }))!.status).toBe(405);
      expect(await ask({ name: "nothing" }, "sato")).toEqual({ status: 404, body: { error: "操作 nothing はありません（actions/nothing.sql）" } });
      expect(await ask({ name: "../api/visits" }, "sato")).toMatchObject({ status: 404 });
      const broken = await ask({ name: "broken" }, "sato");
      expect(broken).toEqual({ status: 500, body: { error: "actions/broken.sql: UPDATE には WHERE が要ります（全部の行を変えるときも、WHERE 1 = 1 とわざと書きます）" } });
      // DEVBI_WRITE_DB_OTHER is not there: never DEVBI_DB_OTHER or DEVBI_DB instead
      expect(await ask({ name: "elsewhere" }, "sato")).toEqual({ status: 404, body: { error: "actions/elsewhere.sql は使えません。書き込み用の接続先がありません（環境変数 DEVBI_WRITE_DB_OTHER）" } });
      // the roles come first: someone who may not run it learns nothing of its connection
      expect(await ask({ name: "elsewhere_admin" }, "sato")).toEqual({ status: 403, body: { error: "actions/elsewhere_admin.sql をする役割がありません（利用者 sato）" } });
      expect(lines.filter((l) => l.includes("DEVBI_WRITE_DB_OTHER"))).toHaveLength(1);
      expect((await visits()).length).toBe(2);
    });

    it("-- log: no-values records the names only, and no error that quotes a value", async () => {
      expect(await ask({ name: "visit_delete", params: { ids: [1] } }, "admin")).toEqual({ status: 200, body: { rows: 1 } });
      expect(records[0]).toMatchObject({ user: "admin", action: "visit_delete", names: ["ids"], rows: 1, status: 200 });
      expect(records[0]).not.toHaveProperty("params");
      // the person who sent it sees the value; the record does not keep it
      const wrong = await ask({ name: "visit_delete", params: { ids: ["secret-4321"] } }, "admin");
      expect(wrong.body.error).toMatch(/"secret-4321" が来ました/);
      expect(records[1]).toEqual(expect.objectContaining({ status: 400, names: ["ids"], error: "actions/visit_delete.sql: パラメーター ids の値が合いません（-- log: no-values なので、値は記録しません）" }));
      expect(JSON.stringify(records)).not.toMatch(/secret-4321/);
    });

    it("api/schema lists the actions each user may run, with their parameters; none for nobody", async () => {
      const schema = async (user?: keyof typeof USERS) => {
        const res = await api.fetch(new Request("http://localhost/api/schema"), user ? { user: USERS[user]! } : {});
        return (await res!.json()) as { actions?: { name: string; error?: string; parameters?: unknown[]; description?: string; connection?: string }[] };
      };
      const sato = await schema("sato");
      expect(sato.actions!.map((a) => a.name)).toEqual(["broken", ...(db.procedure ? ["visit_close"] : []), "visit_new", "visit_result", "visit_section"]);
      expect(sato.actions!.find((a) => a.name === "broken")!.error).toMatch(/WHERE が要ります/);
      expect(sato.actions!.find((a) => a.name === "visit_result")).toEqual({
        name: "visit_result",
        description: "訪問の結果を入れる。担当の本人だけ。",
        parameters: [
          { name: "id", type: "integer", hidden: true },
          { name: "version", type: "integer", hidden: true },
          { name: "result", type: "text", label: "結果", values: "results" },
          { name: "note", type: "text", label: "メモ", optional: true, max: "10" },
        ],
        connection: "DEVBI_WRITE_DB",
      });
      expect((await schema("admin")).actions!.map((a) => a.name)).toEqual(["broken", ...(db.merge ? ["result_add"] : []), "visit_delete", "visit_mark", "visit_new"]);
      expect((await schema()).actions).toEqual([]);
    });

    it("action(): the same for a Node host, recorded too", async () => {
      expect(await api.action("visit_result", { id: 1, version: 0, result: "不在" }, { user: USERS.sato! })).toEqual({ rows: 1 });
      await expect(api.action("visit_result", { id: 1, version: 0, result: "不在" }, { user: USERS.sato! })).rejects.toMatchObject({ status: 409 });
      await expect(api.action("visit_result", {}, {})).rejects.toMatchObject({ status: 401 });
      expect(records.map((r) => r.status)).toEqual([200, 409, 401]);
    });

    it("MERGE: adds a row once, then none", async () => {
      if (!db.merge) return;
      expect(await ask({ name: "result_add", params: { code: "成約" } }, "admin")).toEqual({ status: 200, body: { rows: 1 } });
      expect(await ask({ name: "result_add", params: { code: "成約" } }, "admin")).toEqual({ status: 200, body: { rows: 0 } });
      expect((await db.rows("SELECT code FROM wb_results")).map((r) => r[0]).sort()).toEqual(["不在", "受注見込み", "成約"].sort());
    });

    it("a stored procedure: no rows to count, no -- expect:", async () => {
      if (!db.procedure) return;
      for (const sql of db.procedure.create) await db.exec(sql);
      expect(await ask({ name: "visit_close", params: { id: 1 } }, "sato")).toEqual({ status: 200, body: {} });
      expect((await visits())[0]![4]).toBe("完了");
    });
  });
}
