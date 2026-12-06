'use client';
// 在庫・公休の取り込み（パソコンのブラウザ用。2026-11-26〜）
//   在庫: グーネットの「在庫検索一覧」でダウンロードした CSV を選んで送る
//   ecar: ecar の在庫 CSV（stock_sale_*.csv）を取り込んで、グーネット在庫と統合（車ごとに「ecarで見る」が付く。2026-12-02〜）
//   公休: 公休シートの「ウェブに公開」CSV リンクを登録して今すぐ取り込む（毎朝も自動）／シートをダウンロードした CSV を直接送る
//   どちらも管理者の暗証番号が必要（このページ自体はログインなしで開ける）。暗証番号は画面を閉じれば消える（保存しない）
import { useState } from 'react';

type Meta = { at: number; count: number; numbers: number; exportedAt?: string };
type Car = { memo: string; maker: string; model: string; grade: string; year: string; mileage: string; color: string; total: string; gooUrl?: string; ecarUrl?: string; ecarLevel?: string };
type EcarMeta = { stockAt?: number; stockCount?: number; matchAt?: number; matched?: number; ecarOnly?: number; gooOnly?: number; levels?: Record<string, number> };
type SyncResult = { url?: string; month?: string; staffCount?: number; unmatched?: string[]; error?: string };
type Msg = { ok: boolean; text: string } | null;

const monthLabel = (m?: string) => (m ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : '');
// どのリンクの結果か分かるように、リンクの gid（シートの番号）を添える
const linkTag = (u?: string) => { const g = u ? /gid=(\d+)/.exec(u)?.[1] : undefined; return u ? `（${g ? `gid=${g}` : u.slice(0, 60)}）` : ''; };
const resultText = (r: SyncResult) =>
  r.error ? `⚠️ ${r.error}${linkTag(r.url)}` : `✅ ${monthLabel(r.month)}：${r.staffCount}人を取り込みました${r.unmatched?.length ? `（アプリに見つからない名前：${r.unmatched.join('・')}）` : ''}`;

export default function InventoryUploadPage() {
  const [pin, setPin] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [no, setNo] = useState('');
  const [cars, setCars] = useState<Car[] | null>(null);
  // 公休
  const [links, setLinks] = useState<string | null>(null); // null = まだ読んでいない
  const [offBusy, setOffBusy] = useState(false);
  const [offResults, setOffResults] = useState<string[]>([]);
  const [offFile, setOffFile] = useState<File | null>(null);
  const [offMsg, setOffMsg] = useState<Msg>(null);

  // ecar
  const [ecarFile, setEcarFile] = useState<File | null>(null);
  const [ecarBusy, setEcarBusy] = useState(false);
  const [ecarMsg, setEcarMsg] = useState<Msg>(null);
  const ecarText = (m: EcarMeta) =>
    `ecar ${m.stockCount ?? '?'}台を取り込み、${m.matched ?? 0}台をグーネット在庫と統合しました（一致度 高 ${m.levels?.['高'] ?? 0}・中 ${m.levels?.['中'] ?? 0}・要確認 ${m.levels?.['要確認'] ?? 0}）／ecar だけ ${m.ecarOnly ?? 0}台・グーネットだけ ${m.gooOnly ?? 0}台`;
  const ecarPost = async (withFile: boolean) => {
    if (!pin || (withFile && !ecarFile)) return;
    setEcarBusy(true); setEcarMsg(null);
    try {
      const res = await fetch(`/api/dispatch/ecar${withFile ? '' : '?match=1'}`, {
        method: 'POST', headers: { 'X-Admin-Pin': pin, ...(withFile ? { 'Content-Type': 'text/csv' } : {}) },
        ...(withFile ? { body: await ecarFile!.arrayBuffer() } : {}),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401) setEcarMsg({ ok: false, text: '暗証番号が違います' });
      else if (!res.ok) setEcarMsg({ ok: false, text: d.error ?? `できませんでした（${res.status}）` });
      else setEcarMsg({ ok: true, text: ecarText(d.meta as EcarMeta) });
    } catch {
      setEcarMsg({ ok: false, text: '通信できませんでした' });
    } finally {
      setEcarBusy(false);
    }
  };

  // 展示場（HKSインセンの「展示場」タブ）
  const [placeLink, setPlaceLink] = useState<string | null>(null);
  const [placeBusy, setPlaceBusy] = useState(false);
  const [placeMsg, setPlaceMsg] = useState<Msg>(null);
  const loadPlaces = async () => {
    if (!pin) return;
    const res = await fetch('/api/dispatch/places', { headers: { 'X-Admin-Pin': pin } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setPlaceMsg({ ok: false, text: '読み込めませんでした（暗証番号を確かめてください）' }); return; }
    setPlaceLink(d.source ?? '');
    setPlaceMsg(d.at ? { ok: true, text: `取り込み済み：${d.places.length}か所（${new Date(d.at).toLocaleString('ja-JP')}）` } : null);
  };
  const syncPlacesNow = async () => {
    if (!pin || placeLink === null) return;
    setPlaceBusy(true); setPlaceMsg(null);
    try {
      const res = await fetch('/api/dispatch/places', {
        method: 'POST', headers: { 'X-Admin-Pin': pin, 'Content-Type': 'application/json' }, body: JSON.stringify({ source: placeLink }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401) setPlaceMsg({ ok: false, text: '暗証番号が違います' });
      else if (!res.ok || d.error) setPlaceMsg({ ok: false, text: d.error ?? `取り込めませんでした（${res.status}）` });
      else setPlaceMsg({ ok: true, text: `${d.count}か所を取り込みました（地図あり ${d.withMap}か所）` });
    } finally {
      setPlaceBusy(false);
    }
  };

  // 営業成績（販売管理 API）の中身を確かめる（2026-12-06〜。アプリの画面を作る前に、どんな項目が来るかを見るため）
  const [perf, setPerf] = useState<string>('');
  const checkPerf = async () => {
    if (!pin) return;
    const res = await fetch('/api/dispatch/performance?refresh=1', { headers: { 'X-Admin-Pin': pin } });
    const d = await res.json().catch(() => ({}));
    setPerf(res.ok ? `件数 ${d.rows.length}\n` + JSON.stringify(d.rows.slice(0, 3), null, 2) : `⚠️ ${d.error ?? res.status}`);
  };

  const upload = async () => {
    if (!file || !pin) return;
    setBusy(true); setMsg(null);
    try {
      const res = await fetch('/api/dispatch/inventory', {
        method: 'POST', headers: { 'X-Admin-Pin': pin, 'Content-Type': 'text/csv' }, body: await file.arrayBuffer(),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401) setMsg({ ok: false, text: '暗証番号が違います' });
      else if (!res.ok) setMsg({ ok: false, text: d.error ?? `取り込めませんでした（${res.status}）` });
      else {
        const m = d.meta as Meta;
        setMsg({ ok: true, text: `取り込みました：${m.count}台（管理用番号 ${m.numbers}件）${m.exportedAt ? `／CSV の出力日時 ${m.exportedAt}` : ''}` });
      }
    } catch {
      setMsg({ ok: false, text: '通信できませんでした' });
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    if (!no || !pin) return;
    const res = await fetch(`/api/dispatch/inventory?no=${encodeURIComponent(no)}`, { headers: { 'X-Admin-Pin': pin } });
    const d = await res.json().catch(() => ({}));
    setCars(res.ok ? d.cars : []);
  };

  // 公休: 登録済みのリンクを読む
  const loadLinks = async () => {
    if (!pin) return;
    const res = await fetch('/api/dispatch/offdays', { headers: { 'X-Admin-Pin': pin } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(d.sources)) { setOffResults(['⚠️ 読み込めませんでした（暗証番号を確かめてください）']); return; }
    setLinks(d.sources.join('\n'));
    setOffResults((d.lastSync?.results ?? []).map(resultText));
  };

  // 公休: リンクを保存して今すぐ取り込む
  const saveLinks = async () => {
    if (!pin || links === null) return;
    setOffBusy(true);
    try {
      const sources = links.split(/\s+/).map(t => t.trim()).filter(Boolean);
      const res = await fetch('/api/dispatch/offdays', {
        method: 'POST', headers: { 'X-Admin-Pin': pin, 'Content-Type': 'application/json' }, body: JSON.stringify({ sync: true, sources }),
      });
      const d = await res.json().catch(() => ({}));
      setOffResults(res.ok ? (d.results ?? []).map(resultText) : [res.status === 401 ? '⚠️ 暗証番号が違います' : '⚠️ 取り込めませんでした']);
      if (res.ok) setLinks(sources.filter(u => /^https:\/\/docs\.google\.com\/spreadsheets\//.test(u)).join('\n'));
    } finally {
      setOffBusy(false);
    }
  };

  // 公休: ダウンロードした CSV を送る
  const uploadOff = async () => {
    if (!offFile || !pin) return;
    setOffBusy(true); setOffMsg(null);
    try {
      const res = await fetch('/api/dispatch/offdays', {
        method: 'POST', headers: { 'X-Admin-Pin': pin, 'Content-Type': 'text/csv' }, body: await offFile.arrayBuffer(),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401) setOffMsg({ ok: false, text: '暗証番号が違います' });
      else if (!res.ok) setOffMsg({ ok: false, text: d.error ?? `取り込めませんでした（${res.status}）` });
      else setOffMsg({ ok: true, text: resultText(d).replace(/^✅ /, '') });
    } catch {
      setOffMsg({ ok: false, text: '通信できませんでした' });
    } finally {
      setOffBusy(false);
    }
  };

  const box = 'w-full rounded-xl bg-white/10 border border-white/15 px-4 py-3 text-white placeholder-white/40';
  const fileBox = 'block w-full text-sm text-white/80 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-500 file:px-4 file:py-2 file:text-white';
  const card = 'space-y-3 rounded-2xl bg-white/5 border border-white/10 p-5';
  const note = (m: Msg) => (m ? <p className={m.ok ? 'text-emerald-300 text-sm' : 'text-rose-300 text-sm'}>{m.ok ? '✅ ' : '⚠️ '}{m.text}</p> : null);
  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-950 p-6 flex justify-center">
      <div className="w-full max-w-lg space-y-6 text-white">
        <div>
          <p className="text-indigo-400/60 text-xs tracking-[0.3em] uppercase mb-1">Import</p>
          <h1 className="text-2xl font-bold">在庫・ecar・展示場・公休の取り込み</h1>
          <p className="text-white/60 text-sm mt-2">差配システムの管理者用です。最初に管理者の暗証番号を入れてください。</p>
        </div>

        <section className={card}>
          <input className={box} type="password" inputMode="numeric" autoComplete="off" placeholder="管理者の暗証番号" value={pin} onChange={e => setPin(e.target.value)} />
        </section>

        <h2 className="text-lg font-bold pt-2">🚗 在庫</h2>
        <section className={card}>
          <p className="text-white/60 text-sm leading-relaxed">
            在庫検索一覧でダウンロードした CSV（在庫検索一覧YYYYMMDD.csv）をそのまま選んでください。取り込むたびに前の在庫は全部入れ替わります。仕入れの列は取り込みません。
          </p>
          <input className={fileBox} type="file" accept=".csv,text/csv" onChange={e => setFile(e.target.files?.[0] ?? null)} />
          <button disabled={!file || !pin || busy} onClick={upload} className="w-full rounded-xl bg-amber-500 disabled:opacity-40 py-3 font-bold">
            {busy ? '取り込み中…' : '在庫を取り込む'}
          </button>
          {note(msg)}
        </section>

        <section className={card}>
          <p className="text-sm text-white/70">確認：管理用番号で探す（例 07-12）</p>
          <div className="flex gap-2">
            <input className={box} placeholder="07-12" value={no} onChange={e => setNo(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') search(); }} />
            <button disabled={!no || !pin} onClick={search} className="rounded-xl bg-indigo-500 disabled:opacity-40 px-5 font-bold shrink-0">検索</button>
          </div>
          {cars ? (cars.length === 0 ? <p className="text-white/60 text-sm">見つかりません</p> : (
            <ul className="space-y-2">
              {cars.map((c, i) => (
                <li key={i} className="rounded-xl bg-white/5 p-3 text-sm">
                  <p className="font-bold">{c.maker} {c.model} {c.grade}</p>
                  <p className="text-white/60">{c.year}・{c.mileage}・{c.color}・支払総額 {c.total}</p>
                  <p className="text-amber-200/80">{c.memo}</p>
                  <div className="flex gap-4">
                    {c.gooUrl ? <a href={c.gooUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-300 underline">グーネットで見る</a> : null}
                    {c.ecarUrl ? <a href={c.ecarUrl} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">ecarで見る{c.ecarLevel === '要確認' ? '（要確認）' : ''}</a> : null}
                  </div>
                </li>
              ))}
            </ul>
          )) : null}
        </section>

        <h2 className="text-lg font-bold pt-2">🔗 ecar の在庫（統合）</h2>
        <section className={card}>
          <p className="text-white/60 text-sm leading-relaxed">
            ecar の在庫 CSV（stock_sale_YYYYMMDD_hhmmss.csv）を選んで「取り込んで統合する」を押すと、グーネット在庫の車と1台ずつ組み合わせ、アプリの車両検索に「ecarで見る」が付きます。共通の番号がないので、車種・価格・支払総額・年式・走行距離・色・グレードで組み合わせます（同じ仕様の車が複数あるときは「要確認」）。グーネット在庫を取り込み直したときは自動で統合し直します。
          </p>
          <input className={fileBox} type="file" accept=".csv,text/csv" onChange={e => setEcarFile(e.target.files?.[0] ?? null)} />
          <button disabled={!ecarFile || !pin || ecarBusy} onClick={() => ecarPost(true)} className="w-full rounded-xl bg-amber-500 disabled:opacity-40 py-3 font-bold">
            {ecarBusy ? '統合中…' : '取り込んで統合する'}
          </button>
          <button disabled={!pin || ecarBusy} onClick={() => ecarPost(false)} className="w-full rounded-xl bg-white/10 border border-white/20 disabled:opacity-40 py-2 text-sm">
            統合し直す（取り込み済みの ecar 在庫で）
          </button>
          {note(ecarMsg)}
        </section>

        <h2 className="text-lg font-bold pt-2">📍 展示場</h2>
        <section className={card}>
          <p className="text-white/60 text-sm leading-relaxed">
            HKSインセンの「展示場」タブ（A: 展示場所、B: 台数、C: 地図）をアプリの「📍 展示場」に出します。そのタブだけを「ファイル → 共有 → ウェブに公開」で公開し、出たリンクを貼ってください（ファイル全体の共有は変えない）。毎朝自動で取り込み直します。C 列は Google マップの「地図を埋め込む」のコード（&lt;iframe …&gt;）か、地図のリンク。
          </p>
          {placeLink === null ? (
            <button disabled={!pin} onClick={loadPlaces} className="w-full rounded-xl bg-indigo-500 disabled:opacity-40 py-3 font-bold">登録済みのリンクを読む</button>
          ) : (
            <>
              <input className={`${box} text-xs`} value={placeLink} onChange={e => setPlaceLink(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/e/…/pubhtml?gid=1142450720&single=true" />
              <button disabled={!pin || placeBusy} onClick={syncPlacesNow} className="w-full rounded-xl bg-amber-500 disabled:opacity-40 py-3 font-bold">
                {placeBusy ? '取り込み中…' : '保存して今すぐ取り込む'}
              </button>
            </>
          )}
          {note(placeMsg)}
        </section>

        <h2 className="text-lg font-bold pt-2">🏆 営業成績（販売管理との連動の確認）</h2>
        <section className={card}>
          <p className="text-white/60 text-sm leading-relaxed">販売管理（car-auction-db）から読めるか確かめます（今すぐ取り込み直して、最初の3件の中身を出します）。ふだんは1日1回（朝）自動で取り込みます。</p>
          <button disabled={!pin} onClick={checkPerf} className="w-full rounded-xl bg-indigo-500 disabled:opacity-40 py-3 font-bold">読み込んでみる</button>
          {perf ? <pre className="whitespace-pre-wrap break-all rounded-xl bg-black/40 p-3 text-xs text-white/80">{perf}</pre> : null}
        </section>

        <h2 className="text-lg font-bold pt-2">🗓 公休表</h2>
        <section className={card}>
          <p className="text-white/80 text-sm font-bold">① 公開リンクで取り込む（毎朝自動で取り込み直します）</p>
          <p className="text-white/60 text-sm leading-relaxed">
            スプレッドシートで「ファイル → 共有 → ウェブに公開」を開き、その月の公休のシートだけを選んで「カンマ区切り形式（.csv）」で公開し、出たリンクを月ごとに1行ずつ貼ります。ファイル全体の共有は変えないでください（別のシートも見えてしまうため）。
          </p>
          {links === null ? (
            <button disabled={!pin} onClick={loadLinks} className="w-full rounded-xl bg-indigo-500 disabled:opacity-40 py-3 font-bold">登録済みのリンクを読む</button>
          ) : (
            <>
              <textarea className={`${box} min-h-32 text-xs`} value={links} onChange={e => setLinks(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&single=true&output=csv" />
              <button disabled={!pin || offBusy} onClick={saveLinks} className="w-full rounded-xl bg-amber-500 disabled:opacity-40 py-3 font-bold">
                {offBusy ? '取り込み中…' : '保存して今すぐ取り込む'}
              </button>
            </>
          )}
          {offResults.map((t, i) => <p key={i} className={t.startsWith('✅') ? 'text-emerald-300 text-sm' : 'text-rose-300 text-sm'}>{t}</p>)}
        </section>

        <section className={card}>
          <p className="text-white/80 text-sm font-bold">② CSV ファイルで取り込む（公開しなくてよい）</p>
          <p className="text-white/60 text-sm leading-relaxed">
            その月の公休のシートを開いて「ファイル → ダウンロード → カンマ区切り形式（.csv）」で保存したファイルを選びます。自動では取り込み直さないので、表を直したらもう一度送ってください。
          </p>
          <input className={fileBox} type="file" accept=".csv,text/csv" onChange={e => setOffFile(e.target.files?.[0] ?? null)} />
          <button disabled={!offFile || !pin || offBusy} onClick={uploadOff} className="w-full rounded-xl bg-amber-500 disabled:opacity-40 py-3 font-bold">
            {offBusy ? '取り込み中…' : '公休表を取り込む'}
          </button>
          {note(offMsg)}
        </section>
      </div>
    </main>
  );
}
