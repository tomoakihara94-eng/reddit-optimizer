import type { NextRequest } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import { getBaseRedis } from './dispatch-redis';
import { TENANT_TOKENS_KEY, isTenantId, scopedRedis } from './dispatch-tenant';

// 管理者の暗証番号をヘッダー X-Admin-Pin で照合
//   松下（店舗の鍵のない通信）: Vercel の環境変数 DISPATCH_ADMIN_PIN（今までどおり）
//   ほかの店舗（X-Tenant-Token あり）: その店舗の暗証番号（本部が設定。ハッシュだけ保存）。松下の暗証番号では入れない（2026-12-29〜）
//     10回続けて間違えたら15分止める
export const ADMIN_PIN_HASH_KEY = 'dispatch:admin_pin_hash';
const FAIL_KEY = 'dispatch:admin_fail';
export const pinHash = (tenant: string, pin: string) => createHash('sha256').update(`admin:${tenant}:${pin}`).digest('hex');

export async function isAdmin(req: NextRequest | Request): Promise<boolean> {
  const given = req.headers.get('x-admin-pin');
  const token = req.headers.get('x-tenant-token');
  if (!token) {
    const pin = process.env.DISPATCH_ADMIN_PIN;
    return !!pin && given === pin;
  }
  if (!given) return false;
  const base = getBaseRedis();
  const tenant = await base.hget<string>(TENANT_TOKENS_KEY, token);
  if (!tenant || !isTenantId(tenant)) return false;
  const r = scopedRedis(base, tenant);
  if (Number(await r.get(FAIL_KEY) ?? 0) >= 10) return false;
  const saved = await r.get<string>(ADMIN_PIN_HASH_KEY);
  const ok = !!saved && saved.length === 64 && timingSafeEqual(Buffer.from(saved), Buffer.from(pinHash(tenant, given)));
  if (ok) await r.del(FAIL_KEY);
  else await r.set(FAIL_KEY, Number(await r.get(FAIL_KEY) ?? 0) + 1, { ex: 900 });
  return ok;
}
