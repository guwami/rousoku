// テクニカル指標の計算。入力は {time, close} の配列、出力は lightweight-charts の
// LineSeries にそのまま渡せる {time, value} の配列。
// 実データでもユーザーが描いたローソク足でも同じ関数を使う。

/** 単純移動平均（SMA） */
export function sma(bars, period) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
  }
  return out;
}

/**
 * トレンドの転換点（山と谷）。前後 k 本の中でいちばん高い高値を「山」、いちばん安い安値を「谷」とし、
 * 山・谷が交互になるように同じ種類が続いたら極端な方だけ残す。
 * 直近 k 本は右側が確定していないので判定しない。
 * @returns {{time, type: 'high'|'low', price}[]}
 */
export function turningPoints(bars, k = 5) {
  const raw = [];
  for (let i = k; i < bars.length - k; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - k; j <= i + k && (isHigh || isLow); j++) {
      if (j === i) continue;
      // 同じ値が並んだときは左側を優先（右側は >=、左側は > で比べる）
      if (j < i ? bars[j].high >= bars[i].high : bars[j].high > bars[i].high) isHigh = false;
      if (j < i ? bars[j].low <= bars[i].low : bars[j].low < bars[i].low) isLow = false;
    }
    if (isHigh) raw.push({ time: bars[i].time, type: 'high', price: bars[i].high });
    if (isLow) raw.push({ time: bars[i].time, type: 'low', price: bars[i].low });
  }
  const out = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (last && last.type === p.type) {
      if (p.type === 'high' ? p.price > last.price : p.price < last.price) out[out.length - 1] = p;
    } else {
      out.push(p);
    }
  }
  return out;
}

/**
 * ボリンジャーバンド（中心線 = SMA、上下 = ±1σ と ±2σ）
 * @returns {{middle, upper1, lower1, upper2, lower2}} どれも {time, value}[]
 */
export function bollinger(bars, period = 16) {
  const middle = [], upper1 = [], lower1 = [], upper2 = [], lower2 = [];
  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (bars[j].close - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    const time = bars[i].time;
    middle.push({ time, value: mean });
    upper1.push({ time, value: mean + sd });
    lower1.push({ time, value: mean - sd });
    upper2.push({ time, value: mean + 2 * sd });
    lower2.push({ time, value: mean - 2 * sd });
  }
  return { middle, upper1, lower1, upper2, lower2 };
}
