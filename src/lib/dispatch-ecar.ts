import type { Redis } from '@upstash/redis';
import { parseCsv } from './dispatch-offdays';
import { INVENTORY_KEY, type Car } from './dispatch-inventory';

// ecar（自社サイト www.ecar.co.jp）の在庫と、グーネットの在庫（在庫検索一覧）を結びつける（2026-12-02〜。ユーザー指定）
//   ecar の在庫 CSV（stock_sale_YYYYMMDD_hhmmss.csv）を取り込み、「統合」で1台ずつ組み合わせる
//   2つに共通の ID はない（ecar は車両ID、グーネットは在庫ID・管理用番号）ので、車種・価格・支払総額・年式・走行距離・色・グレードで点数をつけ、
//   点数の高い組から1対1で決める（ユーザーの「個車データ統合」Excel と同じ考え方）
//   ecar の車のページ: https://www.ecar.co.jp/{メーカーURL}_{車両ID}.html（2026-12-02 確認）
export const ECAR_STOCK_KEY = 'dispatch:ecar_stock';   // JSON: EcarCar[]（取り込むたびに入れ替え）
export const ECAR_MATCH_KEY = 'dispatch:ecar_match';   // ハッシュ: グーネットの在庫ID → JSON EcarLink
export const ECAR_META_KEY = 'dispatch:ecar_meta';     // JSON: { stockAt, stockCount, matchAt?, levels? }

export type EcarCar = {
  id: string; makerUrl: string; model: string; grade: string; year: number | null; km: number | null;
  color: string; price: number | null; total: number | null;
};
export type Level = '高' | '中' | '要確認';
export type EcarLink = { id: string; url: string; score: number; level: Level };

export const ecarUrl = (c: Pick<EcarCar, 'id' | 'makerUrl'>) => `https://www.ecar.co.jp/${c.makerUrl}_${c.id}.html`;

const num = (s: string | undefined) => {
  const m = /-?\d+(\.\d+)?/.exec((s ?? '').normalize('NFKC').replace(/,/g, ''));
  return m ? Number(m[0]) : null;
};
// 比べるための正規化（全角→半角、空白・記号を消して大文字に）
export const norm = (s: string | undefined) => (s ?? '').normalize('NFKC').replace(/[\s・\-ー－‐:：/／()（）]/g, '').toUpperCase();

// ecar の在庫 CSV。在庫で公開中の車だけ（売約・非公開は外す）
export function parseStockSale(text: string): EcarCar[] | null {
  const rows = parseCsv(text);
  const h = rows[0]?.map(c => c.trim()) ?? [];
  const i = (name: string) => h.indexOf(name);
  if (i('車両ID') < 0 || i('モデル名') < 0) return null;
  const get = (r: string[], name: string) => (i(name) >= 0 ? (r[i(name)] ?? '').trim() : '');
  return rows.slice(1).filter(r => r.length > 10 && get(r, '車両ID')).filter(r => get(r, '在庫状態') !== '売約' && get(r, '掲載状態') !== '非公開').map(r => ({
    id: get(r, '車両ID'), makerUrl: get(r, 'メーカーURL'), model: get(r, 'モデル名'), grade: get(r, 'グレード'),
    year: num(get(r, '年式')), km: num(get(r, '走行距離')), color: get(r, '車体色'),
    price: num(get(r, '本体価格（万円）')), total: num(get(r, '支払総額（万円）')),
  }));
}

// 2つの文字列に共通する一番長い部分の長さ
export function commonLen(a: string, b: string): number {
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++;
    if (k > best) best = k;
  }
  return best;
}

// グーネット側の数字（「585万円」「351K」「2025年」）
const gooKm = (s: string) => { const n = num(s); return n === null ? null : /万/.test(s) ? n * 10000 : n; };

// 1組の点数（最大 21 点）。車種が合わなければ null（組まない）
export function scorePair(e: EcarCar, g: Pick<Car, 'model' | 'grade' | 'year' | 'mileage' | 'color' | 'price' | 'total'>): number | null {
  const em = norm(e.model).replace(/4WD|2WD/g, ''), gm = norm(g.model);
  let s = 0;
  if (em === gm) s += 6;
  else if (em && gm && (em.includes(gm) || gm.includes(em))) s += 4; // スペーシアギア／スペーシア など
  else if (gm && norm(e.grade).includes(gm)) s += 5;                // OEM 車はグレード欄に車名
  else if (commonLen(em, gm) >= 4) s += 3;                            // NT100クリッパー／クリッパートラック など
  else return null;
  const gp = num(g.price), gt = num(g.total), gy = num(g.year), gk = gooKm(g.mileage);
  if (e.price !== null && gp !== null) { const d = Math.abs(e.price - gp); s += d < 0.05 ? 4 : d <= 1 ? 3 : d <= 5 ? 1.5 : 0; }
  if (e.total !== null && gt !== null) { const d = Math.abs(e.total - gt); s += d <= 0.15 ? 3 : d <= 0.6 ? 2.5 : d <= 1 ? 2 : d <= 5 ? 1 : 0; }
  if (e.year !== null && gy !== null) { const d = Math.abs(e.year - gy); s += d === 0 ? 2 : d === 1 ? 1 : 0; }
  if (e.km !== null && gk !== null) { const d = Math.abs(e.km - gk); s += d <= Math.max(30, gk * 0.05) ? 2 : d <= Math.max(300, gk * 0.2) ? 1 : 0; }
  // 色: 同じ車種・価格の兄弟車（色違い）を見分ける決め手なので重め
  const ec = norm(e.color), gc = norm(g.color);
  if (ec && gc) s += ec === gc ? 3 : (ec.includes(gc) || gc.includes(ec)) ? 2 : commonLen(ec, gc) >= 3 ? 1 : 0;
  if (e.grade && norm(g.grade) && norm(e.grade).startsWith(norm(g.grade))) s += 1;
  return s;
}

export const levelOf = (score: number): Level => (score >= 15 ? '高' : score >= 12 ? '中' : '要確認');
const MIN_SCORE = 9; // これ未満は組まない（別の車の可能性が高い）

// 点数の高い組から1対1で決める。戻り値: グーネットの在庫ID → EcarLink
export function matchEcar(ecar: EcarCar[], goo: Car[]): Record<string, EcarLink> {
  const pairs: { e: number; g: number; s: number }[] = [];
  ecar.forEach((e, ei) => goo.forEach((g, gi) => { const s = scorePair(e, g); if (s !== null && s >= MIN_SCORE) pairs.push({ e: ei, g: gi, s }); }));
  pairs.sort((a, b) => b.s - a.s);
  const usedE = new Set<number>(), usedG = new Set<number>(), out: Record<string, EcarLink> = {};
  for (const p of pairs) {
    if (usedE.has(p.e) || usedG.has(p.g)) continue;
    usedE.add(p.e); usedG.add(p.g);
    const e = ecar[p.e];
    // ほぼ同じ点数の別の ecar 車がある（色・価格まで同じ兄弟車）なら、どちらか決めきれないので「要確認」
    const twin = pairs.some(q => q.g === p.g && q.e !== p.e && q.s >= p.s - 0.5);
    out[goo[p.g].stockId] = { id: e.id, url: ecarUrl(e), score: p.s, level: twin ? '要確認' : levelOf(p.s) };
  }
  return out;
}

export async function saveEcarStock(redis: Redis, cars: EcarCar[]) {
  await redis.set(ECAR_STOCK_KEY, JSON.stringify(cars));
  const meta = { ...(((await redis.get(ECAR_META_KEY)) ?? {}) as object), stockAt: Date.now(), stockCount: cars.length };
  await redis.set(ECAR_META_KEY, JSON.stringify(meta));
  return meta;
}

// 統合: 今の ecar 在庫とグーネット在庫を組み直して保存（全部入れ替え）
export async function runEcarMatch(redis: Redis) {
  const raw = await redis.get(ECAR_STOCK_KEY);
  const ecar = (typeof raw === 'string' ? JSON.parse(raw) : raw ?? []) as EcarCar[];
  const inv = ((await redis.hgetall(INVENTORY_KEY)) ?? {}) as Record<string, unknown>;
  const goo = Object.values(inv).flatMap(v => (typeof v === 'string' ? JSON.parse(v) : v) as Car[]);
  const links = matchEcar(ecar, goo);
  await redis.del(ECAR_MATCH_KEY);
  const entries = Object.entries(links);
  for (let i = 0; i < entries.length; i += 200) {
    await redis.hset(ECAR_MATCH_KEY, Object.fromEntries(entries.slice(i, i + 200).map(([k, v]) => [k, JSON.stringify(v)])));
  }
  const levels = { 高: 0, 中: 0, 要確認: 0 } as Record<Level, number>;
  for (const l of Object.values(links)) levels[l.level]++;
  const meta = {
    ...(((await redis.get(ECAR_META_KEY)) ?? {}) as object),
    matchAt: Date.now(), matched: entries.length, ecarOnly: ecar.length - entries.length, gooOnly: goo.length - entries.length, levels,
  };
  await redis.set(ECAR_META_KEY, JSON.stringify(meta));
  return meta;
}

export async function ecarLinksFor(redis: Redis, stockIds: string[]): Promise<Record<string, EcarLink>> {
  if (!stockIds.length) return {};
  const vals = (await redis.hmget(ECAR_MATCH_KEY, ...stockIds)) as Record<string, unknown> | null;
  const out: Record<string, EcarLink> = {};
  for (const [k, v] of Object.entries(vals ?? {})) if (v) out[k] = (typeof v === 'string' ? JSON.parse(v) : v) as EcarLink;
  return out;
}
