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
