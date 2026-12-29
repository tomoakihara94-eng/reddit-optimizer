import { NextResponse } from 'next/server';
import { getRedis, getActiveMutes, getActiveMuteReasons, getInquiryOnly, EVENT_KEY, PRESSES_KEY, CONDITIONS_KEY, STAFF_CONDITIONS_KEY, type DispatchEvent } from '@/lib/dispatch-redis';
import { parsePresses } from '@/lib/dispatch-winner';
import { finalizeIfDecided } from '@/lib/dispatch-result';
import { getLeader } from '@/lib/dispatch-leader';
import { hasPhoto, cleanupPhotos } from '@/lib/dispatch-photo';
import { kuniStaffOn, offStaffOn, syncOffdaysDaily } from '@/lib/dispatch-offdays';
import { syncPlacesDaily } from '@/lib/dispatch-places';
import { syncPerformanceDaily } from '@/lib/dispatch-performance';
import { after } from 'next/server';
import { WINDOW_MS, isQuietHours } from '@/lib/dispatch-config';
import { getFastRules, closeSec } from '@/lib/dispatch-fast';
import { canDecline } from '@/lib/dispatch-decline';
import { getFeatures } from '@/lib/dispatch-features';
import { dropOldPendingOnce, lineMorningCall, lineSummary, remindLinePending } from '@/lib/dispatch-line';

export async function GET(req: Request) {
  // 営業アプリは自分の staffId を付けて問い合わせる。当選者本人にだけお客様タイプを返す
  const staffId = new URL(req.url).searchParams.get('staffId');
  const redis = getRedis();
  // 1時間を過ぎた受付の写真を消す（返事を待たせないよう、返したあとに。5分に1回まで）
  after(() => cleanupPhotos(redis).catch(() => 0));
  // 1日1回の取り込みは、その機能を使う店舗だけ（2026-12-29〜。ほかの店舗に松下の公休・展示場・営業成績を入れない）
  const features = await getFeatures(redis).catch(() => null);
  if (features?.offdaysSheet) after(() => syncOffdaysDaily(redis).catch(() => {})); // 公休表を1日1回取り込む
  if (features?.places) after(() => syncPlacesDaily(redis).catch(() => {})); // 展示場の表も1日1回
  if (features?.performance) after(() => syncPerformanceDaily(redis).catch(() => {})); // 営業成績（販売管理）も1日1回
  const event = await redis.get<DispatchEvent>(EVENT_KEY);
  const mutes = await getActiveMutes(redis);
  const muteReasons = await getActiveMuteReasons(redis).catch(() => ({}));
  const quiet = isQuietHours(); // 差配者画面に「夜間は通知なし」を出すため
  // 電話問い合わせだけ受ける営業。公休表で今日「国」（国一店で出勤）の人も含める（2026-12-07〜。今のアプリはこれで来店の画面を出さない）
  const kuniToday = await kuniStaffOn(redis).catch(() => [] as string[]);
  const inquiryOnly = [...new Set([...(await getInquiryOnly(redis).catch(() => [] as string[])), ...kuniToday])];
  const leader = await getLeader(redis).catch(() => null);          // 今日の責任者
  const offToday = await offStaffOn(redis).catch(() => [] as string[]); // 今日公休の営業
  // LINE当番（2026-12-07〜）: 今日の振り分け役と振り分け待ちの件数（名前は出さない）。見落とし対策の知らせ直しも
  //   名前は lineRota（`line` は問い合わせの内線に使っているので使わない。2026-12-07 同じ名前にして問い合わせの担当画面でアプリが落ちた）
  const lineRota = features?.line ? await lineSummary(redis, offToday).catch(() => null) : null;
  if (features?.line) after(() => dropOldPendingOnce(redis).then(() => remindLinePending(redis)).then(() => lineMorningCall(redis)).catch(() => {}));
  if (!event) return NextResponse.json({ status: 'idle', mutes, muteReasons, inquiryOnly, kuniToday, leader, offToday, quiet, lineRota }, { headers: { 'Cache-Control': 'no-store' } });

  const rawConditions = (await redis.hgetall(CONDITIONS_KEY)) ?? {};
  const conditions = rawConditions as Record<string, string>;
  const staffConditions = ((await redis.hgetall(STAFF_CONDITIONS_KEY)) ?? {}) as Record<string, string>;

  // 来店 / 問い合わせ（問い合わせはサイト・内線も営業全員に見せる）
  const kindInfo = {
    ...(event.kind === 'inquiry' ? { kind: 'inquiry', source: event.source, line: event.line } : { kind: 'visit' }),
    ...(event.dispatchedBy ? { dispatchedBy: event.dispatchedBy } : {}),
    ...(event.note ? { note: event.note } : {}),
    // 受付 iPad の来店: 写真があれば photo: true（アプリは /photo?eventId= を端末のトークン付きで読む）
    ...(event.kiosk ? { kiosk: true, eventId: event.id, photo: await hasPhoto(redis, String(event.id)).catch(() => false), ...(event.eta ? { eta: event.eta } : {}) } : {}),
  };

  if (event.status === 'assigned') {
    const customerType = staffId && staffId === event.winner?.id ? event.customerType ?? null : undefined;
    // 受付で担当に選ばれた本人には「いけない」を出す（予約・ご指名。2026-12-02〜）
    const declinable = !!staffId && canDecline(event, staffId);
    return NextResponse.json({ status: 'assigned', winner: event.winner, eventId: event.id, ...kindInfo, ...(declinable ? { declinable: true } : {}), conditions, mutes, muteReasons, inquiryOnly, kuniToday, leader, offToday, lineRota, ...(customerType !== undefined ? { customerType } : {}) });
  }

  const winner = await finalizeIfDecided(redis, event);
  if (winner) {
    const customerType = staffId && staffId === winner.id ? event.customerType ?? null : undefined;
    return NextResponse.json({ status: 'assigned', winner, eventId: event.id, ...kindInfo, conditions, mutes, muteReasons, inquiryOnly, kuniToday, leader, offToday, lineRota, ...(customerType !== undefined ? { customerType } : {}) });
  }

  const raw = (await redis.hgetall(PRESSES_KEY)) ?? {};
  const presses = parsePresses(raw as Record<string, unknown>);

  const remaining = Math.max(0, Math.ceil((event.startedAt + WINDOW_MS - Date.now()) / 1000));
  // 受付終了（keepNotify.untilSec を過ぎても担当なし）。差配者が「次のお客様」で終える
  const closed = Date.now() > event.startedAt + closeSec(await getFastRules(redis, event.kind)) * 1000;
  return NextResponse.json({
    status: 'active',
    remaining,
    ...(closed ? { closed: true } : {}),
    pressedIds: presses.map(p => p.id),
    responses: Object.fromEntries(presses.map(p => [p.id, p.response])),
    staffConditions,
    dispatcherId: event.dispatcherId ?? null,
    mutes,
    muteReasons,
    inquiryOnly,
    kuniToday,
    leader,
    offToday,
    lineRota,
    ...kindInfo,
    conditions,
  });
}
