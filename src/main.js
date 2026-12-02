import { createChart, createSeriesMarkers, CandlestickSeries, LineSeries } from 'lightweight-charts';
import { sma, bollinger, turningPoints } from './indicators.js';
import { futureSlots } from './slots.js';
import { BandPrimitive } from './band.js';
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
  { key: 'bbUpper2', color: '--bb', width: 1, style: 1 },
  { key: 'bbMiddle', color: '--bb', width: 1, style: 0, alpha: 0.45 },
  { key: 'bbLower2', color: '--bb', width: 1, style: 1 },
  { key: 'ma5', color: '--ma-short', width: 2, style: 0 },
  { key: 'ma25', color: '--ma-mid', width: 2, style: 0 },
  { key: 'ma75', color: '--ma-long', width: 2, style: 0 }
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

const $ = id => document.getElementById(id);
const statusEl = $('status'), titleEl = $('title'), hintEl = $('hint');
const drawBtn = $('draw'), undoBtn = $('undo'), clearBtn = $('clear'), renewBtn = $('renew');
const hlineBtn = $('hline'), turnsBtn = $('turns');

const state = {
  symbol: '^N225',
  interval: '1d',
  data: null,      // API の応答
  bars: [],        // 実際の足（現地時刻）
  slots: [],       // 予想を描ける未来の枠（現地時刻）
  draft: null,     // 描いている予想（store.js の形、時刻は UTC）
  locked: false,   // 描いた後に実際の足が進んだ = 予想は確定
  drawing: false,  // 予想を描くモード
  lining: false,   // 水平線を引くモード
  showTurns: true, // 転換点を表示するか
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
  const bb = bollinger(bars, 20);
  const band = bb.upper1.map((u, i) => ({ time: u.time, upper: u.value, lower: bb.lower1[i].value }));
  return { bbUpper2: bb.upper2, bbMiddle: bb.middle, bbLower2: bb.lower2, band, ma5: sma(bars, 5), ma25: sma(bars, 25), ma75: sma(bars, 75) };
}

function render() {
  const bars = state.bars;
  const preds = predictedBars();

  // 前の銘柄の転換点の印が新しいデータに無い時刻を指すと描画が止まるので、先に外す
  turnMarkers.setMarkers([]);
  // 予想を描ける未来の枠は空白データとして時間軸に並べる
  candles.setData([...bars, ...state.slots.map(time => ({ time }))]);
  predicted.setData(preds);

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

  turnMarkers.setMarkers(state.showTurns ? state.turns.map(t => ({
    time: t.time,
    position: t.type === 'high' ? 'aboveBar' : 'belowBar',
    shape: t.type === 'high' ? 'arrowDown' : 'arrowUp',
    color: t.type === 'high' ? up : down,
    text: formatPrice(t.price),
    size: 0.6
  })) : []);
  renderLines();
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
  state.priceLines = state.lines.map(l => candles.createPriceLine({
    price: l.price,
    color: alpha(color('--level'), 0.8),
    lineWidth: 1,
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
  hlineBtn.disabled = !state.bars.length;
  turnsBtn.setAttribute('aria-pressed', String(state.showTurns));

  if (state.lining) {
    hintEl.textContent = 'クリックで水平線を引く（転換点の値の近くはその値に合わせる）。線の上をクリックすると消す';
  } else if (state.locked) {
    hintEl.textContent = '描いた後に実際の値動きが進んだので、この予想は確定しました。';
  } else if (state.drawing) {
    hintEl.textContent = n
      ? `空いている所をドラッグで ${n + 1} 本目。描いた足は 胴体の端で始値・終値、胴体の上下でヒゲ、胴体の中で移動`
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
    refreshLock();
    render();
    fitView();

    titleEl.textContent = `${data.name}（${data.symbol}）${data.currency ? ' / ' + data.currency : ''}`;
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
  state.slots = futureSlots(state.bars, state.interval, after, state.interval === '1d' ? 30 : 5);
}

function save() {
  if (!store.saveDraft(draftKey(), state.draft)) {
    setStatus('保存できませんでした（ブラウザの保存領域が使えません）', true);
    return;
  }
  const n = state.draft?.candles.length || 0;
  setStatus(n ? `予想 ${n} 本を保存しました` : '予想を消しました');
}

// ---------- 描く操作 ----------

function setDrawing(on) {
  if (on && state.lining) setLining(false);
  state.drawing = on;
  drawBtn.setAttribute('aria-pressed', String(on));
  chartEl.classList.toggle('drawing', on);
  // 描画中はドラッグでチャートが動かないようにする（ホイールでの拡大縮小は残す）
  chart.applyOptions({
    handleScroll: on ? { mouseWheel: false, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false } : true
  });
  // 15 分足は 30 日表示だと細すぎて描けないので、直近に寄せる（ホイールで調整可）
  if (on && state.interval === '15m') {
    const n = state.bars.length + (state.draft?.candles.length || 0);
    chart.timeScale().setVisibleLogicalRange({ from: n - 40, to: n + 24 });
  }
  updateControls();
}

// ---------- 水平線 ----------

function setLining(on) {
  if (on && state.drawing) setDrawing(false);
  state.lining = on;
  hlineBtn.setAttribute('aria-pressed', String(on));
  chartEl.classList.toggle('drawing', on || state.drawing);
  updateControls();
}

const SNAP_PX = 8;

chart.subscribeClick(param => {
  if (!state.lining || !param.point || !state.bars.length) return;
  const y = param.point.y;

  // 既存の線の上なら消す
  const hit = state.lines.findIndex(l => {
    const ly = candles.priceToCoordinate(l.price);
    return ly != null && Math.abs(ly - y) <= SNAP_PX / 2 + 1;
  });
  if (hit >= 0) {
    state.lines.splice(hit, 1);
    saveLines('水平線を消しました');
    return;
  }

  let price = candles.coordinateToPrice(y);
  if (price == null) return;
  let from = 'free';
  // 画面に見えている転換点のうち、クリックした高さに近いものがあればその値に合わせる
  const range = chart.timeScale().getVisibleRange();
  let best = SNAP_PX + 1;
  for (const t of state.showTurns ? state.turns : []) {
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

hlineBtn.addEventListener('click', () => setLining(!state.lining));
turnsBtn.addEventListener('click', () => { state.showTurns = !state.showTurns; render(); });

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

function undo() {
  if (state.locked || !state.draft?.candles.length) return;
  state.draft.candles.pop();
  if (!state.draft.candles.length) state.draft = null;
  save();
  render();
}

drawBtn.addEventListener('click', () => setDrawing(!state.drawing));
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
  if (e.key === 'Escape' && state.drawing) setDrawing(false);
  if (e.key === 'Escape' && state.lining) setLining(false);
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && state.drawing) { e.preventDefault(); undo(); }
});

// ---------- 銘柄・足の切り替え ----------

$('symbol-form').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('symbol').value.trim();
  if (v) { state.symbol = v; load(); }
});

document.querySelectorAll('.seg button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b === btn));
    state.interval = btn.dataset.interval;
    load();
  });
});

load();
