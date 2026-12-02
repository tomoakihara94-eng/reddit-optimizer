'use client';
// お客様向けの在庫検索（2026-12-02〜。ユーザー指定）。店内の QR（営業アプリの「展示場」・受付 iPad）から開く
//   車種で探す → 色・年式・グレードで絞り込み、安い／高い・走行距離の短い／長い・年式の新しい順に並べ替え
//   → 車を選ぶと ecar のページと、展示場所の地図（Google マップのピン。社内の呼び名は出さない）
//   リンク（?t=）は3時間で使えなくなる。期限切れなら「もう一度 QR を読んでください」
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type Car = {
  id: string; maker: string; model: string; grade: string; gradeInfo: string; year: string; mileage: string; color: string;
  inspection: string; price: string; total: string; repair: string; door: string; displacement: string; fuel: string;
  features: string[]; catchCopy: string; ecarUrl?: string; map?: { lat: number; lng: number };
  priceNum: number | null; kmNum: number | null; yearNum: number | null;
};
type Sort = 'cheap' | 'expensive' | 'kmShort' | 'kmLong' | 'new';
const SORTS: { key: Sort; label: string }[] = [
  { key: 'cheap', label: '安い順' }, { key: 'expensive', label: '高い順' },
  { key: 'kmShort', label: '走行距離の短い順' }, { key: 'kmLong', label: '走行距離の長い順' }, { key: 'new', label: '年式の新しい順' },
];
const ORANGE = '#f08c00';

export default function StockPage() {
  return <Suspense fallback={null}><Stock /></Suspense>;
}

function Stock() {
  const t = useSearchParams().get('t') ?? '';
  const [q, setQ] = useState('');
  const [cars, setCars] = useState<Car[] | null>(null);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<'idle' | 'loading' | 'expired' | 'error'>('idle');
  const [sort, setSort] = useState<Sort>('cheap');
  const [color, setColor] = useState('');
  const [year, setYear] = useState('');
  const [grade, setGrade] = useState('');
  const [open, setOpen] = useState<Car | null>(null);
  const seq = useRef(0);

  useEffect(() => { if (!t) setState('expired'); }, [t]);

  const search = async (word: string) => {
    const w = word.trim();
    if (!w || !t) return;
    const my = ++seq.current;
    setState('loading'); setColor(''); setYear(''); setGrade('');
    try {
      const res = await fetch(`/api/dispatch/stock?t=${encodeURIComponent(t)}&q=${encodeURIComponent(w)}`);
      if (my !== seq.current) return;
      if (res.status === 410 || res.status === 401) { setState('expired'); return; }
      const d = await res.json();
      setCars(d.cars); setTotal(d.total); setState('idle');
    } catch {
      if (my === seq.current) setState('error');
    }
  };

  const options = useMemo(() => {
    const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
    const list = cars ?? [];
    return {
      colors: uniq(list.map(c => c.color)).sort(),
      years: uniq(list.map(c => c.year)).sort((a, b) => b.localeCompare(a)),
      grades: uniq(list.map(c => c.grade)).sort(),
    };
  }, [cars]);

  const shown = useMemo(() => {
    const list = (cars ?? []).filter(c => (!color || c.color === color) && (!year || c.year === year) && (!grade || c.grade === grade));
    const v = (n: number | null, big: boolean) => (n === null ? (big ? -Infinity : Infinity) : n);
    const by: Record<Sort, (a: Car, b: Car) => number> = {
      cheap: (a, b) => v(a.priceNum, false) - v(b.priceNum, false),
      expensive: (a, b) => v(b.priceNum, true) - v(a.priceNum, true),
      kmShort: (a, b) => v(a.kmNum, false) - v(b.kmNum, false),
      kmLong: (a, b) => v(b.kmNum, true) - v(a.kmNum, true),
      new: (a, b) => v(b.yearNum, true) - v(a.yearNum, true),
    };
    return [...list].sort(by[sort]);
  }, [cars, sort, color, year, grade]);

  if (state === 'expired') {
    return (
      <Shell>
        <div className="mt-24 text-center px-6">
          <p className="text-5xl mb-4">⌛</p>
          <h1 className="text-xl font-bold text-slate-800">ページの有効期限が切れました</h1>
          <p className="text-slate-500 mt-3 leading-relaxed">お手数ですが、店内の QR コードをもう一度読み取ってください。</p>
        </div>
      </Shell>
    );
  }

  const select = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[15px] text-slate-800';
  return (
    <Shell>
      <header className="px-5 pt-8 pb-4">
        <p className="text-xs tracking-[0.3em] font-semibold" style={{ color: ORANGE }}>MATSUSHITA MOTORS</p>
        <h1 className="text-2xl font-bold text-slate-900 mt-1">在庫を探す</h1>
      </header>

      <form className="px-5" onSubmit={e => { e.preventDefault(); search(q); }}>
        <label className="text-sm font-semibold text-slate-600">見たい車種は？</label>
        <div className="mt-2 flex gap-2">
          <input value={q} onChange={e => setQ(e.target.value)} enterKeyHint="search" placeholder="例：ステップワゴン"
            className="flex-1 min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-[17px] text-slate-900 shadow-sm outline-none focus:border-orange-400" />
          <button type="submit" className="shrink-0 rounded-2xl px-5 text-white font-bold text-[16px] shadow-sm" style={{ background: ORANGE }}>検索</button>
        </div>
      </form>

      {cars && cars.length > 0 ? (
        <section className="px-5 mt-5 grid grid-cols-2 gap-2">
          <div className="col-span-2">
            <select className={select} value={sort} onChange={e => setSort(e.target.value as Sort)} aria-label="並び替え">
              {SORTS.map(s => <option key={s.key} value={s.key}>並び替え：{s.label}</option>)}
            </select>
          </div>
          <select className={select} value={color} onChange={e => setColor(e.target.value)} aria-label="色">
            <option value="">色：すべて</option>{options.colors.map(o => <option key={o}>{o}</option>)}
          </select>
          <select className={select} value={year} onChange={e => setYear(e.target.value)} aria-label="年式">
            <option value="">年式：すべて</option>{options.years.map(o => <option key={o}>{o}</option>)}
          </select>
          <div className="col-span-2">
            <select className={select} value={grade} onChange={e => setGrade(e.target.value)} aria-label="グレード">
              <option value="">グレード：すべて</option>{options.grades.map(o => <option key={o}>{o}</option>)}
            </select>
          </div>
        </section>
      ) : null}

      <main className="px-5 mt-4 pb-16">
        {state === 'loading' ? <p className="text-center text-slate-400 py-10">探しています…</p>
          : state === 'error' ? <p className="text-center text-rose-500 py-10">読み込めませんでした。通信状況を確かめてください。</p>
          : cars === null ? <p className="text-center text-slate-400 py-10 leading-relaxed">車種の名前を入れて「検索」を押してください。<br />一部だけでも探せます（例：「ステップ」）</p>
          : cars.length === 0 ? <p className="text-center text-slate-500 py-10">見つかりませんでした。別の書き方でもお試しください。</p>
          : (
            <>
              <p className="text-sm text-slate-500 mb-3">{shown.length}台{shown.length !== total ? `（全${total}台中）` : ''}</p>
              <ul className="space-y-3">
                {shown.map(c => (
                  <li key={c.id}>
                    <button onClick={() => setOpen(c)} className="w-full text-left rounded-2xl bg-white border border-slate-100 shadow-sm px-4 py-3.5 active:scale-[0.99] transition">
                      <p className="text-xs text-slate-400">{c.maker}</p>
                      <p className="text-[17px] font-bold text-slate-900 leading-snug">{c.model} <span className="font-semibold text-slate-700">{c.grade}</span></p>
                      <p className="text-sm text-slate-500 mt-1">{[c.year, c.mileage && `${c.mileage.replace(/K$/, '')}km`, c.color].filter(Boolean).join('・')}</p>
                      <div className="flex items-end justify-between mt-2">
                        <p className="text-sm text-slate-500">支払総額 <span className="text-xl font-bold" style={{ color: ORANGE }}>{c.total || '—'}</span></p>
                        <span className="text-slate-300 text-xl">›</span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
      </main>

      {cars && cars.length > 0 ? (
        <p className="px-5 pb-10 -mt-10 text-xs text-slate-400 leading-relaxed">
          ※掲載内容は当店の在庫情報をもとに表示しています。商談中・ご成約済みとなっている場合や、価格・内容が変更となっている場合がございます。最新の状況はスタッフまでお問い合わせください。
        </p>
      ) : null}

      {open ? <Detail car={open} onClose={() => setOpen(null)} /> : null}
    </Shell>
  );
}

function Detail({ car: c, onClose }: { car: Car; onClose: () => void }) {
  const rows: [string, string][] = ([
    ['年式', c.year], ['走行距離', c.mileage ? `${c.mileage.replace(/K$/, '')}km` : ''], ['色', c.color], ['車検', c.inspection],
    ['本体価格', c.price], ['支払総額', c.total], ['修復歴', c.repair], ['排気量', c.displacement ? `${c.displacement}cc` : ''],
    ['燃料', c.fuel], ['ドア', c.door],
  ] as [string, string][]).filter(([, v]) => v);
  const mapUrl = c.map ? `https://www.google.com/maps/search/?api=1&query=${c.map.lat},${c.map.lng}` : null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl bg-white px-5 pt-3 pb-8" onClick={e => e.stopPropagation()}>
        <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 mb-4" />
        <p className="text-xs text-slate-400">{c.maker}</p>
        <h2 className="text-xl font-bold text-slate-900 leading-snug">{c.model}</h2>
        <p className="text-[15px] font-semibold text-slate-700">{c.grade}</p>
        {c.catchCopy ? <p className="text-sm text-slate-500 mt-2">{c.catchCopy}</p> : null}

        <div className="mt-4 space-y-2">
          {c.ecarUrl ? (
            <a href={c.ecarUrl} target="_blank" rel="noopener noreferrer" className="block w-full rounded-2xl py-3.5 text-center text-white font-bold" style={{ background: ORANGE }}>
              写真・詳しい情報を見る（ecar）
            </a>
          ) : null}
          {mapUrl ? (
            <>
              <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="block w-full rounded-2xl py-3.5 text-center font-bold border-2" style={{ borderColor: ORANGE, color: ORANGE }}>
                📍 展示場所を地図で見る
              </a>
              {/* 位置の誤差・展示場所の移動についての注意（2026-12-02 ユーザー指定。誤認を招かないよう「目安」であることを明示） */}
              <p className="text-xs text-slate-500 leading-relaxed px-1">
                ※地図上の位置はおおよその目安です。実際の展示位置と多少異なる場合や、展示場所を移動している場合がございます。お車が見つからないときは、お気軽にスタッフまでお声がけください。
              </p>
            </>
          ) : (
            <p className="rounded-2xl bg-slate-50 py-3 text-center text-sm text-slate-500">展示場所はスタッフにお尋ねください</p>
          )}
        </div>

        <dl className="mt-5 divide-y divide-slate-100 border-y border-slate-100">
          {rows.map(([k, v]) => (
            <div key={k} className="flex py-2.5 text-[15px]"><dt className="w-24 shrink-0 text-slate-500">{k}</dt><dd className="text-slate-900">{v}</dd></div>
          ))}
        </dl>
        {c.gradeInfo ? <p className="mt-3 text-sm text-slate-600 leading-relaxed">{c.gradeInfo}</p> : null}
        {c.features.length ? (
          <>
            <p className="mt-4 text-xs font-semibold text-slate-400 tracking-wider">装備</p>
            <p className="mt-1 text-sm text-slate-700 leading-relaxed">{c.features.join('・')}</p>
          </>
        ) : null}
        <button onClick={onClose} className="mt-6 w-full rounded-2xl bg-slate-100 py-3 font-semibold text-slate-700">閉じる</button>
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-[#f6f7fa] max-w-lg mx-auto">{children}</div>;
}
