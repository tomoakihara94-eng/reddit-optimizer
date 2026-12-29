import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { buildPerformance, getPerformance, syncPerformance, type Row } from '@/lib/dispatch-performance';
import { getStaff } from '@/lib/dispatch-redis';
import { getMonthOffdays } from '@/lib/dispatch-offdays';
import { KIOSK_NAMES } from '@/lib/dispatch-config';
import { isLegacyTenant, tenantOf } from '@/lib/dispatch-tenant';
import { jstDate } from '@/lib/dispatch-result';

// 営業成績（2026-12-06〜）。1日1回取り込んだもの（src/lib/dispatch-performance.ts）を返す。営業のスマホ（X-Device-Token）か管理者だけ
//   まだ一度も取り込んでいなければ、その場で1回取り込む。管理者は ?refresh=1 で今すぐ取り込み直せる
//   返すもの: rows（そのまま）と、アプリ用に1人ずつまとめたもの（people。着地予想つき）
export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'performance'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  const admin = (await isAdmin(req));
  if (!admin && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let data = await getPerformance(redis);
  if (!data || (admin && new URL(req.url).searchParams.get('refresh') === '1')) {
    const r = await syncPerformance(redis);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
    data = await getPerformance(redis);
  }
  const legacy = isLegacyTenant(await tenantOf(redis)); // 受付用の名前は松下だけ
  const staff = (await getStaff(redis)).map(s => ({ id: s.id, name: s.name, ...(legacy && KIOSK_NAMES[s.id] ? { kioskName: KIOSK_NAMES[s.id] } : {}) }));
  const offdays = await getMonthOffdays(redis, jstDate(Date.now()).slice(0, 7)).catch(() => ({}));
  const view = buildPerformance((data?.rows ?? []) as Row[], staff, offdays);
  return NextResponse.json({ ...data, ...view }, { headers: { 'Cache-Control': 'no-store' } });
}
