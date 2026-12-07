/** The light colors (the default; on paper always). */
const LIGHT = `
    --devbi-bg: #f6f7f9;
    --devbi-card: #ffffff;
    --devbi-text: #1d2330;
    --devbi-muted: #667085;
    --devbi-border: #e3e6eb;
    --devbi-accent: #3b6fe0;
    --devbi-accent-soft: rgba(59, 111, 224, 0.14);
    --devbi-up: #12805c;
    --devbi-down: #c4320a;
    --devbi-blue: #257de0;
    --devbi-orange: #f47230;
    --devbi-aqua: #00b894;
    --devbi-yellow: #f2a600;
    --devbi-magenta: #ee7fac;
    --devbi-green: #008a17;
    --devbi-violet: #6a4ce2;
    --devbi-red: #ec4647;
    --devbi-gray: #8a8f98;
    --devbi-saturday: #2f6fd0;
    --devbi-sunday: #d1373a;
`;

/** The dark colors: under the OS's dark mode (unless `data-theme="light"`), or with `data-theme="dark"`. */
const DARK = `
    --devbi-bg: #12151b;
    --devbi-card: #1b1f27;
    --devbi-text: #e6e8ec;
    --devbi-muted: #98a2b3;
    --devbi-border: #2c323d;
    --devbi-accent: #7c9cf5;
    --devbi-accent-soft: rgba(124, 156, 245, 0.18);
    --devbi-up: #4cc38a;
    --devbi-down: #ff8a65;
    --devbi-blue: #338ced;
    --devbi-orange: #e76624;
    --devbi-aqua: #00a888;
    --devbi-yellow: #d28e05;
    --devbi-magenta: #e24d8b;
    --devbi-green: #0aac23;
    --devbi-violet: #9887ef;
    --devbi-red: #eb6263;
    --devbi-gray: #7d8590;
    --devbi-saturday: #79a8f5;
    --devbi-sunday: #ff7b72;
`;

/** DevBI's font, also on the table's popups, which sit outside `.devbi-root`. */
const FONT = `system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif`;

/** Default styles, injected once. Override the custom properties to theme. */
export const css = `
.devbi-root {${LIGHT}  --devbi-radius: 10px;
  background: var(--devbi-bg);
  color: var(--devbi-text);
  font-family: ${FONT};
  font-size: 14px;
  line-height: 1.5;
  color-scheme: light;
  min-height: 100%;
  box-sizing: border-box;
}
@media (prefers-color-scheme: dark) {
  .devbi-root:not([data-theme="light"]) {${DARK}  color-scheme: dark;
  }
}
.devbi-root[data-theme="dark"] {${DARK}  color-scheme: dark;
}
.devbi-root[data-theme="light"] { color-scheme: light; }
/* Inside another app's page (data-devbi-isolate: mountDashboard, devbi-embed.js, <Dashboard isolate>), that page's
   rules for plain elements (h1 { … }, td { … }, ul { … }, button { … }) stay out: these elements start again from the
   browser's defaults (all: revert), and what the page passes down (body { letter-spacing: … }) stops at the root.
   With :where(), only .devbi-root counts, and it comes before DevBI's rules, so those (and the table's) still apply.
   The page's rules with an id, class, attribute or pseudo-class (#main td, tr:nth-child(odd) td, a:link) are more
   specific and can still reach in. Not div, span, svg and img: their attributes (width="…") would be reverted too, and
   pages rarely style bare div and span. Not in DevBI's own app: there the page's CSS is the project's, and rules in an
   @layer (Tailwind's) would be reverted too, as this rule is outside any layer. */
.devbi-root:where([data-devbi-isolate]) {
  font-style: normal;
  font-weight: 400;
  font-variant: normal;
  font-feature-settings: normal;
  letter-spacing: normal;
  word-spacing: normal;
  word-break: normal;
  overflow-wrap: normal;
  line-break: auto;
  text-align: start;
  text-indent: 0;
  text-transform: none;
  text-shadow: none;
  white-space: normal;
  list-style: disc outside none;
}
.devbi-root:where([data-devbi-isolate]) :where(header, footer, nav, main, section, article, aside, figure, figcaption,
  form, fieldset, legend, h1, h2, h3, h4, h5, h6, p, ul, ol, li, dl, dt, dd, table, caption, thead, tbody, tfoot, tr, th,
  td, button, input, select, textarea, label, a, small, strong, b, i, em, code, pre, blockquote, hr) {
  all: revert;
}
.devbi-root *, .devbi-root *::before, .devbi-root *::after { box-sizing: inherit; }
.devbi-root button { font: inherit; color: inherit; }
.devbi-dashboard { padding: 16px 20px 32px; max-width: 1600px; margin: 0 auto; }
.devbi-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; margin-bottom: 12px; }
.devbi-head h1 { font-size: 20px; margin: 0; font-weight: 650; }
.devbi-head p { margin: 0; color: var(--devbi-muted); }
.devbi-head .devbi-snapshot { font-size: 12px; }
.devbi-filters { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-height: 28px; margin-bottom: 12px; }
.devbi-filters .devbi-chip { display: inline-flex; gap: 6px; align-items: center; border: 1px solid var(--devbi-border); background: var(--devbi-card); border-radius: 999px; padding: 2px 4px 2px 10px; font-size: 13px; }
.devbi-chip button { border: 0; background: none; cursor: pointer; color: var(--devbi-muted); padding: 0 6px; border-radius: 999px; }
.devbi-chip button:hover { background: var(--devbi-accent-soft); color: var(--devbi-text); }
.devbi-filters .devbi-clear-all { border: 0; background: none; color: var(--devbi-accent); cursor: pointer; padding: 2px 6px; }
.devbi-hint { color: var(--devbi-muted); font-size: 13px; }
.devbi-grid { display: grid; grid-template-columns: repeat(var(--devbi-columns, 12), minmax(0, 1fr)); grid-auto-rows: var(--devbi-row, 80px); gap: 12px; }
.devbi-tile { background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: var(--devbi-radius); display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; overflow: hidden; }
.devbi-tile.devbi-loading::after { content: ""; position: absolute; left: 0; top: 0; height: 2px; width: 40%; background: var(--devbi-accent); animation: devbi-load 1s ease-in-out infinite; }
@keyframes devbi-load { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
@media (prefers-reduced-motion: reduce) { .devbi-tile.devbi-loading::after { animation: none; width: 100%; opacity: 0.4; } }
.devbi-tile-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px 0; }
.devbi-tile-note { margin-left: auto; color: var(--devbi-muted); font-size: 11px; white-space: nowrap; }
.devbi-tile-title h2 { font-size: 13px; font-weight: 600; margin: 0; color: var(--devbi-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.devbi-clear { border: 0; background: none; color: var(--devbi-accent); cursor: pointer; font-size: 12px; padding: 0 4px; }
.devbi-tile-body { flex: 1; min-height: 0; padding: 8px 14px 12px; overflow: auto; }
.devbi-tile-markdown .devbi-tile-body, .devbi-tile-date-range .devbi-tile-body { overflow: auto; }
.devbi-empty { color: var(--devbi-muted); font-size: 13px; }
.devbi-error { color: var(--devbi-down); font-size: 13px; white-space: pre-wrap; }
.devbi-kpi { display: flex; flex-direction: column; justify-content: center; height: 100%; }
.devbi-kpi-label { color: var(--devbi-muted); font-size: 12px; }
.devbi-tile-title + .devbi-tile-body .devbi-kpi-label { display: none; }
.devbi-kpi-value { font-size: clamp(22px, 3.2vw, 34px); font-weight: 650; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; line-height: 1.2; }
.devbi-kpi-sub { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 6px 0 0; font-size: 13px; }
.devbi-kpi-sub div { display: flex; gap: 6px; }
.devbi-kpi-sub dt { color: var(--devbi-muted); }
.devbi-kpi-sub dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.devbi-up { color: var(--devbi-up); }
.devbi-down { color: var(--devbi-down); }
.devbi-chart { width: 100%; height: 100%; }
/* Plot draws tooltips on --plot-background (white by default); follow the tile color so dark mode works. */
.devbi-chart svg, .devbi-chart figure { --plot-background: var(--devbi-card); }
.devbi-chart svg { display: block; cursor: pointer; }
.devbi-chart figure { margin: 0; }
.devbi-barlist { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.devbi-barlist button { position: relative; display: flex; justify-content: space-between; gap: 12px; width: 100%; border: 0; background: none; text-align: left; padding: 5px 8px; border-radius: 6px; cursor: pointer; overflow: hidden; }
.devbi-barlist .devbi-bar { position: absolute; inset: 0 auto 0 0; background: var(--devbi-accent-soft); border-radius: 6px; z-index: 0; }
.devbi-barlist button > span:not(.devbi-bar) { position: relative; z-index: 1; }
.devbi-barlist-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.devbi-barlist-value { font-variant-numeric: tabular-nums; white-space: nowrap; }
.devbi-barlist-value small { color: var(--devbi-muted); margin-left: 6px; }
.devbi-barlist button:hover .devbi-bar { background: rgba(59, 111, 224, 0.24); }
.devbi-barlist button.devbi-selected { outline: 2px solid var(--devbi-accent); outline-offset: -2px; }
.devbi-dimmed { opacity: 0.45; }
.devbi-table-wrap { overflow: auto; height: 100%; }
.devbi-table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
.devbi-table th, .devbi-table td { padding: 6px 8px; border-bottom: 1px solid var(--devbi-border); text-align: left; white-space: nowrap; }
.devbi-table thead th { position: sticky; top: 0; background: var(--devbi-card); z-index: 1; font-weight: 600; }
.devbi-table th button { border: 0; background: none; padding: 0; cursor: pointer; font-weight: 600; text-align: inherit; }
.devbi-table .devbi-num { text-align: right; }
.devbi-table tbody tr { cursor: pointer; }
.devbi-table tbody tr:hover { background: var(--devbi-accent-soft); }
.devbi-table tr.devbi-selected { background: var(--devbi-accent-soft); }
.devbi-tile-table .devbi-tile-body { padding: 4px 0 0; overflow: hidden; }
.devbi-grid-wrap { height: 100%; }
/* A server-side table: the server's reason above the grid when a block or the totals could not be read. */
.devbi-grid-server { display: flex; flex-direction: column; }
.devbi-grid-server > .devbi-table-grid { flex: 1; min-height: 0; }
.devbi-grid-message { padding: 2px 8px 4px; }
.devbi-root .devbi-table-grid {
  --ssg-cell-bg: var(--devbi-card); --ssg-header-bg: var(--devbi-card); --ssg-readonly-bg: var(--devbi-card);
  --ssg-cell-text: var(--devbi-text); --ssg-readonly-text: var(--devbi-text); --ssg-header-text: var(--devbi-muted);
  --ssg-accent: var(--devbi-accent); --ssg-line: var(--devbi-border); --ssg-line-strong: var(--devbi-border); --ssg-divider: var(--devbi-border);
  /* The column menu (⋮) sits at the end of the page, outside .devbi-root; the grid copies these to it when it opens. */
  --ssg-panel-bg: var(--devbi-card); --ssg-panel-border: var(--devbi-border); --ssg-panel-separator: var(--devbi-border);
  --ssg-panel-text-strong: var(--devbi-text); --ssg-panel-text: var(--devbi-text); --ssg-panel-text-sub: var(--devbi-muted); --ssg-panel-text-muted: var(--devbi-muted);
  --ssg-panel-hover-bg: var(--devbi-accent-soft); --ssg-panel-accent: var(--devbi-accent); --ssg-panel-accent-text: var(--devbi-accent);
  --ssg-panel-accent-bg: var(--devbi-accent-soft);
  border: 0; border-radius: 0; box-shadow: none;
}
.devbi-grid-popup { font-family: ${FONT}; }
/* A row click selects (the metrics files' table) or puts values in the parameters (a dataset table with options.click). */
.devbi-table-grid:not(.devbi-dataset-grid) .ssg-body-cell, .devbi-grid-clickable .ssg-body-cell { cursor: pointer; }
.devbi-table-grid .devbi-dimmed { opacity: 1; }
.devbi-table-grid .ssg-body-cell.devbi-dimmed { opacity: 0.45; }
.devbi-table-grid .ssg-body-cell.devbi-selected { background: var(--devbi-accent-soft); }
/* A cell that opens another dashboard (a column's open: SSRS's drill-through). */
.devbi-table-grid .ssg-body-cell.devbi-link { color: var(--devbi-accent); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.devbi-pivot tbody th { font-weight: 500; }
.devbi-pivot tbody td { cursor: pointer; }
.devbi-pivot .devbi-total, .devbi-pivot tfoot th { font-weight: 650; }
.devbi-pivot tfoot td, .devbi-pivot tfoot th { position: sticky; bottom: 0; background: var(--devbi-card); }
.devbi-explore { display: flex; flex-direction: column; gap: 4px; height: 100%; }
.devbi-explore-note { margin: 0; color: var(--devbi-muted); font-size: 12px; }
.devbi-explore-viewer { position: relative; flex: 1; min-height: 0; }
.devbi-explore-viewer perspective-viewer { position: absolute; inset: 0; border-radius: 6px; overflow: hidden; }
/* Printed in its place (Perspective draws in a shadow DOM a copy cannot show): the view as a table. */
.devbi-explore-print { height: 100%; overflow: hidden; }
.devbi-explore-print table { border-collapse: collapse; font-size: 12px; width: 100%; }
.devbi-explore-print :is(th, td) { padding: 3px 6px; border-bottom: 1px solid var(--devbi-border); text-align: left; white-space: nowrap; }
.devbi-explore-print thead th { color: var(--devbi-muted); font-weight: 600; }
.devbi-explore-print .devbi-num { text-align: right; font-variant-numeric: tabular-nums; }
/* Perspective's Japanese labels (intl/ja.css), where its machine translation reads wrong. More specific than its rule. */
html perspective-viewer, html perspective-dropdown {
  --group-by-label--content: "行"; --split-by-label--content: "列"; --sort-label--content: "並べ替え"; --filter-label--content: "絞り込み";
  --transpose-button--content: "入れ替え"; --config-button-icon--content: "設定"; --plugin-name-datagrid--content: "表";
  --plugin-name-x-bar--content: "横棒"; --plugin-name-y-bar--content: "縦棒"; --plugin-name-y-line--content: "折れ線";
  --plugin-name-x-y-line--content: "X/Y 折れ線"; --plugin-name-x-y-scatter--content: "散布図"; --plugin-name-y-scatter--content: "点";
  --plugin-name-y-area--content: "面"; --plugin-name-ohlc--content: "OHLC"; --column-selector-column-columns--content: "値";
  --add-expression-button--content: "式の列を足す"; --aggregate-depth-label--content: "集計の深さ"; --no-results--content: "使えない列";
  --export-button--content: "書き出し"; --reset-button--content: "元に戻す"; --format-label--content: "書式"; --series-label--content: "系列";
  --weekday-label--content: "曜日"; --hour-label--content: "時"; --second-label--content: "秒"; --sign-display-label--content: "符号";
  --untitled--content: "";
}
.devbi-daterange { display: grid; gap: 8px; }
.devbi-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.devbi-chips button { border: 1px solid var(--devbi-border); background: none; border-radius: 999px; padding: 3px 12px; cursor: pointer; font-size: 13px; }
.devbi-chips button[aria-pressed="true"] { background: var(--devbi-accent); border-color: var(--devbi-accent); color: #fff; }
.devbi-chips select { border: 1px solid var(--devbi-border); background: none; color: inherit; border-radius: 999px; padding: 3px 8px; cursor: pointer; font: inherit; font-size: 13px; }
.devbi-chips select[data-active="true"] { background: var(--devbi-accent); border-color: var(--devbi-accent); color: #fff; }
.devbi-chips option { background: var(--devbi-card); color: var(--devbi-text); }
.devbi-daterange-inputs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.devbi-root input[type="date"], .devbi-root input[type="search"] { font: inherit; color: inherit; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 6px; padding: 3px 8px; }
.devbi-select { display: flex; flex-direction: column; gap: 6px; height: 100%; }
.devbi-select-head { display: flex; gap: 6px; }
.devbi-select-head input { flex: 1; min-width: 0; }
.devbi-select-head button { border: 1px solid var(--devbi-border); background: none; border-radius: 6px; padding: 2px 10px; cursor: pointer; }
.devbi-select-head button:disabled { opacity: 0.5; cursor: default; }
.devbi-select ul { list-style: none; padding: 0; margin: 0; overflow: auto; }
.devbi-select label { display: flex; gap: 8px; align-items: center; padding: 3px 2px; cursor: pointer; }
.devbi-select label span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.devbi-select small { color: var(--devbi-muted); font-variant-numeric: tabular-nums; }
.devbi-markdown { font-size: 14px; }
.devbi-markdown > :first-child { margin-top: 0; }
.devbi-markdown h2 { font-size: 18px; } .devbi-markdown h3 { font-size: 15px; } .devbi-markdown h4 { font-size: 14px; }
.devbi-markdown code { background: var(--devbi-accent-soft); padding: 0 4px; border-radius: 4px; }
.devbi-markdown a { color: var(--devbi-accent); }
.devbi-actions { margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px; }
.devbi-button { border: 1px solid var(--devbi-border); background: var(--devbi-card); border-radius: 6px; padding: 4px 12px; cursor: pointer; font-size: 13px; line-height: 1.6; }
.devbi-button:hover { border-color: var(--devbi-accent); }
.devbi-button:disabled { opacity: 0.5; cursor: default; }
.devbi-button.devbi-button-primary { background: var(--devbi-accent); border-color: var(--devbi-accent); color: #fff; }
.devbi-button:focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: 2px; }
/* The ファイル出力 menu: under its button, at its right edge (the heading's right). */
.devbi-export { position: relative; }
.devbi-caret { margin-left: 4px; color: var(--devbi-muted); font-size: 11px; }
.devbi-menu { position: absolute; z-index: 30; top: calc(100% + 4px); right: 0; width: max-content; min-width: 280px; max-width: min(360px, calc(100vw - 32px)); max-height: min(70vh, 520px); overflow: auto; background: var(--devbi-card); color: var(--devbi-text); border: 1px solid var(--devbi-border); border-radius: 8px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.16); padding: 4px; box-sizing: border-box; }
.devbi-menu [role="menuitem"] { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; box-sizing: border-box; text-align: left; border: 0; background: none; color: inherit; font: inherit; font-size: 13px; line-height: 1.5; padding: 6px 10px; border-radius: 6px; cursor: pointer; }
.devbi-menu:focus { outline: none; }
.devbi-menu [role="menuitem"]:focus { outline: none; }
.devbi-menu [role="menuitem"]:hover:not(:disabled), .devbi-menu [role="menuitem"]:focus-visible { background: var(--devbi-accent-soft); }
.devbi-menu [role="menuitem"]:focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: -2px; }
.devbi-menu [role="menuitem"]:disabled { cursor: default; color: var(--devbi-muted); }
.devbi-menu [role="menuitem"] small, .devbi-menu-hint { color: var(--devbi-muted); font-size: 12px; }
.devbi-menu-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.devbi-menu-heading { font-size: 13px; font-weight: 600; padding: 6px 10px 0; }
.devbi-menu-hint { display: block; padding: 0 10px 4px; }
.devbi-menu .devbi-menu-tile { padding-left: 20px; }
.devbi-menu [role="separator"] { height: 1px; background: var(--devbi-border); margin: 4px 6px; }
/* The parameters (SSRS's toolbar): under the heading, a row of labelled inputs. */
.devbi-params { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px 16px; margin-bottom: 12px; padding: 10px 12px; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: var(--devbi-radius); }
.devbi-param { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.devbi-param > label { font-size: 12px; color: var(--devbi-muted); }
.devbi-param input, .devbi-param select, .devbi-multi-button { font: inherit; font-size: 13px; color: var(--devbi-text); background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 6px; padding: 3px 8px; min-height: 30px; box-sizing: border-box; max-width: 100%; }
.devbi-param input[type="text"] { width: 12em; }
.devbi-param input:focus-visible, .devbi-param select:focus-visible, .devbi-multi-button:focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: 1px; }
.devbi-param input[aria-invalid] { border-color: var(--devbi-down); }
.devbi-param-bad { color: var(--devbi-down); font-size: 12px; }
.devbi-params-problems { flex-basis: 100%; margin: 0; }
.devbi-multi { position: relative; }
.devbi-multi-button { cursor: pointer; text-align: left; min-width: 10em; max-width: 22em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.devbi-multi-button::after { content: " ▾"; color: var(--devbi-muted); }
.devbi-multi-list { position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; min-width: 100%; max-width: min(28em, 90vw); max-height: 320px; overflow: auto; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 8px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.16); padding: 6px; }
.devbi-multi-list label { display: flex; gap: 8px; align-items: center; padding: 3px 4px; cursor: pointer; white-space: nowrap; font-size: 13px; border-radius: 4px; }
.devbi-multi-list label:hover { background: var(--devbi-accent-soft); }
.devbi-multi-tools { display: flex; gap: 8px; padding: 2px 2px 6px; border-bottom: 1px solid var(--devbi-border); margin-bottom: 4px; }
.devbi-multi-tools button { border: 0; background: none; color: var(--devbi-accent); cursor: pointer; font-size: 12px; padding: 0 2px; }
.devbi-tile-needs { padding: 8px 0; }
.devbi-index { padding: 24px 20px; max-width: 900px; margin: 0 auto; }
.devbi-index h1 { font-size: 20px; }
.devbi-index ul { list-style: none; padding: 0; display: grid; gap: 8px; }
.devbi-index a { display: block; padding: 12px 16px; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: var(--devbi-radius); color: inherit; text-decoration: none; }
.devbi-index a:hover { border-color: var(--devbi-accent); }
.devbi-index small { display: block; color: var(--devbi-muted); }
.devbi-back { color: var(--devbi-accent); text-decoration: none; font-size: 13px; }
.devbi-root :focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: 2px; }
/* Narrow: by the dashboard's own width (data-devbi-narrow, set by <Dashboard>), so a dashboard in a narrow part of
   another app's page is laid out in one column too. Not a container query: that would make a dashboard in a table
   cell or inline-block of the page 0 wide. */
.devbi-root[data-devbi-narrow] .devbi-dashboard { padding: 12px 16px 24px; }
.devbi-root[data-devbi-narrow] .devbi-grid { grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto; }
.devbi-root[data-devbi-narrow] .devbi-params { flex-direction: column; align-items: stretch; }
.devbi-root[data-devbi-narrow] .devbi-param input, .devbi-root[data-devbi-narrow] .devbi-param select, .devbi-root[data-devbi-narrow] .devbi-multi-button { width: 100%; max-width: none; }
.devbi-root[data-devbi-narrow] .devbi-grid > .devbi-tile { grid-column: 1 / -1 !important; grid-row: auto !important; height: var(--devbi-mobile-h, 240px); }
.devbi-actions > .devbi-error { align-self: center; }
.devbi-dev-user { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--devbi-muted); }
.devbi-dev-user select { font: inherit; color: var(--devbi-text); background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 6px; padding: 3px 8px; min-height: 30px; max-width: 20em; }
.devbi-dev-user select:focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: 1px; }
/* A touch screen (a phone, a tablet; a PC with a mouse keeps the sizes above, even when narrow): what a finger presses
   is at least 44px high (Apple's guideline, WCAG 2.5.5) and a list's row 40px; a field's text is 16px (iOS Safari
   zooms the page into a field with smaller text when it gets the focus, and does not zoom back). */
@media (pointer: coarse) {
  .devbi-root .devbi-button, .devbi-root .devbi-param input:not([type="checkbox"]), .devbi-root .devbi-param select,
  .devbi-root .devbi-multi-button, .devbi-root .devbi-dev-user select, .devbi-root .devbi-chips button, .devbi-root .devbi-chips select,
  .devbi-root input[type="date"], .devbi-root input[type="search"], .devbi-root .devbi-select-head button,
  .devbi-root .devbi-menu [role="menuitem"], .devbi-root .devbi-filters, .devbi-root .devbi-filters .devbi-chip,
  .devbi-root .devbi-filters .devbi-clear-all { min-height: 44px; }
  .devbi-root .devbi-menu [role="menuitem"] { justify-content: center; }
  .devbi-root .devbi-back { display: inline-flex; align-items: center; min-height: 44px; }
  .devbi-root .devbi-chip button { align-self: stretch; min-width: 40px; }
  .devbi-root .devbi-chips button { min-width: 44px; }
  .devbi-root .devbi-barlist button, .devbi-root .devbi-select label, .devbi-root .devbi-multi-list label { min-height: 40px; align-items: center; }
  .devbi-root .devbi-multi-tools button { min-height: 32px; }
  /* (a tile's 解除 and the period tile's chips: a larger area to press, not a larger button, so that the tile's
     title does not grow when 解除 shows and the period tile, often h: 1, keeps its height on a tablet) */
  .devbi-root .devbi-clear, .devbi-root .devbi-daterange .devbi-chips button { position: relative; }
  .devbi-root .devbi-clear::after, .devbi-root .devbi-daterange .devbi-chips button::after { content: ""; position: absolute; inset: -6px -3px; }
  .devbi-root .devbi-clear::after { inset: -12px -6px; }
  .devbi-root:not([data-devbi-narrow]) .devbi-daterange :is(.devbi-chips button, .devbi-chips select, input[type="date"]) { min-height: 0; }
  .devbi-root input:not([type="checkbox"], [type="radio"], [type="range"]), .devbi-root select, .devbi-root textarea { font-size: 16px; }
}
/* (on a phone, the period tile grows with its chips and dates: nothing of it is hidden in a scroll of its own) */
.devbi-root[data-devbi-narrow] .devbi-grid > .devbi-tile.devbi-tile-date-range { height: auto; }
.devbi-index-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.devbi-printed { display: none; }
/* On paper (ファイル出力 → 印刷・PDF's copy of the dashboard, or the browser's own print of the page): light colors on white,
   with the bars' and chips' colors kept, no buttons, and a tile kept on one page. Light colors only where the dark ones
   would apply (the same selectors, after them), so a project's own colors (.devbi-root { --devbi-accent: … }) stay. */
@media print {
  .devbi-root {
    --devbi-bg: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .devbi-root[data-theme="dark"] {${LIGHT}  --devbi-bg: #ffffff;
    color-scheme: light;
  }
}
@media print and (prefers-color-scheme: dark) {
  .devbi-root:not([data-theme="light"]) {${LIGHT}  --devbi-bg: #ffffff;
    color-scheme: light;
  }
}
@media print {
  .devbi-root .devbi-actions, .devbi-root .devbi-back, .devbi-root .devbi-chip button, .devbi-root .devbi-clear-all,
  .devbi-root .devbi-clear, .devbi-root .devbi-filters .devbi-hint { display: none; }
  .devbi-root .devbi-filters:not(:has(.devbi-chip)) { display: none; }
  .devbi-root .devbi-params > button { display: none; }
  .devbi-root .devbi-params { border: 0; padding: 0; }
  .devbi-root .devbi-printed { display: block; margin: 0; color: var(--devbi-muted); font-size: 12px; }
  .devbi-tile { break-inside: avoid; }
  .devbi-tile.devbi-loading::after { display: none; }
}
`;

let injected = false;

export function injectStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const style = document.createElement("style");
  // Not data-devbi: that marks the elements a dashboard is shown in (embed).
  style.dataset.devbiStyles = "";
  style.textContent = css;
  document.head.prepend(style);
}
