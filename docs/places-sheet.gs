// HKSインセン（スプレッドシート）の「拡張機能 → Apps Script」に貼るスクリプト（2026-12-02〜）
//   差配システムのサーバーから、展示場ごとの今の台数（グーネット在庫 CSV から数えたもの）を読み、「展示場」タブを更新する
//   ・B 列: 今の台数（A 列の展示場所ごと。D 列の別名は合算済み）
//   ・表にない場所: 表の下に「展示場所・台数」を足す（別の場所の呼び方なら、その行の D 列に書いて、足された行は消す）
//   ・E1: 最終更新の日時・地図のある場所の数
//   サーバーは先にこの表を取り込み直すので、C 列の地図・D 列の別名を直したら「展示場を更新」を押せばアプリにも反映される
//   動くとき: 毎日 9時台（setupDailyTrigger を1回だけ実行して作る）と、メニュー「差配 → 展示場を更新」
//   合言葉: 「プロジェクトの設定 → スクリプト プロパティ」に SHEET_KEY（Vercel の DISPATCH_SHEET_KEY と同じ値）
const SERVER = 'https://reddit-optimizer.vercel.app/api/dispatch/places-sheet';
const SHEET_NAME = '展示場';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('差配').addItem('展示場を更新', 'updatePlaces').addToUi();
}

function updatePlaces() {
  const key = PropertiesService.getScriptProperties().getProperty('SHEET_KEY');
  if (!key) throw new Error('スクリプト プロパティに SHEET_KEY がありません');
  // POST: サーバーが先にこの表を取り込み直す（地図・別名・行の変更をアプリに反映し、台数も数え直す）
  const res = UrlFetchApp.fetch(SERVER, { method: 'post', headers: { 'X-Sheet-Key': key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('サーバーから読めませんでした（' + res.getResponseCode() + '）');
  const data = JSON.parse(res.getContentText());
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
  const last = sh.getLastRow();
  const names = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0]).trim()) : [];
  const counts = {};
  data.places.forEach(p => { counts[p.name] = p.count; });
  if (names.length) sh.getRange(2, 2, names.length, 1).setValues(names.map(n => [n ? (counts[n] !== undefined ? counts[n] : 0) : '']));
  const add = data.unknown.filter(u => names.indexOf(u.name) < 0).map(u => [u.name, u.count]);
  if (add.length) sh.getRange(last + 1, 1, add.length, 2).setValues(add);
  sh.getRange('E1').setValue('最終更新 ' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm') + '・地図あり ' + data.withMap + 'か所' + (add.length ? '・新しい場所 ' + add.length + '件を下に追加' : '') + (data.syncError ? '・表の取り込みに失敗: ' + data.syncError : ''));
}

// 1回だけ実行: 毎日 9時台に updatePlaces を動かす
function setupDailyTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'updatePlaces').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('updatePlaces').timeBased().everyDays(1).atHour(9).inTimezone('Asia/Tokyo').create();
}
