import { Redis } from '@upstash/redis';
import { SALES_UNITS, STAFF, type StaffMember } from './dispatch-config';
import { headers } from 'next/headers';
import { DEFAULT_TENANT, TENANT_HEADER, TENANT_TOKENS_KEY, fixedTenant, isLegacyTenant, isTenantId, lazyTenantRedis, tenantOf } from './dispatch-tenant';

let _redis: Redis | null = null;

// いまの通信の店舗（テナント）のデータだけに触れる Redis（2026-12-29〜。src/lib/dispatch-tenant.ts）
//   松下モータース（既定）は今のキーのまま。ほかの店舗はキーの先頭に店舗コードが付く
//   店舗の決め方（②ログイン。2026-12-29〜）: runWithTenant で決めてあればそれ。なければ通信の X-Tenant-Token（店舗に参加した端末に
//   サーバーが渡した鍵）から。鍵がない通信（今の松下の端末・LINE・表計算からの取り込み）は松下。知らない鍵は松下に回さず、エラーにする
export function getBaseRedis(): Redis {
  if (!_redis) {
    _redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL!,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
    });
  }
  return _redis;
}

export function getRedis(): Redis {
  return lazyTenantRedis(getBaseRedis(), requestTenant);
}

const tokenCache = new Map<string, { tenant: string; at: number }>();
export async function requestTenant(): Promise<string> {
  const fixed = fixedTenant();
  if (fixed) return fixed;
  let token: string | null = null;
  try { token = (await headers()).get(TENANT_HEADER); } catch { /* 通信の外（テストなど）*/ }
  if (!token) return DEFAULT_TENANT;
  const hit = tokenCache.get(token);
  if (hit && Date.now() - hit.at < 60_000) return hit.tenant;
  const tenant = await getBaseRedis().hget<string>(TENANT_TOKENS_KEY, token);
  if (!tenant || !isTenantId(tenant)) throw new Error('unknown tenant token');
  tokenCache.set(token, { tenant, at: Date.now() });
  return tenant;
}

export type DispatchEvent = {
  id: string;
  startedAt: number;
  status: 'active' | 'assigned';
  dispatcherId?: string; // この回の差配者（当選対象外・通知対象外）
  customerType?: string; // お客様タイプ（差配者のみ。営業側には返さない）
  kind?: 'visit' | 'inquiry'; // 来店 / 問い合わせ（なければ来店）
  source?: string; // 問い合わせのサイト（カーセンサー等）
  line?: string;   // 問い合わせの内線（内線5等）
  dispatchedBy?: string; // 差配した人（来店）／電話を受けた人（問い合わせ）
  kiosk?: boolean;       // 入口の受付 iPad からお客様が押した来店（2026-11-19〜。写真あり）
  // 受付 iPad で担当につなぐお客様（2026-11-19〜）。kind: reserved=予約している／nominated=予約なしで担当を指名／delivery=本日納車
  reservation?: { name: string; staffId?: string; kind?: 'reserved' | 'nominated' | 'delivery' };
  eta?: { minutes: number; at: number }; // 受付の来店で、担当が「すぐ／◯分後に行きます」を押した（2026-11-24〜。受付 iPad に出す）
  note?: string;         // 共有事項（差配者が入力。営業全員に見せる）
  winner?: { id: string; name: string; rank: string };
  declinedBy?: string; // 受付で担当に選ばれた人が「いけない」→ 全員に回した（2026-12-02〜）。2回目は受けない
};

export const EVENT_KEY        = 'dispatch:event';
export const PRESSES_KEY      = 'dispatch:presses';
export const CONDITIONS_KEY   = 'dispatch:conditions';
export const STAFF_CONDITIONS_KEY = 'dispatch:staff_conditions'; // 来店前に選ぶコンディション（回をまたいで保持）
export const TOKENS_KEY       = 'dispatch:tokens';
export const EXPO_TOKENS_KEY  = 'dispatch:expo_tokens';
export const AFFINITY_KEY     = 'dispatch:affinity'; // staffId → { タイプ: 得意度(1〜10) }
export const MUTES_KEY        = 'dispatch:mutes'; // staffId → 通知を止める期限(ms)。「対応中（行けない）」で設定
export const SALES_UNITS_KEY  = 'dispatch:sales_units'; // staffId → 実績（台数）。管理者画面で入力
export const STAFF_NAMES_KEY  = 'dispatch:staff_names'; // staffId → 表示名。管理者が営業画面から変更
export const STAFF_ADDED_KEY   = 'dispatch:staff_added';   // staffId → 名前。アプリの「営業を追加」で足した人（2026-11-07〜）
export const STAFF_REMOVED_KEY = 'dispatch:staff_removed'; // staffId → 削除した時刻。最初からの営業も追加した営業も
export const INQUIRY_ONLY_KEY  = 'dispatch:inquiry_only';  // staffId → '1'。電話問い合わせの通知だけ受ける（本人が戻すまで）
export const MUTE_REASONS_KEY = 'dispatch:mute_reasons'; // staffId → 60分を超えて止めた理由
export const TEL_KEY          = 'dispatch:tel'; // staffId → TEL（1〜10）。問い合わせの得点に掛ける
export const NOTIFY_LOG_KEY   = 'dispatch:notify_log';

export async function getAffinityTable(redis: Redis = getRedis()): Promise<Record<string, Record<string, number>>> {
  const raw = (await redis.hgetall(AFFINITY_KEY)) ?? {};
  return Object.fromEntries(Object.entries(raw).map(([id, v]) =>
    [id, (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, number>]));
}

// 今、通知を止めている営業（期限切れは除く）。値は期限の時刻(ms)
export async function getActiveMutes(redis: Redis = getRedis()): Promise<Record<string, number>> {
  const raw = ((await redis.hgetall(MUTES_KEY)) ?? {}) as Record<string, unknown>;
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(raw).map(([id, v]) => [id, Number(v)] as const).filter(([, until]) => until > now),
  );
}

// 実績（台数）。管理者画面で入力した値を優先し、未入力の人は dispatch-config の初期値
export async function getSalesUnits(redis: Redis = getRedis()): Promise<Record<string, number>> {
  const raw = ((await redis.hgetall(SALES_UNITS_KEY)) ?? {}) as Record<string, unknown>;
  const saved = Object.fromEntries(Object.entries(raw).map(([id, v]) => [id, Number(v)]));
  return { ...(isLegacyTenant(await tenantOf(redis)) ? SALES_UNITS : {}), ...saved }; // 初期値は松下だけ
}

// スタッフ一覧（名前は変更分を反映）。ID は固定、名前だけ Redis で上書きできる
// 今いる営業 = 最初からの営業（dispatch-config の STAFF）＋ 追加した営業 − 削除した営業。名前は変更分で上書き
export async function getStaff(redis: Redis = getRedis()): Promise<StaffMember[]> {
  // 最初からの営業（STAFF）は松下だけ。ほかの店舗は管理画面で足した人だけ（2026-12-29〜）
  const base = isLegacyTenant(await tenantOf(redis).catch(() => DEFAULT_TENANT)) ? STAFF : [];
  try {
    const names   = ((await redis.hgetall(STAFF_NAMES_KEY)) ?? {}) as Record<string, string>;
    const added   = ((await redis.hgetall(STAFF_ADDED_KEY)) ?? {}) as Record<string, string>;
    const removed = ((await redis.hgetall(STAFF_REMOVED_KEY)) ?? {}) as Record<string, unknown>;
    const all: StaffMember[] = [...base, ...Object.entries(added).map(([id, name]) => ({ id, name: String(name), rank: 'B' as const }))];
    return all.filter(s => !(s.id in removed)).map(s => (names[s.id] ? { ...s, name: names[s.id] } : s));
  } catch {
    return [...base]; // Redis に届かないときは初期の名前
  }
}

export async function isStaffId(id: unknown, redis: Redis = getRedis()): Promise<boolean> {
  return typeof id === 'string' && (await getStaff(redis)).some(s => s.id === id);
}

// 電話問い合わせだけ受ける営業
export async function getInquiryOnly(redis: Redis = getRedis()): Promise<string[]> {
  return Object.keys(((await redis.hgetall(INQUIRY_ONLY_KEY)) ?? {}) as Record<string, unknown>);
}

// 通知を止めている人の理由（止めている人の分だけ）
export async function getActiveMuteReasons(redis: Redis = getRedis()): Promise<Record<string, string>> {
  const [mutes, reasons] = await Promise.all([
    getActiveMutes(redis),
    redis.hgetall(MUTE_REASONS_KEY).then(r => (r ?? {}) as Record<string, string>).catch(() => ({} as Record<string, string>)),
  ]);
  return Object.fromEntries(Object.entries(reasons).filter(([id]) => id in mutes));
}

// 問い合わせ用の TEL（1〜10）。未入力の人は 10 扱い（呼び出し側で）
export async function getTelTable(redis: Redis = getRedis()): Promise<Record<string, number>> {
  try {
    const raw = ((await redis.hgetall(TEL_KEY)) ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).map(([id, v]) => [id, Number(v)]));
  } catch {
    return {};
  }
}

// 得点で使う「タイプと得意度表」。問い合わせのときは TEL を得意度として扱う
// 即決定の「通知を遅らせる」判定用。問い合わせは TEL だけで判断する（得点は dispatch-result で 得意度×TEL）
export const TEL_TYPE = '__TEL__';
export function scoringContext(
  event: DispatchEvent, affinity: Record<string, Record<string, number>>, tel: Record<string, number>,
): { customerType?: string; affinity: Record<string, Record<string, number>> } {
  if (event.kind === 'inquiry') {
    return { customerType: TEL_TYPE, affinity: Object.fromEntries(Object.entries(tel).map(([id, v]) => [id, { [TEL_TYPE]: v }])) };
  }
  return { customerType: event.customerType, affinity };
}

// 通知本文に入れる共有事項（長いときは先頭だけ）
function noteLine(event: DispatchEvent) {
  if (!event.note) return '';
  const n = event.note.replace(/\s+/g, ' ');
  return `　📝${n.length > 40 ? n.slice(0, 40) + '…' : n}`;
}

// 通知のタイトルと本文（来店 / 問い合わせ）
// 受付の種類の言い方（通知・共有事項で共通）
export const resLabel = (k?: string) => (k === 'delivery' ? '本日ご納車' : k === 'nominated' ? 'ご指名' : 'ご予約');
const resIcon = (k?: string) => (k === 'delivery' ? '🚗' : k === 'nominated' ? '🙋' : '🗓');

export function pushText(event: DispatchEvent, round: 'first' | 'again' | 'keep'): { title: string; body: string } {
  if (event.kind === 'inquiry') {
    const where = [event.source, event.line].filter(Boolean).join('・') + (event.dispatchedBy ? `（受付：${event.dispatchedBy}）` : '');
    const title = round === 'keep' ? '📞 お問い合わせ（まだ担当なし）' : round === 'again' ? '📞 お問い合わせ（再通知）' : '📞 お問い合わせ';
    return { title, body: `${where}${noteLine(event)}　長押し・Apple Watch で応答を選べます` };
  }
  if (round === 'keep') return { title: '🚗 お客様がお待ちです', body: 'まだ担当が決まっていません。応答をお願いします' };
  // 受付で予約あり・本日納車・ご指名 →「本日ご納車の◯◯様がご来店です」（2026-11-26 ユーザー指定の文言）
  if (event.reservation && event.status === 'assigned') {
    return { title: `${resIcon(event.reservation.kind)} ${resLabel(event.reservation.kind)}の${event.reservation.name}様がご来店です`, body: 'お迎えをお願いします（受付 iPad）' };
  }
  // 受付で予約あり・担当がわからない → 全員へ（2026-11-26〜。文言はユーザー指定）
  if (event.kiosk && event.reservation) {
    return {
      title: `${resIcon(event.reservation.kind)} ${resLabel(event.reservation.kind)}の${event.reservation.name}様がご来店です${round === 'again' ? '（再通知）' : ''}`,
      body: '担当は応答ください。📷 アプリでお客様の写真を見られます',
    };
  }
  if (event.kiosk) return { title: round === 'again' ? '🚗 お客様来店（受付・再通知）' : '🚗 お客様来店（受付）', body: '📷 アプリでお客様の写真を見られます　長押し・Apple Watch で応答を選べます' };
  const by = event.dispatchedBy ? `差配：${event.dispatchedBy}　` : '';
  return { title: round === 'again' ? '🚗 お客様来店（再通知）' : '🚗 お客様来店', body: `${by}${noteLine(event).trim()}${event.note ? '　' : ''}長押し・Apple Watch で応答を選べます` };
}
