// 自由に描いた線（ライン・ペン）をチャートに描く primitive。
// 点は { time（現地時刻の秒、足と足の間の小数位置も可）, price }。
// 時刻 → x 座標の変換は main.js から渡す（足の並びに沿って補間するため）。

export class DrawingsPrimitive {
  constructor({ timeToX, color, highlight, width = 2 }) {
    this.timeToX = timeToX;
    this.color = color;
    this.highlightColor = highlight;
    this.width = width;
    this.items = [];        // { id, type, points }[]
    this.preview = null;    // 描いている途中の 1 本
    this.highlightId = null;
    this.visible = true;
    this.series = null;
    this.requestUpdate = null;
    this.view = {
      zOrder: () => 'top',
      renderer: () => ({ draw: target => this.draw(target) })
    };
  }

  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.series = this.requestUpdate = null;
  }

  update(patch) {
    Object.assign(this, patch);
    this.requestUpdate?.();
  }

  updateAllViews() {}

  paneViews() {
    return [this.view];
  }

  /** 点の列を画面の座標に変換（変換できない点は飛ばす） */
  project(points) {
    const out = [];
    for (const p of points) {
      const x = this.timeToX(p.time);
      const y = this.series?.priceToCoordinate(p.price);
      if (x != null && y != null) out.push([x, y]);
    }
    return out;
  }

  draw(target) {
    if (!this.visible || !this.series) return;
    const list = this.preview ? [...this.items, this.preview] : this.items;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const item of list) {
        const pts = this.project(item.points);
        if (pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0][0] * hr, pts[0][1] * vr);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * hr, pts[i][1] * vr);
        ctx.strokeStyle = item.id === this.highlightId ? this.highlightColor : this.color;
        ctx.lineWidth = (item.id === this.highlightId ? this.width + 1 : this.width) * hr;
        ctx.stroke();
      }
    });
  }
}

/** 点 (px, py) から線分 (ax, ay)-(bx, by) までの距離 */
export function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
