import { randomBytes } from 'crypto';
import type { Redis } from '@upstash/redis';
import { DEFAULT_TENANT, TENANT_TOKENS_KEY, isTenantId, scopedRedis } from './dispatch-tenant';
import { ADMIN_PIN_HASH_KEY, pinHash } from './dispatch-admin';
import { setFeatures } from './dispatch-features';

// 本部（運営者＝有限会社松下モータース）のデータ（2026-12-29〜。設計メモ ②ログイン）
//   店舗をまたぐので先頭なしのキー（platform:*）。getBaseRedis() で読み書きする（店舗の Redis からは触れない）
//   店舗の作成・招待コードの発行は本部だけ（X-Platform-Key = 環境変数 PLATFORM_KEY）
//   スタッフの端末は招待コードで店舗に参加 → 端末ごとの鍵（X-Tenant-Token）をもらい、以後の通信に毎回付ける
export const TENANTS_KEY = 'platform:tenants';   // ハッシュ: 店舗コード → JSON { name, createdAt, active }
export const INVITES_KEY = 'platform:invites';   // ハッシュ: 招待コード → JSON { tenant, exp }
export type Tenant = { id: string; name: string; createdAt: number; active: boolean };

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 読み間違えやすい O0 I1 は使わない
const newCode = () => Array.from(randomBytes(8), b => CODE_CHARS[b % CODE_CHARS.length]).join('');

export async function listTenants(base: Redis): Promise<Tenant[]> {
  const raw = ((await base.hgetall(TENANTS_KEY)) ?? {}) as Record<string, unknown>;
  return Object.entries(raw).map(([id, v]) => ({ id, ...((typeof v === 'string' ? JSON.parse(v) : v) as Omit<Tenant, 'id'>) }));
}

export async function createTenant(base: Redis, id: string, name: string, now = Date.now()): Promise<Tenant> {
  if (!isTenantId(id) || id === DEFAULT_TENANT) throw new Error('店舗コードは英小文字・数字・ハイフンの2〜32文字（matsushita 以外）');
  if (!name.trim() || name.length > 40) throw new Error('店舗名は1〜40文字');
  if (await base.hget(TENANTS_KEY, id)) throw new Error('その店舗コードはもうあります');
  const t = { name: name.trim(), createdAt: now, active: true };
  await base.hset(TENANTS_KEY, { [id]: JSON.stringify(t) });
  return { id, ...t };
}

export async function issueInvite(base: Redis, tenant: string, days = 14, now = Date.now()): Promise<{ code: string; exp: number }> {
  if (!(await base.hget(TENANTS_KEY, tenant))) throw new Error('その店舗はありません');
  const code = newCode(), exp = now + Math.min(90, Math.max(1, days)) * 86400_000;
  await base.hset(INVITES_KEY, { [code]: JSON.stringify({ tenant, exp }) });
  return { code, exp };
}

// 招待コードで参加 → 端末の鍵。期限切れ・止めた店舗は不可。同じコードを店舗の全員が使える（期限まで）
export async function joinWithCode(base: Redis, code: string, now = Date.now()): Promise<{ tenant: string; name: string; token: string } | null> {
  const c = String(code ?? '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 8) return null;
  const raw = await base.hget(INVITES_KEY, c);
  const inv = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { tenant: string; exp: number } | null;
  if (!inv || inv.exp < now) return null;
  const traw = await base.hget(TENANTS_KEY, inv.tenant);
  const t = (typeof traw === 'string' ? JSON.parse(traw) : traw) as Omit<Tenant, 'id'> | null;
  if (!t?.active) return null;
  const token = randomBytes(24).toString('base64url');
  await base.hset(TENANT_TOKENS_KEY, { [token]: inv.tenant });
  return { tenant: inv.tenant, name: t.name, token };
}

export const platformKeyOk = (given: string | null) => {
  const key = process.env.PLATFORM_KEY;
  return !!key && key.length >= 16 && given === key;
};

// 店舗の管理者の暗証番号（4〜12桁の数字）。ハッシュだけ保存
export async function setTenantAdminPin(base: Redis, tenant: string, pin: string) {
  if (!(await base.hget(TENANTS_KEY, tenant))) throw new Error('その店舗はありません');
  if (!/^\d{4,12}$/.test(pin)) throw new Error('暗証番号は4〜12桁の数字');
  await scopedRedis(base, tenant).set(ADMIN_PIN_HASH_KEY, pinHash(tenant, pin));
}

// 店舗の機能の ON/OFF（本部）
export async function setTenantFeatures(base: Redis, tenant: string, patch: unknown) {
  if (!(await base.hget(TENANTS_KEY, tenant))) throw new Error('その店舗はありません');
  return setFeatures(scopedRedis(base, tenant), patch);
}

// 店舗名（参加した端末の画面に出す）
export async function tenantName(base: Redis, tenant: string): Promise<string | null> {
  const raw = await base.hget(TENANTS_KEY, tenant);
  const t = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { name?: string } | null;
  return t?.name ?? null;
}
