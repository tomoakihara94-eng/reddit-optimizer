import { NextRequest, NextResponse } from 'next/server';
import { getBaseRedis } from '@/lib/dispatch-redis';
import { issueInvite, platformKeyOk } from '@/lib/dispatch-platform';

// 本部: 店舗の招待コードを発行（2026-12-29〜）。{ tenant, days? }（1〜90日、初期14日）。スタッフはアプリの「店舗に参加」で入力
export async function POST(req: NextRequest) {
  if (!platformKeyOk(req.headers.get('x-platform-key'))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => ({})) as { tenant?: string; days?: number };
  try { return NextResponse.json(await issueInvite(getBaseRedis(), String(b.tenant ?? ''), Number(b.days) || 14)); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 400 }); }
}
