# 普段用の最小中継

切り替えは統括が承認範囲内で行います。旧常駐と tunnel-client を先に止め、同じ専用ディレクトリ（権限 700、ファイル 600）を指定します。Node は .node-version に合わせ、npm ci --ignore-scripts で準備します。

- trial.json の context、dotPort、botPort、executable（Orca CLI の絶対パス） を使います。旧運用の期間や停止印は読みません。
- daemon.json の client を client.json で起動します。client-key と forwarder のファイル参照はそのままです。Dot 側は X-Relay-Forwarder、Orca 側は bot ファイルの Bearer を確認します。
- 手動起動は `node <中継>/src/mini/main.ts <専用ディレクトリ> serve`。停止は Ctrl-C。常駐時は手動起動と併用せず、src/mini/mini.example.plist の3か所を Node、main.ts、専用ディレクトリの絶対パスに置換し、`launchctl bootstrap gui/$(id -u) <plist絶対パス>` で登録します。異常終了時は再起動します（間隔60秒）。撤収は `launchctl bootout gui/$(id -u) <plist絶対パス>` です。

## Orca から送る

購読成功後、`node <中継>/src/mini/main.ts <専用ディレクトリ> send` の標準入力に JSON を一度渡します。本文をシェルの命令に展開しないでください。

- 依頼は kind に request、text に本文、client_msg_id に発言ごとに一意の ID を指定します。任意の reply_to に依頼元の `orca_session_id:<uuid>`、`term_<id>`、または `bot:<名前またはID>` を指定します。返った message_id が元依頼の ID（R）です。
- request にだけ任意で `"delivery":"notice"` を指定できます。進み具合と最終は R、種類、先頭の参照行を除く本文の UTF-8 バイト数、`dot-send answer R` を1行で届けます。質問は全文のままです。ログには全文が残り、再起動後も指定が続きます。省略時は従来どおり全文です。
- request にだけ任意で `"delivery":"none"` を指定すると、その依頼への進み具合・質問・最終は mini.jsonl に全文を保存するだけで、どの会話にも届けません。`default_reply_to` にも届けず、失敗の知らせも送りません。投稿ごとに `{"id":"〈発言ID〉","status":"record_only"}` の行を残し、`get_receipts` の delivery も `record_only` になります。返事は `dot-send answer R` で読みます。質問も届かないので、送った側がログを確かめてください。再起動後も指定が続きます。
  - `none` と `reply_to` を同時に指定した依頼は、届け先の指定が矛盾するため、保存も通知もせずに拒否します。この依頼への補足・回答に付けた reply_to は受け付けますが、配送には使いません。
  - 未完了の一覧、5分以上応答がないときの bot:CTO への知らせ、Dotへの再通知は、ほかの依頼と同じに働きます。
- 補足（message）は R、回答（answer）は質問の message_id を本文の1行目に単独で書きます。中継はログで元依頼や質問を照合し、特定できない場合や続く本文がない場合は送信を拒否します。補足・回答の reply_to は転送候補として記録し、最初の配送先は変えません。
- Dot が取得する v3 の見出しには発言 ID（M）と元依頼 R、回答の場合だけ質問 ID（Q）が入ります。最初は M と R が同じです。カスタム指示「orca-relayからの依頼」への参照に続き、BEGIN と END で本文だけを囲み、末尾に「返信の1行目：〈R〉」を付けます。補足・回答の照合用の先頭行はログに残します。
- Dot からの返信は v2 のまま、`orchestration send --from orca-relay` でチャットと bot には handoff、端末には question として届けます。元依頼が不明か reply_to が未指定なら、専用ディレクトリの attach.json の `default_reply_to` を使います。形式は reply_to と同じです。例えば `{"default_reply_to":"bot:Demo"}` の Demo を対象の名前または ID に置き換えると、その時点の Home チャットに届きます。設定変更後は再起動します。
- 元の宛先への配送が明確に拒否され、同じ依頼で最後に補足・回答を送った別のセッションがあれば、見出しに転送と明記して一度だけ届けます。結果不明時は転送しません。転送できない場合や転送も失敗した場合は、既定の宛先があれば handoff で一度だけ失敗を知らせます。通知には失敗した宛先と発言 ID、元依頼が分かる場合は `dot-send answer <R>` で確認する案内を含めます。Dot の本文は含めません。通知にも失敗したら記録して終了します。

## Dot に渡す文

> ツール一覧を更新してください。旧い中継の機械欄の照合規則や、照会・着手のツールは使いません。
>
> context_ref は 〈context_ref〉 です。events/subscribe で orca.message.created を購読し、refreshBefore に従って更新してください。通知が届かなくなったら、もう一度 events/subscribe を呼んでください。中継は同じ URL でも別の URL でも、有効な購読をいつでも何度でも受け入れます。
>
> 通知の message_id で get_message を呼んでください。返信では、元依頼の ID（依頼の structuredContent.message_id または見出しの元依頼）を本文の1行目に単独で書いてください。post_message に context_ref、毎回新しい client_msg_id、kind（progress、question、result）、text を渡してください。簡易形なら毎回新しい request_ref と kind、text を使います。

>
> 毎回、通知された発言を先に処理し、その後で `list_pending({"context_ref":"〈context_ref〉"})` を呼んでください。依頼に着手する前に必ず `post_message({"context_ref":"〈context_ref〉","client_msg_id":"〈新しいID〉","kind":"progress","start":true,"text":"〈R〉\n着手します"})` を送り、保存成功を確認してから作業してください。拒否されたらその依頼の処理を止めてください。保存結果が不明なら着手せず確認してください。
>
> 1時間ごとの定時実行では、一覧が空なら何も送らず終了してください。`posted=false` かつ通知受理（`webhookAt`）から15分以上経った依頼だけを対象に、上と同じ開始投稿をしてください。判断がつかないものは着手せず報告してください。進行中の作業は重複させません。
>
> 最終回答後の未回答の補足に通知から着手するときだけ、開始投稿の1行目に補足IDを指定できます。以後の投稿は R に戻してください。

開始判定と保存は同期して行います。開始投稿は不明な依頼（`unknown_request`）、取消済み（`cancelled`）、投稿済み（`already_started`）なら保存も配送もしません。簡易形でも progress に `start: true` を付けられます。省略時は従来通りです。

## 未完了の依頼を探す

読み取り専用の `list_pending` は購読と同じ `context_ref` を受け取り、通知が受理されてから24時間以内で最終回答のない依頼を `requests` に古い順で最大50件返します。続きがあれば `more` は true です。取消済みは除き、進捗・質問・滞留通知だけでは一覧から消えません。最終回答後の補足も、その受理から24時間以内で次のDot投稿がない間は元依頼を再掲します。

各行の `original` は元依頼ID、`webhookAt` は元依頼の通知受理時刻、`posted` はDot投稿の有無、`lastSupplementAt` は最後の補足の受理時刻（なければ null）です。時刻はUnixミリ秒です。`supplementIds` と `answerIds` はその依頼への最後のDot投稿以降に受理された補足と回答のIDです。本文は含めません。必要なIDを `get_message` に渡してください。一覧は起動時に追記ログから復元します。

## 購読とログ

購読成功後に送信します。最後に確認できた購読先と署名用の秘密は mini-subscription.json に保存します。購読解除は events/unsubscribe です。mini.jsonl は本文を含む追記ログで、再起動時に重複判定と元依頼・配送先の対応を復元します。両ファイルとも非公開で保管してください。同方向の同じ ID は再配送しません。Dot の重複投稿には message_id と duplicate に加え、記録済みの元依頼 ID が分かる場合は original を返します。投稿の保存後にツールへ応答し、宛先ごとに順番に配送します。`get_receipts({"original":"〈R〉"})` で結果を確認できます。配送記録の to は実際に試みた宛先、first_failure は初回失敗の既知の Orca コード（判別不能なら unknown）です。配送記録が付くまでは undelivered です。配送待ちのキューはメモリ上にあり、再起動時に未確認分を自動送信しません。

CLI は1回60秒まで待ちます。タイムアウト時に Orca が元の要求 UUID を返した場合だけ、同じ入力と `--retry-request` で一度だけ結果を照会します。UUID がない場合や再試行でも確認できない場合は unknown（失敗通知なら notice_unknown）を記録します。届いている可能性があるため本文は再送せず、既定の宛先に配送未確認を知らせます。

CLI の受理を delivered、失敗を failed、失敗通知の成否を notice_delivered または notice_failed と記録します。配送失敗時の error には、コマンド引数や出力の原文を含めず、判別できた原因や終了コードを記録します。届け先がない場合は undelivered、`"delivery":"none"` の依頼への投稿は record_only を記録して処理を続けます。表示完了の確認や自動再送は行いません。

起動時に mini.jsonl の最終行だけが解析できない場合は、断片を同じディレクトリの `mini.jsonl.truncated-<タイムスタンプ>`（Unix 時刻のミリ秒）に退避してから、ログを直前の完全な行の末尾まで切り詰めます。標準エラーには破損行の先頭のバイト位置（0 起算）を一度出します。退避ファイルも非公開で保管してください。退避に失敗した場合や途中の行が壊れている場合は、ログを変更せずに起動を停止します。正常な最終行に改行がない場合は次の追記時に改行を補います。

## Dotの応答が止まったとき

通知には購読ID（subscriptionId）とHTTP応答コード（httpStatus）を記録します。失敗時は failed に発言ID、failedAt に時刻を記録し、応答がなければコードの代わりに errorClass を残します。購読変更時は subscription（subscribe、同じIDなら renew、解除なら unsubscribe）、subscriptionAt、subscriptionId（解除時は旧ID）、直前との差分 idChanged、urlChanged、secretChanged（真偽値）を記録します。初回と解除は3項目とも true です。時刻はすべてUnixミリ秒です。

購読の登録・更新では、要求された ttlMs（省略時は null）と、実際に返した更新期限 refreshBefore を記録します。解除時は両方 null です。購読検証に失敗したときは verificationFailedAt、現在の購読先との一致を示す urlMatches（真偽値）、httpStatus（応答なしなら errorClass）を記録します。購読先、秘密、署名はログに残しません。

通知がHTTP 2xxで受理された時刻（webhookAt）から5分以上返信がない元依頼Rを10秒ごとに確認し、件数と先頭20件のRをまとめて bot:CTO に知らせます。補足で待ち時間は延びません。報告した依頼は待機から外し、同じ待機について再通知しません。最終回答後に補足を送った場合は新たに待機し、返信がなければ一度だけ報告します。

Dotの投稿で解消するのは対応する依頼だけです。投稿がない間は前回の通知から30分以上空けます。投稿があれば間隔の制限を解除し、残った依頼を未回答分として知らせます。起動時は過去24時間の受理分だけを待機対象に復元し、すでに期限を過ぎた未報告分を一度にまとめます。通知の試行を先に記録し、メール失敗時も自動再送しません。

各通知には直近60分の通知試行数（失敗を含み、購読検証を除く）とDotの最終投稿時刻（UTC）を添えます。新しいDot投稿には dotAt を記録します。最終投稿がない場合や旧ログで時刻が分からない場合は unknown と表示します。時刻のない旧失敗行は集計できません。

各通知の最後の1行は、Dotが最後に読みに来た時刻（UTC）です。まだ記録がなければ「記録なし」と表示します。

### 読まれない依頼の再通知

新しい依頼の通知がHTTP 2xxで受理されてから3分たっても、その依頼の `get_message` の成功もDotの投稿もなければ、同じ依頼の通知を自動で一度だけ送り直します。確認は10秒ごとです。`list_pending` だけでは読んだとみなしません。その依頼の補足や回答を読んだ場合は、読んだとみなします。補足・回答そのもの、取消済み、投稿済み、受理から24時間を過ぎた依頼は送り直しません。購読がない間は待ち、再購読後に送ります。

message_id は元依頼のまま、通知の eventId だけが新しくなります。Dotが同じ依頼を二度受けても、開始投稿（`start: true`）は一度しか通りません。

mini.jsonl には、送る前に `original` と `resendAt`（Unixミリ秒）の行を、送った後に同じ値へ `subscriptionId` と `httpStatus`（応答がなければ `errorClass`）を足した行を記録します。本文は書きません。失敗しても、結果の行がないまま再起動しても、再び送りません。滞留の通知の待ち時間や条件は変わりません（直近60分の通知試行数には数えます）。

### 読まれた後に投稿がない依頼の再通知

依頼の本文が `get_message` で読まれたのに、Dotの投稿（進み具合・質問・最終）が1件もないまま最後の通知から10分たつと、同じ依頼の通知を自動で一度だけ送り直します。最後の通知は、依頼・補足・回答の通知が受理された時刻と、上の再通知を試みた時刻のうち最も新しいものです。補足や回答だけを読んだ場合も、依頼を読んだとみなします。

読まれない依頼の再通知とは別に数えるので、1つの依頼の再通知は最大2回です。投稿が1件でもある依頼、取消済み、受理から24時間を過ぎた依頼には送りません。購読がない間は待ちます。待ち時間は2種類とも `src/mini/relay.ts` の `resendAfter` にあります。

対象は、依頼の受理の行に `"nudge":true` がある依頼だけです。この印はこの機能の導入後に受理した依頼に付くので、導入前の依頼へまとめて送ることはありません。試行と結果の行は上と同じ形に `"reason":"no_post"` を足して記録し、失敗や再起動の後も再び送りません。

### HTTPの入口の記録

中継が受け付けたHTTP要求ごとに、応答が完了したときか途中で切断されたときに、専用ディレクトリの `mini-http.jsonl` に1行を追記します。

- `id` は中継が発行する12桁の16進の照合番号、`at` は受付時刻（Unixミリ秒）、`durationMs` は受付から完了または切断までのミリ秒です。
- `local` はOrca側なら true、Dot側なら false、`authenticated` は鍵の照合結果です。`tool` は認証後に判別できた既知のツール名だけを記録し、それ以外は null です。
- `status` はHTTP応答コードで、応答ヘッダーを送る前に切れた場合は null です。`outcome` の `finish` は中継での送信完了、`close` は途中切断です。送信完了でも相手の受信は確認できません。HTTP 200でもRPCのエラーを返す場合があります。

本文、URL、ヘッダー、入力値、秘密は残しません。100万バイトを超える前に `mini-http.jsonl.1` へ移し、古い世代は1つだけ残します。記録に失敗した場合は標準エラーに固定文だけを出します。

### Dotが読みに来た記録

Dotが `list_pending`、`get_message`、`get_receipts` を呼ぶたびに、専用ディレクトリの `mini-reads.jsonl` に1行を追記します。通知が2xxでも、読み取りの行がないだけでは中継に届いたか判断できません。同じ時間帯の `mini-http.jsonl` でDot側の認証拒否や途中切断を確認してください。HTTPの受付前に切れた場合や記録に失敗した場合は入口の行も残りません。

```json
{"readAt":1767193200000,"tool":"get_message","original":"〈R〉","count":1,"ok":true}
```

readAt は時刻（Unixミリ秒）、tool は道具の名前、original は対象の元依頼ID（中継が知っている依頼だけ）、count は返した件数、ok は成否です。本文、秘密、不明なIDなどの入力は書きません。1 MBを超える前に `mini-reads.jsonl.1` へ移し、古い世代は1つだけ残します。記録に失敗しても標準エラーに知らせるだけで、Dotへの応答は変わりません。mini.jsonl には混ぜません。
