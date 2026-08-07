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
function setSheet(open, expanded = false) {
  body.classList.toggle('sheet-open', open);
  body.classList.toggle('sheet-expanded', open && expanded);
  if (open) openedOnce = true;
  rerender();
  // 높이 전환이 끝난 뒤 최종 크기로 한 번 더
  setTimeout(rerender, 280);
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
  // 곡선·레벨은 위젯이 커서 시트를 넓게 연다
  setSheet(true, tab === 'curves' || tab === 'levels');
  syncTabs();
}

tabs.forEach(t => t.addEventListener('click', () => selectTab(t.dataset.tab)));

// 시트 손잡이: 끌어서 확장/축소, 탭하면 확장 토글
{
  const handle = $('#sheet-handle');
  let drag = null;
  handle.addEventListener('pointerdown', e => {
    drag = { y: e.clientY, moved: false };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 8) drag.moved = true;
    const expanded = body.classList.contains('sheet-expanded');
    if (dy < -40 && !expanded) { setSheet(true, true); drag.y = e.clientY; }
    else if (dy > 40) {
      if (expanded) { setSheet(true, false); drag.y = e.clientY; }
      else { closeSheet(); syncTabs(); drag = null; }
    }
  });
  handle.addEventListener('pointerup', () => {
    if (drag && !drag.moved) setSheet(true, !body.classList.contains('sheet-expanded'));
    drag = null;
  });
}

// 패널 안의 ✕로 닫을 때도 탭 클릭과 같게 동작시킨다
$('#ref-panel-close').addEventListener('click', closeMatch);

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
// 방향 전환·주소창 높이 변화로 캔버스 크기가 바뀌면 오버레이를 다시 맞춘다
window.addEventListener('resize', rerender);

applyMode();
