import { NextRequest, NextResponse, after } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { handleNewFriends, newFriendIds, rememberUserIds, verifyLineSignature } from '@/lib/dispatch-line';

// LINE 公式アカウント（Messaging API）の Webhook（2026-12-07〜）。LINE Developers の Webhook URL にここを登録する
//   署名（X-Line-Signature）を環境変数 LINE_CHANNEL_SECRET で確かめる。新規＝友だち追加（ブロック解除は除く）だけ振り分け待ちに
//   LINE には すぐ 200 を返し、振り分け役への通知などは返したあとに
export async function POST(req: NextRequest) {
  const secret = process.env.LINE_CHANNEL_SECRET;
  const body = await req.text();
  if (!secret || !verifyLineSignature(body, req.headers.get('x-line-signature'), secret)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 401 });
  }
  const data = JSON.parse(body || '{}') as { events?: Parameters<typeof newFriendIds>[0] };
  const uids = newFriendIds(data.events ?? []);
  if (uids.length) after(() => handleNewFriends(getRedis(), uids).catch(() => 0));
  // 名前を取れていない振り分け待ちのお客様からメッセージなどが届いたら、名前を取り直す（2026-12-08〜）
  const others = [...new Set((data.events ?? []).map(e => e.source?.userId).filter((u): u is string => !!u && !uids.includes(u)))];
  if (others.length) after(() => rememberUserIds(getRedis(), others).catch(() => {}));
  return NextResponse.json({ ok: true });
}
