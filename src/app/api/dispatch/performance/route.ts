import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';

// 営業成績（2026-12-06〜。ユーザー指定）。社内の販売管理（car-auction-db.oowa-matsushita.workers.dev の #seiseki）と同じ数字を、
//   先方の共有 API（GET /api/shared/performance?from=YYYY-MM、ヘッダー x-api-key）から読む。鍵は Vercel の環境変数 MMS_API_KEY（大和さん発行）
//   営業のスマホ（X-Device-Token）か管理者だけ。先方への問い合わせは10分に1回まで（Redis に覚えておく）
const CACHE_KEY = (from: string) => `dispatch:performance:${from}`;
const API = 'https://car-auction-db.oowa-matsushita.workers.dev/api/shared/performance';

export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!isAdmin(req) && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const key = process.env.MMS_API_KEY;
  if (!key) return NextResponse.json({ error: 'MMS_API_KEY が未設定です' }, { status: 503 });
  // 既定は2か月前の月から（3か月分）
  const now = new Date(Date.now() + 9 * 3600_000);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
  const def = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const from = /^\d{4}-\d{2}$/.exec(new URL(req.url).searchParams.get('from') ?? '')?.[0] ?? def;

  const cached = await redis.get(CACHE_KEY(from));
  if (cached) return NextResponse.json({ from, cached: true, ...(typeof cached === 'string' ? JSON.parse(cached) : cached as object) }, { headers: { 'Cache-Control': 'no-store' } });
  const res = await fetch(`${API}?from=${from}`, { headers: { 'x-api-key': key } }).catch(() => null);
  if (!res || !res.ok) return NextResponse.json({ error: `販売管理から読めませんでした（${res?.status ?? '通信エラー'}）` }, { status: 502 });
  const body = await res.json().catch(() => null) as { rows?: unknown[] } | null;
  if (!body || !Array.isArray(body.rows)) return NextResponse.json({ error: '販売管理の返事の形が違います' }, { status: 502 });
  const out = { at: Date.now(), rows: body.rows };
  await redis.set(CACHE_KEY(from), JSON.stringify(out), { ex: 600 });
  return NextResponse.json({ from, cached: false, ...out }, { headers: { 'Cache-Control': 'no-store' } });
}
