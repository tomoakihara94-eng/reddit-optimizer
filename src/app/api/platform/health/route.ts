import { NextResponse } from 'next/server';

// 本部の鍵（PLATFORM_KEY）が登録されているかだけを返す（値は返さない。2026-12-29〜）
export async function GET() {
  const key = process.env.PLATFORM_KEY;
  return NextResponse.json({ platformKey: !!key && key.length >= 16 }, { headers: { 'Cache-Control': 'no-store' } });
}
