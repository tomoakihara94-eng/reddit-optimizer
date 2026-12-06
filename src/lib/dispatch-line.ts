import type { Redis } from '@upstash/redis';
import { EXPO_TOKENS_KEY, getStaff } from './dispatch-redis';
import { offStaffOn } from './dispatch-offdays';
import { jstDate } from './dispatch-result';

// LINE当番（2026-12-06〜。ユーザー指定）。お店の LINE 公式アカウントに新規の通知が来たら、紙の円盤（くるくる回す当番表）の
//   黒矢印の人が担当、以降は時計回り。その日休みの人は飛ばす —— をアプリで
//   ・順番と矢印の位置はサーバーで1つだけ持つ（誰のスマホでも同じ「いまの担当」）
//   ・「いまの担当」= 矢印の位置から、今日公休でない最初の人（公休表＋本人の「今日：公休」）
//   ・「LINEの新規が来た！」で、いまの担当に決めて通知 → 矢印をその次へ。「1つ戻す」「飛ばす」も
//   ・押せるのは限られた人（ユーザー指定）: 管理者の暗証番号（差配者・管理者）か、管理者が選んだ営業の本人のスマホ
export const LINE_ROTA_KEY = 'dispatch:line_rota'; // JSON: Rota
const logKey = (date: string) => `dispatch:line_log:${date}`; // リスト（新しい順）: LogEntry
const LOG_TTL = 60 * 86400;

export type Rota = { order: string[]; index: number; pressers: string[] };
export type LogEntry = { t: number; staffId: string; action: 'assign' | 'skip'; by: string; prevIndex: number };

// 紙の円盤の順（2026-12-06 の写真。「弟」＝教徳）。矢印は「原」
export const DEFAULT_ROTA: Rota = {
  order: ['hara', 'yamato', 'kondo', 'omatsu', 'kyotoku', 'haraki', 'oba', 'ishiyama', 'takahiro', 'asakura', 'shinomi', 'kakizaki'],
  index: 0,
  pressers: [],
};

export async function getRota(redis: Redis): Promise<Rota> {
  const raw = await redis.get(LINE_ROTA_KEY);
  if (!raw) return { ...DEFAULT_ROTA };
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Rota;
}
const saveRota = (redis: Redis, r: Rota) => redis.set(LINE_ROTA_KEY, JSON.stringify(r));

// 矢印の位置から、休みでない最初の人（その位置も返す）。全員休みなら null
export function currentOf(r: Rota, off: Set<string>): { staffId: string; pos: number } | null {
  const n = r.order.length;
  for (let k = 0; k < n; k++) {
    const pos = (((r.index + k) % n) + n) % n;
    if (!off.has(r.order[pos])) return { staffId: r.order[pos], pos };
  }
  return null;
}

// 次に回る人たち（休みを飛ばして、いまの担当の次から）
export function upcomingOf(r: Rota, off: Set<string>, count = 4): string[] {
  const cur = currentOf(r, off);
  if (!cur) return [];
  const out: string[] = [];
  for (let k = 1; k < r.order.length && out.length < count; k++) {
    const id = r.order[(cur.pos + k) % r.order.length];
    if (!off.has(id)) out.push(id);
  }
  return out;
}

export async function rotaState(redis: Redis, now = Date.now()) {
  const r = await getRota(redis);
  const off = new Set(await offStaffOn(redis, now));
  const cur = currentOf(r, off);
  const log = (((await redis.lrange(logKey(jstDate(now)), 0, 49)) ?? []) as unknown[]).map(x => (typeof x === 'string' ? JSON.parse(x) : x) as LogEntry);
  return {
    order: r.order, index: r.index, pressers: r.pressers,
    current: cur?.staffId ?? null, upcoming: upcomingOf(r, off), offToday: r.order.filter(id => off.has(id)), log,
  };
}

// 担当を決める（assign）／飛ばす（skip）。決めた人（飛ばした人）を返す
export async function advance(redis: Redis, action: 'assign' | 'skip', by: string, now = Date.now()): Promise<string | null> {
  const r = await getRota(redis);
  const off = new Set(await offStaffOn(redis, now));
  const cur = currentOf(r, off);
  if (!cur) return null;
  const entry: LogEntry = { t: now, staffId: cur.staffId, action, by, prevIndex: r.index };
  await saveRota(redis, { ...r, index: (cur.pos + 1) % r.order.length });
  const key = logKey(jstDate(now));
  await redis.lpush(key, JSON.stringify(entry));
  await redis.expire(key, LOG_TTL);
  return cur.staffId;
}

// 1つ戻す（今日の最後の操作を取り消して、矢印を元の位置へ）
export async function undo(redis: Redis, now = Date.now()): Promise<LogEntry | null> {
  const raw = await redis.lpop(logKey(jstDate(now)));
  if (!raw) return null;
  const e = (typeof raw === 'string' ? JSON.parse(raw) : raw) as LogEntry;
  const r = await getRota(redis);
  await saveRota(redis, { ...r, index: e.prevIndex });
  return e;
}

// 管理者が順番・押せる人・矢印の位置を変える
export async function setRota(redis: Redis, patch: Partial<Rota>) {
  const ids = new Set((await getStaff(redis)).map(s => s.id));
  const r = await getRota(redis);
  const order = patch.order ? [...new Set(patch.order.filter(id => ids.has(id)))] : r.order;
  const pressers = patch.pressers ? [...new Set(patch.pressers.filter(id => ids.has(id)))] : r.pressers;
  let index = typeof patch.index === 'number' ? patch.index : r.index;
  if (patch.order && !patch.order.includes(r.order[r.index])) index = 0;
  else if (patch.order && typeof patch.index !== 'number') index = Math.max(0, order.indexOf(r.order[r.index]));
  index = order.length ? ((index % order.length) + order.length) % order.length : 0;
  const next = { order, pressers, index };
  await saveRota(redis, next);
  return next;
}

// 担当になった人のスマホに知らせる（来店通知とは別。応答ボタンなし。夜間・通知OFFでも送る＝人が押した時だけなので）
export async function notifyLineAssignee(redis: Redis, staffId: string, by: string) {
  const token = await redis.hget<string>(EXPO_TOKENS_KEY, staffId);
  if (!token) return false;
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify([{
      to: token, sound: 'raiten.wav', channelId: 'dispatch_visit', priority: 'high', interruptionLevel: 'time-sensitive', ttl: 3600,
      title: '💬 LINE の新規お問い合わせ', body: `あなたが担当です（LINE当番・押した人：${by}）。LINE 公式アカウントを確認してください`,
      data: { kind: 'line', staffId },
    }]),
  }).catch(() => null);
  return !!res?.ok;
}
