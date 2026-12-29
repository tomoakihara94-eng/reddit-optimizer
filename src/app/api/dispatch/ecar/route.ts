import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { decodeCsv } from '@/lib/dispatch-inventory';
import { ECAR_META_KEY, parseStockSale, runEcarMatch, saveEcarStock } from '@/lib/dispatch-ecar';

export const maxDuration = 60;

// ecar の在庫（2026-12-02〜）。すべて管理者のみ
//   GET … 最後の取り込み・統合の結果
//   POST（本文が CSV）… ecar の在庫 CSV（stock_sale_*.csv）を取り込んで、そのまま統合（グーネット在庫と組み合わせ）
//   POST ?match=1（本文なし）… 統合し直すだけ
export async function GET(req: NextRequest) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!(await hasFeature(getRedis(), 'inventory'))) return featureOff();
  return NextResponse.json({ meta: await getRedis().get(ECAR_META_KEY) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const redis = getRedis();
  if (!(await hasFeature(redis, 'inventory'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  if (new URL(req.url).searchParams.get('match') !== '1') {
    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 4_000_000) return NextResponse.json({ error: 'ファイルが空か、大きすぎます' }, { status: 400 });
    const cars = parseStockSale(decodeCsv(new Uint8Array(buf)));
    if (!cars || cars.length === 0) return NextResponse.json({ error: 'ecar の在庫 CSV（stock_sale）ではないようです（「車両ID」「モデル名」の列が見つからないか、車が0台）' }, { status: 400 });
    await saveEcarStock(redis, cars);
  }
  const meta = await runEcarMatch(redis);
  return NextResponse.json({ success: true, meta });
}
