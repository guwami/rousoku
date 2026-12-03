import { createChart, createSeriesMarkers, CandlestickSeries, LineSeries } from 'lightweight-charts';
import { sma, bollinger, turningPoints } from './indicators.js';
import { futureSlots } from './slots.js';
import { BandPrimitive } from './band.js';
import { DrawingsPrimitive, distanceToSegment } from './drawings.js';
import * as store from './store.js';

const css = getComputedStyle(document.documentElement);
const color = name => css.getPropertyValue(name).trim();
const alpha = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

const chartEl = document.getElementById('chart');
const chart = createChart(chartEl, {
  autoSize: true,
  layout: { background: { color: color('--bg') }, textColor: color('--muted'), fontSize: 11 },
  grid: { vertLines: { color: color('--line') }, horzLines: { color: color('--line') } },
  rightPriceScale: { borderColor: color('--line') },
  timeScale: { borderColor: color('--line'), timeVisible: true, secondsVisible: false },
  // 縦線の代わりに、ホバーした足の幅の帯を出す（下の hover）
  crosshair: { mode: 0, vertLine: { visible: false, labelVisible: true } }
});

const line = (c, width = 1, style = 0) =>
  chart.addSeries(LineSeries, { color: c, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });

// 指標は「実際」と「予想込み（点線）」の 2 組。予想込みは予想の起点から右だけ描く
const INDICATORS = [
  // ±2σ は点線だけ。±1σ は線を引かず、下の BandPrimitive で塗る
  // group は表示のオンオフ（prefs.ma / prefs.bb）の単位
  { key: 'bbUpper2', group: 'bb', color: '--bb', width: 1, style: 1 },
  { key: 'bbMiddle', group: 'bb', color: '--bb', width: 1, style: 0, alpha: 0.45 },
  { key: 'bbLower2', group: 'bb', color: '--bb', width: 1, style: 1 },
  { key: 'ma10', group: 'ma', color: '--ma-short', width: 2, style: 0 },
  { key: 'ma25', group: 'ma', color: '--ma-mid', width: 2, style: 0 },
  { key: 'ma75', group: 'ma', color: '--ma-long', width: 2, style: 0 }
];
const actualLines = {}, predictedLines = {};
for (const ind of INDICATORS) {
  actualLines[ind.key] = line(alpha(color(ind.color), ind.alpha ?? 1), ind.width, ind.style);
  predictedLines[ind.key] = line(alpha(color(ind.color), 0.75 * (ind.alpha ?? 1)), ind.width, ind.style === 0 ? 2 : ind.style);
}
// ±1σ のエリア（紫 10%）。予想込みの分は少し薄く
const actualBand = new BandPrimitive(alpha(color('--bb'), 0.10));
const predictedBand = new BandPrimitive(alpha(color('--bb'), 0.07));
actualLines.bbMiddle.attachPrimitive(actualBand);
predictedLines.bbMiddle.attachPrimitive(predictedBand);

const up = color('--up'), down = color('--down');
const candles = chart.addSeries(CandlestickSeries, {
  upColor: up, borderUpColor: up, wickUpColor: up,
  downColor: down, borderDownColor: down, wickDownColor: down
});
// 予想の足は中抜き（枠だけ）で描く
const predicted = chart.addSeries(CandlestickSeries, {
  upColor: alpha(up, 0.3), borderUpColor: up, wickUpColor: up,
  downColor: alpha(down, 0.3), borderDownColor: down, wickDownColor: down,
  priceLineVisible: false, lastValueVisible: false
});
// トレンドの転換点（山・谷）の印と値
const turnMarkers = createSeriesMarkers(candles, []);
// 見えない目印。チャートは「値のある最後の足」の約 1 画面先までしかスクロールできないので、
// 描ける枠の最後（12 週先）に点を置いて、そこまでスクロールできるようにする
const anchor = chart.addSeries(LineSeries, {
  color: 'rgba(0, 0, 0, 0)', lineVisible: false, pointMarkersVisible: false,
  priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
  autoscaleInfoProvider: () => null
});

const $ = id => document.getElementById(id);
const statusEl = $('status'), titleEl = $('title'), hintEl = $('hint');
const drawBtn = $('draw'), undoBtn = $('undo'), clearBtn = $('clear'), renewBtn = $('renew');
const hlineBtn = $('hline');
// ツールボタン（同時に使えるのは 1 つ）
const toolBtns = { draw: drawBtn, hline: hlineBtn, line: $('line'), pen: $('pen'), erase: $('erase') };
const searchInput = $('symbol'), resultsEl = $('results'), watchlistEl = $('watchlist');

const prefs = store.getPrefs();   // 表示のオンオフと、最後に見ていた銘柄・足
const state = {
  symbol: prefs.symbol,
  interval: prefs.interval,
  watchlist: store.getWatchlist(),
  data: null,      // API の応答
  bars: [],        // 実際の足（現地時刻）
  slots: [],       // 予想を描ける未来の枠（現地時刻）
  draft: null,     // 描いている予想（store.js の形、時刻は UTC）
  locked: false,   // 描いた後に実際の足が進んだ = 予想は確定
  tool: null,      // 使っているツール：'draw'（予想）| 'hline' | 'line' | 'pen' | 'erase' | null
  drawing: false,  // tool === 'draw'
  lining: false,   // tool === 'hline'
  drawings: [],    // ライン・ペン（store.js の形、時刻は UTC）
  sketch: null,    // 描いている途中のライン・ペン
  erasing: false,  // 消しゴムでドラッグ中
  turns: [],       // 転換点（現地時刻）
  lines: [],       // 水平線（store.js の形）
  priceLines: [],  // チャート上の水平線オブジェクト
  drag: null,
  loadSeq: 0
};

const draftKey = () => `${state.symbol}|${state.interval}`;
const offset = () => state.data?.gmtoffset || 0;
const lastActual = () => state.bars.length ? state.bars[state.bars.length - 1].time : 0;
// 予想の足（現地時刻）
const predictedBars = () => (state.draft?.candles || []).map(c => ({ ...c, time: c.time + offset() }));

// ---------- 時刻 ⇔ 横位置 ----------
// 足の並び（実際の足 + 未来の枠）に沿って、時刻と「何本目か（小数）」を相互に変換する。
// 足と足の間や、範囲の外は前後の間隔で補間する。

function allTimes() {
  return state.bars.length ? [...state.bars.map(b => b.time), ...state.slots] : [];
}

function timeToLogical(t, times = allTimes()) {
  const n = times.length;
  if (!n) return null;
  if (n === 1) return 0;
  if (t <= times[0]) return (t - times[0]) / (times[1] - times[0]);
  if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / (times[n - 1] - times[n - 2]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo + (t - times[lo]) / (times[hi] - times[lo]);
}

function logicalToTime(l, times = allTimes()) {
  const n = times.length;
  if (!n) return null;
  if (n === 1) return times[0];
  if (l <= 0) return times[0] + l * (times[1] - times[0]);
  if (l >= n - 1) return times[n - 1] + (l - (n - 1)) * (times[n - 1] - times[n - 2]);
  const i = Math.floor(l);
  return times[i] + (l - i) * (times[i + 1] - times[i]);
}

// ライン・ペン（時刻は UTC で保存し、描くときに現地時刻にずらす）
const drawingsLayer = new DrawingsPrimitive({
  timeToX: t => {
    const l = timeToLogical(t + offset());
    return l == null ? null : chart.timeScale().logicalToCoordinate(l);
  },
  color: 'rgba(230, 237, 243, 0.9)',
  highlight: color('--up')
});
candles.attachPrimitive(drawingsLayer);

// 価格の表示：大きい値は整数、小さい値（為替など）は小数まで
function formatPrice(p) {
  const digits = p >= 1000 ? 0 : p >= 10 ? 2 : 4;
  return p.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

// ---------- 描画 ----------

function computeIndicators(bars) {
  const bb = bollinger(bars, 16);   // 証券アプリの設定に合わせて 16 本
  const band = bb.upper1.map((u, i) => ({ time: u.time, upper: u.value, lower: bb.lower1[i].value }));
  return { bbUpper2: bb.upper2, bbMiddle: bb.middle, bbLower2: bb.lower2, band, ma10: sma(bars, 10), ma25: sma(bars, 25), ma75: sma(bars, 75) };
}

function render() {
  const bars = state.bars;
  const preds = predictedBars();

  // 前の銘柄の転換点の印が新しいデータに無い時刻を指すと描画が止まるので、先に外す
  turnMarkers.setMarkers([]);
  // 予想を描ける未来の枠は空白データとして時間軸に並べる
  candles.setData([...bars, ...state.slots.map(time => ({ time }))]);
  predicted.setData(preds);
  anchor.setData(state.slots.length && bars.length
    ? [{ time: state.slots[state.slots.length - 1], value: bars[bars.length - 1].close }]
    : []);

  const actual = computeIndicators(bars);
  for (const ind of INDICATORS) actualLines[ind.key].setData(actual[ind.key]);
  actualBand.setData(actual.band);

  // 予想込みの指標：予想を始めた時点までの実際の足 + 予想の足
  if (preds.length) {
    const base = state.draft.baseTime + offset();
    const withPreds = computeIndicators([...bars.filter(b => b.time <= base), ...preds]);
    for (const ind of INDICATORS) predictedLines[ind.key].setData(withPreds[ind.key].filter(v => v.time >= base));
    predictedBand.setData(withPreds.band.filter(v => v.time >= base));
  } else {
    for (const ind of INDICATORS) predictedLines[ind.key].setData([]);
    predictedBand.setData([]);
  }

  turnMarkers.setMarkers(prefs.turns ? state.turns.map(t => ({
    time: t.time,
    position: t.type === 'high' ? 'aboveBar' : 'belowBar',
    shape: t.type === 'high' ? 'arrowDown' : 'arrowUp',
    color: t.type === 'high' ? up : down,
    text: formatPrice(t.price),
    size: 0.6
  })) : []);
  renderLines();
  drawingsLayer.update({ items: state.drawings, visible: prefs.lines });
  updateControls();
  scheduleWeekdays();
}

// ---------- 時間軸の下の曜日（月・水・金） ----------

const weekdaysEl = $('weekdays');
const WEEKDAY_LABELS = { 1: '月', 3: '水', 5: '金' };
let weekdaysFrame = 0;

function scheduleWeekdays() {
  cancelAnimationFrame(weekdaysFrame);
  weekdaysFrame = requestAnimationFrame(renderWeekdays);
}

function renderWeekdays() {
  const ts = chart.timeScale();
  const width = ts.width();
  const html = [];
  let lastX = -Infinity, lastDay = null;
  for (const time of [...state.bars.map(b => b.time), ...state.slots]) {
    const day = Math.floor(time / 86400);
    if (day === lastDay) continue;   // 15 分足は各日の最初の足だけ
    lastDay = day;
    const label = WEEKDAY_LABELS[new Date(time * 1000).getUTCDay()];
    if (!label) continue;
    const x = ts.timeToCoordinate(time);
    if (x == null || x < 0 || x > width || x - lastX < 16) continue;
    lastX = x;
    html.push(`<span style="left:${x}px">${label}</span>`);
  }
  weekdaysEl.innerHTML = html.join('');
}

chart.timeScale().subscribeVisibleLogicalRangeChange(scheduleWeekdays);
new ResizeObserver(scheduleWeekdays).observe(chartEl);

// ---------- ホバーした足の縦の帯（白 10%） ----------

const hoverEl = document.createElement('div');
hoverEl.className = 'hover-band';
chartEl.appendChild(hoverEl);

chart.subscribeCrosshairMove(param => {
  const total = state.bars.length + state.slots.length;
  if (!param.point || param.logical == null) { hoverEl.style.display = 'none'; return; }
  const l = Math.round(param.logical);
  const ts = chart.timeScale();
  const x = ts.logicalToCoordinate(l);
  const next = ts.logicalToCoordinate(l + 1);
  if (l < 0 || l >= total || x == null || next == null) { hoverEl.style.display = 'none'; return; }
  const w = Math.max(1, next - x);
  hoverEl.style.display = 'block';
  hoverEl.style.left = `${x - w / 2}px`;
  hoverEl.style.width = `${w}px`;
  hoverEl.style.height = `${chartEl.clientHeight - ts.height()}px`;
});

function renderLines() {
  for (const pl of state.priceLines) candles.removePriceLine(pl);
  state.priceLines = (prefs.lines ? state.lines : []).map(l => candles.createPriceLine({
    price: l.price,
    // 細い線ではなく、少し太い半透明の帯にする（4px が lightweight-charts の上限）
    color: l.id === state.hoverHline ? alpha(color('--up'), 0.6) : alpha(color('--level'), 0.35),
    lineWidth: 4,
    lineStyle: 0,
    axisLabelVisible: true,
    title: l.from === 'turn' ? '転換点' : ''
  }));
}

function updateControls() {
  const n = state.draft?.candles.length || 0;
  const canDraw = !!state.bars.length && !state.locked;
  drawBtn.disabled = !canDraw;
  if (!canDraw && state.drawing) setDrawing(false);
  undoBtn.disabled = state.locked || !n;
  clearBtn.disabled = state.locked || !n;
  renewBtn.hidden = !state.locked;
  for (const btn of [hlineBtn, toolBtns.line, toolBtns.pen, toolBtns.erase]) btn.disabled = !state.bars.length;
  for (const btn of toggleBtns) btn.setAttribute('aria-pressed', String(!!prefs[btn.dataset.pref]));

  if (state.lining) {
    hintEl.textContent = 'クリックで水平線を引く（転換点の値の近くはその値に合わせる）';
  } else if (state.tool === 'line') {
    hintEl.textContent = 'ドラッグで直線を引く（押した所から離した所まで）';
  } else if (state.tool === 'pen') {
    hintEl.textContent = 'ドラッグで自由に線を描く';
  } else if (state.tool === 'erase') {
    hintEl.textContent = '水平線・ライン・ペンの線をクリック（またはなぞる）と消える';
  } else if (state.locked) {
    hintEl.textContent = '描いた後に実際の値動きが進んだので、この予想は確定しました。';
  } else if (state.drawing) {
    hintEl.textContent = n
      ? `空いている所をドラッグで ${n + 1} 本目（12 週先まで。横スクロールで先へ）。描いた足は 胴体の端で始値・終値、胴体の上下でヒゲ、胴体の中で移動`
      : '右側の空いている所をドラッグ：押した所が始値、離した所が終値、上下に動かした端がヒゲ';
  } else {
    hintEl.textContent = '';
  }
}

function fitView() {
  const bars = state.bars;
  if (!bars.length) return;
  const from = bars.findIndex(b => b.time >= lastActual() - 30 * 86400);
  const shown = bars.length - from;
  const future = Math.min(state.slots.length, Math.max(8, Math.round(shown * 0.25)));
  chart.timeScale().setVisibleLogicalRange({ from, to: bars.length - 1 + future });
}

// ---------- データ ----------

async function load() {
  const seq = ++state.loadSeq;
  setStatus('読み込み中…');
  try {
    const res = await fetch(`/api/candles?symbol=${encodeURIComponent(state.symbol)}&interval=${state.interval}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (seq !== state.loadSeq) return;

    state.data = data;
    // lightweight-charts は時刻を UTC として表示するので、取引所の時差を足して現地時刻にする
    state.bars = data.bars.map(b => ({ ...b, time: b.time + data.gmtoffset }));
    state.draft = store.getDraft(draftKey());
    state.turns = turningPoints(state.bars, state.interval === '1d' ? 5 : 20);
    state.lines = store.getLines(state.symbol);
    state.drawings = store.getDrawings(draftKey());
    refreshLock();
    render();
    fitView();

    titleEl.textContent = `${data.name}（${data.symbol}）${data.currency ? ' / ' + data.currency : ''}`;
    setPref('symbol', state.symbol);
    renderWatchlist();
    setStatus(`更新 ${new Date(data.fetchedAt).toLocaleTimeString('ja-JP')}`);
  } catch (error) {
    console.error(error);
    if (seq === state.loadSeq) setStatus(`取得できませんでした: ${error.message}`, true);
  }
}

// 予想の確定判定と、描ける未来の枠の作り直し
function refreshLock() {
  const lastUtc = lastActual() - offset();
  state.locked = !!state.draft?.candles.length && lastUtc > state.draft.baseTime;
  const preds = predictedBars();
  // 確定済みなら予想の右端の先まで、そうでなければ最新の足の次から枠を作る
  const after = state.locked && preds.length ? Math.max(lastActual(), preds[preds.length - 1].time) : lastActual();
  state.slots = futureSlots(state.bars, state.interval, after, 12);   // 12 週間先まで
}

function save() {
  if (!store.saveDraft(draftKey(), state.draft)) {
    setStatus('保存できませんでした（ブラウザの保存領域が使えません）', true);
    return;
  }
  const n = state.draft?.candles.length || 0;
  setStatus(n ? `予想 ${n} 本を保存しました` : '予想を消しました');
  renderWatchlist();
}

// ---------- 描く操作 ----------

// ---------- ツールの切り替え ----------

function setTool(tool) {
  state.tool = tool;
  state.drawing = tool === 'draw';
  state.lining = tool === 'hline';
  for (const [name, btn] of Object.entries(toolBtns)) btn.setAttribute('aria-pressed', String(name === tool));
  chartEl.classList.toggle('drawing', !!tool);
  chartEl.classList.toggle('erasing', tool === 'erase');
  chartEl.style.cursor = '';
  drawingsLayer.update({ highlightId: null });
  // ツールを使っている間はドラッグでチャートが動かないようにする（ホイール・横スクロールは残す）
  chart.applyOptions({
    handleScroll: tool ? { mouseWheel: true, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false } : true
  });
  // 線のツールを使うときは、隠していた線も表示する
  if (tool && tool !== 'draw' && !prefs.lines) { setPref('lines', true); render(); }

  if (tool === 'draw' && state.interval === '15m') {
    // 15 分足は 30 日表示だと細すぎて描けないので、直近に寄せる（ホイールで調整可）
    const n = state.bars.length + (state.draft?.candles.length || 0);
    chart.timeScale().setVisibleLogicalRange({ from: n - 40, to: n + 24 });
  } else if (tool === 'draw') {
    // 次に描く枠が画面の右端より先なら、見える所までずらす
    const next = state.bars.length + (state.draft?.candles.length || 0);
    const r = chart.timeScale().getVisibleLogicalRange();
    if (r && next > r.to - 3) {
      const w = r.to - r.from;
      chart.timeScale().setVisibleLogicalRange({ from: next - w * 0.7, to: next + w * 0.3 });
    }
  }
  updateControls();
}

const setDrawing = on => setTool(on ? 'draw' : state.tool === 'draw' ? null : state.tool);

for (const [name, btn] of Object.entries(toolBtns)) {
  btn.addEventListener('click', () => setTool(state.tool === name ? null : name));
}

// ---------- 水平線 ----------

const SNAP_PX = 8;

chart.subscribeClick(param => {
  if (!state.lining || !param.point || !state.bars.length) return;
  const y = param.point.y;

  let price = candles.coordinateToPrice(y);
  if (price == null) return;
  let from = 'free';
  // 画面に見えている転換点のうち、クリックした高さに近いものがあればその値に合わせる
  const range = chart.timeScale().getVisibleRange();
  let best = SNAP_PX + 1;
  for (const t of prefs.turns ? state.turns : []) {
    if (range && (t.time < range.from || t.time > range.to)) continue;
    const ty = candles.priceToCoordinate(t.price);
    if (ty != null && Math.abs(ty - y) < best) { best = Math.abs(ty - y); price = t.price; from = 'turn'; }
  }
  state.lines.push({ id: crypto.randomUUID?.() || String(Date.now()), price, from, createdAt: new Date().toISOString() });
  saveLines(`水平線を引きました（${formatPrice(price)}）`);
});

function saveLines(message) {
  if (!store.saveLines(state.symbol, state.lines)) {
    setStatus('保存できませんでした（ブラウザの保存領域が使えません）', true);
  } else {
    setStatus(message);
  }
  renderLines();
}


function pointerToChart(e) {
  const rect = chartEl.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

// 描いた足のどこを触ったか：
//  胴体の上端・下端の近く → 'open' / 'close'、胴体の中 → 'move'（上下に移動）、
//  胴体より上（ヒゲの先から少し上まで）→ 'high'、胴体より下 → 'low'（ヒゲが無くても引き出せる）
const EDGE_PX = 6, BODY_EDGE_PX = 4;
function hitCandle(c, y) {
  const at = p => candles.priceToCoordinate(p);
  const yo = at(c.open), yc = at(c.close), yh = at(c.high), yl = at(c.low);
  if ([yo, yc, yh, yl].some(v => v == null)) return null;
  // 画面の y は上ほど小さい（= 価格が高い）
  const top = Math.min(yo, yc), bottom = Math.max(yo, yc);
  const topField = c.open >= c.close ? 'open' : 'close';
  const bottomField = topField === 'open' ? 'close' : 'open';
  if (y < top - BODY_EDGE_PX) return y >= yh - EDGE_PX ? 'high' : null;
  if (y > bottom + BODY_EDGE_PX) return y <= yl + EDGE_PX ? 'low' : null;
  if (y <= top + BODY_EDGE_PX) return topField;
  if (y >= bottom - BODY_EDGE_PX) return bottomField;
  return 'move';
}

// 描画モードで描いた足の上にマウスが来たら、できる操作に合わせてカーソルを変える
function slotAt(x) {
  const logical = chart.timeScale().coordinateToLogical(x);
  return logical == null ? null : Math.round(logical) - state.bars.length;
}
chartEl.addEventListener('pointermove', e => {
  if (state.drag || !state.drawing || state.locked) return;
  const { x, y } = pointerToChart(e);
  const k = slotAt(x);
  const c = k != null && k >= 0 ? state.draft?.candles[k] : null;
  const hit = c ? hitCandle(c, y) : null;
  chartEl.style.cursor = hit === 'move' ? 'grab' : hit ? 'ns-resize' : '';
});

chartEl.addEventListener('pointerdown', e => {
  if (!state.drawing || state.locked || e.button !== 0) return;
  const { x, y } = pointerToChart(e);
  const logical = chart.timeScale().coordinateToLogical(x);
  const price = candles.coordinateToPrice(y);
  if (logical == null || price == null) return;

  const n = state.draft?.candles.length || 0;
  let k = Math.round(logical) - state.bars.length;  // 何本目の未来の枠か
  if (k < 0) return;            // 過去の足の上では描かない

  // 描いた足の端や胴体なら、その部分だけ動かす
  const existing = k < n ? state.draft.candles[k] : null;
  const hit = existing ? hitCandle(existing, y) : null;
  if (hit) {
    state.drag = { k, edit: hit, orig: { ...existing }, start: price };
    chart.priceScale('right').applyOptions({ autoScale: false });
    chartEl.setPointerCapture(e.pointerId);
    if (hit === 'move') chartEl.style.cursor = 'grabbing';
    e.preventDefault();
    return;
  }

  k = Math.min(k, n);           // 空けて描こうとしたら次の 1 本に詰める
  if (k >= state.slots.length) return;

  if (!state.draft) {
    state.draft = {
      id: crypto.randomUUID?.() || String(Date.now()),
      symbol: state.data.symbol,
      interval: state.interval,
      gmtoffset: offset(),
      baseTime: lastActual() - offset(),
      createdAt: new Date().toISOString(),
      candles: []
    };
  }
  const time = k < n ? state.draft.candles[k].time : state.slots[k] - offset();
  state.drag = { k, time, open: price, high: price, low: price };
  // 描いている間に価格軸が伸び縮みすると、マウスと価格の対応がずれるので固定する
  chart.priceScale('right').applyOptions({ autoScale: false });
  chartEl.setPointerCapture(e.pointerId);
  updateDrag(price);
  e.preventDefault();
});

chartEl.addEventListener('pointermove', e => {
  if (!state.drag) return;
  const price = candles.coordinateToPrice(pointerToChart(e).y);
  if (price != null) updateDrag(price);
});

function endDrag() {
  if (!state.drag) return;
  state.drag = null;
  chartEl.style.cursor = '';
  chart.priceScale('right').applyOptions({ autoScale: true });
  save();
  render();
}
chartEl.addEventListener('pointerup', endDrag);
chartEl.addEventListener('pointercancel', endDrag);

function updateDrag(price) {
  const d = state.drag;
  if (d.edit) {
    const o = d.orig, c = { ...o };
    if (d.edit === 'move') {
      const delta = price - d.start;
      c.open += delta; c.high += delta; c.low += delta; c.close += delta;
    } else if (d.edit === 'high') {
      c.high = Math.max(price, o.open, o.close);
    } else if (d.edit === 'low') {
      c.low = Math.min(price, o.open, o.close);
    } else {
      c[d.edit] = price;   // open / close。ヒゲは胴体を包むように伸ばす
      c.high = Math.max(o.high, c.open, c.close);
      c.low = Math.min(o.low, c.open, c.close);
    }
    state.draft.candles[d.k] = c;
    render();
    return;
  }
  d.high = Math.max(d.high, price);
  d.low = Math.min(d.low, price);
  state.draft.candles[d.k] = { time: d.time, open: d.open, high: d.high, low: d.low, close: price };
  render();
}

// ---------- ライン・ペン・消しゴム ----------

const ERASE_PX = 6;

function pointAt(x, y) {
  const l = chart.timeScale().coordinateToLogical(x);
  const price = candles.coordinateToPrice(y);
  const t = l == null ? null : logicalToTime(l);
  return t == null || price == null ? null : { time: t - offset(), price };
}

function saveDrawings(message) {
  if (!store.saveDrawings(draftKey(), state.drawings)) setStatus('保存できませんでした（ブラウザの保存領域が使えません）', true);
  else if (message) setStatus(message);
  drawingsLayer.update({ items: state.drawings });
}

// (x, y) の近くにある水平線・ライン・ペンの線
function hitTarget(x, y) {
  if (!prefs.lines) return null;
  for (const d of [...state.drawings].reverse()) {
    const pts = drawingsLayer.project(d.points);
    for (let i = 1; i < pts.length; i++) {
      if (distanceToSegment(x, y, ...pts[i - 1], ...pts[i]) <= ERASE_PX) return { kind: 'drawing', id: d.id };
    }
  }
  for (const l of state.lines) {
    const ly = candles.priceToCoordinate(l.price);
    if (ly != null && Math.abs(ly - y) <= ERASE_PX) return { kind: 'hline', id: l.id };
  }
  return null;
}

function eraseAt(x, y) {
  const hit = hitTarget(x, y);
  if (!hit) return;
  if (hit.kind === 'drawing') {
    state.drawings = state.drawings.filter(d => d.id !== hit.id);
    saveDrawings('線を消しました');
  } else {
    state.lines = state.lines.filter(l => l.id !== hit.id);
    saveLines('水平線を消しました');
  }
  highlightAt(x, y);
}

// 消しゴムで指している線を赤くする（水平線は帯の色を変える）
function highlightAt(x, y) {
  const hit = state.tool === 'erase' ? hitTarget(x, y) : null;
  drawingsLayer.update({ highlightId: hit?.kind === 'drawing' ? hit.id : null });
  const hlineId = hit?.kind === 'hline' ? hit.id : null;
  if (hlineId !== state.hoverHline) {
    state.hoverHline = hlineId;
    renderLines();
  }
}

chartEl.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !['line', 'pen', 'erase'].includes(state.tool)) return;
  const { x, y } = pointerToChart(e);
  chartEl.setPointerCapture(e.pointerId);
  e.preventDefault();
  if (state.tool === 'erase') {
    state.erasing = true;
    eraseAt(x, y);
    return;
  }
  const p = pointAt(x, y);
  if (!p) return;
  // 描いている間に価格軸が伸び縮みすると、マウスと価格の対応がずれるので固定する
  chart.priceScale('right').applyOptions({ autoScale: false });
  state.sketch = { id: crypto.randomUUID?.() || String(Date.now()), type: state.tool, points: [p, p], last: [x, y] };
  drawingsLayer.update({ preview: state.sketch });
});

chartEl.addEventListener('pointermove', e => {
  const { x, y } = pointerToChart(e);
  if (state.tool === 'erase') {
    if (state.erasing) eraseAt(x, y);
    else highlightAt(x, y);
    return;
  }
  const sk = state.sketch;
  if (!sk) return;
  const p = pointAt(x, y);
  if (!p) return;
  if (sk.type === 'line') {
    sk.points[1] = p;
  } else if (Math.hypot(x - sk.last[0], y - sk.last[1]) >= 3) {
    // ペンは 3px 動くごとに点を足す
    sk.points.push(p);
    sk.last = [x, y];
  } else {
    sk.points[sk.points.length - 1] = p;
  }
  drawingsLayer.update({ preview: sk });
});

function endSketch() {
  state.erasing = false;
  const sk = state.sketch;
  if (!sk) return;
  state.sketch = null;
  chart.priceScale('right').applyOptions({ autoScale: true });
  drawingsLayer.update({ preview: null });
  const pts = drawingsLayer.project(sk.points);
  const [a, b] = [pts[0], pts[pts.length - 1]];
  // ほとんど動かしていないクリックは描かない
  const moved = a && b && pts.some(q => Math.hypot(q[0] - a[0], q[1] - a[1]) >= 4);
  if (!moved) return;
  state.drawings.push({ id: sk.id, type: sk.type, points: sk.points, createdAt: new Date().toISOString() });
  saveDrawings(sk.type === 'line' ? 'ラインを引きました' : '線を描きました');
}
chartEl.addEventListener('pointerup', endSketch);
chartEl.addEventListener('pointercancel', endSketch);
chartEl.addEventListener('pointerleave', () => { if (state.tool === 'erase' && !state.erasing) highlightAt(-99, -99); });

function undo() {
  if (state.locked || !state.draft?.candles.length) return;
  state.draft.candles.pop();
  if (!state.draft.candles.length) state.draft = null;
  save();
  render();
}

undoBtn.addEventListener('click', undo);
clearBtn.addEventListener('click', () => {
  if (!state.draft?.candles.length || !confirm('この予想をすべて消しますか？')) return;
  state.draft = null;
  save();
  render();
});
renewBtn.addEventListener('click', () => {
  if (!store.archiveDraft(draftKey())) { setStatus('保存できませんでした', true); return; }
  state.draft = null;
  refreshLock();
  render();
  fitView();
  setStatus('前の予想を履歴に残しました');
});

document.addEventListener('keydown', e => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === 'Escape' && state.tool) setTool(null);
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && state.drawing) { e.preventDefault(); undo(); }
});

// ---------- 表示のオンオフ ----------

const toggleBtns = [...document.querySelectorAll('.toggle')];

function setPref(key, value) {
  prefs[key] = value;
  store.savePrefs(prefs);
}

function applyVisibility() {
  for (const ind of INDICATORS) {
    const visible = !!prefs[ind.group];
    actualLines[ind.key].applyOptions({ visible });
    predictedLines[ind.key].applyOptions({ visible });
  }
  actualBand.setVisible(prefs.bb);
  predictedBand.setVisible(prefs.bb);
}

for (const btn of toggleBtns) {
  btn.addEventListener('click', () => {
    setPref(btn.dataset.pref, !prefs[btn.dataset.pref]);
    applyVisibility();
    render();
  });
}

// ---------- 銘柄リスト ----------

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderWatchlist() {
  const withDrafts = store.symbolsWithDrafts();
  watchlistEl.innerHTML = state.watchlist.length
    ? state.watchlist.map(w => `
      <div class="chip${w.symbol === state.symbol ? ' on' : ''}" data-symbol="${escapeHtml(w.symbol)}" role="button" tabindex="0" title="${escapeHtml(w.symbol)}">
        ${withDrafts.has(w.symbol) ? '<span class="dot" title="予想あり"></span>' : ''}
        <span class="name">${escapeHtml(w.name || w.symbol)}</span>
        <span class="sym">${escapeHtml(w.symbol)}</span>
        <button class="x" data-remove="${escapeHtml(w.symbol)}" title="リストから外す（予想は残ります）" aria-label="${escapeHtml(w.name || w.symbol)} をリストから外す">×</button>
      </div>`).join('')
    : '<span class="empty">銘柄を検索してリストに追加できます</span>';
}

function selectSymbol(symbol) {
  if (state.tool) setTool(null);
  state.symbol = symbol;
  renderWatchlist();
  load();
}

function addToWatchlist(symbol, name) {
  const found = state.watchlist.find(w => w.symbol === symbol);
  if (found) {
    if (!found.name && name) found.name = name;
  } else {
    state.watchlist.push({ symbol, name: name || '' });
  }
  store.saveWatchlist(state.watchlist);
}

watchlistEl.addEventListener('click', e => {
  const remove = e.target.closest('[data-remove]');
  if (remove) {
    e.stopPropagation();
    state.watchlist = state.watchlist.filter(w => w.symbol !== remove.dataset.remove);
    store.saveWatchlist(state.watchlist);
    renderWatchlist();
    return;
  }
  const chip = e.target.closest('.chip');
  if (chip && chip.dataset.symbol !== state.symbol) selectSymbol(chip.dataset.symbol);
});
watchlistEl.addEventListener('keydown', e => {
  const chip = e.target.closest('.chip');
  if (chip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectSymbol(chip.dataset.symbol); }
});

// ---------- 銘柄検索 ----------

const search = { results: [], active: -1, timer: 0, seq: 0 };

function renderResults() {
  if (!search.results.length) { resultsEl.hidden = true; resultsEl.innerHTML = ''; return; }
  resultsEl.hidden = false;
  resultsEl.innerHTML = search.results.map((r, i) => `
    <li role="option" data-i="${i}" aria-selected="${i === search.active}">
      <span class="name">${escapeHtml(r.name)}</span>
      <span class="sym">${escapeHtml(r.symbol)}</span>
      <span class="note">${state.watchlist.some(w => w.symbol === r.symbol) ? 'リスト済み' : escapeHtml(r.exchange || '')}</span>
    </li>`).join('');
}

function closeResults() {
  search.results = [];
  search.active = -1;
  renderResults();
}

function pickResult(r) {
  addToWatchlist(r.symbol, r.name);
  searchInput.value = '';
  closeResults();
  selectSymbol(r.symbol);
  setStatus(`${r.name} をリストに追加しました`);
}

searchInput.addEventListener('input', () => {
  clearTimeout(search.timer);
  const q = searchInput.value.trim();
  if (!q) { closeResults(); return; }
  search.timer = setTimeout(async () => {
    const seq = ++search.seq;
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (seq !== search.seq) return;
      search.results = data.results || [];
      search.active = search.results.length ? 0 : -1;
      renderResults();
    } catch {
      if (seq === search.seq) closeResults();
    }
  }, 250);
});

searchInput.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!search.results.length) return;
    e.preventDefault();
    const d = e.key === 'ArrowDown' ? 1 : -1;
    search.active = (search.active + d + search.results.length) % search.results.length;
    renderResults();
  } else if (e.key === 'Escape') {
    closeResults();
  }
});

$('symbol-form').addEventListener('submit', e => {
  e.preventDefault();
  if (search.results[search.active]) { pickResult(search.results[search.active]); return; }
  // 候補が無いときは、入力をそのまま Yahoo のシンボルとして開いてリストに足す
  const v = searchInput.value.trim();
  if (!v) return;
  addToWatchlist(v, '');
  searchInput.value = '';
  closeResults();
  selectSymbol(v);
});

resultsEl.addEventListener('mousedown', e => {
  const li = e.target.closest('li');
  if (li) { e.preventDefault(); pickResult(search.results[Number(li.dataset.i)]); }
});
searchInput.addEventListener('blur', () => setTimeout(closeResults, 100));

// ---------- 足の切り替え ----------

const segBtns = [...document.querySelectorAll('.seg button')];
segBtns.forEach(btn => {
  btn.classList.toggle('on', btn.dataset.interval === state.interval);
  btn.addEventListener('click', () => {
    if (btn.dataset.interval === state.interval) return;
    segBtns.forEach(b => b.classList.toggle('on', b === btn));
    state.interval = btn.dataset.interval;
    setPref('interval', state.interval);
    if (state.tool) setTool(null);
    load();
  });
});

applyVisibility();
renderWatchlist();
load();

// 開発中だけ、ブラウザのコンソールから中身を見られるようにする（本番ビルドには入らない）
if (import.meta.env.DEV) window.__rousoku = { chart, state, candles };
