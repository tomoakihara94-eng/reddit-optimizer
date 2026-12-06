import type { Redis } from '@upstash/redis';
import { jstDate } from './dispatch-result';

// 営業成績（2026-12-06〜。ユーザー指定）。社内の販売管理（car-auction-db.oowa-matsushita.workers.dev の #seiseki）と同じ数字を、
//   先方の共有 API（GET /api/shared/performance?from=YYYY-MM、ヘッダー x-api-key）から読む。鍵は Vercel の環境変数 MMS_API_KEY（大和さん発行）
//   取り込みは1日1回（公休表と同じく、日本時間のその日の最初の /status のとき＝朝いちばんにアプリが開かれたとき。ユーザー指定）
//   from は2か月前の月（3か月分）
const API = 'https://car-auction-db.oowa-matsushita.workers.dev/api/shared/performance';
export const PERFORMANCE_KEY = 'dispatch:performance'; // JSON: { at, from, rows }
const syncLock = (date: string) => `dispatch:performance_sync:${date}`;

export function performanceFrom(now = Date.now()): string {
  const j = new Date(now + 9 * 3600_000);
  const d = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth() - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function syncPerformance(redis: Redis, now = Date.now()): Promise<{ ok: boolean; error?: string; count?: number }> {
  const key = process.env.MMS_API_KEY;
  if (!key) return { ok: false, error: 'MMS_API_KEY が未設定です' };
  const from = performanceFrom(now);
  const res = await fetch(`${API}?from=${from}`, { headers: { 'x-api-key': key } }).catch(() => null);
  if (!res || !res.ok) return { ok: false, error: `販売管理から読めませんでした（${res?.status ?? '通信エラー'}）` };
  const body = await res.json().catch(() => null) as { rows?: unknown[] } | null;
  if (!body || !Array.isArray(body.rows)) return { ok: false, error: '販売管理の返事の形が違います' };
  await redis.set(PERFORMANCE_KEY, JSON.stringify({ at: Date.now(), from, rows: body.rows }));
  return { ok: true, count: body.rows.length };
}

export async function syncPerformanceDaily(redis: Redis, now = Date.now()) {
  if (!process.env.MMS_API_KEY) return;
  if (await redis.set(syncLock(jstDate(now)), '1', { nx: true, ex: 2 * 86400 })) await syncPerformance(redis, now);
}

export async function getPerformance(redis: Redis): Promise<{ at: number; from: string; rows: unknown[] } | null> {
  const raw = await redis.get(PERFORMANCE_KEY);
  if (!raw) return null;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as { at: number; from: string; rows: unknown[] };
}

// ─── アプリに出す形（2026-12-06〜） ───
//   1人1枚: 名前・アプリの営業ID（名前で突き合わせ）・月ごとの小売／卸・今月の着地予想。小売（retail）が主（販売管理の画面と同じ）
//   着地予想 = 今月ここまでの小売 ÷ 今月ここまでの出勤日数 × 今月の出勤日数（公休表がある人は公休を除く。ない人は暦日）
export type Row = { month: string; staff: string; name: string; retail: number; wholesale: number; total: number };
export type PersonPerf = {
  name: string; staffId?: string;
  months: { month: string; retail: number; wholesale: number }[]; // 古い順
  current: number; forecast: number;
};

const nospace = (s: string) => (s ?? '').replace(/[\s　]/g, '');

// 販売管理の名前 → アプリの営業ID。受付用の名前（「馬塚 基成」）→ 名字（「浅倉」）→ 下の名前（「基成」「孝宏」）の順
export function matchStaff(row: Pick<Row, 'name' | 'staff'>, staff: { id: string; name: string; kioskName?: string }[]): string | undefined {
  const full = nospace(row.staff || row.name);
  const [sur, given] = (row.name ?? '').trim().split(/[\s　]+/);
  return staff.find(s => s.kioskName && nospace(s.kioskName) === full)?.id
    ?? staff.find(s => s.name === sur && !staff.some(o => o !== s && o.name === sur))?.id
    ?? (given ? staff.find(s => s.name === given)?.id : undefined);
}

export function buildPerformance(
  rows: Row[], staff: { id: string; name: string; kioskName?: string }[], offdays: Record<string, number[]>, now = Date.now(),
): { month: string; people: PersonPerf[]; months: string[] } {
  const today = jstDate(now); // YYYY-MM-DD
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const months = [...new Set(rows.map(r => r.month))].sort();
  const byPerson = new Map<string, Row[]>();
  for (const r of rows) { const k = nospace(r.staff || r.name); byPerson.set(k, [...(byPerson.get(k) ?? []), r]); }
  const people: PersonPerf[] = [...byPerson.values()].map(rs => {
    const name = rs.find(r => r.name)?.name ?? rs[0].staff;
    const staffId = matchStaff(rs[0], staff);
    const ms = months.map(m => { const r = rs.find(x => x.month === m); return { month: m, retail: r?.retail ?? 0, wholesale: r?.wholesale ?? 0 }; });
    const current = ms.find(m => m.month === month)?.retail ?? 0;
    const off = staffId ? new Set(offdays[staffId] ?? []) : new Set<number>();
    const workAll = Math.max(1, daysInMonth - off.size);
    const workSoFar = Math.max(1, day - [...off].filter(d => d <= day).length);
    const forecast = current > 0 ? Math.round((current / workSoFar) * workAll) : 0;
    return { name, ...(staffId ? { staffId } : {}), months: ms, current, forecast };
  });
  people.sort((a, b) => b.current - a.current || b.forecast - a.forecast);
  return { month, people, months };
}
