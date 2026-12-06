import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, symlinkSync } from "node:fs";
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
    expect(() => xmlText(new Uint8Array([0x3c, 0xff, 0x3e]))).toThrow("UTF-8 として読めない文字があります");
  });

  it("reads the encoding the declaration names, and refuses a nesting no report has", () => {
    // 受注 in Shift_JIS.
    const sjis = new Uint8Array([...enc(`<?xml version="1.0" encoding="shift_jis"?><a>`), 0x8e, 0xf3, 0x92, 0x8d, ...enc("</a>")]);
    expect(parseXml(xmlText(sjis)).text).toBe("受注");
    // .NET's StringWriter says utf-16 whatever the file is saved in.
    expect(xmlText(enc(`<?xml version="1.0" encoding="utf-16"?><a>受注</a>`))).toContain("<a>受注</a>");
    expect(() => xmlText(enc(`<?xml version="1.0" encoding="x-nothing"?><a/>`))).toThrow("文字コード x-nothing は読めません");
    expect(() => parseXml("<a>".repeat(300) + "</a>".repeat(300))).toThrow("要素の入れ子が深すぎます（256 段まで）");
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
    expect(numberFormat("#,##0;▲#,##0", "¥")).toEqual({ format: '#,##0;"▲"#,##0' });
    expect(numberFormat("yyyy/MM/dd", "¥")).toEqual({});
    expect(numberFormat("G", "¥")).toEqual({});
    expect(numberFormat("#,##0 kg", "¥")).toEqual({ format: '#,##0 "kg"' });
    expect(numberFormat("#,##0件", "¥")).toEqual({ format: '#,##0"件"' });
    expect(numberFormat("0.00E+00", "¥")).toEqual({ format: "0.00E+00" });
    expect(numberFormat("E2", "¥")).toEqual({ format: "0.00E+000" });
    expect(numberFormat("N100", "¥").note).toBe("書式 N100 は移していません");
    expect(numberFormat("X", "¥").note).toBe("書式 X は移していません");
    expect(numberFormat("t", "¥")).toEqual({});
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
  it("writes the example reports in examples/sales the way the files there are (re-run devbi-ssrs to update them)", () => {
    const dashboards = new Set(["受注一覧", "受注明細"]);
    const moved = (name: string) =>
      convertReport(readRdl(readFileSync(path.join(SALES, `ssrs/${name}.rdl`))), { name, source: `ssrs/${name}.rdl`, connections: { 販売DB: "" }, dashboards });
    const list = moved("受注一覧");
    const lines = moved("受注明細");
    expect(list.files.map((f) => f.path)).toEqual(["dashboards/受注一覧.dash.json", "api/受注一覧.受注.sql", "api/受注一覧.地域一覧.sql", "ssrs/受注一覧.md"]);
    expect(lines.files.map((f) => f.path)).toEqual(["dashboards/受注明細.dash.json", "api/受注明細.明細.sql", "ssrs/受注明細.md"]);
    for (const f of [...list.files, ...lines.files]) expect([f.path, f.text]).toEqual([f.path, readFileSync(path.join(SALES, f.path), "utf8")]);
    expect(todos(list)).toHaveLength(2);
    expect(todos(lines)).toEqual([]);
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

  it("moves a table: labels, formats, groups, totals, hidden columns, drill-throughs; leaves expressions and calculated fields to a person", () => {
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
            { field: "code", label: "コード", hidden: true, open: { dashboard: "明細", params: { code: "code" } } },
          ],
          groupBy: ["region"],
          totals: true,
        },
      },
    ]);
    expect(d.apply).toBe("button");
    const t = todos(c);
    expect(c.notes.map((n) => n.text)).toContain("表 Tablix1 の「コード」の列: クリックでレポート /営業/明細 を開いていたので、セルのクリックでダッシュボード 明細 を開く形（open）にしました。");
    expect(t).toContainEqual(expect.stringContaining("表 Tablix1: tax は計算フィールド（=Fields!amount.Value * 0.1）なので移していません"));
    expect(t).toContainEqual(expect.stringContaining(`表 Tablix1 の「名前」の列: 式（=Fields!region.Value & "様"）は移していません`));
  });

  it("moves drill-throughs: the row's fields, this report's parameters and written values; says what it cannot move", () => {
    const action = (report: string, params: string) => `<Action><Drillthrough><ReportName>${report}</ReportName><Parameters>${params}</Parameters></Drillthrough></Action>`;
    const actions = (...a: string[]) => `<ActionInfo><Actions>${a.join("")}</Actions></ActionInfo>`;
    const p = (name: string, value: string, omit = "") => `<Parameter Name="${name}"><Value>${esc(value)}</Value>${omit}</Parameter>`;
    const passed = [
      p("a", "=Fields!a.Value"),
      p("from", "=Parameters!From.Value"),
      p("kind", "=1"),
      p("flag", "=True"),
      p("text", "01"),
      p("user", "=Fields!b.Value"),
      p("skip", "=Fields!b.Value", "<Omit>true</Omit>"),
      p("calc", "=Fields!calc.Value"),
      p("expr", "=Fields!a.Value & Fields!b.Value"),
      p("hidden", "=Parameters!Hidden.Value"),
    ].join("");
    const xml = report({
      dataSets: [{ name: "D", sql: "SELECT a, b, c FROM t WHERE d >= @from", params: { "@from": "=Parameters!From.Value" }, fields: ["a", "b", "c", { name: "calc", value: "=1" }] }],
      params: [param("From", "<DataType>DateTime</DataType>"), param("Hidden", "<DataType>String</DataType><Hidden>true</Hidden>")].join(""),
      items: tablix({
        dataSet: "D",
        header: ["A", "B", "C"],
        detail: [
          { value: "=Fields!a.Value", extra: actions(action("/販売/明細", passed), action("Other", "")) },
          { value: "=Fields!b.Value", extra: actions(action(`=IIf(true, "x", "y")`, "")) },
          "=Fields!c.Value",
        ],
      }),
    });
    const c = convertReport(readRdl(enc(xml)), { name: "r", source: "r.rdl", connections: { Sales: "" }, dashboards: new Set(["r"]) });
    const columns = dash(c).tiles[0].options.columns;
    expect(columns[0]).toEqual({
      field: "a",
      label: "A",
      open: { dashboard: "明細", params: { a: "a", from: { param: "From" }, kind: { value: "1" }, flag: { value: "true" }, text: { value: "01" }, user_: "b" } },
    });
    expect(columns[1]).toEqual({ field: "b", label: "B" });
    expect(() => defineDashboard(dash(c), "r")).not.toThrow();
    expect(todos(c)).toEqual([
      "表 Tablix1 の「A」の列: クリックでレポート /販売/明細 を開きます。そのレポートも devbi-ssrs で移してください（dashboards/明細.dash.json）。",
      "表 Tablix1: calc は計算フィールド（=1）なので移していません。SQL に列として書いてください。",
      "表 Tablix1 の「A」の列: クリックで開くレポートのパラメーター expr の値が式（=Fields!a.Value & Fields!b.Value）でした。移していません（SQL の列にすれば、列の名前で渡せます）。",
      "表 Tablix1 の「A」の列: クリックで開くレポートが 2 つ以上ありました。DevBI のセルが開くのは 1 つなので、Other は移していません。",
      `表 Tablix1 の「B」の列: クリックで開くレポートが式（=IIf(true, "x", "y")）でした。移していません。`,
      "パラメーター Hidden は、表のデータセットとその候補のクエリで使われていないので、欄を作っていません（表の絞り込みや式で使っていたなら、SQL の WHERE に書いてください）。",
      "表 Tablix1 の「A」の列: クリックでレポート 明細 を開くとき、パラメーター Hidden の値を hidden に渡していました。Hidden はこのダッシュボードの欄にないので、渡していません。",
    ]);
  });

  it("drill-throughs: the other report's name as its file is named, only the parameters it has, dates as text; those with no cell to open from in the notes", () => {
    const action = (report: string, params: string) => `<Action><Drillthrough><ReportName>${report}</ReportName><Parameters>${params}</Parameters></Drillthrough></Action>`;
    const actions = (...a: string[]) => `<ActionInfo><Actions>${a.join("")}</Actions></ActionInfo>`;
    const p = (name: string, value: string, omit = "") => `<Parameter Name="${name}"><Value>${esc(value)}</Value>${omit}</Parameter>`;
    const passed = [p("NO", "=Fields!a.Value"), p("day", `="2024/4/1"`), p("Unused", "=Fields!b.Value"), p("maybe", "=Fields!b.Value", "<Omit>=Fields!b.Value = 0</Omit>")].join("");
    const xml = report({
      dataSets: [{ name: "D", sql: "SELECT a, b FROM t", fields: ["a", "b"] }],
      items: [
        tablix({
          dataSet: "D",
          header: ["A", "B", "詳細"],
          detail: [
            // SharePoint mode names the report with its .rdl; SSRS ignores case.
            { value: "=Fields!a.Value", extra: actions(action("http://sp/reports/MEISAI.rdl", passed)) },
            "=Fields!b.Value",
            // a fixed text as a link: no column of the SQL to open from
            { value: "詳細", extra: actions(action("/明細", p("no", "=Fields!a.Value"))) },
          ],
        }),
        tablix({ name: "M1", dataSet: "D", header: ["A"], detail: [{ value: "=Fields!a.Value", extra: actions(action("/明細", "")) }], columnGroup: true, top: "2in" }),
      ].join(""),
    });
    const c = convertReport(readRdl(enc(xml)), {
      name: "r",
      source: "r.rdl",
      connections: { Sales: "" },
      dashboards: new Set(["r", "明細", "Meisai"]),
      targetParams: (d) => (d === "Meisai" ? ["no", "day", "maybe"] : undefined),
    });
    const columns = dash(c).tiles[0].options.columns;
    expect(columns[0]).toEqual({ field: "a", label: "A", open: { dashboard: "Meisai", params: { no: "a", day: { value: "2024-04-01" }, maybe: "b" } } });
    expect(columns).toHaveLength(2);
    expect(todos(c)).toEqual([
      "表 Tablix1 の「A」の列: クリックで開くレポート http://sp/reports/MEISAI.rdl にパラメーター Unused を渡していました。ダッシュボード Meisai にはその欄がない（そのレポートのデータセットが使っていない）ので、渡していません。",
      "表 Tablix1 の「A」の列: クリックで開くレポートのパラメーター maybe を渡すかどうかが式（=Fields!b.Value = 0）でした。DevBI ではいつも渡します。",
      "表 Tablix1 の「詳細」の列: クリックでレポート /明細 を開いていました。DevBI でクリックで開けるのは SQL の列をそのまま出すセルなので、移していません（開くときに渡す値の列の open に書きます）。",
      "マトリックス M1（列のグループのある表）は、DevBI の表では同じ形にできないので、データセットの列をそのまま並べました。列で分けて見るなら、指標ファイルの表かピボット（探索のタイル）にします。セルのクリックで開いていたレポート（/明細）も移していません。",
    ]);
  });

  it("devbi-ssrs on a folder: a drill-through passes only what the other report's dashboard has a field for", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "devbi-ssrs-"));
    const action = `<ActionInfo><Actions><Action><Drillthrough><ReportName>/B</ReportName><Parameters><Parameter Name="id"><Value>=Fields!a.Value</Value></Parameter><Parameter Name="note"><Value>x</Value></Parameter></Parameters></Drillthrough></Action></Actions></ActionInfo>`;
    mkdirSync(path.join(dir, "reports"));
    writeFileSync(path.join(dir, "reports/A.rdl"), report({ dataSets: [{ name: "D", sql: "SELECT a FROM t", fields: ["a"] }], items: tablix({ dataSet: "D", header: ["A"], detail: [{ value: "=Fields!a.Value", extra: action }] }) }));
    writeFileSync(
      path.join(dir, "reports/B.rdl"),
      report({
        dataSets: [{ name: "L", sql: "SELECT x FROM u WHERE id = @id", params: { "@id": "=Parameters!id.Value" }, fields: ["x"] }],
        params: [param("id", "<DataType>Integer</DataType>"), param("note", "<DataType>String</DataType>")].join(""),
        items: tablix({ dataSet: "L", header: ["X"], detail: ["=Fields!x.Value"] }),
      }),
    );
    const r = await importSsrs({ dir, inputs: ["reports"], cwd: dir, connections: { Sales: "" } });
    const a = JSON.parse(readFileSync(path.join(dir, "dashboards/A.dash.json"), "utf8"));
    expect(a.tiles[0].options.columns[0]).toEqual({ field: "a", label: "A", open: { dashboard: "B", params: { id: "a" } } });
    expect(r.converted.find((x) => x.name === "A")!.notes.filter((n) => n.level === "todo").map((n) => n.text)).toEqual([
      "表 Tablix1 の「A」の列: クリックで開くレポート /B にパラメーター note を渡していました。ダッシュボード B にはその欄がない（そのレポートのデータセットが使っていない）ので、渡していません。",
    ]);
    // Moved before: B is read from the project.
    rmSync(path.join(dir, "dashboards/A.dash.json"));
    rmSync(path.join(dir, "ssrs/A.md"));
    rmSync(path.join(dir, "api/A.D.sql"));
    const again = await importSsrs({ dir, inputs: ["reports/A.rdl"], cwd: dir, connections: { Sales: "" } });
    expect(again.converted[0]!.notes.filter((n) => n.level === "todo").map((n) => n.text)).toEqual([
      "表 Tablix1 の「A」の列: クリックで開くレポート /B にパラメーター note を渡していました。ダッシュボード B にはその欄がない（そのレポートのデータセットが使っていない）ので、渡していません。",
    ]);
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
      { variable: "DEVBI_DB", from: ["データソース DS（サーバー srv、データベース Sales、種類 SQL）"], servers: ["srv/sales"] },
      { connection: "Ora", variable: "DEVBI_DB_ORA", from: ["データソース Ora（サーバー erp、種類 ORACLE）"], servers: ["erp/"] },
      { connection: "Odbc", variable: "DEVBI_DB_ODBC", from: ["データソース Odbc（種類 ODBC）"], servers: [] },
      { connection: "Cube", variable: "DEVBI_DB_CUBE", from: ["データソース Cube（サーバー olap、種類 SQLAS）"], servers: ["olap/"] },
      { connection: "基幹DB", variable: "DEVBI_DB___DB", from: ["共有データソース /Data Sources/基幹DB"], servers: [] },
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

describe("reports as they are found in the wild", () => {
  const sources = `<DataSource Name="Cube"><ConnectionProperties><DataProvider>SQLAS</DataProvider><ConnectString>Data Source=olap</ConnectString></ConnectionProperties></DataSource>
    <DataSource Name="DS"><ConnectionProperties><DataProvider>SQL</DataProvider><ConnectString>Data Source=srv;Initial Catalog=Sales</ConnectString></ConnectionProperties></DataSource>`;

  it("keeps codes that look like numbers as text, and choice lists on the connection of the queries that read them", () => {
    const c = convert(
      report({
        sources,
        dataSets: [{ name: "D", source: "DS", sql: "SELECT a FROM t WHERE code = @code AND kind = @kind AND n = @n", params: { "@code": "=Parameters!Code.Value", "@kind": "01", "@n": "=10" }, fields: ["a"] }],
        params: param(
          "Code",
          `<DataType>String</DataType><Prompt>拠点
コード</Prompt><DefaultValue><Values><Value>001</Value></Values></DefaultValue>
           <ValidValues><ParameterValues><ParameterValue><Value>001</Value></ParameterValue><ParameterValue><Value>A01</Value><Label>本社</Label></ParameterValue></ParameterValues></ValidValues>`,
        ),
      }),
      { DS: "" },
    );
    expect(file(c, "api/r.Code_values.sql")).toBe(
      ["-- 「r」（SSRS）のパラメーター Code の候補（レポートに書いてあった一覧）。1 列目が値、2 列目が表示名。", "SELECT value, label FROM (", "  SELECT 1 AS n, N'001' AS value, N'001' AS label", "  UNION ALL SELECT 2, N'A01', N'本社'", ") t", "ORDER BY n", ""].join("\n"),
    );
    expect(file(c, "api/r.D.sql")).toContain("-- param: Code text label=\"拠点 コード\" default=001 values=r.Code_values\nSELECT a FROM t WHERE code = :Code AND kind = N'01' AND n = 10");
    expect(c.connections).toEqual([{ variable: "DEVBI_DB", from: ["データソース DS（サーバー srv、データベース Sales、種類 SQL）"], servers: ["srv/sales"] }]);
    expect(c.connectionKeys).toEqual(["DS"]);
  });

  it("reads a table with an image in a cell, a list, and totals above the details", () => {
    const tbx = (v: string) => `<CellContents>${tb(v)}</CellContents>`;
    const rows = (...cells: string[][]) => cells.map((r) => `<TablixRow><Height>0.25in</Height><TablixCells>${r.map((x) => `<TablixCell>${x}</TablixCell>`).join("")}</TablixCells></TablixRow>`).join("");
    const shape = (name: string, cols: number, rowsXml: string, rowMembers: string, top: string) => `<Tablix Name="${name}">
      <TablixBody><TablixColumns>${"<TablixColumn><Width>1in</Width></TablixColumn>".repeat(cols)}</TablixColumns><TablixRows>${rowsXml}</TablixRows></TablixBody>
      <TablixColumnHierarchy><TablixMembers>${"<TablixMember />".repeat(cols)}</TablixMembers></TablixColumnHierarchy>
      <TablixRowHierarchy><TablixMembers>${rowMembers}</TablixMembers></TablixRowHierarchy>
      <DataSetName>D</DataSetName><Top>${top}</Top><Left>0in</Left></Tablix>`;
    const details = `<TablixMember><Group Name="Details" /></TablixMember>`;
    const items = [
      // 地域 | 金額 / 合計 | Sum(金額) / details (an image in the 3rd column)
      shape(
        "T1",
        3,
        rows([tbx("地域"), tbx("金額"), tbx("")], [tbx("合計"), tbx("=Sum(Fields!金額.Value)"), tbx("")], [tbx("=Fields!地域.Value"), tbx("=Fields!金額.Value"), `<CellContents><Image Name="i"><Source>Embedded</Source><Value>ok</Value></Image></CellContents>`]),
        `<TablixMember><KeepWithGroup>After</KeepWithGroup></TablixMember><TablixMember><KeepWithGroup>After</KeepWithGroup></TablixMember>${details}`,
        "0in",
      ),
      shape("L1", 1, rows([`<CellContents><Rectangle Name="rc"><ReportItems>${tb("=Fields!地域.Value")}</ReportItems></Rectangle></CellContents>`]), details, "3in"),
    ].join("");
    const c = convert(report({ dataSets: [{ name: "D", sql: "SELECT 地域, 金額 FROM t", fields: ["地域", "金額"] }], items }));
    expect(dash(c).tiles.map((t: { id: string }) => t.id)).toEqual(["T1"]);
    expect(dash(c).tiles[0].options).toEqual({ columns: ["地域", { field: "金額", agg: "sum" }], totals: true });
    expect(todos(c)).toEqual(["一覧（リスト） L1 は移していません（中の項目を表の列にするか、自作タイル（JSX）で書きます）。", "表 T1 の 3 列目の列: セルの中の画像は移していません。"]);
    expect(c.notes.map((n) => n.text)).toContain("表 T1: SSRS では合計の行が明細の上にありました。DevBI の合計の行は、表のいちばん下です。");
  });

  it("moves defaults written as expressions and empty ones, renames a parameter called User, and drops session SETs", () => {
    const c = convert(
      report({
        dataSets: [
          {
            name: "D",
            sql: "/* 日報 */\nSET NOCOUNT ON;\nSET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;\nSELECT a FROM t WHERE d >= @from AND u = @user AND x = @x",
            params: { "@from": "=Parameters!From.Value", "@user": "=Parameters!User.Value", "@x": "=Parameters!X.Value" },
            fields: [{ name: "a", dataField: "a" }],
          },
        ],
        params: [
          param("From", `<DataType>DateTime</DataType><DefaultValue><Values><Value>="2024/04/01"</Value></Values></DefaultValue>`),
          param("User", `<DataType>String</DataType><DefaultValue><Values><Value>=Nothing</Value></Values></DefaultValue><Nullable>true</Nullable>`),
          param("X", `<DataType>String</DataType><DefaultValue><Values><Value>a
b</Value></Values></DefaultValue>`),
        ].join(""),
        items: tablix({ dataSet: "D", header: ["A"], detail: [{ value: "=Fields!a.Value", format: "d" }] }),
      }),
    );
    expect(file(c, "api/r.D.sql")).toBe(
      ["-- 「r」（SSRS）のデータセット D。", "-- param: From date default=2024-04-01", "-- param: User_ text optional", "-- param: X text", "/* 日報 */", "SELECT a FROM t WHERE d >= :From AND u = :User_ AND x = :X", ""].join("\n"),
    );
    expect(Object.keys(dash(c).params)).toEqual(["From", "User_", "X"]);
    expect(() => defineDashboard(dash(c), "r")).not.toThrow();
    expect(todos(c)).toEqual(["パラメーター X: 既定値に改行があるので移していません。"]);
    expect(c.notes.filter((n) => n.level === "info").map((n) => n.text)).toEqual([
      "パラメーター User: DevBI では user が、ログインした人の値のために取ってあるので、User_ にしました（URL で値を渡していたなら、名前を直してください）。",
      "データセット D: クエリの前の SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED は外しました。同じ読み方にするなら、表の名前の後ろに WITH (NOLOCK) を書きます。",
      "表 Tablix1 の「A」の列: 書式 d は、日付のものか数字のものか分からないので移していません。",
    ]);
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
    writeFileSync(path.join(dir, "x.sql"), "");
    mkdirSync(path.join(dir, "api"));
    writeFileSync(path.join(dir, "api/売上.D.sql"), "SELECT 1 AS a");
    expect(formatImport(await importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, dryRun: true }), { dryRun: true })).toContain("  api/売上.D.sql（もうあります: 書くには --force）");
    await expect(importSsrs({ dir, inputs: ["reports"], cwd: dir, name: "x" })).rejects.toThrow(new ImportError("--name は、レポートが 1 つのときだけ使えます（3 個あります）"));
    await expect(importSsrs({ dir, inputs: ["nothing"], cwd: dir })).rejects.toThrow(ImportError);
    await expect(importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, name: "a/b" })).rejects.toThrow("使えない文字");
  });

  it("never writes through a link", async () => {
    const dir = project();
    mkdirSync(path.join(dir, "api"));
    symlinkSync(path.join(dir, "outside.sql"), path.join(dir, "api/売上.D.sql"));
    for (const force of [false, true]) {
      await expect(importSsrs({ dir, inputs: ["reports/売上.rdl"], cwd: dir, force })).rejects.toThrow("書き出す先がリンクなので、何も書きませんでした（リンクの先のファイルを書き換えないため）: api/売上.D.sql");
    }
    expect(existsSync(path.join(dir, "outside.sql"))).toBe(false);
  });

  it("says which --connection named nothing, and which connection mixes servers", async () => {
    const dir = project();
    const other = report({
      sources: `<DataSource Name="DS"><ConnectionProperties><DataProvider>SQL</DataProvider><ConnectString>Data Source=srv2;Initial Catalog=Sales</ConnectString></ConnectionProperties></DataSource>`,
      dataSets: [{ name: "D", sql: "SELECT a FROM t", fields: ["a"] }],
    });
    writeFileSync(path.join(dir, "reports/sub/在庫.RDL"), other);
    const r = await importSsrs({ dir, inputs: ["reports/売上.rdl", "reports/sub/在庫.RDL"], cwd: dir, dryRun: true, connections: { ds: "sales", Nowhere: "" } });
    expect(r.unusedConnections).toEqual(["Nowhere"]);
    const text = formatImport(r, { dryRun: true });
    expect(text).toContain("--connection Nowhere= に当たるデータソースは、レポートにありませんでした。");
    expect(text).toContain("注意: DEVBI_DB_SALES に、違うサーバーかデータベース（srv/sales、srv2/sales）がまとまっています。");
  });
});
