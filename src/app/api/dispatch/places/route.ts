import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { PLACES_SOURCE_KEY, getPlaces, syncPlaces, toCsvUrlSafe } from '@/lib/dispatch-places';

// 展示場（2026-12-02〜）
//   GET … 展示場所・台数・地図の一覧。営業のスマホ（X-Device-Token）か管理者だけ（敷地の場所なので公開しない）
//        管理者には取り込み元の URL も返す
//   POST（管理者）{ source?: string } … 取り込み元を保存して今すぐ取り込む
export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'places'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  const admin = (await isAdmin(req));
  if (!admin && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const data = await getPlaces(redis);
  return NextResponse.json({ at: data?.at ?? null, countedAt: data?.countedAt ?? null, places: data?.places ?? [], unknown: data?.unknown ?? [], ...(admin ? { source: await redis.get(PLACES_SOURCE_KEY) } : {}) },
    { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { source?: unknown };
  const redis = getRedis();
  if (!(await hasFeature(redis, 'places'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  if (typeof body.source === 'string') {
    const url = body.source.trim();
    if (url && !/^https:\/\/docs\.google\.com\/spreadsheets\//.test(url)) return NextResponse.json({ error: 'Google スプレッドシートの公開リンクを入れてください' }, { status: 400 });
    if (url) await redis.set(PLACES_SOURCE_KEY, toCsvUrlSafe(url)); else await redis.del(PLACES_SOURCE_KEY);
  }
  return NextResponse.json({ success: true, ...(await syncPlaces(redis)) });
}
