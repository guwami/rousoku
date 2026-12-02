// Vercel serverless function: GET /api/search?q=toyota
// 検索結果は 1 時間 CDN にキャッシュする。
import { searchSymbols } from '../server/yahoo.js';

export default async function handler(req, res) {
  const q = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    const results = await searchSymbols(q);
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=600');
    res.status(200).send(JSON.stringify({ q, results }));
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).send(JSON.stringify({ error: String(error.message || error) }));
  }
}
