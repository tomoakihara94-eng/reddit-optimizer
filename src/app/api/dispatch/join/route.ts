import { NextRequest, NextResponse } from 'next/server';
import { getBaseRedis } from '@/lib/dispatch-redis';
import { joinWithCode } from '@/lib/dispatch-platform';

// 店舗に参加（2026-12-29〜）: { code } → { tenant, name, token }。アプリは token を保存し、以後の通信に X-Tenant-Token で付ける
//   今の松下の端末は参加しなくてよい（鍵のない通信は松下）
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({})) as { code?: string };
  const r = await joinWithCode(getBaseRedis(), String(b.code ?? ''));
  if (!r) return NextResponse.json({ error: '招待コードが違うか、期限が切れています' }, { status: 404 });
  return NextResponse.json(r, { headers: { 'Cache-Control': 'no-store' } });
}
