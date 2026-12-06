// 「顧客ごとの受注」のタイル。GUI エディタの「コードにする」で、組み込みの予定表から書き出したもの。
// このタイルのデータと描き方は、このファイルで変える（GUI で変えられるのは、位置・大きさ・見出し・名前）。
// 自作タイルの書き方: https://github.com/ishibashi0112/devbi/blob/main/docs/reference.md#自作タイルjsx
import { builtinTiles } from "@devbi/react";
import { defineQuery, type RowOf, type TileProps } from "devbi";

// 何を出すか（api/order_lines.sql の SQL の結果。パラメーターはダッシュボードの欄の値）
export const query = defineQuery({ dataset: "order_lines" });

// 予定表の設定（dash.json の "options" に書いていたもの）
export const options = {
  lane: "顧客",
  start: "受注日",
  text: "商品",
  period: { from: "from", to: "to" },
};

// いまは組み込みの予定表で描いている
const Builtin = builtinTiles.schedule.component;

export default function Plan(props: TileProps<RowOf<typeof query>>) {
  // 自分で描くときは、下の return を書き換える。props.rows が SQL の結果の行（パラメーターの値で読んだもの）で、
  // 列は api/order_lines.sql の SELECT の列。props.fields に名前と見出し、値の書式は props.format。
  return <Builtin {...props} tile={{ ...props.tile, options }} />;
}
