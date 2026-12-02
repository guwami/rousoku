import { defineConfig } from 'vite';
import { loadCandles, searchSymbols } from './server/yahoo.js';

// 開発中は /api/candles を Vercel 関数と同じコード（server/yahoo.js）で答えるので、
// `npm run dev` だけで動く（vercel dev は不要）。
const candlesApi = {
  name: 'candles-api',
  configureServer(server) {
    server.middlewares.use('/api/candles', async (req, res) => {
      const params = new URL(req.url, 'http://localhost').searchParams;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      try {
        res.end(JSON.stringify(await loadCandles(params.get('symbol') || '^N225', params.get('interval') || '1d')));
      } catch (error) {
        res.statusCode = error.status || 503;
        res.end(JSON.stringify({ error: String(error.message || error) }));
      }
    });
    server.middlewares.use('/api/search', async (req, res) => {
      const q = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        res.end(JSON.stringify({ q, results: await searchSymbols(q) }));
      } catch (error) {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: String(error.message || error) }));
      }
    });
  }
};

export default defineConfig({
  plugins: [candlesApi],
  server: { host: '127.0.0.1' }
});
