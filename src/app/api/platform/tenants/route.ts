import { NextRequest, NextResponse } from 'next/server';
import { getBaseRedis } from '@/lib/dispatch-redis';
import { createTenant, listTenants, platformKeyOk } from '@/lib/dispatch-platform';

// 本部: 店舗の一覧・作成（2026-12-29〜）。X-Platform-Key（環境変数 PLATFORM_KEY、16文字以上）が必要。未設定なら使えない
export async function GET(req: NextRequest) {
  if (!platformKeyOk(req.headers.get('x-platform-key'))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  return NextResponse.json({ tenants: await listTenants(getBaseRedis()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  if (!platformKeyOk(req.headers.get('x-platform-key'))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => ({})) as { id?: string; name?: string };
  try { return NextResponse.json({ tenant: await createTenant(getBaseRedis(), String(b.id ?? ''), String(b.name ?? '')) }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 400 }); }
}
