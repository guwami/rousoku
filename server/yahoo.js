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
