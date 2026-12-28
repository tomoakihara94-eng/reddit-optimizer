import { NextResponse } from 'next/server';
import { getRedis, isStaffId, STAFF_CONDITIONS_KEY } from '@/lib/dispatch-redis';
import { STAFF_CONDITIONS } from '@/lib/dispatch-config';

// 来店通知の前に営業があらかじめ選んでおくコンディション（絶好調〜絶不調）
export async function POST(req: Request) {
  try {
    const { staffId, condition } = await req.json();
    // その店舗の営業か（2026-12-29〜 店舗ごとの名簿で確かめる。以前は最初からの営業だけで、足した営業は選べなかった）
    if (!(await isStaffId(staffId)) || !(condition in STAFF_CONDITIONS)) {
      return NextResponse.json({ error: 'invalid' }, { status: 400 });
    }
    await getRedis().hset(STAFF_CONDITIONS_KEY, { [staffId]: condition });
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
