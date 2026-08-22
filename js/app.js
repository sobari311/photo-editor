// 메인 앱: UI 연결, 상태/히스토리, 자르기·회전, 프리셋, 저장, 레퍼런스 매칭

import { Engine, DEFAULT_PARAMS, MASK_KEYS, SELECTIVE_KEYS, SEL_BANDS } from './engine.js?v=21';
import { CurvesWidget, buildLUT, DEFAULT_CURVES, DEFAULT_LEVELS } from './curves.js?v=21';
import { algorithmMatch, downscale } from './match.js?v=21';
import { claudeMatch } from './api.js?v=21';

const $ = sel => document.querySelector(sel);
const PREVIEW_MAX = 1600;

// ---------------- 상태 ----------------
const state = {
  original: null,        // 원본 Image (불변)
  fileName: 'photo',
  ops: [],               // 기하 연산 목록 [{type:'rot',dir}|{type:'flip'}|{type:'crop',rect}]
  params: { ...DEFAULT_PARAMS },
  curves: DEFAULT_CURVES(),
  levels: DEFAULT_LEVELS(),
  refImage: null,        // 레퍼런스 Image/Canvas
  matchMode: 'algo',     // 'algo' | 'api'
  candidates: [],
};

let previewEngine = null;
let previewSource = null;  // 기하 연산 적용 + 축소된 캔버스
let curvesWidget = null;

// ---------------- 기하 연산 ----------------
function applyOps(image, ops, maxSize = Infinity) {
  let cv = document.createElement('canvas');
  let scale = Math.min(1, maxSize / Math.max(image.width, image.height));
  cv.width = Math.max(1, Math.round(image.width * scale));
  cv.height = Math.max(1, Math.round(image.height * scale));
  cv.getContext('2d').drawImage(image, 0, 0, cv.width, cv.height);

  for (const op of ops) {
    const out = document.createElement('canvas');
    const ctx2 = (() => {
      if (op.type === 'rot') {
        out.width = cv.height; out.height = cv.width;
        const c = out.getContext('2d');
        c.translate(out.width / 2, out.height / 2);
        c.rotate(op.dir * Math.PI / 2);
        c.drawImage(cv, -cv.width / 2, -cv.height / 2);
        return c;
      }
      if (op.type === 'flip') {
        out.width = cv.width; out.height = cv.height;
        const c = out.getContext('2d');
        c.translate(out.width, 0); c.scale(-1, 1);
        c.drawImage(cv, 0, 0);
        return c;
      }
      if (op.type === 'rotate') {
        // 자유 각도 회전 + 원본 비율을 유지한 최대 내접 사각형으로 크롭(빈 모서리 제거)
        const a = op.deg * Math.PI / 180;
        const W = cv.width, H = cv.height;
        const sin = Math.abs(Math.sin(a)), cos = Math.abs(Math.cos(a));
        const s = Math.min(W / (W * cos + H * sin), H / (W * sin + H * cos));
        out.width = Math.max(1, Math.round(W * s));
        out.height = Math.max(1, Math.round(H * s));
        const c = out.getContext('2d');
        c.translate(out.width / 2, out.height / 2);
        c.rotate(a);
        c.drawImage(cv, -W / 2, -H / 2);
        return c;
      }
      if (op.type === 'crop') {
        const r = op.rect; // 정규화 좌표
        out.width = Math.max(1, Math.round(cv.width * r.w));
        out.height = Math.max(1, Math.round(cv.height * r.h));
        const c = out.getContext('2d');
        c.drawImage(cv,
          Math.round(cv.width * r.x), Math.round(cv.height * r.y),
          out.width, out.height, 0, 0, out.width, out.height);
        return c;
      }
    })();
    if (ctx2) cv = out;
  }
  return cv;
}

function rebuildPreviewSource() {
  previewSource = applyOps(state.original, state.ops, PREVIEW_MAX);
  previewEngine.setImage(previewSource);
  $('#status-bar').textContent =
    `${state.fileName} · 원본 ${state.original.width}×${state.original.height}`;
}

// ---------------- 렌더링 ----------------
let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (!previewEngine || !state.original) return;
    previewEngine.setParams(state.params);
    previewEngine.setLUT(buildLUT(state.curves, state.levels));
    previewEngine.render();
    scheduleHistogram();
    updateTiltOverlay();
    updateMaskOverlay();
  });
}

// ---------------- 틸트 초점 오버레이 & 클릭 지정 ----------------
// 캔버스 표시 영역 기준 정규화 좌표 → 픽셀
function tiltDispSize() {
  const cv = $('#preview-canvas');
  return { w: cv.clientWidth, h: cv.clientHeight };
}

function updateTiltOverlay() {
  const svg = $('#tilt-overlay');
  if (!svg) return;
  const on = state.original && !cropUI.active && Number(state.params.tiltAmount) > 0;
  svg.classList.toggle('hidden', !on);
  $('#canvas-wrap').classList.toggle('tilt-target', !!on);
  if (!on) return;
  const { w, h } = tiltDispSize();
  const p = state.params;
  const line = $('#tilt-line'), dot = $('#tilt-dot'), dotIn = $('#tilt-dot-inner');
  if (Number(p.tiltShape) === 1) {
    // 원형: 중심점만
    const cx = (p.tiltPosX / 100) * w, cy = (p.tiltPos / 100) * h;
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    dotIn.setAttribute('cx', cx); dotIn.setAttribute('cy', cy);
    line.setAttribute('x1', 0); line.setAttribute('y1', 0);
    line.setAttribute('x2', 0); line.setAttribute('y2', 0);
  } else {
    // 선형: 초점 띠의 중심선
    const aspect = w / h;
    const a = p.tiltAngle * Math.PI / 180;
    const n = [Math.sin(a), Math.cos(a)];
    const perp = [Math.cos(a), -Math.sin(a)];
    const k = p.tiltPos / 100 - 0.5;
    const cc = [k * n[0], k * n[1]];
    const toPx = c => [((c[0] / aspect) + 0.5) * w, (c[1] + 0.5) * h];
    const p1 = toPx([cc[0] + 3 * perp[0], cc[1] + 3 * perp[1]]);
    const p2 = toPx([cc[0] - 3 * perp[0], cc[1] - 3 * perp[1]]);
    line.setAttribute('x1', p1[0]); line.setAttribute('y1', p1[1]);
    line.setAttribute('x2', p2[0]); line.setAttribute('y2', p2[1]);
    const cp = toPx(cc);
    dot.setAttribute('cx', cp[0]); dot.setAttribute('cy', cp[1]);
    dotIn.setAttribute('cx', cp[0]); dotIn.setAttribute('cy', cp[1]);
  }
}

// ---------------- 마스크 범위 오버레이 ----------------
function updateMaskOverlay() {
  const svg = $('#mask-overlay');
  if (!svg) return;
  const p = state.params;
  const on = state.original && !cropUI.active && Number(p.maskType) > 0;
  svg.classList.toggle('hidden', !on);
  $('#canvas-wrap').classList.toggle('mask-target', !!on);
  if (!on) return;

  const cv = $('#preview-canvas');
  const w = cv.clientWidth, h = cv.clientHeight;
  const cx = (p.maskPosX / 100) * w, cy = (p.maskPos / 100) * h;
  const el = $('#mask-ellipse'), line = $('#mask-line'), dot = $('#mask-dot');
  dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);

  if (Number(p.maskType) === 2) {
    // 원형: 셰이더가 종횡비를 보정하므로 화면에서도 정원. 반경은 높이 기준.
    const r = (p.maskSize / 100) * h;
    el.setAttribute('cx', cx); el.setAttribute('cy', cy);
    el.setAttribute('rx', r); el.setAttribute('ry', r);
    line.setAttribute('x1', 0); line.setAttribute('y1', 0);
    line.setAttribute('x2', 0); line.setAttribute('y2', 0);
  } else {
    // 선형: 경계선(법선에 수직인 직선)을 화면 밖까지 길게 긋는다
    el.setAttribute('rx', 0); el.setAttribute('ry', 0);
    const a = p.maskAngle * Math.PI / 180;
    const dx = Math.cos(a), dy = -Math.sin(a);
    const L = (w + h) * 2;
    line.setAttribute('x1', cx - dx * L); line.setAttribute('y1', cy - dy * L);
    line.setAttribute('x2', cx + dx * L); line.setAttribute('y2', cy + dy * L);
  }
}

// 클릭/드래그 지점을 마스크 중심으로 설정
function setMaskPosFromClient(clientX, clientY) {
  const cv = $('#preview-canvas');
  const r = cv.getBoundingClientRect();
  state.params.maskPosX = Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * 100);
  state.params.maskPos = Math.round(Math.min(1, Math.max(0, (clientY - r.top) / r.height)) * 100);
  requestRender();
}

// ---------------- 셀렉티브 컬러 ----------------
function buildSwatches() {
  const wrap = $('#sel-swatches');
  SEL_BANDS.forEach((b, i) => {
    const el = document.createElement('button');
    el.className = 'sel-sw';
    el.dataset.band = i;
    el.style.setProperty('--sw', b.css);
    el.setAttribute('aria-label', b.name);
    el.title = b.name;
    el.addEventListener('click', () => { selBand = i; syncSelectiveUI(); });
    wrap.appendChild(el);
  });
}

function syncSelectiveUI() {
  document.querySelectorAll('#sliders-selective .slider-row[data-band]').forEach(r => {
    r.classList.toggle('band-hidden', Number(r.dataset.band) !== selBand);
  });
  document.querySelectorAll('#sel-swatches .sel-sw').forEach(el => {
    const i = Number(el.dataset.band);
    el.classList.toggle('active', i === selBand);
    // 값이 들어간 색을 표시해 어디를 건드렸는지 보이게 한다
    el.classList.toggle('touched',
      ['Hue', 'Sat', 'Lum'].some(k => Number(state.params[`sel${i}${k}`]) !== 0));
  });
}

// 사진에서 색을 찍어 가장 가까운 밴드를 고른다
function pickBandFromClient(clientX, clientY) {
  const cv = $('#preview-canvas');
  const r = cv.getBoundingClientRect();
  const px = Math.round((clientX - r.left) / r.width * cv.width);
  const py = Math.round((clientY - r.top) / r.height * cv.height);
  const s = document.createElement('canvas');
  s.width = 1; s.height = 1;
  const sc = s.getContext('2d', { willReadFrequently: true });
  sc.drawImage(cv, Math.max(0, px), Math.max(0, py), 1, 1, 0, 0, 1, 1);
  const [R, G, B] = sc.getImageData(0, 0, 1, 1).data;

  // RGB → 색상(0..1)
  const mx = Math.max(R, G, B), mn = Math.min(R, G, B), d = mx - mn;
  if (d < 8) {   // 거의 무채색이면 고를 색이 없다
    $('#match-status').textContent = '';
    return null;
  }
  let h;
  if (mx === R) h = ((G - B) / d) % 6;
  else if (mx === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  h = (h / 6 + 1) % 1;
  // 60°씩 놓인 6개 밴드 중 가장 가까운 것
  let best = 0, bestD = 1;
  for (let i = 0; i < SEL_BANDS.length; i++) {
    let dd = Math.abs(h - i / 6);
    dd = Math.min(dd, 1 - dd);
    if (dd < bestD) { bestD = dd; best = i; }
  }
  return best;
}

// 마스크 모양에 따라 UI 활성 상태를 맞춘다
function syncMaskShapeUI() {
  const type = Number(state.params.maskType);
  document.querySelectorAll('#mask-shape .seg-btn').forEach(b => {
    b.classList.toggle('active', Number(b.dataset.mask) === type);
  });
  // 꺼져 있으면 모양·보정 슬라이더 전체가 의미 없고, 원형이면 각도가 의미 없다
  for (const [key, off] of [
    ['maskSize', type === 0], ['maskFeather', type === 0], ['maskAngle', type !== 1],
    ['maskExposure', type === 0], ['maskContrast', type === 0],
    ['maskHighlights', type === 0], ['maskShadows', type === 0],
    ['maskSaturation', type === 0], ['maskTemperature', type === 0],
  ]) {
    const row = document.querySelector(`.slider-row[data-key="${key}"]`);
    if (row) row.classList.toggle('disabled', off);
  }
  const inv = $('#mask-invert');
  if (inv) {
    const on = Number(state.params.maskInvert) === 1;
    inv.classList.toggle('active-toggle', on);
    inv.setAttribute('aria-pressed', on ? 'true' : 'false');
    inv.disabled = type === 0;
  }
  const show = $('#mask-show');
  if (show) show.disabled = type === 0;
}

// 클릭/드래그 지점을 초점으로 설정
function setTiltFocusFromClient(clientX, clientY) {
  const cv = $('#preview-canvas');
  const r = cv.getBoundingClientRect();
  const nx = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  const ny = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
  const p = state.params;
  if (Number(p.tiltShape) === 1) {
    p.tiltPosX = Math.round(nx * 100);
    p.tiltPos = Math.round(ny * 100);
  } else {
    const aspect = r.width / r.height;
    const a = p.tiltAngle * Math.PI / 180;
    const c = [(nx - 0.5) * aspect, ny - 0.5];
    const k = c[0] * Math.sin(a) + c[1] * Math.cos(a);
    p.tiltPos = Math.min(100, Math.max(0, Math.round((k + 0.5) * 100)));
  }
  requestRender();
}

// ---------------- 히스토그램 ----------------
let histTimer = null;
const histSample = document.createElement('canvas');
histSample.width = 128; histSample.height = 128;

function scheduleHistogram() {
  clearTimeout(histTimer);
  histTimer = setTimeout(drawHistogram, 120);
}

function drawHistogram() {
  if (!previewEngine || !state.original) return;
  const sctx = histSample.getContext('2d');
  sctx.drawImage(previewEngine.canvas, 0, 0, 128, 128);
  const { data } = sctx.getImageData(0, 0, 128, 128);
  const hist = new Float64Array(64);
  for (let i = 0; i < data.length; i += 4) {
    const L = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    hist[Math.min(63, L / 4 | 0)]++;
  }
  const max = Math.max(...hist, 1);
  const cv = $('#histogram'), ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#6ea8ff88';
  const bw = cv.width / 64;
  for (let i = 0; i < 64; i++) {
    const h = Math.pow(hist[i] / max, 0.5) * cv.height;
    ctx.fillRect(i * bw, cv.height - h, bw - 0.5, h);
  }
}

// ---------------- 히스토리 ----------------
const history = { stack: [], index: -1 };

function snapshot() {
  return JSON.parse(JSON.stringify({
    ops: state.ops, params: state.params, curves: state.curves, levels: state.levels,
  }));
}

function pushHistory() {
  history.stack = history.stack.slice(0, history.index + 1);
  history.stack.push(snapshot());
  if (history.stack.length > 60) history.stack.shift();
  history.index = history.stack.length - 1;
  updateHistoryButtons();
}

function restoreSnapshot(snap) {
  const opsChanged = JSON.stringify(snap.ops) !== JSON.stringify(state.ops);
  state.ops = JSON.parse(JSON.stringify(snap.ops));
  state.params = { ...snap.params };
  state.curves = JSON.parse(JSON.stringify(snap.curves));
  state.levels = { ...snap.levels };
  if (opsChanged) rebuildPreviewSource();
  syncUIFromState();
  requestRender();
}

function undo() {
  if (history.index <= 0) return;
  history.index--;
  restoreSnapshot(history.stack[history.index]);
  updateHistoryButtons();
}
function redo() {
  if (history.index >= history.stack.length - 1) return;
  history.index++;
  restoreSnapshot(history.stack[history.index]);
  updateHistoryButtons();
}
function updateHistoryButtons() {
  $('#btn-undo').disabled = history.index <= 0;
  $('#btn-redo').disabled = history.index >= history.stack.length - 1;
}

// ---------------- 슬라이더 UI ----------------
const SLIDERS = {
  light: [
    ['exposure', '노출', -100, 100],
    ['brightness', '밝기', -100, 100],
    ['contrast', '대비', -100, 100],
    ['highlights', '하이라이트', -100, 100],
    ['shadows', '섀도우', -100, 100],
    ['brilliance', '휘도', -100, 100],
  ],
  color: [
    ['temperature', '색온도', -100, 100],
    ['tint', '틴트', -100, 100],
    ['saturation', '채도', -100, 100],
  ],
  detail: [
    ['sharpness', '선명도', 0, 100],
    ['vignette', '비네트', 0, 100],
    ['grain', '그레인', 0, 100],
  ],
  tilt: [
    ['tiltAmount', '흐림 강도', 0, 100],
    ['tiltPos', '위치', 0, 100],
    ['tiltWidth', '초점 폭', 2, 100],
    ['tiltFeather', '경계', 0, 100],
    ['tiltAngle', '각도', -90, 90],
  ],
  // 앞 3개는 마스크의 모양, 뒤 6개는 그 영역에만 걸리는 보정
  mask: [
    ['maskSize', '크기', 2, 100],
    ['maskFeather', '경계', 0, 100],
    ['maskAngle', '각도', -90, 90],
    ['maskExposure', '노출', -100, 100],
    ['maskContrast', '대비', -100, 100],
    ['maskHighlights', '하이라이트', -100, 100],
    ['maskShadows', '섀도우', -100, 100],
    ['maskSaturation', '채도', -100, 100],
    ['maskTemperature', '색온도', -100, 100],
  ],
  // 6색 × 3개. 다섯 번째 값은 밴드 번호 — 고른 색의 슬라이더만 보여주는 데 쓴다.
  selective: [
    ...SEL_BANDS.flatMap((_, i) => [
      [`sel${i}Hue`, '색조', -100, 100, i],
      [`sel${i}Sat`, '채도', -100, 100, i],
      [`sel${i}Lum`, '휘도', -100, 100, i],
    ]),
    ['selRange', '범위', 0, 100],   // 밴드 폭 — 6색 공통
  ],
};

// 지금 편집 중인 색 밴드. 히스토리에 남길 값이 아니라 화면 상태라서 params 밖에 둔다.
let selBand = 0;

const sliderInputs = {};

// 두 번 누르면 기본값으로 되돌린다 (터치·마우스 공통).
// range 입력 위에서는 dblclick이 브라우저마다 불안정하고 iOS에서는 더블탭 줌과
// 엉키므로, 포인터 이벤트로 직접 감지한다. 드래그로 값을 조정한 경우는 제외.
function bindDoubleTapReset(el, reset) {
  let lastTap = 0, start = null;
  el.addEventListener('pointerdown', e => {
    start = { x: e.clientX, y: e.clientY, t: Date.now() };
  });
  el.addEventListener('pointerup', e => {
    if (!start) return;
    const dragged = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10;
    const quick = Date.now() - start.t < 300;
    start = null;
    if (dragged || !quick) { lastTap = 0; return; }
    const now = Date.now();
    if (now - lastTap < 350) { lastTap = 0; reset(); }
    else lastTap = now;
  });
  el.addEventListener('pointercancel', () => { start = null; lastTap = 0; });
}

function buildSliders() {
  for (const [group, defs] of Object.entries(SLIDERS)) {
    const wrap = $('#sliders-' + group);
    for (const [key, label, min, max, band] of defs) {
      const initial = DEFAULT_PARAMS[key] ?? 0;
      const row = document.createElement('div');
      row.className = 'slider-row';
      row.dataset.key = key;
      if (band !== undefined) row.dataset.band = band;
      row.innerHTML = `
        <label title="두 번 누르면 초기화">${label}</label>
        <input type="range" min="${min}" max="${max}" value="${initial}" step="1">
        <span class="val">${initial}</span>`;
      const input = row.querySelector('input');
      // label에 for가 없어 스크린리더가 이름을 못 읽는다. 셀렉티브 컬러는
      // '색조'만으로는 어느 색인지 알 수 없으므로 색 이름을 앞에 붙인다.
      input.setAttribute('aria-label',
        band !== undefined ? `${SEL_BANDS[band].name} ${label}` : label);
      const val = row.querySelector('.val');
      const setVal = v => {
        val.textContent = v;
        // 기본값과 다를 때만 강조
        val.classList.toggle('nz', Number(v) !== initial);
      };
      setVal(initial);
      input.addEventListener('input', () => {
        state.params[key] = Number(input.value);
        setVal(input.value);
        requestRender();
      });
      input.addEventListener('change', pushHistory);
      const reset = () => {
        input.value = initial;
        state.params[key] = initial;
        setVal(initial);
        requestRender();
        pushHistory();
      };
      // 라벨·슬라이더·값 어디를 두 번 눌러도 초기화되도록 행 전체에 건다
      bindDoubleTapReset(row, reset);
      wrap.appendChild(row);
      sliderInputs[key] = { input, val };
    }
  }
}

function buildLevelsControls() {
  const defs = [
    ['black', '블랙포인트', 0, 254, 1],
    ['gamma', '감마', 0.2, 3, 0.01],
    ['white', '화이트포인트', 1, 255, 1],
  ];
  const wrap = $('#levels-controls');
  for (const [key, label, min, max, step] of defs) {
    const row = document.createElement('div');
    row.className = 'slider-row';
    row.innerHTML = `
      <label title="두 번 누르면 초기화">${label}</label>
      <input type="range" min="${min}" max="${max}" step="${step}">
      <span class="val"></span>`;
    const input = row.querySelector('input');
    input.setAttribute('aria-label', label);
    const val = row.querySelector('.val');
    input.value = state.levels[key];
    val.textContent = state.levels[key];
    input.addEventListener('input', () => {
      state.levels[key] = Number(input.value);
      val.textContent = input.value;
      requestRender();
    });
    input.addEventListener('change', pushHistory);
    bindDoubleTapReset(row, () => {
      const initial = DEFAULT_LEVELS()[key];
      state.levels[key] = initial;
      input.value = initial;
      val.textContent = initial;
      requestRender();
      pushHistory();
    });
    wrap.appendChild(row);
    sliderInputs['levels_' + key] = { input, val };
  }
}

function syncUIFromState() {
  for (const key of Object.keys(DEFAULT_PARAMS)) {
    const s = sliderInputs[key];
    if (s) {
      s.input.value = state.params[key];
      s.val.textContent = state.params[key];
      s.val.classList.toggle('nz', Number(state.params[key]) !== (DEFAULT_PARAMS[key] ?? 0));
    }
  }
  syncTiltShapeUI();
  syncMaskShapeUI();
  syncSelectiveUI();
  for (const key of ['black', 'white', 'gamma']) {
    const s = sliderInputs['levels_' + key];
    if (s) { s.input.value = state.levels[key]; s.val.textContent = state.levels[key]; }
  }
  if (curvesWidget) curvesWidget.setCurves(state.curves);
}

// 틸트 모양(선형/원형) 세그먼트 + 각도 슬라이더 활성 상태 반영
function syncTiltShapeUI() {
  const radial = Number(state.params.tiltShape) === 1;
  document.querySelectorAll('#tilt-shape .seg-btn').forEach(b => {
    b.classList.toggle('active', (b.dataset.shape === '1') === radial);
  });
  const angleRow = document.querySelector('.slider-row[data-key="tiltAngle"]');
  if (angleRow) angleRow.classList.toggle('disabled', radial);
}

// ---------------- 파일 열기 ----------------
function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    state.fileName = file.name.replace(/\.[^.]+$/, '') || 'photo';
    loadImage(img);
  };
  img.src = url;
}

function loadImage(img) {
  state.original = img;
  state.ops = [];
  state.params = { ...DEFAULT_PARAMS };
  state.curves = DEFAULT_CURVES();
  state.levels = DEFAULT_LEVELS();
  history.stack = []; history.index = -1;

  $('#drop-hint').classList.add('hidden');
  for (const id of ['#btn-save', '#btn-compare', '#btn-grid', '#btn-crop', '#btn-reset', '#btn-reference']) {
    $(id).disabled = false;
  }
  rebuildPreviewSource();
  syncUIFromState();
  requestRender();
  pushHistory();
  updateGenerateButton();
  gridSync(); // 저장된 격자 설정을 이제야 표시할 수 있다
}

// ---------------- 자르기 / 회전 (아이폰식 라이브 미리보기) ----------------
// rect: 자르기 세션 시작 시점의 표시 좌표(base px) 기준 선택 영역
// t: 미리보기 캔버스에 적용하는 CSS 확대/이동 변환 — 손을 떼면 선택 영역이
//    화면에 꽉 차게 줌되고, 적용 전까지는 박스를 넓혀 잘린 부분을 되살릴 수 있다.
const cropUI = {
  active: false, swapped: false,
  srcW: 0, srcH: 0,
  rect: null,
  t: { s: 1, tx: 0, ty: 0 },
  straighten: 0, // 세션 중 자유 각도(도). 적용 시 rotate op으로 커밋, 취소 시 폐기
};

// 크롭 세션 미리보기: 기존 ops + (있으면) 세션 각도 회전을 반영한 previewSource
function rebuildCropPreview() {
  const ops = cropUI.straighten
    ? [...state.ops, { type: 'rotate', deg: cropUI.straighten }]
    : state.ops;
  previewSource = applyOps(state.original, ops, PREVIEW_MAX);
  previewEngine.setImage(previewSource);
  requestRender();
}

// 선택된 자르기 비율(가로/세로). null이면 자유 형태
function currentCropRatio() {
  const sel = $('#crop-ratio').value;
  let r = null;
  if (sel === 'orig') r = cropUI.srcW / cropUI.srcH;
  else if (sel) {
    const [a, b] = sel.split(':').map(Number);
    r = a / b;
  }
  if (r && cropUI.swapped) r = 1 / r;
  return r;
}

function applyViewTransform() {
  const { s, tx, ty } = cropUI.t;
  $('#preview-canvas').style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
}

function clearViewTransform() {
  const cv = $('#preview-canvas');
  cv.classList.remove('zooming');
  cv.style.transform = '';
  $('#crop-box').classList.remove('zooming');
}

function layoutCropBox() {
  const { rect, t } = cropUI, el = $('#crop-box');
  el.style.left = (rect.x * t.s + t.tx) + 'px';
  el.style.top = (rect.y * t.s + t.ty) + 'px';
  el.style.width = (rect.w * t.s) + 'px';
  el.style.height = (rect.h * t.s) + 'px';
}

// 선택 영역이 화면에 꽉 차도록 부드럽게 줌
let zoomTimer = null;
function zoomToRect() {
  const { rect, srcW, srcH } = cropUI;
  const s = Math.min(srcW / rect.w, srcH / rect.h, 8);
  cropUI.t = {
    s,
    tx: (srcW - rect.w * s) / 2 - rect.x * s,
    ty: (srcH - rect.h * s) / 2 - rect.y * s,
  };
  $('#preview-canvas').classList.add('zooming');
  $('#crop-box').classList.add('zooming');
  applyViewTransform();
  layoutCropBox();
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    $('#preview-canvas').classList.remove('zooming');
    $('#crop-box').classList.remove('zooming');
  }, 340);
}

function resetCropBox() {
  const { srcW, srcH } = cropUI;
  const r = currentCropRatio();
  let w = srcW, h = srcH;
  if (r) {
    if (w / h > r) w = h * r; else h = w / r;
  }
  cropUI.rect = { x: (srcW - w) / 2, y: (srcH - h) / 2, w, h };
  zoomToRect();
}

function enterCrop() {
  if (!state.original || cropUI.active) return;
  cropUI.active = true;
  cropUI.straighten = 0;
  setStraightenUI(0);
  // 하단 툴바 공간 확보(cropping) 후의 크기를 기준으로 좌표 계산
  $('#preview-area').classList.add('cropping');
  const wrap = $('#canvas-wrap');
  cropUI.srcW = wrap.clientWidth;
  cropUI.srcH = wrap.clientHeight;
  cropUI.t = { s: 1, tx: 0, ty: 0 };
  applyViewTransform();
  $('#crop-overlay').classList.remove('hidden');
  $('#crop-toolbar').classList.remove('hidden');
  $('#crop-straighten').classList.remove('hidden');
  $('#btn-crop').classList.add('active-toggle');
  resetCropBox();
  updateTiltOverlay();
  updateMaskOverlay();
  gridSync();
}

function exitCrop() {
  cropUI.active = false;
  clearViewTransform();
  // 커밋되지 않은 세션 각도는 폐기하고 원상복구
  if (cropUI.straighten) {
    cropUI.straighten = 0;
    setStraightenUI(0);
    rebuildPreviewSource();
    requestRender();
  }
  $('#preview-area').classList.remove('cropping');
  $('#crop-overlay').classList.add('hidden');
  $('#crop-toolbar').classList.add('hidden');
  $('#crop-straighten').classList.add('hidden');
  $('#btn-crop').classList.remove('active-toggle');
  updateTiltOverlay();
  updateMaskOverlay();
  gridSync();
}

function setStraightenUI(deg) {
  const input = $('#straighten-range'), val = $('#straighten-val');
  if (!input) return;
  input.value = deg;
  val.textContent = (deg > 0 ? '+' : '') + (Math.round(deg * 10) / 10) + '°';
  val.classList.toggle('nz', deg !== 0);
}

function bindCrop() {
  const overlay = $('#crop-overlay');
  let drag = null;
  overlay.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.crop-handle');
    const box = e.target.closest('#crop-box');
    if (!handle && !box) return;
    drag = {
      mode: handle ? handle.dataset.h : 'move',
      sx: e.clientX, sy: e.clientY,
      rect: { ...cropUI.rect },
    };
    // 드래그 중에는 줌 애니메이션 클래스 제거 (즉각 반응)
    $('#preview-canvas').classList.remove('zooming');
    $('#crop-box').classList.remove('zooming');
    overlay.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  overlay.addEventListener('pointermove', e => {
    if (!drag) return;
    const W = cropUI.srcW, H = cropUI.srcH;
    // 화면 이동량 → base 좌표 이동량 (줌 배율 반영)
    const dx = (e.clientX - drag.sx) / cropUI.t.s;
    const dy = (e.clientY - drag.sy) / cropUI.t.s;
    const b = { ...drag.rect };
    const MIN = 40 / cropUI.t.s;
    const ratio = currentCropRatio();
    if (drag.mode === 'move') {
      b.x = Math.min(Math.max(0, b.x + dx), W - b.w);
      b.y = Math.min(Math.max(0, b.y + dy), H - b.h);
    } else if (ratio) {
      // 비율 고정 리사이즈: 반대편 코너를 기준점으로 고정
      const ob = drag.rect;
      const east = drag.mode.includes('e'), north = drag.mode.includes('n');
      const maxW = east ? W - ob.x : ob.x + ob.w;
      const maxH = north ? ob.y + ob.h : H - ob.y;
      const desired = east ? ob.w + dx : ob.w - dx;
      const minW = Math.max(MIN, MIN * ratio);
      let w = Math.max(minW, Math.min(desired, maxW, maxH * ratio));
      w = Math.min(w, maxW, maxH * ratio);
      const h = w / ratio;
      b.w = w; b.h = h;
      b.x = east ? ob.x : ob.x + ob.w - w;
      b.y = north ? ob.y + ob.h - h : ob.y;
    } else {
      if (drag.mode.includes('w')) { const nx = Math.min(Math.max(0, b.x + dx), b.x + b.w - MIN); b.w += b.x - nx; b.x = nx; }
      if (drag.mode.includes('e')) { b.w = Math.min(Math.max(MIN, b.w + dx), W - b.x); }
      if (drag.mode.includes('n')) { const ny = Math.min(Math.max(0, b.y + dy), b.y + b.h - MIN); b.h += b.y - ny; b.y = ny; }
      if (drag.mode.includes('s')) { b.h = Math.min(Math.max(MIN, b.h + dy), H - b.y); }
    }
    cropUI.rect = b;
    layoutCropBox();
  });
  overlay.addEventListener('pointerup', () => {
    if (!drag) return;
    const changed = JSON.stringify(drag.rect) !== JSON.stringify(cropUI.rect);
    drag = null;
    if (changed) zoomToRect(); // 손을 떼면 선택 영역으로 줌 (아이폰식)
  });

  // 자유 각도(똑바르게 하기) 슬라이더
  let straightenRaf = false;
  $('#straighten-range').addEventListener('input', () => {
    cropUI.straighten = Number($('#straighten-range').value);
    setStraightenUI(cropUI.straighten);
    if (straightenRaf) return;
    straightenRaf = true;
    requestAnimationFrame(() => {
      straightenRaf = false;
      rebuildCropPreview();
      resetCropBox();
    });
  });
  bindDoubleTapReset($('#crop-straighten'), () => {
    cropUI.straighten = 0;
    setStraightenUI(0);
    rebuildCropPreview();
    resetCropBox();
  });

  $('#btn-crop-apply').addEventListener('click', () => {
    const { rect, srcW, srcH, straighten } = cropUI;
    const clamp01 = v => Math.min(1, Math.max(0, v));
    const rectN = {
      x: clamp01(rect.x / srcW), y: clamp01(rect.y / srcH),
      w: clamp01(rect.w / srcW), h: clamp01(rect.h / srcH),
    };
    let changed = false;
    // 각도를 먼저 커밋(이미지를 회전·내접 크롭), 그 위에 자르기
    if (straighten) { state.ops.push({ type: 'rotate', deg: straighten }); changed = true; }
    if (rect.w < srcW - 1 || rect.h < srcH - 1) {
      state.ops.push({ type: 'crop', rect: rectN });
      changed = true;
    }
    // 세션 각도는 ops로 넘어갔으므로 exitCrop이 되돌리지 않도록 0으로
    cropUI.straighten = 0;
    if (changed) {
      rebuildPreviewSource();
      requestRender();
      pushHistory();
    }
    exitCrop();
  });
  $('#btn-crop-cancel').addEventListener('click', exitCrop);

  const geomOp = op => () => {
    state.ops.push(op);
    rebuildPreviewSource();
    requestRender();
    pushHistory();
    if (cropUI.active) { exitCrop(); enterCrop(); }
  };
  $('#btn-rot-cw').addEventListener('click', geomOp({ type: 'rot', dir: 1 }));
  $('#btn-rot-ccw').addEventListener('click', geomOp({ type: 'rot', dir: -1 }));
  $('#btn-flip-h').addEventListener('click', geomOp({ type: 'flip' }));

  // 비율 선택 / 가로·세로 전환
  $('#crop-ratio').addEventListener('change', () => {
    cropUI.swapped = false;
    if (cropUI.active) resetCropBox();
  });
  $('#crop-ratio-swap').addEventListener('click', () => {
    cropUI.swapped = !cropUI.swapped;
    if (cropUI.active) resetCropBox();
  });
}

// ---------------- 저장 ----------------
async function exportImage() {
  if (!state.original) return;
  const format = localStorage.getItem('pe_format') || 'image/jpeg';
  const quality = Number(localStorage.getItem('pe_quality') || 0.92);

  const btn = $('#btn-save');
  btn.disabled = true; btn.textContent = '저장 중…';
  try {
    await new Promise(r => setTimeout(r, 20)); // UI 갱신 여유
    const exportEngine = new Engine();
    const full = applyOps(state.original, state.ops, exportEngine.maxTexSize);
    exportEngine.setImage(full);
    exportEngine.setParams(state.params);
    exportEngine.setLUT(buildLUT(state.curves, state.levels));
    exportEngine.render();
    const blob = await new Promise(res => exportEngine.canvas.toBlob(res, format, quality));
    const ext = format === 'image/png' ? 'png' : 'jpg';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.fileName}_edited.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } finally {
    btn.disabled = false; btn.textContent = '저장';
  }
}

// ---------------- 레퍼런스 매칭 ----------------
function setRefImage(img) {
  state.refImage = img;
  const el = $('#ref-image');
  el.src = img instanceof HTMLCanvasElement ? img.toDataURL() : img.src;
  el.classList.remove('hidden');
  $('#ref-placeholder').classList.add('hidden');
  $('#ref-clear').classList.remove('hidden');
  updateGenerateButton();
}

function clearRefImage() {
  state.refImage = null;
  $('#ref-image').classList.add('hidden');
  $('#ref-placeholder').classList.remove('hidden');
  $('#ref-clear').classList.add('hidden');
  $('#candidates').innerHTML = '';
  state.candidates = [];
  updateGenerateButton();
}

function loadRefFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => setRefImage(img);
  img.src = url;
}


function updateGenerateButton() {
  $('#btn-generate').disabled = !(state.original && state.refImage);
}

function setMatchMode(mode) {
  state.matchMode = mode;
  $('#mode-algo').classList.toggle('active', mode === 'algo');
  $('#mode-api').classList.toggle('active', mode === 'api');
  $('#ref-comment').disabled = mode !== 'api';
  $('#mode-desc').textContent = mode === 'algo'
    ? '색 통계 분석으로 즉시 매칭합니다. (오프라인)'
    : 'Claude가 두 이미지를 보고 슬라이더 값을 제안합니다. 코멘트로 원하는 포인트를 지정할 수 있어요. (API 키 필요)';
}

function canvasToJpegDataUrl(source, maxSize) {
  const cv = downscale(source, maxSize);
  return cv.toDataURL('image/jpeg', 0.85);
}

async function generateCandidates() {
  if (!state.original || !state.refImage) return;
  const status = $('#match-status');
  const btn = $('#btn-generate');
  btn.disabled = true;
  $('#candidates').innerHTML = '';
  state.candidates = [];

  try {
    let candidates;
    if (state.matchMode === 'algo') {
      status.textContent = '색 통계 분석 중…';
      await new Promise(r => setTimeout(r, 30));
      candidates = algorithmMatch(previewSource, state.refImage,
        buildLUT(state.curves, state.levels));
    } else {
      const apiKey = localStorage.getItem('pe_api_key') || '';
      if (!apiKey) {
        status.textContent = '⚠ 설정(⚙)에서 Anthropic API 키를 먼저 입력해주세요.';
        return;
      }
      status.textContent = 'Claude가 두 이미지를 분석하는 중… (수십 초 걸릴 수 있어요)';
      candidates = await claudeMatch({
        srcDataUrl: canvasToJpegDataUrl(previewSource, 768),
        refDataUrl: canvasToJpegDataUrl(state.refImage, 768),
        comment: $('#ref-comment').value,
        apiKey,
      });
    }
    state.candidates = candidates;
    renderCandidates(candidates);
    status.textContent = '후보를 누르면 슬라이더에 적용됩니다. 이후 자유롭게 미세조정하세요.';
  } catch (err) {
    console.error(err);
    status.textContent = '⚠ ' + (err.message || '매칭에 실패했습니다.');
  } finally {
    btn.disabled = false;
    updateGenerateButton();
  }
}

// 매칭은 "전역 슬라이더 조합으로 재현 가능한 결과"만 낸다. 사용자가 잡아둔
// 마스크와 색상별 조정은 후보를 적용해도 그대로 남긴다 — 매칭으로 전체 톤을 잡고
// 그 위에 부분 보정을 얹는 순서가 되도록.
function keptByMatching() {
  return Object.fromEntries(
    [...MASK_KEYS, ...SELECTIVE_KEYS].map(k => [k, state.params[k]]));
}

function renderCandidates(candidates) {
  const wrap = $('#candidates');
  wrap.innerHTML = '';
  const thumbEngine = new Engine();
  const thumbSource = downscale(previewSource, 420);
  thumbEngine.setImage(thumbSource);
  thumbEngine.setLUT(buildLUT(state.curves, state.levels));
  const kept = keptByMatching();   // 썸네일도 실제 적용 결과와 같게 보이도록

  candidates.forEach((cand, i) => {
    thumbEngine.setParams({ ...DEFAULT_PARAMS, ...cand.params, ...kept });
    thumbEngine.render();
    const url = thumbEngine.canvas.toDataURL('image/jpeg', 0.85);

    const el = document.createElement('div');
    el.className = 'candidate';
    // 마우스 없이도 선택할 수 있도록 버튼 역할 부여
    el.setAttribute('role', 'button');
    el.setAttribute('aria-pressed', 'false');
    el.tabIndex = 0;
    el.innerHTML = `
      <img src="${url}" alt="${cand.name} 적용 결과 미리보기">
      <div class="cap"><b>${i + 1}. ${cand.name}</b><span class="tag">${cand.tag || ''}</span></div>`;
    const select = () => {
      wrap.querySelectorAll('.candidate').forEach(c => {
        c.classList.remove('selected');
        c.setAttribute('aria-pressed', 'false');
      });
      el.classList.add('selected');
      el.setAttribute('aria-pressed', 'true');
      state.params = { ...DEFAULT_PARAMS, ...cand.params, ...keptByMatching() };
      syncUIFromState();
      requestRender();
      pushHistory();
    };
    el.addEventListener('click', select);
    el.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
    });
    wrap.appendChild(el);
  });
}

// ---------------- 프리셋 ----------------
function getPresets() {
  try { return JSON.parse(localStorage.getItem('pe_presets') || '[]'); }
  catch { return []; }
}

function renderPresets() {
  const list = $('#preset-list');
  const presets = getPresets();
  list.innerHTML = presets.length ? '' : '<span class="dim tiny">저장된 프리셋이 없습니다.</span>';
  presets.forEach((p, i) => {
    const el = document.createElement('div');
    el.className = 'preset-item';
    el.innerHTML = `<span class="name" role="button" tabindex="0">${p.name}</span>`
      + `<button class="del" title="삭제" aria-label="${p.name} 프리셋 삭제">✕</button>`;
    const applyPreset = () => {
      state.params = { ...DEFAULT_PARAMS, ...p.params };
      if (p.curves) state.curves = JSON.parse(JSON.stringify(p.curves));
      if (p.levels) state.levels = { ...p.levels };
      syncUIFromState();
      requestRender();
      pushHistory();
    };
    const nameEl = el.querySelector('.name');
    nameEl.addEventListener('click', applyPreset);
    nameEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); applyPreset(); }
    });
    el.querySelector('.del').addEventListener('click', () => {
      const arr = getPresets(); arr.splice(i, 1);
      localStorage.setItem('pe_presets', JSON.stringify(arr));
      renderPresets();
    });
    list.appendChild(el);
  });
}

function savePreset() {
  const name = $('#preset-name').value.trim() || '프리셋 ' + (getPresets().length + 1);
  const arr = getPresets();
  arr.push({
    name,
    params: { ...state.params },
    curves: JSON.parse(JSON.stringify(state.curves)),
    levels: { ...state.levels },
  });
  localStorage.setItem('pe_presets', JSON.stringify(arr));
  $('#preset-name').value = '';
  renderPresets();
}

// ---------------- 초기화 ----------------
function init() {
  previewEngine = new Engine($('#preview-canvas'));
  buildSliders();
  buildLevelsControls();
  renderPresets();

  // 그룹 접기(summary) 안의 버튼 클릭이 접힘 토글로 이어지지 않게
  document.querySelectorAll('summary .mini-reset').forEach(btn => {
    btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
  });

  curvesWidget = new CurvesWidget($('#curves-canvas'), state.curves, commit => {
    requestRender();
    if (commit) pushHistory();
  });
  document.querySelectorAll('#curve-tabs .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#curve-tabs .seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      curvesWidget.setChannel(btn.dataset.ch);
    });
  });
  $('#curves-reset').addEventListener('click', () => {
    state.curves = DEFAULT_CURVES();
    curvesWidget.setCurves(state.curves);
    requestRender();
    pushHistory();
  });
  // 틸트 시프트: 모양 전환 / 초기화
  document.querySelectorAll('#tilt-shape .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.params.tiltShape = Number(btn.dataset.shape);
      syncTiltShapeUI();
      requestRender();
      pushHistory();
    });
  });
  // 마스크: 모양 전환 / 반전 / 범위 보기 / 초기화
  document.querySelectorAll('#mask-shape .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.params.maskType = Number(btn.dataset.mask);
      syncMaskShapeUI();
      requestRender();
      pushHistory();
    });
  });
  $('#mask-invert').addEventListener('click', () => {
    state.params.maskInvert = Number(state.params.maskInvert) === 1 ? 0 : 1;
    syncMaskShapeUI();
    requestRender();
    pushHistory();
  });
  $('#mask-show').addEventListener('click', () => {
    const on = $('#mask-overlay').classList.toggle('show-area');
    $('#mask-show').classList.toggle('active-toggle', on);
    $('#mask-show').setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#mask-reset').addEventListener('click', () => {
    for (const k of MASK_KEYS) state.params[k] = DEFAULT_PARAMS[k];
    syncUIFromState();
    requestRender();
    pushHistory();
  });

  // 셀렉티브 컬러: 스와치 / 스포이드 / 초기화
  buildSwatches();
  $('#sel-pick').addEventListener('click', () => {
    const on = !$('#sel-pick').classList.contains('active-toggle');
    setPickMode(on);
  });
  // 슬라이더를 끄는 동안에도 '값이 들어간 색' 표시가 따라오게
  $('#sliders-selective').addEventListener('input', syncSelectiveUI);
  $('#sel-reset').addEventListener('click', () => {
    for (const k of SELECTIVE_KEYS) state.params[k] = DEFAULT_PARAMS[k];
    syncUIFromState();
    requestRender();
    pushHistory();
  });

  // 미리보기 클릭/드래그로 위치 지정.
  // 스포이드가 켜져 있으면 색 찍기, 마스크가 켜져 있으면 마스크 중심, 아니면 틸트 초점.
  const canvasWrap = $('#canvas-wrap');
  let dragTarget = null;
  let pickMode = false;
  function setPickMode(on) {
    pickMode = on;
    $('#sel-pick').classList.toggle('active-toggle', on);
    $('#sel-pick').setAttribute('aria-pressed', on ? 'true' : 'false');
    canvasWrap.classList.toggle('pick-target', on);
    $('#match-status').textContent = on ? '사진에서 조정할 색을 눌러주세요.' : '';
  }
  const placeAt = (x, y) => {
    if (dragTarget === 'mask') setMaskPosFromClient(x, y);
    else if (dragTarget === 'tilt') setTiltFocusFromClient(x, y);
  };
  canvasWrap.addEventListener('pointerdown', e => {
    if (cropUI.active || !state.original) return;
    if (pickMode) {
      const band = pickBandFromClient(e.clientX, e.clientY);
      setPickMode(false);
      if (band === null) {
        $('#match-status').textContent = '거의 무채색이라 고를 색이 없어요. 색이 뚜렷한 곳을 눌러주세요.';
      } else {
        selBand = band;
        syncSelectiveUI();
      }
      e.preventDefault();
      return;
    }
    if (Number(state.params.maskType) > 0) dragTarget = 'mask';
    else if (Number(state.params.tiltAmount) > 0) dragTarget = 'tilt';
    else return;
    try { canvasWrap.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    placeAt(e.clientX, e.clientY);
    e.preventDefault();
  });
  canvasWrap.addEventListener('pointermove', e => {
    if (dragTarget) placeAt(e.clientX, e.clientY);
  });
  canvasWrap.addEventListener('pointerup', e => {
    if (!dragTarget) return;
    dragTarget = null;
    try { canvasWrap.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
    pushHistory();
  });

  $('#tilt-reset').addEventListener('click', () => {
    for (const k of ['tiltAmount', 'tiltPos', 'tiltPosX', 'tiltWidth', 'tiltFeather', 'tiltAngle', 'tiltShape']) {
      state.params[k] = DEFAULT_PARAMS[k];
    }
    syncUIFromState();
    requestRender();
    pushHistory();
  });

  $('#levels-reset').addEventListener('click', () => {
    state.levels = DEFAULT_LEVELS();
    syncUIFromState();
    requestRender();
    pushHistory();
  });

  // 파일 열기
  $('#btn-open').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', e => loadImageFile(e.target.files[0]));
  const area = $('#preview-area');
  area.addEventListener('dragover', e => { e.preventDefault(); area.classList.add('dragover'); });
  area.addEventListener('dragleave', () => area.classList.remove('dragover'));
  area.addEventListener('drop', e => {
    e.preventDefault();
    area.classList.remove('dragover');
    loadImageFile(e.dataTransfer.files[0]);
  });

  // 히스토리 / 비교 / 초기화
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#btn-reset').addEventListener('click', () => {
    state.params = { ...DEFAULT_PARAMS };
    state.curves = DEFAULT_CURVES();
    state.levels = DEFAULT_LEVELS();
    syncUIFromState();
    requestRender();
    pushHistory();
  });
  const compareStart = () => { if (state.original) { previewEngine.render(true); } };
  const compareEnd = () => { if (state.original) requestRender(); };
  $('#btn-compare').addEventListener('pointerdown', compareStart);
  $('#btn-compare').addEventListener('pointerup', compareEnd);
  $('#btn-compare').addEventListener('pointerleave', compareEnd);
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea')) return;
    if (e.key === 'b' || e.key === 'B') compareStart();
    if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    }
  });
  document.addEventListener('keyup', e => {
    if (e.key === 'b' || e.key === 'B') compareEnd();
  });

  // 자르기
  $('#btn-crop').addEventListener('click', () => cropUI.active ? exitCrop() : enterCrop());
  bindCrop();

  // 저장
  $('#btn-save').addEventListener('click', exportImage);

  // 레퍼런스 패널
  $('#btn-reference').addEventListener('click', () => {
    const panel = $('#reference-panel');
    panel.classList.toggle('hidden');
    $('#btn-reference').classList.toggle('active-toggle', !panel.classList.contains('hidden'));
  });
  $('#mode-algo').addEventListener('click', () => setMatchMode('algo'));
  $('#mode-api').addEventListener('click', () => setMatchMode('api'));
  $('#ref-browse').addEventListener('click', () => $('#ref-file-input').click());
  $('#ref-file-input').addEventListener('change', e => loadRefFile(e.target.files[0]));
  // 모바일 전용 버튼 — 드롭존 전체 탭으로 번지지 않게 stopPropagation
  $('#ref-pick').addEventListener('click', e => {
    e.stopPropagation();
    $('#ref-file-input').click();
  });
  $('#ref-clear').addEventListener('click', clearRefImage);
  $('#btn-generate').addEventListener('click', generateCandidates);

  const dz = $('#ref-dropzone');
  dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', e => {
    e.preventDefault();
    dz.classList.remove('dragover');
    loadRefFile(e.dataTransfer.files[0]);
  });
  document.addEventListener('paste', e => {
    if ($('#reference-panel').classList.contains('hidden')) return;
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) loadRefFile(item.getAsFile());
  });

  // 프리셋
  $('#btn-preset-save').addEventListener('click', savePreset);

  // 설정
  $('#btn-settings').addEventListener('click', () => {
    $('#api-key-input').value = localStorage.getItem('pe_api_key') || '';
    $('#export-format').value = localStorage.getItem('pe_format') || 'image/jpeg';
    $('#export-quality').value = localStorage.getItem('pe_quality') || '0.92';
    $('#settings-modal').classList.remove('hidden');
  });
  $('#settings-close').addEventListener('click', () => {
    localStorage.setItem('pe_api_key', $('#api-key-input').value.trim());
    localStorage.setItem('pe_format', $('#export-format').value);
    localStorage.setItem('pe_quality', $('#export-quality').value);
    $('#settings-modal').classList.add('hidden');
  });
  $('#settings-modal').addEventListener('click', e => {
    if (e.target === $('#settings-modal')) $('#settings-close').click();
  });

  initGrid();
  initSidebarResizer();
}

// ---------------- 삼분할 격자 ----------------
function initGrid() {
  const btn = $('#btn-grid'), overlay = $('#grid-overlay');
  const setGrid = on => {
    // 자르기 모드에는 자체 격자가 있으므로 일반 편집에서만 표시.
    // 사진이 없으면 빈 화면에 선만 뜨므로 감춘다.
    overlay.classList.toggle('hidden', !on || cropUI.active || !state.original);
    btn.classList.toggle('active-toggle', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  let gridOn = localStorage.getItem('pe_grid') === '1';
  setGrid(gridOn);
  btn.addEventListener('click', () => {
    gridOn = !gridOn;
    localStorage.setItem('pe_grid', gridOn ? '1' : '0');
    setGrid(gridOn);
  });
  // 자르기 진입/이탈 시 격자 가림 상태 갱신
  gridSync = () => setGrid(gridOn);
}
let gridSync = () => {};

// ---------------- 사이드바 폭 조절 ----------------
function initSidebarResizer() {
  const handle = $('#sidebar-resizer'), sidebar = $('#sidebar');
  const MIN = 240, MAX = 460;
  const saved = parseInt(localStorage.getItem('pe_sidebar_w') || '', 10);
  if (saved >= MIN && saved <= MAX) sidebar.style.width = saved + 'px';
  let drag = null;
  handle.addEventListener('pointerdown', e => {
    drag = { sx: e.clientX, w: sidebar.getBoundingClientRect().width };
    handle.classList.add('dragging');
    document.body.classList.add('resizing-sidebar');
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    // 오른쪽 사이드바이므로 왼쪽으로 끌수록(음의 dx) 넓어짐
    const w = Math.min(MAX, Math.max(MIN, drag.w - (e.clientX - drag.sx)));
    sidebar.style.width = w + 'px';
  });
  handle.addEventListener('pointerup', e => {
    if (!drag) return;
    drag = null;
    handle.classList.remove('dragging');
    document.body.classList.remove('resizing-sidebar');
    handle.releasePointerCapture(e.pointerId);
    localStorage.setItem('pe_sidebar_w', String(Math.round(sidebar.getBoundingClientRect().width)));
    if (cropUI.active) { // 폭이 바뀌면 크롭 좌표계 재설정
      exitCrop(); enterCrop();
    }
  });
}

init();

// 디버그/테스트용 노출
window.__app = { state, loadImage, setRefImage, generateCandidates, requestRender };
