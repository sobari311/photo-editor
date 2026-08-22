// 곡선(Curves) + 레벨(Levels) → 256포인트 LUT 생성 & 곡선 편집 위젯

// ---------- 단조 3차 보간 (Fritsch–Carlson) ----------
// points: [[x,y], ...] (0..1, x 오름차순) → 길이 n의 y=f(x) 평가 함수
export function monotoneSpline(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n === 0) return x => x;
  if (n === 1) return () => pts[0][1];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const dx = [], dy = [], m = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(xs[i + 1] - xs[i] || 1e-6);
    dy.push(ys[i + 1] - ys[i]);
    m.push(dy[i] / dx[i]);
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) t.push(0);
    else t.push((m[i - 1] + m[i]) / 2);
  }
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      t[i] = tau * a * m[i];
      t[i + 1] = tau * b * m[i];
    }
  }
  return function (x) {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = dx[i], s = (x - xs[i]) / h;
    const h00 = (1 + 2 * s) * (1 - s) * (1 - s);
    const h10 = s * (1 - s) * (1 - s);
    const h01 = s * s * (3 - 2 * s);
    const h11 = s * s * (s - 1);
    return h00 * ys[i] + h10 * h * t[i] + h01 * ys[i + 1] + h11 * h * t[i + 1];
  };
}

export const DEFAULT_CURVES = () => ({
  rgb: [[0, 0], [1, 1]],
  r: [[0, 0], [1, 1]],
  g: [[0, 0], [1, 1]],
  b: [[0, 0], [1, 1]],
});

export const DEFAULT_LEVELS = () => ({ black: 0, white: 255, gamma: 1 });

// 레벨 → 마스터 곡선 → 채널별 곡선 순서로 합성한 LUT(Uint8Array 256*4)
export function buildLUT(curves, levels) {
  const master = monotoneSpline(curves.rgb);
  const fr = monotoneSpline(curves.r);
  const fg = monotoneSpline(curves.g);
  const fb = monotoneSpline(curves.b);
  const black = levels.black / 255, white = levels.white / 255;
  const range = Math.max(white - black, 1e-4);
  const invGamma = 1 / Math.max(levels.gamma, 0.05);
  const lut = new Uint8Array(256 * 4);
  const clamp01 = v => Math.min(1, Math.max(0, v));
  for (let i = 0; i < 256; i++) {
    let x = i / 255;
    x = clamp01((x - black) / range);
    x = Math.pow(x, invGamma);
    x = clamp01(master(x));
    lut[i * 4] = Math.round(clamp01(fr(x)) * 255);
    lut[i * 4 + 1] = Math.round(clamp01(fg(x)) * 255);
    lut[i * 4 + 2] = Math.round(clamp01(fb(x)) * 255);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

// ---------- 곡선 편집 위젯 ----------
const CH_COLORS = { rgb: '#e8e9ec', r: '#ff7a7a', g: '#7aff9c', b: '#7ab5ff' };

export class CurvesWidget {
  // onChange(commit: boolean) — commit=true는 드래그 종료(히스토리 저장 시점)
  constructor(canvas, curves, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.curves = curves;
    this.channel = 'rgb';
    this.onChange = onChange;
    this.dragIndex = -1;
    this._bind();
    this.draw();
  }

  setCurves(curves) { this.curves = curves; this.draw(); }
  setChannel(ch) { this.channel = ch; this.draw(); }

  _toCanvas(p) {
    const w = this.canvas.width, h = this.canvas.height;
    return [p[0] * w, (1 - p[1]) * h];
  }
  _fromEvent(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = 1 - (e.clientY - r.top) / r.height;
    return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  }
  _hitTest(pt) {
    const pts = this.curves[this.channel];
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - pt[0], pts[i][1] - pt[1]) < 0.05) return i;
    }
    return -1;
  }

  _bind() {
    const c = this.canvas;
    // 두 번 눌러 점 삭제. dblclick은 마우스 전제 이벤트라 터치에서 안 오거나 늦게
    // 오므로 포인터로 직접 감지한다. 판정은 반드시 pointerup에서, 그리고 손가락이
    // 움직이지 않았을 때만 — pointerdown에서 판정하면 "점을 찍고 곧바로 끌어 옮기는"
    // 자연스러운 조작이 삭제로 오인된다.
    c.addEventListener('pointerdown', e => {
      const pt = this._fromEvent(e);
      const pts = this.curves[this.channel];
      let idx = this._hitTest(pt);
      this._down = { t: Date.now(), p: pt, moved: false };

      if (idx === -1) {
        pts.push(pt);
        pts.sort((a, b) => a[0] - b[0]);
        idx = pts.findIndex(p => p === pt);
      }
      this.dragIndex = idx;
      try { c.setPointerCapture(e.pointerId); } catch { /* 캡처 실패해도 조작은 가능 */ }
      this.draw();
      this.onChange(false);
    });
    c.addEventListener('pointermove', e => {
      if (this.dragIndex < 0) return;
      const pts = this.curves[this.channel];
      const pt = this._fromEvent(e);
      const i = this.dragIndex;
      if (this._down && Math.hypot(pt[0] - this._down.p[0], pt[1] - this._down.p[1]) > 0.02) {
        this._down.moved = true;
      }
      // 첫/마지막 점은 y만 이동, 중간 점은 이웃 x 사이에서만 이동
      if (i === 0) pts[i] = [0, pt[1]];
      else if (i === pts.length - 1) pts[i] = [1, pt[1]];
      else {
        const minX = pts[i - 1][0] + 0.02, maxX = pts[i + 1][0] - 0.02;
        pts[i] = [Math.min(maxX, Math.max(minX, pt[0])), pt[1]];
      }
      this.draw();
      this.onChange(false);
    });
    c.addEventListener('pointerup', e => {
      const down = this._down;
      this._down = null;
      const idx = this.dragIndex;
      this.dragIndex = -1;
      try { c.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
      if (idx < 0) return;

      const pts = this.curves[this.channel];
      const now = Date.now();
      // 제자리에서 짧게 누른 것만 '탭'으로 친다 (드래그는 제외)
      const isTap = down && !down.moved && now - down.t < 300;
      const isDoubleTap = isTap && this._lastTap
        && now - this._lastTap.t < 350
        && Math.hypot(down.p[0] - this._lastTap.p[0], down.p[1] - this._lastTap.p[1]) < 0.06;

      // 양 끝점(x=0, x=1)은 곡선의 정의역이라 삭제하지 않는다
      if (isDoubleTap && idx > 0 && idx < pts.length - 1) {
        pts.splice(idx, 1);
        this._lastTap = null;
        this.draw();
        this.onChange(true);
        return;
      }
      this._lastTap = isTap ? { t: now, p: down.p } : null;
      this.onChange(true);
    });
  }

  draw() {
    const ctx = this.ctx, w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    // 그리드
    ctx.strokeStyle = '#2a2c33';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo((w / 4) * i, 0); ctx.lineTo((w / 4) * i, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, (h / 4) * i); ctx.lineTo(w, (h / 4) * i); ctx.stroke();
    }
    // 대각선 기준선
    ctx.strokeStyle = '#3a3d46';
    ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
    // 곡선
    const f = monotoneSpline(this.curves[this.channel]);
    ctx.strokeStyle = CH_COLORS[this.channel];
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let px = 0; px <= w; px++) {
      const y = Math.min(1, Math.max(0, f(px / w)));
      const cy = (1 - y) * h;
      if (px === 0) ctx.moveTo(px, cy); else ctx.lineTo(px, cy);
    }
    ctx.stroke();
    // 조절점
    for (const p of this.curves[this.channel]) {
      const [cx, cy] = this._toCanvas(p);
      ctx.fillStyle = CH_COLORS[this.channel];
      ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#14151a';
      ctx.beginPath(); ctx.arc(cx, cy, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }
}
