// 描いた予想の保存先（いまはこのブラウザの localStorage）。
// あとでサーバー側の保存（Upstash Redis など）に差し替えやすいよう、ここに閉じ込める。
//
// 予想 = {
//   id, symbol, interval, gmtoffset,
//   baseTime,   // 描き始めたときの最新の実際の足の時刻（UTC 秒）。これより後に実際の足が来たら「確定」
//   createdAt, updatedAt,
//   candles: [{ time /* UTC 秒 */, open, high, low, close }]
// }
// 銘柄×足の種類ごとに描きかけを 1 つ（drafts）、確定して次に進んだものは history に残す。
//
// 水平線 = { id, price, from: 'turn' | 'free', createdAt }。銘柄ごと（15 分足と日足で共通）に lines に保存。

const KEY = 'rousoku:v1';

function read() {
  try {
    const db = JSON.parse(localStorage.getItem(KEY));
    if (db && db.drafts && Array.isArray(db.history)) return { lines: {}, ...db };
  } catch { /* 読めないときは空から */ }
  return { drafts: {}, history: [], lines: {} };
}

function write(db) {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
    return true;
  } catch {
    return false;
  }
}

export function getDraft(key) {
  return read().drafts[key] || null;
}

/** 予想を保存する。足が 0 本なら描きかけを消す。保存できたら true */
export function saveDraft(key, draft) {
  const db = read();
  if (draft && draft.candles.length) db.drafts[key] = { ...draft, updatedAt: new Date().toISOString() };
  else delete db.drafts[key];
  return write(db);
}

/** 描きかけを履歴に移して、新しい予想を描けるようにする */
export function archiveDraft(key) {
  const db = read();
  const draft = db.drafts[key];
  if (draft) {
    db.history.push({ ...draft, archivedAt: new Date().toISOString() });
    delete db.drafts[key];
  }
  return write(db);
}

export function getLines(symbol) {
  return read().lines[symbol] || [];
}

/** 銘柄の水平線をまとめて保存する。保存できたら true */
export function saveLines(symbol, lines) {
  const db = read();
  if (lines.length) db.lines[symbol] = lines;
  else delete db.lines[symbol];
  return write(db);
}

// ---------- 銘柄リストと表示設定 ----------
// watchlist = [{ symbol, name }]、prefs = { ma, bb, lines, turns, symbol, interval }

const DEFAULT_WATCHLIST = [{ symbol: '^N225', name: '日経平均株価' }];
const DEFAULT_PREFS = { ma: true, bb: true, lines: true, turns: true, symbol: '^N225', interval: '1d' };

export function getWatchlist() {
  const list = read().watchlist;
  return Array.isArray(list) && list.length ? list : DEFAULT_WATCHLIST.map(w => ({ ...w }));
}

export function saveWatchlist(list) {
  const db = read();
  db.watchlist = list;
  return write(db);
}

export function getPrefs() {
  return { ...DEFAULT_PREFS, ...(read().prefs || {}) };
}

export function savePrefs(prefs) {
  const db = read();
  db.prefs = prefs;
  return write(db);
}

/** 描きかけの予想がある銘柄（足の種類は問わない） */
export function symbolsWithDrafts() {
  return new Set(Object.values(read().drafts).filter(d => d.candles?.length).map(d => d.symbol));
}

// ---------- ライン・ペン ----------
// drawing = { id, type: 'line' | 'pen', points: [{ time /* UTC 秒（小数可） */, price }], createdAt }
// 足の種類で時間の並びが違うので、銘柄×足の種類ごと（予想と同じキー）に保存する。

export function getDrawings(key) {
  return read().drawings?.[key] || [];
}

export function saveDrawings(key, list) {
  const db = read();
  db.drawings = db.drawings || {};
  if (list.length) db.drawings[key] = list;
  else delete db.drawings[key];
  return write(db);
}
