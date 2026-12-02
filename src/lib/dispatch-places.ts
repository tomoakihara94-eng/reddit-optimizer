import type { Redis } from '@upstash/redis';
import { parseCsv, toCsvUrl } from './dispatch-offdays';
import { jstDate } from './dispatch-result';
import { INVENTORY_KEY, type Car } from './dispatch-inventory';

export const toCsvUrlSafe = (u: string) => toCsvUrl(u); // 「ウェブページ」形式の公開リンクも CSV に直す

// 展示場（2026-12-02〜。ユーザー指定）。HKSインセンの「展示場」タブ（A: 展示場所、B: 台数、C: 地図）を取り込み、アプリの「📍 展示場」で一覧と地図を出す
//   取り込み元: そのタブだけを「ウェブに公開 → CSV」にしたリンク（公休表と同じ。ファイル全体は公開しない）
//   取り込み: 1日1回（/status のたびに呼び、日本時間のその日の最初の1回）と、管理者の「今すぐ取り込む」（/dispatch/inventory）
//   台数（2026-12-02〜）: 表の B 列は使わず、グーネット在庫（管理用番号の「展示：◯◯」）から数え直す。D 列「別名」（「、」区切り）は本名に合算
//     数え直すのは: グーネット在庫を取り込んだとき・表を取り込んだとき。表にない表記は「表にない場所」として別に出す（新しい呼び方に気づけるように）
//   C 列: Google マップの「地図を埋め込む」の <iframe src="https://www.google.com/maps/embed?pb=…!2d経度!3d緯度…"> か、地図の URL
export const PLACES_SOURCE_KEY = 'dispatch:places_source'; // 公開 CSV の URL
export const PLACES_KEY = 'dispatch:places';               // JSON: PlacesData
const syncLock = (date: string) => `dispatch:places_sync:${date}`;

export type Place = { name: string; count: number | null; aliases?: string[]; lat?: number; lng?: number; url?: string };
export type PlacesData = { at: number; places: Place[]; unknown?: { name: string; count: number }[]; countedAt?: number; noPlace?: number };

// C 列から地図の場所を取り出す
export function mapOf(cell: string): Pick<Place, 'lat' | 'lng' | 'url'> {
  const c = (cell ?? '').trim();
  if (!c) return {};
  const src = /src=["']([^"']+)["']/i.exec(c)?.[1] ?? (/^https?:\/\//.test(c) ? c : '');
  if (!src) return {};
  const lng = /!2d(-?\d+(?:\.\d+)?)/.exec(src)?.[1], lat = /!3d(-?\d+(?:\.\d+)?)/.exec(src)?.[1];
  if (lat && lng) return { lat: Number(lat), lng: Number(lng) };
  const at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(src); // https://www.google.com/maps/place/…/@34.66,138.06,17z
  if (at) return { lat: Number(at[1]), lng: Number(at[2]) };
  return /^https?:\/\//.test(src) && !/\/maps\/embed/.test(src) ? { url: src } : {};
}

export function parsePlaces(csv: string): Place[] | null {
  const rows = parseCsv(csv);
  const hi = rows.findIndex(r => (r[0] ?? '').trim() === '展示場所');
  if (hi < 0) return null;
  return rows.slice(hi + 1).filter(r => (r[0] ?? '').trim()).map(r => {
    const n = Number((r[1] ?? '').replace(/[^\d.]/g, ''));
    const aliases = (r[3] ?? '').split(/[、,，\n]/).map(x => x.trim()).filter(Boolean);
    return { name: r[0].trim(), count: (r[1] ?? '').trim() && Number.isFinite(n) ? n : null, ...(aliases.length ? { aliases } : {}), ...mapOf(r[2] ?? '') };
  });
}

export async function syncPlaces(redis: Redis): Promise<{ at: number; count?: number; withMap?: number; error?: string }> {
  const url = await redis.get<string>(PLACES_SOURCE_KEY);
  if (!url) return { at: Date.now(), error: 'リンクが登録されていません' };
  try {
    const res = await fetch(url, { redirect: 'follow' });
    const text = await res.text();
    if (!res.ok || text.trimStart().startsWith('<')) return { at: Date.now(), error: `読み込めません（${res.status}）。「ウェブに公開」の CSV のリンクか確かめてください` };
    const places = parsePlaces(text);
    if (!places) return { at: Date.now(), error: '表の形が違います（A1 が「展示場所」の表か確かめてください）' };
    const out: PlacesData = { at: Date.now(), places };
    await redis.set(PLACES_KEY, JSON.stringify(out));
    const counted = await recountPlaces(redis);
    return { at: out.at, count: places.length, withMap: places.filter(p => p.lat !== undefined || p.url).length, ...(counted ? { unknown: counted.unknown?.length ?? 0 } : {}) };
  } catch (e) {
    return { at: Date.now(), error: String(e).slice(0, 120) };
  }
}

export async function syncPlacesDaily(redis: Redis, now = Date.now()) {
  if (!(await redis.get(PLACES_SOURCE_KEY))) return;
  if (await redis.set(syncLock(jstDate(now)), '1', { nx: true, ex: 2 * 86400 })) await syncPlaces(redis);
}

// 管理用番号から展示場所（「…展示：役バン　走行距離185」→「役バン」）
export const placeOfMemo = (memo: string) => /展示:\s*([^\s]+)/.exec((memo ?? '').normalize('NFKC'))?.[1] ?? null;

// 在庫の車を展示場所ごとに数える（本名・別名で表の行に寄せる）
export function countPlaces(places: Place[], memos: string[]) {
  const key = (s: string) => s.normalize('NFKC').trim();
  const toName = new Map<string, string>();
  for (const p of places) { toName.set(key(p.name), p.name); for (const a of p.aliases ?? []) toName.set(key(a), p.name); }
  const counts = new Map<string, number>(), unknown = new Map<string, number>();
  let noPlace = 0;
  for (const m of memos) {
    const raw = placeOfMemo(m);
    if (!raw) { noPlace++; continue; }
    const name = toName.get(key(raw));
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1); else unknown.set(raw, (unknown.get(raw) ?? 0) + 1);
  }
  return {
    places: places.map(p => ({ ...p, count: counts.get(p.name) ?? 0 })),
    unknown: [...unknown].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    noPlace,
  };
}

// 今のグーネット在庫で台数を数え直して保存（表がまだなければ何もしない）
export async function recountPlaces(redis: Redis): Promise<PlacesData | null> {
  const data = await getPlaces(redis);
  if (!data) return null;
  const inv = ((await redis.hgetall(INVENTORY_KEY)) ?? {}) as Record<string, unknown>;
  const memos = Object.values(inv).flatMap(v => ((typeof v === 'string' ? JSON.parse(v) : v) as Car[]).map(c => c.memo));
  if (!memos.length) return data;
  const r = countPlaces(data.places, memos);
  const out: PlacesData = { ...data, places: r.places, unknown: r.unknown, noPlace: r.noPlace, countedAt: Date.now() };
  await redis.set(PLACES_KEY, JSON.stringify(out));
  return out;
}

export async function getPlaces(redis: Redis): Promise<PlacesData | null> {
  const raw = await redis.get(PLACES_KEY);
  if (!raw) return null;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as PlacesData;
}
