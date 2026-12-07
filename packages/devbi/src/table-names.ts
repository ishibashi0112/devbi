/**
 * The names a dataset table's options take (its chips' colors and its aggregates), apart from the rest of table.ts:
 * the tile types' list (tiles.ts) and the page's own script need only these, the table's code (and its row buttons')
 * comes with a table.
 */

/** The colors of a status chip (`style: { chips: … }`), as spreadsheet-grid names them. */
export const CHIP_TONES = ["neutral", "info", "good", "warning", "critical"] as const;
export type ChipTone = (typeof CHIP_TONES)[number];

/** What a group's row and the totals row show in a column. `count` is the number of rows. */
export const TABLE_AGGREGATES = ["sum", "avg", "min", "max", "count"] as const;
export type TableAggregate = (typeof TABLE_AGGREGATES)[number];
