# 差配システム（サーバー側）設計メモ

来店したお客様の担当営業を決めるシステムのサーバー側。iOS アプリ（`~/dispatch-app`、Expo）から
`https://reddit-optimizer.vercel.app/api/dispatch/*` を呼ぶ。データは Upstash Redis。

変更する前にこのメモを読み、変えたらこのメモも更新する。

## 流れ

1. 差配者がアプリで「来店通知を送る」→ お客様タイプを選ぶ → `POST /notify`
   - `dispatch:event` に `{ id, startedAt, status: 'active', customerType }` を作り、押下・応答の記録を消す
   - 営業へ Expo push（0秒）。`after()` で 10秒・20秒後に未応答者へ再送（計3回）
2. 営業が応答（アプリのボタン or 通知ボタン / Apple Watch）→ `POST /press { staffId, response, via }`
3. 全員が `GET /status` を2秒ごとにポーリング。30秒経過後の最初の status/press で `finalizeIfDecided` が当選を確定
4. 確定時: event を `assigned` に、得点の内訳を日別ログへ保存、当選者の通知を30分停止
5. 差配者が「次のお客様」→ `POST /clear`

## 当選の決め方（`src/lib/dispatch-winner.ts`）

```
得点 =（応答 + コンディション + 実績台数 × 0.1）× 得意度 × 0.1
```

- 応答（2026-10-31〜 4択）: いくぜ40 / いける30 / きびしい10 / いけない−20（**いけないは当選対象外**、−20は結果の表示だけ。10分の通知停止も従来どおり）
  - 値は互換のため旧名のまま（いける=`行けたら行きたい`、きびしい=`今は無理かも`、いけない=`対応中`）。表示名は `RESPONSE_LABELS` で `/config` が返す
  - 廃止した「普通」（古いアプリの通知ボタン・記録）は `toResponse` で「いける」に読み替える
- コンディション: 絶好調8 / 好調6 / 普通4 / 不調2 / 絶不調0（来店前に営業が選ぶ。未選択0）
- 実績: `dispatch:sales_units`（管理者画面で入力）。未入力の人は `SALES_UNITS`（config）の初期値
- 得意度: `dispatch:affinity` の お客様タイプ別 1〜10。未入力は 10（×1.0）
- 30秒以内に応答した人の中で最高得点。同点は早押し
- 30秒以内に誰もいなければ、30秒後に最初に応答した人
- 差配者本人（`event.dispatcherId`、旧仕様の名残）は対象外

## 結果の決まり方（実況コメント用、2026-11-06〜）

- `DispatchResult.decision = { mode: 'fast' | 'window' | 'late', decidedSec, tier? }`（`buildResult`）。fast は即決定で、当たった段（tier）も残す
- アプリの `lib/commentary.ts` が結果から全員分の実況コメントを作る（古い結果は decision なしなので秒数から推測）

## 担当なしの回も記録（2026-11-11〜、`recordUnassigned`）

- 担当が決まらないまま終わった回（50秒の受付終了・決まる前に `/clear`・次の `/notify` で上書き）も計算結果に残す。`unassigned: true`、`winnerId: ''`、`winnerName: '担当なし'`（古いアプリでもそのまま出るように）、`decision: { mode: 'none', reason: 'closed' | 'cancelled' }`
- `/clear` と `/notify` は、まず `finalizeIfDecided`（決まる状態なら確定）→ だめなら `recordUnassigned`。`dispatch:finalize:<eventId>` のロックで二重記録しない
- `/stats` の当選回数には数えない

## 今日の責任者（`src/lib/dispatch-leader.ts`、2026-11-11〜）

- `POST /leader { staffId }`（null で解除、暗証番号なし）。`dispatch:leader:YYYY-MM-DD`（JST、3日）。次の日は未選択
- `/status` が `leader: { id, name } | null` を全員に返す（差配者画面の右上・営業の待機画面に表示）

## 受付 iPad とお客様の写真（2026-11-19〜）

- 入口の iPad（アプリの役割「受付」）でお客様がボタン → `POST /notify { kiosk: true }`。来店のみ、お客様タイプは「？」（ユーザー指定: 選ばせない）、dispatchedBy は「受付iPad」、通知の文言は「🚗 お客様来店（受付）」
- 写真: アプリが無音で1枚撮り `POST /photo?eventId=`（本文は JPEG、1.5MB まで、通知から10分以内、1回だけ）。Vercel Blob の非公開ストア `dispatch-photos`（東京 hnd1）に `photos/<eventId>.jpg`
- **1時間で削除**（2026-11-24〜、受付画面に明記）: `dispatch:photo:<eventId>` を1時間で消す（以降 GET /photo は 404＝誰も見られない）＋ `/status` のたびに `cleanupPhotos`（5分に1回まで、1時間を過ぎた Blob を del）＋ 保険の `ttlDays: 1`。アプリが誰も開いていないと Blob の削除は次の問い合わせまで遅れる（受付 iPad は待機中5分ごとに問い合わせる）
- 見る: `GET /photo?eventId=` は通知の登録がある営業のスマホ（`X-Device-Token`）か管理者（`X-Admin-Pin`）だけ（`isRegisteredDevice`）。見せる相手は通知が届いた営業全員（ユーザー指定）
- `/status` は受付の来店で `kiosk: true, photo: boolean`、結果にも `kiosk: true`
- `DELETE /photo?date=YYYY-MM-DD`（管理者、日本時間、なしは今日）: その日に撮った写真をすぐ消す（1日の自動削除を待たずに）
- **予約あり／なし**（2026-11-19〜）: 受付 iPad は `reservation: { name, staffId? }` か `customerType`＋`modelDecided` を送る。共有事項に「ご予約：◯◯様（担当：△△）」「車種：決まっている／まだ決まっていない」
- 予約で担当が指名され、その人に届く状態（登録あり・通知OFFでない・夜間でない）なら、計算せずにその人に決める（event を assigned、他の営業には送らない＝理由「予約の担当以外」、`recordReserved` で結果に mode 'reserved'、来店の担当と同じく30分止める）。届かないときは普通に全員へ。ユーザー指定
- `/stats` の当選回数に予約の指名は数えない
- **担当が選ばれた受付は必ずその人だけ**（2026-11-24〜）: 通知OFF・担当後の30分停止・夜間・登録なしでも、ほかの営業には送らず、その人に決める（`sendVisitPush` の `force`）。以前は届かない状態だと全員に送っていて、テストで同じ担当を続けて選んだときに全員へ行っていた
- `POST /eta { staffId, eventId, minutes, token? }`（2026-11-24〜）: 受付の来店の担当が「すぐ（0）／5分後／◯分後に行きます」。今の来店の担当本人だけ。`/status` の `eta` を受付 iPad が表示
- `reservation.kind`（2026-11-20〜）: reserved=予約している／nominated=予約なしで担当を指名／delivery=本日納車。どれも担当がいて届く状態ならその人に直接決める。通知の文言と共有事項（ご予約／ご指名／本日納車）が変わる
- 個人情報: 入口と iPad 画面に目的・保存期間・「撮影を希望されない方はスタッフへ」を掲示、画面に「カメラ作動中」、撮影後に写真を表示（隠し撮りにしない）。顔認識はしない

## 問い合わせ（電話）

- 差配者が内線（必須）・お客様タイプ（必須、アプリ側で強制）・サイト（任意）を選び `POST /notify { kind: 'inquiry', line, customerType, source? }`（1.1.37〜。サイトなしでも受け付ける）
- event に `kind: 'inquiry'`, `line`, `customerType`, `source?`。status は種類・サイト・内線を全員に返す。お客様タイプは来店と同じく当選者本人にだけ返す
- 得点 =（応答＋調子＋実績×0.1）× 得意度×0.1 × TEL×0.1（1.1.38〜。得意度はそのお客様タイプのもの、タイプなし＝古いアプリは 10 扱い。TEL は `dispatch:tel`、未入力 10）。`determineWinner`/`scoreBreakdown` に tel を渡す。結果の行に `affinityLevel` と `telLevel`
- 即決定の「通知を遅らせる」判定は TEL だけ（`scoringContext`、ユーザー指定）
- 掛ける値が2つになり点数が下がるので、即決定の点数（36点など）には届きにくい
- 通知の文言は `pushText`（📞 お問い合わせ・サイト・内線）
- 結果の記録にも kind / source / line が残る

## 差配者名称（`src/lib/dispatch-labels.ts`、Redis `dispatch:labels`）

- 差配者画面のボタンの名前: 来店の差配者 / 電話を受けた人 / サイト / 内線。管理者画面「差配者名称」で編集（`POST /labels`）
- `/config` が返し、`/notify` は問い合わせのサイト・内線をこの一覧で検査する
- 送信時の `dispatchedBy`（差配した人・電話を受けた人）は event・status・結果・通知本文に入る

## 即決定方式（`src/lib/dispatch-fast.ts`、Redis `dispatch:fast_rules`、管理者画面「当選の設定 → 即決定」）

- 3段階: 例「36点以上は0秒から／33点以上は10秒後から／30点以上は20秒後から」その場で最高点の人に決定（`determineWinner` に `fastRules` を渡す）
- 得意度での通知の遅れ: そのお客様タイプの得意度が「5以下は2段目の秒数まで／3以下は3段目の秒数まで」通知しない（`blockedAffinity`・`gatedIdsNow`）
- 再通知の時刻は2段目・3段目の秒数（`repushTimesSec`）。再通知の前に `finalizeIfDecided` で当選を確かめる
- 30秒たっても当選者がいなければ（＝いけない以外の応答がない）、差配者のアプリが5秒ごとに `POST /keep-notify` を呼び、サーバーが「everySec 秒ごと・来店通知から untilSec 秒まで」（既定 5秒・50秒）未応答者に送る
- untilSec を過ぎても決まらなければ受付終了: 担当なし（ユーザー指定「差配者が対応」）。`/status` は `closed: true`、`/press` は `closed` で断る、`determineWinner` は締切後の応答を数えない（`closeSec`）
- 保存済みの旧形式（maxMin 分まで）や古い管理者画面からの保存は、送り続けの部分だけ既定値（5秒・50秒）になる
- 応答（`/press`）のたびに `finalizeIfDecided` を呼ぶので、即決定はその場で確定する
- 設定がない・壊れているときは `DEFAULT_FAST_RULES`
- **来店と問い合わせで別々**（2026-11-14〜）: 問い合わせの回は `dispatch:fast_rules_inquiry`（なければ来店用）。`getFastRules(redis, event.kind)` を全部の場所（即決定・通知の遅らせ・再通知の秒数・送り続け・受付終了）で使う。`/fast-rules?kind=inquiry` で読み書き（kind なし＝来店、古いアプリ）

## 通知が届かない条件（`src/lib/dispatch-push.ts` の `sendVisitPush`）

- 夜間: 日本時間 19:00〜翌 8:15（`isQuietHours`。2026-10-31 に 18:00→19:00）
- `dispatch:mutes` に期限がある人
  - 「対応中（行けない）」を押した → 10分（`/mute` で 10〜60分に変更・0で再開）
  - 来店で当選した → 30分（本人が再開できる）。問い合わせの当選では止めない（2026-11-04〜）
  - 営業が「来店通知 OFF」 → 10〜60分（10分刻み）、または 61〜720分＋理由（`dispatch:mute_reasons`、差配者画面に表示）
  - 1.1.32 以前のアプリの「OFF」→ 実質無期限（`MUTE_OFF_MS`）
- すでに応答した人（再送時）
- 同じ端末が複数の営業IDに登録されている場合は1通だけ（`/register-expo` で古い登録を消す）
- **1人の名前は1台のスマホだけ**（2026-11-02〜、`src/lib/dispatch-tokens.ts`）: `/register-expo` は、その名前が別のトークンで登録済みなら 409 `taken` で断る（上書きしない）。管理者の暗証番号付きなら引き継ぐ。`/unregister-expo` は token 付きならそのスマホの登録のときだけ消す（管理者は必ず、どちらもなしの古いアプリは従来どおり）
  - 背景: 別のスマホで同じ名前を選ぶと、黙って通知がそちらに移っていた
  - 機種変更・入れ直しでトークンが変わると taken になる → アプリで暗証番号を入れて引き継ぐか、管理者画面で登録を解除
  - `/unregister-expo` はトークンも暗証番号もない（1.1.39 以前のアプリ）呼び出しでは消さない（2026-11-04〜）。古いアプリで差配者に切り替える・名前を選び直すと、本人の別のスマホの登録まで消していたため（千原さん・基成さんの登録が消えていた）

## 送信記録（`src/lib/dispatch-pushlog.ts`、2026-11-04〜）

- `dispatch:push_log`: 通知を送るたびに `{ t, eventId, stage(最初/再通知/送り続け), sent, skipped(営業ID→理由), tickets(営業ID→ok:ticketId / error:内容), error }`。最大300件・3日
  - 理由: 未登録 / 通知OFF / 差配者 / 応答済み / 得意度・TELで遅らせ中 / 同じスマホ / 夜間（`planPush`）
- `dispatch:token_log`: 登録の新規・引き継ぎ・断った（taken）・削除（deleted / not this device / legacy ignored）。毎回の同じ登録は残さない。最大300件・14日
- `GET /push-log`（暗証番号なし・トークンは含まない）で読む。`?receipts=1` で直近30回分の Expo receipt（Apple まで届いたか。24時間以内）も付ける
- `POST /test-expo { staffId }`: その1人にだけテスト通知（30秒に1回、夜間・通知OFFでも送る）。結果は push_log の stage 'テスト'。`GET /test-expo?ticket=` で Apple まで届いたか（pending / ok / error）。差配者画面の「テスト」タブが使う
- 「鳴らない」と言われたら: push_log でその人が sent か skipped か → sent なら tickets/receipts → ok なら端末側（マナーモード・集中モード・通知設定）

## 営業の追加・削除（`src/lib/dispatch-staff.ts`、2026-11-07〜）

- 今いる営業 = `STAFF`（dispatch-config）＋ `dispatch:staff_added`（ID → 名前）− `dispatch:staff_removed`（ID → 削除時刻）。名前は `dispatch:staff_names` で上書き（`getStaff`）
- `POST /staff { name }`（管理者）で追加。ID は `s` ＋ 時刻（36進）。同じ名前は不可。`DELETE /staff { staffId }`（管理者）で削除（最初からの営業も可）。通知の登録・停止・問い合わせのみも消す。過去の計算結果は残る
- 営業IDの検査は `isStaffId`（各 API）。通知の送り先も `getStaff` から（追加した人にも届く）
- 旧 Web 版（src/app/dispatch/*）は `STAFF` 固定のまま

## 電話問い合わせだけ受ける（2026-11-07〜）

- `POST /inquiry-only { staffId, on }`（本人、暗証番号なし）。`dispatch:inquiry_only`。本人が戻すまで続く（ユーザー指定）
- **本人のスマホだけ**（2026-11-08〜）: `token` がその営業の登録（`dispatch:expo_tokens`）と一致しないと 403（`deviceCheck`）。11/7 夜に別のスマホから浅倉・柿崎がオンにされ、来店通知が止まっていたため。変更は token_log に action 'inquiry-only' で残る
- `/mute` も token 付き（1.1.47〜）で別のスマホなら 403。token なしの古いアプリは従来どおり受ける
- 来店の通知（最初・再通知・送り続け）ではこの人を外す（送信記録の理由「問い合わせのみ」）。投票率の分母にも入らない
- `/status` が `inquiryOnly`（ID の配列）を全員に返す。アプリは来店中の画面を出さない・差配者の一覧に出す

## 公休（`src/lib/dispatch-offdays.ts`、2026-11-25〜）

- 取り込み元: Google スプレッドシートの公休のシート（月ごと）。**ファイル全体は公開しない**（別のシートがある）。「ファイル → 共有 → ウェブに公開 → そのシートだけ → CSV」のリンクを、管理者画面「公休」に月ごとに登録（`POST /offdays { sources }`、`dispatch:offdays_sources`）
- 表の形: A1 がその月の日付（2026/12/25 など）、1行目の「アプリ名称」より右の数字が日、D 列「アプリ名称」がアプリの営業名（「該当なし」は飛ばす）。セルが「休」なら公休、「国」「出」・空欄は出勤（ユーザー指定）。`parseOffdays`
- 保存: `dispatch:offdays:YYYY-MM`（{ staffId: [日] }、120日）。`/status` のたびに呼び、日本時間の1日1回だけ取り込む（`syncOffdaysDaily`、2026-11-25 ユーザー指定で1時間→1日）。管理者の「今すぐ取り込む」も
- 本人の切り替え: 営業画面「今日：出勤／公休」→ `POST /attendance { staffId, off, token }`（本人のスマホだけ、今日だけ、`dispatch:attendance:YYYY-MM-DD`）。表より優先
- 「国」（国一店で出勤。2026-12-07〜 ユーザー指定）: その日は**電話問い合わせの通知だけ**（来店は送らない、理由「国一出勤」。受付の指名 force は除く）。`dispatch:offdays_kuni:YYYY-MM`、`kuniStaffOn`。`/status` の `inquiryOnly` にも含め（今のアプリは来店の画面を出さない）、別に `kuniToday`
- 通知: 今日公休の人には来店も問い合わせも送らない（理由「公休」）。受付の指名（force）は除く
- 「ウェブページ」形式のリンク（`…/pubhtml?gid=…`）を貼られても、保存時に `…/pub?…&output=csv` に直す（`toCsvUrl`、2026-11-26〜）
- パソコンからも: `/dispatch/inventory`（在庫と同じページ）で、公開リンクの登録・今すぐ取り込み、またはシートをダウンロードした CSV を直接送る（`POST /offdays`、`Content-Type: text/csv`、`importOffdaysCsv`。公開しなくてよいが毎朝の自動取り込みはない）（2026-11-26〜）
- `/status` の `offToday`（営業ID）、`GET /offdays?month=` は日ごとの公休の名前と今日の公休（誰でも）

## 在庫検索（`src/lib/dispatch-inventory.ts`、2026-11-26〜）

- 取り込み元: グーネットの「在庫検索一覧」でダウンロードした CSV（Shift_JIS、4行目が見出し、240列）。サイトとの連携はできないので**毎回手動**
- 取り込み方: パソコンのブラウザ `/dispatch/inventory`（暗証番号を入れて CSV を選ぶ）か、アプリの管理者画面「在庫」。どちらも `POST /inventory`（管理者、本文は CSV そのまま）。**取り込むたびに全部入れ替え**
- 検索のキー: 管理用番号（例「07-12★　●1005　展示：役トラ」）の先頭の「07-12」（`keyOf`）。同じ番号の車が複数あり（展示場所が違う）、全部返す。入力の全角・ハイフンのゆれはそろえる（`normalizeNo`）
- 取り込む項目: 管理用番号の全文・ブランド・車種・グレード・付加情報・年式・走行・色・車検・本体価格・支払総額・修復・ドア・排気・燃料・型式・車台番号・大判キャッチ・掲載・装備（「○」の列名）。**仕入れの列は取り込まない**
- 保存: `dispatch:inventory`（ハッシュ: 番号 → 車の配列の JSON）、`dispatch:inventory_meta`（取り込んだ日時・台数・番号数・CSV の出力日時）
- グーネットの車のページ: 在庫ID（`0600173A30261117W047`）から英字を抜いて頭に `700` → `goo-net.com/usedcar/spread/goo/15/700060017330261117047.html`（2026-11-26 に2台で確認。途中の `/15/` は何でも同じ。売れたら「掲載終了」）。「掲載」の車だけ、検索で返すときに `gooUrl` を付ける（`gooUrlOf`。保存はしない）
- 見られる人: `GET /inventory?no=07-12` は営業のスマホ（`X-Device-Token`、通知の登録がある端末）か管理者だけ（車台番号を含むため公開しない）
- `/dispatch/*` のページはログイン不要（`src/proxy.ts`）なので、`/dispatch/inventory` は暗証番号で守る。暗証番号はページに保存しない

## ecar との統合（`src/lib/dispatch-ecar.ts`、2026-12-02〜）

- 目的: 車両検索の車に「ecarで見る」（自社サイト `https://www.ecar.co.jp/{メーカーURL}_{車両ID}.html`、2026-12-02 確認）を付ける（ユーザー指定）
- 取り込み: `/dispatch/inventory` で ecar の在庫 CSV（`stock_sale_YYYYMMDD_hhmmss.csv`、Shift_JIS）→「取り込んで統合する」（`POST /ecar`、本文 CSV）。売約・非公開は外す。`dispatch:ecar_stock`
- 統合: 共通の ID がないので点数で組む（`scorePair`、最大21点）。車種（完全一致6・含む4・OEM はグレード欄の車名5・共通部分4文字以上3。合わなければ組まない）、本体価格4、支払総額3、年式2、走行距離2、色3（兄弟車を見分ける決め手なので重め）、グレード1。9点以上の組を点数の高い順に1対1で決める（`matchEcar`）。一致度: 15点以上=高、12以上=中、それ未満または同じ仕様の兄弟車（0.5点差以内の別候補あり）=要確認
- 保存: `dispatch:ecar_match`（グーネットの在庫ID → { id, url, score, level }）、`dispatch:ecar_meta`。グーネット在庫を取り込み直したときも自動で統合し直す。「統合し直す」は `POST /ecar?match=1`
- 検索: `GET /inventory?no=` の車に `ecarUrl`・`ecarLevel` を付ける
- 精度の確認（2026-12-02）: ユーザーの「個車データ統合_20261130.xlsx」（11/30 の在庫）と、12/02 の在庫で組んだ結果を比べて 1045件一致・81件違い。違いはほぼ色・価格まで同じ兄弟車（どちらも決めきれない）で、それらは「要確認」になる

## 展示場（`src/lib/dispatch-places.ts`、2026-12-02〜）

- HKSインセンの「展示場」タブ（A: 展示場所、B: 台数、C: 地図）を、アプリの「📍 展示場」に一覧で出し、押すと地図（ユーザー指定）
- 取り込み元: そのタブだけの「ウェブに公開」リンク（`dispatch:places_source`。pubhtml も CSV に直す）。`/dispatch/inventory` で登録・今すぐ取り込み（`POST /places`）。毎朝1回 `/status` から（`syncPlacesDaily`）
- C 列: Google マップの「地図を埋め込む」の `<iframe src="…maps/embed?pb=…!2d経度!3d緯度…">` から緯度経度、または `…/@緯度,経度,…` の URL、それ以外の地図の URL はそのまま開く（`mapOf`）。「なし」・空欄は地図なし
- 台数（2026-12-02〜）: 表の B 列は使わず、グーネット在庫の管理用番号「展示：◯◯」を数え直す（`countPlaces`、NFKC で全角半角をそろえる）。D 列「別名」（「、」区切り）は本名に合算（例 店前 ← 店舗前）。表にない表記は `unknown` で返す。数え直すのは在庫の取り込み時と表の取り込み時（`recountPlaces`）
- スプレッドシートへの書き戻し（2026-12-02〜）: 表側の Apps Script（`docs/places-sheet.gs`）が毎日9時台とメニュー「差配 → 展示場を更新」で `GET /places-sheet`（ヘッダー `X-Sheet-Key` ＝ 環境変数 `DISPATCH_SHEET_KEY`、台数を読むだけ）を読み、B 列に今の台数・表にない場所を下に足す。サーバーに Google の鍵は置かない
- C 列の地図（2026-12-03〜）: いちばん正確なのは緯度経度そのもの（「34.663679, 138.059840」。Google マップでピンを右クリック→一番上の数字でコピー）。埋め込みコードの位置は「地図の真ん中」でピンとずれることがある。場所の URL は「!3d!4d」（ピン）を優先、短縮リンク（maps.app.goo.gl）は取り込み時に開いて直す
- `GET /places` は営業のスマホ（X-Device-Token）か管理者だけ（敷地の場所なので公開しない）

## お客様向けの在庫検索（`src/lib/dispatch-stock.ts`、2026-12-02〜）

- 店内の QR（営業アプリ「📍 展示場」右上・受付 iPad「いらっしゃいませ」の上）→ `/dispatch/stock?t=…`（お客様のスマホのブラウザ）。車種で探す（ひらがな・カタカナ・全角半角のゆれはそろえる）→ 色・年式・グレードで絞り込み、安い／高い・走行距離の短い／長い・年式の新しい順 → 車を選ぶと「写真・詳しい情報を見る（ecar）」「📍 展示場所を地図で見る」（ユーザー指定）
- QR: `GET /stock-qr`（営業のスマホか管理者）が3時間使えるリンク（期限＋HMAC の印。鍵は `dispatch:stock_secret`）と QR 画像（data URL）を返す。期限切れ・書き換えは `GET /stock` が 410/401 → ページは「もう一度 QR を読んでください」（ユーザー指定で3時間）
- 見せないもの: 管理用番号（社内メモ）・車台番号・在庫ID（ハッシュの id にする）・展示場所の名前（社内の呼び名なので地図のピンだけ＝ユーザー指定）。値段は支払総額と本体価格（ユーザー指定）
- デザイン（2026-12-02 刷新、ユーザー指定「もっと現代的に」）: 夕日のガラス張りショールームの写真（Midjourney で作成、`public/dispatch/stock-hero.webp`。`/dispatch` 以外の静的ファイルはログインが要るのでここに置く）の上に検索、暗い背景＋オレンジ、在庫の多い車種のチップ、ecar と組めた車は ecar の1枚目の写真（`img`。下の店の帯を避けて上寄せで切り取り）、下から出る詳細と下に固定のボタン。`GET /stock` の q なしは台数と人気の車種
- 2026-12-03 仕上げ（ユーザー指定「もうワンランク上」）: このページだけの layout.tsx（題名「在庫を探す｜松下モータース」・検索エンジンに載せない・文字は Zen Kaku Gothic New＋数字は Inter）、写真のゆっくりズーム・数字のカウントアップ・写真の読み込み中の光るプレースホルダー・線画アイコン・「ご注意」の枠。注意書き「インターネット等でご覧いただいたお車が見当たらない場合は、展示・登録の準備中で反映が完了していないか、ご成約済みの可能性」（最初の画面・見つからないとき・一覧の下）
- 展示場所のご案内（2026-12-03 ユーザー指定）: 検索結果の上に「『◯◯』がいちばん多く並んでいる場所」を多い順に3か所（「展示場所 1・2・3」＋台数＋地図。社内の呼び名は出さず地図の位置で見分ける）。車の詳細の一番上に「いま、この車の展示場所に◯◯が N 台あります」＋地図。ページ側で検索結果を地図の位置ごとに数える
- 展示場所の地図: 管理用番号の「展示：◯◯」→「展示場」タブの本名・別名 → C 列の地図。**地図がない車（「展示：」なし・地図未登録の場所・表にない呼び方）はお客様に出さない**（2026-12-02 ユーザー指定。台数・人気の車種もその中で数える）

## 営業成績（`src/lib/dispatch-performance.ts`、2026-12-06〜）

- 社内の販売管理（car-auction-db.oowa-matsushita.workers.dev の #seiseki）の共有 API `GET /api/shared/performance?from=YYYY-MM`（ヘッダー `x-api-key` ＝ 環境変数 `MMS_API_KEY`、大和さん発行）から、2か月前の月から3か月分を読む
- 取り込み: 1日1回（公休表と同じく `/status` のたび、日本時間のその日の最初の1回。ユーザー指定）→ `dispatch:performance`。まだなければ `GET /performance` のときに1回。管理者は `?refresh=1` で今すぐ
- 返事の形（大和さんの API）: `rows: [{ month: 'YYYY-MM', staff: '浅倉康介', name: '浅倉 康介', retail, wholesale, total }]`。`GET /performance` はそのままの rows に加えて、1人ずつまとめた `people`（月ごとの小売・卸、今月の小売 `current`、着地予想 `forecast`）を返す（`buildPerformance`）
- 名前の突き合わせ（`matchStaff`）: 受付用の名前（馬塚 基成）→ 名字（浅倉。同じ名字の営業が2人いれば使わない）→ 下の名前（基成・孝宏）
- 着地予想: 今月ここまでの小売 ÷ 今月ここまでの出勤日数 × 今月の出勤日数（公休表がある人は公休を除く、ない人は暦日）。販売管理の画面の着地予想と計算が違うことがある
- `GET /performance` は営業のスマホか管理者だけ。取り込みページに「読み込んでみる」（中身の確認用）

## LINE当番（`src/lib/dispatch-line.ts`、2026-12-06〜）

- お店の LINE 公式アカウントの新規を、紙の円盤（黒矢印の人が担当、以降は時計回り、休みの人は飛ばす）と同じ決め方で（ユーザー指定）
- `dispatch:line_rota` = { order: 営業ID の順, index: 矢印の位置, pressers: 押せる営業 }。最初は円盤の写真の順（原→大和→近藤→大松→教徳（「弟」）→原木→大庭→石山→孝宏→浅倉→四野見→柿崎）、矢印は原
- いまの担当 = 矢印から今日公休でない最初の人（`offStaffOn`＝公休表＋本人の切り替え）
- `POST /line { action: 'assign' }` → いまの担当に決めて通知（応答ボタンなし、夜間・通知OFFでも送る）→ 矢印をその次へ。`skip`（飛ばす）・`undo`（今日の最後の操作を取り消し）・`dismiss`（振り分け待ちから外す）。記録 `dispatch:line_log:YYYY-MM-DD`（1年）
- LINE 公式アカウント（Messaging API）連携（2026-12-07〜）: Webhook `POST /line/webhook`（署名を `LINE_CHANNEL_SECRET` で確認）。**新規＝友だち追加（follow、ブロック解除は除く）だけ**。メッセージだけでは新規にしない＝以前からの友だち（1年前など）が送ってきても通知しない（ユーザー指定）。同じお客様は二度と通知しない（userId はハッシュにして `dispatch:line_seen` に。そのものは保存しない）。表示名は `LINE_CHANNEL_ACCESS_TOKEN` でプロフィールを取得
- 振り分け: 新規は振り分け待ち `dispatch:line_pending` に入り、振り分け役（石神 → 休みなら基成 → 2人とも休みなら孝宏。`SORTERS`）に通知。振り分け役がアプリで「当番の順の人に回す」か「ほかの人を選ぶ」（このときは矢印を動かさない）→ 担当に「LINE の新規：◯◯ 様」の通知。記録に LINE の名前・担当・振り分けた人。記録は1年（ユーザー指定）、`GET /line?date=` で過去の日
- 名前（2026-12-08〜）: LINE のプロフィールから取る（`LINE_CHANNEL_ACCESS_TOKEN`。店の公式アカウントのチャネルのもの）。取れないと「LINE のお客様」。振り分け待ちの間だけ userId を持ち（振り分け・外すで消える。アプリには返さない）、`GET /line` のたびに取り直す（1分に1回まで）。userId を持っていない古い分（12/7〜8 の5件）は、ユーザー指定で1回だけ消す（`dropOldPendingOnce`。`/status` のあと）
- 振り分け役への通知は、振り分け役のスマホから `GET /line` が読まれるまで止める（`dispatch:line_sorter_ready`。1.1.89 のアプリは振り分け待ちがあると自動で読む＝更新したら自動で再開。2026-12-07 ユーザー指定「石神さんが更新するまで止めて」）
- 見落とし対策（2026-12-07〜）: 振り分けられないまま **1時間**たったら振り分け役にもう一度通知（`remindLinePending`、/status のたびに確認、1回。2026-12-08 ユーザー指定で 5分・15分から変更）。LINE の通知音は `line_notify.wav`（アプリ 1.1.91〜に同梱）。`/status` に `lineRota: { sorter, pending }`（`line` は問い合わせの内線と重なるので使わない。2026-12-07 重ねて問い合わせの担当画面でアプリが落ちた）（件数だけ。お客様の名前は出さない）→ アプリが振り分け役の画面にポップアップ・名前の横に「LINE当番」
- 担当の「確認しました」（2026-12-08〜 ユーザー指定）: 回すと担当に通知＋確認待ち `dispatch:line_unacked`（staffId → [{ id, t, name, by }]）→ 担当のアプリに「確認しました」→ `POST /line { action: 'ack', id }`（本人のスマホだけ）→ `dispatch:line_acks`（id → 時刻）、記録に ackAt。`/status` の `lineRota.unacked`（件数だけ）、`GET /line` はスマホの持ち主の `myUnacked`
- 押せるのは管理者の暗証番号（差配者・管理者）か、振り分け役・`pressers` に選ばれた営業の本人のスマホ（ユーザー指定「限られた人たち」）。`action: 'config'` で順番・押せる人・矢印（管理者）

## 投票率（`src/lib/dispatch-stats.ts`、2026-11-04〜）

- 投票率 = 応答した回数 ÷ 通知が届いた回数（営業ごと・日ごと）。`GET /stats?days=1|7|30`（管理者）が投票率 `rate` と当選率 `winRate` を返す
- 分母: `sendVisitPush` が送った人（`markNotified`。同じ回の再通知は `dispatch:notified:<eventId>` で1回だけ）＋通知の前にアプリで応答した人。通知OFF・夜間・未登録は送らないので入らない（ユーザー指定）
- 分子: `/press` のたび（`markResponded`）。「いけない」も投票（ユーザー指定）。内訳 `<id>:r:<応答>`
- 公開より前の分はない。送ってすぐ取り消した回も「届いた」に入る
- **出勤日だけ**: 1回も応答しなかった日は休みとみなし、その日の通知は数えない（`getStats`、ユーザー指定）。`days` = 出勤日数
- 専用パスワード（`X-Stats-Pin`）は 2026-11-07 に廃止（ユーザー指定）。管理者の暗証番号だけ。Vercel の `DISPATCH_STATS_PIN` は使っていない
- **当選率** = 当選回数 ÷ 応答回数（2026-11-07〜）。当選回数は `/stats` が計算結果（`getResults`）から日ごとに数え、出勤日の分だけ足す

## Redis キー（`src/lib/dispatch-redis.ts`）

| キー | 中身 | 寿命 |
|---|---|---|
| `dispatch:event` | 今の来店（active / assigned） | 1時間 |
| `dispatch:presses` | 押下 `id::name::rank` → `{ t, r, v }`（旧形式は時刻の数値） | 確定時に削除 |
| `dispatch:staff_conditions` | 営業ID → コンディション | 保持 |
| `dispatch:conditions` | 旧仕様の抜群/不良（旧アプリ用に残置） | 来店ごとに削除 |
| `dispatch:expo_tokens` | 営業ID → Expo push トークン | 保持 |
| `dispatch:tokens` | Web push（旧 PWA） | 保持 |
| `dispatch:affinity` | 営業ID → `{ タイプ: 得意度 }` | 保持 |
| `dispatch:sales_units` | 営業ID → 台数 | 保持 |
| `dispatch:mutes` | 営業ID → 通知停止の期限(ms) | 保持（期限切れは無視） |
| `dispatch:results:YYYY-MM-DD` | その日（JST）の当選内訳 | 180日 |
| `dispatch:finalize:<eventId>` | 当選確定のロック（二重記録防止） | 5分 |
| `dispatch:staff_names` | 営業ID → 表示名（管理者が変更。なければ config の名前） | 保持 |
| `dispatch:board:notice` / `dispatch:board:president` | 掲示板（周知事項 / 社長は何を考えているのか）。新しい順に最大20件 | 保持 |
| `dispatch:fast_rules` | 即決定方式の設定（来店、JSON） | 保持 |
| `dispatch:fast_rules_inquiry` | 即決定方式の設定（問い合わせ。なければ来店用） | 保持 |
| `dispatch:keepnotify:<eventId>` | 送り続ける通知の間隔ロック | everySec 秒 |
| `dispatch:mute_reasons` | 営業ID → 60分を超えて止めた理由（status の muteReasons で返す） | 保持 |
| `dispatch:tel` | 営業ID → TEL（1〜10）。問い合わせの得点に掛ける | 保持 |
| `dispatch:labels` | 差配者名称（JSON） | 保持 |
| `dispatch:notify_log` | 来店通知の送信記録 最新10件 | 1日 |
| `dispatch:push_log` | 通知ごとの送り先・送らない理由・Expo の返事 | 300件・3日 |
| `dispatch:token_log` | 通知の登録の変更 | 300件・14日 |
| `dispatch:staff_added` | 追加した営業（ID → 名前） | 保持 |
| `dispatch:staff_removed` | 削除した営業（ID → 時刻） | 保持 |
| `dispatch:inquiry_only` | 電話問い合わせだけ受ける営業 | 保持 |
| `dispatch:offdays:YYYY-MM` | 公休表（staffId → 日の配列） | 120日 |
| `dispatch:attendance:YYYY-MM-DD` | 本人の出勤／公休の切り替え | 2日 |
| `dispatch:offdays_sources` | 公休表の公開 CSV の URL | 保持 |
| `dispatch:inventory` | 在庫（管理用番号の「07-12」→ 車の配列） | 次の取り込みまで |
| `dispatch:inventory_meta` | 在庫の最後の取り込み | 次の取り込みまで |
| `dispatch:ecar_stock` / `dispatch:ecar_match` / `dispatch:ecar_meta` | ecar の在庫・グーネット在庫との組み合わせ・最後の取り込み | 次の取り込みまで |
| `dispatch:stats:YYYY-MM-DD` | 投票率の集計（`<id>:n` / `<id>:r` / `<id>:r:<応答>`） | 180日 |
| `dispatch:notified:<eventId>` | その回で数えた人 | 1日 |

## 公開 API（暗証番号なし）

`/config`（共通設定）、`/results` の GET（日ごとの計算結果。2026-10-31〜 営業も見られるよう暗証番号なし）、`/result?eventId=`（今の担当決定1件の計算結果。営業画面の「アルゴリズム結果」。今の event と一致するときだけ返す。お客様タイプも含む＝ユーザー指定）、`/board` の GET（掲示板。POST/DELETE は管理者）、`/status`、`/notify`、`/press`、`/mute`、`/staff-condition`、`/register-expo` など

## 管理者（暗証番号）

- 暗証番号は Vercel の環境変数 `DISPATCH_ADMIN_PIN`。ヘッダー `X-Admin-Pin` で照合（`src/lib/dispatch-admin.ts`）
- 必要な API: `/admin-verify`、`/staff`（追加・削除）、`/stats`、`/affinity`、`/sales-units`、`/staff-name`、`/fast-rules`、`/tel`、`/labels` の POST、`/inventory` の POST
- 変更は `vercel env rm` → `vercel env add` → 本番再公開。反映まで10秒ほどかかる
- **未対応**: `/notify` 自体は暗証番号不要（古いアプリ・外部から送れる）

## 設計上の決めごと（なぜこうしたか）

- **Android**（2026-12-02〜）: 通知は Expo push のまま（Android は Firebase FCM 経由。EAS に FCM のサービスアカウント鍵を登録）。メッセージに `channelId: 'dispatch_visit'`（アプリが作る、来店の音・最優先のチャンネル）と `priority: 'high'` を付ける。iPhone では無視される

- **受付で選ばれた担当の「いけない」**（`src/lib/dispatch-decline.ts`、`POST /decline`、2026-12-02〜）: 予約・ご指名で担当に選ばれた本人だけ・1回だけ（本日納車は対象外）。同じ eventId のまま startedAt を今にして active に戻し、担当の指定を外して全員に通知（いつもの計算）。断った人は「いけない」で応答した扱い（当選しない・再通知しない・10分停止）。受付で決めたときの結果（mode reserved）は消す。共有事項は「…担当は応答ください。（◯◯さんは対応できません）」

- **受付で担当を選んだ回の通知停止**: 来店の担当と同じく30分（`WINNER_MUTE_MIN`）。本日納車だけ15分（`DELIVERY_MUTE_MIN`、2026-11-27 ユーザー指定）

- **計算結果に予約の種類を残す**: 計算で決めた回（予約あり・担当がわからない）も `reservation` を記録に残す（2026-11-26〜）。アプリ 1.1.70 の計算結果のタブ（来店・問い合わせ・納車・予約）で使う

- **受付の通知の文言**（2026-11-26 ユーザー指定）: 「本日ご納車の◯◯様がご来店です」「ご予約の◯◯様がご来店です」「ご指名の◯◯様がご来店です」（`resLabel`）。担当を選んでいればその人だけに「お迎えをお願いします」、予約あり・担当がわからないときは全員に「担当は応答ください。」。共有事項（アプリの 📝）も同じ文。お名前は受付で必須（入れるまで「スタッフを呼ぶ」が薄く、押しても進まない）。写真はアプリの来店画面に出る（通知そのものに写真を付けるには iOS の通知拡張が要るので未対応）

- **受付 iPad だけの名前**: `KIOSK_NAMES`（dispatch-config）→ `/config` の `staff[].kioskName`。お客様が見る受付の画面だけ「馬塚 基成」「馬塚 教徳」にする（2026-11-26 ユーザー指定）。名前そのものは変えないので、営業画面・計算結果・公休表のアプリ名称は従来どおり。古いアプリは無視する

- **応答の値「対応中」は変えない**: 画面では「対応中（行けない）」だが、古いアプリが「対応中」を送るため
- **営業ID は変えない**: 平賀さんの ID は `sato`（佐藤→平賀は同一人物の名前訂正）。ID を変えると押下・得意度・実績・通知登録が切れる
- **お客様タイプは当選者にだけ返す**: `GET /status?staffId=` が当選者本人のときだけ `customerType` を付ける（他の営業には見せない仕様）
- **古いアプリとの互換**: 新しい項目は省略可能にし、なければ従来どおり動くようにする（`DEFAULT_RESPONSE` など）
- **共通の設定はここが正**: `GET /config` がスタッフ一覧・応答（表示名・点数）・コンディション・お客様タイプ・停止の分数・夜間を返し、アプリ（1.1.24〜）は起動時に読む。スタッフの追加・改名はここを直して公開するだけでアプリにも反映される（アプリの予備の初期値は `dispatch-app` で `npm run test:server` を流して合わせる）

## テスト

```
npm test
```

`src/lib/dispatch.test.ts`（当選ロジック・結果記録・通知停止・夜間判定）。Redis はテスト内のモックを使い、本番には触れない。

## 公開

- `npx vercel --prod --yes`（1回目が CLI エラーになることが多い。再実行で成功する）
- 公開後に `curl https://reddit-optimizer.vercel.app/api/dispatch/status` で確認

- 2026-12-08: お客様向け在庫検索（/dispatch/stock）に 🎤 音声検索。ブラウザの音声認識 → `/api/voice-search`（/voice と同じ。Claude Haiku で車名を正式表記に）→ その車名で検索。音声認識がないブラウザではマイクを出さない。営業アプリの「🎤 在庫を探す」から `GET /stock-qr` のリンクで開ける

- 2026-12-10: 車両検索で車台番号の下4桁でも探せる（`GET /inventory?chassis=1234`。全車の車台番号（記号を除く）の末尾で探す）
- 2026-12-10: 展示場の地図の短縮リンクの行き先「/maps/search/緯度,+経度」を読めるように（読めず、お客様向け在庫が地図のある一部の展示場の150台だけになっていた）
- 2026-12-10: LINE の新規は「友だち追加したお客様が、はじめてメッセージを送ってきたとき」に（ユーザー指定）。友だち追加では `dispatch:line_friends` に覚えるだけ。前からの友だち（追加を見ていない人）のメッセージは通知しない
- 2026-12-12: Vercel の関数を東京（hnd1）で動かす（vercel.json）。Upstash は東京（apn1）なのに関数がワシントン（iad1）で、Redis 1往復約0.16秒・/status 1回約3.7秒かかっていた
- 2026-12-13: LINE当番の手の「LINEの新規が来た！」（pendingId なし）は、振り分け待ちがあればいちばん古いお客様を回したことにする（振り分け待ちが残り、1時間後の知らせ直しが振り分け役に届いていた。ユーザー指定）
- 2026-12-20: LINE の通知（振り分け役・担当・知らせ直し）も夜間（19:00〜翌8:15）は送らない（ユーザー指定）。振り分け待ち・確認待ちには入る。明けて最初の /status で1日1回、夜の間の分をまとめて知らせる（lineMorningCall）
- 2026-12-26: 計算結果の実況の口調の ON/OFF（`GET/POST /commentary`、`dispatch:commentary_styles`）。初期値は実況なし（ユーザー指定）。アプリは ON の口調から回ごとに選ぶ
- 2026-12-29: 複数店舗（テナント）対応 ①データ分離の土台（src/lib/dispatch-tenant.ts。設計メモ https://claude.ai/artifact/7jAFVUv9p7XrLKkkVDVBV1）。getRedis() は通信ごとの店舗（runWithTenant）のデータだけに触れる。松下モータース（matsushita）は今のキーのまま、ほかの店舗はキーの先頭に `t:<店舗コード>:`、受付の写真は `t/<店舗コード>/photos/`。キーを取らないコマンド（keys・scan など）は店舗の Redis では使えない。今はまだ全部の通信が matsushita（②ログインで端末から決める）
- 2026-12-29: 複数店舗対応 ②ログイン（サーバー側）: 通信の X-Tenant-Token（店舗に参加した端末の鍵、platform:tenant_tokens）で店舗を決める。鍵のない通信は松下（今の端末・LINE・表計算）、知らない鍵はエラー（松下に回さない）。本部 API（/api/platform/tenants・/invites、X-Platform-Key = 環境変数 PLATFORM_KEY 16文字以上）で店舗の作成と招待コード（8文字、初期14日）。参加は POST /join {code}。ほかの店舗には松下の名簿（STAFF）・実績の初期値・受付用の名前・差配者名称の初期値を出さない
- 2026-12-29: 複数店舗対応 ③（サーバー）: 店舗ごとの機能の ON/OFF（src/lib/dispatch-features.ts。line・offdaysSheet・places・inventory・performance・reviews・stockPage・president）。松下は全部 ON、ほかの店舗は初期すべて OFF、本部が POST /api/platform/features で ON。OFF の機能の API は 403、/status の1日1回の取り込みと LINE当番も OFF の店舗では動かさない。/config に features と tenantName。管理者の暗証番号はほかの店舗では店舗ごと（本部が POST /api/platform/admin-pin、ハッシュだけ保存、10回間違えたら15分止める）。松下の暗証番号ではほかの店舗に入れない。isAdmin は async に
