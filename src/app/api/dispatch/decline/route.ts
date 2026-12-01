import { NextRequest, NextResponse, after } from 'next/server';
import { getRedis, getStaff, pushText, EVENT_KEY, EXPO_TOKENS_KEY, type DispatchEvent } from '@/lib/dispatch-redis';
import { deviceCheck } from '@/lib/dispatch-tokens';
import { canDecline, declineReservation } from '@/lib/dispatch-decline';
import { sendVisitPush, repushToPending, gatedIdsNow, excludeOf } from '@/lib/dispatch-push';
import { getFastRules, repushTimesSec } from '@/lib/dispatch-fast';

export const runtime = 'nodejs';
export const maxDuration = 60; // 再通知（最大20秒後）まで関数を生かしておく

// 受付で担当に選ばれた営業の「いけない」→「はい」（2026-12-02〜）。POST { staffId, eventId, token? }
//   その回を全員に回し、いつもの来店と同じく計算で担当を決める（src/lib/dispatch-decline.ts）
export async function POST(req: NextRequest) {
  const { staffId, eventId, token } = await req.json().catch(() => ({})) as { staffId?: string; eventId?: string; token?: string };
  const redis = getRedis();
  const event = await redis.get<DispatchEvent>(EVENT_KEY);
  if (!staffId || !event || String(event.id) !== String(eventId) || !canDecline(event, staffId)) {
    return NextResponse.json({ error: 'cannot decline' }, { status: 400 });
  }
  if ((await deviceCheck(redis, staffId, token)) === 'other') return NextResponse.json({ error: 'not this device' }, { status: 403 });
  const staff = (await getStaff(redis)).find(s => s.id === staffId);
  if (!staff) return NextResponse.json({ error: 'unknown staff' }, { status: 400 });

  const open = await declineReservation(redis, event, staff);

  // 全員に通知（受付で担当を選ばなかった来店と同じ。断った人は「いけない」で止まっているので届かない）
  const tokens = (await redis.hgetall(EXPO_TOKENS_KEY)) ?? {};
  const { title, body } = pushText(open, 'first');
  await sendVisitPush(tokens, excludeOf([[staffId], '応答済み'], [await gatedIdsNow(open), '得意度・TELで遅らせ中']), title, body,
    { eventId: open.id, startedAt: open.startedAt, kind: open.kind, stage: '担当がいけない→全員' });

  const repushAt = repushTimesSec(await getFastRules(redis, open.kind)).map(s => s * 1000);
  after(async () => {
    let waited = 0;
    for (const delay of repushAt) {
      await new Promise(r => setTimeout(r, delay - waited + 300));
      waited = delay + 300;
      await repushToPending(open.id).catch(() => {});
    }
  });
  return NextResponse.json({ success: true });
}
