import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { checkStockToken, popularModels, searchStock, stockCount } from '@/lib/dispatch-stock';

// お客様向け在庫検索（2026-12-02〜）。GET ?t=QR のリンクの印&q=車種（q なしは台数と人気の車種）
//   印が3時間を過ぎていれば 410（ページは「もう一度 QR を読んでください」）
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const redis = getRedis();
  const ok = await checkStockToken(redis, sp.get('t'));
  if (ok !== 'ok') return NextResponse.json({ error: ok }, { status: ok === 'expired' ? 410 : 401 });
  const q = (sp.get('q') ?? '').slice(0, 40);
  // q なし: 最初の画面用（在庫の台数と、在庫の多い車種）
  if (!q) return NextResponse.json({ total: await stockCount(redis), popular: await popularModels(redis) }, { headers: { 'Cache-Control': 'private, no-store' } });
  const cars = await searchStock(redis, q);
  return NextResponse.json({ cars: cars.slice(0, 200), total: cars.length }, { headers: { 'Cache-Control': 'private, no-store' } });
}
