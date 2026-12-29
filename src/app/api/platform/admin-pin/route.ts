import { NextRequest, NextResponse } from 'next/server';
import { getBaseRedis } from '@/lib/dispatch-redis';
import { platformKeyOk, setTenantAdminPin } from '@/lib/dispatch-platform';

// 本部: 店舗の管理者の暗証番号を設定（2026-12-29〜）。{ tenant, pin }（4〜12桁の数字）
export async function POST(req: NextRequest) {
  if (!platformKeyOk(req.headers.get('x-platform-key'))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => ({})) as { tenant?: string; pin?: string };
  try { await setTenantAdminPin(getBaseRedis(), String(b.tenant ?? ''), String(b.pin ?? '')); return NextResponse.json({ ok: true }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 400 }); }
}
