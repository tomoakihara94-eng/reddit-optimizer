import { NextRequest, NextResponse } from 'next/server';
import { getRedis, getStaff } from '@/lib/dispatch-redis';
import { isAdmin } from '@/lib/dispatch-admin';
import { isRegisteredDevice } from '@/lib/dispatch-photo';
import { deviceCheck } from '@/lib/dispatch-tokens';
import { advance, getRota, notifyLineAssignee, rotaState, setRota, undo } from '@/lib/dispatch-line';

// LINE当番（2026-12-06〜。src/lib/dispatch-line.ts）
//   GET … いまの担当・次の人・今日休みで飛ばす人・今日の記録・順番・押せる人。営業のスマホか管理者
//   POST { action: 'assign' | 'skip' | 'undo', staffId?, token? } … 押せるのは管理者（暗証番号）か、押せる人に選ばれた営業の本人のスマホ
//   POST { action: 'config', order?, pressers?, index? } … 管理者だけ（順番・押せる人・矢印の位置）
export async function GET(req: NextRequest) {
  const redis = getRedis();
  if (!isAdmin(req) && !(await isRegisteredDevice(redis, req.headers.get('x-device-token')))) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  return NextResponse.json(await rotaState(redis), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const redis = getRedis();
  const body = await req.json().catch(() => ({})) as { action?: string; staffId?: string; token?: string; order?: string[]; pressers?: string[]; index?: number };
  const admin = isAdmin(req);

  if (body.action === 'config') {
    if (!admin) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    await setRota(redis, { ...(Array.isArray(body.order) ? { order: body.order } : {}), ...(Array.isArray(body.pressers) ? { pressers: body.pressers } : {}), ...(typeof body.index === 'number' ? { index: body.index } : {}) });
    return NextResponse.json(await rotaState(redis));
  }

  // 押した人（記録用）
  const staff = await getStaff(redis);
  let by = '差配者';
  if (!admin) {
    const r = await getRota(redis);
    if (!body.staffId || !r.pressers.includes(body.staffId)) return NextResponse.json({ error: 'not allowed' }, { status: 403 });
    if ((await deviceCheck(redis, body.staffId, body.token)) !== 'ok') return NextResponse.json({ error: 'not this device' }, { status: 403 });
    by = staff.find(s => s.id === body.staffId)?.name ?? body.staffId;
  }

  if (body.action === 'assign' || body.action === 'skip') {
    const who = await advance(redis, body.action, by);
    if (!who) return NextResponse.json({ error: '今日は全員お休みです' }, { status: 409 });
    if (body.action === 'assign') await notifyLineAssignee(redis, who, by);
    return NextResponse.json({ ...(await rotaState(redis)), done: { action: body.action, staffId: who } });
  }
  if (body.action === 'undo') {
    const e = await undo(redis);
    return NextResponse.json({ ...(await rotaState(redis)), undone: e });
  }
  return NextResponse.json({ error: 'invalid action' }, { status: 400 });
}
