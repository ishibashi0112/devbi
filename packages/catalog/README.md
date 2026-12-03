# @devbi/catalog

[DevBI](https://github.com/ishibashi0112/devbi) の管理画面。リポジトリの中の DevBI のプロジェクト（ダッシュボード、SQL、データのファイル、つながり）を、git のコミットから読んで 1 か所にまとめます（作業フォルダのない bare リポジトリでも動きます）。

- `devbi-catalog`: 管理画面（1 つのファイルの `index.html`）と、同じ中身の `catalog.json` を作る。`--open` で、作ってブラウザで開く
- `--access-log <フォルダ>`: Web サーバー（IIS、nginx）のアクセスログから、ダッシュボードの閲覧数を数えて入れる（ダッシュボードを `@devbi/vite` の `views: true` でビルドしたとき）

npm には次の公開（0.1.1 の次の版）から出ます。

```sh
npm i -D @devbi/catalog
npx devbi-catalog --open    # リポジトリのどこかで。catalog/ に書いて、ブラウザで開く
```

画面は、全体・プロジェクト・ダッシュボード・変更の履歴の 4 つです（見本: [DevBI のリポジトリの管理画面](https://ishibashi0112.github.io/devbi/catalog/)）。`index.html` はほかのファイルを読まないので、Web サーバーにもファイル共有にも置けます。使い方は [リファレンス](https://github.com/ishibashi0112/devbi/blob/main/docs/reference.md#管理画面devbi-catalog)、設計は [管理画面の設計書](https://github.com/ishibashi0112/devbi/blob/main/docs/design/admin-console.md)。

MIT
