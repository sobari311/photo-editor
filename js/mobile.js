// 모바일 셸 컨트롤러 — 하단 시트 / 탭바 / 더보기 메뉴.
//
// 원칙: 편집 로직에는 손대지 않는다. 여기서 하는 일은 기존 요소를 "어디에 어떤
// 상태로 보여줄지"뿐이고, 실제 동작은 전부 app.js가 이미 붙여둔 이벤트가 처리한다.
// 상단바에서 숨긴 버튼도 DOM에는 남아 있으므로 .click()으로 그대로 호출한다.

const $ = sel => document.querySelector(sel);

// mobile.css의 적용 조건과 반드시 같아야 한다
const MOBILE_MQ = '(max-width: 767px), (max-height: 520px) and (orientation: landscape)';
const mq = window.matchMedia(MOBILE_MQ);

const body = document.body;
const sidebar = $('#sidebar');
const tabbar = $('#mobile-tabs');
const menu = $('#more-menu');
const btnMore = $('#btn-more');
const dropHint = $('#drop-hint');
const refPanel = $('#reference-panel');

const groups = [...document.querySelectorAll('#sidebar .sb-group[data-tab]')];
const tabs = [...tabbar.querySelectorAll('.mtab')];
const chipbar = $('#param-chips');

// 히스토그램·곡선은 위젯이 커서 컴팩트 시트로 줄일 수 없다.
// 프리셋은 목록이 짧아 내용만큼만 차지하게 둔다(손잡이로 넓힐 수 있음).
const WIDGET_TABS = new Set(['levels', 'curves']);

let activeTab = null;
let lastEditTab = null; // 매칭을 닫았을 때 돌아갈 편집 탭
let openedOnce = false;

// 미리보기 캔버스 크기가 바뀌면 틸트 초점 오버레이 좌표를 다시 그려야 한다
function rerender() {
  window.__app?.requestRender?.();
}

// ---------------- 상단바 실제 높이 ----------------
// 버튼 크기가 기기(터치 여부)마다 달라 CSS 상수로는 맞출 수 없다
const topbar = $('#topbar');
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--topbar-h', topbar.offsetHeight + 'px');
}).observe(topbar);

// ---------------- 하단 시트 ----------------
// 컴팩트 시트는 내용에 따라 높이가 달라지므로, 실제 높이를 재서 CSS에 돌려준다.
// 이 값이 사진 영역의 자리(body 패딩)와 캔버스 최대 높이를 결정한다.
// offsetHeight 읽기가 레이아웃을 강제하므로 클래스 변경 직후에 불러도 값이 정확하다.
function measureSheet() {
  const h = body.classList.contains('sheet-open') ? sidebar.offsetHeight : 0;
  document.documentElement.style.setProperty('--sheet-real-h', h + 'px');
}

// ResizeObserver는 프레임이 그려질 때만 발화하므로(백그라운드 탭 등에서는 안 옴)
// 이것만 믿지 않고 상태를 바꾸는 쪽에서도 직접 measureSheet를 부른다.
new ResizeObserver(() => { measureSheet(); rerender(); }).observe(sidebar);

function setSheet(open, expanded = false) {
  body.classList.toggle('sheet-open', open);
  body.classList.toggle('sheet-expanded', open && expanded);
  if (open) openedOnce = true;
  measureSheet();
  rerender();
  setTimeout(() => { measureSheet(); rerender(); }, 260);
}

function closeSheet() { setSheet(false); }

// ---------------- 탭 ----------------
function isRefOpen() { return !refPanel.classList.contains('hidden'); }

function setRefOpen(open) {
  if (isRefOpen() !== open) $('#btn-reference').click();
}

function syncTabs() {
  tabs.forEach(t => {
    const on = t.dataset.tab === 'match'
      ? isRefOpen()
      : (t.dataset.tab === activeTab && body.classList.contains('sheet-open'));
    t.classList.toggle('active', on);
  });
}

// ---------------- 항목 칩 (컴팩트 시트) ----------------
let activeParam = null;

function rowFor(key) { return $(`#sidebar .slider-row[data-key="${key}"]`); }

// 슬라이더 값이 바뀌면(드래그·실행취소·프리셋·매칭 후보 적용) 칩에도 반영한다
function syncChips() {
  chipbar.querySelectorAll('.chip').forEach(chip => {
    const row = rowFor(chip.dataset.key);
    if (!row) return;
    const valEl = row.querySelector('.val');
    chip.querySelector('.chip-val').textContent = valEl.textContent;
    chip.classList.toggle('nz', valEl.classList.contains('nz'));
    chip.classList.toggle('active', chip.dataset.key === activeParam);
    // 원형 틸트에서 각도처럼, 지금 의미 없는 항목은 고를 수 없게
    chip.disabled = row.classList.contains('disabled');
  });
}

function selectParam(key, scroll = true) {
  activeParam = key;
  document.querySelectorAll('#sidebar .slider-row[data-key]').forEach(r => {
    r.classList.toggle('param-active', r.dataset.key === key);
  });
  syncChips();
  if (scroll) {
    chipbar.querySelector('.chip.active')
      ?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }
}

function buildChips(tab) {
  chipbar.innerHTML = '';
  const group = groups.find(g => g.dataset.tab === tab);
  const rows = group ? [...group.querySelectorAll('.slider-row[data-key]')] : [];
  rows.forEach(row => {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.dataset.key = row.dataset.key;
    chip.innerHTML = `<span>${row.querySelector('label').textContent}</span>`
      + '<span class="chip-val"></span>';
    chip.addEventListener('click', () => selectParam(row.dataset.key));
    chipbar.appendChild(chip);
  });
  const usable = rows.filter(r => !r.classList.contains('disabled')).map(r => r.dataset.key);
  selectParam(usable.includes(activeParam) ? activeParam : usable[0], false);
}

// app.js가 값을 고쳐도 칩이 따라가도록 그룹 내부 변화를 관찰한다
{
  const mo = new MutationObserver(syncChips);
  groups.forEach(g => mo.observe(g, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['class'],
  }));
}

// 매칭을 닫으면 직전에 보던 편집 탭으로 돌아간다
function closeMatch() {
  setRefOpen(false);
  if (lastEditTab) selectTab(lastEditTab);
  else syncTabs();
}

function selectTab(tab) {
  if (tab === 'match') {
    if (isRefOpen()) closeMatch();
    else { closeSheet(); setRefOpen(true); syncTabs(); }
    return;
  }
  setRefOpen(false);
  // 같은 탭을 다시 누르면 시트를 접는다
  if (tab === activeTab && body.classList.contains('sheet-open')) {
    closeSheet();
    syncTabs();
    return;
  }
  activeTab = tab;
  lastEditTab = tab;
  groups.forEach(g => {
    const on = g.dataset.tab === tab;
    g.classList.toggle('tab-active', on);
    if (on) g.open = true; // 접힌 그룹을 골랐을 때 내용이 보이도록
  });
  // 슬라이더 그룹은 컴팩트(하나씩), 위젯 그룹은 처음부터 넓게
  const widget = WIDGET_TABS.has(tab);
  if (widget) chipbar.innerHTML = '';
  else buildChips(tab);
  setSheet(true, widget);
  measureSheet(); // 칩·슬라이더가 바뀌어 높이가 달라졌을 수 있다
  syncTabs();
}

tabs.forEach(t => t.addEventListener('click', () => selectTab(t.dataset.tab)));

// 시트 손잡이 — 위로 끌면 그룹 전체 펼치기, 아래로 끌면 컴팩트로/닫기.
// 위젯 그룹(레벨·곡선·프리셋)은 줄일 수 없으므로 아래로 끌면 바로 닫힌다.
{
  const handle = $('#sheet-handle');
  let drag = null;
  const expandable = () => !WIDGET_TABS.has(activeTab);

  handle.addEventListener('pointerdown', e => {
    drag = { y: e.clientY, moved: false };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 8) drag.moved = true;
    const expanded = body.classList.contains('sheet-expanded');
    if (dy < -40 && !expanded && expandable()) { setSheet(true, true); drag.y = e.clientY; }
    else if (dy > 40) {
      if (expanded && expandable()) { setSheet(true, false); drag.y = e.clientY; }
      else { closeSheet(); syncTabs(); drag = null; }
    }
  });
  handle.addEventListener('pointerup', () => {
    if (drag && !drag.moved) {
      if (expandable()) setSheet(true, !body.classList.contains('sheet-expanded'));
      else { closeSheet(); syncTabs(); }
    }
    drag = null;
  });
}

// 패널 안의 ✕로 닫을 때도 탭 클릭과 같게 동작시킨다
$('#ref-panel-close').addEventListener('click', closeMatch);

// 후보를 고르면 패널을 걷고 메인 사진으로 돌아온다.
// 전체화면 패널에 가려 "적용됐는지" 확인할 방법이 없기 때문. 값 적용 자체는
// app.js의 후보 클릭 핸들러가 이미 했고, 이 리스너는 그 뒤에 버블로 들어온다.
$('#candidates').addEventListener('click', e => {
  if (!mq.matches || !e.target.closest('.candidate')) return;
  setRefOpen(false);
  closeSheet();   // 결과를 크게 보도록 시트도 접는다
  syncTabs();
});

// ---------------- 더보기 메뉴 ----------------
function closeMenu() {
  menu.classList.add('hidden');
  btnMore.setAttribute('aria-expanded', 'false');
}

function openMenu() {
  // 항목의 활성/비활성 상태를 원본 버튼에서 그대로 가져온다
  menu.querySelectorAll('.more-item[data-proxy]').forEach(item => {
    const target = $(item.dataset.proxy);
    if (!target) return;
    item.disabled = target.disabled;
    item.classList.toggle('on', target.classList.contains('active-toggle'));
  });
  menu.classList.remove('hidden');
  btnMore.setAttribute('aria-expanded', 'true');
}

btnMore.addEventListener('click', e => {
  e.stopPropagation();
  menu.classList.contains('hidden') ? openMenu() : closeMenu();
});

menu.querySelectorAll('.more-item[data-proxy]').forEach(item => {
  item.addEventListener('click', () => {
    $(item.dataset.proxy)?.click();
    closeMenu();
  });
});

document.addEventListener('click', e => {
  if (menu.classList.contains('hidden')) return;
  if (!menu.contains(e.target) && !btnMore.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeMenu();
});

// ---------------- 안내 영역 전체를 파일 선택 버튼으로 ----------------
// 모바일에는 드래그&드롭도 Ctrl+V도 없으므로 탭으로 열 수 있어야 한다.
// 실제 파일 선택은 app.js가 붙여둔 버튼에 위임한다.
// 가운데 '사진 선택' 버튼 + 안내 영역 아무 데나
$('#btn-open-center').addEventListener('click', e => {
  e.stopPropagation();
  $('#btn-open').click();
});
dropHint.addEventListener('click', () => {
  if (mq.matches) $('#btn-open').click();
});
$('#ref-dropzone').addEventListener('click', e => {
  if (!mq.matches) return;
  // 이미 이미지가 있거나 제거 버튼을 누른 경우는 제외
  if (e.target.closest('#ref-clear') || window.__app?.state?.refImage) return;
  $('#ref-browse').click();
});

// ---------------- 이미지 로드 여부에 따른 활성화 ----------------
// app.js는 이미지가 열리면 #btn-save의 disabled를 푼다. 그것을 신호로 삼는다.
const btnSave = $('#btn-save');
function syncEnabled() {
  const ready = !btnSave.disabled;
  tabs.forEach(t => { t.disabled = !ready; });
  if (!ready) {
    closeSheet();
    activeTab = null;
    openedOnce = false;
  } else if (mq.matches && !openedOnce) {
    selectTab('light'); // 사진을 열면 '빛' 탭으로 시작
  }
  syncTabs();
}
new MutationObserver(syncEnabled).observe(btnSave, {
  attributes: true, attributeFilter: ['disabled'],
});

// ---------------- 모바일 진입/이탈 ----------------
function applyMode() {
  if (!mq.matches) {
    // 데스크톱 레이아웃에서는 시트/탭 상태가 의미 없으므로 되돌린다
    closeSheet();
    groups.forEach(g => g.classList.remove('tab-active'));
    activeTab = null;
    closeMenu();
  }
  syncEnabled();
  rerender();
}

mq.addEventListener('change', applyMode);
// 방향 전환·주소창 높이 변화로 캔버스 크기가 바뀌면 시트 높이와 오버레이를 다시 맞춘다
window.addEventListener('resize', () => { measureSheet(); rerender(); });

applyMode();
