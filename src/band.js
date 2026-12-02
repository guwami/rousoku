// 2 本の線の間を塗る（ボリンジャーバンド ±1σ のエリア用）。
// lightweight-charts の series primitive として、ローソク足や線より奥（zOrder: bottom）に描く。

export class BandPrimitive {
  constructor(fill) {
    this.fill = fill;
    this.data = [];   // { time, upper, lower }[]
    this.visible = true;
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    const self = this;
    this.view = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: target => self.draw(target) })
    };
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.chart = this.series = this.requestUpdate = null;
  }

  setData(data) {
    this.data = data;
    this.requestUpdate?.();
  }

  setVisible(visible) {
    this.visible = visible;
    this.requestUpdate?.();
  }

  updateAllViews() {}

  paneViews() {
    return [this.view];
  }

  draw(target) {
    if (!this.visible || !this.chart || this.data.length < 2) return;
    const ts = this.chart.timeScale();
    const pts = [];
    for (const d of this.data) {
      const x = ts.timeToCoordinate(d.time);
      const yu = this.series.priceToCoordinate(d.upper);
      const yl = this.series.priceToCoordinate(d.lower);
      if (x == null || yu == null || yl == null) continue;
      pts.push([x, yu, yl]);
    }
    if (pts.length < 2) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * hr, pts[0][1] * vr);
      for (const [x, yu] of pts) ctx.lineTo(x * hr, yu * vr);
      for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i][0] * hr, pts[i][2] * vr);
      ctx.closePath();
      ctx.fillStyle = this.fill;
      ctx.fill();
    });
  }
}
