'use client';
// お客様向けの在庫検索（2026-12-02〜。ユーザー指定）。店内の QR（営業アプリの「展示場」・受付 iPad）から開く
//   車種で探す → 色・年式・グレードで絞り込み、安い／高い・走行距離の短い／長い・年式の新しい順に並べ替え
//   → 車を選ぶと ecar のページと、展示場所の地図（Google マップのピン。社内の呼び名は出さない）
//   リンク（?t=）は3時間で使えなくなる。期限切れなら「もう一度 QR を読んでください」
//   2026-12-02 デザインを刷新（ユーザー指定「もっと現代的に」）: 夕日のショールームの写真（Midjourney、public/dispatch/stock-hero.webp）の上に検索、
//   暗い背景にオレンジ、車の写真（ecar の1枚目）のカード、下から出る詳細
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type Car = {
  id: string; maker: string; model: string; grade: string; gradeInfo: string; year: string; mileage: string; color: string;
  inspection: string; price: string; total: string; repair: string; door: string; displacement: string; fuel: string;
  features: string[]; catchCopy: string; ecarUrl?: string; img?: string; map?: { lat: number; lng: number };
  priceNum: number | null; kmNum: number | null; yearNum: number | null;
};
type Sort = 'cheap' | 'expensive' | 'kmShort' | 'kmLong' | 'new';
const SORTS: { key: Sort; label: string }[] = [
  { key: 'cheap', label: '安い順' }, { key: 'expensive', label: '高い順' },
  { key: 'kmShort', label: '走行距離 短い' }, { key: 'kmLong', label: '走行距離 長い' }, { key: 'new', label: '年式 新しい' },
];
const kmText = (m: string) => (m ? `${m.replace(/K$/i, '')}km` : '');
const manYen = (s: string) => { const m = /([\d.]+)\s*万円/.exec(s ?? ''); return m ? m[1] : null; };

export default function StockPage() {
  return <Suspense fallback={<div className="min-h-screen bg-[#0b0d12]" />}><Stock /></Suspense>;
}

function Stock() {
  const t = useSearchParams().get('t') ?? '';
  const [q, setQ] = useState('');
  const [word, setWord] = useState('');
  const [cars, setCars] = useState<Car[] | null>(null);
  const [total, setTotal] = useState(0);
  const [intro, setIntro] = useState<{ total: number; popular: { model: string; count: number }[] } | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'expired' | 'error'>('idle');
  const [sort, setSort] = useState<Sort>('cheap');
  const [color, setColor] = useState('');
  const [year, setYear] = useState('');
  const [grade, setGrade] = useState('');
  const [open, setOpen] = useState<Car | null>(null);
  const seq = useRef(0);
  const listTop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!t) return; // 印がなければ下で「期限切れ」を出す
    fetch(`/api/dispatch/stock?t=${encodeURIComponent(t)}`).then(async r => {
      if (r.status === 410 || r.status === 401) { setState('expired'); return; }
      setIntro(await r.json());
    }).catch(() => {});
  }, [t]);

  const search = async (w0: string) => {
    const w = w0.trim();
    if (!w || !t) return;
    const my = ++seq.current;
    setQ(w); setWord(w); setState('loading'); setColor(''); setYear(''); setGrade('');
    (document.activeElement as HTMLElement | null)?.blur();
    try {
      const res = await fetch(`/api/dispatch/stock?t=${encodeURIComponent(t)}&q=${encodeURIComponent(w)}`);
      if (my !== seq.current) return;
      if (res.status === 410 || res.status === 401) { setState('expired'); return; }
      const d = await res.json();
      setCars(d.cars); setTotal(d.total); setState('idle');
      // 上の写真が縮み終わってから（0.5秒）一覧の頭へ。早すぎると行き過ぎて「展示場所のご案内」が隠れる
      setTimeout(() => listTop.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 550);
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

  // 展示場所（地図の位置）ごとに、同じ車種が何台あるか（2026-12-03 ユーザー指定「まとまっている展示場を案内」）
  //   お客様には社内の呼び名を出さないので、場所は地図の位置で見分ける
  const spots = useMemo(() => {
    const m = new Map<string, { map: { lat: number; lng: number }; count: number; models: Map<string, number> }>();
    for (const c of cars ?? []) {
      if (!c.map) continue;
      const k = spotKey(c.map);
      const g = m.get(k) ?? { map: c.map, count: 0, models: new Map() };
      g.count++; g.models.set(c.model, (g.models.get(c.model) ?? 0) + 1);
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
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

  if (state === 'expired' || !t) {
    return (
      <Shell>
        <div className="relative h-[100svh] overflow-hidden">
          <img src="/dispatch/stock-hero.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-50" />
          <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-[#0b0d12]/70 to-[#0b0d12]" />
          <div className="relative flex h-full flex-col items-center justify-center px-8 text-center">
            <div className="mb-6 grid h-16 w-16 place-items-center rounded-2xl bg-white/10 text-3xl backdrop-blur">⌛</div>
            <h1 className="text-2xl font-bold tracking-tight text-white">ページの有効期限が切れました</h1>
            <p className="mt-3 text-[15px] leading-relaxed text-white/60">お手数ですが、店内の QR コードを<br />もう一度読み取ってください。</p>
          </div>
        </div>
      </Shell>
    );
  }

  const searched = cars !== null || state === 'loading';
  return (
    <Shell>
      {/* ヒーロー（夕日のショールーム） */}
      <section className={`relative overflow-hidden transition-[height] duration-500 ${searched ? 'h-[300px]' : 'h-[78svh] min-h-[520px]'}`}>
        <img src="/dispatch/stock-hero.webp" alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_60%] scale-105" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/50 via-black/10 to-[#0b0d12]" />
        <div className="relative flex h-full flex-col px-5 pt-[max(env(safe-area-inset-top),20px)]">
          <p className="text-[11px] font-semibold tracking-[0.35em] text-white/80">MATSUSHITA MOTORS</p>
          <div className="mt-auto pb-6">
            {!searched ? (
              <>
                <h1 className="text-[34px] font-bold leading-[1.15] tracking-tight text-white drop-shadow">あなたの一台を、<br />いま探そう。</h1>
                <p className="mt-3 text-sm text-white/70">{intro ? `在庫 ${intro.total.toLocaleString()} 台からお探しいただけます` : '　'}</p>
              </>
            ) : null}
            <SearchBar value={q} onChange={setQ} onSubmit={() => search(q)} />
          </div>
        </div>
      </section>

      {/* 人気の車種（検索の前） */}
      {!searched && intro?.popular.length ? (
        <section className="px-5 pb-12 -mt-1">
          <p className="mb-3 text-xs font-semibold tracking-[0.2em] text-white/40">POPULAR</p>
          <div className="flex flex-wrap gap-2">
            {intro.popular.map(p => (
              <button key={p.model} onClick={() => search(p.model)}
                className="rounded-full border border-white/10 bg-white/[0.06] px-4 py-2 text-[14px] text-white/90 backdrop-blur transition active:scale-95">
                {p.model}<span className="ml-1.5 text-white/40">{p.count}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {searched ? (
        <div ref={listTop} className="scroll-mt-0">
          {/* 並び替え・絞り込み（上に貼り付く） */}
          <div className="sticky top-0 z-30 border-b border-white/5 bg-[#0b0d12]/85 px-5 pb-3 pt-3 backdrop-blur-xl">
            <div className="flex items-baseline justify-between">
              <p className="text-[15px] font-semibold text-white">「{word}」<span className="ml-1 text-white/50">{shown.length}台{shown.length !== total ? ` / ${total}` : ''}</span></p>
            </div>
            <div className="no-scrollbar -mx-5 mt-3 flex gap-2 overflow-x-auto px-5">
              {SORTS.map(s => (
                <button key={s.key} onClick={() => setSort(s.key)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition ${sort === s.key ? 'bg-[#f08c00] text-white' : 'bg-white/[0.07] text-white/70'}`}>
                  {s.label}
                </button>
              ))}
            </div>
            {cars && cars.length > 1 ? (
              <div className="mt-2 grid grid-cols-3 gap-2">
                <Pick label="色" value={color} set={setColor} options={options.colors} />
                <Pick label="年式" value={year} set={setYear} options={options.years} />
                <Pick label="グレード" value={grade} set={setGrade} options={options.grades} />
              </div>
            ) : null}
          </div>

          <main className="px-5 pb-6 pt-4">
            {state === 'idle' && spots.length > 0 ? <Spots word={word} spots={spots} /> : null}
            {state === 'loading' ? <Skeleton />
              : state === 'error' ? <Empty icon="⚠️" text="読み込めませんでした。通信状況を確かめてください。" />
              : cars && cars.length === 0 ? <Empty icon="🔍" text="見つかりませんでした。別の書き方でもお試しください（例：「ステップ」）。" />
              : (
                <ul className="grid gap-4">
                  {shown.map(c => <CarCard key={c.id} car={c} onOpen={() => setOpen(c)} />)}
                </ul>
              )}
            {cars && cars.length > 0 ? (
              <p className="mt-8 text-[11px] leading-relaxed text-white/35">
                ※掲載内容は当店の在庫情報をもとに表示しています。商談中・ご成約済みとなっている場合や、価格・内容が変更となっている場合がございます。最新の状況はスタッフまでお問い合わせください。
              </p>
            ) : null}
          </main>
        </div>
      ) : null}

      {open ? <Detail car={open} sameHere={open.map ? (spots.find(g => spotKey(g.map) === spotKey(open.map!))?.models.get(open.model) ?? 1) : 0} onClose={() => setOpen(null)} /> : null}
    </Shell>
  );
}

const spotKey = (m: { lat: number; lng: number }) => `${m.lat.toFixed(5)},${m.lng.toFixed(5)}`;
const mapLink = (m: { lat: number; lng: number }) => `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lng}`;

// 検索した車種がまとまっている展示場所（多い順に3か所まで）
function Spots({ word, spots }: { word: string; spots: { map: { lat: number; lng: number }; count: number }[] }) {
  const top = spots.slice(0, 3);
  return (
    <section className="mb-5 overflow-hidden rounded-3xl border border-[#f08c00]/25 bg-gradient-to-br from-[#f08c00]/15 to-transparent p-4">
      <p className="text-[12px] font-semibold tracking-wider text-[#ffb347]">📍 展示場所のご案内</p>
      <p className="mt-1 text-[16px] font-bold text-white">「{word}」がいちばん多く並んでいる場所</p>
      <ol className="mt-3 space-y-2">
        {top.map((g, i) => (
          <li key={spotKey(g.map)}>
            <a href={mapLink(g.map)} target="_blank" rel="noopener noreferrer"
              className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 transition active:scale-[0.98] ${i === 0 ? 'bg-[#f08c00] text-white shadow-lg shadow-orange-900/30' : 'bg-white/[0.06] text-white/90'}`}>
              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[13px] font-bold ${i === 0 ? 'bg-white text-[#d97a00]' : 'bg-white/10'}`}>{i + 1}</span>
              <span className="text-[15px] font-semibold">展示場所 {i + 1}</span>
              <span className="ml-auto text-[15px]"><span className="text-[20px] font-bold">{g.count}</span> 台</span>
              <span className="text-[13px] opacity-80">地図 ›</span>
            </a>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[11px] leading-relaxed text-white/40">※地図上の位置はおおよその目安です。展示場所を移動している場合もございます。お気軽にスタッフまでお声がけください。</p>
    </section>
  );
}

function SearchBar({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) {
  return (
    <form className="mt-5" onSubmit={e => { e.preventDefault(); onSubmit(); }}>
      <label className="mb-2 block text-[13px] font-medium text-white/70">見たい車種は？</label>
      <div className="flex items-center gap-2 rounded-2xl border border-white/20 bg-white/15 p-1.5 pl-4 shadow-2xl shadow-black/30 backdrop-blur-xl">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="shrink-0 text-white/70"><circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" /><path d="m20 20-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        <input value={value} onChange={e => onChange(e.target.value)} enterKeyHint="search" placeholder="例：ステップワゴン"
          className="min-w-0 flex-1 bg-transparent py-2.5 text-[17px] text-white placeholder-white/50 outline-none" />
        <button type="submit" className="shrink-0 rounded-xl bg-[#f08c00] px-5 py-2.5 text-[15px] font-bold text-white shadow-lg shadow-orange-900/40 transition active:scale-95">検索</button>
      </div>
    </form>
  );
}

function Pick({ label, value, set, options }: { label: string; value: string; set: (v: string) => void; options: string[] }) {
  return (
    <div className="relative">
      <select value={value} onChange={e => set(e.target.value)} aria-label={label}
        className={`w-full appearance-none truncate rounded-xl border px-3 py-2 pr-7 text-[13px] outline-none ${value ? 'border-[#f08c00]/60 bg-[#f08c00]/15 text-white' : 'border-white/10 bg-white/[0.05] text-white/70'}`}>
        <option value="">{label}：すべて</option>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-white/40">▼</span>
    </div>
  );
}

function CarImage({ src, alt, className }: { src?: string; alt: string; className: string }) {
  const [ok, setOk] = useState(!!src);
  return ok && src
    ? <img src={src} alt={alt} loading="lazy" onError={() => setOk(false)} className={`${className} object-cover`} />
    : (
      <div className={`${className} grid place-items-center bg-gradient-to-br from-[#1c2029] to-[#12151c]`}>
        <svg width="56" height="56" viewBox="0 0 24 24" fill="none" className="text-white/15"><path d="M5 13l1.5-4.5A2 2 0 0 1 8.4 7h7.2a2 2 0 0 1 1.9 1.5L19 13m-14 0h14m-14 0v4h2v-1h10v1h2v-4M7.5 15h.01M16.5 15h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </div>
    );
}

function CarCard({ car: c, onOpen }: { car: Car; onOpen: () => void }) {
  const total = manYen(c.total);
  return (
    <li>
      <button onClick={onOpen} className="group w-full overflow-hidden rounded-3xl border border-white/[0.06] bg-[#14171f] text-left shadow-xl shadow-black/20 transition active:scale-[0.985]">
        <div className="relative">
          {/* ecar の写真は下に店の帯が入っているので、上寄せで切り取る */}
          <CarImage src={c.img} alt={`${c.model} ${c.grade}`} className="aspect-[16/9] w-full object-[50%_0%]" />
          {c.year ? <span className="absolute left-3 top-3 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur">{c.year}</span> : null}
        </div>
        <div className="px-4 pb-4 pt-3">
          <p className="text-[11px] tracking-wider text-white/40">{c.maker}</p>
          <p className="text-[18px] font-bold leading-snug text-white">{c.model}</p>
          <p className="truncate text-[13px] text-white/60">{c.grade}</p>
          <div className="mt-3 flex items-end justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {[kmText(c.mileage), c.color].filter(Boolean).map(x => (
                <span key={x} className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] text-white/60">{x}</span>
              ))}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] text-white/40">支払総額</p>
              <p className="text-[24px] font-bold leading-none tracking-tight text-[#ff9f1c]">{total ?? '—'}<span className="ml-0.5 text-[12px] font-semibold">{total ? '万円' : ''}</span></p>
            </div>
          </div>
        </div>
      </button>
    </li>
  );
}

function Detail({ car: c, sameHere, onClose }: { car: Car; sameHere: number; onClose: () => void }) {
  useEffect(() => { const o = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = o; }; }, []);
  const rows: [string, string][] = ([
    ['年式', c.year], ['走行距離', kmText(c.mileage)], ['色', c.color], ['車検', c.inspection],
    ['本体価格', c.price], ['支払総額', c.total], ['修復歴', c.repair], ['排気量', c.displacement ? `${c.displacement}cc` : ''],
    ['燃料', c.fuel], ['ドア', c.door],
  ] as [string, string][]).filter(([, v]) => v);
  const mapUrl = c.map ? `https://www.google.com/maps/search/?api=1&query=${c.map.lat},${c.map.lng}` : null;
  const total = manYen(c.total);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm animate-[fadeIn_.2s_ease-out]" onClick={onClose}>
      <div className="relative flex max-h-[92svh] w-full max-w-lg flex-col overflow-hidden rounded-t-[28px] bg-[#111319] animate-[slideUp_.28s_cubic-bezier(.2,.8,.2,1)]" onClick={e => e.stopPropagation()}>
        <div className="overflow-y-auto pb-40">
          {mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-3 bg-gradient-to-r from-[#f08c00] to-[#ff9f1c] px-5 py-3.5 pr-12 text-white">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/20 text-xl">📍</span>
              <span className="min-w-0">
                <span className="block text-[12px] font-medium text-white/85">いま、この車の展示場所に</span>
                <span className="block text-[17px] font-bold leading-tight">{c.model}が <span className="text-[22px]">{sameHere}</span> 台あります</span>
              </span>
              <span className="ml-auto shrink-0 rounded-full bg-white px-3 py-1.5 text-[12px] font-bold text-[#d97a00]">地図 ›</span>
            </a>
          ) : null}
          <div className="relative">
            <CarImage src={c.img} alt={`${c.model} ${c.grade}`} className="aspect-[16/10] w-full object-[50%_0%]" />
            <button onClick={onClose} aria-label="閉じる" className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-black/50 text-white backdrop-blur">✕</button>
          </div>
          <div className="px-5 pt-4">
            <p className="text-[12px] tracking-wider text-white/40">{c.maker}</p>
            <h2 className="text-[26px] font-bold leading-tight tracking-tight text-white">{c.model}</h2>
            <p className="mt-0.5 text-[15px] text-white/70">{c.grade}</p>
            <div className="mt-4 flex items-end gap-4 rounded-2xl bg-white/[0.04] p-4">
              <div>
                <p className="text-[11px] text-white/40">支払総額</p>
                <p className="text-[32px] font-bold leading-none tracking-tight text-[#ff9f1c]">{total ?? c.total}<span className="ml-1 text-[14px]">{total ? '万円' : ''}</span></p>
              </div>
              {c.price ? <p className="pb-1 text-[12px] text-white/50">本体 {c.price}</p> : null}
            </div>
            {c.catchCopy ? <p className="mt-4 text-[14px] leading-relaxed text-white/70">{c.catchCopy}</p> : null}

            <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-white/[0.06]">
              {rows.map(([k, v]) => (
                <div key={k} className="bg-[#111319] px-4 py-3">
                  <dt className="text-[11px] text-white/40">{k}</dt>
                  <dd className="mt-0.5 text-[14px] text-white">{v}</dd>
                </div>
              ))}
            </dl>
            {c.gradeInfo ? <p className="mt-4 text-[13px] leading-relaxed text-white/60">{c.gradeInfo}</p> : null}
            {c.features.length ? (
              <>
                <p className="mt-6 text-[11px] font-semibold tracking-[0.2em] text-white/40">EQUIPMENT</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {c.features.map(f => <span key={f} className="rounded-full border border-white/10 px-2.5 py-1 text-[12px] text-white/70">{f}</span>)}
                </div>
              </>
            ) : null}
          </div>
        </div>

        {/* 下に固定のボタン */}
        <div className="absolute inset-x-0 bottom-0 border-t border-white/5 bg-[#111319]/90 px-5 pb-[max(env(safe-area-inset-bottom),16px)] pt-3 backdrop-blur-xl">
          <div className="flex gap-2">
            {c.ecarUrl ? (
              <a href={c.ecarUrl} target="_blank" rel="noopener noreferrer" className="flex-1 rounded-2xl bg-[#f08c00] py-3.5 text-center text-[15px] font-bold text-white shadow-lg shadow-orange-900/40">
                写真・詳細を見る
              </a>
            ) : null}
            {mapUrl ? (
              <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="flex-1 rounded-2xl border border-white/15 bg-white/[0.06] py-3.5 text-center text-[15px] font-bold text-white">
                📍 展示場所
              </a>
            ) : null}
          </div>
          {/* 位置の誤差・展示場所の移動についての注意（誤認を招かないよう「目安」であることを明示） */}
          <p className="mt-2 text-[11px] leading-relaxed text-white/40">
            {mapUrl
              ? '※地図上の位置はおおよその目安です。実際の展示位置と多少異なる場合や、展示場所を移動している場合がございます。お車が見つからないときは、お気軽にスタッフまでお声がけください。'
              : '※展示場所はスタッフにお尋ねください。'}
          </p>
        </div>
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <ul className="grid gap-4">
      {[0, 1, 2].map(i => (
        <li key={i} className="overflow-hidden rounded-3xl bg-[#14171f]">
          <div className="aspect-[16/10] w-full animate-pulse bg-white/[0.04]" />
          <div className="space-y-2 p-4"><div className="h-4 w-1/2 animate-pulse rounded bg-white/[0.06]" /><div className="h-3 w-1/3 animate-pulse rounded bg-white/[0.04]" /></div>
        </li>
      ))}
    </ul>
  );
}

function Empty({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="py-16 text-center">
      <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-white/[0.06] text-2xl">{icon}</div>
      <p className="text-[14px] leading-relaxed text-white/60">{text}</p>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#0b0d12] font-sans antialiased">
      <style>{`
        @keyframes fadeIn { from { opacity: 0 } to { opacity: 1 } }
        @keyframes slideUp { from { transform: translateY(40px); opacity: .6 } to { transform: none; opacity: 1 } }
        .no-scrollbar::-webkit-scrollbar { display: none } .no-scrollbar { scrollbar-width: none }
      `}</style>
      <div className="mx-auto max-w-lg">{children}</div>
    </div>
  );
}
