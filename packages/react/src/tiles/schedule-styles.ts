/**
 * The schedule tile's CSS (予定表), put on the page with the tile's own chunk: a page without a schedule does not carry
 * it. The colors (--devbi-blue …, --devbi-saturday, --devbi-sunday) are with the theme in styles.ts.
 */
const css = `
/* The schedule tile (予定表): a lane × day table, or a list of days on a narrow tile. The entries' colors are the
   series colors (--devbi-blue …), each entry tinted with its own and edged with it. */
.devbi-tile-schedule .devbi-tile-body { padding: 8px 10px 10px; overflow: hidden; }
.devbi-sch { position: relative; display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; }
.devbi-sch [data-color="blue"] { --devbi-sch-c: var(--devbi-blue); }
.devbi-sch [data-color="orange"] { --devbi-sch-c: var(--devbi-orange); }
.devbi-sch [data-color="aqua"] { --devbi-sch-c: var(--devbi-aqua); }
.devbi-sch [data-color="yellow"] { --devbi-sch-c: var(--devbi-yellow); }
.devbi-sch [data-color="magenta"] { --devbi-sch-c: var(--devbi-magenta); }
.devbi-sch [data-color="green"] { --devbi-sch-c: var(--devbi-green); }
.devbi-sch [data-color="violet"] { --devbi-sch-c: var(--devbi-violet); }
.devbi-sch [data-color="red"] { --devbi-sch-c: var(--devbi-red); }
.devbi-sch [data-color="gray"] { --devbi-sch-c: var(--devbi-gray); }
.devbi-sch-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.devbi-sch-nav { display: inline-flex; gap: 4px; }
.devbi-sch-nav button, .devbi-sch-detail header button { border: 1px solid var(--devbi-border); background: var(--devbi-card); border-radius: 6px; min-width: 32px; min-height: 30px; padding: 2px 10px; cursor: pointer; font-size: 13px; }
.devbi-sch-nav button:hover, .devbi-sch-detail header button:hover { border-color: var(--devbi-accent); }
.devbi-sch-period { font-size: 14px; font-weight: 600; }
.devbi-sch-who { font: inherit; font-size: 13px; color: var(--devbi-text); background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 6px; padding: 3px 8px; min-height: 30px; max-width: 14em; }
.devbi-sch-legend { display: flex; flex-wrap: wrap; gap: 2px 12px; list-style: none; margin: 0; padding: 0; font-size: 12px; color: var(--devbi-muted); }
.devbi-sch-legend li { display: inline-flex; align-items: center; gap: 5px; }
.devbi-sch-legend li::before { content: ""; width: 10px; height: 10px; border-radius: 3px; background: var(--devbi-sch-c); }
.devbi-sch-note { font-size: 12px; }
.devbi-sch-empty { padding: 16px 4px; }
.devbi-sch-scroll { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--devbi-border); border-radius: 8px; }
.devbi-sch-table { border-collapse: separate; border-spacing: 0; table-layout: fixed; width: max-content; min-width: 100%; font-size: 13px; }
.devbi-sch-table th, .devbi-sch-table td { border-right: 1px solid var(--devbi-border); border-bottom: 1px solid var(--devbi-border); padding: 4px; vertical-align: top; text-align: left; }
.devbi-sch-table thead th { position: sticky; top: 0; z-index: 2; background: var(--devbi-card); font-weight: 600; text-align: center; white-space: nowrap; }
.devbi-sch-table thead th small { font-size: 11px; font-weight: 400; }
.devbi-sch-table tbody th { position: sticky; left: 0; z-index: 1; background: var(--devbi-card); font-weight: 600; width: 8em; max-width: 10em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.devbi-sch-table thead .devbi-sch-corner { left: 0; z-index: 3; text-align: left; color: var(--devbi-muted); font-weight: 400; }
.devbi-sch-table td { width: 132px; min-width: 132px; }
.devbi-sch-table[data-view="two-weeks"] td { width: 92px; min-width: 92px; }
.devbi-sch-table[data-view="month"] td, .devbi-sch-table[data-view="days"] td { width: 76px; min-width: 76px; }
.devbi-sch-table [data-weekday="6"], .devbi-sch-days [data-weekday="6"] > h3 { color: var(--devbi-saturday); }
.devbi-sch-table [data-weekday="0"], .devbi-sch-days [data-weekday="0"] > h3 { color: var(--devbi-sunday); }
.devbi-sch-table td[data-weekday="0"], .devbi-sch-table td[data-weekday="6"] { background: color-mix(in srgb, var(--devbi-muted) 7%, transparent); }
.devbi-sch-table thead th[data-today] { box-shadow: inset 0 -3px 0 var(--devbi-accent); }
.devbi-sch-table td[data-today] { background: color-mix(in srgb, var(--devbi-accent) 7%, transparent); }
.devbi-sch-entry { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 5px; width: 100%; margin: 0 0 3px; padding: 2px 6px; border: 0; border-left: 3px solid var(--devbi-sch-c, var(--devbi-muted)); border-radius: 4px; background: color-mix(in srgb, var(--devbi-sch-c, var(--devbi-muted)) 14%, var(--devbi-card)); color: var(--devbi-text); font-size: 12px; line-height: 1.4; text-align: left; cursor: pointer; }
.devbi-sch-entry:hover { background: color-mix(in srgb, var(--devbi-sch-c, var(--devbi-muted)) 26%, var(--devbi-card)); }
.devbi-sch-entry.devbi-sch-cont { border-left-style: dashed; }
.devbi-sch-time { color: var(--devbi-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.devbi-sch-text { overflow-wrap: anywhere; min-width: 0; }
.devbi-sch-lane { font-weight: 600; }
.devbi-sch-table[data-view="month"] .devbi-sch-entry, .devbi-sch-table[data-view="days"] .devbi-sch-entry { font-size: 11px; padding: 1px 4px; }
.devbi-sch-days { flex: 1; min-height: 0; overflow: auto; list-style: none; margin: 0; padding: 0; }
.devbi-sch-days > li { padding: 8px 0; border-bottom: 1px solid var(--devbi-border); }
.devbi-sch-days > li[data-today] { background: color-mix(in srgb, var(--devbi-accent) 6%, transparent); }
.devbi-sch-days h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 6px; font-size: 14px; }
.devbi-sch-days ul { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; }
.devbi-sch-days .devbi-sch-entry { min-height: 44px; margin: 0; padding: 6px 10px; align-items: center; font-size: 14px; }
.devbi-sch-today { padding: 0 8px; border-radius: 999px; background: var(--devbi-accent); color: #fff; font-size: 11px; font-weight: 600; }
.devbi-sch-none { margin: 0; color: var(--devbi-muted); font-size: 12px; }
.devbi-sch-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.25); }
.devbi-sch-detail { width: min(440px, calc(100% - 24px)); max-height: calc(100% - 48px); overflow: auto; padding: 12px 16px; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-top: 4px solid var(--devbi-sch-c, var(--devbi-accent)); border-radius: 10px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.2); }
.devbi-sch-detail:focus { outline: none; }
/* (on a phone, a sheet from the bottom of the screen) */
.devbi-sch-narrow .devbi-sch-backdrop { align-items: flex-end; }
.devbi-sch-narrow .devbi-sch-detail { width: 100%; max-height: 85%; border-radius: 12px 12px 0 0; }
.devbi-sch-detail header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.devbi-sch-detail header strong { font-size: 15px; overflow-wrap: anywhere; }
.devbi-sch-detail dl { display: grid; gap: 4px; margin: 0; font-size: 13px; }
.devbi-sch-detail dl > div { display: grid; grid-template-columns: minmax(5em, 8em) minmax(0, 1fr); gap: 8px; }
.devbi-sch-detail dt { color: var(--devbi-muted); }
.devbi-sch-detail dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
/* Write-back: ＋ in the toolbar and by each day on a phone; a cell beside its entries adds (a ＋ shows on hover); the
   opened entry's buttons (直す, 消す) under its columns. */
.devbi-sch-add, .devbi-sch-add-day { border: 1px solid var(--devbi-accent); background: var(--devbi-card); color: var(--devbi-accent); border-radius: 6px; min-height: 30px; padding: 2px 10px; cursor: pointer; font-size: 13px; }
.devbi-sch-add:hover, .devbi-sch-add-day:hover { background: var(--devbi-accent-soft); }
/* (beside the day's heading, not in it: the heading says the day alone) */
.devbi-sch-days > li:has(> .devbi-sch-add-day) { position: relative; }
.devbi-sch-days > li:has(> .devbi-sch-add-day) > h3 { min-height: 44px; padding-right: 56px; }
.devbi-sch-add-day { position: absolute; top: 8px; right: 0; min-width: 44px; min-height: 44px; font-size: 18px; line-height: 1; }
.devbi-sch-add-lane { float: right; margin: -2px 0 0 6px; min-width: 24px; min-height: 22px; padding: 0 6px; border: 1px solid var(--devbi-accent); background: var(--devbi-card); color: var(--devbi-accent); border-radius: 4px; cursor: pointer; font-size: 13px; line-height: 1; }
.devbi-sch-add-lane:hover { background: var(--devbi-accent-soft); }
.devbi-sch-table[data-add] td { cursor: copy; position: relative; }
.devbi-sch-table[data-add] td:hover::after { content: "＋"; position: absolute; right: 4px; bottom: 2px; color: var(--devbi-accent); font-size: 12px; pointer-events: none; }
.devbi-sch-table[data-add] td:hover { background: color-mix(in srgb, var(--devbi-accent) 10%, transparent); }
.devbi-sch-table[data-add] .devbi-sch-entry { cursor: pointer; }
.devbi-sch-notes p { margin: 0; font-size: 12px; white-space: pre-line; }
.devbi-sch-detail-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--devbi-border); }
.devbi-sch-detail-actions .devbi-button { min-height: 32px; }
.devbi-sch-narrow .devbi-sch-detail-actions .devbi-button { min-height: 44px; flex: 1; }
/* (a touch screen: as the rest of DevBI's controls, styles.ts; an entry in the lane × day table of a tablet 32px) */
@media (pointer: coarse) {
  .devbi-root .devbi-sch-nav button, .devbi-root .devbi-sch-detail header button, .devbi-root .devbi-sch-who, .devbi-root .devbi-sch-add,
  .devbi-root .devbi-sch-detail-actions .devbi-button { min-height: 44px; }
  .devbi-root .devbi-sch-nav button { min-width: 44px; }
  .devbi-root .devbi-sch-who { font-size: 16px; }
  .devbi-root .devbi-sch-add-lane { min-width: 32px; min-height: 32px; }
  .devbi-root .devbi-sch-table .devbi-sch-entry { min-height: 32px; align-items: center; }
}
.devbi-sch-reading .devbi-sch-scroll, .devbi-sch-reading .devbi-sch-days { opacity: 0.55; }
.devbi-sch-reading-note { font-size: 12px; }
@media print {
  .devbi-root .devbi-sch-nav, .devbi-root .devbi-sch-views, .devbi-root .devbi-sch-who, .devbi-root .devbi-sch-backdrop, .devbi-root .devbi-sch-add, .devbi-root .devbi-sch-add-day, .devbi-root .devbi-sch-add-lane, .devbi-root .devbi-sch-notes { display: none; }
  .devbi-root .devbi-sch-table[data-add] td:hover::after { content: none; }
  .devbi-root .devbi-sch-scroll, .devbi-root .devbi-sch-days { overflow: visible; }
}
`;

let injected = false;

/** Put the schedule's CSS on the page once, right after DevBI's own (so a page's later rules still win). */
export function injectScheduleStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const style = document.createElement("style");
  style.dataset.devbiStyles = "schedule";
  style.textContent = css;
  const main = document.head.querySelector("style[data-devbi-styles='']");
  if (main) main.after(style);
  else document.head.prepend(style);
}
