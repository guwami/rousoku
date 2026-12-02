// 予想を描くための「未来の足」の時刻を作る。
// 時刻は取引所の現地時刻にずらした UNIX 秒（表示用の time と同じ基準）。
// 過去の足から取引のある曜日・時間帯を読み取り、それに合わせて並べる
// （祝日までは考えない）。

const DAY = 86400;
const mod = (a, b) => ((a % b) + b) % b;
const weekday = t => new Date(t * 1000).getUTCDay();

/**
 * @param bars     過去の足（time 昇順）
 * @param interval '15m' | '1d'
 * @param after    この時刻より後の枠を作る
 * @param days     何営業日ぶん作るか
 */
export function futureSlots(bars, interval, after, days) {
  const recent = bars.slice(-400);
  // 土日にも足がある銘柄（暗号資産など）は土日も枠を作る
  const tradesWeekends = recent.some(b => weekday(b.time) === 0 || weekday(b.time) === 6);
  const isTradingDay = dayStart => tradesWeekends || (weekday(dayStart) !== 0 && weekday(dayStart) !== 6);

  // 1 日のうち足がある時刻（日足なら 1 つ、15 分足なら場中の各 15 分）
  const tods = interval === '1d'
    ? [mod(bars.length ? bars[bars.length - 1].time : after, DAY)]
    : [...new Set(recent.map(b => mod(b.time, DAY)))].sort((a, b) => a - b);
  if (!tods.length) return [];

  const out = [];
  let day = after - mod(after, DAY);
  let countedDays = 0;
  while (countedDays < days) {
    if (isTradingDay(day)) {
      let added = false;
      for (const tod of tods) {
        if (day + tod > after) { out.push(day + tod); added = true; }
      }
      if (added) countedDays++;
    }
    day += DAY;
  }
  return out;
}
