// 差配システムのテスト（npm test）。Redis はモックを使い、本番には触れない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { determineWinner, parsePresses, scoreBreakdown, type Press } from './dispatch-winner';
import { finalizeIfDecided, getResults, jstDate } from './dispatch-result';
import { isQuietHours, WINNER_MUTE_MIN } from './dispatch-config';

// ─── 共通 ───
const START = Date.UTC(2026, 9, 20, 3, 0); // 2026-10-20 12:00 JST
const after = (sec: number) => START + sec * 1000;
const event = (extra: object = {}) => ({ id: String(START), startedAt: START, status: 'active' as const, ...extra });
const press = (id: string, sec: number, response: Press['response']): Press =>
  ({ id, name: id, rank: 'B', time: after(sec), response });

// determineWinner は「30秒経過後」かを Date.now() で見るので、テスト中だけ時刻を固定する
function at<T>(ms: number, fn: () => T): T {
  const real = Date.now;
  Date.now = () => ms;
  try { return fn(); } finally { Date.now = real; }
}
async function atAsync<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => ms;
  try { return await fn(); } finally { Date.now = real; }
}

function mockRedis(init: Record<string, unknown> = {}) {
  const store: Record<string, any> = { ...init };
  const redis: any = {
    store,
    hgetall: async (k: string) => store[k] ?? null,
    get: async (k: string) => store[k] ?? null,
    hget: async (k: string, f: string) => store[k]?.[f] ?? null,
    hset: async (k: string, o: object) => { store[k] = { ...(store[k] ?? {}), ...o }; },
    set: async (k: string, v: unknown, o?: { nx?: boolean }) => {
      if (o?.nx && k in store) return null;
      store[k] = v;
      return 'OK';
    },
    rpush: async (k: string, v: string) => { (store[k] ??= []).push(v); },
    lrange: async (k: string) => store[k] ?? [],
    expire: async () => 1,
    del: async (k: string) => { delete store[k]; },
    hdel: async (k: string, ...f: string[]) => { for (const x of f) delete (store[k] ?? {})[x]; },
    sadd: async (k: string, m: string) => { const set: Set<string> = (store[k] ??= new Set()); const had = set.has(m); set.add(m); return had ? 0 : 1; },
    hincrby: async (k: string, f: string, n: number) => { const h = (store[k] ??= {}); h[f] = (Number(h[f]) || 0) + n; return h[f]; },
  };
  return redis;
}
const rawPress = (id: string, sec: number, r: string) => [`${id}::${id}::B`, JSON.stringify({ t: after(sec), r })];

// ─── 得点 ───
test('得点 =（応答 + コンディション + 実績×0.1）× 得意度×0.1', () => {
  const b = scoreBreakdown(press('asakura', 1, 'いくぜ'), { asakura: '好調' }, '軽自動車',
    { asakura: { '軽自動車': 8 } }, { asakura: 30 });
  assert.equal(b.responsePts, 40);
  assert.equal(b.conditionPts, 6);
  assert.equal(b.unitsPts, 3);
  assert.equal(b.base, 49);
  assert.equal(b.score, 39.2);
});

test('得意度・実績・コンディションが未設定なら 10 / 0 / 0 扱い', () => {
  const b = scoreBreakdown(press('nobody', 1, '今は無理かも'), {}, '普通車', {}, {});
  assert.equal(b.affinityLevel, 10);
  assert.equal(b.score, 10);
});

// ─── 当選者 ───
test('30秒以内に応答した人の中で最高得点が当選', () => {
  const w = at(after(40), () => determineWinner(event(), [press('a', 1, '今は無理かも'), press('b', 5, 'いくぜ')], {}, {}, {}));
  assert.equal(w?.id, 'b');
});

test('同点なら早押し', () => {
  const w = at(after(40), () => determineWinner(event(), [press('a', 5, '今は無理かも'), press('b', 1, '今は無理かも')], {}, {}, {}));
  assert.equal(w?.id, 'b');
});

test('「対応中」は当選しない。対応中だけなら当選なし', () => {
  const w1 = at(after(40), () => determineWinner(event(), [press('a', 1, '対応中'), press('b', 2, '今は無理かも')], {}, {}, {}));
  assert.equal(w1?.id, 'b');
  const w2 = at(after(40), () => determineWinner(event(), [press('a', 1, '対応中')], {}, {}, {}));
  assert.equal(w2, null);
});

test('30秒以内の応答が優先。誰もいなければ30秒後の最初の人', () => {
  const w1 = at(after(40), () => determineWinner(event(), [press('a', 2, '今は無理かも'), press('b', 35, 'いくぜ')], {}, {}, {}));
  assert.equal(w1?.id, 'a');
  const w2 = at(after(40), () => determineWinner(event(), [press('a', 38, '今は無理かも'), press('b', 35, '今は無理かも')], {}, {}, {}));
  assert.equal(w2?.id, 'b');
});

test('30秒たつまでは当選を決めない', () => {
  const w = at(after(20), () => determineWinner(event(), [press('a', 1, 'いくぜ')], {}, {}, {}));
  assert.equal(w, null);
});

test('お客様タイプ別の得意度で逆転する', () => {
  const presses = [press('a', 1, 'いくぜ'), press('b', 2, '今は無理かも')];
  const aff = { a: { '軽自動車': 2 } };
  const w = at(after(40), () => determineWinner(event({ customerType: '軽自動車' }), presses, {}, aff, {}));
  assert.equal(w?.id, 'b'); // a: 40×0.2=8 < b: 10
  const w2 = at(after(40), () => determineWinner(event({ customerType: '普通車' }), presses, {}, aff, {}));
  assert.equal(w2?.id, 'a');
});

test('押下データは旧形式（時刻の数値）も読める。応答は「いける」扱い。廃止した「普通」も「いける」', () => {
  const [p] = parsePresses({ 'ito::伊藤::B': after(3) });
  assert.equal(p.response, '行けたら行きたい');
  const [q] = parsePresses({ 'ito::伊藤::B': JSON.stringify({ t: after(3), r: '普通' }) });
  assert.equal(q.response, '行けたら行きたい');
  assert.equal(p.time, after(3));
});

// ─── 当選の確定と記録 ───
test('確定すると結果を1回だけ記録し、当選者の通知を30分止める', async () => {
  const redis = mockRedis({
    'dispatch:presses': Object.fromEntries([rawPress('oori', 2, 'いくぜ'), rawPress('ito', 3, '普通')]),
  });
  const now = after(40);
  const [w1, w2] = await atAsync(now, () => Promise.all([finalizeIfDecided(redis, event()), finalizeIfDecided(redis, event())]));
  assert.equal(w1?.id, 'oori');
  assert.equal(w2?.id, 'oori');
  const results = await getResults(redis, jstDate(START));
  assert.equal(results.length, 1, '同時に確定しても記録は1件');
  assert.equal(redis.store['dispatch:mutes'].oori, now + WINNER_MUTE_MIN * 60_000);
  assert.equal(redis.store['dispatch:mutes'].ito, undefined, '当選者以外は止めない');
  assert.equal(redis.store['dispatch:presses'], undefined);
});

test('管理者画面で入力した実績が、初期値より優先される', async () => {
  const redis = mockRedis({
    'dispatch:presses': Object.fromEntries([rawPress('asakura', 2, '普通'), rawPress('yamato', 3, '普通')]),
    'dispatch:sales_units': { yamato: 100 },
  });
  const w = await atAsync(after(40), () => finalizeIfDecided(redis, event()));
  assert.equal(w?.id, 'yamato'); // 初期値なら浅倉42台 > 大和3台
});

// ─── 夜間 ───
test('夜間（日本時間 19:00〜翌8:15）の判定', () => {
  const jst = (h: number, m: number) => Date.UTC(2026, 9, 20, h - 9, m);
  assert.equal(isQuietHours(jst(8, 14)), true);
  assert.equal(isQuietHours(jst(8, 15)), false);
  assert.equal(isQuietHours(jst(18, 59)), false);
  assert.equal(isQuietHours(jst(19, 0)), true);
  assert.equal(isQuietHours(jst(0, 0)), true);
});

// ─── アプリ向けの共通設定 ───
test('GET /config はアプリが使う一覧を返す（スタッフ・応答の表示名と点数・夜間）', async () => {
  const { GET } = await import('../app/api/dispatch/config/route');
  const body = await (await GET()).json();
  assert.ok(body.staff.length > 0);
  assert.ok(body.staff.every((s: { id: string; name: string }) => s.id && s.name));
  assert.deepEqual(body.responses.find((r: { value: string }) => r.value === '対応中'),
    { value: '対応中', label: 'いけない', points: -20 });
  assert.deepEqual(body.responses.map((r: { label: string; points: number }) => `${r.label}${r.points}`),
    ['いくぜ40', 'いける30', 'きびしい10', 'いけない-20']);
  assert.deepEqual(body.quiet, { start: { h: 19, m: 0 }, end: { h: 8, m: 15 } });
  assert.equal(body.windowSec, 30);
});

test('営業の名前は Redis の変更分で上書きされ、ID は変わらない', async () => {
  const { getStaff } = await import('./dispatch-redis');
  const staff = await getStaff(mockRedis({ 'dispatch:staff_names': { hara: '原田' } }));
  assert.equal(staff.find(s => s.id === 'hara')?.name, '原田');
  assert.equal(staff.find(s => s.id === 'asakura')?.name, '浅倉');
  assert.equal(staff.length, (await import('./dispatch-config')).STAFF.length);
});

// ─── 掲示板 ───
test('掲示板: 新しい順に並び、20件まで、削除できる', async () => {
  const { addPost, listPosts, deletePost } = await import('./dispatch-board');
  const store: Record<string, string[]> = {};
  const redis: any = {
    lpush: async (k: string, v: string) => { (store[k] ??= []).unshift(v); },
    rpush: async (k: string, ...v: string[]) => { (store[k] ??= []).push(...v); },
    ltrim: async (k: string, a: number, b: number) => { store[k] = (store[k] ?? []).slice(a, b + 1); },
    lrange: async (k: string, a: number, b: number) => (store[k] ?? []).slice(a, b + 1),
    del: async (k: string) => { delete store[k]; },
  };
  for (let i = 0; i < 22; i++) await addPost(redis, 'notice', `お知らせ${i}`, 1000 + i);
  const posts = await listPosts(redis, 'notice');
  assert.equal(posts.length, 20);
  assert.equal(posts[0].body, 'お知らせ21');
  assert.ok(await deletePost(redis, 'notice', posts[0].id));
  assert.equal((await listPosts(redis, 'notice'))[0].body, 'お知らせ20');
  assert.equal((await listPosts(redis, 'president')).length, 0, '欄は別々');
});

// ─── 即決定方式 ───
test('即決定: 36点以上はすぐ、33点以上は10秒後、30点以上は20秒後に決まる', async () => {
  const { DEFAULT_FAST_RULES: R } = await import('./dispatch-fast');
  const ev = event();
  const decide = (sec: number, presses: Press[]) =>
    at(after(sec), () => determineWinner(ev, presses, {}, {}, {}, R))?.id ?? null;
  // いくぜ40点 → 0秒からでも決定
  assert.equal(decide(2, [press('a', 1, 'いくぜ')]), 'a');
  // 行けたら行きたい30＋好調6 = 36 → すぐ決定（コンディションも点に入る）
  assert.equal(at(after(2), () => determineWinner(ev, [press('a', 1, '行けたら行きたい')], { a: '好調' }, {}, {}, R))?.id, 'a');
  // 34点（30＋絶好調8は38なので、30＋普通4 = 34）: 10秒まで待つ
  const p34 = [press('b', 1, '行けたら行きたい')];
  const c34 = { b: '普通' };
  assert.equal(at(after(9), () => determineWinner(ev, p34, c34, {}, {}, R)), null);
  assert.equal(at(after(10), () => determineWinner(ev, p34, c34, {}, {}, R))?.id, 'b');
  // 31点（30＋不調... 30＋2 = 32）: 20秒まで待つ
  const p32 = [press('c', 1, '行けたら行きたい')];
  const c32 = { c: '不調' };
  assert.equal(at(after(19), () => determineWinner(ev, p32, c32, {}, {}, R)), null);
  assert.equal(at(after(20), () => determineWinner(ev, p32, c32, {}, {}, R))?.id, 'c');
  // 20点（普通）: 30秒まで決まらず、30秒後に通常どおり決まる
  assert.equal(decide(25, [press('d', 1, '今は無理かも')]), null);
  assert.equal(decide(31, [press('d', 1, '今は無理かも')]), 'd');
});

test('即決定: 決まるときはその時点の最高点の人。「対応中」は対象外。オフなら30秒まで待つ', async () => {
  const { DEFAULT_FAST_RULES: R } = await import('./dispatch-fast');
  const ev = event();
  const presses = [press('a', 1, '今は無理かも'), press('b', 2, 'いくぜ'), press('c', 3, '対応中')];
  assert.equal(at(after(4), () => determineWinner(ev, presses, {}, {}, {}, R))?.id, 'b');
  assert.equal(at(after(4), () => determineWinner(ev, [press('c', 1, '対応中')], {}, {}, {}, R)), null);
  assert.equal(at(after(4), () => determineWinner(ev, presses, {}, {}, {}, { ...R, enabled: false })), null);
});

test('得意度で通知を遅らせる: 5以下は10秒まで、3以下は20秒まで送らない', async () => {
  const { DEFAULT_FAST_RULES: R, blockedAffinity, gatedStaffIds, repushTimesSec } = await import('./dispatch-fast');
  assert.equal(blockedAffinity(R, 0), 5);
  assert.equal(blockedAffinity(R, 9.9), 5);
  assert.equal(blockedAffinity(R, 10), 3);
  assert.equal(blockedAffinity(R, 20), 0);
  assert.equal(blockedAffinity({ ...R, enabled: false }, 0), 0);
  const aff = { a: { '軽自動車': 5 }, b: { '軽自動車': 3 }, c: { '軽自動車': 8 } };
  assert.deepEqual(gatedStaffIds(['a', 'b', 'c', 'd'], aff, '軽自動車', 5), ['a', 'b']); // d は未設定=10
  assert.deepEqual(gatedStaffIds(['a', 'b', 'c'], aff, '軽自動車', 3), ['b']);
  assert.deepEqual(gatedStaffIds(['a', 'b'], aff, undefined, 5), [], 'タイプ未選択なら止めない');
  assert.deepEqual(repushTimesSec(R), [10, 20]);
});

test('即決定の設定の検査（おかしな値は受け付けない）', async () => {
  const { DEFAULT_FAST_RULES: R, validateFastRules } = await import('./dispatch-fast');
  assert.deepEqual(validateFastRules(R), R);
  assert.equal(validateFastRules({ ...R, tiers: [R.tiers[1], R.tiers[0], R.tiers[2]] }), null, '秒数が逆順');
  assert.equal(validateFastRules({ ...R, tiers: [{ minScore: 36, afterSec: 30 }, R.tiers[1], R.tiers[2]] }), null, '30秒以上');
  assert.equal(validateFastRules({ ...R, gates: [{ maxAffinity: 11 }, R.gates[1]] }), null);
  assert.equal(validateFastRules({ ...R, keepNotify: { everySec: 1, untilSec: 50 } }), null);
  assert.equal(validateFastRules({ ...R, keepNotify: { everySec: 5, untilSec: 20 } }), null, '30秒より前に終了はできない');
  assert.deepEqual(validateFastRules({ ...R, keepNotify: { everySec: 15, maxMin: 5 } })?.keepNotify, { everySec: 5, untilSec: 50 }, '旧形式は既定値に');
});

test('通知を止めた理由は、止めている人の分だけ返る', async () => {
  const { getActiveMuteReasons } = await import('./dispatch-redis');
  const now = Date.now();
  const r = mockRedis({
    'dispatch:mutes': { a: now + 60_000, b: now - 1 },        // b はもう期限切れ
    'dispatch:mute_reasons': { a: '会議のため', b: '古い理由' },
  });
  assert.deepEqual(await getActiveMuteReasons(r), { a: '会議のため' });
});

// ─── 問い合わせ（TEL） ───
test('問い合わせはタイプがなければ得意度×1.0 で TEL を掛ける。記録に種類・サイト・内線が残る', async () => {
  const redis = mockRedis({
    'dispatch:presses': Object.fromEntries([rawPress('asakura', 2, 'いくぜ'), rawPress('yamato', 3, 'いくぜ')]),
    'dispatch:tel': { asakura: 3 },                      // 浅倉は TEL 3（×0.3）、大和は未入力（×1.0）
    'dispatch:affinity': { yamato: { '軽自動車': 1 } },  // タイプなし（古いアプリ）なので得意度は 10 扱い
  });
  const ev = event({ kind: 'inquiry', source: 'カーセンサー', line: '内線5' });
  const w = await atAsync(after(40), () => finalizeIfDecided(redis, ev));
  assert.equal(w?.id, 'yamato');
  const [r] = await getResults(redis, jstDate(START));
  assert.equal(r.kind, 'inquiry');
  assert.equal(r.source, 'カーセンサー');
  assert.equal(r.line, '内線5');
  assert.equal(r.rows.find(x => x.id === 'asakura')?.telLevel, 3);
  assert.equal(r.rows.find(x => x.id === 'asakura')?.affinityLevel, 10);
});

test('通知の文言は来店と問い合わせで分かれる', async () => {
  const { pushText } = await import('./dispatch-redis');
  assert.equal(pushText(event(), 'first').title, '🚗 お客様来店');
  const t = pushText(event({ kind: 'inquiry', source: 'グーネット', line: '内線7' }), 'first');
  assert.equal(t.title, '📞 お問い合わせ');
  assert.ok(t.body.startsWith('グーネット・内線7'));
});

// ─── 差配者名称 ───
test('差配者名称の検査（空・重複・長すぎ・多すぎは受け付けない）', async () => {
  const { DEFAULT_LABELS: L, validateLabels } = await import('./dispatch-labels');
  assert.deepEqual(validateLabels(L), L);
  assert.deepEqual(validateLabels({ ...L, phoneReceivers: [' 内海 ', '平賀'] })?.phoneReceivers, ['内海', '平賀'], '前後の空白は取る');
  assert.equal(validateLabels({ ...L, visitDispatchers: [] }), null);
  assert.equal(validateLabels({ ...L, visitDispatchers: ['平賀', '平賀'] }), null);
  assert.equal(validateLabels({ ...L, inquiryLines: ['あ'.repeat(13)] }), null);
  assert.equal(validateLabels({ ...L, inquirySources: Array.from({ length: 13 }, (_, i) => `S${i}`) }), null);
});

test('通知に差配者・電話を受けた人が入る', async () => {
  const { pushText } = await import('./dispatch-redis');
  assert.ok(pushText(event({ dispatchedBy: '平賀' }), 'first').body.startsWith('差配：平賀'));
  assert.ok(pushText(event({ kind: 'inquiry', source: 'HP', line: '内線6', dispatchedBy: '内海' }), 'first').body.startsWith('HP・内線6（受付：内海）'));
});

test('共有事項は通知の本文に入り、長いときは先頭だけ', async () => {
  const { pushText } = await import('./dispatch-redis');
  assert.ok(pushText(event({ dispatchedBy: '平賀', note: 'ご夫婦・試乗希望' }), 'first').body.includes('📝ご夫婦・試乗希望'));
  const long = pushText(event({ kind: 'inquiry', source: 'HP', line: '内線5', note: 'あ'.repeat(60) }), 'first').body;
  assert.ok(long.includes('あ'.repeat(40) + '…'));
  assert.ok(!pushText(event(), 'first').body.includes('📝'));
});

test('問い合わせはサイトなしでも通知の文言が崩れない', async () => {
  const { pushText } = await import('./dispatch-redis');
  const t = pushText(event({ kind: 'inquiry', line: '保留5', dispatchedBy: '平賀' }), 'first');
  assert.ok(t.body.startsWith('保留5（受付：平賀）'));
});

test('問い合わせの得点は（応答＋調子＋実績×0.1）× 得意度×0.1 × TEL×0.1', async () => {
  const redis = mockRedis({
    'dispatch:presses': Object.fromEntries([rawPress('asakura', 2, 'いくぜ'), rawPress('yamato', 3, 'いくぜ')]),
    'dispatch:affinity': { asakura: { '軽自動車': 5 }, yamato: { '軽自動車': 8 } },
    'dispatch:tel': { asakura: 10, yamato: 5 },        // 浅倉 ×0.5×1.0=0.5、大和 ×0.8×0.5=0.4
  });
  const ev = event({ kind: 'inquiry', line: '保留5', customerType: '軽自動車' });
  const w = await atAsync(after(40), () => finalizeIfDecided(redis, ev));
  assert.equal(w?.id, 'asakura');
  const [r] = await getResults(redis, jstDate(START));
  assert.equal(r.customerType, '軽自動車');
  const y = r.rows.find(x => x.id === 'yamato')!;
  assert.equal(y.affinityLevel, 8);
  assert.equal(y.telLevel, 5);
  assert.equal(y.score, Math.round(y.base * 0.8 * 0.5 * 100) / 100);
});

test('来店の得点には TEL を掛けない', async () => {
  const redis = mockRedis({
    'dispatch:presses': Object.fromEntries([rawPress('asakura', 2, 'いくぜ')]),
    'dispatch:tel': { asakura: 1 },
  });
  await atAsync(after(40), () => finalizeIfDecided(redis, event({ customerType: '軽自動車' })));
  const [r] = await getResults(redis, jstDate(START));
  assert.equal(r.rows[0].telLevel, undefined);
  assert.equal(r.rows[0].score, r.rows[0].base);
});

test('30秒後も誰も（いけない以外）答えていなければ、50秒までの応答で決める。50秒を過ぎたら担当なし', async () => {
  const { DEFAULT_FAST_RULES: R, closeSec } = await import('./dispatch-fast');
  assert.equal(closeSec(R), 50);
  const ev = event();
  const decide = (sec: number, presses: Press[]) => at(after(sec), () => determineWinner(ev, presses, {}, {}, {}, R))?.id ?? null;
  assert.equal(decide(45, [press('a', 5, '対応中'), press('b', 42, '今は無理かも')]), 'b');
  assert.equal(decide(55, [press('a', 5, '対応中'), press('b', 52, 'いくぜ')]), null, '受付終了後の応答では決めない');
  assert.equal(decide(60, [press('a', 5, '対応中')]), null);
});

// ─── 通知の登録（1人の名前は1台のスマホだけ） ───
test('別のスマホで登録済みの名前は取れない。管理者なら引き継げる。同じスマホは1人だけ', async () => {
  const { registerToken, unregisterToken } = await import('./dispatch-tokens');
  const redis = mockRedis({ 'dispatch:expo_tokens': { kakizaki: 'tokA', oba: 'tokB' } });
  assert.deepEqual(await registerToken(redis, 'kakizaki', 'tokB', false), { taken: true });
  assert.equal(redis.store['dispatch:expo_tokens'].kakizaki, 'tokA', '上書きされない');
  assert.deepEqual(await registerToken(redis, 'kakizaki', 'tokA', false), { taken: false, removed: [], changed: false }, '同じスマホの再登録はOK（記録しない）');
  assert.deepEqual(await registerToken(redis, 'kakizaki', 'tokB', true), { taken: false, removed: ['oba'], changed: true }, '管理者は引き継ぎ、tokB の大庭は消える');
  assert.deepEqual(redis.store['dispatch:expo_tokens'], { kakizaki: 'tokB' });
  assert.equal(await unregisterToken(redis, 'kakizaki', 'tokZ', false), 'not this device', '別のスマホからは消せない');
  assert.equal(await unregisterToken(redis, 'kakizaki', undefined, false), 'legacy ignored', '古いアプリ（トークンなし）からは消せない');
  assert.equal(redis.store['dispatch:expo_tokens'].kakizaki, 'tokB');
  assert.equal(await unregisterToken(redis, 'kakizaki', 'tokB', false), 'deleted');
  assert.deepEqual(redis.store['dispatch:expo_tokens'], {});
});

test('問い合わせで当選しても通知は止めない（来店は30分止める）', async () => {
  const redis = mockRedis({ 'dispatch:presses': Object.fromEntries([rawPress('oori', 2, 'いくぜ')]) });
  await atAsync(after(40), () => finalizeIfDecided(redis, event({ kind: 'inquiry', line: '保留5', customerType: '軽自動車' })));
  assert.equal(redis.store['dispatch:mutes']?.oori, undefined);
});

test('通知の送り先と送らない理由（未登録・通知OFF・差配者・同じスマホ・夜間）', async () => {
  const { planPush } = await import('./dispatch-pushlog');
  const tokens = { a: 't1', b: 't2', c: 't3', d: 't1' };
  const p = planPush(['a', 'b', 'c', 'd', 'e'], tokens, { b: '差配者' }, { c: Date.now() + 60_000 }, false);
  assert.deepEqual(p.targets.map(x => x.staffId), ['a']);
  assert.deepEqual(p.skipped, { b: '差配者', c: '通知OFF', d: '同じスマホ', e: '未登録' });
  const q = planPush(['a'], tokens, {}, {}, true);
  assert.deepEqual([q.targets.length, q.skipped.a], [0, '夜間']);
});

test('投票率: 同じ回の再通知は1回と数え、通知の前にアプリで答えた人も分母に入る。いけないも投票', async () => {
  const { markNotified, markResponded, getStats } = await import('./dispatch-stats');
  const redis = mockRedis();
  const ev = { id: 'e1', startedAt: START };
  await markNotified(redis, ev, ['a', 'b']);
  await markNotified(redis, ev, ['a', 'b']);          // 再通知
  await markResponded(redis, ev, 'a', 'いくぜ');
  await markResponded(redis, ev, 'c', '対応中');      // 通知なしでアプリから
  await markNotified(redis, { id: 'e2', startedAt: START }, ['a']);
  const rows = Object.fromEntries((await getStats(redis, [jstDate(START)])).map(r => [r.id, r]));
  assert.deepEqual([rows.a.notified, rows.a.responded], [2, 1]);
  assert.equal(rows.b, undefined, 'b は1回も応答していないので休み扱い');
  assert.deepEqual([rows.c.notified, rows.c.responded, rows.c.byResponse['対応中']], [1, 1, 1]);
});

test('投票率: 1回も応答しなかった日は休みとして数えない', async () => {
  const { markNotified, markResponded, getStats } = await import('./dispatch-stats');
  const redis = mockRedis();
  const day1 = START, day2 = START + 86400_000;
  await markNotified(redis, { id: 'x1', startedAt: day1 }, ['a']);
  await markNotified(redis, { id: 'x2', startedAt: day1 }, ['a']);
  await markResponded(redis, { id: 'x2', startedAt: day1 }, 'a', 'いくぜ');
  await markNotified(redis, { id: 'y1', startedAt: day2 }, ['a']);   // 2日目は応答なし＝休み
  const [a] = await getStats(redis, [jstDate(day1), jstDate(day2)]);
  assert.deepEqual([a.days, a.notified, a.responded], [1, 2, 1]);
  const [b] = await getStats(redis, [jstDate(day1), jstDate(day2)], { [jstDate(day1)]: { a: 1 }, [jstDate(day2)]: { a: 5 } });
  assert.equal(b.wins, 1, '休みの日の当選は数えない（応答がない日は当選もないはず）');
});

test('結果に決まり方が残る（即決定は条件つき・30秒で最高点・30秒後の最初の応答）', async () => {
  const { DEFAULT_FAST_RULES: R } = await import('./dispatch-fast');
  const r1 = mockRedis({ 'dispatch:presses': Object.fromEntries([rawPress('oori', 2, 'いくぜ')]), 'dispatch:fast_rules': JSON.stringify(R) });
  await atAsync(after(3), () => finalizeIfDecided(r1, event()));
  const [a] = await getResults(r1, jstDate(START));
  assert.equal(a.decision?.mode, 'fast');
  assert.deepEqual(a.decision?.tier, { minScore: 36, afterSec: 0 });
  const r2 = mockRedis({ 'dispatch:presses': Object.fromEntries([rawPress('oori', 2, '今は無理かも')]) });
  await atAsync(after(31), () => finalizeIfDecided(r2, event()));
  assert.equal((await getResults(r2, jstDate(START)))[0].decision?.mode, 'window');
  const r3 = mockRedis({ 'dispatch:presses': Object.fromEntries([rawPress('oori', 35, '今は無理かも')]) });
  await atAsync(after(36), () => finalizeIfDecided(r3, event()));
  assert.equal((await getResults(r3, jstDate(START)))[0].decision?.mode, 'late');
});

// ─── 営業の追加・削除、電話問い合わせだけ ───
test('営業を追加すると一覧に入り、削除すると消えて通知の登録も外れる。同じ名前は追加できない', async () => {
  const { addStaff, removeStaff } = await import('./dispatch-staff');
  const { getStaff, isStaffId } = await import('./dispatch-redis');
  const redis = mockRedis({ 'dispatch:expo_tokens': { asakura: 'tokA' } });
  const r = await addStaff(redis, '新人', 1_000_000);
  assert.ok('id' in r);
  const id = (r as { id: string }).id;
  assert.ok(await isStaffId(id, redis));
  assert.equal((await getStaff(redis)).find(s => s.id === id)?.name, '新人');
  assert.deepEqual(await addStaff(redis, '新人'), { error: 'duplicate' });
  assert.deepEqual(await addStaff(redis, '浅倉'), { error: 'duplicate' }, '最初からの営業と同じ名前も不可');
  assert.ok(await removeStaff(redis, 'asakura'));
  assert.equal(await isStaffId('asakura', redis), false);
  assert.equal(redis.store['dispatch:expo_tokens'].asakura, undefined);
  assert.equal(await removeStaff(redis, 'asakura'), false, '二重に消さない');
});

test('設定の変更は本人のスマホだけ（別のスマホは other、トークンなしの古いアプリは none）', async () => {
  const { deviceCheck } = await import('./dispatch-tokens');
  const redis: any = { hget: async (_k: string, f: string) => ({ asakura: 'tokA' } as Record<string, string>)[f] ?? null };
  assert.equal(await deviceCheck(redis, 'asakura', 'tokA'), 'ok');
  assert.equal(await deviceCheck(redis, 'asakura', 'tokB'), 'other');
  assert.equal(await deviceCheck(redis, 'kakizaki', 'tokB'), 'other', '登録がない名前も本人とは言えない');
  assert.equal(await deviceCheck(redis, 'asakura', undefined), 'none');
});

test('担当が決まらないまま終えた回も「担当なし」で記録する（二重には記録しない）', async () => {
  const { recordUnassigned } = await import('./dispatch-result');
  const redis = mockRedis({ 'dispatch:presses': Object.fromEntries([rawPress('oori', 5, '対応中')]) });
  const ev = event();
  assert.equal(await atAsync(after(55), () => recordUnassigned(redis, ev)), true);
  assert.equal(await atAsync(after(56), () => recordUnassigned(redis, ev)), false);
  const [r] = await getResults(redis, jstDate(START));
  assert.equal(r.unassigned, true);
  assert.equal(r.winnerName, '担当なし');
  assert.equal(r.decision?.mode, 'none');
  assert.equal(r.rows[0].status, 'excluded');
});

test('今日の責任者は日付ごと（次の日は未選択）。いない営業は選べない', async () => {
  const { setLeader, getLeader } = await import('./dispatch-leader');
  const redis = mockRedis();
  assert.equal(await setLeader(redis, 'asakura', START), true);
  assert.deepEqual(await getLeader(redis, START), { id: 'asakura', name: '浅倉' });
  assert.equal(await getLeader(redis, START + 86400_000), null);
  assert.equal(await setLeader(redis, 'nobody', START), false);
});

test('即決定の設定は来店と問い合わせで別々（問い合わせ用がなければ来店用）', async () => {
  const { DEFAULT_FAST_RULES: R, getFastRules } = await import('./dispatch-fast');
  const visit = { ...R, tiers: [{ minScore: 40, afterSec: 0 }, R.tiers[1], R.tiers[2]] };
  const redis = mockRedis({ 'dispatch:fast_rules': JSON.stringify(visit) });
  assert.equal((await getFastRules(redis, 'inquiry')).tiers[0].minScore, 40, 'まだ問い合わせ用がない');
  redis.store['dispatch:fast_rules_inquiry'] = JSON.stringify({ ...R, tiers: [{ minScore: 20, afterSec: 0 }, R.tiers[1], R.tiers[2]] });
  assert.equal((await getFastRules(redis, 'inquiry')).tiers[0].minScore, 20);
  assert.equal((await getFastRules(redis)).tiers[0].minScore, 40);
  assert.equal((await getFastRules(redis, undefined)).tiers[0].minScore, 40, '来店（kind なし）');
});

// ─── 受付 iPad（写真） ───
test('写真は通知の登録がある営業のスマホだけ見られる。受付の来店は通知の文言が変わる', async () => {
  const { isRegisteredDevice } = await import('./dispatch-photo');
  const { pushText } = await import('./dispatch-redis');
  const redis = mockRedis({ 'dispatch:expo_tokens': { asakura: 'tokA' } });
  assert.equal(await isRegisteredDevice(redis, 'tokA'), true);
  assert.equal(await isRegisteredDevice(redis, 'tokZ'), false);
  assert.equal(await isRegisteredDevice(redis, null), false);
  assert.equal(pushText(event({ kiosk: true }), 'first').title, '🚗 お客様来店（受付）');
});

test('予約で担当指名: 計算せずにその人に決まり、結果に残り、30分止める。通知の文言は予約用', async () => {
  const { recordReserved } = await import('./dispatch-result');
  const { pushText } = await import('./dispatch-redis');
  const redis = mockRedis();
  const ev = event({ kiosk: true, reservation: { name: '山田', staffId: 'asakura' }, status: 'assigned' as const });
  await atAsync(after(1), () => recordReserved(redis, ev, { id: 'asakura', name: '浅倉' }));
  const [r] = await getResults(redis, jstDate(START));
  assert.equal(r.winnerName, '浅倉');
  assert.equal(r.decision?.mode, 'reserved');
  assert.equal(r.reservation?.name, '山田');
  assert.ok(redis.store['dispatch:mutes'].asakura > after(1), '30分止める（テストの時刻基準）');
  assert.equal(pushText(ev, 'first').title, '🗓 ご予約の山田様がご来店です');
});

test('受付の本日納車・ご指名は通知の文言が変わる', async () => {
  const { pushText } = await import('./dispatch-redis');
  const base = { kiosk: true, status: 'assigned' as const };
  assert.equal(pushText(event({ ...base, reservation: { name: '佐藤', kind: 'delivery' } }), 'first').title, '🚗 本日ご納車の佐藤様がご来店です');
  assert.equal(pushText(event({ ...base, reservation: { name: '佐藤', kind: 'nominated' } }), 'first').title, '🙋 ご指名の佐藤様がご来店です');
  assert.equal(pushText(event({ ...base, reservation: { name: '佐藤' } }), 'first').title, '🗓 ご予約の佐藤様がご来店です');
});

test('受付の写真は1時間（見られる時間と、消すまでの時間）', async () => {
  const { PHOTO_KEEP_SEC } = await import('./dispatch-photo');
  assert.equal(PHOTO_KEEP_SEC, 3600);
});

// ─── 公休 ───
test('公休表の取り込み: A1 の月、D 列のアプリ名称、「休」だけが公休（国・出・空欄は出勤）、該当なしは無視', async () => {
  const { parseOffdays } = await import('./dispatch-offdays');
  const csv = [
    '2026/12/25,名字,名前,アプリ名称,1,2,3,4',
    ',,,,火,水,木,金',
    '社長,社長,,該当なし,,,,',
    '平賀　友章,平賀,友章,平賀,,休,,休',
    '石神　悠,石神,悠,石神,休,国,出,',
    '"山田, 太郎",山田,太郎,山田,休,,,',
  ].join('\n');
  const p = parseOffdays(csv, [{ id: 'sato', name: '平賀' }, { id: 'ishigami', name: '石神' }]);
  assert.equal(p?.month, '2026-12');
  assert.deepEqual(p?.off, { sato: [2, 4], ishigami: [1] });
  assert.deepEqual(p?.unmatched, ['山田']);
});

test('今日の公休は表＋本人の切り替え（切り替えが優先）', async () => {
  const { offStaffOn, setTodayAttendance } = await import('./dispatch-offdays');
  const store: Record<string, any> = {};
  const redis: any = {
    get: async (k: string) => store[k] ?? null,
    hgetall: async (k: string) => store[k] ?? null,
    hset: async (k: string, o: object) => { store[k] = { ...(store[k] ?? {}), ...o }; },
    expire: async () => 1,
  };
  const now = Date.UTC(2026, 11, 2, 1); // JST 12/2 10:00
  store['dispatch:offdays:2026-12'] = JSON.stringify({ sato: [2], ishigami: [3] });
  assert.deepEqual(await offStaffOn(redis, now), ['sato']);
  await setTodayAttendance(redis, 'sato', false, now);     // 表では休みだが出勤
  await setTodayAttendance(redis, 'ishigami', true, now);  // 表では出勤だが休み
  assert.deepEqual(await offStaffOn(redis, now), ['ishigami']);
});

test('在庫 CSV: 管理用番号の左の「07-12」でまとめ、仕入れの列は取り込まない', async () => {
  const { parseInventory, keyOf, normalizeNo, decodeCsv, saveInventory, findCars } = await import('./dispatch-inventory');
  const csv = [
    '"出力日時：2026年11月26日 08:43"',
    '"条件"',
    '',
    '"在庫ID","グーネット中古車掲載","管理用番号","ブランド","車種","グレード","年式","車両本体価格","エアコン","ナビ","仕入価格"',
    '"A1","掲載","07-12★　●1005　展示：役トラ","ダイハツ","ハイゼットトラック","スタンダード","2026年","111万円","○","×","500000"',
    '"A2","非掲載","07-12▲ ●1108 展示：遠興南","ダイハツ","ハイゼットトラック","ジャンボ","2025年","130万円","○","○","600000"',
    '"A3","掲載","メモだけ","スズキ","ジムニー","XC","2024年","200万円","○","○",""',
  ].join('\r\n');
  const p = parseInventory(csv)!;
  assert.equal(p.exportedAt, '2026年11月26日 08:43');
  assert.equal(p.cars.length, 2); // 番号のない行は取り込まない
  assert.deepEqual(p.cars[1].features, ['エアコン', 'ナビ']);
  assert.ok(!JSON.stringify(p.cars).includes('500000'));
  assert.equal(keyOf(p.cars[0].memo), '07-12');
  assert.equal(normalizeNo('０７ー１２'), '07-12');
  assert.equal(decodeCsv(new TextEncoder().encode('﻿管理用番号')), '管理用番号');

  const store: Record<string, any> = {};
  const redis: any = {
    del: async (k: string) => { delete store[k]; },
    hset: async (k: string, o: object) => { store[k] = { ...(store[k] ?? {}), ...o }; },
    hget: async (k: string, f: string) => store[k]?.[f] ?? null,
    set: async (k: string, v: string) => { store[k] = v; },
  };
  store['dispatch:inventory'] = { 'OLD-1': '[]' };
  const meta = await saveInventory(redis, p.cars, p.exportedAt);
  assert.equal(meta.numbers, 1);
  const found = await findCars(redis, '07-12');
  assert.equal(found.length, 2);
  assert.equal(found[0].gooUrl, undefined); // テストの在庫ID「A1」は形が違う

  const { gooUrlOf } = await import('./dispatch-inventory');
  assert.equal(gooUrlOf({ stockId: '0600173A30261117W047', listed: '掲載' }), 'https://www.goo-net.com/usedcar/spread/goo/15/700060017330261117047.html');
  assert.equal(gooUrlOf({ stockId: '0600173A30261117W047', listed: '非掲載' }), undefined);
  assert.equal((await findCars(redis, 'OLD-1')).length, 0); // 取り込むたびに全部入れ替え

  // 車台番号の下4桁で探す（2026-12-10〜）
  const { findCarsByChassis } = await import('./dispatch-inventory');
  redis.hgetall = async (k: string) => store[k] ?? null;
  store['dispatch:inventory'] = { '07-12': JSON.stringify([{ ...p.cars[0], chassis: 'S510P-0381234' }, { ...p.cars[1], chassis: 'S510P-0389999' }]) };
  assert.deepEqual((await findCarsByChassis(redis, '1234')).map(c => c.stockId), ['A1']);
  assert.deepEqual((await findCarsByChassis(redis, '１２３４')).map(c => c.stockId), ['A1']); // 全角でも
  assert.equal((await findCarsByChassis(redis, '0000')).length, 0);
});

test('受付で予約あり・担当がわからない → 全員への通知の文言', async () => {
  const { pushText } = await import('./dispatch-redis');
  const ev = { ...event(), kiosk: true, reservation: { name: '山田', kind: 'reserved' as const } };
  assert.deepEqual(pushText(ev as any, 'first'), { title: '🗓 ご予約の山田様がご来店です', body: '担当は応答ください。📷 アプリでお客様の写真を見られます' });
  assert.equal(pushText(ev as any, 'again').title, '🗓 ご予約の山田様がご来店です（再通知）');
  // 担当が決まっている（受付で担当を選んだ）本日納車
  const del = { ...ev, status: 'assigned', reservation: { name: '鈴木', kind: 'delivery' } };
  assert.equal(pushText(del as any, 'first').title, '🚗 本日ご納車の鈴木様がご来店です');
  assert.equal(pushText({ ...event(), kiosk: true } as any, 'first').title, '🚗 お客様来店（受付）'); // 予約なしは従来どおり
});

test('公休表: 「ウェブページ」形式のリンクも CSV に直す', async () => {
  const { toCsvUrl } = await import('./dispatch-offdays');
  const base = 'https://docs.google.com/spreadsheets/d/e/2PACX-abc';
  assert.equal(toCsvUrl(`${base}/pubhtml?gid=19&single=true`), `${base}/pub?gid=19&single=true&output=csv`);
  assert.equal(toCsvUrl(`${base}/pub?gid=19&single=true&output=csv`), `${base}/pub?gid=19&single=true&output=csv`);
  assert.equal(toCsvUrl(`${base}/pub?gid=19&single=true&output=pdf`), `${base}/pub?gid=19&single=true&output=csv`);
});

test('受付で担当を選んだ本日納車は15分、予約は30分止める', async () => {
  const { recordReserved } = await import('./dispatch-result');
  const redis = mockRedis();
  const del = event({ kiosk: true, reservation: { name: '鈴木', staffId: 'asakura', kind: 'delivery' }, status: 'assigned' as const });
  await atAsync(START, () => recordReserved(redis, del, { id: 'asakura', name: '浅倉' }));
  assert.equal(redis.store['dispatch:mutes'].asakura, START + 15 * 60_000);
  const res = event({ id: String(START + 1), kiosk: true, reservation: { name: '山田', staffId: 'ito', kind: 'reserved' }, status: 'assigned' as const });
  await atAsync(START, () => recordReserved(redis, res, { id: 'ito', name: '伊藤' }));
  assert.equal(redis.store['dispatch:mutes'].ito, START + 30 * 60_000);
});

test('受付で選ばれた担当の「いけない」: 全員に回して計算に戻す（本日納車は対象外）', async () => {
  const { recordReserved } = await import('./dispatch-result');
  const { canDecline, declineReservation } = await import('./dispatch-decline');
  const redis = mockRedis();
  redis.lrem = async (k: string, _n: number, v: string) => { redis.store[k] = (redis.store[k] ?? []).filter((x: string) => x !== v); };
  const ev = event({ kiosk: true, reservation: { name: '山田', staffId: 'asakura', kind: 'reserved' }, status: 'assigned' as const, winner: { id: 'asakura', name: '浅倉', rank: 'B' } });
  await atAsync(START, () => recordReserved(redis, ev, { id: 'asakura', name: '浅倉' }));
  assert.equal((await getResults(redis, jstDate(START))).length, 1);

  assert.ok(canDecline(ev as any, 'asakura'));
  assert.ok(!canDecline(ev as any, 'ito'));                                                        // 本人だけ
  assert.ok(!canDecline({ ...ev, reservation: { ...(ev as any).reservation, kind: 'delivery' } } as any, 'asakura')); // 本日納車は対象外

  const open = await declineReservation(redis, ev as any, { id: 'asakura', name: '浅倉', rank: 'B' }, after(5));
  assert.equal(open.status, 'active');
  assert.equal(open.id, ev.id);                       // 受付 iPad の写真・画面はそのまま
  assert.equal(open.startedAt, after(5));
  assert.equal(open.reservation?.staffId, undefined);
  assert.equal(open.winner, undefined);
  assert.ok(!canDecline(open as any, 'asakura'));      // 2回目はない
  assert.equal((await getResults(redis, jstDate(START))).length, 0); // 受付で決めた結果は消す
  assert.ok(redis.store['dispatch:presses']['asakura::浅倉::B'].includes('対応中')); // 「いけない」で応答した扱い
  assert.equal(redis.store['dispatch:mutes'].asakura, after(5) + 10 * 60_000);
  assert.ok(!redis.store[`dispatch:finalize:${ev.id}`]);
});

test('ecar 在庫とグーネット在庫の統合: 車種・価格・色などで1対1に組む', async () => {
  const { parseStockSale, matchEcar, ecarUrl } = await import('./dispatch-ecar');
  const csv = [
    '車両ID,在庫状態,掲載状態,メーカー名,メーカーURL,モデル名,モデルURL,グレード,タイプID,年式,走行距離,旧走行距離,車体色,車検,車検付加,排気量,燃費,ドア数,修復歴,その他,本体価格（万円）,支払総額（万円）',
    '100,在庫,公開,ニッサン,nissan,フェアレディZ,z,バージョンST 6MT,10,2025,347,中古車,黒,なし,,3000,9.5,2,無し,,585,594.8',
    '101,在庫,公開,ホンダ,honda,フリード,freed,エアー,10,2026,105,中古車,フィヨルドミスト,なし,,1500,20,5,無し,,248.2,259',
    '102,在庫,公開,ホンダ,honda,フリード,freed,エアー,10,2026,100,中古車,ソニックグレー,なし,,1500,20,5,無し,,248.2,259.4',
    '103,売約,公開,ホンダ,honda,N-BOX,nbox,G,10,2026,5,中古車,白,なし,,660,20,5,無し,,150,160',
  ].join('\n');
  const ecar = parseStockSale(csv)!;
  assert.equal(ecar.length, 3); // 売約は外す
  const car = (stockId: string, model: string, grade: string, color: string, price: string, total: string, mileage: string) =>
    ({ stockId, model, grade, color, price, total, mileage, year: '2026年' } as any);
  const goo = [
    { ...car('G1', 'フェアレディＺ', 'バージョンＳＴ', '黒', '585万円', '594.8万円', '351K'), year: '2025年' },
    car('G2', 'フリード', 'エアー', 'ソニックグレー', '248.2万円', '258.9万円', '103K'),
    car('G3', 'ジムニー', 'XC', '白', '200万円', '210万円', '5K'),
  ];
  const links = matchEcar(ecar, goo);
  assert.equal(links.G1.id, '100');
  assert.equal(links.G1.url, 'https://www.ecar.co.jp/nissan_100.html');
  assert.equal(links.G2.id, '102'); // 同じ車種・価格でも色で見分ける
  assert.equal(links.G3, undefined); // 車種が違えば組まない
  assert.equal(ecarUrl({ id: '22806', makerUrl: 'toyota' }), 'https://www.ecar.co.jp/toyota_22806.html');
});

test('展示場の表: 展示場所・台数と、C 列の Google マップ（埋め込み・URL）から場所', async () => {
  const { parsePlaces, mapOf } = await import('./dispatch-places');
  const iframe = '<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d438.46!2d138.0608725808551!3d34.66315870961198!2m3!1f0" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy"></iframe>';
  const csv = ['展示場所,台数,', '旧トラ,73,', '不明,63,なし', `店前,27,"${iframe.replace(/"/g, '""')}"`, 'さかい,48,"https://www.google.com/maps/place/x/@34.7,138.1,17z"'].join('\n');
  const p = parsePlaces(csv)!;
  assert.equal(p.length, 4);
  assert.deepEqual(p[0], { name: '旧トラ', count: 73 });
  assert.deepEqual(p[1], { name: '不明', count: 63 });          // 「なし」は地図なし
  assert.equal(p[2].lat, 34.66315870961198);
  assert.equal(p[2].lng, 138.0608725808551);
  assert.equal(p[3].lat, 34.7);
  assert.deepEqual(mapOf('https://maps.app.goo.gl/abc'), { url: 'https://maps.app.goo.gl/abc' });
});

test('展示場の台数は在庫から数え直す（D 列の別名は本名に合算、表にない表記は別に）', async () => {
  const { parsePlaces, countPlaces } = await import('./dispatch-places');
  const places = parsePlaces(['展示場所,台数,,別名', '店前,27,,店舗前', '竹やぶ,11,,"竹藪、たけやぶ"', '旧トラ,73,,'].join('\n'))!;
  assert.deepEqual(places[1].aliases, ['竹藪', 'たけやぶ']);
  const r = countPlaces(places, [
    '01-01★ ●1005 展示：店前', '01-02★ 展示：店舗前 走行距離185', '01-03 展示：竹藪', '01-04 展示：ﾀｹﾔﾌﾞ',
    '01-05 展示：旧トラ', '01-06 展示：新しい場所', '01-07★ ●車検切れ',
  ]);
  assert.deepEqual(r.places.map(p => [p.name, p.count]), [['店前', 2], ['竹やぶ', 1], ['旧トラ', 1]]);
  assert.deepEqual(r.unknown, [{ name: 'タケヤブ', count: 1 }, { name: '新しい場所', count: 1 }].sort((a, b) => b.count - a.count || 0));
  assert.equal(r.noPlace, 1);
});

test('お客様向け在庫検索: QR のリンクは3時間、車種名のゆれをそろえる', async () => {
  const { issueStockToken, checkStockToken, kanaNorm, STOCK_TTL_MS } = await import('./dispatch-stock');
  const store: Record<string, any> = {};
  const redis: any = {
    get: async (k: string) => store[k] ?? null,
    set: async (k: string, v: string, o?: { nx?: boolean }) => { if (o?.nx && store[k]) return null; store[k] = v; return 'OK'; },
  };
  const { token, url } = await issueStockToken(redis, START);
  assert.ok(url.endsWith(`/dispatch/stock?t=${token}`));
  assert.equal(await checkStockToken(redis, token, START + 1000), 'ok');
  assert.equal(await checkStockToken(redis, token, START + STOCK_TTL_MS + 1), 'expired');
  assert.equal(await checkStockToken(redis, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'), START), 'invalid'); // 書き換えは無効
  assert.equal(await checkStockToken(redis, null, START), 'invalid');
  assert.equal(kanaNorm('すてっぷ わごん'), kanaNorm('ステップワゴン'));
  assert.ok(kanaNorm('ステップワゴン　スパーダ').includes(kanaNorm('ｽﾃｯﾌﾟ')));
});

test('展示場の地図: 緯度経度そのもの・ピンの位置（!3d!4d）を優先して読む', async () => {
  const { mapOf } = await import('./dispatch-places');
  assert.deepEqual(mapOf('34.663679, 138.059840'), { lat: 34.663679, lng: 138.05984 });
  assert.deepEqual(mapOf('（34.663679，138.059840）'.normalize('NFKC')), { lat: 34.663679, lng: 138.05984 });
  // 場所の URL: 「@」は地図の真ん中、「!3d!4d」がピン → ピンを使う
  assert.deepEqual(mapOf('https://www.google.com/maps/place/x/@34.6600,138.0500,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d34.663679!4d138.05984'), { lat: 34.663679, lng: 138.05984 });
  // 短縮リンクの行き先が「/maps/search/緯度,+経度」の形（2026-12-10）
  assert.deepEqual(mapOf('https://www.google.com/maps/search/34.664404,+138.059650?entry=tts&g_ep=abc'), { lat: 34.664404, lng: 138.05965 });
  assert.deepEqual(mapOf('https://www.google.com/maps/search/34.664404%2C%20138.059650'), { lat: 34.664404, lng: 138.05965 });
});

test('営業成績: 名前の突き合わせ（受付用の名前・名字・下の名前）と着地予想（公休を除いた出勤日）', async () => {
  const { matchStaff, buildPerformance } = await import('./dispatch-performance');
  const staff = [
    { id: 'asakura', name: '浅倉' }, { id: 'motonari', name: '基成', kioskName: '馬塚 基成' }, { id: 'kyotoku', name: '教徳', kioskName: '馬塚 教徳' },
    { id: 'hara', name: '原' }, { id: 'haraki', name: '原木' }, { id: 'takahiro', name: '孝宏', kioskName: '鈴木 孝宏' },
  ];
  assert.equal(matchStaff({ staff: '浅倉康介', name: '浅倉 康介' }, staff), 'asakura');
  assert.equal(matchStaff({ staff: '馬塚基成', name: '馬塚 基成' }, staff), 'motonari');
  assert.equal(matchStaff({ staff: '原木浩行', name: '原木 浩行' }, staff), 'haraki'); // 「原」と取り違えない
  assert.equal(matchStaff({ staff: '鈴木孝宏', name: '鈴木 孝宏' }, staff), 'takahiro');
  assert.equal(matchStaff({ staff: '山田太郎', name: '山田 太郎' }, staff), undefined);

  const now = Date.UTC(2026, 11, 10, 3); // JST 2026-12-10
  const rows = [
    { month: '2026-11', staff: '浅倉康介', name: '浅倉 康介', retail: 49, wholesale: 0, total: 49 },
    { month: '2026-12', staff: '浅倉康介', name: '浅倉 康介', retail: 10, wholesale: 0, total: 10 },
    { month: '2026-12', staff: '内山浩爾', name: '内山', retail: 1, wholesale: 11, total: 12 },
  ];
  // 浅倉: 12月の公休 2・5・20・25（10日までに2日休み → 出勤8日、月の出勤 31-4=27日）→ 10/8×27 = 33.75 → 34
  const r = buildPerformance(rows, staff, { asakura: [2, 5, 20, 25] }, now);
  assert.equal(r.month, '2026-12');
  assert.deepEqual(r.months, ['2026-11', '2026-12']);
  assert.equal(r.people[0].name, '浅倉 康介');
  assert.equal(r.people[0].staffId, 'asakura');
  assert.equal(r.people[0].current, 10);
  assert.equal(r.people[0].forecast, 34);
  assert.deepEqual(r.people[0].months.map(m => m.retail), [49, 10]);
  assert.equal(r.people[1].forecast, Math.round(1 / 10 * 31)); // 公休表がない人は暦日
});

test('LINE当番: 矢印から時計回り、今日休みの人は飛ばす、戻すで元の位置', async () => {
  const { currentOf, upcomingOf, advance, undo, getRota, rotaState } = await import('./dispatch-line');
  const r = { order: ['hara', 'yamato', 'kondo', 'omatsu'], index: 0, pressers: [] };
  assert.equal(currentOf(r, new Set())!.staffId, 'hara');
  assert.equal(currentOf(r, new Set(['hara']))!.staffId, 'yamato');           // 休みは飛ばす
  assert.deepEqual(upcomingOf(r, new Set(['kondo'])), ['yamato', 'omatsu']);
  assert.equal(currentOf({ ...r, index: 3 }, new Set(['omatsu']))!.staffId, 'hara'); // 一周して先頭へ
  assert.equal(currentOf(r, new Set(r.order)), null);

  const store: Record<string, any> = {};
  const redis: any = {
    get: async (k: string) => store[k] ?? null,
    set: async (k: string, v: string) => { store[k] = v; },
    hgetall: async (k: string) => store[k] ?? null,
    lpush: async (k: string, v: string) => { (store[k] ??= []).unshift(v); },
    lpop: async (k: string) => (store[k] ?? []).shift() ?? null,
    lrange: async (k: string) => store[k] ?? [],
    expire: async () => 1,
    hmget: async () => null,
  };
  store['dispatch:line_rota'] = JSON.stringify(r);
  const now = Date.UTC(2026, 11, 6, 3); // JST 12/6
  store['dispatch:offdays:2026-12'] = JSON.stringify({ yamato: [6] }); // 大和は今日休み
  assert.equal(await advance(redis, 'assign', '差配者', now), 'hara');
  assert.equal((await rotaState(redis, now)).current, 'kondo');            // 大和は飛ばして近藤
  assert.equal(await advance(redis, 'assign', '差配者', now), 'kondo');
  assert.equal((await getRota(redis)).index, 3);
  await undo(redis, now);
  assert.equal((await rotaState(redis, now)).current, 'kondo');            // 戻すと近藤に
  assert.equal((await rotaState(redis, now)).log.length, 1);
});

test('LINE の Webhook: 新規は友だち追加だけ（ブロック解除・メッセージだけは除く）、署名を確かめる', async () => {
  const { newFriendIds, verifyLineSignature } = await import('./dispatch-line');
  const { createHmac } = await import('crypto');
  assert.deepEqual(newFriendIds([
    { type: 'follow', source: { userId: 'U1' }, follow: { isUnblocked: false } },
    { type: 'follow', source: { userId: 'U2' }, follow: { isUnblocked: true } },   // ブロック解除 → 前からのお客様
    { type: 'message', source: { userId: 'U3' } },                                 // 以前からの友だちのメッセージ → 通知しない
  ]), ['U1']);
  const body = '{"events":[]}';
  const sig = createHmac('sha256', 'secret').update(body).digest('base64');
  assert.ok(verifyLineSignature(body, sig, 'secret'));
  assert.ok(!verifyLineSignature(body, sig, 'other'));
  assert.ok(!verifyLineSignature(body, null, 'secret'));

  // 2026-12-10〜: 友だち追加では覚えるだけ、はじめてのメッセージで振り分け待ち。前からの友だちのメッセージは通知しない
  const { messageSenderIds, rememberNewFriends, handleFriendMessages, getPending } = await import('./dispatch-line');
  assert.deepEqual(messageSenderIds([
    { type: 'message', source: { type: 'user', userId: 'U1' } }, { type: 'message', source: { type: 'user', userId: 'U1' } },
    { type: 'message', source: { type: 'group', userId: 'U9' } }, { type: 'follow', source: { userId: 'U2' } },
  ]), ['U1']);
  const sets: Record<string, Set<string>> = {}; const kv: Record<string, any> = {};
  const set = (k: string) => (sets[k] ??= new Set());
  const redis: any = {
    sadd: async (k: string, v: string) => (set(k).has(v) ? 0 : (set(k).add(v), 1)),
    srem: async (k: string, v: string) => (set(k).delete(v) ? 1 : 0),
    sismember: async (k: string, v: string) => (set(k).has(v) ? 1 : 0),
    get: async (k: string) => kv[k] ?? null, set: async (k: string, v: any) => { kv[k] = v; return 'OK'; },
    hget: async () => null, hgetall: async () => ({}), exists: async () => 0, smembers: async () => [],
  };
  await rememberNewFriends(redis, ['U1']);
  assert.equal((await getPending(redis)).length, 0);                 // 友だち追加だけでは出ない
  assert.equal(await handleFriendMessages(redis, ['U7']), 0);         // 前からの友だち → 出ない
  assert.equal(await handleFriendMessages(redis, ['U1']), 1);         // はじめてのメッセージ → 振り分け待ち
  assert.equal(await handleFriendMessages(redis, ['U1']), 0);         // 2通目からは出ない
  assert.equal((await getPending(redis)).length, 1);
  await rememberNewFriends(redis, ['U1']);                            // 一度通知した人が追加し直しても覚えない
  assert.equal(await handleFriendMessages(redis, ['U1']), 0);
});

test('LINE: 夜間（19:00〜翌8:15）は通知を送らず、朝いちばんにまとめて1回だけ', async () => {
  const { notifyLineAssignee, lineMorningCall } = await import('./dispatch-line');
  const jst = (d: string) => Date.parse(`${d}+09:00`);
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => { calls.push(String(init?.body ?? '')); return new Response('{}'); }) as typeof fetch;
  try {
    const kv: Record<string, any> = {
      'dispatch:line_pending': JSON.stringify([{ id: 'n1', t: jst('2026-12-19T22:00:00'), name: '夜の人', uid: 'h' }, { id: 'd1', t: jst('2026-12-19T15:00:00'), name: '昼の人', uid: 'h2' }]),
      'dispatch:line_sorter_ready': '1',
    };
    const hash: Record<string, Record<string, any>> = {
      'dispatch:expo_tokens': { ishigami: 'T1', kondo: 'T2' },
      'dispatch:line_unacked': { kondo: JSON.stringify([{ id: 'a', t: jst('2026-12-19T21:00:00'), by: '石神' }]) },
    };
    const redis: any = {
      get: async (k: string) => kv[k] ?? null,
      set: async (k: string, v: any, o?: { nx?: boolean }) => { if (o?.nx && k in kv) return null; kv[k] = v; return 'OK'; },
      hget: async (k: string, f: string) => hash[k]?.[f] ?? null,
      hgetall: async (k: string) => hash[k] ?? null,
      smembers: async () => [], exists: async () => 0, sismember: async () => 0,
    };
    assert.equal(await notifyLineAssignee(redis, 'kondo', '石神', 'A', jst('2026-12-19T21:00:00')), false); // 夜は送らない
    await lineMorningCall(redis, jst('2026-12-20T07:00:00'));   // まだ夜
    assert.equal(calls.length, 0);
    await lineMorningCall(redis, jst('2026-12-20T08:20:00'));   // 明けて最初
    assert.equal(calls.length, 2);                               // 振り分け役（夜の1件だけ）と担当
    assert.ok(calls[0].includes('1件') && calls[0].includes('夜の人') && !calls[0].includes('昼の人'));
    await lineMorningCall(redis, jst('2026-12-20T09:00:00'));   // 1日1回
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = realFetch; }
});

test('LINE当番: 手の「回す」は、振り分け待ちがあればいちばん古いお客様を回したことにする', async () => {
  const { pendingForAssign } = await import('./dispatch-line');
  const list = [{ id: 'b', t: 200, name: '新しい', uid: 'x' }, { id: 'a', t: 100, name: '古い', uid: 'y' }];
  assert.equal(pendingForAssign(list)?.id, 'a');
  assert.equal(pendingForAssign(list, 'b')?.id, 'b');
  assert.equal(pendingForAssign(list, 'zz'), undefined);
  assert.equal(pendingForAssign([]), undefined);
});

test('LINE当番: 振り分け役は石神→基成→孝宏、ほかの人を選んだら矢印は動かさない', async () => {
  const { sorterOf, advance, getRota } = await import('./dispatch-line');
  assert.equal(sorterOf(new Set()), 'ishigami');
  assert.equal(sorterOf(new Set(['ishigami'])), 'motonari');
  assert.equal(sorterOf(new Set(['ishigami', 'motonari'])), 'takahiro');
  const store: Record<string, any> = { 'dispatch:line_rota': JSON.stringify({ order: ['hara', 'yamato'], index: 0, pressers: [] }) };
  const redis: any = {
    get: async (k: string) => store[k] ?? null, set: async (k: string, v: string) => { store[k] = v; },
    hgetall: async (k: string) => store[k] ?? null, lpush: async (k: string, v: string) => { (store[k] ??= []).unshift(v); }, expire: async () => 1,
  };
  const now = Date.UTC(2026, 11, 7, 3);
  assert.equal(await advance(redis, 'assign', '石神', now, { to: 'kondo', line: { id: 'p1', t: now, name: '山田', uid: 'h' } }), 'kondo');
  assert.equal((await getRota(redis)).index, 0); // 当番の順以外 → 矢印はそのまま
  assert.ok(store['dispatch:line_log:2026-12-07'][0].includes('山田'));
  assert.equal(await advance(redis, 'assign', '石神', now), 'hara');
  assert.equal((await getRota(redis)).index, 1);
});

test('公休表の「国」（国一店で出勤）: その日は来店の通知を送らない（問い合わせだけ）', async () => {
  const { parseOffdays, kuniStaffOn } = await import('./dispatch-offdays');
  const csv = ['2026/12/25,名字,名前,アプリ名称,1,2,3', '浅倉,浅倉,康介,浅倉,休,国,', '原,原,,原,,,国'].join('\n');
  const p = parseOffdays(csv, [{ id: 'asakura', name: '浅倉' }, { id: 'hara', name: '原' }])!;
  assert.deepEqual(p.off, { asakura: [1], hara: [] });
  assert.deepEqual(p.kuni, { asakura: [2], hara: [3] });
  const store: Record<string, any> = { 'dispatch:offdays_kuni:2026-12': JSON.stringify(p.kuni) };
  const redis: any = { get: async (k: string) => store[k] ?? null };
  assert.deepEqual(await kuniStaffOn(redis, Date.UTC(2026, 11, 2, 3)), ['asakura']); // JST 12/2
  assert.deepEqual(await kuniStaffOn(redis, Date.UTC(2026, 11, 3, 3)), ['hara']);
});

test('LINE当番: 担当の「確認しました」（確認待ち → 確認すると記録に時刻）', async () => {
  const { addUnacked, getUnacked, ack, withAcks, ackIdOf, unackedCounts } = await import('./dispatch-line');
  const store: Record<string, any> = {};
  const redis: any = {
    hget: async (k: string, f: string) => store[k]?.[f] ?? null,
    hset: async (k: string, o: object) => { store[k] = { ...(store[k] ?? {}), ...o }; },
    hgetall: async (k: string) => store[k] ?? null,
    hmget: async (k: string, ...f: string[]) => Object.fromEntries(f.map(x => [x, store[k]?.[x] ?? null])),
  };
  const e = { t: 1000, staffId: 'hara', action: 'assign' as const, by: '石神', prevIndex: 0, lineName: '山田' };
  const id = ackIdOf(e);
  await addUnacked(redis, 'hara', { id, t: e.t, by: '石神', name: '山田' });
  assert.equal((await getUnacked(redis, 'hara')).length, 1);
  assert.deepEqual(await unackedCounts(redis), { hara: 1 });
  assert.ok(!(await ack(redis, 'ito', id)));        // ほかの人は確認できない
  assert.ok(await ack(redis, 'hara', id, 5000));
  assert.equal((await getUnacked(redis, 'hara')).length, 0);
  assert.equal((await withAcks(redis, [e]))[0].ackAt, 5000);
});

test('実況の口調の ON/OFF: 初期値は実況なし、知らない口調は捨てる', async () => {
  const { getCommentaryStyles, setCommentaryStyles } = await import('./dispatch-commentary');
  const kv: Record<string, any> = {};
  const redis: any = { get: async (k: string) => kv[k] ?? null, set: async (k: string, v: any) => { kv[k] = v; return 'OK'; } };
  assert.deepEqual(await getCommentaryStyles(redis), []);
  assert.deepEqual(await setCommentaryStyles(redis, ['soccer', 'kansai', 'xxx']), ['kansai', 'soccer']);
  assert.deepEqual(await getCommentaryStyles(redis), ['kansai', 'soccer']);
  assert.deepEqual(await setCommentaryStyles(redis, 'bad'), []);
});

// ─── 店舗（テナント）ごとのデータ分離（2026-12-29〜。設計メモ ①データ分離） ───
function memoryRedis() {
  const kv = new Map<string, any>();
  const h = (k: string) => (kv.get(k) ?? (kv.set(k, {}), kv.get(k))) as Record<string, any>;
  const l = (k: string) => (kv.get(k) ?? (kv.set(k, []), kv.get(k))) as any[];
  const st = (k: string) => (kv.get(k) ?? (kv.set(k, new Set()), kv.get(k))) as Set<string>;
  const redis: any = {
    get: async (k: string) => (kv.has(k) ? kv.get(k) : null),
    set: async (k: string, v: any, o?: { nx?: boolean }) => { if (o?.nx && kv.has(k)) return null; kv.set(k, v); return 'OK'; },
    del: async (...ks: string[]) => ks.filter(k => kv.delete(k)).length,
    exists: async (...ks: string[]) => ks.filter(k => kv.has(k)).length,
    expire: async () => 1,
    hget: async (k: string, f: string) => (kv.has(k) ? h(k)[f] ?? null : null),
    hset: async (k: string, o: Record<string, any>) => { Object.assign(h(k), o); return 1; },
    hgetall: async (k: string) => (kv.has(k) ? { ...h(k) } : null),
    hdel: async (k: string, ...fs: string[]) => { const o = h(k); fs.forEach(f => delete o[f]); return fs.length; },
    hmget: async (k: string, ...fs: string[]) => fs.map(f => (kv.has(k) ? h(k)[f] ?? null : null)),
    hincrby: async (k: string, f: string, n: number) => (h(k)[f] = Number(h(k)[f] ?? 0) + n),
    lpush: async (k: string, ...v: any[]) => l(k).unshift(...v), rpush: async (k: string, ...v: any[]) => l(k).push(...v),
    lrange: async (k: string, a: number, b: number) => l(k).slice(a, b < 0 ? undefined : b + 1),
    ltrim: async () => 'OK', lrem: async () => 0, lpop: async (k: string) => l(k).shift() ?? null,
    sadd: async (k: string, v: string) => (st(k).has(v) ? 0 : (st(k).add(v), 1)),
    srem: async (k: string, v: string) => (st(k).delete(v) ? 1 : 0),
    sismember: async (k: string, v: string) => (st(k).has(v) ? 1 : 0),
    smembers: async (k: string) => [...st(k)],
    keys: async () => [...kv.keys()],
  };
  return { redis, kv };
}

test('店舗ごとのデータ分離: 松下は今のキーのまま、ほかの店舗は先頭に店舗コード、またぐコマンドは止める', async () => {
  const { scopedRedis, keyFor, blobPathFor, isTenantId } = await import('./dispatch-tenant');
  const { redis, kv } = memoryRedis();
  assert.equal(scopedRedis(redis, 'matsushita'), redis);                  // 松下は今のまま（同じもの）
  assert.equal(keyFor('matsushita', 'dispatch:event'), 'dispatch:event');
  assert.equal(keyFor('shop-a', 'dispatch:event'), 't:shop-a:dispatch:event');
  assert.equal(blobPathFor('shop-a', 'photos/1.jpg'), 't/shop-a/photos/1.jpg');
  assert.equal(blobPathFor('matsushita', 'photos/1.jpg'), 'photos/1.jpg');
  const a = scopedRedis(redis, 'shop-a');
  await a.set('dispatch:event', 'A');
  await a.hset('dispatch:expo_tokens', { kondo: 'TA' });
  assert.equal(kv.get('t:shop-a:dispatch:event'), 'A');
  assert.equal(kv.has('dispatch:event'), false);                          // 松下のキーには書かない
  await a.del('dispatch:event');
  assert.equal(kv.has('t:shop-a:dispatch:event'), false);
  assert.throws(() => (a as any).keys('*'));                              // 店舗をまたぐおそれ → 使えない
  assert.ok(isTenantId('shop-a') && !isTenantId('Shop A') && !isTenantId('../x') && !isTenantId(''));
});

test('店舗ごとのデータ分離: 同じ処理を A店・B店・松下で動かしても、ほかの店舗のデータは見えない', async () => {
  const { scopedRedis } = await import('./dispatch-tenant');
  const { saveInventory, findCars } = await import('./dispatch-inventory');
  const { setCommentaryStyles, getCommentaryStyles } = await import('./dispatch-commentary');
  const { redis } = memoryRedis();
  const A = scopedRedis(redis, 'shop-a'), B = scopedRedis(redis, 'shop-b'), M = scopedRedis(redis, 'matsushita');
  const car = (stockId: string, memo: string) => ({ stockId, memo, maker: '', model: stockId, grade: '', gradeInfo: '', year: '', mileage: '', color: '', inspection: '', price: '', total: '', repair: '', door: '', displacement: '', fuel: '', modelCode: '', chassis: '', catchCopy: '', listed: '', features: [] });
  await saveInventory(A, [car('A-CAR', '07-12 展示：A')]);
  await saveInventory(M, [car('M-CAR', '07-12 展示：M')]);
  assert.deepEqual((await findCars(A, '07-12')).map(c => c.stockId), ['A-CAR']);
  assert.deepEqual((await findCars(M, '07-12')).map(c => c.stockId), ['M-CAR']);
  assert.deepEqual(await findCars(B, '07-12'), []);                      // B店には何もない
  await setCommentaryStyles(A, ['soccer']);
  assert.deepEqual(await getCommentaryStyles(A), ['soccer']);
  assert.deepEqual(await getCommentaryStyles(B), []);
  assert.deepEqual(await getCommentaryStyles(M), []);
});

test('店舗ごとのデータ分離: 通信ごとの店舗は await をまたいでも保たれ、別の通信と混ざらない', async () => {
  const { runWithTenant, currentTenant } = await import('./dispatch-tenant');
  assert.equal(currentTenant(), 'matsushita');                            // 決めていなければ松下
  const seen: string[] = [];
  const job = (t: string, ms: number) => runWithTenant(t, async () => { await new Promise(r => setTimeout(r, ms)); seen.push(`${t}:${currentTenant()}`); });
  await Promise.all([job('shop-a', 20), job('shop-b', 5), job('shop-c', 10)]);
  assert.deepEqual(seen.sort(), ['shop-a:shop-a', 'shop-b:shop-b', 'shop-c:shop-c']);
  assert.throws(() => runWithTenant('BAD ID', () => 0));
});

test('店舗ごとのデータ分離: Redis は getRedis() を通してだけ使い、使うコマンドは店舗ごとに分けられるものだけ', async () => {
  const { KEY_FIRST, ALL_KEYS } = await import('./dispatch-tenant');
  const { readdirSync, readFileSync, statSync } = await import('fs');
  const { join } = await import('path');
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f)) files.push(p); } };
  walk(join(process.cwd(), 'src'));
  const bad: string[] = [];
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    if (/new Redis\(/.test(t) && !f.endsWith('dispatch-redis.ts')) bad.push(`${f}: new Redis`);
    for (const m of t.matchAll(/\bredis\.([a-zA-Z]+)\(/g)) if (!KEY_FIRST.has(m[1]) && !ALL_KEYS.has(m[1])) bad.push(`${f}: redis.${m[1]}`);
  }
  assert.deepEqual(bad, []);
});

test('②ログイン: 本部が店舗を作って招待コード → 端末が参加して鍵をもらう。期限切れ・知らないコードは不可', async () => {
  const { createTenant, issueInvite, joinWithCode, listTenants } = await import('./dispatch-platform');
  const { redis, kv } = memoryRedis();
  await assert.rejects(createTenant(redis, 'matsushita', '松下'));        // 松下は作り直せない
  await assert.rejects(createTenant(redis, 'Bad Id', 'x'));
  await createTenant(redis, 'shop-a', 'A自動車 本店', 1000);
  await assert.rejects(createTenant(redis, 'shop-a', '二重'));
  assert.deepEqual((await listTenants(redis)).map(t => t.id), ['shop-a']);
  const inv = await issueInvite(redis, 'shop-a', 14, 1000);
  assert.match(inv.code, /^[A-HJ-NP-Z2-9]{8}$/);
  const j = await joinWithCode(redis, inv.code.toLowerCase().replace(/(.{4})/, '$1-'), 2000); // 小文字・ハイフン入りでも
  assert.equal(j?.tenant, 'shop-a');
  assert.equal(kv.get('platform:tenant_tokens')[j!.token], 'shop-a');
  assert.equal(await joinWithCode(redis, inv.code, 1000 + 15 * 86400_000), null);   // 期限切れ
  assert.equal(await joinWithCode(redis, 'ZZZZZZZZ', 2000), null);
});

test('②ログイン: 知らない鍵は松下に回さずエラー。ほかの店舗には松下の名簿・名前が出ない', async () => {
  const { lazyTenantRedis, scopedRedis } = await import('./dispatch-tenant');
  const { getStaff } = await import('./dispatch-redis');
  const { getLabels } = await import('./dispatch-labels');
  const { redis } = memoryRedis();
  const broken = lazyTenantRedis(redis, async () => { throw new Error('unknown tenant token'); });
  await assert.rejects(broken.get('dispatch:event'));
  const A = scopedRedis(redis, 'shop-a'), M = scopedRedis(redis, 'matsushita');
  assert.deepEqual(await getStaff(A), []);                                 // A店は最初は誰もいない
  assert.ok((await getStaff(M)).some(s => s.id === 'ishigami'));          // 松下は今の名簿
  const la = await getLabels(A), lm = await getLabels(M);
  assert.deepEqual(la.visitDispatchers, ['差配者']);
  assert.ok(lm.visitDispatchers.includes('平賀') && !la.phoneReceivers.includes('内海'));
  const lazyA = lazyTenantRedis(redis, async () => 'shop-a');
  await lazyA.set('dispatch:event', 'x');
  assert.equal(await A.get('dispatch:event'), 'x');
  assert.equal(await M.get('dispatch:event'), null);
});

test('③店舗ごとの機能: 松下は全部 ON、ほかの店舗は初期すべて OFF、本部が店舗ごとに ON にできる', async () => {
  const { getFeatures, FEATURES } = await import('./dispatch-features');
  const { createTenant, setTenantFeatures, setTenantAdminPin } = await import('./dispatch-platform');
  const { scopedRedis } = await import('./dispatch-tenant');
  const { pinHash } = await import('./dispatch-admin');
  const { redis, kv } = memoryRedis();
  const M = scopedRedis(redis, 'matsushita'), A = scopedRedis(redis, 'shop-a');
  assert.ok(Object.values(await getFeatures(M)).every(v => v === true));
  assert.ok(Object.values(await getFeatures(A)).every(v => v === false));
  assert.equal(Object.keys(await getFeatures(A)).length, Object.keys(FEATURES).length);
  await assert.rejects(setTenantFeatures(redis, 'shop-a', { line: true }));        // まだない店舗
  await createTenant(redis, 'shop-a', 'A自動車');
  const f = await setTenantFeatures(redis, 'shop-a', { line: true, bogus: true, reviews: 'yes' });
  assert.equal(f.line, true); assert.equal(f.reviews, false);
  assert.equal((await getFeatures(A)).line, true);
  assert.equal((await getFeatures(M)).line, true);                                  // 松下は変わらず
  await assert.rejects(setTenantAdminPin(redis, 'shop-a', '12a'));
  await setTenantAdminPin(redis, 'shop-a', '2468');
  assert.equal(kv.get('t:shop-a:dispatch:admin_pin_hash'), pinHash('shop-a', '2468'));
  assert.notEqual(pinHash('shop-b', '2468'), pinHash('shop-a', '2468'));            // 同じ番号でも店舗ごとに別
});
