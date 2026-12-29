import type { Redis } from '@upstash/redis';
import { NextResponse } from 'next/server';
import { isLegacyTenant, tenantOf } from './dispatch-tenant';

// 店舗ごとの機能の ON/OFF（2026-12-29〜。複数店舗対応 ③）
//   松下専用の連携は、ほかの店舗では初期状態ですべて OFF（ユーザー指定「連携は一旦なし。あとから追加できるように」）。
//   本部が店舗ごとに ON にできる（POST /api/platform/features）。松下は今までどおり全部 ON
export const FEATURES = {
  line: 'LINE当番（LINE 公式アカウント）',
  offdaysSheet: '公休表の取り込み（Google スプレッドシート）',
  places: '展示場（Google スプレッドシート）',
  inventory: '車両検索（在庫 CSV）',
  performance: '営業成績（販売管理）',
  reviews: '口コミのお願い（QR）',
  stockPage: 'お客様向け在庫ページ（QR）',
  president: '掲示板の「社長は何を考えているのか」（社長の写真）',
} as const;
export type Feature = keyof typeof FEATURES;
export type Features = Record<Feature, boolean>;
const KEY = 'dispatch:features';
const ALL = Object.keys(FEATURES) as Feature[];

export async function getFeatures(redis: Redis): Promise<Features> {
  if (isLegacyTenant(await tenantOf(redis))) return Object.fromEntries(ALL.map(f => [f, true])) as Features;
  const raw = await redis.get(KEY).catch(() => null);
  const saved = ((typeof raw === 'string' ? JSON.parse(raw) : raw) ?? {}) as Partial<Features>;
  return Object.fromEntries(ALL.map(f => [f, saved[f] === true])) as Features;
}

export async function setFeatures(redis: Redis, patch: unknown): Promise<Features> {
  const now = await getFeatures(redis);
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  for (const f of ALL) if (typeof p[f] === 'boolean') now[f] = p[f] as boolean;
  await redis.set(KEY, JSON.stringify(now));
  return now;
}

export async function hasFeature(redis: Redis, f: Feature): Promise<boolean> {
  return (await getFeatures(redis))[f];
}

export const featureOff = () => NextResponse.json({ error: 'この店舗では使えない機能です' }, { status: 403 });
