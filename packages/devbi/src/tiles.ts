/**
 * The built-in tile types and their options: the contract between dash.json and `@devbi/react`.
 * Used to validate dash.json and to build its JSON Schema (editor completion).
 */
import { formatTime } from "./format.js";
import { SCHEDULE_COLORS, SCHEDULE_VIEWS } from "./schedule-names.js";
import { CHIP_TONES, TABLE_AGGREGATES } from "./table-names.js";
import type { Grain } from "./types.js";

/** Initial periods for the `date-range` tile (`options.default`). */
export const DATE_RANGE_PRESETS = [
  "all",
  "latest_day",
  "last_7_days",
  "last_30_days",
  "latest_week",
  "latest_month",
  "previous_month",
  "latest_quarter",
  "previous_quarter",
  "last_12_months",
  "latest_year",
  "previous_year",
  "year_to_date",
  "latest_fiscal_year",
  "previous_fiscal_year",
] as const;

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

/** The periods' names in the GUI editor, in the order of {@link DATE_RANGE_PRESETS}. */
const DATE_RANGE_LABELS = [
  "全期間",
  "最新の日",
  "直近7日",
  "直近30日",
  "最新の週",
  "最新の月",
  "前の月",
  "最新の四半期",
  "前の四半期",
  "直近12ヶ月",
  "最新の年",
  "前の年",
  "今年の累計",
  "最新の年度",
  "前の年度",
] as const;

/** A period of the `date-range` tile: its button's label and `[start, end)` (null for all). */
export interface DateRangeOption {
  key: DateRangePreset;
  label: string;
  range: [Date, Date] | null;
  /** Its calendar unit: `previous_period` compares with the one before (the same days of the previous month). */
  unit?: Grain;
  /** A button of its own (the rest are in a list of more periods, unless one is the tile's first period). */
  button: boolean;
}

const DAY = 86_400_000;
const utc = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d));

/**
 * The `date-range` tile's periods, relative to the latest date in the data (not today), so daily or monthly updates
 * line up. The fiscal years only when the year does not start in January. `devbi-check` uses them to run a
 * dashboard's tiles in its first period, as the page opens.
 */
export function dateRangePresets(max: Date, fiscalYearStart = 1): DateRangeOption[] {
  const y = max.getUTCFullYear();
  const m = max.getUTCMonth();
  const d = max.getUTCDate();
  const day = utc(y, m, d);
  const monthStart = utc(y, m);
  const q = m - (m % 3);
  // Weeks start on Monday, as the week grain.
  const weekStart = utc(y, m, d - ((max.getUTCDay() + 6) % 7));
  const days = (n: number): [Date, Date] => [utc(y, m, d - n + 1), utc(y, m, d + 1)];
  const out: DateRangeOption[] = [
    { key: "all", label: "全期間", range: null, button: true },
    { key: "latest_day", label: formatTime(day, "day"), range: days(1), unit: "day", button: false },
    { key: "last_7_days", label: "直近7日", range: days(7), button: false },
    { key: "last_30_days", label: "直近30日", range: days(30), button: false },
    { key: "latest_week", label: formatTime(weekStart, "week"), range: [weekStart, new Date(weekStart.getTime() + 7 * DAY)], unit: "week", button: false },
    { key: "latest_month", label: formatTime(monthStart, "month"), range: [monthStart, utc(y, m + 1)], unit: "month", button: true },
    { key: "previous_month", label: formatTime(utc(y, m - 1), "month"), range: [utc(y, m - 1), monthStart], unit: "month", button: false },
    { key: "latest_quarter", label: formatTime(utc(y, q), "quarter"), range: [utc(y, q), utc(y, q + 3)], unit: "quarter", button: false },
    { key: "previous_quarter", label: formatTime(utc(y, q - 3), "quarter"), range: [utc(y, q - 3), utc(y, q)], unit: "quarter", button: false },
    { key: "last_12_months", label: "直近12ヶ月", range: [utc(y, m - 11), utc(y, m + 1)], unit: "year", button: true },
    { key: "latest_year", label: `${y}年`, range: [utc(y, 0), utc(y + 1, 0)], unit: "year", button: true },
    { key: "previous_year", label: `${y - 1}年`, range: [utc(y - 1, 0), utc(y, 0)], unit: "year", button: true },
    { key: "year_to_date", label: `${y}年累計`, range: [utc(y, 0), utc(y, m, d + 1)], unit: "year", button: true },
  ];
  if (fiscalYearStart !== 1) {
    const fs = fiscalYearStart - 1;
    const fy = m >= fs ? y : y - 1;
    out.push(
      { key: "latest_fiscal_year", label: `${fy}年度`, range: [utc(fy, fs), utc(fy + 1, fs)], unit: "fiscal_year", button: true },
      { key: "previous_fiscal_year", label: `${fy - 1}年度`, range: [utc(fy - 1, fs), utc(fy, fs)], unit: "fiscal_year", button: true },
    );
  }
  // Periods that contain the latest date end the day after it, so a comparison with
  // the previous period covers the same stretch of days (this month so far vs. the same days last month).
  const cap = utc(y, m, d + 1).getTime();
  for (const p of out) {
    if (p.range && p.range[1].getTime() > cap) p.range = [p.range[0], new Date(cap)];
  }
  return out;
}

/** One option of a tile type: a JSON Schema fragment (completion and hover text) plus what the GUI editor shows. */
export interface TileOptionSchema {
  type?: "string" | "boolean" | "number" | "object" | "array";
  enum?: readonly string[];
  /** A short name for each `enum` value, in the same order (the GUI editor, and hover text in VS Code). */
  enumLabels?: readonly string[];
  description: string;
  /** A short name for the GUI editor's property panel. */
  label: string;
  /**
   * How the GUI editor asks for a string: `text` (several lines), `field` (a dimension or the time column of the
   * tile's metrics file), `metrics` (a metrics file). Default: one line. An object is written as JSON (`json`).
   */
  input?: "text" | "field" | "metrics" | "json";
  /** Only for a tile that reads a dataset (`query.dataset`): the GUI editor shows it only there. */
  dataset?: boolean;
  /** The option's JSON Schema in full, when `type` alone says too little (the items of an array, an object's keys). */
  schema?: Record<string, unknown>;
}

export interface TileTypeInfo {
  /** A short name for menus (the GUI editor). */
  label: string;
  description: string;
  /** The size a new tile of this type starts at, in grid columns and rows (the GUI editor). */
  size: { w: number; h: number };
  /** Whether the tile reads data through `query` (date-range and markdown do not). */
  query: boolean;
  /**
   * The tile reads the model's rows as they are (`compileRows`), not measures and dimensions: of its query, only
   * `metrics`, `filters`, `limit` and `period` count.
   */
  rows?: boolean;
  options: Record<string, TileOptionSchema>;
}

/** A row's buttons that run an action (a table's options.actions; the schedule's, under an opened entry). */
const ROW_ACTIONS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      label: { type: "string", description: "ボタンの文字" },
      action: { type: "string", description: "実行する操作（サーバーの actions/<名前>.sql）の名前" },
      params: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "操作のパラメーター → 入れる列の名前。書かないパラメーターは、同じ名前の列（大文字と小文字は区別しない）",
      },
      when: {
        type: "object",
        additionalProperties: { type: "array", items: { type: ["string", "number", "boolean", "null"] } },
        description: '列の名前 → ボタンを出す値: { "状態": ["未入力", "差し戻し"] }。画面だけの決まりで、守るのはサーバー（SQL の WHERE と -- expect:）',
      },
      confirm: { type: "string", description: "押したときに確かめる文（「消しますか？」）。書かなければ聞かない（入力欄があればそこで実行）" },
      kind: { enum: ["primary", "danger"], description: "primary（既定）か danger（消すときなど。赤い枠）" },
      multiple: {
        type: "boolean",
        description: "true で、表の上のボタンにし、チェックした行をまとめて実行する。[] の型のパラメーターに、選んだ行の列の値をまとめて入れる",
      },
    },
    required: ["label", "action"],
    additionalProperties: false,
  },
} as const;

/**
 * Whether a built-in tile type reads the model's rows as they are (`TileTypeInfo.rows`: explore). Apart from
 * TILE_TYPES so that the page's own script, which asks it for the ファイル出力 menu, leaves the list (its descriptions
 * and option schemas, for the GUI editor and dash.schema.json) out.
 */
export const readsModelRows = (type: unknown): boolean => type === "explore";

export const TILE_TYPES = {
  kpi: {
    label: "数字（KPI）",
    size: { w: 3, h: 2 },
    description: "大きな数字。最初の指標を大きく、残りの指標をその下に出す。比較の指標は良し悪しで色が付く（better: lower の指標は減ると良い）",
    query: true,
    options: {},
  },
  bar: {
    label: "棒グラフ",
    size: { w: 6, h: 4 },
    description: "棒グラフ。横軸は time、なければ最初の軸。2 つ目の軸か 2 つ目以降の指標は色分けの系列。棒をクリックで選択",
    query: true,
    options: {},
  },
  line: {
    label: "折れ線グラフ",
    size: { w: 6, h: 4 },
    description: "折れ線グラフ。軸の決め方は bar と同じ。点をクリックで選択",
    query: true,
    options: {},
  },
  area: {
    label: "面グラフ",
    size: { w: 6, h: 4 },
    description: "積み上げ面グラフ。軸の決め方は bar と同じ。系列は大きい順に積む",
    query: true,
    options: {},
  },
  barlist: {
    label: "ランキング",
    size: { w: 4, h: 4 },
    description: "横棒のランキング。最初の軸を最初の指標で並べる。行をクリックで選択",
    query: true,
    options: {},
  },
  table: {
    label: "表",
    size: { w: 12, h: 5 },
    description:
      "表。すべての列を出す。見出しで並べ替え、行をクリックでその行の軸の値を選択。データセット（query.dataset）の表は、options で列・グループ・合計・検索・行のクリックを決められ、列の見出しのメニューで絞り込める",
    query: true,
    options: {
      columns: {
        type: "array",
        dataset: true,
        input: "json",
        label: "列",
        description:
          '出す列と順（データセットの表）。列の名前か { "field": 列の名前, "label", "format", "width", "align", "pin", "hidden", "filter", "agg", "style", "open" }。書かなければ全部の列を SQL の順に',
        schema: {
          type: "array",
          items: {
            anyOf: [
              { type: "string", description: "列の名前（SQL の結果の列）" },
              {
                type: "object",
                properties: {
                  field: { type: "string", description: "列の名前（SQL の結果の列）" },
                  label: { type: "string", description: "見出し（既定は列の名前）" },
                  format: { type: "string", description: '数の書式（"¥#,##0"、"#,##0"、"0.0%" など）' },
                  width: { type: "number", minimum: 20, description: "幅（px）。書かなければ中身に合わせる" },
                  align: { enum: ["left", "center", "right"], description: "寄せ（既定は数が右、ほかは左）" },
                  pin: { enum: ["left", "right"], description: "左か右に固定（横にスクロールしても動かない）" },
                  hidden: { type: "boolean", description: "最初は隠す（見る人が列の一覧から出せる）" },
                  filter: { type: "boolean", description: "false で列の絞り込みを出さない" },
                  agg: { enum: TABLE_AGGREGATES, description: "グループと合計の行の集計（count は行の数）" },
                  style: {
                    anyOf: [
                      { enum: ["bar", "scale"], description: "bar はデータバー、scale は色の濃さ" },
                      {
                        type: "object",
                        properties: {
                          chips: { type: "object", additionalProperties: { enum: CHIP_TONES }, description: '値ごとの色のチップ（{ "遅れ": "critical" }）' },
                        },
                        required: ["chips"],
                        additionalProperties: false,
                      },
                    ],
                  },
                  open: {
                    type: "object",
                    description: 'セルのクリックで別のダッシュボードを開く（SSRS のドリルスルー）: { "dashboard": "受注明細", "params": { "受注番号": "受注番号" } }',
                    properties: {
                      dashboard: { type: "string", description: "開くダッシュボードの名前（dashboards/<名前>.dash.json）" },
                      params: {
                        type: "object",
                        description: "開くダッシュボードのパラメーター → 値: 行の列の名前、{ \"param\": このダッシュボードのパラメーター }、{ \"value\": 値 }",
                        additionalProperties: {
                          anyOf: [
                            { type: "string", description: "クリックした行の列の名前" },
                            { type: "object", properties: { param: { type: "string" } }, required: ["param"], additionalProperties: false },
                            { type: "object", properties: { value: { type: ["string", "number", "boolean"] } }, required: ["value"], additionalProperties: false },
                          ],
                        },
                      },
                    },
                    required: ["dashboard"],
                    additionalProperties: false,
                  },
                },
                required: ["field"],
                additionalProperties: false,
              },
            ],
          },
        },
      },
      groupBy: {
        type: "array",
        dataset: true,
        input: "json",
        label: "グループ",
        description: '行をまとめる列（順に階層。["地域", "顧客"]）。小計は agg の列（どの列にも agg がなければ数の列の合計）',
        schema: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
      },
      totals: {
        type: "boolean",
        dataset: true,
        label: "合計の行",
        description: "表の下に合計の行（agg の列。どの列にも agg がなければ数の列の合計）。絞り込むと見えている行の合計",
      },
      search: {
        type: "boolean",
        dataset: true,
        label: "検索欄",
        description: '上の検索欄（全部の列から探して絞る）。false で消す。既定は出す（"rows": "server" の表では出さない）',
      },
      click: {
        type: "object",
        dataset: true,
        input: "json",
        label: "行のクリック",
        description: '行をクリックすると、その行の列の値をダッシュボードのパラメーターに入れる: { "params": { "customer": "顧客ID" } }。もう一度クリックで既定値に戻す',
        schema: {
          type: "object",
          properties: {
            params: {
              type: "object",
              additionalProperties: { type: "string" },
              description: "パラメーターの名前 → 入れる列の名前",
            },
          },
          required: ["params"],
          additionalProperties: false,
        },
      },
      rows: {
        type: "string",
        enum: ["client", "server"],
        enumLabels: ["ブラウザで持つ", "サーバーで絞る"],
        dataset: true,
        label: "行の持ち方",
        description:
          "client（既定）は結果を全部ブラウザへ。server はサーバーで絞り込み・並べ替え・合計をして、見えている分だけ読む（数十万行の結果に。データセットに -- key: の行が要る。groupBy は使えない）",
      },
      actions: {
        type: "array",
        dataset: true,
        input: "json",
        label: "行のボタン",
        description:
          '行ごとのボタンで、データベースに書く操作（actions/<名前>.sql）を実行する: [{ "label": "消す", "action": "schedule_delete", "params": { "id": "予定ID" }, "confirm": "消しますか？", "kind": "danger" }]。hidden のパラメーターは列から、ほかは押したときの入力欄で聞く（列の値が最初の値）。使える役割のない人にはボタンを出さない',
        schema: ROW_ACTIONS_SCHEMA,
      },
    },
  },
  schedule: {
    label: "予定表",
    size: { w: 12, h: 6 },
    description:
      "データセット（query.dataset）の行（1 行が 1 つの予定）を、担当者 × 日の表に並べる。‹ 今日 › と 1週・2週・月で日を動かす。狭い画面では日ごとの一覧。予定のクリックで詳しく",
    query: true,
    options: {
      lane: {
        type: "string",
        label: "行にする列",
        description: "行に並べる列（担当者、車、設備など）。行は SQL の ORDER BY の順。予定のない人も出すときは、人の表から LEFT JOIN し、開始を NULL で返す",
      },
      start: { type: "string", label: "開始の列", description: "予定の最初の日の列（日付か日時）。時刻があれば予定の前に出す" },
      end: {
        type: "string",
        label: "終了の列",
        description: "予定の最後の日の列（日付ならその日まで、日時ならその時刻まで）。何日も続く予定は、その日のどのマスにも出る。書かなければ開始の日だけ",
      },
      text: { type: "string", label: "予定に出す列", description: "予定に出す文字の列（行き先、件名）。書かなければ、ほかの options で使っていない最初の列" },
      color: { type: "string", label: "色分けの列", description: "予定を色分けする列（種類）。上に色の見本が出る" },
      colors: {
        type: "object",
        input: "json",
        label: "色",
        description: '値ごとの色: { "訪問": "blue", "休み": "gray" }。書かない値は、まだ使っていない色を出てきた順に',
        schema: { type: "object", additionalProperties: { enum: SCHEDULE_COLORS } },
      },
      details: {
        type: "array",
        input: "json",
        label: "詳しく出す列",
        description: '予定をクリックしたときに出す列（["行き先", "時間", "メモ"]）。書かなければ全部の列',
        schema: { type: "array", items: { type: "string" } },
      },
      period: {
        type: "object",
        input: "json",
        label: "期間のパラメーター",
        description:
          '日をダッシュボードのパラメーター（date）から読み、‹ 今日 › と 1週・2週・月で書きかえる: { "from": "from", "until": "until" }。to は最後の日、until はその次の日（日時の列は 開始 < :until と書ける）。SQL がその日の分だけを読む。書かなければ、読んだ行のうちその日の分を出す',
        schema: {
          type: "object",
          properties: {
            from: { type: "string", description: "最初の日のパラメーター（date）" },
            to: { type: "string", description: "最後の日のパラメーター（date）。until とどちらか一つ" },
            until: { type: "string", description: "最後の日の次の日のパラメーター（date）。to とどちらか一つ" },
          },
          required: ["from"],
          additionalProperties: false,
        },
      },
      view: {
        type: "string",
        enum: SCHEDULE_VIEWS,
        enumLabels: ["1週", "2週", "月"],
        label: "最初の表示",
        description: "開いたときの日の数: week（今日から 7 日）、two-weeks（14 日）、month（今月）。period があるときは、そのパラメーターの既定値の日",
      },
      actions: {
        type: "array",
        dataset: true,
        input: "json",
        label: "予定のボタン",
        description: "開いた予定の下のボタン（直す・消す）。書き方は表の options.actions と同じ（multiple はなし）",
        schema: ROW_ACTIONS_SCHEMA,
      },
      add: {
        type: "object",
        dataset: true,
        input: "json",
        label: "予定を足す",
        description:
          '空いたマス・日・上のボタンから足す操作: { "action": "schedule_add", "params": { "staff": "担当者ID", "starts_at": { "day": "09:00" } } }。列はその行（人）の値、day は選んだ日',
        schema: {
          type: "object",
          properties: {
            label: { type: "string" },
            action: { type: "string" },
            params: { type: "object", additionalProperties: { type: ["string", "object"] } },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
    },
  },
  pivot: {
    label: "クロス集計",
    size: { w: 8, h: 5 },
    description: "クロス集計。1 つの項目を列に、残りの軸を行に、最初の指標をセルに。合計の行と列つき",
    query: true,
    options: {
      columns: { type: "string", label: "列にする項目", input: "field", description: "列にする項目（軸の名前か time の列名）。既定は最後の軸か時間" },
      totals: { type: "boolean", label: "合計の行と列", description: "false で合計の行と列を消す" },
    },
  },
  explore: {
    label: "探索（自由に集計）",
    size: { w: 12, h: 6 },
    description:
      "指標ファイルの model の行（明細）を、見る人が自由に並べて集計する表とグラフ（Perspective）。期間やほかのタイルの選択で絞る。query は metrics・filters・limit（既定は 100,000 行）・period だけ",
    query: true,
    rows: true,
    options: {
      layout: {
        type: "object",
        label: "最初の並べ方",
        input: "json",
        description:
          "開いたときの並べ方（Perspective の設定）。group_by（行にする列）、split_by（列に分ける列）、columns（出す列）、aggregates（列ごとの集計: sum・count・distinct count・avg など）、sort、filter、plugin（Datagrid・Y Bar・Y Line・Heatmap など）",
      },
    },
  },
  select: {
    label: "選択リスト",
    size: { w: 3, h: 5 },
    description: "最初の軸の値の一覧から選ぶ。9 件以上で検索欄が出る",
    query: true,
    options: {
      multiple: { type: "boolean", label: "複数選べる", description: "false で 1 つだけ選ぶ（既定は複数）" },
    },
  },
  form: {
    label: "入力",
    size: { w: 4, h: 5 },
    description:
      "データベースに書く操作（サーバーの actions/<名前>.sql）の入力欄と実行のボタン。query に { \"action\": \"<名前>\" } を書く。欄は -- param: の順（hidden は出さない）。保存すると、ダッシュボードを読み直す。使える役割のない人には出さない",
    query: false,
    options: {
      submit: { type: "string", label: "ボタンの文字", description: "実行のボタンの文字。既定は「保存」" },
      values: {
        type: "object",
        input: "json",
        label: "最初の値",
        description:
          '欄の最初の値: { "kind": "訪問", "customer_id": "$customer" }。"$名前" はダッシュボードのパラメーターの値で、変われば入れ直す。hidden のパラメーターもここから入れる',
        schema: { type: "object", additionalProperties: { type: ["string", "number", "boolean", "null"] } },
      },
      after: {
        type: "string",
        enum: ["clear", "keep"],
        enumLabels: ["最初の値に戻す", "そのまま"],
        label: "保存のあと",
        description: "clear（既定）は欄を最初の値に戻す。keep は入れた値のまま（続けて似た値を入れるとき）",
      },
    },
  },
  "date-range": {
    label: "期間",
    size: { w: 12, h: 1 },
    description: "期間の選択。time の列を持つ指標ファイルのタイルを絞る（query.period が false のタイルは除く）。主な期間はボタン、ほかは「ほかの期間」から。query は書かない",
    query: false,
    options: {
      default: {
        enum: DATE_RANGE_PRESETS,
        enumLabels: DATE_RANGE_LABELS,
        label: "最初の期間",
        description: "最初に選ぶ期間。「最新」「直近」はデータの最終日が基準",
      },
      metrics: { type: "string", label: "指標ファイル", input: "metrics", description: "使う指標ファイル（ダッシュボードの metrics と違うとき）" },
    },
  },
  markdown: {
    label: "文章",
    size: { w: 12, h: 2 },
    description: "文章。**太字**、*斜体*、`コード`、[リンク](URL)、# 見出し、- 箇条書き。query は書かない",
    query: false,
    options: {
      text: { type: "string", label: "本文", input: "text", description: "本文（Markdown）" },
    },
  },
} as const satisfies Record<string, TileTypeInfo>;

export type BuiltinTileType = keyof typeof TILE_TYPES;

export const TILE_TYPE_NAMES = Object.keys(TILE_TYPES) as [BuiltinTileType, ...BuiltinTileType[]];
