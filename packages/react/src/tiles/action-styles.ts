/**
 * The CSS of write-back's parts (the input tile, the table's row buttons and the box that asks before an action
 * runs), put on the page with their chunk: a page without them does not carry it.
 */
const css = `
/* The input tile (type: "form") and the box a row's button opens: the parameter bar's inputs, one under another. */
.devbi-tile-form .devbi-tile-body { overflow: auto; padding: 10px 12px 12px; }
.devbi-action-form { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.devbi-action-form .devbi-param { gap: 3px; }
.devbi-action-form .devbi-param input:not([type="checkbox"]), .devbi-action-form .devbi-param select, .devbi-action-form .devbi-param textarea,
.devbi-action-form .devbi-multi-button { width: 100%; max-width: none; }
.devbi-action-form .devbi-param textarea { font: inherit; font-size: 13px; color: var(--devbi-text); background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 6px; padding: 4px 8px; box-sizing: border-box; resize: vertical; min-height: 56px; }
.devbi-action-form .devbi-param textarea:focus-visible { outline: 2px solid var(--devbi-accent); outline-offset: 1px; }
.devbi-action-form .devbi-param textarea[aria-invalid], .devbi-action-form .devbi-param select[aria-invalid] { border-color: var(--devbi-down); }
.devbi-action-form .devbi-param-check { flex-direction: row; align-items: center; gap: 6px; }
.devbi-action-form .devbi-param-check > label { font-size: 13px; color: var(--devbi-text); }
.devbi-action-form .devbi-param-check input { width: 18px; height: 18px; margin: 0; }
.devbi-action-form .devbi-required { color: var(--devbi-down); margin-left: 2px; }
.devbi-action-message { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
.devbi-action-buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.devbi-action-buttons .devbi-button { min-height: 32px; }
.devbi-action-buttons .devbi-button[aria-disabled="true"] { opacity: 0.5; cursor: default; }
.devbi-root .devbi-button.devbi-button-danger { background: var(--devbi-card); border-color: var(--devbi-down); color: var(--devbi-down); }
.devbi-root .devbi-button.devbi-button-danger.devbi-button-primary { background: var(--devbi-down); color: #fff; }
.devbi-action-status { color: var(--devbi-up); font-size: 13px; }
.devbi-action-note { color: var(--devbi-muted); font-size: 12px; margin: 0; }
.devbi-action-form .devbi-error { margin: 0; }

/* The box over the page that asks before a row's action runs (on a phone, a sheet from the bottom). */
.devbi-action-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.25); }
.devbi-action-dialog { width: min(440px, calc(100% - 24px)); max-height: calc(100% - 48px); overflow: auto; padding: 14px 16px; background: var(--devbi-card); border: 1px solid var(--devbi-border); border-radius: 10px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.2); box-sizing: border-box; }
.devbi-action-dialog:focus { outline: none; }
.devbi-action-dialog > h2 { margin: 0 0 10px; font-size: 15px; }
.devbi-root[data-devbi-narrow] .devbi-action-backdrop { align-items: flex-end; }
.devbi-root[data-devbi-narrow] .devbi-action-dialog { width: 100%; max-height: 85%; border-radius: 12px 12px 0 0; }

/* A dataset table's row buttons (options.actions): in a column of their own; those for checked rows above it. */
.devbi-row-actions { display: flex; align-items: center; gap: 4px; height: 100%; }
.devbi-row-actions .devbi-button { padding: 0 8px; font-size: 12px; line-height: 1.5; min-height: 22px; white-space: nowrap; }
.devbi-grid-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0 0 6px; }
.devbi-grid-actions .devbi-hint { font-size: 12px; }
.devbi-grid-wrap.devbi-grid-has-actions { display: flex; flex-direction: column; }
.devbi-grid-wrap.devbi-grid-has-actions > .devbi-grid-actions, .devbi-grid-wrap.devbi-grid-has-actions > .devbi-grid-notes { flex: none; padding-left: 8px; padding-right: 8px; }
.devbi-grid-wrap.devbi-grid-has-actions > .devbi-table-grid { flex: 1; min-height: 0; }
.devbi-grid-notes { display: flex; flex-direction: column; gap: 4px; padding: 0 0 6px; }
.devbi-grid-notes > * { margin: 0; }

/* A touch screen: buttons and checks a finger can press (as styles.ts); the table's rows are 44px high
   (DatasetTable); on a phone, the box's and the input tile's buttons share the width. */
@media (pointer: coarse) {
  .devbi-root .devbi-action-buttons .devbi-button { min-height: 44px; }
  .devbi-root .devbi-row-actions .devbi-button { min-height: 36px; padding: 0 12px; }
  .devbi-root .devbi-action-form .devbi-param-check { min-height: 44px; }
  .devbi-root .devbi-action-form .devbi-param-check input { width: 22px; height: 22px; }
  .devbi-root .devbi-action-form .devbi-param textarea { font-size: 16px; }
  .devbi-root[data-devbi-narrow] .devbi-action-buttons .devbi-button { flex: 1; }
  /* (the status under them, so they keep the width when 保存しました shows; when empty, out of the row) */
  .devbi-root[data-devbi-narrow] .devbi-action-buttons .devbi-action-status { flex-basis: 100%; }
  .devbi-root[data-devbi-narrow] .devbi-action-buttons .devbi-action-status:empty { position: absolute; }
}

@media print {
  .devbi-root .devbi-tile-form, .devbi-root .devbi-row-actions, .devbi-root .devbi-grid-actions, .devbi-root .devbi-grid-notes { display: none; }
  /* the 操作 column: the grid's right pane, when nothing else is pinned there */
  .devbi-root .devbi-grid-buttons-pane .ssg-inner-row > div:has(> div > [data-pane="right"]) { display: none; }
}
`;

let injected = false;

/** Put write-back's CSS on the page once, right after DevBI's own (so a page's later rules still win). */
export function injectActionStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  const style = document.createElement("style");
  style.dataset.devbiStyles = "actions";
  style.textContent = css;
  const main = document.head.querySelector("style[data-devbi-styles='']");
  if (main) main.after(style);
  else document.head.prepend(style);
}
