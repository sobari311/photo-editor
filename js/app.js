// 메인 앱: UI 연결, 상태/히스토리, 자르기·회전, 프리셋, 저장, 레퍼런스 매칭

import { Engine, DEFAULT_PARAMS } from './engine.js';
import { CurvesWidget, buildLUT, DEFAULT_CURVES, DEFAULT_LEVELS } from './curves.js';
import { algorithmMatch, downscale } from './match.js';
import { claudeMatch } from './api.js';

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
  });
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
};

const sliderInputs = {};

function buildSliders() {
  for (const [group, defs] of Object.entries(SLIDERS)) {
    const wrap = $('#sliders-' + group);
    for (const [key, label, min, max] of defs) {
      const initial = DEFAULT_PARAMS[key] ?? 0;
      const row = document.createElement('div');
      row.className = 'slider-row';
      row.dataset.key = key;
      row.innerHTML = `
        <label title="더블클릭으로 초기화">${label}</label>
        <input type="range" min="${min}" max="${max}" value="${initial}" step="1">
        <span class="val">${initial}</span>`;
      const input = row.querySelector('input');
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
      row.querySelector('label').addEventListener('dblclick', () => {
        input.value = initial;
        state.params[key] = initial;
        setVal(initial);
        requestRender();
        pushHistory();
      });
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
      <label>${label}</label>
      <input type="range" min="${min}" max="${max}" step="${step}">
      <span class="val"></span>`;
    const input = row.querySelector('input');
    const val = row.querySelector('.val');
    input.value = state.levels[key];
    val.textContent = state.levels[key];
    input.addEventListener('input', () => {
      state.levels[key] = Number(input.value);
      val.textContent = input.value;
      requestRender();
    });
    input.addEventListener('change', pushHistory);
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
  for (const id of ['#btn-save', '#btn-compare', '#btn-crop', '#btn-reset', '#btn-reference']) {
    $(id).disabled = false;
  }
  rebuildPreviewSource();
  syncUIFromState();
  requestRender();
  pushHistory();
  updateGenerateButton();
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
};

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
  // 하단 툴바 공간 확보(cropping) 후의 크기를 기준으로 좌표 계산
  $('#preview-area').classList.add('cropping');
  const wrap = $('#canvas-wrap');
  cropUI.srcW = wrap.clientWidth;
  cropUI.srcH = wrap.clientHeight;
  cropUI.t = { s: 1, tx: 0, ty: 0 };
  applyViewTransform();
  $('#crop-overlay').classList.remove('hidden');
  $('#crop-toolbar').classList.remove('hidden');
  $('#btn-crop').classList.add('active-toggle');
  resetCropBox();
}

function exitCrop() {
  cropUI.active = false;
  clearViewTransform();
  $('#preview-area').classList.remove('cropping');
  $('#crop-overlay').classList.add('hidden');
  $('#crop-toolbar').classList.add('hidden');
  $('#btn-crop').classList.remove('active-toggle');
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

  $('#btn-crop-apply').addEventListener('click', () => {
    const { rect, srcW, srcH } = cropUI;
    const clamp01 = v => Math.min(1, Math.max(0, v));
    const rectN = {
      x: clamp01(rect.x / srcW), y: clamp01(rect.y / srcH),
      w: clamp01(rect.w / srcW), h: clamp01(rect.h / srcH),
    };
    // 전체 선택이면 자를 필요 없음
    if (rect.w < srcW - 1 || rect.h < srcH - 1) {
      state.ops.push({ type: 'crop', rect: rectN });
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

function renderCandidates(candidates) {
  const wrap = $('#candidates');
  wrap.innerHTML = '';
  const thumbEngine = new Engine();
  const thumbSource = downscale(previewSource, 420);
  thumbEngine.setImage(thumbSource);
  thumbEngine.setLUT(buildLUT(state.curves, state.levels));

  candidates.forEach((cand, i) => {
    thumbEngine.setParams({ ...DEFAULT_PARAMS, ...cand.params });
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
      state.params = { ...DEFAULT_PARAMS, ...cand.params };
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
  $('#tilt-reset').addEventListener('click', () => {
    for (const k of ['tiltAmount', 'tiltPos', 'tiltWidth', 'tiltFeather', 'tiltAngle', 'tiltShape']) {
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
}

init();

// 디버그/테스트용 노출
window.__app = { state, loadImage, setRefImage, generateCandidates, requestRender };
