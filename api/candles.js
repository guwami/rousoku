// Vercel serverless function: GET /api/candles?symbol=^N225&interval=1d
// 応答は ttl のあいだ CDN にキャッシュされるので、Yahoo へのリクエストは最小限になる。
import { loadCandles, cacheHeader } from '../server/yahoo.js';

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const symbol = url.searchParams.get('symbol') || '^N225';
  const interval = url.searchParams.get('interval') || '1d';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    const payload = await loadCandles(symbol, interval);
    res.setHeader('Cache-Control', cacheHeader(payload));
    res.status(200).send(JSON.stringify(payload));
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(error.status || 503).send(JSON.stringify({ error: String(error.message || error) }));
  }
}
