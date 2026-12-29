import { featureOff, hasFeature } from '@/lib/dispatch-features';
import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { INVENTORY_META_KEY, decodeCsv, findCars, findCarsByChassis, normalizeNo, parseInventory, saveInventory } from '@/lib/dispatch-inventory';
import { ECAR_STOCK_KEY, ecarLinksFor, runEcarMatch } from '@/lib/dispatch-ecar';
import { recountPlaces } from '@/lib/dispatch-places';

// 在庫検索（2026-11-26〜）
//   GET ?no=07-12 … その管理用番号の車（同じ番号が複数あれば全部）と最後の取り込み。営業のスマホ（X-Device-Token）か管理者だけ
//       ?chassis=1234 … 車台番号の下4桁で探す（2026-12-10〜）
//       ?no なしは最後の取り込みだけ
//   POST（管理者）本文は在庫検索一覧の CSV そのまま（Shift_JIS のままでよい）。全部入れ替え
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!(await hasFeature(redis, 'inventory'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  if (!(await isAdmin(req)) && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const params = new URL(req.url).searchParams;
  const no = normalizeNo(params.get('no') ?? '');
  const chassis = normalizeNo(params.get('chassis') ?? '');
  const meta = await redis.get(INVENTORY_META_KEY);
  if (!no && !chassis) return NextResponse.json({ meta }, { headers: { 'Cache-Control': 'no-store' } });
  if (chassis && !/^[0-9A-Z]{4}$/.test(chassis)) return NextResponse.json({ error: 'invalid chassis' }, { status: 400 });
  if (!chassis && !/^[0-9A-Z]+-[0-9A-Z]+$/.test(no)) return NextResponse.json({ error: 'invalid no' }, { status: 400 });
  const cars = chassis ? await findCarsByChassis(redis, chassis) : await findCars(redis, no);
  // ecar の車のページ（統合で組めた車だけ。2026-12-02〜）
  const links = await ecarLinksFor(redis, cars.map(c => c.stockId)).catch(() => ({} as Awaited<ReturnType<typeof ecarLinksFor>>));
  const withEcar = cars.map(c => (links[c.stockId] ? { ...c, ecarUrl: links[c.stockId].url, ecarLevel: links[c.stockId].level } : c));
  return NextResponse.json({ no: chassis || no, cars: withEcar, meta }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const buf = await req.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > 4_000_000) return NextResponse.json({ error: 'ファイルが空か、大きすぎます' }, { status: 400 });
  const parsed = parseInventory(decodeCsv(new Uint8Array(buf)));
  if (!parsed || parsed.cars.length === 0) {
    return NextResponse.json({ error: '在庫検索一覧の CSV ではないようです（「管理用番号」「車種」の列が見つからないか、車が0台）' }, { status: 400 });
  }
  const redis = getRedis();
  if (!(await hasFeature(redis, 'inventory'))) return featureOff(); // この店舗では使わない機能（2026-12-29〜）
  const meta = await saveInventory(redis, parsed.cars, parsed.exportedAt);
  // ecar の在庫が取り込んであれば、新しいグーネット在庫で統合し直す（新しく入った車も ecar と組めるように）
  const ecar = (await redis.exists(ECAR_STOCK_KEY)) ? await runEcarMatch(redis).catch(() => null) : null;
  await recountPlaces(redis).catch(() => null); // 展示場の台数も数え直す
  return NextResponse.json({ success: true, meta, ...(ecar ? { ecar } : {}) });
}
