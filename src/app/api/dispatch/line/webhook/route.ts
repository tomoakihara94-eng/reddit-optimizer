import { NextRequest, NextResponse, after } from 'next/server';
import { getRedis } from '@/lib/dispatch-redis';
import { handleFriendMessages, messageSenderIds, newFriendIds, rememberNewFriends, verifyLineSignature } from '@/lib/dispatch-line';

// LINE 公式アカウント（Messaging API）の Webhook（2026-12-07〜）。LINE Developers の Webhook URL にここを登録する
//   署名（X-Line-Signature）を環境変数 LINE_CHANNEL_SECRET で確かめる
//   新規＝友だち追加（ブロック解除は除く）したお客様が、はじめてメッセージを送ってきたとき振り分け待ちに（2026-12-10〜）
//   LINE には すぐ 200 を返し、振り分け役への通知などは返したあとに
export async function POST(req: NextRequest) {
  const secret = process.env.LINE_CHANNEL_SECRET;
  const body = await req.text();
  if (!secret || !verifyLineSignature(body, req.headers.get('x-line-signature'), secret)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 401 });
  }
  const data = JSON.parse(body || '{}') as { events?: Parameters<typeof newFriendIds>[0] };
  const events = data.events ?? [];
  const friends = newFriendIds(events), senders = messageSenderIds(events);
  if (friends.length || senders.length) after(async () => {
    const redis = getRedis();
    await rememberNewFriends(redis, friends).catch(() => {});        // 先に覚える（同じ知らせに追加とメッセージが両方あっても）
    await handleFriendMessages(redis, senders).catch(() => 0);
  });
  return NextResponse.json({ ok: true });
}
