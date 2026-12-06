import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { getPerformance, syncPerformance } from '@/lib/dispatch-performance';

// 営業成績（2026-12-06〜）。1日1回取り込んだもの（src/lib/dispatch-performance.ts）を返す。営業のスマホ（X-Device-Token）か管理者だけ
//   まだ一度も取り込んでいなければ、その場で1回取り込む。管理者は ?refresh=1 で今すぐ取り込み直せる
export async function GET(req: NextRequest) {
  const redis = getRedis();
  const admin = isAdmin(req);
  if (!admin && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let data = await getPerformance(redis);
  if (!data || (admin && new URL(req.url).searchParams.get('refresh') === '1')) {
    const r = await syncPerformance(redis);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
    data = await getPerformance(redis);
  }
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
