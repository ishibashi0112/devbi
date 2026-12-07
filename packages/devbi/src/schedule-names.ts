/**
 * The names a schedule tile's options take (its colors and views), apart from the rest of schedule.ts: the tile
 * types' list (tiles.ts) and the page's own script need only these, the schedule's code comes with the schedule.
 */

/** The colors an entry can take (`options.colors`): the eight series colors, then gray for what stays in the back. */
export const SCHEDULE_COLORS = ["blue", "orange", "aqua", "yellow", "magenta", "green", "violet", "red", "gray"] as const;
export type ScheduleColor = (typeof SCHEDULE_COLORS)[number];

/** How many days the tile shows: 7 or 14 days from the first, or a calendar month. */
export const SCHEDULE_VIEWS = ["week", "two-weeks", "month"] as const;
export type ScheduleView = (typeof SCHEDULE_VIEWS)[number];
