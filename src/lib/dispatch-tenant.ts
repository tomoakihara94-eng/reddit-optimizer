import { AsyncLocalStorage } from 'node:async_hooks';
import type { Redis } from '@upstash/redis';

// 店舗（テナント）ごとにデータを分ける（2026-12-29〜。複数店舗への販売の ①データ分離）
//   設計メモ: https://claude.ai/artifact/7jAFVUv9p7XrLKkkVDVBV1
//   ・Redis のキーの先頭に店舗コードを付ける（`t:<店舗コード>:dispatch:…`）。サーバーのコードは getRedis() を通してしか Redis に触れない
//   ・松下モータース（matsushita）は、データを移すまで今のキー（先頭なし）のまま＝今の動作を変えない（移し方は設計メモの手順2〜3）
//   ・どの店舗の通信かは、リクエストごとに runWithTenant で決める（②ログインで端末のトークンから決める。今は全部 matsushita）
//   ・店舗コードの付いた Redis で使えるのは、キーを先頭に取るコマンドだけ。ほかは店舗をまたぐおそれがあるので止める
export const DEFAULT_TENANT = 'matsushita';
const LEGACY_TENANTS = new Set([DEFAULT_TENANT]); // 先頭なしの今のキーを使う店舗（データを移したら外す）

const store = new AsyncLocalStorage<string>();

export const isTenantId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,31}$/.test(id);

export function currentTenant(): string {
  return store.getStore() ?? DEFAULT_TENANT;
}

export function runWithTenant<T>(tenant: string, fn: () => T): T {
  if (!isTenantId(tenant)) throw new Error(`invalid tenant: ${String(tenant)}`);
  return store.run(tenant, fn);
}

export function keyFor(tenant: string, key: string): string {
  return LEGACY_TENANTS.has(tenant) ? key : `t:${tenant}:${key}`;
}

// Vercel Blob（受付の写真）の置き場所も店舗ごとに
export function blobPathFor(tenant: string, path: string): string {
  return LEGACY_TENANTS.has(tenant) ? path : `t/${tenant}/${path}`;
}

// 1つ目の引数がキーのコマンド（差配サーバーが使っているもの。2026-12-29 時点で全部）
export const KEY_FIRST = new Set([
  'get', 'set', 'hget', 'hset', 'hgetall', 'hdel', 'hmget', 'hincrby', 'expire',
  'lrange', 'lpush', 'rpush', 'ltrim', 'lrem', 'lpop', 'sadd', 'srem', 'sismember', 'smembers',
]);
// 引数が全部キーのコマンド
export const ALL_KEYS = new Set(['del', 'exists']);

export function scopedRedis(base: Redis, tenant: string): Redis {
  if (LEGACY_TENANTS.has(tenant)) return base;
  return new Proxy(base, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof v !== 'function') return v;
      if (KEY_FIRST.has(prop)) return (key: string, ...rest: unknown[]) => (v as (...a: unknown[]) => unknown).call(target, keyFor(tenant, key), ...rest);
      if (ALL_KEYS.has(prop)) return (...keys: string[]) => (v as (...a: unknown[]) => unknown).call(target, ...keys.map(k => keyFor(tenant, k)));
      // 店舗をまたぐおそれのあるコマンド（keys・scan・pipeline・eval など）は使わせない
      return () => { throw new Error(`redis.${prop} は店舗ごとのデータでは使えません`); };
    },
  });
}
