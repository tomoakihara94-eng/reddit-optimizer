import type { Redis } from '@upstash/redis';
import { EXPO_TOKENS_KEY, getStaff } from './dispatch-redis';
import { offStaffOn } from './dispatch-offdays';
import { jstDate } from './dispatch-result';
import { isQuietHours } from './dispatch-config';
import { createHash, createHmac, timingSafeEqual } from 'crypto';

// LINE当番（2026-12-06〜。ユーザー指定）。お店の LINE 公式アカウントに新規の通知が来たら、紙の円盤（くるくる回す当番表）の
//   黒矢印の人が担当、以降は時計回り。その日休みの人は飛ばす —— をアプリで
//   ・順番と矢印の位置はサーバーで1つだけ持つ（誰のスマホでも同じ「いまの担当」）
//   ・「いまの担当」= 矢印の位置から、今日公休でない最初の人（公休表＋本人の「今日：公休」）
//   ・「LINEの新規が来た！」で、いまの担当に決めて通知 → 矢印をその次へ。「1つ戻す」「飛ばす」も
//   ・押せるのは限られた人（ユーザー指定）: 管理者の暗証番号（差配者・管理者）か、管理者が選んだ営業の本人のスマホ
// LINE の通知音（2026-12-08 ユーザー指定。アプリ 1.1.91〜に入っている assets/line_notify.wav。古いアプリは iPhone の標準の音になる）
const LINE_SOUND = 'line_notify.wav';
export const LINE_ROTA_KEY = 'dispatch:line_rota'; // JSON: Rota
export const logKey = (date: string) => `dispatch:line_log:${date}`; // リスト（新しい順）: LogEntry
const LOG_TTL = 366 * 86400; // 1年（2026-12-07 ユーザー指定）
export const LINE_PENDING_KEY = 'dispatch:line_pending'; // JSON: Pending[]（振り分け待ち）
const LINE_SEEN_KEY = 'dispatch:line_seen';               // セット: 一度通知したお客様（LINE の userId のハッシュ）
const LINE_FRIENDS_KEY = 'dispatch:line_friends';         // セット: 友だち追加したが、まだメッセージを送っていないお客様（ハッシュ。2026-12-10〜）
// 振り分け役（2026-12-07 ユーザー指定）: 石神 → 休みなら基成 → 2人とも休みなら孝宏
export const SORTERS = ['ishigami', 'motonari', 'takahiro'];
// 振り分け役への通知は、振り分け役がポップアップの出るアプリ（1.1.89〜）にするまで止める（2026-12-07 ユーザー指定「石神さんが更新するまで通知を止めて」）
//   1.1.89 のアプリは、振り分け待ちがあると自動で GET /line を読む → 振り分け役のスマホから読まれたら再開（このキーが立つ）
const LINE_SORTER_READY_KEY = 'dispatch:line_sorter_ready';
export async function markSorterReady(redis: Redis) { await redis.set(LINE_SORTER_READY_KEY, String(Date.now())); }
const sorterReady = async (redis: Redis) => !!(await redis.get(LINE_SORTER_READY_KEY));

export type Rota = { order: string[]; index: number; pressers: string[] };
export type LogEntry = { t: number; staffId: string; action: 'assign' | 'skip'; by: string; prevIndex: number; lineName?: string; pendingId?: string };
// userId: 名前を取り直すために、振り分け待ちの間だけ持つ（振り分け・外すで消える）。名前を取れなかったときは name が FALLBACK_NAME
export type Pending = { id: string; t: number; name: string; uid: string; userId?: string };
const FALLBACK_NAME = 'LINE のお客様';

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

export async function rotaState(redis: Redis, now = Date.now(), date?: string) {
  const r = await getRota(redis);
  const off = new Set(await offStaffOn(redis, now));
  const cur = currentOf(r, off);
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : jstDate(now);
  const log = await withAcks(redis, (((await redis.lrange(logKey(day), 0, 199)) ?? []) as unknown[]).map(x => (typeof x === 'string' ? JSON.parse(x) : x) as LogEntry));
  return {
    order: r.order, index: r.index, pressers: r.pressers,
    current: cur?.staffId ?? null, upcoming: upcomingOf(r, off), offToday: r.order.filter(id => off.has(id)),
    date: day, log, pending: (await getPending(redis)).map(({ userId: _u, uid: _h, ...p }) => p), sorter: sorterOf(off), sorters: SORTERS,
  };
}

// 振り分け役（休みでない最初の人）
export const sorterOf = (off: Set<string>) => SORTERS.find(id => !off.has(id)) ?? null;

// 「回す」で使う振り分け待ち。pendingId があればその人、なければいちばん古い人（2026-12-10〜 ユーザー指定。
//   手の「LINEの新規が来た！」で回したのに振り分け待ちが残り、1時間後の知らせ直しが振り分け役に届いていた）。なければ undefined
export function pendingForAssign(list: Pending[], pendingId?: string): Pending | undefined {
  if (pendingId) return list.find(p => p.id === pendingId);
  return [...list].sort((a, b) => a.t - b.t)[0];
}

export async function getPending(redis: Redis): Promise<Pending[]> {
  const raw = await redis.get(LINE_PENDING_KEY);
  return raw ? ((typeof raw === 'string' ? JSON.parse(raw) : raw) as Pending[]) : [];
}
const savePending = (redis: Redis, p: Pending[]) => redis.set(LINE_PENDING_KEY, JSON.stringify(p));
export async function removePending(redis: Redis, id: string): Promise<Pending | null> {
  const list = await getPending(redis);
  const hit = list.find(p => p.id === id) ?? null;
  if (hit) await savePending(redis, list.filter(p => p.id !== id));
  return hit;
}

// 担当を決める（assign）／飛ばす（skip）。決めた人（飛ばした人）を返す
//   to: 当番の順以外の人を選んだとき（矢印は動かさない）。line: 振り分け待ちの LINE のお客様（記録に名前を残す）
export async function advance(redis: Redis, action: 'assign' | 'skip', by: string, now = Date.now(), opt: { to?: string; line?: Pending } = {}): Promise<string | null> {
  const r = await getRota(redis);
  const off = new Set(await offStaffOn(redis, now));
  const cur = currentOf(r, off);
  const target = opt.to ?? cur?.staffId;
  if (!target) return null;
  const entry: LogEntry = { t: now, staffId: target, action, by, prevIndex: r.index, ...(opt.line ? { lineName: opt.line.name, pendingId: opt.line.id } : {}) };
  // 当番の順どおり（いまの担当）に回したときだけ矢印を進める
  if (cur && target === cur.staffId) await saveRota(redis, { ...r, index: (cur.pos + 1) % r.order.length });
  const key = logKey(jstDate(now));
  await redis.lpush(key, JSON.stringify(entry));
  await redis.expire(key, LOG_TTL);
  return target;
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

// 担当になった人のスマホに知らせる（来店通知とは別。応答ボタンなし。通知OFFでも送る＝人が押した時だけなので）
//   夜間（19:00〜翌8:15）は送らない（2026-12-20 ユーザー指定「来店通知と同じく」）。朝いちばんにまとめて知らせる（lineMorningCall）
export async function notifyLineAssignee(redis: Redis, staffId: string, by: string, lineName?: string, now = Date.now()) {
  if (isQuietHours(now)) return false;
  const token = await redis.hget<string>(EXPO_TOKENS_KEY, staffId);
  if (!token) return false;
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify([{
      to: token, sound: LINE_SOUND, channelId: 'dispatch_visit', priority: 'high', interruptionLevel: 'time-sensitive', ttl: 3600,
      title: lineName ? `💬 LINE の新規：${lineName} 様` : '💬 LINE の新規お問い合わせ', body: `あなたが担当です（振り分け：${by}）。LINE 公式アカウントを確認してください`,
      data: { kind: 'line', staffId },
    }]),
  }).catch(() => null);
  return !!res?.ok;
}

// ─── LINE 公式アカウント（Messaging API）からの通知（2026-12-07〜） ───
//   新規 ＝ 友だち追加（follow）したお客様が、はじめてメッセージを送ってきたとき（2026-12-10〜 ユーザー指定「文章を送ったら反応」）
//     友だち追加の時点では覚えるだけ（LINE_FRIENDS_KEY）。ブロック解除（isUnblocked）は前からのお客様なので覚えない
//     友だち追加を見ていないお客様（この仕組みの前からの友だち）のメッセージは通知しない（ユーザー指定）
//   同じお客様は二度と通知しない（userId のハッシュを覚える。userId そのものは保存しない）
export function verifyLineSignature(body: string, signature: string | null, secret: string): boolean {
  if (!signature) return false;
  const mac = createHmac('sha256', secret).update(body).digest();
  const sig = Buffer.from(signature, 'base64');
  return sig.length === mac.length && timingSafeEqual(sig, mac);
}
const uidHash = (uid: string) => createHash('sha256').update(`line:${uid}`).digest('base64url').slice(0, 24);

type LineEvent = { type: string; source?: { userId?: string; type?: string }; follow?: { isUnblocked?: boolean }; message?: { type?: string }; timestamp?: number };
export function newFriendIds(events: LineEvent[]): string[] {
  return events.filter(e => e.type === 'follow' && !e.follow?.isUnblocked && e.source?.userId).map(e => e.source!.userId!);
}
// メッセージを送ってきたお客様（1対1のトークだけ。グループは除く）
export function messageSenderIds(events: LineEvent[]): string[] {
  return [...new Set(events.filter(e => e.type === 'message' && e.source?.userId && (e.source.type ?? 'user') === 'user').map(e => e.source!.userId!))];
}

// 友だち追加 → 覚えるだけ（まだ通知しない）。もう通知したお客様は覚えない
export async function rememberNewFriends(redis: Redis, uids: string[]) {
  for (const uid of uids) {
    const h = uidHash(uid);
    if (await redis.sismember(LINE_SEEN_KEY, h)) continue;
    await redis.sadd(LINE_FRIENDS_KEY, h);
  }
}

// メッセージ → 友だち追加を覚えているお客様のはじめてのメッセージなら、振り分け待ちにして振り分け役に通知
export async function handleFriendMessages(redis: Redis, uids: string[], now = Date.now()): Promise<number> {
  const first: string[] = [];
  for (const uid of uids) if (await redis.srem(LINE_FRIENDS_KEY, uidHash(uid))) first.push(uid);
  return first.length ? handleNewFriends(redis, first, now) : 0;
}

async function lineProfileName(uid: string): Promise<string> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return FALLBACK_NAME;
  const res = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(uid)}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  const d = res?.ok ? await res.json().catch(() => null) as { displayName?: string } | null : null;
  return d?.displayName?.slice(0, 40) || FALLBACK_NAME;
}

// 名前を取れなかった振り分け待ちの名前を取り直す（2026-12-08〜。トークンを直したあとなど）。1分に1回まで
export async function refreshPendingNames(redis: Redis) {
  const list = await getPending(redis);
  const todo = list.filter(p => p.name === FALLBACK_NAME && p.userId);
  if (!todo.length || !(await redis.set('dispatch:line_name_retry', '1', { nx: true, ex: 60 }))) return;
  let changed = false;
  for (const p of todo) { const n = await lineProfileName(p.userId!); if (n !== FALLBACK_NAME) { p.name = n; changed = true; } }
  if (changed) await savePending(redis, list);
}
// 2026-12-08 ユーザー指定「この5件いったん消して」: userId を持っていない古い振り分け待ち（名前を取り直せない分）を1回だけ消す
export async function dropOldPendingOnce(redis: Redis) {
  if (!(await redis.set('dispatch:line_pending_cleanup_20261208', '1', { nx: true }))) return;
  const list = await getPending(redis);
  const keep = list.filter(p => p.userId);
  if (keep.length !== list.length) await savePending(redis, keep);
}

// 新しい友だちを振り分け待ちにして、振り分け役に知らせる。足した数を返す
export async function handleNewFriends(redis: Redis, uids: string[], now = Date.now()): Promise<number> {
  let added = 0;
  for (const uid of uids) {
    const h = uidHash(uid);
    if (!(await redis.sadd(LINE_SEEN_KEY, h))) continue; // もう知っているお客様
    const name = await lineProfileName(uid);
    const item: Pending = { id: `${now.toString(36)}${added}`, t: now, name, uid: h, userId: uid };
    await savePending(redis, [...(await getPending(redis)), item].slice(-50));
    added++;
    const off = new Set(await offStaffOn(redis, now));
    const sorter = sorterOf(off);
    if (sorter && (await sorterReady(redis))) await pushTo(redis, sorter, `💬 LINE 新規：${name} 様`, '振り分けてください（アプリの LINE当番）');
  }
  return added;
}

// 振り分け役への通知。夜間（19:00〜翌8:15）は送らない（2026-12-20 ユーザー指定）。振り分け待ちには入るので、朝いちばんに知らせる
async function pushTo(redis: Redis, staffId: string, title: string, body: string, now = Date.now()) {
  if (isQuietHours(now)) return false;
  const token = await redis.hget<string>(EXPO_TOKENS_KEY, staffId);
  if (!token) return false;
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify([{ to: token, sound: LINE_SOUND, channelId: 'dispatch_visit', priority: 'high', interruptionLevel: 'time-sensitive', ttl: 3600, title, body, data: { kind: 'line', staffId } }]),
  }).catch(() => null);
  return !!res?.ok;
}

// ─── 振り分け待ちの知らせ直し（2026-12-07〜。ユーザー指定「携帯を閉じていても石神さんにちゃんと」）───
//   通知は Expo push（アプリを閉じていても・画面ロック中でも届く。集中モード中でも出る time-sensitive）
//   それでも見落としに備えて、振り分けられないまま 1時間たったら、振り分け役にもう一度知らせる（/status のたびに確かめる。1件につき1回）
//   2026-12-08 ユーザー指定で 5分・15分 → 1時間に
const REMIND_AT_MIN = [60];
export async function remindLinePending(redis: Redis, now = Date.now()) {
  const pending = await getPending(redis);
  if (!pending.length) return;
  const off = new Set(await offStaffOn(redis, now));
  const sorter = sorterOf(off);
  if (!sorter || !(await sorterReady(redis))) return;
  if (isQuietHours(now)) return; // 夜間は知らせ直さない
  for (const p of pending) {
    if (isQuietHours(p.t)) continue; // 夜間に来た分は朝のまとめ（lineMorningCall）で知らせる
    for (const m of REMIND_AT_MIN) {
      if (now - p.t < m * 60_000) continue;
      if (!(await redis.set(`dispatch:line_remind:${p.id}:${m}`, '1', { nx: true, ex: 2 * 86400 }))) continue;
      await pushTo(redis, sorter, `💬 まだ振り分けていません：${p.name} 様`, `LINE の新規から${m >= 60 ? `${m / 60}時間` : `${m}分`}たちました。アプリの LINE当番で担当を決めてください`);
    }
  }
}

// 朝いちばんのまとめ（2026-12-20〜）。夜間（19:00〜翌8:15）は LINE の通知を送らないので、明けて最初の /status で1日1回だけ
//   振り分け役: 夜の間に来た振り分け待ちの件数 ／ 担当: 夜の間に担当になって、まだ「確認しました」を押していない件数
export async function lineMorningCall(redis: Redis, now = Date.now()) {
  if (isQuietHours(now)) return;
  if (!(await redis.set(`dispatch:line_morning:${jstDate(now)}`, '1', { nx: true, ex: 2 * 86400 }))) return;
  const since = now - 16 * 3600_000; // ゆうべ 19:00 より前は含めない（日中の分は知らせ直しが済んでいる）
  const night = (t: number) => t >= since && isQuietHours(t);
  const pending = (await getPending(redis)).filter(p => night(p.t));
  if (pending.length) {
    const sorter = sorterOf(new Set(await offStaffOn(redis, now)));
    if (sorter && (await sorterReady(redis))) {
      await pushTo(redis, sorter, `💬 夜の間に LINE の新規が ${pending.length}件`, `${pending.slice(0, 3).map(p => `${p.name} 様`).join('・')}${pending.length > 3 ? ' ほか' : ''}。アプリの LINE当番で振り分けてください`, now);
    }
  }
  const unacked = ((await redis.hgetall(LINE_UNACKED_KEY)) ?? {}) as Record<string, unknown>;
  for (const [staffId, raw] of Object.entries(unacked)) {
    const list = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Ack[];
    const n = list.filter(a => night(a.t)).length;
    if (!n) continue;
    const token = await redis.hget<string>(EXPO_TOKENS_KEY, staffId);
    if (!token) continue;
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify([{ to: token, sound: LINE_SOUND, channelId: 'dispatch_visit', priority: 'high', interruptionLevel: 'time-sensitive', ttl: 3600,
        title: `💬 夜の間に LINE の担当になりました（${n}件）`, body: 'アプリを開いて「確認しました」を押してください', data: { kind: 'line', staffId } }]),
    }).catch(() => null);
  }
}

// /status に載せる分（だれでも見られるので、お客様の名前は出さない。件数と振り分け役だけ）
export async function lineSummary(redis: Redis, off: string[]) {
  return { sorter: sorterOf(new Set(off)), pending: (await getPending(redis)).length, unacked: await unackedCounts(redis).catch(() => ({})) };
}

// ─── 担当の「確認しました」（2026-12-08〜。ユーザー指定）───
//   振り分け役が「◯◯さんに回す」→ 担当に通知 → 担当のアプリに「確認しました」ボタン → 押すと記録に「✓ 確認 hh:mm」
//   確認待ち: dispatch:line_unacked（ハッシュ: staffId → JSON Ack[]）。確認した時刻: dispatch:line_acks（ハッシュ: ackId → 時刻）
const LINE_UNACKED_KEY = 'dispatch:line_unacked';
const LINE_ACKS_KEY = 'dispatch:line_acks';
export type Ack = { id: string; t: number; name?: string; by: string };
export const ackIdOf = (e: Pick<LogEntry, 't' | 'staffId'>) => `${e.t.toString(36)}-${e.staffId}`;

export async function getUnacked(redis: Redis, staffId: string): Promise<Ack[]> {
  const raw = await redis.hget(LINE_UNACKED_KEY, staffId);
  return raw ? ((typeof raw === 'string' ? JSON.parse(raw) : raw) as Ack[]) : [];
}
export async function addUnacked(redis: Redis, staffId: string, a: Ack) {
  const list = [...(await getUnacked(redis, staffId)), a].slice(-20);
  await redis.hset(LINE_UNACKED_KEY, { [staffId]: JSON.stringify(list) });
}
export async function ack(redis: Redis, staffId: string, id: string, now = Date.now()): Promise<boolean> {
  const list = await getUnacked(redis, staffId);
  if (!list.some(a => a.id === id)) return false;
  await redis.hset(LINE_UNACKED_KEY, { [staffId]: JSON.stringify(list.filter(a => a.id !== id)) });
  await redis.hset(LINE_ACKS_KEY, { [id]: String(now) });
  return true;
}
// 記録に確認した時刻を付ける
export async function withAcks(redis: Redis, log: LogEntry[]): Promise<(LogEntry & { ackAt?: number })[]> {
  const ids = log.filter(l => l.action === 'assign').map(ackIdOf);
  if (!ids.length) return log;
  const vals = ((await redis.hmget(LINE_ACKS_KEY, ...ids).catch(() => null)) ?? {}) as Record<string, unknown>;
  return log.map(l => { const v = vals[ackIdOf(l)]; return v ? { ...l, ackAt: Number(v) } : l; });
}
// /status に載せる分: 確認待ちがある営業と件数（名前は出さない）
export async function unackedCounts(redis: Redis): Promise<Record<string, number>> {
  const all = ((await redis.hgetall(LINE_UNACKED_KEY)) ?? {}) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [id, v] of Object.entries(all)) { const n = ((typeof v === 'string' ? JSON.parse(v) : v) as Ack[]).length; if (n) out[id] = n; }
  return out;
}
