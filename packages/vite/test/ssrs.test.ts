import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDataset } from "@devbi/server";
import { defineDashboard } from "devbi";
import { describe, expect, it } from "vitest";
import { convertReport, safeName, type Converted } from "../src/ssrs/convert.js";
import { aggregateRef, dateLiteral, dayWordOf, fieldRef, literalExpr, numberFormat } from "../src/ssrs/expr.js";
import { placeholders } from "../src/ssrs/query.js";
import { readRdl, RdlError } from "../src/ssrs/rdl.js";
import { formatImport, importSsrs, ImportError } from "../src/ssrs/run.js";
import { parseXml, xmlText, XmlError } from "../src/ssrs/xml.js";

const SALES = path.resolve(import.meta.dirname, "../../../examples/sales");
const enc = (s: string) => new TextEncoder().encode(s);

// ---- A report definition, written the way Report Builder writes them (2010/01 unless said otherwise) ----------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tb = (value: string, extra = "") =>
  `<Textbox Name="t${Math.random().toString(36).slice(2, 8)}"><Paragraphs><Paragraph><TextRuns><TextRun><Value>${esc(value)}</Value>${extra}</TextRun></TextRuns></Paragraph></Paragraphs></Textbox>`;
const cell = (value: string, extra = "") => `<TablixCell><CellContents>${tb(value, extra)}</CellContents></TablixCell>`;
const row = (cells: string[]) => `<TablixRow><Height>0.25in</Height><TablixCells>${cells.join("")}</TablixCells></TablixRow>`;

interface TablixSpec {
  name?: string;
  dataSet: string;
  header: string[];
  detail: (string | { value: string; format?: string; extra?: string })[];
  total?: string[];
  group?: string;
  hiddenColumn?: { index: number; value: string };
  filters?: number;
  columnGroup?: boolean;
  top?: string;
}

function tablix(t: TablixSpec): string {
  const n = t.detail.length;
  const detailCells = t.detail.map((d) =>
    // `extra` goes in the text run (an action on the text, as Report Builder writes it for a text run's placeholder).
    typeof d === "string" ? cell(d) : `<TablixCell><CellContents>${tb(d.value, `${d.format ? `<Style><Format>${d.format}</Format></Style>` : ""}${d.extra ?? ""}`)}</CellContents></TablixCell>`,
  );
  const rows = [row(t.header.map((h) => cell(h))), row(detailCells), ...(t.total ? [row(t.total.map((x) => cell(x)))] : [])];
  const colMembers = Array.from({ length: n }, (_, i) =>
    t.hiddenColumn?.index === i ? `<TablixMember><Visibility><Hidden>${t.hiddenColumn.value}</Hidden></Visibility></TablixMember>` : "<TablixMember />",
  ).join("");
  const details = `<TablixMember><Group Name="Details" /></TablixMember>`;
  const body = t.group
    ? `<TablixMember><Group Name="g"><GroupExpressions><GroupExpression>${t.group}</GroupExpression></GroupExpressions></Group><TablixMembers>${details}</TablixMembers></TablixMember>`
    : details;
  return `<Tablix Name="${t.name ?? "Tablix1"}">
    <TablixBody><TablixColumns>${"<TablixColumn><Width>1in</Width></TablixColumn>".repeat(n)}</TablixColumns><TablixRows>${rows.join("")}</TablixRows></TablixBody>
    <TablixColumnHierarchy><TablixMembers>${t.columnGroup ? `<TablixMember><Group Name="cg"><GroupExpressions><GroupExpression>=Fields!月.Value</GroupExpression></GroupExpressions></Group></TablixMember>` : colMembers}</TablixMembers></TablixColumnHierarchy>
    <TablixRowHierarchy><TablixMembers><TablixMember><KeepWithGroup>After</KeepWithGroup></TablixMember>${body}${t.total ? "<TablixMember><KeepWithGroup>Before</KeepWithGroup></TablixMember>" : ""}</TablixMembers></TablixRowHierarchy>
    ${t.filters ? `<Filters>${"<Filter><FilterExpression>=Fields!x.Value</FilterExpression><Operator>Equal</Operator><FilterValues><FilterValue>1</FilterValue></FilterValues></Filter>".repeat(t.filters)}</Filters>` : ""}
    <DataSetName>${t.dataSet}</DataSetName><Top>${t.top ?? "0.5in"}</Top><Left>0in</Left></Tablix>`;
}

interface DataSetSpec {
  name: string;
  source?: string;
  sql?: string;
  commandType?: string;
  params?: Record<string, string>;
  fields: (string | { name: string; dataField?: string; value?: string; type?: string })[];
  filters?: number;
  shared?: string;
}

function dataSet(d: DataSetSpec): string {
  const qp = Object.entries(d.params ?? {})
    .map(([k, v]) => `<QueryParameter Name="${k}"><Value>${esc(v)}</Value></QueryParameter>`)
    .join("");
  const fields = d.fields
    .map((f) => {
      const x = typeof f === "string" ? { name: f, dataField: f } : f;
      return `<Field Name="${x.name}">${x.dataField !== undefined ? `<DataField>${x.dataField}</DataField>` : ""}${x.value ? `<Value>${esc(x.value)}</Value>` : ""}${x.type ? `<rd:TypeName>${x.type}</rd:TypeName>` : ""}</Field>`;
    })
    .join("");
  const query = d.shared
    ? `<SharedDataSet><SharedDataSetReference>${d.shared}</SharedDataSetReference>${qp ? `<QueryParameters>${qp}</QueryParameters>` : ""}</SharedDataSet>`
    : `<Query><DataSourceName>${d.source ?? "DS"}</DataSourceName>${d.commandType ? `<CommandType>${d.commandType}</CommandType>` : ""}${qp ? `<QueryParameters>${qp}</QueryParameters>` : ""}<CommandText>${esc(d.sql ?? "")}</CommandText></Query>`;
  return `<DataSet Name="${d.name}">${query}<Fields>${fields}</Fields>${d.filters ? `<Filters>${"<Filter><FilterExpression>=Fields!a.Value</FilterExpression><Operator>Equal</Operator><FilterValues><FilterValue>1</FilterValue></FilterValues></Filter>".repeat(d.filters)}</Filters>` : ""}</DataSet>`;
}

function report(parts: { sources?: string; dataSets: DataSetSpec[]; params?: string; items?: string; schema?: string; extra?: string }): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Report xmlns:rd="http://schemas.microsoft.com/SQLServer/reporting/reportdesigner" xmlns="http://schemas.microsoft.com/sqlserver/reporting/${parts.schema ?? "2010/01"}/reportdefinition">
  <Body><ReportItems>${parts.items ?? ""}</ReportItems><Height>2in</Height></Body>
  <DataSources>${parts.sources ?? `<DataSource Name="DS"><ConnectionProperties><DataProvider>SQL</DataProvider><ConnectString>Data Source=srv;Initial Catalog=Sales</ConnectString></ConnectionProperties></DataSource>`}</DataSources>
  <DataSets>${parts.dataSets.map(dataSet).join("")}</DataSets>
  ${parts.params ? `<ReportParameters>${parts.params}</ReportParameters>` : ""}
  ${parts.extra ?? ""}
</Report>`;
}

const param = (name: string, body: string) => `<ReportParameter Name="${name}">${body}</ReportParameter>`;

function convert(xml: string, connections: Record<string, string> = { Sales: "" }): Converted {
  return convertReport(readRdl(enc(xml)), { name: "r", source: "r.rdl", connections });
}
const file = (c: Converted, p: string) => c.files.find((f) => f.path === p)?.text;
const dash = (c: Converted) => JSON.parse(file(c, "dashboards/r.dash.json")!);
const todos = (c: Converted) => c.notes.filter((n) => n.level === "todo").map((n) => n.text);

describe("xml", () => {
  it("reads elements, attributes, text, CDATA, entities and comments, with line numbers", () => {
    const root = parseXml(`<?xml version="1.0"?>\n<!-- c -->\n<a x="1" xsi:nil='true'>\n  <b>1 &lt; 2 &amp; &#x3042;&#12354;</b><c><![CDATA[<raw> & ]]></c><d/>\n</a>`);
    expect(root.name).toBe("a");
    expect(root.attrs).toMatchObject({ x: "1", "xsi:nil": "true", nil: "true" });
    expect(root.children.map((c) => [c.name, c.text, c.line])).toEqual([
      ["b", "1 < 2 & ああ", 4],
      ["c", "<raw> & ", 4],
      ["d", "", 4],
    ]);
    expect(parseXml(`<rd:x xmlns:rd="u"/>`)).toMatchObject({ name: "x", qname: "rd:x" });
  });

  it("says where a file is not well-formed", () => {
    expect(() => parseXml("<a>\n<b></a>")).toThrow(new XmlError("2 行目: <b>（2 行目）が </a> で閉じられています"));
    expect(() => parseXml("<a>&nbsp;</a>")).toThrow("&nbsp; は読めません");
    expect(() => parseXml("<a><b>")).toThrow("閉じていません");
    expect(() => parseXml("<!DOCTYPE x><a/>")).toThrow("DOCTYPE");
  });

  it("reads UTF-8 with and without a BOM, and UTF-16 with one", () => {
    expect(xmlText(new Uint8Array([0xef, 0xbb, 0xbf, ...enc("<a>受注</a>")]))).toBe("<a>受注</a>");
    const le = new Uint8Array([0xff, 0xfe, ...Array.from("<a>受</a>").flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
    expect(xmlText(le)).toBe("<a>受</a>");
    expect(() => xmlText(new Uint8Array([0x3c, 0xff, 0x3e]))).toThrow();
  });
});

describe("expressions", () => {
  it("reads fields, aggregates and literals", () => {
    expect(fieldRef("=Fields!受注日.Value")).toBe("受注日");
    expect(fieldRef(" = fields!Amount.value ")).toBe("Amount");
    expect(fieldRef("=Fields!A.Value & Fields!B.Value")).toBeUndefined();
    expect(aggregateRef(`=Sum(Fields!金額.Value, "Tablix1")`)).toEqual({ fn: "sum", field: "金額" });
    expect(aggregateRef("=CountRows()")).toEqual({ fn: "count" });
    expect(aggregateRef("=CountDistinct(Fields!a.Value)")).toBeUndefined();
    expect(literalExpr(`="関東 ""本社"""`)).toBe('関東 "本社"');
    expect(literalExpr("=10")).toBe("10");
    expect(literalExpr("=True")).toBe("true");
    expect(literalExpr("=Parameters!x.Value")).toBeUndefined();
  });

  it("turns the usual date defaults into DevBI's words", () => {
    const cases: [string, string | undefined][] = [
      ["=Today()", "today"],
      ["=Now", "today"],
      ["=DateTime.Today", "today"],
      [`=DateAdd("d", -7, Today())`, "today-7"],
      ["=DateAdd(DateInterval.Day, 1, Today())", "today+1"],
      ["=Today.AddDays(-30)", "today-30"],
      ["=DateSerial(Year(Today()), Month(Today()), 1)", "month_start"],
      ["=DateSerial(Year(Now()), Month(Now()) - 1, 1)", "previous_month_start"],
      ["=DateSerial(Year(Today()), Month(Today()) + 1, 1)", "next_month_start"],
      ["=DateSerial(Year(Today()), Month(Today()), 0)", "month_start-1"],
      ["=Today.AddDays(1 - Today.Day)", "month_start"],
      ["=DateSerial(Year(Today()), 1, 1)", "year_start"],
      [`=DateAdd("m", -1, Today())`, undefined],
      ["=Parameters!x.Value", undefined],
    ];
    for (const [expr, word] of cases) expect([expr, dayWordOf(expr)]).toEqual([expr, word]);
    expect(dateLiteral("2024-04-01T00:00:00")).toEqual({ date: "2024-04-01" });
    expect(dateLiteral("2024/4/1 9:30")).toEqual({ date: "2024-04-01", time: "09:30" });
    expect(dateLiteral("2024-02-30")).toBeUndefined();
  });

  it("turns .NET number formats into DevBI's (Excel's)", () => {
    expect(numberFormat("N0", "¥")).toEqual({ format: "#,##0" });
    expect(numberFormat("N", "¥")).toEqual({ format: "#,##0.00" });
    expect(numberFormat("C0", "¥")).toEqual({ format: "¥#,##0" });
    expect(numberFormat("C", "$")).toEqual({ format: "$#,##0.00" });
    expect(numberFormat("C2", undefined)).toMatchObject({ format: "#,##0.00" });
    expect(numberFormat("P1", "¥")).toEqual({ format: "0.0%" });
    expect(numberFormat("F3", "¥")).toEqual({ format: "0.000" });
    expect(numberFormat("D5", "¥")).toEqual({ format: "00000" });
    expect(numberFormat("#,##0'円'", "¥")).toEqual({ format: '#,##0"円"' });
    expect(numberFormat("#,##0;▲#,##0", "¥")).toEqual({ format: "#,##0;▲#,##0" });
    expect(numberFormat("yyyy/MM/dd", "¥")).toEqual({});
    expect(numberFormat("G", "¥")).toEqual({});
    expect(numberFormat("=IIf(true, \"N0\", \"N2\")", "¥").note).toContain("式");
  });
});

describe("query placeholders", () => {
  it("finds @name outside quotes and comments, not @@ globals or names in strings", () => {
    const sql = "SELECT '@a' AS x, [@b] AS y, @@ROWCOUNT -- @c\n /* @d /* nested */ @e */ FROM t WHERE a = @年 AND b=@b2 AND c = N'x@y'";
    expect(placeholders(sql, "@").map((p) => p.name)).toEqual(["年", "b2"]);
  });

  it("finds Oracle's :name (not := or ::) and OLE DB's ? in order", () => {
    expect(placeholders("SELECT a FROM t WHERE a = :x AND b := 1 AND c::int = :y AND d = ':z'", ":").map((p) => p.name)).toEqual(["x", "y"]);
    expect(placeholders("SELECT a FROM t WHERE a = ? AND b = '?' AND c = ?", "?").map((p) => p.name)).toEqual(["0", "1"]);
  });
});

describe("report definitions", () => {
  it("refuses what is not a report definition", () => {
    expect(() => readRdl(enc("<Foo/>"))).toThrow(new RdlError("レポートの定義（<Report>）ではありません（<Foo>）"));
    expect(() => readRdl(enc("<Report>"))).toThrow(/XML として読めません/);
  });

  it("reads the 2016 schema's report sections", () => {
    const xml = report({ schema: "2016/01", dataSets: [{ name: "D", sql: "SELECT a FROM t", fields: ["a"] }] }).replace(
      /<Body>[\s\S]*?<\/Body>/,
      `<ReportSections><ReportSection><Body><ReportItems>${tablix({ dataSet: "D", header: ["A"], detail: ["=Fields!a.Value"] })}</ReportItems></Body></ReportSection></ReportSections>`,
    );
    const r = readRdl(enc(xml));
    expect(r.schema).toBe("2016/01");
    expect(r.items.map((i) => [i.type, !!i.table])).toEqual([["Tablix", true]]);
  });
});

describe("convertReport", () => {
  it("writes the example report in examples/sales the way the files there are (re-run devbi-ssrs to update them)", () => {
    const rdl = readFileSync(path.join(SALES, "ssrs/受注一覧.rdl"));
    const c = convertReport(readRdl(rdl), { name: "受注一覧", source: "ssrs/受注一覧.rdl", connections: { 販売DB: "" } });
    expect(c.files.map((f) => f.path)).toEqual(["dashboards/受注一覧.dash.json", "api/受注一覧.受注.sql", "api/受注一覧.地域一覧.sql", "ssrs/受注一覧.md"]);
    for (const f of c.files) expect([f.path, f.text]).toEqual([f.path, readFileSync(path.join(SALES, f.path), "utf8")]);
    expect(todos(c)).toHaveLength(3);
  });

  it("moves parameters: types, labels, defaults, choices, blank and hidden", () => {
    const c = convert(
      report({
        dataSets: [
          {
            name: "Main",
            sql: "SET NOCOUNT ON;\nSELECT a, b FROM t WHERE d >= @From AND d < @To AND r IN (@Regions) AND (@Code IS NULL OR c = @Code) AND k = @Kind AND n = @Num AND f = @Flag",
            params: {
              "@From": "=Parameters!From.Value",
              "@To": "=Parameters!To.Value",
              "@Regions": "=Parameters!Regions.Value",
              "@Code": "=Parameters!Code.Value",
              "@Kind": "=Parameters!Kind.Value",
              "@Num": "=Parameters!Num.Value",
              "@Flag": "=Parameters!Flag.Value",
            },
            fields: ["a", "b"],
          },
          { name: "Regions", sql: "SELECT code, name FROM regions ORDER BY code", fields: ["code", "name"] },
        ],
        params: [
          param("From", `<DataType>DateTime</DataType><DefaultValue><Values><Value>=DateAdd("d", -7, Today())</Value></Values></DefaultValue><Prompt>開始日</Prompt>`),
          param("To", `<DataType>DateTime</DataType><DefaultValue><Values><Value>2024-04-01T09:30:00</Value></Values></DefaultValue><Prompt>終了 日時</Prompt>`),
          param(
            "Regions",
            `<DataType>String</DataType><MultiValue>true</MultiValue><Prompt>地域</Prompt><DefaultValue><Values><Value>関東</Value><Value>近畿,中部</Value></Values></DefaultValue><ValidValues><DataSetReference><DataSetName>Regions</DataSetName><ValueField>code</ValueField><LabelField>name</LabelField></DataSetReference></ValidValues>`,
          ),
          param("Code", `<DataType>String</DataType><Nullable>true</Nullable><DefaultValue><Values><Value xsi:nil="true" /></Values></DefaultValue><Prompt>コード</Prompt>`),
          param(
            "Kind",
            `<DataType>String</DataType><AllowBlank>true</AllowBlank><Hidden>true</Hidden><DefaultValue><Values><Value>="A"</Value></Values></DefaultValue><ValidValues><ParameterValues><ParameterValue><Value>A</Value><Label>甲</Label></ParameterValue><ParameterValue><Value>B'</Value></ParameterValue></ParameterValues></ValidValues>`,
          ),
          param("Num", `<DataType>Float</DataType><DefaultValue><Values><Value>=Code.Default()</Value></Values></DefaultValue><Prompt>=Parameters!Kind.Label</Prompt>`),
          param("Flag", `<DataType>Boolean</DataType><DefaultValue><Values><Value>True</Value></Values></DefaultValue><Prompt>Flag</Prompt>`),
          param("Unused", `<DataType>Integer</DataType><Prompt>使わない</Prompt>`),
        ].join(""),
        items: tablix({ dataSet: "Main", header: ["A", "B"], detail: ["=Fields!a.Value", "=Fields!b.Value"] }),
      }),
    );
    const main = file(c, "api/r.Main.sql")!;
    expect(main).toBe(
      [
        "-- 「r」（SSRS）のデータセット Main。",
        "-- param: From date label=開始日 default=today-7",
        '-- param: To datetime label="終了 日時" default=2024-04-01T09:30',
        "-- param: Regions text[] label=地域 values=r.Regions",
        "-- param: Code text label=コード optional",
        "-- param: Kind text default=A values=r.Kind_values optional hidden",
        "-- param: Num number",
        "-- param: Flag boolean default=true",
        "SELECT a, b FROM t WHERE d >= :From AND d < :To AND r IN (:Regions) AND (:Code IS NULL OR c = :Code) AND k = :Kind AND n = :Num AND f = :Flag",
        "",
      ].join("\n"),
    );
    expect(parseDataset("r.Main", main, "mssql").parameters.map((p) => p.name)).toEqual(["From", "To", "Regions", "Code", "Kind", "Num", "Flag"]);
    // A list written in the report becomes a dataset of its own.
    const values = file(c, "api/r.Kind_values.sql")!;
    expect(values).toBe(
      [
        "-- 「r」（SSRS）のパラメーター Kind の候補（レポートに書いてあった一覧）。1 列目が値、2 列目が表示名。",
        "SELECT value, label FROM (",
        "  SELECT 1 AS n, N'A' AS value, N'甲' AS label",
        "  UNION ALL SELECT 2, N'B''', N'B'''",
        ") t",
        "ORDER BY n",
        "",
      ].join("\n"),
    );
    expect(() => parseDataset("r.Kind_values", values, "mssql")).not.toThrow();
    // A multiple default with a "," in a value goes into dash.json as a list; the bar keeps SSRS's order.
    const d = dash(c);
    expect(d.params).toEqual({ From: {}, To: {}, Regions: { default: ["関東", "近畿,中部"] }, Code: {}, Kind: {}, Num: {}, Flag: {} });
    expect(() => defineDashboard(d, "r")).not.toThrow();
    const t = todos(c);
    expect(t).toContainEqual(expect.stringContaining("パラメーター Num: 既定値の式（=Code.Default()）は移していません"));
    expect(t).toContainEqual(expect.stringContaining("パラメーター Unused は、表のデータセットとその候補のクエリで使われていないので"));
    const info = c.notes.filter((n) => n.level === "info").map((n) => n.text);
    expect(info).toContainEqual(expect.stringContaining("パラメーター Kind: 「空白を許可」は"));
    expect(info).toContainEqual(expect.stringContaining("パラメーター Kind: SSRS の「内部」のパラメーターでした"));
    expect(info).toContainEqual(expect.stringContaining("パラメーター Num: 表示名が式"));
  });

  it("says when the choices' columns are not value then label, and when a default comes from a dataset", () => {
    const c = convert(
      report({
        dataSets: [
          { name: "Main", sql: "SELECT a FROM t WHERE r = @R AND s IN (@S)", params: { "@R": "=Parameters!R.Value", "@S": "=Parameters!S.Value" }, fields: ["a"] },
          { name: "Rs", sql: "SELECT name, code FROM regions", fields: ["name", "code"] },
          { name: "Ss", sql: "SELECT code, name FROM s", fields: ["code", "name"] },
        ],
        params: [
          param("R", `<DataType>String</DataType><DefaultValue><DataSetReference><DataSetName>Rs</DataSetName><ValueField>code</ValueField></DataSetReference></DefaultValue><ValidValues><DataSetReference><DataSetName>Rs</DataSetName><ValueField>code</ValueField><LabelField>name</LabelField></DataSetReference></ValidValues>`),
          param("S", `<DataType>String</DataType><MultiValue>true</MultiValue><DefaultValue><DataSetReference><DataSetName>Ss</DataSetName><ValueField>code</ValueField></DataSetReference></DefaultValue><ValidValues><DataSetReference><DataSetName>Ss</DataSetName><ValueField>code</ValueField><LabelField>name</LabelField></DataSetReference></ValidValues>`),
        ].join(""),
        items: tablix({ dataSet: "Main", header: ["A"], detail: ["=Fields!a.Value"] }),
      }),
    );
    expect(file(c, "api/r.Main.sql")).toContain("-- param: S text[] default=all values=r.Ss\n");
    const t = todos(c);
    expect(t).toContainEqual(expect.stringContaining("パラメーター R: 候補は api/r.Rs.sql の 1 列目を値、2 列目を表示名にします。SSRS では値が code、表示名が name"));
    expect(t).toContainEqual(expect.stringContaining("パラメーター R: 既定値をデータセット Rs の code から取っていました"));
  });

  it("moves a table: labels, formats, groups, totals, hidden columns; leaves expressions, calculated fields and drill-throughs to a person", () => {
    const c = convert(
      report({
        dataSets: [
          {
            name: "Main",
            sql: "SELECT region, day, amount, rate, code FROM t",
            fields: [
              "region",
              { name: "day", dataField: "day", type: "System.DateTime" },
              { name: "amount", dataField: "amount", type: "System.Decimal" },
              { name: "rate", dataField: "rate" },
              { name: "Code1", dataField: "code" },
              { name: "tax", value: "=Fields!amount.Value * 0.1" },
            ],
          },
        ],
        extra: "<Language>en-US</Language>",
        items: tablix({
          dataSet: "Main",
          group: "=Fields!region.Value",
          header: ["日", "金額", "率", "コード", "税", "名前"],
          detail: [
            { value: "=Fields!day.Value", format: "d" },
            { value: "=Fields!amount.Value", format: "C" },
            { value: "=Fields!rate.Value", format: "P1" },
            {
              value: "=Fields!Code1.Value",
              extra: `<ActionInfo><Actions><Action><Drillthrough><ReportName>/営業/明細</ReportName><Parameters><Parameter Name="code"><Value>=Fields!Code1.Value</Value></Parameter></Parameters></Drillthrough></Action></Actions></ActionInfo>`,
            },
            "=Fields!tax.Value",
            `=Fields!region.Value & "様"`,
          ],
          total: ["合計", "=Sum(Fields!amount.Value)", "=Avg(Fields!rate.Value)", "", "", ""],
          hiddenColumn: { index: 3, value: "true" },
        }),
      }),
    );
    const d = dash(c);
    expect(d.tiles).toEqual([
      {
        id: "Tablix1",
        x: 0,
        y: 0,
        w: 12,
        h: 10,
        type: "table",
        query: { dataset: "r.Main" },
        options: {
          columns: [
            { field: "day", label: "日" },
            { field: "amount", label: "金額", format: "$#,##0.00", agg: "sum" },
            { field: "rate", label: "率", format: "0.0%", agg: "avg" },
            { field: "code", label: "コード", hidden: true },
          ],
          groupBy: ["region"],
          totals: true,
        },
      },
    ]);
    expect(d.apply).toBe("button");
    const t = todos(c);
    expect(t).toContainEqual(expect.stringContaining("表 Tablix1 の「コード」の列: クリックでレポート /営業/明細 を開いていました（code ← Fields!Code1.Value）"));
    expect(t).toContainEqual(expect.stringContaining("表 Tablix1: tax は計算フィールド（=Fields!amount.Value * 0.1）なので移していません"));
    expect(t).toContainEqual(expect.stringContaining(`表 Tablix1 の「名前」の列: 式（=Fields!region.Value & "様"）は移していません`));
  });

  it("leaves matrices, charts, subreports, filters and hidden-by-expression columns to a person", () => {
    const c = convert(
      report({
        dataSets: [{ name: "Main", sql: "SELECT a, b FROM t", fields: ["a", "b"], filters: 2 }],
        items: [
          tablix({ name: "T1", dataSet: "Main", header: ["A", "B"], detail: ["=Fields!a.Value", "=Fields!b.Value"], hiddenColumn: { index: 1, value: "=Parameters!x.Value" }, filters: 1 }),
          tablix({ name: "M1", dataSet: "Main", header: ["A"], detail: ["=Fields!a.Value"], columnGroup: true, top: "2in" }),
          `<Chart Name="C1"><DataSetName>Main</DataSetName><Top>3in</Top></Chart>`,
          `<Rectangle Name="R"><ReportItems><Subreport Name="S1"><ReportName>sub</ReportName><Top>0in</Top></Subreport></ReportItems><Top>4in</Top></Rectangle>`,
        ].join(""),
      }),
    );
    const d = dash(c);
    expect(d.tiles.map((t: { id: string; y: number; title: string; options?: unknown }) => [t.id, t.y, t.title, !!t.options])).toEqual([
      ["T1", 0, "T1", true],
      ["M1", 8, "M1", false],
    ]);
    const t = todos(c);
    for (const s of [
      "グラフ C1 は移していません",
      "サブレポート S1 は移していません",
      "マトリックス M1（列のグループのある表）は",
      "表 T1 の「B」の列: 列を出すかどうかが式（=Parameters!x.Value）でした",
      "表 T1: 表の絞り込み（フィルター 1 個）は移していません",
      "データセット Main: クエリのあとの絞り込み（フィルター 2 個）は移していません",
    ]) {
      expect(t).toContainEqual(expect.stringContaining(s));
    }
  });

  it("reads a 2005 table: header, details, groups and footer", () => {
    const tc = (v: string) => `<TableCell><ReportItems><Textbox Name="x${Math.random().toString(36).slice(2, 6)}"><Value>${esc(v)}</Value>${v === "=Fields!amount.Value" ? "<Style><Format>N0</Format></Style>" : ""}</Textbox></ReportItems></TableCell>`;
    const tr = (cells: string[]) => `<TableRow><TableCells>${cells.map(tc).join("")}</TableCells></TableRow>`;
    const table = `<Table Name="table1"><DataSetName>Main</DataSetName><TableColumns><TableColumn><Width>1in</Width></TableColumn><TableColumn><Width>1in</Width></TableColumn></TableColumns>
      <Header><TableRows>${tr(["顧客", "金額"])}</TableRows></Header>
      <TableGroups><TableGroup><Grouping Name="g"><GroupExpressions><GroupExpression>=Fields!region.Value</GroupExpression></GroupExpressions></Grouping><Footer><TableRows>${tr(["", "=Sum(Fields!amount.Value)"])}</TableRows></Footer></TableGroup></TableGroups>
      <Details><TableRows>${tr(["=Fields!customer.Value", "=Fields!amount.Value"])}</TableRows></Details>
      <Footer><TableRows>${tr(["合計", "=Sum(Fields!amount.Value)"])}</TableRows></Footer><Top>0in</Top></Table>`;
    const c = convert(report({ schema: "2005/01", dataSets: [{ name: "Main", sql: "SELECT region, customer, amount FROM t", fields: ["region", "customer", "amount"] }], items: table }));
    expect(dash(c).tiles[0].options).toEqual({
      columns: [{ field: "customer", label: "顧客" }, { field: "amount", label: "金額", format: "#,##0", agg: "sum" }],
      groupBy: ["region"],
      totals: true,
    });
  });

  it("moves queries: stored procedures, constants, expressions, the signed-in user, other providers", () => {
    const sources = [
      `<DataSource Name="DS"><ConnectionProperties><DataProvider>SQL</DataProvider><ConnectString>Data Source=srv;Initial Catalog=Sales</ConnectString></ConnectionProperties></DataSource>`,
      `<DataSource Name="Ora"><ConnectionProperties><DataProvider>ORACLE</DataProvider><ConnectString>Data Source=erp</ConnectString></ConnectionProperties></DataSource>`,
      `<DataSource Name="Odbc"><ConnectionProperties><DataProvider>ODBC</DataProvider><ConnectString>Dsn=x</ConnectString></ConnectionProperties></DataSource>`,
      `<DataSource Name="Cube"><ConnectionProperties><DataProvider>SQLAS</DataProvider><ConnectString>Data Source=olap</ConnectString></ConnectionProperties></DataSource>`,
      `<DataSource Name="Shared"><DataSourceReference>/Data Sources/基幹DB</DataSourceReference></DataSource>`,
    ].join("");
    const c = convert(
      report({
        sources,
        dataSets: [
          { name: "Proc", commandType: "StoredProcedure", sql: "dbo.usp_Sales", params: { "@From": "=Parameters!From.Value", "@Who": "=User!UserID" }, fields: ["a"] },
          { name: "Consts", sql: "SELECT a FROM t WHERE k = @Kind AND n = @N AND x = @X AND y = @local", params: { "@Kind": "O'Neil", "@N": "=10", "@X": "=Parameters!From.Value.AddDays(1)" }, fields: ["a"] },
          { name: "Mine", sql: "SELECT a FROM t WHERE owner = @Owner AND d >= @From", params: { "@Owner": "=Parameters!Me.Value", "@From": "=Parameters!From.Value" }, fields: ["a"] },
          { name: "OraSet", source: "Ora", sql: "SELECT a FROM t WHERE d >= :From AND x := 1", params: { From: "=Parameters!From.Value" }, fields: ["a"] },
          { name: "OdbcSet", source: "Odbc", sql: "SELECT a FROM t WHERE d >= ? AND e <= ?", params: { P1: "=Parameters!From.Value", P2: "=Parameters!From.Value" }, fields: ["a"] },
          { name: "Mdx", source: "Cube", sql: "SELECT [Measures].[x] ON 0 FROM [Cube]", fields: ["a"] },
          { name: "Base", source: "Shared", sql: "DECLARE @y int = 1; SELECT a FROM t", fields: ["a"] },
          { name: "SharedSet", shared: "/Datasets/地域", params: { "@From": "=Parameters!From.Value" }, fields: ["a"] },
          { name: "Dynamic", sql: `="SELECT a FROM " & Parameters!Table.Value`, fields: ["a"] },
        ],
        params: [
          param("From", `<DataType>DateTime</DataType><Prompt>From</Prompt>`),
          param("Me", `<DataType>String</DataType><Hidden>true</Hidden><DefaultValue><Values><Value>=User!UserID</Value></Values></DefaultValue>`),
        ].join(""),
      }),
    );
    expect(file(c, "api/r.Proc.sql")).toBe(
      [
        "-- 「r」（SSRS）のデータセット Proc。",
        "-- TODO（SSRS から移すとき）: ストアドプロシージャ dbo.usp_Sales（@From, @Who）の中身の SELECT を書き、",
        "-- 下の「-- TODO param:」の行を「-- param:」にしてください。",
        "-- TODO param: From date",
        "",
      ].join("\n"),
    );
    expect(file(c, "api/r.Consts.sql")).toContain("WHERE k = N'O''Neil' AND n = 10 AND x = :X AND y = @local");
    expect(file(c, "api/r.Mine.sql")).toContain("WHERE owner = :user.id AND d >= :From");
    // Oracle's provider writes :name already; the connection string has no database name, so the data source's name.
    expect(file(c, "api/r.OraSet.sql")).toBe("-- 「r」（SSRS）のデータセット OraSet。\n-- connection: Ora\n-- param: From date\nSELECT a FROM t WHERE d >= :From AND x := 1\n");
    expect(file(c, "api/r.OdbcSet.sql")).toContain("-- connection: Odbc\n-- param: From date\nSELECT a FROM t WHERE d >= :From AND e <= :From");
    expect(file(c, "api/r.Mdx.sql")).toContain("-- SELECT [Measures].[x] ON 0 FROM [Cube]");
    expect(file(c, "api/r.Base.sql")).toContain("-- connection: 基幹DB\n");
    expect(file(c, "api/r.Dynamic.sql")).toBe(
      "-- 「r」（SSRS）のデータセット Dynamic。\n-- TODO（SSRS から移すとき）: クエリが式（実行のたびに組み立てる SQL）でした。1 つの SELECT とパラメーターに書き直してください。\n-- =\"SELECT a FROM \" & Parameters!Table.Value\n",
    );
    expect(c.files.some((f) => f.path.includes("SharedSet") || f.path.includes("地域"))).toBe(false);
    const t = todos(c);
    for (const s of [
      "データセット Proc: ストアドプロシージャ dbo.usp_Sales を呼んでいました",
      "データセット Consts: クエリのパラメーター @X の値は式（=Parameters!From.Value.AddDays(1)）でした",
      "データセット Consts: クエリの @local は、クエリのパラメーターにありません",
      "api/r.Proc.sql、api/r.Mine.sql は、ログインした人（SSRS の User!UserID）で絞るので :user.id にしました",
      "データセット Mdx: データソースの種類 SQLAS",
      "データセット Base: api/r.Base.sql: 1 つのファイルに書ける SELECT 文は 1 つだけです（2 個あります）",
      "データセット Base: クエリの @y は、クエリのパラメーターにありません",
      "データセット SharedSet: 共有データセット /Datasets/地域 を使っていました。その .rsd を api/地域.sql に移してください",
      "データセット Dynamic: クエリが式（実行のたびに組み立てる SQL）でした",
      "接続名 基幹DB は、環境変数が DEVBI_DB___DB になり、ほかの日本語の名前と重なることがあります",
    ]) {
      expect(t).toContainEqual(expect.stringContaining(s));
    }
    expect(c.notes.filter((n) => n.level === "info").map((n) => n.text)).toContainEqual(expect.stringContaining("クエリのパラメーター @Kind はいつも O'Neil だった"));
    expect(c.connections).toEqual([
      { variable: "DEVBI_DB", from: ["データソース DS（サーバー srv、データベース Sales、種類 SQL）"] },
      { connection: "Ora", variable: "DEVBI_DB_ORA", from: ["データソース Ora（サーバー erp、種類 ORACLE）"] },
      { connection: "Odbc", variable: "DEVBI_DB_ODBC", from: ["データソース Odbc（種類 ODBC）"] },
      { connection: "Cube", variable: "DEVBI_DB_CUBE", from: ["データソース Cube（サーバー olap、種類 SQLAS）"] },
      { connection: "基幹DB", variable: "DEVBI_DB___DB", from: ["共有データソース /Data Sources/基幹DB"] },
    ]);
    // No table in the report: the datasets that are not choices become tables of their columns.
    expect(dash(c).tiles.map((x: { id: string }) => x.id)).toEqual(["Proc", "Consts", "Mine", "OraSet", "OdbcSet", "Mdx", "Base", "SharedSet", "Dynamic"]);
    expect(dash(c).params).toEqual({ From: {} });
  });

  it("names files and addresses safely", () => {
    expect(safeName("売上 明細/2024.rdl?")).toBe("売上_明細_2024_rdl");
    expect(safeName("..")).toBe("report");
  });
});

describe("importSsrs", () => {
  const project = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-ssrs-"));
    mkdirSync(path.join(dir, "reports/sub"), { recursive: true });
    const one = report({ dataSets: [{ name: "D", sql: "SELECT a FROM t", fields: ["a"] }], items: tablix({ dataSet: "D", header: ["A"], detail: ["=Fields!a.Value"] }) });
    writeFileSync(path.join(dir, "reports/売上.rdl"), one);
    writeFileSync(path.join(dir, "reports/sub/在庫.RDL"), one);
    writeFileSync(path.join(dir, "reports/sub/壊れた.rdl"), "<Report>");
    writeFileSync(path.join(dir, "reports/notes.txt"), "x");
    return dir;
  };

  it("converts every .rdl in a folder, writes the files, and refuses to write over them without force", async () => {
    const dir = project();
    const r = await importSsrs({ dir, inputs: ["reports"], cwd: dir, connections: { Sales: "" } });
    expect(r.written).toBe(true);
    // In the order of the names (sub/ before 売上.rdl).
    expect(r.converted.map((c) => c.name)).toEqual(["在庫", "売上"]);
    expect(r.errors).toEqual(["reports/sub/壊れた.rdl: XML として読めません: 1 行目: <Report>（1 行目）が閉じていません"]);
    expect(existsSync(path.join(dir, "dashboards/売上.dash.json"))).toBe(true);
    expect(readFileSync(path.join(dir, "ssrs/在庫.md"), "utf8")).toContain("`devbi-ssrs` で reports/sub/在庫.RDL（レポート定義のスキーマ 2010/01）から書き出しました");
    expect(formatImport(r, {})).toContain("次に: devbi-check");

    writeFileSync(path.join(dir, "api/売上.D.sql"), "-- 手で直した\nSELECT 1 AS a");
    const again = await importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir });
    expect(again.written).toBe(false);
    expect(again.existing.map((f) => f.path)).toEqual(["dashboards/売上.dash.json", "api/売上.D.sql", "ssrs/売上.md"]);
    expect(readFileSync(path.join(dir, "api/売上.D.sql"), "utf8")).toBe("-- 手で直した\nSELECT 1 AS a");
    expect(formatImport(again, {})).toMatch(/^次のファイルがもうあるので、何も書きませんでした（書き直すなら --force）:\n {2}dashboards\/売上\.dash\.json/);

    const forced = await importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, force: true, name: "uriage" });
    expect(forced.written).toBe(true);
    expect(forced.converted[0]!.files[0]!.path).toBe("dashboards/uriage.dash.json");
  });

  it("writes nothing on a dry run, and says what is wrong with the arguments", async () => {
    const dir = project();
    const r = await importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, dryRun: true });
    expect(r.written).toBe(false);
    expect(existsSync(path.join(dir, "dashboards"))).toBe(false);
    expect(formatImport(r, { dryRun: true })).toContain("DEVBI_DB_SALES: データソース DS（サーバー srv、データベース Sales、種類 SQL）");
    await expect(importSsrs({ dir, inputs: ["reports"], cwd: dir, name: "x" })).rejects.toThrow(new ImportError("--name は、レポートが 1 つのときだけ使えます（3 個あります）"));
    await expect(importSsrs({ dir, inputs: ["nothing"], cwd: dir })).rejects.toThrow(ImportError);
    await expect(importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, name: "a/b" })).rejects.toThrow("使えない文字");
  });
});
