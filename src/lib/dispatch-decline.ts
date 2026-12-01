import type { Redis } from '@upstash/redis';
import { EVENT_KEY, PRESSES_KEY, CONDITIONS_KEY, MUTES_KEY, MUTE_REASONS_KEY, resLabel, type DispatchEvent } from './dispatch-redis';
import { MUTE_DEFAULT_MIN } from './dispatch-config';
import { jstDate, resultsKey } from './dispatch-result';

// 受付で担当に選ばれた営業の「いけない」（2026-12-02〜。ユーザー指定）
//   対象: 予約している・ご指名で担当に選ばれた回（本日納車は対象外）。押せるのは選ばれた本人だけ、1回だけ
//   「はい」で: その回を「担当を選ばなかった来店」と同じにして全員に通知し、いつもの計算で担当を決める
//     ・同じ eventId のまま（受付 iPad の写真・画面がそのまま続く）。startedAt は今にする（締め切り・再通知の時刻のため）
//     ・選ばれていた人は「いけない」で応答した扱い（当選しない・再通知しない・結果に残る）。来店通知は「いけない」と同じ10分止める
//     ・受付で担当に決めたときの計算結果（mode reserved）は消し、決まったら普通の結果を残す
export function canDecline(event: DispatchEvent | null, staffId: string): event is DispatchEvent {
  return !!event && event.status === 'assigned' && !!event.kiosk && !event.declinedBy
    && event.reservation?.staffId === staffId && event.winner?.id === staffId && event.reservation?.kind !== 'delivery';
}

export async function declineReservation(redis: Redis, event: DispatchEvent, staff: { id: string; name: string; rank: string }, now = Date.now()) {
  const r = event.reservation!;
  // 受付で担当に決めたときの結果を消す
  const key = resultsKey(jstDate(event.startedAt));
  const list = ((await redis.lrange(key, 0, -1)) ?? []) as unknown[];
  for (const item of list) {
    const o = typeof item === 'string' ? JSON.parse(item) : item;
    if (String((o as { eventId?: string }).eventId) === String(event.id)) await redis.lrem(key, 1, typeof item === 'string' ? item : JSON.stringify(item));
  }
  await redis.del(`dispatch:finalize:${event.id}`); // 計算で決まったときにまた記録できるように

  const open: DispatchEvent = {
    ...event,
    status: 'active', startedAt: now, declinedBy: staff.id,
    reservation: { name: r.name, kind: r.kind ?? 'reserved' }, // 担当の指定を外す
    note: `${resLabel(r.kind)}の${r.name}様がご来店です。担当は応答ください。（${staff.name}さんは対応できません）`,
  };
  delete open.winner; delete open.eta;
  await redis.set(EVENT_KEY, open, { ex: 3600 });
  await redis.del(PRESSES_KEY);
  await redis.del(CONDITIONS_KEY);
  // 選ばれていた人は「いけない」で応答した扱い
  await redis.hset(PRESSES_KEY, { [`${staff.id}::${staff.name}::${staff.rank}`]: JSON.stringify({ t: now, r: '対応中' }) });
  await redis.hset(MUTES_KEY, { [staff.id]: now + MUTE_DEFAULT_MIN * 60_000 });
  await redis.hdel(MUTE_REASONS_KEY, staff.id);
  return open;
}
