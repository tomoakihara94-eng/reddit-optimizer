import { NextRequest, NextResponse } from 'next/server';
import { getBaseRedis } from '@/lib/dispatch-redis';
import { platformKeyOk, setTenantFeatures } from '@/lib/dispatch-platform';

// 本部: 店舗の機能の ON/OFF（2026-12-29〜）。{ tenant, features: { line: true, … } }（書いたものだけ変える）
export async function POST(req: NextRequest) {
  if (!platformKeyOk(req.headers.get('x-platform-key'))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => ({})) as { tenant?: string; features?: unknown };
  try { return NextResponse.json({ features: await setTenantFeatures(getBaseRedis(), String(b.tenant ?? ''), b.features) }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 400 }); }
}
