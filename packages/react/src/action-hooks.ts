// The hooks for write-back (docs/design/write-back.md 7.5): which actions the viewer may run, and running one from a
// tile of your own. The form tile and the table's row buttons use them too.
import type { ActionInfo, ActionName, ActionParams } from "devbi";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionsList } from "./actions.js";
import { useDevbi } from "./context.js";

export interface ActionsState {
  /** Undefined while api/schema is being read (and when it could not be). */
  list: ActionsList | undefined;
  /** api/schema could not be read. */
  error: Error | null;
}

/** The actions the viewer may run (api/schema). `enabled: false` reads nothing (a tile that has none). */
export function useDevbiActions(enabled = true): ActionsState {
  const ctx = useDevbi();
  const [state, setState] = useState<ActionsState>({ list: undefined, error: null });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    ctx.actions().then(
      (list) => live && setState({ list, error: null }),
      (e: unknown) => live && setState({ list: undefined, error: e instanceof Error ? e : new Error(String(e)) }),
    );
    return () => {
      live = false;
    };
  }, [ctx, enabled]);
  return state;
}

export interface ActionState<P = Record<string, unknown>> {
  /**
   * Run it with these values (by its `-- param:` names, typed after `pnpm gen`): `{ rows }` once it is saved, and the
   * dashboard reads its data again. Throws `ActionError` (also kept in `error`).
   */
  run(params: P): Promise<{ rows?: number }>;
  /** Waiting for the server. */
  running: boolean;
  /** The last run's error (cleared by the next run). */
  error: Error | null;
  /** The action as api/schema lists it (its parameters): undefined while that is read, or when the viewer may not run it. */
  info: ActionInfo | undefined;
  /** Whether the viewer may run it: undefined while api/schema is read. */
  available: boolean | undefined;
}

/**
 * Run `actions/<name>.sql` from a tile of your own (JSX):
 *
 * ```tsx
 * const { run, running, error } = useDevbiAction("visit_result");
 * await run({ id: r.id, version: r.version, result: "受注見込み" }); // → { rows: 1 }; the dashboard reads again
 * ```
 *
 * After `pnpm gen`, the name must be one of `actions/`, and `run` takes its parameters with their types.
 */
export function useDevbiAction<S extends ActionName>(name: S): ActionState<ActionParams<S>> {
  const ctx = useDevbi();
  const { list } = useDevbiActions();
  const [state, setState] = useState<{ running: boolean; error: Error | null }>({ running: false, error: null });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = useCallback(
    async (params: ActionParams<S>) => {
      setState({ running: true, error: null });
      try {
        const done = await ctx.runAction(name, params as Record<string, unknown>);
        if (live.current) setState({ running: false, error: null });
        return done;
      } catch (e) {
        const error = e instanceof Error ? e : new Error(String(e));
        if (live.current) setState({ running: false, error });
        throw error;
      }
    },
    [ctx, name],
  );
  const info = list?.actions.get(name);
  return { run, ...state, info: info && !info.error ? info : undefined, available: list ? !!info && !info.error : undefined };
}
