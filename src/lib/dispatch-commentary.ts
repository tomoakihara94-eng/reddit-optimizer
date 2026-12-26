import type { Redis } from '@upstash/redis';

// 計算結果の実況の口調の ON/OFF（2026-12-26〜。ユーザー指定）。管理者画面「実況」で選ぶ
//   ON の口調の中から回ごとに選ぶ（アプリの lib/commentary.ts）。何も ON でなければ実況なし（初期値＝実況なし）
export const COMMENTARY_STYLES = ['kansai', 'shizuoka', 'keiba', 'soccer', 'hakata'] as const;
export type CommentaryStyle = typeof COMMENTARY_STYLES[number];
const KEY = 'dispatch:commentary_styles'; // JSON: CommentaryStyle[]

export async function getCommentaryStyles(redis: Redis): Promise<CommentaryStyle[]> {
  const raw = await redis.get(KEY);
  const list = (typeof raw === 'string' ? JSON.parse(raw) : raw) as unknown;
  return Array.isArray(list) ? COMMENTARY_STYLES.filter(s => list.includes(s)) : [];
}

export async function setCommentaryStyles(redis: Redis, styles: unknown): Promise<CommentaryStyle[]> {
  const list = Array.isArray(styles) ? COMMENTARY_STYLES.filter(s => styles.includes(s)) : [];
  await redis.set(KEY, JSON.stringify(list));
  return list;
}
