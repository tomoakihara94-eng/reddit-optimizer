import type { Redis } from '@upstash/redis';
import { createHmac, randomBytes } from 'crypto';
import { tenantOf } from './dispatch-tenant';
import { INVENTORY_KEY, INVENTORY_META_KEY, gooUrlOf, type Car } from './dispatch-inventory';
import { ECAR_MATCH_KEY, type EcarLink } from './dispatch-ecar';
import { getPlaces, placeOfMemo } from './dispatch-places';

// お客様向けの在庫検索（2026-12-02〜。ユーザー指定）
//   店内の QR（営業アプリの「展示場」・受付 iPad）を読むと /dispatch/stock?t=… が開き、車種で探す → 色・年式・グレードで絞り込み・価格／走行距離で並べ替え
//   → 車を選ぶと ecar のページと、展示場所の地図（Google マップのピンだけ。社内の呼び名は出さない＝ユーザー指定）
//   QR のリンクは3時間で使えなくなる（ユーザー指定。店で読んだ人だけ。SNS などに出回っても見られない）
//   出す車: 展示場所の地図がある車だけ（2026-12-02 ユーザー指定）。台数・人気の車種もその中で数える
//   見せないもの: 管理用番号（社内メモ）・車台番号・在庫ID・掲載の有無など社内の欄
const SECRET_KEY = 'dispatch:stock_secret'; // 署名の鍵（最初に1回だけ作る。ここ以外では使わない）
export const STOCK_TTL_MS = 3 * 3600_000;
export const STOCK_PAGE = 'https://reddit-optimizer.vercel.app/dispatch/stock';

async function secret(redis: Redis): Promise<string> {
  const got = await redis.get<string>(SECRET_KEY);
  if (got) return got;
  const s = randomBytes(32).toString('hex');
  await redis.set(SECRET_KEY, s, { nx: true });
  return (await redis.get<string>(SECRET_KEY)) ?? s;
}
const sign = (s: string, exp: number) => createHmac('sha256', s).update(`stock:${exp}`).digest('base64url').slice(0, 22);

export async function issueStockToken(redis: Redis, now = Date.now()) {
  const exp = now + STOCK_TTL_MS;
  const t = `${exp.toString(36)}.${sign(await secret(redis), exp)}`;
  return { token: t, exp, url: `${STOCK_PAGE}?t=${t}` };
}

export async function checkStockToken(redis: Redis, t: string | null, now = Date.now()): Promise<'ok' | 'expired' | 'invalid'> {
  const m = /^([0-9a-z]+)\.([A-Za-z0-9_-]{22})$/.exec(t ?? '');
  if (!m) return 'invalid';
  const exp = parseInt(m[1], 36);
  if (sign(await secret(redis), exp) !== m[2]) return 'invalid';
  return now > exp ? 'expired' : 'ok';
}

// 車種名のゆれをそろえる（全角半角・ひらがな→カタカナ・空白や記号・大文字小文字）
export function kanaNorm(s: string): string {
  return (s ?? '').normalize('NFKC').replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[\s・\-ー－‐:：/／]/g, '').toUpperCase();
}

export type PublicCar = {
  id: string; maker: string; model: string; grade: string; gradeInfo: string; year: string; mileage: string; color: string;
  inspection: string; price: string; total: string; repair: string; door: string; displacement: string; fuel: string;
  features: string[]; catchCopy: string; gooUrl?: string; ecarUrl?: string; map?: { lat: number; lng: number };
  img?: string; // ecar の1枚目の写真（ecar と組めた車だけ。自社サイトの画像。2026-12-02〜）
  priceNum: number | null; kmNum: number | null; yearNum: number | null;
};

const num = (s: string) => { const m = /\d+(\.\d+)?/.exec((s ?? '').normalize('NFKC').replace(/,/g, '')); return m ? Number(m[0]) : null; };
const km = (s: string) => { const n = num(s); return n === null ? null : /万/.test(s) ? n * 10000 : n; };

// 在庫全体（インスタンスごとに、在庫の取り込み日時が変わるまで覚えておく）
// 店舗ごとに持つ（2026-12-29〜）
const caches = new Map<string, { version: string; cars: PublicCar[] }>();
async function allPublic(redis: Redis): Promise<PublicCar[]> {
  const meta = (await redis.get(INVENTORY_META_KEY)) as { at?: number } | null;
  const places = await getPlaces(redis);
  const version = `${meta?.at ?? 0}:${places?.at ?? 0}:${places?.countedAt ?? 0}`;
  const tenant = await tenantOf(redis);
  const cache = caches.get(tenant);
  if (cache?.version === version) return cache.cars;
  const inv = ((await redis.hgetall(INVENTORY_KEY)) ?? {}) as Record<string, unknown>;
  const cars = Object.values(inv).flatMap(v => (typeof v === 'string' ? JSON.parse(v) : v) as Car[]);
  const links = ((await redis.hgetall(ECAR_MATCH_KEY)) ?? {}) as Record<string, unknown>;
  // 展示場所（社内の呼び名）→ 地図。名前はお客様に出さない
  const toMap = new Map<string, { lat: number; lng: number }>();
  for (const p of places?.places ?? []) {
    if (p.lat === undefined || p.lng === undefined) continue;
    for (const n of [p.name, ...(p.aliases ?? [])]) toMap.set(n.normalize('NFKC').trim(), { lat: p.lat, lng: p.lng });
  }
  const out = cars.map((c, i): PublicCar => {
    const link = links[c.stockId] ? ((typeof links[c.stockId] === 'string' ? JSON.parse(links[c.stockId] as string) : links[c.stockId]) as EcarLink) : null;
    const place = placeOfMemo(c.memo);
    const map = place ? toMap.get(place.normalize('NFKC').trim()) : undefined;
    return {
      id: createHmac('sha256', 'stock-id').update(c.stockId || String(i)).digest('base64url').slice(0, 10), // 在庫ID は見せない
      maker: c.maker, model: c.model, grade: c.grade, gradeInfo: c.gradeInfo, year: c.year, mileage: c.mileage, color: c.color,
      inspection: c.inspection, price: c.price, total: c.total, repair: c.repair, door: c.door, displacement: c.displacement, fuel: c.fuel,
      features: c.features, catchCopy: c.catchCopy,
      ...(gooUrlOf(c) ? { gooUrl: gooUrlOf(c) } : {}), ...(link ? { ecarUrl: link.url, img: `https://www.ecar.co.jp/img_webp/${link.id}_1big.webp` } : {}), ...(map ? { map } : {}),
      priceNum: num(c.total) ?? num(c.price), kmNum: km(c.mileage), yearNum: num(c.year),
    };
  });
  // 展示場所の地図がない車はお客様に出さない（2026-12-02 ユーザー指定。お店で見つけられないため）
  const located = out.filter(c => c.map);
  caches.set(tenant, { version, cars: located });
  return located;
}

// 車種（メーカー名・グレードでも）で探す。並び替え・絞り込みはページ側
export async function searchStock(redis: Redis, q: string): Promise<PublicCar[]> {
  const k = kanaNorm(q);
  if (!k) return [];
  return (await allPublic(redis)).filter(c => kanaNorm(`${c.model}${c.maker}`).includes(k) || kanaNorm(c.grade).includes(k));
}

// よく見られそうな車種（在庫の多い順）。検索の前に「人気の車種」として出す
export async function popularModels(redis: Redis, n = 12): Promise<{ model: string; count: number }[]> {
  const counts = new Map<string, number>();
  for (const c of await allPublic(redis)) if (c.model) counts.set(c.model, (counts.get(c.model) ?? 0) + 1);
  return [...counts].map(([model, count]) => ({ model, count })).sort((a, b) => b.count - a.count).slice(0, n);
}

export async function stockCount(redis: Redis): Promise<number> {
  return (await allPublic(redis)).length;
}
