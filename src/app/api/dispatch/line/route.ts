import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import { getRedis, getStaff, EXPO_TOKENS_KEY } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { deviceCheck } from '@/lib/dispatch-tokens';
import { SORTERS, markSorterReady, advance, getRota, notifyLineAssignee, removePending, getPending, rotaState, setRota, undo, ack, refreshPendingNames, pendingForAssign, addUnacked, getUnacked, ackIdOf } from '@/lib/dispatch-line';

// LINE当番（2026-12-06〜。src/lib/dispatch-line.ts）
//   GET ?date=YYYY-MM-DD … いまの担当・次の人・今日休みで飛ばす人・振り分け待ち（LINE の新規）・その日の記録（なしは今日）。営業のスマホか管理者
//   POST { action: 'assign' | 'skip' | 'undo' | 'dismiss', staffId?, token?, pendingId?, to? }
//     押せるのは管理者（暗証番号）・振り分け役（石神・基成・孝宏）・押せる人に選ばれた営業（どれも本人のスマホ）
//     assign + pendingId: 振り分け待ちの LINE のお客様を回す。to で当番の順以外の人も選べる（矢印は動かさない）
//     assign で pendingId なし（手の「LINEの新規が来た！」）は、振り分け待ちがあればいちばん古いお客様を回したことにする
//     dismiss + pendingId: 振り分け待ちから外す（いたずら・間違いなど）
//   POST { action: 'ack', id, staffId, token } … 担当本人が「確認しました」（本人のスマホだけ。2026-12-08〜）
//   GET はスマホの持ち主の「確認待ち」（myUnacked）も返す
//   POST { action: 'config', order?, pressers?, index? } … 管理者だけ（順番・押せる人・矢印の位置）
export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'line'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  if (!(await isAdmin(req)) && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // 振り分け役のスマホから読まれた ＝ 新しいアプリになった → 振り分け役への通知を再開（2026-12-07〜）
  const tok = req.headers.get('x-device-token');
  let me: string | undefined;
  if (tok) {
    const tokens = ((await redis.hgetall(EXPO_TOKENS_KEY)) ?? {}) as Record<string, string>;
    me = Object.entries(tokens).find(([, v]) => v === tok)?.[0];
    if (SORTERS.some(id => tokens[id] === tok)) await markSorterReady(redis);
  }
  await refreshPendingNames(redis).catch(() => {}); // 名前を取れなかった分を取り直す（1分に1回まで）
  const state = await rotaState(redis, Date.now(), new URL(req.url).searchParams.get('date') ?? undefined);
  return NextResponse.json({ ...state, ...(me ? { me, myUnacked: await getUnacked(redis, me) } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'line'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  const body = await req.json().catch(() => ({})) as { action?: string; staffId?: string; token?: string; order?: string[]; pressers?: string[]; index?: number; pendingId?: string; to?: string };
  const admin = (await isAdmin(req));

  if (body.action === 'config') {
    if (!admin) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    await setRota(redis, { ...(Array.isArray(body.order) ? { order: body.order } : {}), ...(Array.isArray(body.pressers) ? { pressers: body.pressers } : {}), ...(typeof body.index === 'number' ? { index: body.index } : {}) });
    return NextResponse.json(await rotaState(redis));
  }

  // 担当本人の「確認しました」（押せる人の制限なし。本人のスマホだけ）
  if (body.action === 'ack') {
    const b = body as { id?: string };
    if (!body.staffId || !b.id) return NextResponse.json({ error: 'invalid' }, { status: 400 });
    if (!admin && (await deviceCheck(redis, body.staffId, body.token)) !== 'ok') return NextResponse.json({ error: 'not this device' }, { status: 403 });
    await ack(redis, body.staffId, b.id);
    return NextResponse.json({ ok: true, myUnacked: await getUnacked(redis, body.staffId) });
  }

  // 押した人（記録用）
  const staff = await getStaff(redis);
  let by = '差配者';
  if (!admin) {
    const r = await getRota(redis);
    if (!body.staffId || !(r.pressers.includes(body.staffId) || SORTERS.includes(body.staffId))) return NextResponse.json({ error: 'not allowed' }, { status: 403 });
    if ((await deviceCheck(redis, body.staffId, body.token)) !== 'ok') return NextResponse.json({ error: 'not this device' }, { status: 403 });
    by = staff.find(s => s.id === body.staffId)?.name ?? body.staffId;
  }

  if (body.action === 'dismiss') {
    if (body.pendingId) await removePending(redis, body.pendingId);
    return NextResponse.json(await rotaState(redis));
  }
  if (body.action === 'assign' || body.action === 'skip') {
    const to = body.to && staff.some(x => x.id === body.to) ? body.to : undefined;
    // 手の「LINEの新規が来た！」（pendingId なし）でも、振り分け待ちがあればいちばん古いお客様を回したことにする（2026-12-13〜）
    const line = body.action === 'assign' ? pendingForAssign(await getPending(redis), body.pendingId) : undefined;
    if (body.pendingId && body.action === 'assign' && !line) return NextResponse.json({ error: 'もう振り分け済みです' }, { status: 409 });
    const who = await advance(redis, body.action, by, Date.now(), { ...(to ? { to } : {}), ...(line ? { line } : {}) });
    if (!who) return NextResponse.json({ error: '今日は全員お休みです' }, { status: 409 });
    if (line) await removePending(redis, line.id);
    if (body.action === 'assign') {
      await notifyLineAssignee(redis, who, by, line?.name);
      // 担当のアプリに「確認しました」を出す（記録と同じ時刻で見分ける）
      const st = await rotaState(redis);
      const entry = st.log.find(l => l.staffId === who && l.action === 'assign');
      if (entry) await addUnacked(redis, who, { id: ackIdOf(entry), t: entry.t, by, ...(line ? { name: line.name } : {}) });
    }
    return NextResponse.json({ ...(await rotaState(redis)), done: { action: body.action, staffId: who } });
  }
  if (body.action === 'undo') {
    const e = await undo(redis);
    return NextResponse.json({ ...(await rotaState(redis)), undone: e });
  }
  return NextResponse.json({ error: 'invalid action' }, { status: 400 });
}
