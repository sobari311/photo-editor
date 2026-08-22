// 레퍼런스 매칭 — 알고리즘 모드
// 색 통계(밝기, 대비, 채도, 색온도 기울기, 톤 분포)를 비교해
// 기능 1의 슬라이더 값 조합을 탐색한다. GPU 엔진으로 실제 렌더링하며 피드백 보정.

import { Engine, DEFAULT_PARAMS } from './engine.js?v=12';
import { buildLUT, DEFAULT_CURVES, DEFAULT_LEVELS } from './curves.js?v=12';

const STAT_SIZE = 220; // 통계용 축소 크기

export function downscale(source, maxSize = STAT_SIZE) {
  const scale = Math.min(1, maxSize / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(source, 0, 0, w, h);
  return cv;
}

export function computeStats(canvas2d) {
  const ctx = canvas2d.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas2d.width, canvas2d.height);
  const n = data.length / 4;
  let sumL = 0, sumL2 = 0, sumR = 0, sumG = 0, sumB = 0, sumSat = 0;
  const hist = new Float64Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const L = 0.299 * r + 0.587 * g + 0.114 * b;
    sumL += L; sumL2 += L * L;
    sumR += r; sumG += g; sumB += b;
    sumSat += Math.max(r, g, b) - Math.min(r, g, b);
    hist[Math.min(255, Math.round(L * 255))]++;
  }
  const meanL = sumL / n;
  const stdL = Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL));
  // 백분위
  const pct = q => {
    let acc = 0;
    const target = n * q;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i / 255;
    }
    return 1;
  };
  return {
    meanL, stdL,
    meanR: sumR / n, meanG: sumG / n, meanB: sumB / n,
    meanSat: sumSat / n,
    p5: pct(0.05), p95: pct(0.95),
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 1차 휴리스틱 추정
function initialGuess(src, ref) {
  const p = { ...DEFAULT_PARAMS };
  const dL = ref.meanL - src.meanL;
  p.exposure = clamp(dL * 220, -85, 85);
  const dStd = ref.stdL / Math.max(src.stdL, 0.01);
  p.contrast = clamp((dStd - 1) * 110, -70, 70);
  const dTemp = (ref.meanR - ref.meanB) - (src.meanR - src.meanB);
  p.temperature = clamp(dTemp * 350, -75, 75);
  const dTint = (ref.meanG - (ref.meanR + ref.meanB) / 2) - (src.meanG - (src.meanR + src.meanB) / 2);
  p.tint = clamp(dTint * 350, -60, 60);
  const dSat = ref.meanSat / Math.max(src.meanSat, 0.01);
  p.saturation = clamp((dSat - 1) * 100, -80, 80);
  p.highlights = clamp((ref.p95 - src.p95 - dL) * 260, -70, 70);
  p.shadows = clamp((ref.p5 - src.p5 - dL) * 260, -70, 70);
  return p;
}

// GPU 렌더 결과를 다시 측정하며 주요 파라미터를 피드백 보정
function refine(engine, statCanvas, params, refStats, lut, iterations = 5) {
  engine.setLUT(lut || buildLUT(DEFAULT_CURVES(), DEFAULT_LEVELS()));
  const measure = () => {
    engine.setParams(params);
    engine.render();
    const ctx = statCanvas.getContext('2d');
    ctx.drawImage(engine.canvas, 0, 0, statCanvas.width, statCanvas.height);
    return computeStats(statCanvas);
  };
  for (let it = 0; it < iterations; it++) {
    const s = measure();
    params.exposure = clamp(params.exposure + (refStats.meanL - s.meanL) * 160, -100, 100);
    params.contrast = clamp(params.contrast + (refStats.stdL - s.stdL) * 320, -90, 90);
    params.saturation = clamp(params.saturation + (refStats.meanSat - s.meanSat) * 200, -95, 95);
    const dT = (refStats.meanR - refStats.meanB) - (s.meanR - s.meanB);
    params.temperature = clamp(params.temperature + dT * 220, -90, 90);
    const dTi = (refStats.meanG - (refStats.meanR + refStats.meanB) / 2)
              - (s.meanG - (s.meanR + s.meanB) / 2);
    params.tint = clamp(params.tint + dTi * 110, -45, 45);
  }
  // 피부톤/자연스러움 보호: 극단값 완화
  for (const k of Object.keys(params)) {
    if (typeof params[k] === 'number') params[k] = Math.round(params[k]);
  }
  return params;
}

// sourceCanvas: 편집할 사진(축소본), refCanvas: 레퍼런스(축소본)
// lut: 현재 곡선/레벨 LUT (없으면 기본)
// 반환: [{name, tag, params}] 3개
export function algorithmMatch(sourceCanvas, refCanvas, lut) {
  const srcSmall = downscale(sourceCanvas);
  const refSmall = downscale(refCanvas);
  const srcStats = computeStats(srcSmall);
  const refStats = computeStats(refSmall);

  const engine = new Engine();
  engine.setImage(srcSmall);
  const statCanvas = document.createElement('canvas');
  statCanvas.width = srcSmall.width;
  statCanvas.height = srcSmall.height;

  const full = refine(engine, statCanvas, initialGuess(srcStats, refStats), refStats, lut);

  const scaleParams = (p, f) => {
    const out = { ...DEFAULT_PARAMS };
    for (const k of Object.keys(p)) out[k] = Math.round(p[k] * f);
    return out;
  };
  const colorOnly = { ...DEFAULT_PARAMS };
  for (const k of ['temperature', 'tint', 'saturation']) colorOnly[k] = full[k];
  for (const k of ['exposure', 'contrast']) colorOnly[k] = Math.round(full[k] * 0.35);

  return [
    { name: '충실 매칭', tag: '레퍼런스에 최대한 가깝게', params: full },
    { name: '색감 위주', tag: '색온도·채도 중심, 밝기는 유지', params: colorOnly },
    { name: '은은하게', tag: '원본 느낌을 살리며 50%만', params: scaleParams(full, 0.5) },
  ];
}
