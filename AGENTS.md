# AGENTS.md

orca-relay は、Orca と Orca の外の MCP エージェント（最初は OpenAI の Dot）の間で、メッセージを素通しする最小の中継です。本人だけが使う道具なので、安全装置は最小限にします。残すのは次の4つです。

- tunnel の鍵の確認
- Dot が購読するための Events の subscribe と renew
- 重複を落とすためのメッセージの ID
- 追記だけのログ

このリポジトリは public（MIT）です。

## 書かないもの

コード、試験、文書、commit message、PR、Issue に、次のものを書きません。

- 個人のパス、メール、IP・ホスト名、アカウント名
- 鍵・トークン・署名の秘密
- 実データ

commit の author は、GitHub の noreply アドレスにします。

## 検証

Node は `.node-version` の版を使います。

1. `npm ci --ignore-scripts`
2. `npm run lint`
3. `npm run typecheck`
4. `npm test`
5. `git diff --check`

試験は実物に触れません。`test/focus.sh` と `test/guard.ts` の遮断は外しません。

## 運用

使い方は [docs/mini-ja.md](docs/mini-ja.md) にあります。実機の起動と、実際のメッセージの送信は、本人の承認があるときだけ行います。
