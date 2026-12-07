// The inputs of an action (actions/<name>.sql) and its button: the input tile's body, and the box a table's row
// button opens (docs/design/write-back.md 7.1, 7.2). The parameter bar's parts, one under another; the values are read
// when the button is pressed, then the action runs and the dashboard reads its data again.
import {
  fromText,
  paramText,
  resolveDefault,
  splitList,
  type ActionInfo,
  type ActionParameterInfo,
  type DashboardParam,
  type DatasetParameter,
  type ParamScalar,
  type ParamValue,
} from "devbi";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ActionError, actionErrorText } from "../actions.js";
import { useDevbi, useParamsVersion } from "../context.js";
import { hintOf, MultiField, SelectField } from "../ParamBar.js";
import { choicesFrom, type ChoicesState } from "../param-store.js";
import { injectActionStyles } from "./action-styles.js";

injectActionStyles();

type Value = ParamValue | undefined;
type One = Exclude<ParamScalar, null>;

/** How a parameter is asked: from its choices, a check box, はい / いいえ, a line of text, or several lines. */
type Kind = "select" | "multi" | "check" | "yesno" | "text" | "area";

function kindOf(p: ActionParameterInfo): Kind {
  if (p.values) return p.multiple ? "multi" : "select";
  if (p.type === "boolean" && !p.multiple) return p.optional ? "yesno" : "check";
  // A long text (a note): several lines.
  if (p.type === "text" && !p.multiple && p.max !== undefined && Number(p.max) > 100) return "area";
  return "text";
}

const typed = (k: Kind) => k === "text" || k === "area";

/** An action's parameter as the parameter bar's parts take one. */
export function inputOf(p: ActionParameterInfo | DatasetParameter): DashboardParam {
  return {
    name: p.name,
    ...(p.type ? { type: p.type } : {}),
    multiple: !!p.multiple,
    label: p.label ?? p.name,
    ...(p.default !== undefined ? { default: p.default } : {}),
    ...(p.values !== undefined ? { values: p.values } : {}),
    optional: !!p.optional,
    hidden: !!p.hidden,
  };
}

/** What a text box shows for a value. */
function textOf(v: Value): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map(paramText).join(", ");
  return paramText(v);
}

/** A value as the parameter's type (a text from options.values for a number…); as it is when it does not read. */
export function asParam(p: { type?: DashboardParam["type"]; multiple?: boolean }, v: unknown): Value {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const one = (x: unknown): One | undefined =>
    typeof x === "string" && p.type !== "text" && p.type !== undefined ? (fromText(p, x) ?? x) : typeof x === "string" || typeof x === "number" || typeof x === "boolean" ? x : undefined;
  if (Array.isArray(v)) {
    const list = v.map(one).filter((x): x is One => x !== undefined);
    return p.multiple ? list : list[0];
  }
  const x = one(v);
  if (x === undefined) return undefined;
  return p.multiple ? [x] : x;
}

/** The first value of an input: the one given, else the parameter's default (`today`…), else empty. */
export function firstValue(p: ActionParameterInfo, given: Value, now = new Date()): Value {
  if (given !== undefined) return given;
  return resolveDefault(inputOf(p), { now });
}

/** What an input holds: its text (typed inputs), or its value (choices, check boxes). */
type Entry = string | Value;

function entryOf(p: ActionParameterInfo, v: Value): Entry {
  const k = kindOf(p);
  if (typed(k)) return textOf(v);
  if (k === "check") return v === true;
  return v;
}

/** An input's value, or why it does not fit (empty: null when optional, else undefined). */
function valueOf(p: ActionParameterInfo, e: Entry): { value: Value } | { bad: string } {
  const k = kindOf(p);
  const param = inputOf(p);
  if (!typed(k)) {
    if (Array.isArray(e) && !e.length) return { value: undefined };
    return { value: e === undefined && p.optional && !p.multiple ? null : (e as Value) };
  }
  const text = typeof e === "string" ? e : "";
  if (p.multiple) {
    const list = splitList(text).map((t) => fromText(param, t));
    if (list.some((v) => v === undefined)) return { bad: hintOf(param) || "値を , で区切って入れてください" };
    return { value: list.length ? (list as One[]) : undefined };
  }
  if (text.trim() === "") return { value: p.optional ? null : undefined };
  const v = fromText(param, text);
  if (v === undefined) return { bad: hintOf(param) || "値を確かめてください" };
  if (p.type === "text" && p.max !== undefined && text.length > Number(p.max)) return { bad: `${Number(p.max).toLocaleString("ja-JP")} 文字までです（今 ${text.length.toLocaleString("ja-JP")} 文字）` };
  return { value: v };
}

/**
 * The choices of a parameter with `values=` (its dataset's first column, the second as the label), read with the
 * values its dataset's parameters take: the form's inputs of the same name, else the dashboard's, else their defaults.
 */
function useChoices(p: ActionParameterInfo, lookup: (name: string) => Value): ChoicesState | undefined {
  const ctx = useDevbi();
  const ds = p.values;
  const info = ds !== undefined && Object.hasOwn(ctx.project.datasets, ds) ? ctx.project.datasets[ds] : undefined;
  let request: { params: Record<string, ParamValue> } | { missing: string[] } | { error: string } | undefined;
  if (ds !== undefined && !info) request = { error: `候補のデータセット api/${ds}.sql がありません` };
  else if (info) {
    const params: Record<string, ParamValue> = {};
    const missing: string[] = [];
    for (const dp of info.parameters) {
      let v = lookup(dp.name);
      if (v === undefined || (Array.isArray(v) && !v.length)) v = resolveDefault(inputOf(dp), { now: new Date() });
      if (v === undefined || (Array.isArray(v) && !v.length) || (v === null && !dp.optional)) missing.push(dp.label ?? dp.name);
      else params[dp.name] = v;
    }
    request = missing.length ? { missing } : { params };
  }
  const key = JSON.stringify([ds, request, ctx.params.refreshes]);
  const [state, setState] = useState<ChoicesState | undefined>(undefined);
  useEffect(() => {
    if (!ds || !request) return setState(undefined);
    if ("error" in request) return setState({ loading: false, items: [], truncated: false, error: new Error(request.error) });
    if ("missing" in request) return setState({ loading: false, items: [], truncated: false, error: new Error(`先に${request.missing.join("、")}を入れてください`) });
    let live = true;
    setState((s) => ({ loading: true, items: s?.items ?? [], truncated: false, error: null }));
    ctx.readDataset(ds, request.params).then(
      (result) => live && setState({ loading: false, ...choicesFrom(result, inputOf(p)), error: null }),
      (e: unknown) => live && setState({ loading: false, items: [], truncated: false, error: e instanceof Error ? e : new Error(String(e)) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ctx]);
  return state;
}

function Field({
  p,
  entry,
  bad,
  lookup,
  onChange,
}: {
  p: ActionParameterInfo;
  entry: Entry;
  bad: string | undefined;
  lookup: (name: string) => Value;
  onChange: (e: Entry) => void;
}) {
  const id = useId();
  const kind = kindOf(p);
  const param = inputOf(p);
  const choices = useChoices(p, lookup);
  const required = !p.optional && kind !== "check";
  const label = (
    <label htmlFor={id}>
      {param.label}
      {required && (
        <span className="devbi-required" aria-hidden="true">
          *
        </span>
      )}
    </label>
  );
  let control: ReactNode;
  if (kind === "multi") control = <MultiField id={id} param={param} value={entry as Value} state={choices} onCommit={onChange} />;
  else if (kind === "select")
    control = <SelectField id={id} param={param} value={entry as Value} items={choices?.items ?? []} loading={!!choices?.loading} onCommit={onChange} />;
  else if (kind === "yesno")
    control = (
      <SelectField
        id={id}
        param={param}
        value={entry as Value}
        items={[
          { value: true, label: "はい" },
          { value: false, label: "いいえ" },
        ]}
        loading={false}
        onCommit={onChange}
      />
    );
  else if (kind === "check")
    return (
      <div className="devbi-param devbi-param-check" data-param={p.name}>
        <input id={id} type="checkbox" checked={entry === true} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </div>
    );
  else {
    const text = typeof entry === "string" ? entry : "";
    const max = p.type === "text" && p.max !== undefined ? Number(p.max) : undefined;
    const common = {
      id,
      value: text,
      "aria-invalid": bad ? true : undefined,
      "aria-required": required || undefined,
      onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    };
    control =
      kind === "area" ? (
        <textarea {...common} rows={3} maxLength={max} />
      ) : (
        <input
          {...common}
          type={p.multiple ? "text" : p.type === "date" ? "date" : p.type === "datetime" ? "datetime-local" : "text"}
          step={p.type === "datetime" ? 60 : undefined}
          maxLength={max}
          inputMode={p.type === "integer" ? "numeric" : p.type === "number" ? "decimal" : undefined}
          placeholder={p.multiple ? "値を , で区切って" : undefined}
        />
      );
  }
  return (
    <div className="devbi-param" data-param={p.name}>
      {label}
      {control}
      {bad && <span className="devbi-param-bad">{bad}</span>}
      {choices?.error && <span className="devbi-param-bad">候補を読めません: {choices.error.message}</span>}
    </div>
  );
}

export interface ActionFormProps {
  action: ActionInfo;
  /** The parameters with an input, in the order of the file. */
  inputs: ActionParameterInfo[];
  /** The inputs' first values, by parameter name (ones not given: the default). Another value later sets it again. */
  initial: Record<string, Value>;
  /** Sent as they are, without an input (hidden parameters: a row's columns, the form's values). */
  fixed: Record<string, unknown>;
  submit: string;
  kind?: "primary" | "danger";
  /** Said above the inputs (a button's `confirm`). */
  message?: string;
  /** After a save: back to the first values, or as entered. */
  after: "clear" | "keep";
  /** Saved: `{ rows }` (the dashboard is reading again). */
  onDone?: (done: { rows?: number }) => void;
  /**
   * Changed by someone else first (409; the dashboard is reading again): its message. Without it the form says it;
   * a row's box closes (what it would send is the old row's).
   */
  onStale?: (message: string) => void;
  /** キャンセル (a box over the page); none in a tile. */
  onCancel?: () => void;
  /** The running state, for the box (Escape waits while the server is asked). */
  onRunning?: (running: boolean) => void;
  /** In a box over the page: without inputs, marks the button that takes the focus (キャンセル before a danger action). */
  focus?: boolean;
  /** Lines under the button (the dev server's note on where it writes). */
  note?: ReactNode;
}

/** The inputs and the button of one action. */
export function ActionForm({ action, inputs, initial, fixed, submit, kind = "primary", message, after, onDone, onStale, onCancel, onRunning, focus, note }: ActionFormProps) {
  const ctx = useDevbi();
  useParamsVersion();
  const [entries, setEntries] = useState<Record<string, Entry>>(() => Object.fromEntries(inputs.map((p) => [p.name, entryOf(p, firstValue(p, initial[p.name]))])));
  const [bad, setBad] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // A first value that changes (a dashboard parameter in options.values): that input takes it.
  const before = useRef(initial);
  const initialKey = JSON.stringify(initial);
  useLayoutEffect(() => {
    const prev = before.current;
    before.current = initial;
    const changed = inputs.filter((p) => JSON.stringify(prev[p.name] ?? null) !== JSON.stringify(initial[p.name] ?? null));
    if (!changed.length) return;
    setEntries((e) => ({ ...e, ...Object.fromEntries(changed.map((p) => [p.name, entryOf(p, firstValue(p, initial[p.name]))])) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKey]);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => live.current && setStatus(null), 5000);
    return () => clearTimeout(t);
  }, [status]);

  // Another input's value (as typed so far), else the dashboard's parameter: what a choices dataset reads with.
  const lookup = (name: string): Value => {
    const p = inputs.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (p) {
      const r = valueOf(p, entries[p.name]);
      if ("value" in r && r.value !== undefined) return r.value;
    }
    const f = Object.keys(fixed).find((k) => k.toLowerCase() === name.toLowerCase());
    if (f !== undefined) return asParam({}, fixed[f]);
    return ctx.params.value(name);
  };

  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (running) return;
    const values: Record<string, unknown> = { ...fixed };
    const wrong: Record<string, string> = {};
    const missing: string[] = [];
    for (const p of inputs) {
      const r = valueOf(p, entries[p.name]);
      if ("bad" in r) wrong[p.name] = r.bad;
      else if (r.value === undefined || (r.value === null && !p.optional)) {
        if (!p.optional) missing.push(p.label ?? p.name);
      } else values[p.name] = r.value;
    }
    setBad(wrong);
    setStatus(null);
    if (missing.length || Object.keys(wrong).length) {
      setError(missing.length ? `${missing.join("、")}を入れてください` : "入れた値を確かめてください");
      return;
    }
    setError(null);
    setRunning(true);
    onRunning?.(true);
    try {
      const done = await ctx.runAction(action.name, values);
      if (!live.current) return;
      setRunning(false);
      onRunning?.(false);
      if (after === "clear") setEntries(Object.fromEntries(inputs.map((p) => [p.name, entryOf(p, firstValue(p, initial[p.name]))])));
      setStatus(done.rows !== undefined && done.rows > 1 ? `保存しました（${done.rows.toLocaleString("ja-JP")} 行）` : "保存しました");
      onDone?.(done);
    } catch (err) {
      if (!live.current) return;
      setRunning(false);
      onRunning?.(false);
      const text = actionErrorText(err, !!ctx.project.dev);
      if (onStale && err instanceof ActionError && err.status === 409) onStale(text);
      else setError(text);
    }
  };

  return (
    <form className="devbi-action-form" onSubmit={run} aria-busy={running || undefined} noValidate>
      {message && <p className="devbi-action-message">{message}</p>}
      {inputs.map((p) => (
        <Field
          key={p.name}
          p={p}
          entry={entries[p.name]}
          bad={bad[p.name]}
          lookup={lookup}
          onChange={(v) => {
            setEntries((e) => ({ ...e, [p.name]: v }));
            setStatus(null);
            if (bad[p.name]) setBad(({ [p.name]: _, ...rest }) => rest);
          }}
        />
      ))}
      {error && (
        <p className="devbi-error" role="alert">
          {error}
        </p>
      )}
      <div className="devbi-action-buttons">
        {/* aria-disabled, not disabled, while the server is asked: a disabled button would drop the focus to the page */}
        <button
          type="submit"
          className={`devbi-button devbi-button-primary${kind === "danger" ? " devbi-button-danger" : ""}`}
          aria-disabled={running || undefined}
          data-devbi-focus={(focus && !inputs.length && kind !== "danger") || undefined}
        >
          {running ? "保存しています…" : submit}
        </button>
        {onCancel && (
          <button
            type="button"
            className="devbi-button"
            onClick={() => !running && onCancel()}
            aria-disabled={running || undefined}
            data-devbi-focus={(focus && !inputs.length && kind === "danger") || undefined}
          >
            キャンセル
          </button>
        )}
        <span className="devbi-action-status" role="status">
          {status}
        </span>
      </div>
      {note}
    </form>
  );
}

const FIRST_FOCUS = [".devbi-param input", ".devbi-param select", ".devbi-param textarea", ".devbi-param button", "[data-devbi-focus]"].map((s) => `${s}:not(:disabled)`).join(", ");

/** A key that ends an input method's composition (Escape there cancels the conversion, not the box). */
const composing = (e: { isComposing: boolean; keyCode: number }) => e.isComposing || e.keyCode === 229;

/**
 * A box over the page (on a phone, a sheet from the bottom) holding one action's form. Escape or キャンセル closes it;
 * the focus goes back to the button it was opened from, else (gone, or disabled now) to `home`.
 */
export function ActionDialog({
  title,
  onClose,
  home,
  children,
}: {
  title: string;
  onClose: () => void;
  home?: () => void;
  children: (setRunning: (running: boolean) => void) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  const from = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const homeRef = useRef(home);
  homeRef.current = home;
  const close = () => {
    if (!running.current) closeRef.current();
  };
  // Tab stays in the box.
  const tab = (e: { shiftKey: boolean; preventDefault: () => void }) => {
    const box = ref.current;
    const items = [...(box?.querySelectorAll<HTMLElement>("input, select, textarea, button, [tabindex='0']") ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    const first = items[0];
    const last = items[items.length - 1];
    if (!box || !first || !last) return;
    const at = document.activeElement;
    if (!box.contains(at)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && (at === first || at === box)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };
  useEffect(() => {
    // The first input that takes input now (a choice still being read waits disabled), else the button the form
    // marks (キャンセル before 消す), else the box.
    const box = ref.current;
    (box?.querySelector<HTMLElement>(FIRST_FOCUS) ?? box)?.focus();
    const back = from.current;
    // The focus dropped to the page (an input that went disabled while its choices are read again): Escape and Tab
    // still act on the box.
    const onPage = (e: globalThis.KeyboardEvent) => {
      if (!box || box.contains(document.activeElement) || e.defaultPrevented) return;
      if (e.key === "Escape" && !composing(e)) {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") tab(e);
    };
    document.addEventListener("keydown", onPage);
    return () => {
      document.removeEventListener("keydown", onPage);
      // Back to the button it was opened from (when it is still on the page and can take it: まとめて消す is
      // disabled once its rows are gone).
      // (the page itself is no place to go back to: the button that opened it went before the box's code was read)
      if (back instanceof HTMLElement && back !== document.body && back.isConnected && !back.matches(":disabled")) back.focus();
      else homeRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="devbi-action-backdrop" onClick={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={ref}
        className="devbi-action-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
          // (the keys are the box's: not the table's under it, whose Enter would open a row)
          e.stopPropagation();
          if (e.key === "Escape" && !composing(e.nativeEvent)) close();
          else if (e.key === "Tab") tab(e);
        }}
      >
        <h2>{title}</h2>
        {children((r) => (running.current = r))}
      </div>
    </div>
  );
}

/** A table's row button's box: its form (or only its question) over the page. */
export function RowActionDialog({
  title,
  onClose,
  home,
  ...form
}: Omit<ActionFormProps, "onCancel" | "onRunning" | "focus" | "after"> & { title: string; onClose: () => void; home?: () => void }) {
  return (
    <ActionDialog title={title} onClose={onClose} {...(home ? { home } : {})}>
      {(setRunning) => <ActionForm {...form} after="keep" focus onRunning={setRunning} onCancel={onClose} />}
    </ActionDialog>
  );
}
