/**
 * ローソク足データを Yahoo Finance の chart エンドポイント（非公式）から取得する。
 * Vercel 関数（api/candles.js）と Vite の開発サーバー（vite.config.js）で共用。
 *
 * 足の種類:
 *  - 15m: 直近 60 日分（Yahoo の 15 分足の上限）。表示は直近 30 日、それより前は
 *         移動平均・ボリンジャーバンドの計算の助走に使う。
 *  - 1d : 直近 1 年分。
 */

export const INTERVALS = {
  '15m': { range: '60d', ttl: 60 },
  '1d': { range: '1y', ttl: 10 * 60 }
};

// 7203.T, AAPL, ^N225, JPY=X, BTC-USD などの Yahoo シンボル
const SYMBOL_RE = /^[\^A-Za-z0-9][A-Za-z0-9.=\-]{0,23}$/;

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

async function requestChart(symbol, interval, range) {
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`;
  let lastError;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const res = await fetch(`https://${host}${path}`, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
      });
      if (!res.ok) throw new Error(`Yahoo Finance HTTP ${res.status}`);
      const body = await res.json();
      const result = body?.chart?.result?.[0];
      if (!result) throw new Error(body?.chart?.error?.description || 'Yahoo Finance returned no data');
      return result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * @returns {{symbol, name, currency, interval, gmtoffset, bars: {time, open, high, low, close, volume}[]}}
 * time は UNIX 秒（UTC）。表示側で取引所の時差（gmtoffset）を足して現地時刻にする。
 */
export async function loadCandles(symbol, interval = '1d') {
  if (!SYMBOL_RE.test(symbol || '')) throw badRequest('symbol が正しくありません');
  const conf = INTERVALS[interval];
  if (!conf) throw badRequest('interval は ' + Object.keys(INTERVALS).join(', ') + ' のどれか');

  const result = await requestChart(symbol, interval, conf.range);
  const meta = result.meta || {};
  const ts = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};

  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (![o, h, l, c].every(Number.isFinite)) continue;
    let time = ts[i];
    // 15 分足の最新点は 10:06:47 のような半端な時刻のことがあるので、属する 15 分枠に丸める
    if (interval === '15m') time -= time % (15 * 60);
    const bar = { time, open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 };
    const prev = bars[bars.length - 1];
    if (prev && prev.time === time) {
      prev.high = Math.max(prev.high, h);
      prev.low = Math.min(prev.low, l);
      prev.close = c;
      prev.volume += bar.volume;
    } else {
      bars.push(bar);
    }
  }

  return {
    symbol: meta.symbol || symbol,
    name: meta.shortName || meta.longName || symbol,
    currency: meta.currency || '',
    interval,
    gmtoffset: meta.gmtoffset || 0,
    ttl: conf.ttl,
    fetchedAt: new Date().toISOString(),
    bars
  };
}

export function cacheHeader(payload) {
  return `public, s-maxage=${payload.ttl}, stale-while-revalidate=${payload.ttl * 5}`;
}

// ---------- 銘柄検索 ----------
// Yahoo Finance の検索（非公式）。Yahoo は日本語の社名を検索できないので、
// 日本語のときは下の主な銘柄の表から探す。4 桁の東証コード（7203, 285A）は <code>.T も試す。

const SEARCH_TYPES = new Set(['EQUITY', 'ETF', 'INDEX', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE', 'MUTUALFUND']);

// 日本語で探せる主な銘柄（必要に応じて足す）
const JP_NAMES = [
  ['^N225', '日経平均株価'], ['^TOPX', 'TOPIX'], ['NIY=F', '日経平均先物 CME'], ['JPY=X', 'ドル円 米ドル/円'],
  ['EURJPY=X', 'ユーロ円'], ['BTC-USD', 'ビットコイン'], ['^DJI', 'NYダウ ダウ平均'], ['^IXIC', 'ナスダック総合'],
  ['^GSPC', 'S&P500'], ['7203.T', 'トヨタ自動車'], ['6758.T', 'ソニーグループ'], ['9984.T', 'ソフトバンクグループ'],
  ['9432.T', 'NTT 日本電信電話'], ['9433.T', 'KDDI'], ['9434.T', 'ソフトバンク'], ['8306.T', '三菱UFJフィナンシャル・グループ'],
  ['8316.T', '三井住友フィナンシャルグループ'], ['8411.T', 'みずほフィナンシャルグループ'], ['6861.T', 'キーエンス'],
  ['8035.T', '東京エレクトロン'], ['6857.T', 'アドバンテスト'], ['6920.T', 'レーザーテック'], ['6501.T', '日立製作所'],
  ['6702.T', '富士通'], ['6752.T', 'パナソニック ホールディングス'], ['7974.T', '任天堂'], ['9983.T', 'ファーストリテイリング ユニクロ'],
  ['4063.T', '信越化学工業'], ['4502.T', '武田薬品工業'], ['4568.T', '第一三共'], ['7267.T', 'ホンダ 本田技研工業'],
  ['7201.T', '日産自動車'], ['8058.T', '三菱商事'], ['8031.T', '三井物産'], ['8001.T', '伊藤忠商事'],
  ['7011.T', '三菱重工業'], ['5803.T', 'フジクラ'], ['6098.T', 'リクルートホールディングス'], ['4661.T', 'オリエンタルランド'],
  ['9101.T', '日本郵船'], ['9104.T', '商船三井'], ['2914.T', '日本たばこ産業 JT'], ['7751.T', 'キヤノン'],
  ['7752.T', 'リコー'], ['6367.T', 'ダイキン工業'], ['6954.T', 'ファナック'], ['6146.T', 'ディスコ'],
  ['1570.T', '日経レバレッジ ETF'], ['1321.T', '日経225 ETF']
].map(([symbol, name]) => ({ symbol, name, exchange: symbol.endsWith('.T') ? 'Tokyo' : '', type: 'JP' }));

const JP_BY_SYMBOL = new Map(JP_NAMES.map(r => [r.symbol, r.name]));
const searches = new Map();   // query -> { results, expires }

async function yahooSearch(q) {
  const path = `/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0&enableFuzzyQuery=false`;
  let lastError;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const res = await fetch(`https://${host}${path}`, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Yahoo Finance HTTP ${res.status}`);
      return (await res.json())?.quotes || [];
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** @returns {{symbol, name, exchange, type}[]} 最大 8 件 */
export async function searchSymbols(query) {
  const q = String(query || '').trim().slice(0, 40);
  if (!q) return [];
  const norm = s => s.normalize('NFKC').toLowerCase();
  const local = JP_NAMES.filter(r => norm(r.name).includes(norm(q)) || norm(r.symbol).startsWith(norm(q)));
  // 日本語は Yahoo が HTTP 400 を返すので、表から探すだけ
  if (/[^\x20-\x7e]/.test(q)) return local.slice(0, 8);

  const key = q.toLowerCase(), kept = searches.get(key);
  if (kept && Date.now() < kept.expires) return kept.results;
  let quotes = await yahooSearch(q);
  if (/^[0-9][0-9A-Za-z]{3}$/.test(q) && !quotes.some(r => r.symbol?.toUpperCase() === `${q.toUpperCase()}.T`)) {
    quotes = [...(await yahooSearch(`${q}.T`)), ...quotes];
  }
  const seen = new Set();
  const results = [...local, ...quotes
    .filter(r => r.symbol && SEARCH_TYPES.has(r.quoteType) && SYMBOL_RE.test(r.symbol))
    .map(r => ({
      symbol: r.symbol,
      // 表にある銘柄は日本語名で出す
      name: JP_BY_SYMBOL.get(r.symbol) || (r.shortname || r.longname || r.symbol).replace(/\s+/g, ' ').trim(),
      exchange: r.exchDisp || r.exchange || '',
      type: r.quoteType
    }))]
    .filter(r => !seen.has(r.symbol) && seen.add(r.symbol))
    .slice(0, 8);
  searches.set(key, { results, expires: Date.now() + 3600 * 1000 });
  if (searches.size > 200) searches.delete(searches.keys().next().value);
  return results;
}
