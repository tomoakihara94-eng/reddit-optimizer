import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { getPlaces, syncPlaces } from '@/lib/dispatch-places';

// HKSインセンの「展示場」タブの Apps Script 用（2026-12-02〜。ユーザー指定）
//   スプレッドシートが1日1回（と「差配 → 展示場を更新」メニュー）ここを読み、B 列に今の台数、表にない場所を下に足す
//   合言葉はヘッダー X-Sheet-Key ＝ Vercel の環境変数 DISPATCH_SHEET_KEY（台数を読むことしかできない。管理者の暗証番号とは別）
//   地図（緯度経度）は返さない（表に元から書いてあるため）
//   POST（2026-12-02〜）: 先に表を取り込み直してから（地図・別名・行の変更をアプリに反映し、台数も数え直す）同じものを返す。メニューの「展示場を更新」はこちら
async function respond(req: NextRequest, resync: boolean) {
  const key = process.env.DISPATCH_SHEET_KEY;
  if (!key || req.headers.get('x-sheet-key') !== key) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const redis = getRedis();
  const sync = resync ? await syncPlaces(redis) : null;
  const data = await getPlaces(redis);
  return NextResponse.json({
    countedAt: data?.countedAt ?? null,
    places: (data?.places ?? []).map(p => ({ name: p.name, count: p.count })),
    unknown: data?.unknown ?? [],
    withMap: (data?.places ?? []).filter(p => p.lat !== undefined || p.url).length,
    ...(sync?.error ? { syncError: sync.error } : {}),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export const GET = (req: NextRequest) => respond(req, false);
export const POST = (req: NextRequest) => respond(req, true);
