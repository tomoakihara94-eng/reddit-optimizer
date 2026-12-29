import { NextRequest, NextResponse } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { getCommentaryStyles, setCommentaryStyles } from '@/lib/dispatch-commentary';

// 計算結果の実況の口調（2026-12-26〜）
//   GET  … ON の口調（だれでも。計算結果を出すアプリが読む）。空なら実況なし
//   POST { styles } … 管理者だけ
export async function GET() {
  return NextResponse.json({ styles: await getCommentaryStyles(getRedis()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { styles?: unknown };
  return NextResponse.json({ styles: await setCommentaryStyles(getRedis(), body.styles) });
}
