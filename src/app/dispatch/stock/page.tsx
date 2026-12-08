'use client';
// お客様向けの在庫検索（2026-12-02〜。ユーザー指定）。店内の QR（営業アプリの「展示場」・受付 iPad）から開く
//   車種で探す → 色・年式・グレードで絞り込み、安い／高い・走行距離の短い／長い・年式の新しい順に並べ替え
//   → 車を選ぶと ecar のページと、展示場所の地図（Google マップのピン。社内の呼び名は出さない）
//   検索結果の上に「その車種がいちばん多く並んでいる展示場所」、詳細の一番上に「この場所に◯台」（2026-12-03）
//   リンク（?t=）は3時間で使えなくなる。期限切れなら「もう一度 QR を読んでください」
//   デザイン: 夕日のショールームの写真（Midjourney、public/dispatch/stock-hero.webp）、暗い背景にオレンジ、
//   文字は Zen Kaku Gothic New＋数字は Inter（layout.tsx）。2026-12-03 もう一段上の仕上げ（ユーザー指定）
import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';

type Car = {
  id: string; maker: string; model: string; grade: string; gradeInfo: string; year: string; mileage: string; color: string;
  inspection: string; price: string; total: string; repair: string; door: string; displacement: string; fuel: string;
  features: string[]; catchCopy: string; ecarUrl?: string; img?: string; map?: { lat: number; lng: number };
  priceNum: number | null; kmNum: number | null; yearNum: number | null;
};
type LatLng = { lat: number; lng: number };
type Spot = { map: LatLng; count: number; models: Map<string, number> };
type Sort = 'cheap' | 'expensive' | 'kmShort' | 'kmLong' | 'new';
const SORTS: { key: Sort; label: string }[] = [
  { key: 'cheap', label: '価格が安い' }, { key: 'expensive', label: '価格が高い' },
  { key: 'kmShort', label: '走行距離が短い' }, { key: 'kmLong', label: '走行距離が長い' }, { key: 'new', label: '年式が新しい' },
];

// 注意書き（2026-12-03 法律面に配慮した言い回しで。断定せず「可能性」、責任を負う表現を避け、問い合わせ先を示す）
const NOTE_NOT_LISTED = 'インターネット等でご覧いただいたお車がこちらに見当たらない場合は、展示・登録の準備中のため掲載への反映が完了していないか、すでにご成約済みとなっている可能性がございます。恐れ入りますが、スタッフまでお気軽にお尋ねください。';
const NOTE_CONTENT = '掲載内容は当店の在庫情報をもとに表示しております。商談中・ご成約済みとなっている場合や、価格・仕様等が変更となっている場合がございます。最新の状況はスタッフまでお問い合わせください。';
const NOTE_MAP = '地図上の位置はおおよその目安です。実際の展示位置と多少異なる場合や、展示場所を移動している場合がございます。お車が見つからないときは、お気軽にスタッフまでお声がけください。';

const kmText = (m: string) => (m ? `${m.replace(/K$/i, '')}km` : '');
const manYen = (s: string) => { const m = /([\d.]+)\s*万円/.exec(s ?? ''); return m ? m[1] : null; };
const spotKey = (m: LatLng) => `${m.lat.toFixed(5)},${m.lng.toFixed(5)}`;
const mapLink = (m: LatLng) => `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lng}`;
const NUM = 'font-[family-name:var(--font-num)] tabular-nums';

export default function StockPage() {
  return <Suspense fallback={<div className="min-h-screen bg-[#0a0b0f]" />}><Stock /></Suspense>;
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

  // 展示場所（地図の位置）ごとに、同じ車種が何台あるか（社内の呼び名は出さないので、地図の位置で見分ける）
  const spots = useMemo(() => {
    const m = new Map<string, Spot>();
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

  const filtered = !!(color || year || grade);

  if (state === 'expired' || !t) {
    return (
      <Shell>
        <div className="relative h-[100svh] overflow-hidden">
          <img src="/dispatch/stock-hero.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" />
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-[#0a0b0f]/75 to-[#0a0b0f]" />
          <div className="relative flex h-full flex-col items-center justify-center px-8 text-center fade-up">
            <Brand />
            <div className="mt-10 grid h-16 w-16 place-items-center rounded-[22px] border border-white/10 bg-white/[0.06] text-3xl backdrop-blur-xl">⌛</div>
            <h1 className="mt-6 text-[22px] font-bold tracking-tight text-white">ページの有効期限が切れました</h1>
            <p className="mt-3 text-[15px] leading-relaxed text-white/55">お手数ですが、店内の QR コードを<br />もう一度読み取ってください。</p>
          </div>
        </div>
      </Shell>
    );
  }

  const searched = cars !== null || state === 'loading';
  return (
    <Shell>
      {/* ヒーロー（夕日のショールーム） */}
      <section className={`relative overflow-hidden transition-[height] duration-500 ease-[cubic-bezier(.2,.8,.2,1)] ${searched ? 'h-[290px]' : 'h-[82svh] min-h-[560px]'}`}>
        <img src="/dispatch/stock-hero.webp" alt="" className="kenburns absolute inset-0 h-full w-full object-cover object-[50%_62%]" />
        <div className="absolute inset-0 bg-[radial-gradient(120%_70%_at_50%_0%,transparent_40%,rgba(0,0,0,.55)_100%)]" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-[#0a0b0f]" />
        <div className="relative flex h-full flex-col px-5 pt-[max(env(safe-area-inset-top),18px)]">
          <div className="flex items-center justify-between">
            <Brand />
            <span className="rounded-full border border-white/15 bg-black/20 px-3 py-1 text-[11px] font-medium text-white/80 backdrop-blur-md">在庫検索</span>
          </div>
          <div className="mt-auto pb-6">
            {!searched ? (
              <div className="fade-up">
                <p className="text-[12px] font-semibold tracking-[0.25em] text-[#ffb347]">FIND YOUR CAR</p>
                <h1 className="mt-2 text-[36px] font-black leading-[1.12] tracking-tight text-white [text-shadow:0_2px_24px_rgba(0,0,0,.35)]">
                  あなたの一台を、<br />いま探そう。
                </h1>
                <p className="mt-3 text-[14px] text-white/75">
                  {intro ? <>店内の在庫 <CountUp to={intro.total} className={`${NUM} text-[18px] font-semibold text-white`} /> 台からお探しいただけます</> : ' '}
                </p>
              </div>
            ) : null}
            <SearchBar value={q} onChange={setQ} onSubmit={() => search(q)} onVoice={search} compact={searched} />
          </div>
        </div>
      </section>

      {/* 最初の画面: 人気の車種・できること */}
      {!searched ? (
        <section className="px-5 pb-10">
          {intro?.popular.length ? (
            <>
              <SectionTitle en="POPULAR" ja="在庫の多い車種" />
              <div className="mt-3 flex flex-wrap gap-2">
                {intro.popular.map((p, i) => (
                  <button key={p.model} onClick={() => search(p.model)} style={{ animationDelay: `${i * 40}ms` }}
                    className="fade-up group rounded-full border border-white/10 bg-white/[0.05] py-2 pl-4 pr-3 text-[14px] text-white/90 transition hover:border-[#f08c00]/50 active:scale-95">
                    {p.model}
                    <span className={`${NUM} ml-2 rounded-full bg-white/[0.08] px-2 py-0.5 text-[11px] text-white/55 group-hover:text-white/80`}>{p.count}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <div className="mt-9 grid grid-cols-3 gap-2">
            <Feature icon={<IconSearch />} title="車種で検索" text="一部だけでもOK" />
            <Feature icon={<IconPin />} title="展示場所" text="地図でご案内" />
            <Feature icon={<IconCamera />} title="写真・詳細" text="公式サイトで" />
          </div>
          <Notes className="mt-10" items={[NOTE_NOT_LISTED]} />
          <Footer />
        </section>
      ) : null}

      {searched ? (
        <div ref={listTop}>
          {/* 並び替え・絞り込み（上に貼り付く） */}
          <div className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#0a0b0f]/80 px-5 pb-3 pt-3 backdrop-blur-2xl backdrop-saturate-150">
            <div className="flex items-baseline gap-2">
              <p className="truncate text-[16px] font-bold text-white">「{word}」</p>
              <p className="shrink-0 text-[13px] text-white/45">
                <span className={`${NUM} text-[17px] font-semibold text-white`}>{shown.length}</span> 台{filtered ? <span className="ml-1">／ {total}</span> : null}
              </p>
              {filtered ? (
                <button onClick={() => { setColor(''); setYear(''); setGrade(''); }} className="ml-auto shrink-0 text-[12px] font-medium text-[#ffb347]">条件をクリア</button>
              ) : null}
            </div>
            <div className="no-scrollbar fade-x -mx-5 mt-3 flex gap-2 overflow-x-auto px-5">
              {SORTS.map(s => (
                <button key={s.key} onClick={() => setSort(s.key)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition ${sort === s.key ? 'bg-white text-[#0a0b0f]' : 'bg-white/[0.06] text-white/65 hover:text-white'}`}>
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

          <main className="px-5 pb-4 pt-5">
            {state === 'idle' && spots.length > 0 ? <Spots word={word} spots={spots} /> : null}
            {state === 'loading' ? <Skeleton />
              : state === 'error' ? <Empty icon="⚠️" title="読み込めませんでした" text="通信状況をご確認のうえ、もう一度お試しください。" />
              : cars && cars.length === 0 ? <Empty icon="🔍" title={`「${word}」は見つかりませんでした`} text={`別の書き方でもお試しください（例：「ステップ」）。\n\n${NOTE_NOT_LISTED}`} />
              : shown.length === 0 ? <Empty icon="🧭" title="条件に合うお車がありません" text="絞り込みの条件を変えてお試しください。" />
              : (
                <ul className="grid gap-4">
                  {shown.map((c, i) => <CarCard key={c.id} car={c} index={i} onOpen={() => setOpen(c)} />)}
                </ul>
              )}
            {cars && cars.length > 0 ? <Notes className="mt-10" items={[NOTE_NOT_LISTED, NOTE_CONTENT]} /> : null}
            <Footer />
          </main>
        </div>
      ) : null}

      {open ? <Detail car={open} sameHere={open.map ? (spots.find(g => spotKey(g.map) === spotKey(open.map!))?.models.get(open.model) ?? 1) : 0} onClose={() => setOpen(null)} /> : null}
    </Shell>
  );
}

/* ───────── 部品 ───────── */

function Brand() {
  return (
    <div className="flex items-center gap-2">
      <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-[#ffb347] to-[#f08c00] text-[13px] font-black text-white shadow-lg shadow-orange-900/40">M</span>
      <span className="text-[11px] font-bold tracking-[0.32em] text-white/90">MATSUSHITA MOTORS</span>
    </div>
  );
}

function SectionTitle({ en, ja }: { en: string; ja: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <p className={`${NUM} text-[11px] font-semibold tracking-[0.28em] text-white/35`}>{en}</p>
      <p className="text-[13px] font-medium text-white/60">{ja}</p>
    </div>
  );
}

// 音声で車種検索（2026-12-08〜。ユーザー指定「/voice を使いたい」）
//   ブラウザの音声認識（Safari・Chrome）で聞き取り → /voice と同じ /api/voice-search で車名の正式表記にして検索（「エヌボックス」→ N-BOX）
//   音声認識がないブラウザではマイクを出さない。車名を取れなかったときは聞き取った言葉のまま検索
type Voice = 'off' | 'ready' | 'listening' | 'thinking';
const noSubscribe = () => () => {};
const hasSpeech = () => { const w = window as unknown as { webkitSpeechRecognition?: unknown; SpeechRecognition?: unknown }; return !!(w.webkitSpeechRecognition || w.SpeechRecognition); };
function useVoiceSearch(onWord: (w: string) => void) {
  const supported = useSyncExternalStore(noSubscribe, hasSpeech, () => false);
  const [st, setState] = useState<Exclude<Voice, 'off'>>('ready');
  const state: Voice = supported ? st : 'off';
  const rec = useRef<{ stop: () => void } | null>(null);
  const start = () => {
    if (state === 'listening') { rec.current?.stop(); return; }
    if (state !== 'ready') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const r = new (w.webkitSpeechRecognition ?? w.SpeechRecognition)();
    r.lang = 'ja-JP'; r.interimResults = false; r.maxAlternatives = 1;
    let heard = false;
    r.onstart = () => setState('listening');
    r.onend = () => { if (!heard) setState('ready'); };
    r.onerror = () => setState('ready');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onresult = async (e: any) => {
      heard = true;
      const said = String(e.results[0][0].transcript ?? '').trim();
      setState('thinking');
      let word = said.replace(/(は|って)?(ある|あります)?(か)?[？?。]*$/, '');
      try {
        const res = await fetch('/api/voice-search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript: said }) });
        const d = await res.json() as { model?: string | null };
        if (d.model) word = d.model;
      } catch { /* 聞き取った言葉のまま */ }
      setState('ready');
      if (word) onWord(word);
    };
    rec.current = r;
    r.start();
  };
  return { state, start };
}

function SearchBar({ value, onChange, onSubmit, onVoice, compact }: { value: string; onChange: (v: string) => void; onSubmit: () => void; onVoice: (w: string) => void; compact: boolean }) {
  const voice = useVoiceSearch(onVoice);
  const listening = voice.state === 'listening';
  return (
    <form className={compact ? 'mt-0' : 'mt-6'} onSubmit={e => { e.preventDefault(); onSubmit(); }}>
      {!compact ? <label htmlFor="q" className="mb-2 block text-[13px] font-medium text-white/75">見たい車種は？{voice.state !== 'off' ? '（🎤 で話して探せます）' : ''}</label> : null}
      <div className="group flex items-center gap-2 rounded-[20px] border border-white/20 bg-white/[0.14] p-1.5 pl-4 shadow-[0_20px_60px_-20px_rgba(0,0,0,.7),inset_0_1px_0_rgba(255,255,255,.18)] backdrop-blur-2xl transition focus-within:border-[#ffb347]/70 focus-within:bg-white/[0.18]">
        <IconSearch className="h-[18px] w-[18px] shrink-0 text-white/70" />
        <input id="q" value={listening ? '' : value} onChange={e => onChange(e.target.value)} enterKeyHint="search"
          placeholder={listening ? 'お話しください…' : voice.state === 'thinking' ? '聞き取っています…' : '例：フリード、セレナ'} autoComplete="off"
          className="min-w-0 flex-1 bg-transparent py-2.5 text-[17px] text-white placeholder-white/45 outline-none" />
        {voice.state !== 'off' ? (
          <button type="button" onClick={voice.start} aria-label={listening ? '音声入力をやめる' : '音声で探す'}
            className={`relative grid h-[42px] w-[42px] shrink-0 place-items-center rounded-2xl transition active:scale-95 ${listening ? 'bg-[#ff3b30] text-white' : 'bg-white/[0.16] text-white'}`}>
            {listening ? <span className="absolute inset-0 animate-ping rounded-2xl bg-[#ff3b30]/50" /> : null}
            <IconMic className={`relative h-[20px] w-[20px] ${voice.state === 'thinking' ? 'animate-pulse' : ''}`} />
          </button>
        ) : null}
        <button type="submit" className="shrink-0 rounded-2xl bg-gradient-to-b from-[#ffa726] to-[#f08c00] px-5 py-2.5 text-[15px] font-bold text-white shadow-[0_8px_24px_-6px_rgba(240,140,0,.7),inset_0_1px_0_rgba(255,255,255,.35)] transition active:scale-95">
          検索
        </button>
      </div>
    </form>
  );
}

function Pick({ label, value, set, options }: { label: string; value: string; set: (v: string) => void; options: string[] }) {
  return (
    <div className="relative">
      <select value={value} onChange={e => set(e.target.value)} aria-label={label}
        className={`w-full appearance-none truncate rounded-xl border px-3 py-2 pr-7 text-[13px] outline-none transition ${value ? 'border-[#f08c00]/60 bg-[#f08c00]/15 text-white' : 'border-white/[0.08] bg-white/[0.04] text-white/65'}`}>
        <option value="">{label}</option>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
      <svg width="10" height="10" viewBox="0 0 10 10" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40"><path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
    </div>
  );
}

// 検索した車種がまとまっている展示場所（多い順に3か所まで）
function Spots({ word, spots }: { word: string; spots: Spot[] }) {
  const top = spots.slice(0, 3);
  const max = top[0]?.count ?? 1;
  return (
    <section className="fade-up relative mb-6 overflow-hidden rounded-[26px] border border-white/[0.08] bg-[#121419] p-4">
      <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[#f08c00]/25 blur-3xl" />
      <div className="relative">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#ffb347]"><IconPin className="h-4 w-4" />展示場所のご案内</div>
        <p className="mt-1.5 text-[17px] font-bold leading-snug text-white">「{word}」がいちばん多く並んでいる場所</p>
        <ol className="mt-4 space-y-2">
          {top.map((g, i) => (
            <li key={spotKey(g.map)}>
              <a href={mapLink(g.map)} target="_blank" rel="noopener noreferrer"
                className={`relative flex items-center gap-3 overflow-hidden rounded-2xl px-3.5 py-3 transition active:scale-[0.98] ${i === 0 ? 'bg-gradient-to-r from-[#f08c00] to-[#ff9f1c] text-white shadow-[0_12px_30px_-10px_rgba(240,140,0,.8)]' : 'bg-white/[0.05] text-white/90'}`}>
                {i > 0 ? <span className="absolute inset-y-0 left-0 bg-white/[0.04]" style={{ width: `${(g.count / max) * 100}%` }} /> : null}
                <span className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-[13px] font-bold ${NUM} ${i === 0 ? 'bg-white text-[#d97a00]' : 'bg-white/10'}`}>{i + 1}</span>
                <span className="relative text-[15px] font-semibold">展示場所 {i + 1}{i === 0 ? <span className="ml-2 rounded-full bg-white/25 px-2 py-0.5 text-[10px] font-bold">いちばん多い</span> : null}</span>
                <span className="relative ml-auto text-[14px]"><span className={`${NUM} text-[22px] font-bold`}>{g.count}</span> 台</span>
                <span className="relative text-[12px] font-medium opacity-80">地図 ›</span>
              </a>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[11px] leading-relaxed text-white/40">※{NOTE_MAP}</p>
      </div>
    </section>
  );
}

function CarImage({ src, alt, className, priority }: { src?: string; alt: string; className: string; priority?: boolean }) {
  const [ok, setOk] = useState(!!src);
  const [loaded, setLoaded] = useState(false);
  if (!ok || !src) {
    return (
      <div className={`${className} grid place-items-center bg-gradient-to-br from-[#1b1e26] to-[#111318]`}>
        <IconCar className="h-14 w-14 text-white/10" />
      </div>
    );
  }
  return (
    <div className={`${className} relative overflow-hidden bg-[#15171d]`}>
      {!loaded ? <div className="shimmer absolute inset-0" /> : null}
      {/* ecar の写真は下に店の帯が入っているので、上寄せで切り取る */}
      <img src={src} alt={alt} loading={priority ? 'eager' : 'lazy'} onLoad={() => setLoaded(true)} onError={() => setOk(false)}
        className={`h-full w-full object-cover object-[50%_0%] transition duration-700 ${loaded ? 'scale-100 opacity-100' : 'scale-[1.03] opacity-0'}`} />
    </div>
  );
}

function CarCard({ car: c, index, onOpen }: { car: Car; index: number; onOpen: () => void }) {
  const total = manYen(c.total);
  return (
    <li className="fade-up" style={{ animationDelay: `${Math.min(index, 8) * 50}ms` }}>
      <button onClick={onOpen}
        className="group w-full overflow-hidden rounded-[26px] border border-white/[0.07] bg-[#121419] text-left shadow-[0_24px_60px_-30px_rgba(0,0,0,.8)] transition active:scale-[0.985]">
        <div className="relative">
          <CarImage src={c.img} alt={`${c.model} ${c.grade}`} className="aspect-[16/9] w-full" priority={index < 2} />
          <div className="absolute left-3 top-3 flex gap-1.5">
            {c.year ? <span className={`${NUM} rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md`}>{c.year}</span> : null}
            {c.repair === '無し' ? <span className="rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md">修復歴なし</span> : null}
          </div>
        </div>
        <div className="px-4 pb-4 pt-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] tracking-[0.12em] text-white/40">{c.maker}</p>
              <p className="text-[19px] font-bold leading-snug tracking-tight text-white">{c.model}</p>
              <p className="truncate text-[13px] text-white/55">{c.grade}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] text-white/40">支払総額</p>
              <p className="leading-none text-[#ffa726]"><span className={`${NUM} text-[26px] font-bold tracking-tight`}>{total ?? '—'}</span><span className="ml-0.5 text-[12px] font-semibold">{total ? '万円' : ''}</span></p>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-3 border-t border-white/[0.06] pt-3 text-[12px] text-white/55">
            {c.mileage ? <span className="flex items-center gap-1"><IconGauge className="h-3.5 w-3.5" /><span className={NUM}>{kmText(c.mileage)}</span></span> : null}
            {c.color ? <span className="flex min-w-0 items-center gap-1"><IconDrop className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{c.color}</span></span> : null}
            {c.map ? <span className="ml-auto flex shrink-0 items-center gap-1 text-[#ffb347]"><IconPin className="h-3.5 w-3.5" />地図あり</span> : null}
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
    ['修復歴', c.repair], ['排気量', c.displacement ? `${c.displacement}cc` : ''], ['燃料', c.fuel], ['ドア', c.door],
  ] as [string, string][]).filter(([, v]) => v);
  const mapUrl = c.map ? mapLink(c.map) : null;
  const total = manYen(c.total);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm [animation:fadeIn_.2s_ease-out]" onClick={onClose}>
      <div className="relative flex max-h-[93svh] w-full max-w-lg flex-col overflow-hidden rounded-t-[30px] border-t border-white/10 bg-[#0f1116] [animation:slideUp_.32s_cubic-bezier(.2,.8,.2,1)]" onClick={e => e.stopPropagation()}>
        <div className="absolute left-1/2 top-2 z-20 h-1.5 w-10 -translate-x-1/2 rounded-full bg-white/30" />
        <div className="overflow-y-auto pb-44">
          {mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noopener noreferrer"
              className="relative flex items-center gap-3 overflow-hidden bg-gradient-to-r from-[#f08c00] to-[#ff9f1c] px-5 pb-3.5 pt-5 text-white">
              <span className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/20 blur-2xl" />
              <span className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/20 ring-1 ring-white/30"><IconPin className="h-5 w-5" /></span>
              <span className="relative min-w-0">
                <span className="block text-[12px] font-medium text-white/90">いま、この車の展示場所に</span>
                <span className="block text-[16px] font-bold leading-tight">{c.model}が <span className={`${NUM} text-[24px]`}>{sameHere}</span> 台あります</span>
              </span>
              <span className="relative ml-auto shrink-0 rounded-full bg-white px-3 py-1.5 text-[12px] font-bold text-[#d97a00] shadow">地図 ›</span>
            </a>
          ) : null}
          <div className="relative">
            <CarImage src={c.img} alt={`${c.model} ${c.grade}`} className="aspect-[16/10] w-full" priority />
            <button onClick={onClose} aria-label="閉じる" className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md">
              <svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </button>
          </div>
          <div className="px-5 pt-5">
            <p className="text-[12px] tracking-[0.12em] text-white/40">{c.maker}</p>
            <h2 className="text-[28px] font-black leading-tight tracking-tight text-white">{c.model}</h2>
            <p className="mt-0.5 text-[15px] text-white/65">{c.grade}</p>

            <div className="mt-5 flex items-end justify-between rounded-[22px] border border-white/[0.07] bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-4">
              <div>
                <p className="text-[11px] text-white/45">支払総額</p>
                <p className="leading-none text-[#ffa726]"><span className={`${NUM} text-[36px] font-bold tracking-tight`}>{total ?? c.total}</span><span className="ml-1 text-[15px] font-semibold">{total ? '万円' : ''}</span></p>
              </div>
              {c.price ? <p className="pb-1 text-right text-[12px] text-white/50">車両本体価格<br /><span className={`${NUM} text-[14px] text-white/80`}>{c.price}</span></p> : null}
            </div>
            {c.catchCopy ? <p className="mt-4 text-[14px] leading-relaxed text-white/70">{c.catchCopy}</p> : null}

            <div className="mt-7"><SectionTitle en="SPEC" ja="基本情報" /></div>
            <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-[20px] border border-white/[0.06] bg-white/[0.06]">
              {rows.map(([k, v]) => (
                <div key={k} className="bg-[#0f1116] px-4 py-3">
                  <dt className="text-[11px] text-white/40">{k}</dt>
                  <dd className="mt-0.5 text-[14px] font-medium text-white">{v}</dd>
                </div>
              ))}
            </dl>
            {c.gradeInfo ? <p className="mt-4 text-[13px] leading-relaxed text-white/55">{c.gradeInfo}</p> : null}
            {c.features.length ? (
              <div className="mt-7">
                <SectionTitle en="EQUIPMENT" ja="主な装備" />
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {c.features.map(f => <span key={f} className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[12px] text-white/70">{f}</span>)}
                </div>
              </div>
            ) : null}
            <Notes className="mt-8" items={[NOTE_CONTENT]} />
          </div>
        </div>

        {/* 下に固定のボタン */}
        <div className="absolute inset-x-0 bottom-0 border-t border-white/[0.06] bg-[#0f1116]/85 px-5 pb-[max(env(safe-area-inset-bottom),16px)] pt-3 backdrop-blur-2xl">
          <div className="flex gap-2">
            {c.ecarUrl ? (
              <a href={c.ecarUrl} target="_blank" rel="noopener noreferrer"
                className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-[#ffa726] to-[#f08c00] py-3.5 text-[15px] font-bold text-white shadow-[0_10px_30px_-8px_rgba(240,140,0,.7),inset_0_1px_0_rgba(255,255,255,.3)]">
                <IconCamera className="h-4 w-4" />写真・詳細を見る
              </a>
            ) : null}
            {mapUrl ? (
              <a href={mapUrl} target="_blank" rel="noopener noreferrer"
                className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-white/15 bg-white/[0.06] py-3.5 text-[15px] font-bold text-white">
                <IconPin className="h-4 w-4" />展示場所
              </a>
            ) : null}
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-white/40">※{mapUrl ? NOTE_MAP : '展示場所はスタッフにお尋ねください。'}</p>
        </div>
      </div>
    </div>
  );
}

function Feature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-[20px] border border-white/[0.07] bg-white/[0.03] p-3 text-center">
      <div className="mx-auto grid h-9 w-9 place-items-center rounded-xl bg-[#f08c00]/15 text-[#ffb347]">{icon}</div>
      <p className="mt-2 text-[12px] font-bold text-white/90">{title}</p>
      <p className="text-[10.5px] text-white/45">{text}</p>
    </div>
  );
}

function Notes({ items, className = '' }: { items: string[]; className?: string }) {
  return (
    <div className={`rounded-[20px] border border-white/[0.06] bg-white/[0.02] p-4 ${className}`}>
      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-white/50">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" /><path d="M12 8v5M12 16h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        ご注意
      </p>
      <ul className="space-y-1.5">
        {items.map(n => <li key={n} className="text-[11px] leading-relaxed text-white/40">※{n}</li>)}
      </ul>
    </div>
  );
}

function Footer() {
  return (
    <footer className="mt-10 flex flex-col items-center gap-2 border-t border-white/[0.05] pb-[max(env(safe-area-inset-bottom),20px)] pt-6">
      <Brand />
      <p className="text-[10px] text-white/30">ご不明な点は、お近くのスタッフまでお気軽にお声がけください。</p>
    </footer>
  );
}

function Skeleton() {
  return (
    <ul className="grid gap-4">
      {[0, 1, 2].map(i => (
        <li key={i} className="overflow-hidden rounded-[26px] border border-white/[0.05] bg-[#121419]">
          <div className="shimmer aspect-[16/9] w-full" />
          <div className="space-y-2.5 p-4"><div className="shimmer h-4 w-1/2 rounded" /><div className="shimmer h-3 w-1/3 rounded" /></div>
        </li>
      ))}
    </ul>
  );
}

function Empty({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="fade-up py-14 text-center">
      <div className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-[22px] border border-white/10 bg-white/[0.05] text-2xl">{icon}</div>
      <p className="text-[16px] font-bold text-white">{title}</p>
      <p className="mx-auto mt-2 max-w-[22rem] whitespace-pre-line text-[13px] leading-relaxed text-white/50">{text}</p>
    </div>
  );
}

function CountUp({ to, className }: { to: number; className?: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let raf = 0; const start = performance.now(); const dur = 900;
    const tick = (now: number) => { const p = Math.min(1, (now - start) / dur); setN(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <span className={className}>{n.toLocaleString()}</span>;
}

/* アイコン（線画で統一） */
type IP = { className?: string };
const svgBase = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
function IconSearch({ className = 'h-[18px] w-[18px]' }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>; }
function IconMic({ className = 'h-[18px] w-[18px]' }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>; }
function IconPin({ className = 'h-[18px] w-[18px]' }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>; }
function IconCamera({ className = 'h-[18px] w-[18px]' }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><path d="M4 8h3l2-2.5h6L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>; }
function IconGauge({ className }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><path d="M4 17a8 8 0 1 1 16 0" /><path d="M12 17l4-5" /></svg>; }
function IconDrop({ className }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" /></svg>; }
function IconCar({ className }: IP) { return <svg viewBox="0 0 24 24" className={className} {...svgBase}><path d="M5 13l1.5-4.5A2 2 0 0 1 8.4 7h7.2a2 2 0 0 1 1.9 1.5L19 13m-14 0h14m-14 0v4h2v-1h10v1h2v-4" /></svg>; }

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#0a0b0f] font-[family-name:var(--font-jp)] antialiased selection:bg-[#f08c00]/40">
      <style>{`
        @keyframes fadeIn { from { opacity: 0 } to { opacity: 1 } }
        @keyframes slideUp { from { transform: translateY(48px); opacity: .5 } to { transform: none; opacity: 1 } }
        @keyframes fadeUp { from { transform: translateY(10px); opacity: 0 } to { transform: none; opacity: 1 } }
        @keyframes kenburns { from { transform: scale(1.12) } to { transform: scale(1.02) } }
        @keyframes shimmer { 0% { background-position: -200% 0 } 100% { background-position: 200% 0 } }
        .fade-up { animation: fadeUp .5s cubic-bezier(.2,.8,.2,1) both }
        .kenburns { animation: kenburns 14s ease-out both }
        .shimmer { background: linear-gradient(90deg, rgba(255,255,255,.03) 0%, rgba(255,255,255,.08) 50%, rgba(255,255,255,.03) 100%); background-size: 200% 100%; animation: shimmer 1.4s linear infinite }
        .no-scrollbar::-webkit-scrollbar { display: none } .no-scrollbar { scrollbar-width: none }
        .fade-x { -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%); mask-image: linear-gradient(90deg, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%) }
        @media (prefers-reduced-motion: reduce) { .fade-up, .kenburns, .shimmer { animation: none } }
      `}</style>
      <div className="mx-auto max-w-lg">{children}</div>
    </div>
  );
}
