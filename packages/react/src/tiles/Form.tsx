// The input tile (`type: "form"`, docs/design/write-back.md 7.2): an action's inputs in `-- param:` order (hidden ones
// from options.values) and its button. Shown to those who may run it (api/schema's actions); on a server without
// write-back it says so.
import { findParameter, formLiteral, formOptions, formParamRef, type ActionInfo, type ParamValue, type TileProps } from "devbi";
import { useMemo } from "react";
import { useDevbiActions } from "../action-hooks.js";
import type { ActionsList } from "../actions.js";
import { useDevbi, useParamsVersion, type DevbiContextValue } from "../context.js";
import { ActionForm, asParam } from "./ActionForm.js";

/** Why there is no form for the viewer (the dev server says it in the tile; elsewhere the tile is not shown). */
export function formUnavailable(list: ActionsList, name: string, ctx: DevbiContextValue): string | undefined {
  if (list.actions.has(name)) return undefined;
  if (!list.signedIn) {
    return ctx.project.dev?.users?.length
      ? "書き込むには利用者が要ります。上の「表示する利用者」で選んでください（開発サーバーだけの表示です）"
      : "書き込むには利用者が要ります。開発サーバーでは vite.config.ts の devbi({ devUsers }) に開発用の利用者を書きます（開発サーバーだけの表示です）";
  }
  return `操作 ${name} がないか、この利用者にはその役割がありません（actions/${name}.sql の -- roles:）。開発サーバーだけの表示です`;
}

export function Form({ tile }: TileProps) {
  const ctx = useDevbi();
  useParamsVersion();
  const { list, error } = useDevbiActions();
  const name = tile.query?.action ?? "";
  const { options, problems } = useMemo(() => formOptions(tile.options), [tile.options]);
  if (problems.length) return <div className="devbi-error">{problems.join("\n")}</div>;
  if (error) return <div className="devbi-error">{error.message}</div>;
  if (!list) return <div className="devbi-tile-pending" aria-busy="true" />;
  if (!list.supported) return <div className="devbi-hint devbi-tile-needs">このサーバーは入力に対応していません</div>;
  const info = list.actions.get(name);
  // (outside the dev server, TileFrame shows no tile then)
  if (!info) return <div className="devbi-hint devbi-tile-needs">{formUnavailable(list, name, ctx)}</div>;
  if (info.error) return <div className="devbi-error">actions/{name}.sql: {info.error}</div>;
  return <FormBody info={info} options={options} tileId={tile.id} />;
}

function FormBody({ info, options, tileId }: { info: ActionInfo; options: ReturnType<typeof formOptions>["options"]; tileId: string }) {
  const ctx = useDevbi();
  // options.values: a value, or a dashboard parameter's ("$customer"), which sets the input again when it changes.
  const wrong: string[] = [];
  const waiting: string[] = [];
  const fixed: Record<string, unknown> = {};
  const initial: Record<string, ParamValue | undefined> = {};
  for (const [key, written] of Object.entries(options.values)) {
    if (!findParameter(info.parameters, key)) wrong.push(`options.values の ${key} は actions/${info.name}.sql のパラメーターにありません（${info.parameters.map((p) => p.name).join("・") || "なし"}）`);
    const ref = formParamRef(written);
    if (ref !== undefined && !ctx.params.find(ref)) wrong.push(`options.values の ${key}: ダッシュボードのパラメーター ${ref} がありません`);
  }
  const one: string[] = [];
  for (const p of info.parameters) {
    const key = Object.keys(options.values).find((k) => k.toLowerCase() === p.name.toLowerCase());
    const written = key === undefined ? undefined : options.values[key];
    const ref = formParamRef(written);
    const raw = written === undefined ? undefined : ref !== undefined ? ctx.params.value(ref) : formLiteral(written);
    const label = ref !== undefined ? (ctx.params.find(ref)?.label ?? ref) : p.name;
    // Several values (a dashboard parameter with several chosen) for a parameter that takes one: not the first of them.
    const many = Array.isArray(raw) && raw.length > 1 && !p.multiple;
    const v = many ? undefined : asParam(p, raw);
    // (an empty dashboard parameter: null, or no value of a list)
    const empty = v === undefined || v === null || (Array.isArray(v) && !v.length);
    if (p.hidden) {
      if (many) one.push(label);
      else if (!empty) fixed[p.name] = v;
      else if (key === undefined) {
        if (!p.optional) wrong.push(`actions/${info.name}.sql の ${p.name} は hidden なので、options.values に値か "$ダッシュボードのパラメーター" を書きます`);
      } else if (!p.optional) waiting.push(label);
      else fixed[p.name] = null;
    } else initial[p.name] = v;
  }
  if (wrong.length) return <div className="devbi-error">{wrong.join("\n")}</div>;
  if (waiting.length) return <div className="devbi-hint devbi-tile-needs">先に{waiting.join("、")}を選んでください</div>;
  if (one.length) return <div className="devbi-hint devbi-tile-needs">{one.join("、")}を 1 つだけ選んでください</div>;
  const inputs = info.parameters.filter((p) => !p.hidden);
  return (
    <ActionForm
      key={tileId}
      action={info}
      inputs={inputs}
      initial={initial}
      fixed={fixed}
      submit={options.submit ?? "保存"}
      after={options.after}
      note={ctx.project.dev && info.connection ? <p className="devbi-action-note">書き込み先: {info.connection}（開発サーバーだけの表示です）</p> : undefined}
    />
  );
}
