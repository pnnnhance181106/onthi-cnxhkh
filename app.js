(function () {
  'use strict';

  /* =====================================================================
     1. API CLIENT, SYNC STATUS & WEBSOCKET (FastAPI + SQLite)
  ===================================================================== */
  const CLIENT_ID = 'c_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
  let pendingRequests = 0;
  let syncSocket = null;
  let syncReconnectAttempts = 0;
  let syncReconnectTimer = null;

  function setDbStatus(status, text) {
    const pill = document.getElementById('db-status-pill');
    const lbl = document.getElementById('db-status-text');
    if (!pill || !lbl) return;
    pill.classList.remove('syncing', 'error');
    if (status === 'syncing') pill.classList.add('syncing');
    else if (status === 'error') pill.classList.add('error');
    lbl.textContent = text;
  }

  function refreshDbStatusIdle() {
    if (pendingRequests > 0) return;
    const n = state.connectedClients || 1;
    setDbStatus('ok', 'IndexedDB · Offline');
    const infoEl = document.getElementById('lan-clients-info');
    if (infoEl) {
      infoEl.textContent = n > 1
        ? ('Đang kết nối ' + n + ' thiết bị · Tự động đồng bộ')
        : 'Đang kết nối 1 thiết bị · Sẵn sàng quét QR';
    }
  }

  function showConnectionBanner(message) {
    const banner = document.getElementById('storage-banner');
    const msgEl = document.getElementById('storage-banner-msg');
    if (msgEl && message) msgEl.textContent = message;
    if (banner) banner.classList.remove('hidden');
  }

  function hideConnectionBanner() {
    const banner = document.getElementById('storage-banner');
    if (banner) banner.classList.add('hidden');
  }

  async function apiFetch(url, options) {
    pendingRequests++;
    setDbStatus('syncing', 'IndexedDB · Đang lưu...');
    const opts = Object.assign({}, options || {});
    try {
      const data = await window.LocalDB.request(url, opts);
      pendingRequests = Math.max(0, pendingRequests - 1);
      refreshDbStatusIdle();
      hideConnectionBanner();
      return data;
    } catch (err) {
      pendingRequests = Math.max(0, pendingRequests - 1);
      setDbStatus('error', 'IndexedDB · Lỗi lưu');
      showConnectionBanner('Lỗi lưu trữ cục bộ IndexedDB: ' + err.message);
      throw err;
    }
  }

  function connectSyncSocket() { return; /* PWA offline mode */
    if (!window.WebSocket) return;
    if (syncReconnectTimer) { clearTimeout(syncReconnectTimer); syncReconnectTimer = null; }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = proto + '//' + window.location.host + '/ws/sync?client_id=' + encodeURIComponent(CLIENT_ID);
    try {
      syncSocket = new WebSocket(wsUrl);
    } catch (_) {
      return;
    }
    syncSocket.onopen = () => {
      syncReconnectAttempts = 0;
    };
    syncSocket.onmessage = async (ev) => {
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg) return;
      if (typeof msg.clients === 'number' && msg.clients >= 1) {
        state.connectedClients = msg.clients;
        refreshDbStatusIdle();
      }
      if (msg.type === 'state_updated') {
        try {
          const fresh = await apiFetch('/api/state');
          applyServerState(fresh);
          if (state.mode === 'history') {
            loadAndRenderHistory();
          } else if (state.mode === 'wrong') {
            syncWrongSession(false);
            renderWrong();
          } else if (state.mode === 'practice') {
            syncPracticeSession({ resetOrder: false, forceFreshOptions: false });
            renderPractice();
          } else if (state.mode === 'exam' && state.examScreen === 'lobby') {
            renderExam();
          } else if (state.mode === 'exam' && state.examScreen === 'running') {
            updateGlobalBadges();
          }
          showToast('Đã đồng bộ cập nhật mới từ thiết bị khác!');
        } catch (_) {
          // ignore transient sync error
        }
      }
    };
    syncSocket.onclose = () => {
      syncSocket = null;
      syncReconnectAttempts = Math.min(syncReconnectAttempts + 1, 6);
      const delay = Math.min(15000, 1000 * Math.pow(1.6, syncReconnectAttempts));
      syncReconnectTimer = setTimeout(connectSyncSocket, delay);
    };
    syncSocket.onerror = () => {
      try { syncSocket && syncSocket.close(); } catch (_) {}
    };
  }

  /* =====================================================================
     2. DATA & UTILITIES
  ===================================================================== */
  let THEORY = { meta: {}, chapters: [] };
  let QUESTIONS = [];
  let TONGON_QUESTIONS = [];
  let CRAM_1H = { meta: {}, chapters: [] };
  let CRAM_SEC_BY_ID = Object.create(null);
  let SECTION_QUIZZES = { meta: {}, sections: {}, extra_questions: [] };
  let EXTRA_QUESTIONS = [];
  let SEC_META_BY_ID = Object.create(null);
  let Q_BY_ID = Object.create(null);
  let FIXED_SETS = [];

  const LETTERS = ['A', 'B', 'C', 'D'];
  const OPT_KEY_HINTS = ['1 · Q', '2 · W', '3 · E', '4 · R'];
  const OPT_KEY_TITLES = [
    'Phím tắt: A / 1 / Q',
    'Phím tắt: B / 2 / W',
    'Phím tắt: C / 3 / E',
    'Phím tắt: D / 4 / R'
  ];

  const CHAPTER_SHORT = {
    1: 'Chương 1: Nhập môn CNXHKH',
    2: 'Chương 2: Sứ mệnh lịch sử GCCN',
    3: 'Chương 3: CNXH & Thời kỳ quá độ',
    4: 'Chương 4: Dân chủ & Nhà nước XHCN',
    5: 'Chương 5: Cơ cấu XH - GC & Liên minh',
    6: 'Chương 6: Dân tộc & Tôn giáo',
    7: 'Chương 7: Vấn đề Gia đình'
  };

  function shortcutHintHtml() {
    return '<span class="shortcut-bar">' +
      'Phím tắt: <kbd>A</kbd><kbd>B</kbd><kbd>C</kbd><kbd>D</kbd> · ' +
      '<kbd>1</kbd>–<kbd>4</kbd> · ' +
      '<kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> chọn · ' +
      '<kbd>Space</kbd> / <kbd>←</kbd><kbd>→</kbd> chuyển câu · <kbd>F</kbd> đánh dấu' +
    '</span>' +
    '<span class="mobile-swipe-hint">⇄ Vuốt trái/phải để chuyển câu</span>';
  }

  function drawerHeadHtml(title) {
    return '<div class="drawer-head">' +
      '<div class="drawer-handle" aria-hidden="true"></div>' +
      '<div class="drawer-head-row">' +
        '<span class="drawer-title">' + esc(title) + '</span>' +
        '<button class="drawer-close-btn" type="button" data-close-drawer aria-label="Đóng bảng câu">&times;</button>' +
      '</div>' +
    '</div>';
  }

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripDiacritics(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
  }

  function highlightMatch(text, query) {
    const safe = esc(text);
    const q = (query || '').trim();
    if (!q) return safe;
    const tokens = q.split(/\s+/).filter(t => t.length >= 2);
    if (!tokens.length) return safe;
    const escapedTokens = tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    try {
      const re = new RegExp('(' + escapedTokens.join('|') + ')', 'gi');
      return safe.replace(re, '<mark class="hl">$1</mark>');
    } catch (_) {
      return safe;
    }
  }

  function formatIsoVi(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    return d.toLocaleString('vi-VN');
  }

  function fisherYates(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  /* Smart Option Shuffling honoring pin_last: true */
  function shuffleOptions(options) {
    const movable = [];
    const pinned = [];
    for (let i = 0; i < options.length; i++) {
      const copy = { text: options[i].text, pin_last: !!options[i].pin_last, is_correct: !!options[i].is_correct };
      if (copy.pin_last) pinned.push(copy);
      else movable.push(copy);
    }
    return fisherYates(movable).concat(pinned);
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededShuffle(arr, seed) {
    const rnd = mulberry32(seed);
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function buildFixedSets() {
    const SET_SIZE = 40;
    const byCh = {};
    for (let c = 1; c <= 7; c++) byCh[c] = [];
    QUESTIONS.forEach(q => {
      if (!byCh[q.chapter]) byCh[q.chapter] = [];
      byCh[q.chapter].push(q.id);
    });
    for (let c = 1; c <= 7; c++) {
      byCh[c] = seededShuffle(byCh[c], 202601 + c * 97);
    }
    const interleaved = [];
    let added = true;
    while (added) {
      added = false;
      for (let c = 1; c <= 7; c++) {
        if (byCh[c].length > 0) {
          interleaved.push(byCh[c].shift());
          added = true;
        }
      }
    }
    const sets = [];
    const fullCount = Math.floor(interleaved.length / SET_SIZE);
    for (let s = 0; s < fullCount; s++) {
      sets.push({
        index: s + 1,
        title: 'Đề cố định số ' + (s + 1),
        questionIds: interleaved.slice(s * SET_SIZE, (s + 1) * SET_SIZE),
        isRemainder: false,
        padIds: []
      });
    }
    const remStart = fullCount * SET_SIZE;
    if (remStart < interleaved.length) {
      const remIds = interleaved.slice(remStart);
      const need = SET_SIZE - remIds.length;
      const remSet = new Set(remIds);
      const pool = QUESTIONS
        .filter(q => !remSet.has(q.id))
        .slice()
        .sort((a, b) => (a.frequency - b.frequency) || a.id.localeCompare(b.id));
      sets.push({
        index: sets.length + 1,
        title: 'Đề cố định số ' + (sets.length + 1),
        questionIds: remIds,
        isRemainder: true,
        padIds: pool.slice(0, need).map(q => q.id)
      });
    }
    return sets;
  }

  /* =====================================================================
     3. STATE, LOCAL MIRROR & DATABASE SYNC HELPERS
  ===================================================================== */
  const SESSION_STORAGE_KEY = 'cnxhkh_web_session_v1';
  const EXAM_DRAFT_STORAGE_KEY = 'cnxhkh_web_exam_draft_v1';

  let workspaceSaveTimer = null;
  let examDraftSaveTimer = null;
  let restoringTheoryScroll = false;
  let restoringCramScroll = false;
  let cramTimerInterval = null;
  let cramTimerPersistCounter = 0;

  const state = {
    mode: 'theory',
    wrongPractice: {},
    wrongExam: {},
    flags: {},
    practiceDone: {},
    fixedScores: {},
    examHistory: [],
    prefs: {
      theme: 'light',
      includeExamWrongs: false,
      theoryHighOnly: false,
      examTimerOn: true,
      padRemainderSet: false
    },

    // Mode 1 UI & reading position state
    theoryChapter: 1,
    theoryPrevChapter: 1,
    theoryQuery: '',
    theoryCollapsed: {},
    theoryQuizOpen: {},
    theoryQuizIdx: {},
    theoryQuizView: {},
    theoryQuizOptionCache: {},
    activeTheoryQuizSecId: '',
    theoryScrollY: 0,
    theoryLastSectionId: '',
    cornerStatsExpanded: false,
    theoryDone: {},
    highlights: [],
    hlPenOn: false,
    hlPenColor: 'yellow',
    hlPendingSelection: null,
    hlEditingId: null,

    // Mode 2 Practice session state (hydrated from SQLite practiceDone)
    practiceFilter: 'all',
    practiceShuffleOrder: false,
    practicePositions: {},
    practiceOptionCache: {},
    practiceList: [],
    practiceIdx: 0,

    // Mode 6 Tổng ôn 350 session state (separate from Mode 2)
    tongonDone: {},
    tongonFilter: 'all',
    tongonShuffleOrder: false,
    tongonPositions: {},
    tongonOptionCache: {},
    tongonList: [],
    tongonIdx: 0,
    tongonAuditOpen: false,

    // Mode 7 Tổng ôn 1h state (separate from Mode 1 & Mode 2)
    cramDone: {},
    cramChapter: 0,
    cramQuery: '',
    cramCollapsed: {},
    cramQuizOpen: {},
    cramQuizIdx: {},
    cramQuizView: {},
    cramQuizOptionCache: {},
    activeCramQuizSecId: '',
    cramScrollY: 0,
    cramLastSectionId: '',
    cramRemainSec: 3600,
    cramTimerRunning: false,

    // Mode 3 Wrong session state
    wrongFilterCh: 'all',
    wrongPositions: {},
    wrongList: [],
    wrongIdx: 0,

    // Mode 4 Exam state
    examScreen: 'lobby',
    randomCount: 40,
    randomChapters: [1, 2, 3, 4, 5, 6, 7],
    activeExam: null,
    timerInterval: null,
    timerPersistCounter: 0,

    // Mode 5 History state
    historyData: null,
    historyAttemptFilter: 'all',
    historyLoading: false,

    // Real-time LAN & Mobile UI state
    connectedClients: 1,
    navDrawerOpen: false,
    lanInfo: null,
    selectedLanUrl: ''
  };

  function readLocalJson(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function writeLocalJson(key, value) {
    try {
      if (value === null || value === undefined) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function buildWorkspaceSnapshot() {
    return {
      mode: state.mode,
      theoryChapter: state.theoryChapter,
      theoryPrevChapter: state.theoryPrevChapter,
      theoryQuery: state.theoryQuery,
      theoryCollapsed: state.theoryCollapsed || {},
      theoryQuizOpen: state.theoryQuizOpen || {},
      theoryQuizIdx: state.theoryQuizIdx || {},
      theoryQuizView: state.theoryQuizView || {},
      theoryScrollY: Math.max(0, Math.round(state.theoryScrollY || 0)),
      theoryLastSectionId: state.theoryLastSectionId || '',
      practiceFilter: state.practiceFilter || 'all',
      practiceShuffleOrder: !!state.practiceShuffleOrder,
      practicePositions: state.practicePositions || {},
      wrongFilterCh: state.wrongFilterCh || 'all',
      wrongPositions: state.wrongPositions || {},
      tongonFilter: state.tongonFilter || 'all',
      tongonShuffleOrder: !!state.tongonShuffleOrder,
      tongonPositions: state.tongonPositions || {},
      cramChapter: typeof state.cramChapter === 'number' ? state.cramChapter : 0,
      cramQuery: state.cramQuery || '',
      cramCollapsed: state.cramCollapsed || {},
      cramQuizOpen: state.cramQuizOpen || {},
      cramQuizIdx: state.cramQuizIdx || {},
      cramQuizView: state.cramQuizView || {},
      cramScrollY: Math.max(0, Math.round(state.cramScrollY || 0)),
      cramLastSectionId: state.cramLastSectionId || '',
      cramRemainSec: Math.max(0, Math.round(Number.isFinite(state.cramRemainSec) ? state.cramRemainSec : 3600)),
      updatedAt: Date.now()
    };
  }

  function flushWorkspaceSession(useKeepalive) {
    if (workspaceSaveTimer) {
      clearTimeout(workspaceSaveTimer);
      workspaceSaveTimer = null;
    }
    const snap = buildWorkspaceSnapshot();
    writeLocalJson(SESSION_STORAGE_KEY, snap);
    try {
      window.LocalDB.request('/api/session/workspace', { method: 'PUT', body: snap }).catch(() => {});
    } catch (_) {}
  }

  function saveWorkspaceSession(immediate) {
    const snap = buildWorkspaceSnapshot();
    writeLocalJson(SESSION_STORAGE_KEY, snap);
    if (immediate) {
      flushWorkspaceSession(false);
      return;
    }
    if (workspaceSaveTimer) clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer = setTimeout(() => flushWorkspaceSession(false), 320);
  }

  function captureTheoryScrollPosition() {
    if (state.mode !== 'theory' || restoringTheoryScroll) return;
    state.theoryScrollY = Math.max(0, Math.round(window.scrollY || 0));
    const cards = document.querySelectorAll('#view-theory .sec-card');
    let bestId = state.theoryLastSectionId || '';
    let bestDist = Infinity;
    cards.forEach(card => {
      const rect = card.getBoundingClientRect();
      if (rect.bottom > 110) {
        const dist = Math.abs(rect.top - 120);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = card.dataset.secId || bestId;
        }
      }
    });
    state.theoryLastSectionId = bestId;
  }

  function restoreTheoryScrollPosition() {
    restoringTheoryScroll = true;
    const targetY = Math.max(0, Math.round(state.theoryScrollY || 0));
    const secId = state.theoryLastSectionId;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (targetY > 0) {
          window.scrollTo({ top: targetY, behavior: 'auto' });
        } else if (secId) {
          const el = document.querySelector('#view-theory [data-sec-id="' + secId + '"]');
          if (el) el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        setTimeout(() => { restoringTheoryScroll = false; }, 120);
      });
    });
  }

  function captureCramScrollPosition() {
    if (state.mode !== 'cram' || restoringCramScroll) return;
    state.cramScrollY = Math.max(0, Math.round(window.scrollY || 0));
    const cards = document.querySelectorAll('#view-cram .sec-card');
    let bestId = state.cramLastSectionId || '';
    let bestDist = Infinity;
    cards.forEach(card => {
      const rect = card.getBoundingClientRect();
      if (rect.bottom > 110) {
        const dist = Math.abs(rect.top - 120);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = card.dataset.secId || bestId;
        }
      }
    });
    state.cramLastSectionId = bestId;
  }

  function restoreCramScrollPosition() {
    restoringCramScroll = true;
    const targetY = Math.max(0, Math.round(state.cramScrollY || 0));
    const secId = state.cramLastSectionId;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (targetY > 0) {
          window.scrollTo({ top: targetY, behavior: 'auto' });
        } else if (secId) {
          const el = document.querySelector('#view-cram [data-sec-id="' + secId + '"]');
          if (el) el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        setTimeout(() => { restoringCramScroll = false; }, 120);
      });
    });
  }

  function buildExamDraftSnapshot() {
    if (state.examScreen !== 'running' || !state.activeExam) return null;
    const ex = state.activeExam;
    return {
      id: ex.id,
      title: ex.title,
      fixedIndex: ex.fixedIndex,
      isPadded: !!ex.isPadded,
      currentIdx: ex.currentIdx || 0,
      timerOn: !!ex.timerOn,
      totalSec: ex.totalSec,
      remainSec: ex.remainSec,
      startedAt: ex.startedAt,
      questions: ex.questions.map(it => ({
        id: it.id,
        options: it.options.map(o => ({ text: o.text, pin_last: !!o.pin_last, is_correct: !!o.is_correct })),
        pickedIdx: it.pickedIdx,
        isPad: !!it.isPad
      })),
      updatedAt: Date.now()
    };
  }

  function flushExamDraft(useKeepalive) {
    if (examDraftSaveTimer) {
      clearTimeout(examDraftSaveTimer);
      examDraftSaveTimer = null;
    }
    const draft = buildExamDraftSnapshot();
    if (!draft) return;
    writeLocalJson(EXAM_DRAFT_STORAGE_KEY, draft);
    try {
      window.LocalDB.request('/api/session/exam-draft', { method: 'PUT', body: draft }).catch(() => {});
    } catch (_) {}
  }

  function saveExamDraft(immediate) {
    const draft = buildExamDraftSnapshot();
    if (!draft) return;
    writeLocalJson(EXAM_DRAFT_STORAGE_KEY, draft);
    if (immediate) {
      flushExamDraft(false);
      return;
    }
    if (examDraftSaveTimer) clearTimeout(examDraftSaveTimer);
    examDraftSaveTimer = setTimeout(() => flushExamDraft(false), 350);
  }

  function clearExamDraft() {
    if (examDraftSaveTimer) {
      clearTimeout(examDraftSaveTimer);
      examDraftSaveTimer = null;
    }
    writeLocalJson(EXAM_DRAFT_STORAGE_KEY, null);
    try {
      window.LocalDB.request('/api/session/exam-draft', {
        method: 'DELETE'
      }).catch(() => {});
    } catch (_) {}
  }

  function saveCurrentPracticePosition() {
    if (state.practiceList.length > 0 && state.practiceList[state.practiceIdx]) {
      state.practicePositions[state.practiceFilter] = state.practiceList[state.practiceIdx].id;
    }
  }

  function saveCurrentWrongPosition() {
    if (state.wrongList.length > 0 && state.wrongList[state.wrongIdx]) {
      state.wrongPositions[state.wrongFilterCh] = state.wrongList[state.wrongIdx].id;
    }
  }

  function saveCurrentTongonPosition() {
    if (state.tongonList.length > 0 && state.tongonList[state.tongonIdx]) {
      state.tongonPositions[state.tongonFilter] = state.tongonList[state.tongonIdx].id;
    }
  }

  function applyWorkspaceSnapshot(ws) {
    if (!ws || typeof ws !== 'object') return;
    const validModes = ['theory', 'practice', 'wrong', 'exam', 'history', 'tongon', 'cram'];
    if (validModes.includes(ws.mode)) state.mode = ws.mode;
    if (typeof ws.theoryChapter === 'number' && ws.theoryChapter >= 0 && ws.theoryChapter <= 7) {
      state.theoryChapter = ws.theoryChapter;
    }
    if (typeof ws.theoryPrevChapter === 'number' && ws.theoryPrevChapter >= 1 && ws.theoryPrevChapter <= 7) {
      state.theoryPrevChapter = ws.theoryPrevChapter;
    }
    if (typeof ws.theoryQuery === 'string') state.theoryQuery = ws.theoryQuery;
    if (ws.theoryCollapsed && typeof ws.theoryCollapsed === 'object') state.theoryCollapsed = Object.assign({}, ws.theoryCollapsed);
    if (ws.theoryQuizOpen && typeof ws.theoryQuizOpen === 'object') state.theoryQuizOpen = Object.assign({}, ws.theoryQuizOpen);
    if (ws.theoryQuizIdx && typeof ws.theoryQuizIdx === 'object') state.theoryQuizIdx = Object.assign({}, ws.theoryQuizIdx);
    if (ws.theoryQuizView && typeof ws.theoryQuizView === 'object') state.theoryQuizView = Object.assign({}, ws.theoryQuizView);
    if (typeof ws.theoryScrollY === 'number') state.theoryScrollY = Math.max(0, ws.theoryScrollY);
    if (typeof ws.theoryLastSectionId === 'string') state.theoryLastSectionId = ws.theoryLastSectionId;
    if (typeof ws.practiceFilter === 'string' && ws.practiceFilter) state.practiceFilter = ws.practiceFilter;
    if (typeof ws.practiceShuffleOrder === 'boolean') state.practiceShuffleOrder = ws.practiceShuffleOrder;
    if (ws.practicePositions && typeof ws.practicePositions === 'object') state.practicePositions = Object.assign({}, ws.practicePositions);
    if (typeof ws.wrongFilterCh === 'string' && ws.wrongFilterCh) state.wrongFilterCh = ws.wrongFilterCh;
    if (ws.wrongPositions && typeof ws.wrongPositions === 'object') state.wrongPositions = Object.assign({}, ws.wrongPositions);
    if (typeof ws.tongonFilter === 'string' && ws.tongonFilter) state.tongonFilter = ws.tongonFilter;
    if (typeof ws.tongonShuffleOrder === 'boolean') state.tongonShuffleOrder = ws.tongonShuffleOrder;
    if (ws.tongonPositions && typeof ws.tongonPositions === 'object') state.tongonPositions = Object.assign({}, ws.tongonPositions);
    if (typeof ws.cramChapter === 'number' && ws.cramChapter >= 0 && ws.cramChapter <= 7) state.cramChapter = ws.cramChapter;
    if (typeof ws.cramQuery === 'string') state.cramQuery = ws.cramQuery;
    if (ws.cramCollapsed && typeof ws.cramCollapsed === 'object') state.cramCollapsed = Object.assign({}, ws.cramCollapsed);
    if (ws.cramQuizOpen && typeof ws.cramQuizOpen === 'object') state.cramQuizOpen = Object.assign({}, ws.cramQuizOpen);
    if (ws.cramQuizIdx && typeof ws.cramQuizIdx === 'object') state.cramQuizIdx = Object.assign({}, ws.cramQuizIdx);
    if (ws.cramQuizView && typeof ws.cramQuizView === 'object') state.cramQuizView = Object.assign({}, ws.cramQuizView);
    if (typeof ws.cramScrollY === 'number') state.cramScrollY = Math.max(0, ws.cramScrollY);
    if (typeof ws.cramLastSectionId === 'string') state.cramLastSectionId = ws.cramLastSectionId;
    if (typeof ws.cramRemainSec === 'number' && Number.isFinite(ws.cramRemainSec)) {
      state.cramRemainSec = Math.max(0, Math.min(3600, Math.round(ws.cramRemainSec)));
    }
  }

  function restoreExamDraft(draft) {
    if (!draft || !Array.isArray(draft.questions) || draft.questions.length === 0) return false;
    const validQuestions = draft.questions.filter(it => it && Q_BY_ID[it.id] && Array.isArray(it.options) && it.options.length > 0);
    if (validQuestions.length === 0) return false;
    state.activeExam = {
      id: draft.id || ('EX_' + Date.now()),
      title: draft.title || 'Đề thi đang làm dở',
      fixedIndex: draft.fixedIndex !== undefined ? draft.fixedIndex : null,
      isPadded: !!draft.isPadded,
      questions: validQuestions.map(it => ({
        id: it.id,
        options: it.options.map(o => ({ text: o.text, pin_last: !!o.pin_last, is_correct: !!o.is_correct })),
        pickedIdx: (it.pickedIdx === null || it.pickedIdx === undefined) ? null : Number(it.pickedIdx),
        isPad: !!it.isPad
      })),
      currentIdx: Math.min(Math.max(0, Number(draft.currentIdx) || 0), validQuestions.length - 1),
      timerOn: !!draft.timerOn,
      totalSec: Math.max(60, Number(draft.totalSec) || validQuestions.length * 60),
      remainSec: Math.max(1, Number(draft.remainSec) || validQuestions.length * 60),
      startedAt: Number(draft.startedAt) || Date.now(),
      finishedAt: null,
      elapsedSec: 0,
      reviewFilter: 'all',
      fromHistory: false
    };
    state.examScreen = 'running';
    return true;
  }

  function getActiveNavPanel() {
    if (state.mode === 'practice') return document.querySelector('#view-practice .nav-panel');
    if (state.mode === 'tongon') return document.querySelector('#view-tongon .nav-panel');
    if (state.mode === 'wrong') return document.querySelector('#view-wrong .nav-panel');
    if (state.mode === 'exam' && state.examScreen === 'running') return document.querySelector('#view-exam .nav-panel');
    return null;
  }

  function openNavDrawer() {
    const panel = getActiveNavPanel();
    const backdrop = document.getElementById('nav-drawer-backdrop');
    if (!panel || !backdrop) return;
    state.navDrawerOpen = true;
    panel.classList.add('drawer-open');
    backdrop.classList.remove('hidden');
  }

  function closeNavDrawer() {
    state.navDrawerOpen = false;
    document.querySelectorAll('.nav-panel.drawer-open').forEach(p => p.classList.remove('drawer-open'));
    const backdrop = document.getElementById('nav-drawer-backdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function bindDrawerCloseButtons(container) {
    container.querySelectorAll('[data-close-drawer]').forEach(btn => {
      btn.addEventListener('click', closeNavDrawer);
    });
  }

  function getActiveQuizNavInfo() {
    if (state.mode === 'practice' && state.practiceList.length > 0) {
      const idx = Math.min(state.practiceIdx, state.practiceList.length - 1);
      const item = state.practiceList[idx];
      return { mode: 'practice', idx, total: state.practiceList.length, id: item.id, isFlagged: !!state.flags[item.id] };
    }
    if (state.mode === 'tongon' && state.tongonList.length > 0) {
      const idx = Math.min(state.tongonIdx, state.tongonList.length - 1);
      const item = state.tongonList[idx];
      return { mode: 'tongon', idx, total: state.tongonList.length, id: item.id, isFlagged: !!state.flags[item.id] };
    }
    if (state.mode === 'wrong' && state.wrongList.length > 0) {
      const idx = Math.min(state.wrongIdx, state.wrongList.length - 1);
      const item = state.wrongList[idx];
      return { mode: 'wrong', idx, total: state.wrongList.length, id: item.id, isFlagged: !!state.flags[item.id] };
    }
    if (state.mode === 'exam' && state.examScreen === 'running' && state.activeExam) {
      const ex = state.activeExam;
      const idx = ex.currentIdx;
      const item = ex.questions[idx];
      return { mode: 'exam', idx, total: ex.questions.length, id: item.id, isFlagged: !!state.flags[item.id] };
    }
    return null;
  }

  function goRelativeQuestion(delta) {
    const info = getActiveQuizNavInfo();
    if (!info) return false;
    const nextIdx = info.idx + delta;
    if (nextIdx < 0 || nextIdx >= info.total) return false;
    if (info.mode === 'practice') {
      state.practiceIdx = nextIdx;
      saveCurrentPracticePosition();
      saveWorkspaceSession(false);
      renderPractice();
    } else if (info.mode === 'tongon') {
      state.tongonIdx = nextIdx;
      saveCurrentTongonPosition();
      saveWorkspaceSession(false);
      renderTongon();
    } else if (info.mode === 'wrong') {
      state.wrongIdx = nextIdx;
      saveCurrentWrongPosition();
      saveWorkspaceSession(false);
      renderWrong();
    } else if (info.mode === 'exam') {
      state.activeExam.currentIdx = nextIdx;
      saveExamDraft(false);
      renderExam();
    }
    const card = document.querySelector('#view-' + info.mode + ' .q-card');
    if (card && card.getBoundingClientRect().top < 0) {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return true;
  }

  function updateMobileActionBar() {
    const bar = document.getElementById('mobile-action-bar');
    const main = document.querySelector('.app-main');
    if (!bar) return;
    const info = getActiveQuizNavInfo();
    if (!info) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      if (main) main.classList.remove('has-mobile-bar');
      closeNavDrawer();
      return;
    }
    if (main) main.classList.add('has-mobile-bar');
    bar.classList.remove('hidden');
    bar.innerHTML =
      '<button type="button" class="mab-btn" id="mab-prev"' + (info.idx === 0 ? ' disabled' : '') + '>' +
        '<svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"/></svg>' +
        '<span class="mab-label">Trước</span>' +
      '</button>' +
      '<button type="button" class="mab-btn' + (info.isFlagged ? ' mab-flagged' : '') + '" id="mab-flag">' +
        '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
        '<span class="mab-label">' + (info.isFlagged ? 'Đã gắn' : 'Đánh dấu') + '</span>' +
      '</button>' +
      '<button type="button" class="mab-btn" id="mab-drawer">' +
        '<svg class="ico ico-sm" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>' +
        '<span class="mab-label">Bảng ' + (info.idx + 1) + '/' + info.total + '</span>' +
      '</button>' +
      '<button type="button" class="mab-btn mab-primary" id="mab-next"' + (info.idx >= info.total - 1 ? ' disabled' : '') + '>' +
        '<svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>' +
        '<span class="mab-label">Tiếp</span>' +
      '</button>';

    document.getElementById('mab-prev').addEventListener('click', () => goRelativeQuestion(-1));
    document.getElementById('mab-next').addEventListener('click', () => goRelativeQuestion(1));
    document.getElementById('mab-flag').addEventListener('click', () => {
      toggleFlag(info.id);
      if (info.mode === 'practice') renderPractice();
      else if (info.mode === 'tongon') renderTongon();
      else if (info.mode === 'wrong') renderWrong();
      else if (info.mode === 'exam') renderExam();
    });
    document.getElementById('mab-drawer').addEventListener('click', () => {
      if (state.navDrawerOpen) closeNavDrawer();
      else openNavDrawer();
    });
  }

  function applyServerState(serverState) {
    if (!serverState || typeof serverState !== 'object') return;
    state.wrongPractice = serverState.wrongPractice || {};
    state.wrongExam = serverState.wrongExam || {};
    state.flags = serverState.flags || {};
    state.practiceDone = serverState.practiceDone || {};
    state.theoryDone = serverState.theoryDone || {};
    state.tongonDone = serverState.tongonDone || {};
    state.cramDone = serverState.cramDone || {};
    state.highlights = Array.isArray(serverState.highlights) ? serverState.highlights : [];
    state.fixedScores = serverState.fixedScores || {};
    state.examHistory = Array.isArray(serverState.examHistory) ? serverState.examHistory : [];
    state.prefs = Object.assign({
      theme: 'light',
      includeExamWrongs: false,
      theoryHighOnly: false,
      examTimerOn: true,
      padRemainderSet: false
    }, serverState.prefs || {});
    applyTheme();
    updateGlobalBadges();
  }

  function savePrefs() {
    apiFetch('/api/prefs', { method: 'PUT', body: state.prefs }).catch(() => {
      showToast('Không thể lưu cài đặt vào thiết bị.');
    });
  }

  function showToast(msg) {
    const wrap = document.getElementById('toast-wrap');
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = msg;
    wrap.appendChild(div);
    setTimeout(() => { if (div.parentNode) div.parentNode.removeChild(div); }, 3200);
  }

  let confirmCallback = null;
  function openConfirm(title, message, okLabel, onOk) {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    document.getElementById('btn-confirm-ok').textContent = okLabel || 'Xác nhận';
    confirmCallback = onOk;
    document.getElementById('confirm-modal').classList.remove('hidden');
  }
  function closeConfirm() {
    document.getElementById('confirm-modal').classList.add('hidden');
    confirmCallback = null;
  }

  function applyTheme() {
    const isDark = state.prefs.theme === 'dark';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    const lbl = document.getElementById('theme-label');
    const ico = document.getElementById('theme-icon');
    if (lbl) lbl.textContent = isDark ? 'Giao diện sáng' : 'Giao diện tối';
    if (ico) {
      ico.innerHTML = isDark
        ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    }
  }

  function getCombinedWrongMap() {
    const merged = Object.create(null);
    Object.keys(state.wrongPractice).forEach(id => {
      if (!Q_BY_ID[id]) return;
      const p = state.wrongPractice[id];
      merged[id] = { count: p.count || 1, practiceCount: p.count || 1, examCount: 0 };
    });
    if (state.prefs.includeExamWrongs) {
      Object.keys(state.wrongExam).forEach(id => {
        if (!Q_BY_ID[id]) return;
        const e = state.wrongExam[id];
        if (merged[id]) {
          merged[id].count += (e.count || 1);
          merged[id].examCount = (e.count || 1);
        } else {
          merged[id] = { count: e.count || 1, practiceCount: 0, examCount: e.count || 1 };
        }
      });
    }
    return merged;
  }

  function persistPracticeAnswer(mode, q, selectedText, correctText, isCorrect) {
    // Optimistic update for snappy UX
    const prev = state.practiceDone[q.id] || { correct: false, attempts: 0, correctCount: 0, wrongCount: 0 };
    state.practiceDone[q.id] = {
      correct: isCorrect,
      attempts: prev.attempts + 1,
      correctCount: prev.correctCount + (isCorrect ? 1 : 0),
      wrongCount: prev.wrongCount + (isCorrect ? 0 : 1),
      lastSelectedText: selectedText || '',
      lastAnsweredAt: new Date().toISOString()
    };
    updateGlobalBadges();
    if (!isCorrect) {
      if (!state.wrongPractice[q.id]) state.wrongPractice[q.id] = { count: 0, lastWrongAt: '' };
      state.wrongPractice[q.id].count += 1;
      state.wrongPractice[q.id].lastWrongAt = new Date().toISOString();
      updateGlobalBadges();
    }

    apiFetch('/api/practice/answer', {
      method: 'POST',
      body: {
        mode,
        questionId: q.id,
        selectedText: selectedText || '',
        correctText: correctText || '',
        isCorrect: !!isCorrect
      }
    }).then(res => {
      if (res && res.practiceDone) state.practiceDone[q.id] = res.practiceDone;
      if (res && res.wrongPractice) state.wrongPractice[q.id] = res.wrongPractice;
      updateGlobalBadges();
    }).catch(() => {
      showToast('Chưa lưu được lượt trả lời vào thiết bị.');
    });
  }

  function persistTheoryAnswer(secId, q, selectedText, correctText, isCorrect) {
    const key = secId + ':' + q.id;
    const prev = state.theoryDone[key] || { attempts: 0, correctCount: 0, wrongCount: 0 };
    state.theoryDone[key] = {
      sectionId: secId,
      questionId: q.id,
      correct: isCorrect,
      attempts: (prev.attempts || 0) + 1,
      correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
      wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
      lastSelectedText: selectedText || '',
      lastAnsweredAt: new Date().toISOString()
    };
    if (!isCorrect) {
      if (!state.wrongPractice[q.id]) state.wrongPractice[q.id] = { count: 0, lastWrongAt: '' };
      state.wrongPractice[q.id].count += 1;
      state.wrongPractice[q.id].lastWrongAt = new Date().toISOString();
    }
    updateGlobalBadges();

    apiFetch('/api/theory/answer', {
      method: 'POST',
      body: {
        sectionId: secId,
        questionId: q.id,
        selectedText: selectedText || '',
        correctText: correctText || '',
        isCorrect: !!isCorrect
      }
    }).then(res => {
      if (res && res.theoryDone) state.theoryDone[res.theoryKey || key] = res.theoryDone;
      if (res && res.wrongPractice) state.wrongPractice[q.id] = res.wrongPractice;
      updateGlobalBadges();
    }).catch(() => {
      showToast('Chưa lưu được lượt ôn tập lý thuyết vào thiết bị.');
    });
  }

  function persistTongonAnswer(q, selectedText, correctText, isCorrect) {
    const prev = state.tongonDone[q.id] || { correct: false, attempts: 0, correctCount: 0, wrongCount: 0 };
    state.tongonDone[q.id] = {
      correct: isCorrect,
      attempts: (prev.attempts || 0) + 1,
      correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
      wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
      lastSelectedText: selectedText || '',
      lastAnsweredAt: new Date().toISOString()
    };
    if (!isCorrect) {
      if (!state.wrongPractice[q.id]) state.wrongPractice[q.id] = { count: 0, lastWrongAt: '' };
      state.wrongPractice[q.id].count += 1;
      state.wrongPractice[q.id].lastWrongAt = new Date().toISOString();
    }
    updateGlobalBadges();

    apiFetch('/api/tongon/answer', {
      method: 'POST',
      body: {
        questionId: q.id,
        selectedText: selectedText || '',
        correctText: correctText || '',
        isCorrect: !!isCorrect
      }
    }).then(res => {
      if (res && res.tongonDone) state.tongonDone[q.id] = res.tongonDone;
      if (res && res.wrongPractice) state.wrongPractice[q.id] = res.wrongPractice;
      updateGlobalBadges();
    }).catch(() => {
      showToast('Chưa lưu được lượt Tổng ôn 350 vào thiết bị.');
    });
  }

  function persistCramAnswer(secId, q, selectedText, correctText, isCorrect) {
    const key = secId + ':' + q.id;
    const prev = state.cramDone[key] || { attempts: 0, correctCount: 0, wrongCount: 0 };
    state.cramDone[key] = {
      sectionId: secId,
      questionId: q.id,
      correct: isCorrect,
      attempts: (prev.attempts || 0) + 1,
      correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
      wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
      lastSelectedText: selectedText || '',
      lastAnsweredAt: new Date().toISOString()
    };
    if (!isCorrect) {
      if (!state.wrongPractice[q.id]) state.wrongPractice[q.id] = { count: 0, lastWrongAt: '' };
      state.wrongPractice[q.id].count += 1;
      state.wrongPractice[q.id].lastWrongAt = new Date().toISOString();
    }
    updateGlobalBadges();

    apiFetch('/api/cram/answer', {
      method: 'POST',
      body: {
        sectionId: secId,
        questionId: q.id,
        selectedText: selectedText || '',
        correctText: correctText || '',
        isCorrect: !!isCorrect
      }
    }).then(res => {
      if (res && res.cramDone) state.cramDone[res.cramKey || key] = res.cramDone;
      if (res && res.wrongPractice) state.wrongPractice[q.id] = res.wrongPractice;
      updateGlobalBadges();
    }).catch(() => {
      showToast('Chưa lưu được lượt Tổng ôn 1h vào IndexedDB.');
    });
  }

  function removeWrong(qId) {
    delete state.wrongPractice[qId];
    delete state.wrongExam[qId];
    updateGlobalBadges();
    apiFetch('/api/wrong/' + encodeURIComponent(qId), { method: 'DELETE' }).catch(() => {
      showToast('Chưa xóa được câu sai trên thiết bị.');
    });
  }

  function toggleFlag(qId) {
    if (state.flags[qId]) delete state.flags[qId];
    else state.flags[qId] = true;
    apiFetch('/api/flags/toggle', {
      method: 'POST',
      body: { questionId: qId }
    }).then(res => {
      if (res && res.flagged) state.flags[qId] = true;
      else delete state.flags[qId];
    }).catch(() => {
      showToast('Chưa đồng bộ được trạng thái đánh dấu.');
    });
  }

  function getFlagCount() {
    return Object.keys(state.flags).filter(id => !!Q_BY_ID[id]).length;
  }

  function updateGlobalBadges() {
    const wrongCount = Object.keys(getCombinedWrongMap()).length;
    const practiceDoneCount = QUESTIONS.filter(q => state.practiceDone[q.id] && state.practiceDone[q.id].attempts > 0).length;
    document.getElementById('pill-theory').textContent = (THEORY.chapters ? THEORY.chapters.length : 0) + ' ch';
    document.getElementById('pill-practice').textContent = practiceDoneCount > 0
      ? (practiceDoneCount + '/' + QUESTIONS.length)
      : String(QUESTIONS.length);
    const wPill = document.getElementById('pill-wrong');
    wPill.textContent = wrongCount;
    wPill.className = 'tab-pill ' + (wrongCount > 0 ? 'danger' : '');
    const exPill = document.getElementById('pill-exam');
    if (state.examScreen === 'running' && state.activeExam) {
      exPill.textContent = 'Đang thi';
      exPill.className = 'tab-pill warning';
    } else {
      exPill.textContent = FIXED_SETS.length + ' đề';
      exPill.className = 'tab-pill';
    }
    const hPill = document.getElementById('pill-history');
    if (hPill) {
      hPill.textContent = state.examHistory.length;
      hPill.className = 'tab-pill ' + (state.examHistory.length > 0 ? 'primary' : '');
    }
    const toPill = document.getElementById('pill-tongon');
    if (toPill) {
      const toDoneCount = TONGON_QUESTIONS.filter(q => state.tongonDone[q.id] && state.tongonDone[q.id].attempts > 0).length;
      toPill.textContent = toDoneCount > 0 ? (toDoneCount + '/' + TONGON_QUESTIONS.length) : String(TONGON_QUESTIONS.length || 350);
    }
    const crPill = document.getElementById('pill-cram');
    if (crPill) {
      const crStats = computeCramGlobalStats();
      if (crStats.total > 0 && crStats.done >= crStats.total) {
        crPill.textContent = crStats.done + '/' + crStats.total + ' ✓';
        crPill.className = 'tab-pill primary';
      } else if (crStats.done > 0) {
        crPill.textContent = crStats.done + '/' + crStats.total;
        crPill.className = 'tab-pill primary';
      } else {
        crPill.textContent = (CRAM_1H && CRAM_1H.meta && CRAM_1H.meta.total_minutes ? CRAM_1H.meta.total_minutes : 60) + 'p';
        crPill.className = 'tab-pill primary';
      }
    }
    renderCornerStatsWidget();
  }

  function computeCramGlobalStats() {
    let total = 0;
    let done = 0;
    let correct = 0;
    let wrong = 0;
    let sectionsTotal = 0;
    let sectionsCompleted = 0;
    const chs = (CRAM_1H && Array.isArray(CRAM_1H.chapters)) ? CRAM_1H.chapters : [];
    chs.forEach(ch => {
      (ch.sections || []).forEach(sec => {
        sectionsTotal++;
        const qids = Array.isArray(sec.question_ids) ? sec.question_ids.filter(id => !!Q_BY_ID[id]) : [];
        let secDone = 0;
        qids.forEach(qid => {
          total++;
          const cp = state.cramDone[sec.id + ':' + qid];
          if (cp && cp.attempts > 0) {
            done++;
            secDone++;
            if (cp.correct) correct++;
            else wrong++;
          }
        });
        if (qids.length > 0 && secDone >= qids.length) sectionsCompleted++;
      });
    });
    return { total, done, correct, wrong, sectionsTotal, sectionsCompleted };
  }

  function computeCornerStats() {
    const bankTotal = QUESTIONS.length;
    let bankDone = 0;
    let bankCorrect = 0;
    let totalAttempts = 0;

    QUESTIONS.forEach(q => {
      const p = state.practiceDone[q.id];
      if (!p || !p.attempts) return;
      bankDone++;
      totalAttempts += Number(p.attempts || 0);
      if (p.correct) bankCorrect++;
    });

    const tongonTotal = TONGON_QUESTIONS.length;
    let tongonDoneCount = 0;
    let tongonCorrectCount = 0;
    TONGON_QUESTIONS.forEach(q => {
      const tp = state.tongonDone[q.id];
      if (!tp || !tp.attempts) return;
      tongonDoneCount++;
      totalAttempts += Number(tp.attempts || 0);
      if (tp.correct) tongonCorrectCount++;
    });

    const secMap = (SECTION_QUIZZES && SECTION_QUIZZES.sections) ? SECTION_QUIZZES.sections : {};
    const secIds = Object.keys(secMap);
    let theorySlotsTotal = 0;
    let theoryDoneCount = 0;
    let theoryCorrectCount = 0;
    let theorySectionsCompleted = 0;

    secIds.forEach(sid => {
      const qIds = Array.isArray(secMap[sid]) ? secMap[sid] : [];
      let secDone = 0;
      qIds.forEach(qid => {
        theorySlotsTotal++;
        const tp = state.theoryDone[sid + ':' + qid];
        if (tp && tp.attempts > 0) {
          theoryDoneCount++;
          secDone++;
          totalAttempts += Number(tp.attempts || 0);
          if (tp.correct) theoryCorrectCount++;
        }
      });
      if (qIds.length > 0 && secDone >= qIds.length) theorySectionsCompleted++;
    });

    const crStats = computeCramGlobalStats();
    let cramAttempts = 0;
    Object.keys(state.cramDone || {}).forEach(k => {
      const cp = state.cramDone[k];
      if (cp && cp.attempts > 0) cramAttempts += Number(cp.attempts || 0);
    });
    totalAttempts += cramAttempts;

    const combinedTotal = theorySlotsTotal + bankTotal + tongonTotal + crStats.total;
    const combinedDone = theoryDoneCount + bankDone + tongonDoneCount + crStats.done;
    const combinedCorrect = theoryCorrectCount + bankCorrect + tongonCorrectCount + crStats.correct;
    const wrongUniqueCount = Object.keys(getCombinedWrongMap()).length;

    return {
      bankTotal,
      bankDone,
      bankCorrect,
      tongonTotal,
      tongonDoneCount,
      tongonCorrectCount,
      cramSlotsTotal: crStats.total,
      cramDoneCount: crStats.done,
      cramCorrectCount: crStats.correct,
      cramSectionsTotal: crStats.sectionsTotal,
      cramSectionsCompleted: crStats.sectionsCompleted,
      theorySlotsTotal,
      theoryDoneCount,
      theoryCorrectCount,
      theorySectionsTotal: secIds.length,
      theorySectionsCompleted,
      combinedTotal,
      combinedDone,
      combinedCorrect,
      wrongUniqueCount,
      totalAttempts
    };
  }

  function renderCornerStatsWidget() {
    const wrap = document.getElementById('corner-stats-widget');
    if (!wrap) return;
    if (!Object.keys(Q_BY_ID).length) {
      wrap.innerHTML = '';
      return;
    }
    const st = computeCornerStats();
    const pct = st.combinedTotal > 0 ? Math.min(100, Math.round((st.combinedDone / st.combinedTotal) * 100)) : 0;

    let popoverHtml = '';
    if (state.cornerStatsExpanded) {
      popoverHtml = '<div class="corner-stats-popover" role="dialog" aria-label="Thống kê nhanh">' +
        '<div class="csp-head">' +
          '<span class="csp-title">Thống kê học tập nhanh</span>' +
          '<button type="button" class="csp-close" id="btn-cs-close" aria-label="Đóng">&times;</button>' +
        '</div>' +
        '<div class="csp-hero">' +
          '<div class="csp-hero-val">' + st.combinedDone + ' / ' + st.combinedTotal + ' câu đã làm</div>' +
          '<div class="csp-hero-sub">' + st.totalAttempts + ' lượt trả lời · ' + st.combinedCorrect + ' câu đúng (' + pct + '%)</div>' +
        '</div>' +
        '<div class="csp-rows">' +
          '<div class="csp-row"><span>Ôn lý thuyết tại chỗ</span><strong>' + st.theoryDoneCount + '/' + st.theorySlotsTotal + ' · ' + st.theorySectionsCompleted + '/' + st.theorySectionsTotal + ' mục</strong></div>' +
          '<div class="csp-row"><span>Ngân hàng đề cũ (Tab 2)</span><strong>' + st.bankDone + '/' + st.bankTotal + ' câu</strong></div>' +
          '<div class="csp-row"><span>Tổng ôn 350 (Tab 6)</span><strong>' + st.tongonDoneCount + '/' + st.tongonTotal + ' câu</strong></div>' +
          '<div class="csp-row"><span>Tổng ôn 1h (Tab 7)</span><strong>' + st.cramDoneCount + '/' + st.cramSlotsTotal + ' · ' + st.cramSectionsCompleted + '/' + st.cramSectionsTotal + ' mục</strong></div>' +
          '<div class="csp-row' + (st.wrongUniqueCount > 0 ? ' is-danger' : '') + '"><span>Câu sai cần ôn (Tab 3)</span><strong>' + st.wrongUniqueCount + ' câu</strong></div>' +
        '</div>' +
        '<div class="csp-actions">' +
          '<button type="button" class="btn btn-xs btn-soft-danger" id="btn-cs-goto-wrong">Ôn câu sai (' + st.wrongUniqueCount + ')</button>' +
          '<button type="button" class="btn btn-xs btn-primary" id="btn-cs-goto-history">Chi tiết →</button>' +
        '</div>' +
      '</div>';
    }

    const fabHtml = '<button type="button" class="corner-stats-fab" id="btn-cs-toggle" aria-expanded="' + (state.cornerStatsExpanded ? 'true' : 'false') + '" title="Xem thống kê tổng số câu đã làm">' +
      '<div class="csf-top">' +
        '<span class="csf-top-left">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>' +
          'Đã làm: ' + st.combinedDone + '/' + st.combinedTotal +
        '</span>' +
        '<span style="font-size:11px;color:var(--text-3);font-weight:700;">' + pct + '%</span>' +
      '</div>' +
      '<div class="csf-sub">' +
        '<span class="csf-ok">' + st.combinedCorrect + ' đúng</span>' +
        '<span>·</span>' +
        '<span class="' + (st.wrongUniqueCount > 0 ? 'csf-wrong' : '') + '">' + st.wrongUniqueCount + ' sai</span>' +
      '</div>' +
      '<div class="csf-bar"><div class="csf-bar-fill" style="width:' + pct + '%;"></div></div>' +
    '</button>';

    wrap.innerHTML = popoverHtml + fabHtml;

    const toggleBtn = document.getElementById('btn-cs-toggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.cornerStatsExpanded = !state.cornerStatsExpanded;
        renderCornerStatsWidget();
      });
    }
    const closeBtn = document.getElementById('btn-cs-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.cornerStatsExpanded = false;
        renderCornerStatsWidget();
      });
    }
    const wrongBtn = document.getElementById('btn-cs-goto-wrong');
    if (wrongBtn) {
      wrongBtn.addEventListener('click', () => {
        state.cornerStatsExpanded = false;
        renderCornerStatsWidget();
        doSwitchMode('wrong');
      });
    }
    const histBtn = document.getElementById('btn-cs-goto-history');
    if (histBtn) {
      histBtn.addEventListener('click', () => {
        state.cornerStatsExpanded = false;
        renderCornerStatsWidget();
        doSwitchMode('history');
      });
    }
  }

  function switchMode(newMode) {
    if (newMode === state.mode) return;
    if (state.mode === 'exam' && state.examScreen === 'running' && newMode !== 'exam') {
      pauseExamTimer();
      saveExamDraft(true);
      showToast('Đã tự động tạm dừng & lưu bài thi đang làm — quay lại tab Thi thử để tiếp tục.');
    }
    doSwitchMode(newMode);
  }

  function doSwitchMode(newMode, opts) {
    const options = opts || {};
    // Capture theory/cram scroll position before hiding it
    if (state.mode === 'theory' && newMode !== 'theory') {
      captureTheoryScrollPosition();
    }
    if (state.mode === 'cram' && newMode !== 'cram') {
      captureCramScrollPosition();
      if (state.cramTimerRunning) {
        pauseCramTimer();
        showToast('Đã tạm dừng đồng hồ Tổng ôn 1h — quay lại tab 7 để tiếp tục.');
      }
    }
    if (state.mode === 'practice') saveCurrentPracticePosition();
    if (state.mode === 'tongon') saveCurrentTongonPosition();
    if (state.mode === 'wrong') saveCurrentWrongPosition();

    state.mode = newMode;
    hideHighlightUi();
    document.querySelectorAll('.mode-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === newMode);
    });
    ['theory', 'practice', 'wrong', 'exam', 'history', 'tongon', 'cram'].forEach(m => {
      const el = document.getElementById('view-' + m);
      if (el) el.classList.toggle('hidden', m !== newMode);
    });
    if (newMode === 'theory') {
      renderTheory();
      restoreTheoryScrollPosition();
    } else if (newMode === 'cram') {
      renderCram();
      restoreCramScrollPosition();
    } else if (newMode === 'practice') {
      syncPracticeSession({ resetOrder: false, forceFreshOptions: false });
      renderPractice();
      if (!options.skipScrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (newMode === 'tongon') {
      syncTongonSession({ resetOrder: false, forceFreshOptions: false });
      renderTongon();
      if (!options.skipScrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (newMode === 'wrong') {
      syncWrongSession(false);
      renderWrong();
      if (!options.skipScrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (newMode === 'exam') {
      if (state.examScreen === 'running' && state.activeExam && state.activeExam.timerOn) {
        resumeExamTimer();
      }
      renderExam();
      if (!options.skipScrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (newMode === 'history') {
      loadAndRenderHistory();
      if (!options.skipScrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (!options.skipSaveSession) saveWorkspaceSession(true);
  }

  /* =====================================================================
     4. MODE 1: CẨM NANG LÝ THUYẾT
  ===================================================================== */
  const HL_COLORS = [
    { key: 'yellow', label: 'Vàng' },
    { key: 'green', label: 'Xanh lá' },
    { key: 'blue', label: 'Xanh dương' },
    { key: 'pink', label: 'Hồng' },
    { key: 'orange', label: 'Cam' }
  ];

  function hideHighlightUi() {
    const bar = document.getElementById('hl-toolbar');
    const pop = document.getElementById('hl-popover');
    if (bar) bar.classList.add('hidden');
    if (pop) pop.classList.add('hidden');
    state.hlPendingSelection = null;
    state.hlEditingId = null;
  }

  function persistHighlightUpsert(hl) {
    const idx = state.highlights.findIndex(x => x && x.id === hl.id);
    if (idx >= 0) state.highlights[idx] = hl;
    else state.highlights.push(hl);
    apiFetch('/api/highlights', {
      method: 'POST',
      body: {
        id: hl.id,
        sectionId: hl.sectionId,
        text: hl.text,
        color: hl.color,
        note: hl.note || ''
      }
    }).catch(() => {
      showToast('Chưa lưu được phần tô màu.');
    });
  }

  function persistHighlightDelete(hlId) {
    state.highlights = state.highlights.filter(x => x && x.id !== hlId);
    apiFetch('/api/highlights/' + encodeURIComponent(hlId), {
      method: 'DELETE'
    }).catch(() => {
      showToast('Chưa xóa được phần tô màu.');
    });
  }

  function wrapFirstTextMatch(rootEl, hl) {
    const target = hl.text;
    if (!target || !rootEl) return false;
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.sec-quiz-box, .source-refs, button, input, textarea, select, svg, mark.user-hl')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.length > 0
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }
    });
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(target);
      if (idx === -1) continue;
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + target.length);
      const mark = document.createElement('mark');
      mark.className = 'user-hl' + (hl.note ? ' has-note' : '');
      mark.dataset.hlId = hl.id;
      mark.dataset.hlColor = hl.color || 'yellow';
      if (hl.note) mark.title = 'Ghi chú: ' + hl.note;
      else mark.title = 'Bấm để đổi màu, ghi chú hoặc xóa';
      try {
        range.surroundContents(mark);
        return true;
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function unwrapAllUserHighlights(container) {
    if (!container) return;
    container.querySelectorAll('mark.user-hl').forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    });
  }

  function getActiveHighlightViewEl() {
    if (state.mode === 'cram') return document.getElementById('view-cram');
    return document.getElementById('view-theory');
  }

  function updateHlToolbarBadge(viewEl) {
    const targetView = viewEl || getActiveHighlightViewEl();
    if (!targetView) return;
    const isCram = targetView.id === 'view-cram';
    const cntEl = document.getElementById(isCram ? 'cram-hl-count-badge' : 'hl-count-badge');
    const clearBtn = document.getElementById(isCram ? 'btn-cram-hl-clear-view' : 'btn-hl-clear-view');
    const secIds = new Set(Array.from(targetView.querySelectorAll('.sec-card')).map(c => c.dataset.secId));
    const count = state.highlights.filter(h => secIds.has(h.sectionId)).length;
    if (cntEl) cntEl.textContent = count > 0 ? String(count) : '0';
    if (clearBtn) clearBtn.classList.toggle('hidden', count === 0);
  }

  function applyUserHighlightsInContainer(viewEl) {
    if (!viewEl) return;
    unwrapAllUserHighlights(viewEl);
    viewEl.classList.toggle('hl-pen-active', !!state.hlPenOn);
    if (!state.highlights.length) {
      updateHlToolbarBadge(viewEl);
      return;
    }
    state.highlights.forEach(hl => {
      if (!hl || !hl.sectionId || !hl.text) return;
      const bodyEl = viewEl.querySelector('.sec-card[data-sec-id="' + hl.sectionId + '"] .sec-body');
      if (!bodyEl) return;
      wrapFirstTextMatch(bodyEl, hl);
    });
    updateHlToolbarBadge(viewEl);
  }

  function applyUserHighlightsInTheory() {
    applyUserHighlightsInContainer(document.getElementById('view-theory'));
  }

  function applyUserHighlightsInActiveView() {
    applyUserHighlightsInContainer(getActiveHighlightViewEl());
  }

  function toggleHighlightPen() {
    state.hlPenOn = !state.hlPenOn;
    ['btn-hl-pen-toggle', 'btn-cram-hl-pen-toggle'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.classList.toggle('active', state.hlPenOn);
    });
    ['view-theory', 'view-cram'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hl-pen-active', state.hlPenOn);
    });
    if (state.hlPenOn) {
      showToast('Đã bật Bút tô màu (phím H) — bôi đen chữ để tô ngay!');
    } else {
      showToast('Đã tắt Bút tô màu (phím H).');
    }
  }

  function createHighlightFromPending(color, withNote) {
    const pending = state.hlPendingSelection;
    if (!pending || !pending.text || !pending.sectionId) return;
    const hl = {
      id: 'hl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      sectionId: pending.sectionId,
      text: pending.text,
      color: color || state.hlPenColor || 'yellow',
      note: '',
      createdAt: new Date().toISOString()
    };
    const rect = pending.rect;
    hideHighlightUi();
    try {
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    } catch (_) {}
    persistHighlightUpsert(hl);
    applyUserHighlightsInActiveView();
    if (withNote) {
      const activeView = getActiveHighlightViewEl();
      const markEl = activeView ? activeView.querySelector('mark.user-hl[data-hl-id="' + hl.id + '"]') : null;
      openHighlightPopover(hl.id, markEl ? markEl.getBoundingClientRect() : rect);
    }
  }

  function showFloatingHighlightBar(rect) {
    const bar = document.getElementById('hl-toolbar');
    const pop = document.getElementById('hl-popover');
    if (!bar) return;
    if (pop) pop.classList.add('hidden');
    state.hlEditingId = null;

    bar.innerHTML =
      '<div class="hl-swatch-row">' +
        HL_COLORS.map(c =>
          '<button type="button" class="hl-swatch" data-hl-pick="' + c.key + '" title="Tô màu ' + c.label + '"></button>'
        ).join('') +
      '</div>' +
      '<button type="button" class="btn btn-xs" id="btn-hl-pick-note" title="Tô màu &amp; thêm ghi chú">Ghi chú</button>' +
      '<button type="button" class="csp-close" id="btn-hl-bar-close" aria-label="Đóng">&times;</button>';

    bar.classList.remove('hidden');
    const bw = bar.offsetWidth || 240;
    const bh = bar.offsetHeight || 38;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - bw / 2), window.innerWidth - bw - 8);
    const top = rect.top - bh - 10 > 8 ? rect.top - bh - 10 : Math.min(window.innerHeight - bh - 8, rect.bottom + 10);
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';

    bar.querySelectorAll('[data-hl-pick]').forEach(btn => {
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', e => {
        e.stopPropagation();
        createHighlightFromPending(btn.dataset.hlPick, false);
      });
    });
    const noteBtn = document.getElementById('btn-hl-pick-note');
    if (noteBtn) {
      noteBtn.addEventListener('mousedown', e => e.preventDefault());
      noteBtn.addEventListener('click', e => {
        e.stopPropagation();
        createHighlightFromPending(state.hlPenColor || 'yellow', true);
      });
    }
    const closeBtn = document.getElementById('btn-hl-bar-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', e => {
        e.stopPropagation();
        hideHighlightUi();
      });
    }
  }

  function openHighlightPopover(hlId, rect) {
    const hl = state.highlights.find(x => x && x.id === hlId);
    const pop = document.getElementById('hl-popover');
    const bar = document.getElementById('hl-toolbar');
    if (!hl || !pop) return;
    if (bar) bar.classList.add('hidden');
    state.hlPendingSelection = null;
    state.hlEditingId = hlId;

    pop.innerHTML =
      '<div class="hl-pop-head">' +
        '<span class="hl-pop-title">Chỉnh sửa tô màu &amp; ghi chú</span>' +
        '<button type="button" class="csp-close" id="btn-hl-pop-close" aria-label="Đóng">&times;</button>' +
      '</div>' +
      '<div class="hl-swatch-row">' +
        HL_COLORS.map(c =>
          '<button type="button" class="hl-swatch' + (hl.color === c.key ? ' active' : '') + '" data-hl-recolor="' + c.key + '" title="Đổi sang ' + c.label + '"></button>'
        ).join('') +
      '</div>' +
      '<textarea class="input hl-pop-note" id="hl-pop-note-input" placeholder="Nhập ghi chú ngắn cho đoạn này...">' + esc(hl.note || '') + '</textarea>' +
      '<div class="hl-pop-actions">' +
        '<button type="button" class="btn btn-xs btn-soft-danger" id="btn-hl-pop-del">Xóa tô màu</button>' +
        '<button type="button" class="btn btn-xs btn-primary" id="btn-hl-pop-save">Lưu ghi chú</button>' +
      '</div>';

    pop.classList.remove('hidden');
    const pw = pop.offsetWidth || 268;
    const ph = pop.offsetHeight || 168;
    const left = Math.min(Math.max(10, rect.left + rect.width / 2 - pw / 2), window.innerWidth - pw - 10);
    const top = rect.bottom + 8 + ph < window.innerHeight ? rect.bottom + 8 : Math.max(10, rect.top - ph - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';

    const closeBtn = document.getElementById('btn-hl-pop-close');
    if (closeBtn) closeBtn.addEventListener('click', hideHighlightUi);

    pop.querySelectorAll('[data-hl-recolor]').forEach(btn => {
      btn.addEventListener('click', () => {
        hl.color = btn.dataset.hlRecolor;
        const noteInput = document.getElementById('hl-pop-note-input');
        if (noteInput) hl.note = noteInput.value.trim();
        persistHighlightUpsert(hl);
        applyUserHighlightsInActiveView();
        pop.querySelectorAll('[data-hl-recolor]').forEach(s => s.classList.toggle('active', s.dataset.hlRecolor === hl.color));
      });
    });

    const saveBtn = document.getElementById('btn-hl-pop-save');
    if (saveBtn) saveBtn.addEventListener('click', () => {
      const noteInput = document.getElementById('hl-pop-note-input');
      hl.note = noteInput ? noteInput.value.trim() : '';
      persistHighlightUpsert(hl);
      applyUserHighlightsInActiveView();
      hideHighlightUi();
      showToast(hl.note ? 'Đã lưu ghi chú!' : 'Đã cập nhật tô màu!');
    });

    const delBtn = document.getElementById('btn-hl-pop-del');
    if (delBtn) delBtn.addEventListener('click', () => {
      persistHighlightDelete(hl.id);
      applyUserHighlightsInActiveView();
      hideHighlightUi();
      showToast('Đã xóa tô màu.');
    });
  }

  function handleTheorySelectionEnd() {
    if (state.mode !== 'theory' && state.mode !== 'cram') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const text = sel.toString().trim();
    if (text.length < 1 || text.length > 2000) return;

    const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
    const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
    if (!startEl || !endEl) return;
    const rootSel = state.mode === 'cram' ? '#view-cram .sec-card' : '#view-theory .sec-card';
    const startSec = startEl.closest && startEl.closest(rootSel);
    const endSec = endEl.closest && endEl.closest(rootSel);
    if (!startSec || startSec !== endSec) return;
    if (startEl.closest('.sec-quiz-box, .source-refs, .sec-head, button, input, textarea, select')) return;
    if (endEl.closest('.sec-quiz-box, .source-refs, .sec-head, button, input, textarea, select')) return;

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    state.hlPendingSelection = {
      sectionId: startSec.dataset.secId,
      text,
      rect
    };

    if (state.hlPenOn) {
      createHighlightFromPending(state.hlPenColor || 'yellow', false);
    } else {
      showFloatingHighlightBar(rect);
    }
  }
  function sectionMatchesQuery(sec, normQuery) {
    if (!normQuery) return true;
    const parts = [
      sec.code, sec.title, sec.priority_label,
      ...(sec.essence || []),
      ...(sec.characteristics || []),
      ...(sec.roles_and_significance || []),
      ...(sec.vietnam_connection || []),
      ...(sec.exam_notes_and_traps || []),
      ...(sec.definitions || []).map(d => d.term + ' ' + d.content),
      ...(sec.historical_milestones || []).map(m => m.time + ' ' + m.event),
      ...(sec.key_quotes || []).map(q => q.author + ' ' + q.quote + ' ' + q.context),
      ...(sec.confusing_keywords || []).map(c => c.pair + ' ' + c.distinction),
      ...(sec.comparison_tables || []).map(t => t.title + ' ' + (t.headers || []).join(' ') + ' ' + (t.rows || []).map(r => r.join(' ')).join(' '))
    ];
    const hay = stripDiacritics(parts.join(' '));
    const tokens = normQuery.split(/\s+/).filter(Boolean);
    return tokens.every(tok => hay.indexOf(tok) !== -1);
  }

  function getSectionQuizIds(secId) {
    const map = (SECTION_QUIZZES && SECTION_QUIZZES.sections) ? SECTION_QUIZZES.sections : {};
    const list = map[secId];
    return Array.isArray(list) ? list.filter(id => !!Q_BY_ID[id]) : [];
  }

  function computeSectionQuizStats(secId) {
    const ids = getSectionQuizIds(secId);
    let done = 0;
    let correct = 0;
    let wrong = 0;
    ids.forEach(id => {
      const p = state.theoryDone[secId + ':' + id];
      if (p && p.attempts > 0) {
        done++;
        if (p.correct) correct++;
        else wrong++;
      }
    });
    return { ids, total: ids.length, done, correct, wrong };
  }

  function buildSectionQuizItem(secId, qId, forceFreshOptions) {
    const q = Q_BY_ID[qId];
    if (!q) return null;
    const cacheKey = secId + ':' + qId;
    let options;
    if (!forceFreshOptions && Array.isArray(state.theoryQuizOptionCache[cacheKey]) && state.theoryQuizOptionCache[cacheKey].length === q.options.length) {
      options = state.theoryQuizOptionCache[cacheKey];
    } else {
      options = shuffleOptions(q.options);
      state.theoryQuizOptionCache[cacheKey] = options;
    }
    const prog = state.theoryDone[cacheKey];
    if (prog && prog.attempts > 0) {
      let pickedIdx = -1;
      if (prog.lastSelectedText) {
        pickedIdx = options.findIndex(o => o.text === prog.lastSelectedText);
      }
      if (pickedIdx === -1) {
        pickedIdx = options.findIndex(o => !!o.is_correct === !!prog.correct);
      }
      if (pickedIdx === -1) pickedIdx = 0;
      return { id: qId, options, pickedIdx, submitted: true };
    }
    return { id: qId, options, pickedIdx: null, submitted: false };
  }

  function renderSectionQuizQuestionCardHtml(secId, q, item, qIdx, total, showKbdHints, includeResetAll, doneCount) {
    const isFlagged = !!state.flags[q.id];
    const isExtra = q.id.startsWith('TQ');
    let html = '<div class="sec-quiz-qmeta">' +
      '<div class="sec-quiz-qmeta-left">' +
        '<span class="q-num-badge">Câu ' + (qIdx + 1) + ' / ' + total + '</span>' +
        '<span class="badge ' + (isExtra ? 'badge-purple' : 'badge-normal') + '">' + (isExtra ? 'Giáo trình · ' : 'Đề cũ · ') + esc(q.id) + '</span>' +
      '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">' +
        '<button type="button" class="flag-btn' + (isFlagged ? ' flagged' : '') + '" data-sq-flag="' + esc(secId) + '" data-sq-qid="' + esc(q.id) + '">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          (isFlagged ? 'Đã gắn' : 'Đánh dấu') +
        '</button>' +
        (includeResetAll && doneCount > 0 ? '<button type="button" class="btn btn-xs" data-sq-reset-sec="' + esc(secId) + '">Làm lại 10 câu mục này</button>' : '') +
      '</div>' +
    '</div>' +
    '<p class="sec-quiz-stem">' + esc(q.question) + '</p>' +
    '<div class="sec-quiz-opts">';

    item.options.forEach((opt, oi) => {
      let cls = 'opt-btn';
      if (item.submitted) {
        if (opt.is_correct) cls += ' correct';
        else if (oi === item.pickedIdx) cls += ' wrong';
      }
      html += '<button type="button" class="' + cls + '" data-sq-opt="' + oi + '" data-sq-sec="' + esc(secId) + '" data-sq-qid="' + esc(q.id) + '"' + (item.submitted ? ' disabled' : '') + '>' +
        '<span class="opt-letter">' + LETTERS[oi] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        (showKbdHints ? '<span class="opt-kbd" title="' + OPT_KEY_TITLES[oi] + '">' + OPT_KEY_HINTS[oi] + '</span>' : '') +
      '</button>';
    });
    html += '</div>';

    if (item.submitted) {
      const isOk = !!(item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct);
      const correctIdx = item.options.findIndex(o => o.is_correct);
      html += '<div class="feedback-box ' + (isOk ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="feedback-status">' +
          '<span>' + (isOk ? '✓ Chính xác!' : '✗ Chưa đúng — Đáp án đúng là ' + LETTERS[correctIdx]) + '</span>' +
          '<button type="button" class="btn btn-xs" data-sq-retry-one="' + esc(secId) + '" data-sq-qid="' + esc(q.id) + '">Làm lại câu này</button>' +
        '</div>' +
        '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
        '<div class="feedback-ref"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg><span><strong>Nguồn:</strong> ' + esc(q.source_ref) + '</span></div>' +
        (!isOk ? '<div class="sec-quiz-wrong-note"><span>✗ Đã tự động đưa vào mục “3. Ôn câu sai”</span><button type="button" class="btn btn-xs btn-soft-danger" data-sq-goto-wrong="1">Mở Ôn câu sai →</button></div>' : '') +
      '</div>';
    }
    return html;
  }

  function renderSectionQuizHeadPillHtml(secId) {
    const st = computeSectionQuizStats(secId);
    if (st.total === 0) return '';
    const cls = st.done >= st.total ? ' done' : (st.done > 0 ? ' in-progress' : '');
    return '<span class="sec-quiz-head-pill' + cls + '" data-sq-head-pill="' + esc(secId) + '">Quiz: ' + st.done + '/' + st.total + (st.done >= st.total ? ' ✓' : '') + '</span>';
  }

  function renderSectionQuizInnerHtml(secId) {
    const st = computeSectionQuizStats(secId);
    if (st.total === 0) return '';
    const isOpen = state.theoryQuizOpen[secId] !== false;
    const viewMode = state.theoryQuizView[secId] === 'all' ? 'all' : 'single';
    let idx = Number(state.theoryQuizIdx[secId]);
    if (!Number.isFinite(idx) || idx < 0) {
      const firstOpen = st.ids.findIndex(id => !(state.theoryDone[secId + ':' + id] && state.theoryDone[secId + ':' + id].attempts > 0));
      idx = firstOpen >= 0 ? firstOpen : 0;
      state.theoryQuizIdx[secId] = idx;
    }
    if (idx >= st.total) idx = st.total - 1;

    let html = '<div class="sec-quiz-head">' +
      '<div class="sec-quiz-title-group">' +
        '<span class="sec-quiz-title">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>' +
          'Ôn tập nhanh tại chỗ (' + st.total + ' câu)' +
        '</span>' +
        '<span class="badge ' + (st.done >= st.total ? 'badge-success' : 'badge-primary') + '">' + st.done + '/' + st.total + ' đã làm</span>' +
        (st.correct > 0 ? '<span class="badge badge-success">' + st.correct + ' đúng</span>' : '') +
        (st.wrong > 0 ? '<span class="badge badge-high">' + st.wrong + ' sai</span>' : '') +
      '</div>' +
      '<div class="sec-quiz-controls">' +
        (isOpen ? '<button type="button" class="btn btn-xs btn-soft-primary" data-sq-view-toggle="' + esc(secId) + '">' + (viewMode === 'all' ? 'Xem từng câu' : 'Xem cả 10 câu') + '</button>' : '') +
        (isOpen && viewMode === 'all' && st.done > 0 ? '<button type="button" class="btn btn-xs" data-sq-reset-sec="' + esc(secId) + '">Làm lại 10 câu</button>' : '') +
        '<button type="button" class="btn btn-xs ' + (isOpen ? '' : 'btn-primary') + '" data-sq-toggle="' + esc(secId) + '">' +
          (isOpen ? 'Thu gọn ▴' : 'Mở ôn tập ▾') +
        '</button>' +
      '</div>' +
    '</div>';

    // Always show 1..10 pills right under the header
    html += '<div class="sec-quiz-pills">';
    st.ids.forEach((qid, i) => {
      const p = state.theoryDone[secId + ':' + qid];
      let cls = 'sq-pill';
      if (p && p.attempts > 0) {
        cls += p.correct ? ' sq-correct' : ' sq-wrong';
      }
      if (isOpen && viewMode === 'single' && i === idx) cls += ' sq-current';
      if (state.flags[qid]) cls += ' sq-flagged';
      html += '<button type="button" class="' + cls + '" data-sq-jump="' + esc(secId) + '" data-sq-idx="' + i + '" title="Câu ' + (i + 1) + ' (' + esc(qid) + ')">' + (i + 1) + '</button>';
    });
    html += '</div>';

    if (isOpen) {
      if (viewMode === 'all') {
        html += '<div class="sec-quiz-all-list">';
        st.ids.forEach((qid, i) => {
          const q = Q_BY_ID[qid];
          const item = buildSectionQuizItem(secId, qid, false);
          if (!q || !item) return;
          const statusCls = item.submitted
            ? ((item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct) ? ' sq-item-correct' : ' sq-item-wrong')
            : '';
          html += '<div class="sec-quiz-all-item' + statusCls + '" data-sq-card="' + esc(secId + ':' + i) + '">' +
            renderSectionQuizQuestionCardHtml(secId, q, item, i, st.total, false, false, st.done) +
          '</div>';
        });
        if (st.done >= st.total) {
          html += '<div class="sec-quiz-complete-banner">' +
            '<span>Hoàn thành ' + st.done + '/' + st.total + ' câu mục này (' + st.correct + ' đúng · ' + st.wrong + ' sai)!</span>' +
            (st.wrong > 0 ? '<button type="button" class="btn btn-xs btn-soft-danger" data-sq-goto-wrong="1">Ôn lại câu sai →</button>' : '') +
          '</div>';
        }
        html += '</div>';
      } else {
        const qId = st.ids[idx];
        const q = Q_BY_ID[qId];
        const item = buildSectionQuizItem(secId, qId, false);
        if (q && item) {
          html += '<div class="sec-quiz-body">' +
            renderSectionQuizQuestionCardHtml(secId, q, item, idx, st.total, true, true, st.done);

          if (st.done >= st.total) {
            html += '<div class="sec-quiz-complete-banner">' +
              '<span>Hoàn thành ' + st.done + '/' + st.total + ' câu mục này (' + st.correct + ' đúng · ' + st.wrong + ' sai)!</span>' +
              (st.wrong > 0 ? '<button type="button" class="btn btn-xs btn-soft-danger" data-sq-goto-wrong="1">Ôn lại câu sai →</button>' : '') +
            '</div>';
          }

          html += '<div class="sec-quiz-footer">' +
            '<button type="button" class="btn btn-xs" data-sq-nav="' + esc(secId) + '" data-sq-delta="-1"' + (idx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
            '<span class="sec-quiz-kbd-hint">Phím tắt: <kbd>A</kbd>–<kbd>D</kbd> · <kbd>1</kbd>–<kbd>4</kbd> · <kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> · <kbd>Space</kbd> · <kbd>←</kbd><kbd>→</kbd> · <kbd>F</kbd></span>' +
            '<button type="button" class="btn btn-xs btn-primary" data-sq-nav="' + esc(secId) + '" data-sq-delta="1"' + (idx >= st.total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
          '</div>';
          html += '</div>';
        }
      }
    }
    return html;
  }

  function renderSectionQuizHtml(sec) {
    const st = computeSectionQuizStats(sec.id);
    if (st.total === 0) return '';
    return '<div class="sec-quiz-box" data-sq-box="' + esc(sec.id) + '">' + renderSectionQuizInnerHtml(sec.id) + '</div>';
  }

  function getActiveTheoryQuizContext() {
    if (state.mode !== 'theory') return null;
    const boxes = Array.from(document.querySelectorAll('#view-theory [data-sq-box]'));
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const centerY = vh / 2;
    const visible = [];

    boxes.forEach(box => {
      const secId = box.dataset.sqBox;
      if (!secId) return;
      const card = box.closest('.sec-card');
      if (card && card.classList.contains('collapsed')) return;
      if (state.theoryQuizOpen[secId] === false) return;
      if (state.theoryQuizView[secId] === 'all') return;
      const body = box.querySelector('.sec-quiz-body');
      if (!body) return;
      const rect = body.getBoundingClientRect();
      if (rect.height <= 0) return;
      if (rect.bottom > 90 && rect.top < vh - 90) {
        const boxCenter = (rect.top + rect.bottom) / 2;
        visible.push({ secId, box, dist: Math.abs(boxCenter - centerY) });
      }
    });

    if (!visible.length) return null;
    let chosen = visible.find(v => v.secId === state.activeTheoryQuizSecId);
    if (!chosen) {
      visible.sort((a, b) => a.dist - b.dist);
      chosen = visible[0];
    }
    const ids = getSectionQuizIds(chosen.secId);
    if (!ids.length) return null;
    let idx = Number(state.theoryQuizIdx[chosen.secId]) || 0;
    if (idx < 0) idx = 0;
    if (idx >= ids.length) idx = ids.length - 1;
    const qId = ids[idx];
    const item = buildSectionQuizItem(chosen.secId, qId, false);
    if (!item) return null;
    return { secId: chosen.secId, box: chosen.box, idx, total: ids.length, qId, item };
  }

  function updateTheoryQuizKbdFocus() {
    document.querySelectorAll('#view-theory .sec-quiz-box.is-kbd-active').forEach(el => el.classList.remove('is-kbd-active'));
    const ctx = getActiveTheoryQuizContext();
    if (ctx && ctx.box) ctx.box.classList.add('is-kbd-active');
  }

  function bindSectionQuizEvents(box, secId) {
    if (!box) return;
    box.addEventListener('pointerdown', () => {
      state.activeTheoryQuizSecId = secId;
      updateTheoryQuizKbdFocus();
    }, { passive: true });

    box.querySelectorAll('[data-sq-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const curOpen = state.theoryQuizOpen[secId] !== false;
        state.theoryQuizOpen[secId] = !curOpen;
        if (!curOpen) state.activeTheoryQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshSectionQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-sq-view-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cur = state.theoryQuizView[secId] === 'all' ? 'all' : 'single';
        state.theoryQuizView[secId] = cur === 'all' ? 'single' : 'all';
        state.activeTheoryQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshSectionQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-sq-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetIdx = parseInt(btn.dataset.sqIdx, 10) || 0;
        state.theoryQuizIdx[secId] = targetIdx;
        state.theoryQuizOpen[secId] = true;
        state.activeTheoryQuizSecId = secId;
        saveWorkspaceSession(false);
        if (state.theoryQuizView[secId] === 'all') {
          const cardEl = box.querySelector('[data-sq-card="' + secId + ':' + targetIdx + '"]');
          if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          else refreshSectionQuizDom(secId);
        } else {
          refreshSectionQuizDom(secId);
        }
      });
    });

    box.querySelectorAll('[data-sq-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        const delta = parseInt(btn.dataset.sqDelta, 10) || 0;
        const ids = getSectionQuizIds(secId);
        const cur = Number(state.theoryQuizIdx[secId]) || 0;
        const next = Math.min(Math.max(0, cur + delta), Math.max(0, ids.length - 1));
        state.theoryQuizIdx[secId] = next;
        state.activeTheoryQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshSectionQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-sq-flag]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeTheoryQuizSecId = secId;
        toggleFlag(btn.dataset.sqQid);
        refreshSectionQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-sq-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.sqQid;
        const oi = parseInt(btn.dataset.sqOpt, 10);
        const q = Q_BY_ID[qId];
        const item = buildSectionQuizItem(secId, qId, false);
        if (!q || !item || item.submitted) return;
        state.activeTheoryQuizSecId = secId;
        const chosen = item.options[oi];
        const correctOpt = item.options.find(o => o.is_correct);
        const isOk = !!(chosen && chosen.is_correct);
        persistTheoryAnswer(secId, q, chosen ? chosen.text : '', correctOpt ? correctOpt.text : '', isOk);
        refreshSectionQuizDom(secId);
        if (!isOk) {
          showToast('Đã ghi nhận câu ' + qId + ' vào mục “3. Ôn câu sai”!');
        }
      });
    });

    box.querySelectorAll('[data-sq-retry-one]').forEach(btn => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.sqQid;
        state.activeTheoryQuizSecId = secId;
        delete state.theoryDone[secId + ':' + qId];
        delete state.theoryQuizOptionCache[secId + ':' + qId];
        updateGlobalBadges();
        refreshSectionQuizDom(secId);
        apiFetch('/api/theory/clear', {
          method: 'POST',
          body: { sectionId: secId, questionIds: [qId] }
        }).then(res => {
          if (res && res.state) applyServerState(res.state);
          refreshSectionQuizDom(secId);
        }).catch(() => {
          showToast('Chưa đồng bộ được thao tác làm lại câu này.');
        });
      });
    });

    box.querySelectorAll('[data-sq-reset-sec]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ids = getSectionQuizIds(secId);
        if (!ids.length) return;
        openConfirm(
          'Làm lại 10 câu mục này?',
          'Trạng thái đã chọn của 10 câu ôn lý thuyết trong mục này sẽ được đặt lại. Tiến độ Tab 2 (298 câu), danh sách câu sai và lịch sử cũ vẫn được giữ nguyên.',
          'Làm lại 10 câu',
          async () => {
            ids.forEach(id => {
              delete state.theoryDone[secId + ':' + id];
              delete state.theoryQuizOptionCache[secId + ':' + id];
            });
            state.theoryQuizIdx[secId] = 0;
            state.activeTheoryQuizSecId = secId;
            updateGlobalBadges();
            refreshSectionQuizDom(secId);
            saveWorkspaceSession(false);
            try {
              const res = await apiFetch('/api/theory/clear', {
                method: 'POST',
                body: { sectionId: secId, questionIds: ids }
              });
              if (res && res.state) applyServerState(res.state);
              refreshSectionQuizDom(secId);
              showToast('Đã làm mới 10 câu ôn tập của mục này!');
            } catch (err) {
              showToast('Lỗi làm mới tiến độ: ' + err.message);
            }
          }
        );
      });
    });

    box.querySelectorAll('[data-sq-goto-wrong]').forEach(btn => {
      btn.addEventListener('click', () => doSwitchMode('wrong'));
    });
  }

  function refreshSectionQuizDom(secId) {
    const box = document.querySelector('#view-theory [data-sq-box="' + secId + '"]');
    if (box) {
      box.innerHTML = renderSectionQuizInnerHtml(secId);
      bindSectionQuizEvents(box, secId);
    }
    const headPill = document.querySelector('#view-theory [data-sq-head-pill="' + secId + '"]');
    if (headPill) {
      const st = computeSectionQuizStats(secId);
      headPill.textContent = 'Quiz: ' + st.done + '/' + st.total + (st.done >= st.total ? ' ✓' : '');
      headPill.className = 'sec-quiz-head-pill' + (st.done >= st.total ? ' done' : (st.done > 0 ? ' in-progress' : ''));
    }
    updateTheoryQuizKbdFocus();
  }

  function refreshAllVisibleSectionQuizzes() {
    document.querySelectorAll('#view-theory [data-sq-box]').forEach(box => {
      const sid = box.dataset.sqBox;
      if (sid) refreshSectionQuizDom(sid);
    });
  }

  function renderSectionCard(sec, query) {
    const isCollapsed = !!state.theoryCollapsed[sec.id];
    const prioCls = sec.priority === 'high' ? 'prio-high' : (sec.priority === 'medium' ? 'prio-medium' : 'prio-normal');
    const prioBadge = sec.priority === 'high'
      ? '<span class="badge badge-high">★ ' + esc(sec.priority_label || 'Trọng tâm - Hay ra thi nhiều') + '</span>'
      : (sec.priority === 'medium'
        ? '<span class="badge badge-medium">◆ ' + esc(sec.priority_label || 'Nên nắm chắc') + '</span>'
        : '<span class="badge badge-normal">○ ' + esc(sec.priority_label || 'Đọc hiểu bổ trợ') + '</span>');
    const freqCount = sec.exam_frequency && sec.exam_frequency.count ? sec.exam_frequency.count : 0;
    const freqBadge = freqCount > 0 ? '<span class="badge badge-primary">Ra thi: ' + freqCount + ' câu</span>' : '';

    let bodyHtml = '';

    if (sec.definitions && sec.definitions.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Định nghĩa &amp; Khái niệm cốt lõi</div><div class="def-grid">' +
        sec.definitions.map(d => '<div class="def-item"><div class="def-term">' + highlightMatch(d.term, query) + '</div><div class="def-content">' + highlightMatch(d.content, query) + '</div></div>').join('') +
        '</div></div>';
    }

    if (sec.essence && sec.essence.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Bản chất</div><ul class="bullet-list">' +
        sec.essence.map(x => '<li>' + highlightMatch(x, query) + '</li>').join('') + '</ul></div>';
    }

    if (sec.characteristics && sec.characteristics.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Đặc điểm &amp; Nội dung trọng yếu</div><ul class="bullet-list">' +
        sec.characteristics.map(x => '<li>' + highlightMatch(x, query) + '</li>').join('') + '</ul></div>';
    }

    if (sec.roles_and_significance && sec.roles_and_significance.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Vai trò &amp; Ý nghĩa</div><ul class="bullet-list">' +
        sec.roles_and_significance.map(x => '<li>' + highlightMatch(x, query) + '</li>').join('') + '</ul></div>';
    }

    if (sec.historical_milestones && sec.historical_milestones.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Mốc lịch sử cần nhớ</div><div class="milestone-list">' +
        sec.historical_milestones.map(m => '<div class="milestone-row"><div class="milestone-time">' + highlightMatch(m.time, query) + '</div><div>' + highlightMatch(m.event, query) + '</div></div>').join('') +
        '</div></div>';
    }

    if (sec.comparison_tables && sec.comparison_tables.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Bảng so sánh &amp; Hệ thống hóa</div>' +
        sec.comparison_tables.map(t => {
          const ths = (t.headers || []).map(h => '<th>' + highlightMatch(h, query) + '</th>').join('');
          const trs = (t.rows || []).map(r => '<tr>' + r.map(cell => '<td>' + highlightMatch(cell, query) + '</td>').join('') + '</tr>').join('');
          return '<div class="comp-table-title">' + highlightMatch(t.title, query) + '</div><div class="table-wrap"><table class="comp-table"><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div>';
        }).join('') + '</div>';
    }

    if (sec.vietnam_connection && sec.vietnam_connection.length) {
      bodyHtml += '<div class="callout callout-vn"><div class="sec-block-title">Liên hệ thực tiễn Việt Nam</div><ul class="bullet-list">' +
        sec.vietnam_connection.map(x => '<li>' + highlightMatch(x, query) + '</li>').join('') + '</ul></div>';
    }

    if (sec.key_quotes && sec.key_quotes.length) {
      bodyHtml += '<div class="sec-block"><div class="sec-block-title">Trích dẫn kinh điển hay ra thi</div>' +
        sec.key_quotes.map(q => '<div class="quote-card"><div class="quote-text">“' + highlightMatch(q.quote, query) + '”</div><div class="quote-meta">— ' + highlightMatch(q.author, query) + (q.context ? ' · ' + highlightMatch(q.context, query) : '') + '</div></div>').join('') +
        '</div>';
    }

    if (sec.confusing_keywords && sec.confusing_keywords.length) {
      bodyHtml += '<div class="callout callout-confuse"><div class="sec-block-title">Từ khóa dễ gây nhầm lẫn</div>' +
        sec.confusing_keywords.map(c => '<div class="confuse-item"><div class="confuse-pair">' + highlightMatch(c.pair, query) + '</div><div>' + highlightMatch(c.distinction, query) + '</div></div>').join('') +
        '</div>';
    }

    if (sec.exam_notes_and_traps && sec.exam_notes_and_traps.length) {
      bodyHtml += '<div class="callout callout-trap"><div class="sec-block-title">Cảnh báo bẫy &amp; Dạng câu hỏi thường gặp</div><ul class="bullet-list">' +
        sec.exam_notes_and_traps.map(x => '<li>' + highlightMatch(x, query) + '</li>').join('') + '</ul></div>';
    }

    if (sec.source_refs && sec.source_refs.length) {
      bodyHtml += '<div class="source-refs"><span>Nguồn:</span>' + sec.source_refs.map(s => '<span class="src-chip">' + esc(s) + '</span>').join('') + '</div>';
    }

    bodyHtml += renderSectionQuizHtml(sec);

    return '<article class="card sec-card ' + prioCls + (isCollapsed ? ' collapsed' : '') + '" data-sec-id="' + esc(sec.id) + '">' +
      '<div class="sec-head" data-toggle-sec="' + esc(sec.id) + '">' +
        '<div class="sec-title-wrap">' +
          '<div class="sec-badges"><span class="sec-code">' + esc(sec.code) + '</span>' + prioBadge + freqBadge + renderSectionQuizHeadPillHtml(sec.id) + '</div>' +
          '<h3 class="sec-title">' + highlightMatch(sec.title, query) + '</h3>' +
        '</div>' +
        '<svg class="ico sec-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>' +
      '</div>' +
      '<div class="sec-body">' + bodyHtml + '</div>' +
    '</article>';
  }

  function renderTheory() {
    closeNavDrawer();
    updateMobileActionBar();
    const container = document.getElementById('view-theory');
    const query = state.theoryQuery;
    const normQuery = stripDiacritics(query.trim());
    const highOnly = state.prefs.theoryHighOnly;

    let totalHigh = 0, totalSections = 0;
    THEORY.chapters.forEach(ch => ch.sections.forEach(s => {
      totalSections++;
      if (s.priority === 'high') totalHigh++;
    }));

    let sideHtml = '<aside class="card theory-sidebar"><div class="sidebar-title">Điều hướng chương</div><div class="theory-ch-list">';
    sideHtml += '<button class="ch-nav-btn' + (state.theoryChapter === 0 ? ' active' : '') + '" data-th-ch="0">' +
      '<div class="ch-nav-top"><span>Tất cả 7 chương</span><span class="badge badge-primary">' + totalSections + ' mục</span></div>' +
      '<div class="ch-nav-name">Tìm kiếm &amp; tra cứu xuyên suốt toàn môn</div></button>';

    THEORY.chapters.forEach(ch => {
      const highCnt = ch.sections.filter(s => s.priority === 'high').length;
      const active = !normQuery && state.theoryChapter === ch.chapter_number;
      const shortName = ch.title.replace(/^Chương\s+\d+:\s*/i, '');
      sideHtml += '<button class="ch-nav-btn' + (active ? ' active' : '') + '" data-th-ch="' + ch.chapter_number + '">' +
        '<div class="ch-nav-top"><span>Chương ' + ch.chapter_number + '</span><span class="badge badge-high">' + highCnt + ' trọng tâm</span></div>' +
        '<div class="ch-nav-name">' + esc(shortName) + '</div></button>';
    });
    sideHtml += '</div></aside>';

    let mainHtml = '<div>';
    mainHtml += '<div class="card theory-toolbar">' +
      '<div class="search-box">' +
        '<svg class="ico" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
        '<input type="text" class="input" id="theory-search-input" value="' + esc(query) + '" placeholder="Tìm kiếm khái niệm, tác phẩm, mốc năm, từ khóa (có/không dấu)..." />' +
        (query ? '<button class="search-clear" id="btn-clear-search" title="Xóa từ khóa">&times;</button>' : '') +
      '</div>' +
      '<label class="switch-label">' +
        '<input type="checkbox" class="switch-input danger-sw" id="chk-high-only"' + (highOnly ? ' checked' : '') + ' />' +
        '<span class="switch-track"></span>' +
        '<span>Chỉ xem phần Trọng tâm &amp; Hay ra thi (' + totalHigh + '/' + totalSections + ')</span>' +
      '</label>' +
      '<button class="btn btn-sm" id="btn-toggle-collapse-all">Thu gọn / Mở tất cả</button>' +
      '<div class="hl-toolbar-wrap">' +
        '<button type="button" class="btn btn-sm hl-pen-btn' + (state.hlPenOn ? ' active' : '') + '" id="btn-hl-pen-toggle" title="Phím tắt: H — Bật/tắt chế độ bút tô màu như Word: bôi đen là tô ngay">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>' +
          '<span>Bút tô màu (H)</span>' +
          '<span class="badge badge-normal" id="hl-count-badge">0</span>' +
        '</button>' +
        '<div class="hl-swatch-row">' +
          HL_COLORS.map(c =>
            '<button type="button" class="hl-swatch' + (state.hlPenColor === c.key ? ' active' : '') + '" data-hl-pen-color="' + c.key + '" title="Màu bút: ' + c.label + '"></button>'
          ).join('') +
        '</div>' +
        '<button type="button" class="btn btn-xs btn-soft-danger hidden" id="btn-hl-clear-view" title="Xóa các đoạn tô màu đang hiển thị">Xóa màu</button>' +
      '</div>' +
    '</div>';

    const searchAllActive = normQuery.length > 0;
    const targetChapters = (searchAllActive || state.theoryChapter === 0)
      ? THEORY.chapters
      : THEORY.chapters.filter(c => c.chapter_number === state.theoryChapter);

    let renderedSections = 0;
    let contentHtml = '';
    targetChapters.forEach(ch => {
      const matched = ch.sections.filter(sec => {
        if (highOnly && sec.priority !== 'high') return false;
        return sectionMatchesQuery(sec, normQuery);
      });
      if (searchAllActive && matched.length === 0) return;

      const qCountInCh = QUESTIONS.filter(q => q.chapter === ch.chapter_number).length;
      contentHtml += '<div class="card chapter-banner">' +
        '<h2>' + esc(ch.title) + '</h2>' +
        '<div class="chapter-meta">' +
          '<span class="badge badge-primary">Giáo trình tr. ' + esc(ch.textbook_pages) + '</span>' +
          (ch.exam_stats ? '<span class="badge badge-high">Tỷ trọng đề cũ: ' + ch.exam_stats.percentage + '% (' + qCountInCh + ' câu ngân hàng)</span>' : '') +
          '<button class="btn btn-xs btn-soft-primary" data-jump-practice-ch="' + ch.chapter_number + '">Luyện trắc nghiệm Chương ' + ch.chapter_number + ' →</button>' +
        '</div>' +
        '<p class="chapter-overview">' + esc(ch.overview) + '</p>' +
        (ch.exam_stats && ch.exam_stats.summary ? '<div style="font-size:13px;color:var(--text-2);"><strong>Xu hướng ra thi:</strong> ' + esc(ch.exam_stats.summary) + '</div>' : '') +
      '</div>';

      if (matched.length === 0) {
        contentHtml += '<div class="card empty-state"><p>Không có mục nào khớp bộ lọc trong chương này.</p></div>';
      } else {
        matched.forEach(sec => {
          renderedSections++;
          contentHtml += renderSectionCard(sec, query);
        });
      }
    });

    if (searchAllActive) {
      const scopeText = 'Đang tìm kiếm xuyên suốt cả 7 chương cho “' + esc(query) + '”: tìm thấy <strong>' + renderedSections + ' mục</strong>.';
      const backLabel = state.theoryPrevChapter > 0 ? 'Xóa tìm kiếm &amp; về Chương ' + state.theoryPrevChapter : 'Xóa tìm kiếm';
      mainHtml += '<div class="search-scope-bar"><span>' + scopeText + '</span><button class="btn btn-xs" id="btn-exit-search">' + backLabel + '</button></div>';
    }

    if (searchAllActive && renderedSections === 0) {
      contentHtml = '<div class="card empty-state">' +
        '<h3>Không tìm thấy kết quả cho “' + esc(query) + '”</h3>' +
        '<p>Thử rút ngắn từ khóa' + (highOnly ? ' hoặc tắt bộ lọc Trọng tâm.' : '.') + '</p>' +
        (highOnly ? '<button class="btn btn-primary btn-sm" id="btn-disable-high-only">Tắt lọc Trọng tâm để tìm rộng hơn</button>' : '') +
      '</div>';
    }

    mainHtml += contentHtml + '</div>';
    container.innerHTML = '<div class="theory-layout">' + sideHtml + mainHtml + '</div>';

    container.querySelectorAll('[data-th-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        const chNum = parseInt(btn.dataset.thCh, 10);
        state.theoryChapter = chNum;
        if (chNum > 0) state.theoryPrevChapter = chNum;
        state.theoryQuery = '';
        state.theoryScrollY = 0;
        state.theoryLastSectionId = '';
        saveWorkspaceSession(true);
        renderTheory();
        window.scrollTo({ top: 0, behavior: 'auto' });
      });
    });

    const searchInput = document.getElementById('theory-search-input');
    if (searchInput) {
      let debounceTimer = null;
      searchInput.addEventListener('input', () => {
        const val = searchInput.value;
        const pos = searchInput.selectionStart;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          state.theoryQuery = val;
          saveWorkspaceSession(false);
          renderTheory();
          const el = document.getElementById('theory-search-input');
          if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) {} }
        }, 160);
      });
    }
    const clearBtn = document.getElementById('btn-clear-search');
    if (clearBtn) clearBtn.addEventListener('click', () => { state.theoryQuery = ''; saveWorkspaceSession(false); renderTheory(); });
    const exitSearchBtn = document.getElementById('btn-exit-search');
    if (exitSearchBtn) exitSearchBtn.addEventListener('click', () => {
      state.theoryQuery = '';
      if (state.theoryPrevChapter > 0) state.theoryChapter = state.theoryPrevChapter;
      saveWorkspaceSession(true);
      renderTheory();
    });
    const disHighBtn = document.getElementById('btn-disable-high-only');
    if (disHighBtn) disHighBtn.addEventListener('click', () => {
      state.prefs.theoryHighOnly = false;
      savePrefs();
      renderTheory();
    });

    const highChk = document.getElementById('chk-high-only');
    if (highChk) highChk.addEventListener('change', () => {
      state.prefs.theoryHighOnly = highChk.checked;
      savePrefs();
      renderTheory();
    });

    const colAllBtn = document.getElementById('btn-toggle-collapse-all');
    if (colAllBtn) colAllBtn.addEventListener('click', () => {
      const cards = container.querySelectorAll('.sec-card');
      const anyOpen = Array.from(cards).some(c => !c.classList.contains('collapsed'));
      cards.forEach(c => {
        const sid = c.dataset.secId;
        state.theoryCollapsed[sid] = anyOpen;
        c.classList.toggle('collapsed', anyOpen);
      });
      saveWorkspaceSession(false);
    });

    container.querySelectorAll('[data-toggle-sec]').forEach(head => {
      head.addEventListener('click', () => {
        const sid = head.dataset.toggleSec;
        const card = head.closest('.sec-card');
        const next = !card.classList.contains('collapsed');
        state.theoryCollapsed[sid] = next;
        card.classList.toggle('collapsed', next);
        saveWorkspaceSession(false);
      });
    });

    container.querySelectorAll('[data-jump-practice-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.practiceFilter = 'ch' + btn.dataset.jumpPracticeCh;
        syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
        doSwitchMode('practice');
      });
    });

    container.querySelectorAll('[data-sq-box]').forEach(box => {
      bindSectionQuizEvents(box, box.dataset.sqBox);
    });

    const penBtn = document.getElementById('btn-hl-pen-toggle');
    if (penBtn) {
      penBtn.addEventListener('click', toggleHighlightPen);
    }
    container.querySelectorAll('[data-hl-pen-color]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.hlPenColor = btn.dataset.hlPenColor;
        container.querySelectorAll('[data-hl-pen-color]').forEach(s => s.classList.toggle('active', s.dataset.hlPenColor === state.hlPenColor));
        if (!state.hlPenOn) {
          state.hlPenOn = true;
          if (penBtn) penBtn.classList.add('active');
          container.classList.add('hl-pen-active');
        }
      });
    });
    const clearHlBtn = document.getElementById('btn-hl-clear-view');
    if (clearHlBtn) {
      clearHlBtn.addEventListener('click', () => {
        const secIds = Array.from(container.querySelectorAll('.sec-card')).map(c => c.dataset.secId).filter(Boolean);
        const targetCount = state.highlights.filter(h => secIds.includes(h.sectionId)).length;
        if (!targetCount) return;
        openConfirm(
          'Xóa toàn bộ tô màu đang xem?',
          'Sẽ xóa ' + targetCount + ' đoạn tô màu/ghi chú trong các mục đang hiển thị.',
          'Xóa tô màu',
          () => {
            state.highlights = state.highlights.filter(h => !secIds.includes(h.sectionId));
            applyUserHighlightsInTheory();
            secIds.forEach(sid => {
              apiFetch('/api/highlights?section_id=' + encodeURIComponent(sid), { method: 'DELETE' }).catch(() => {});
            });
            showToast('Đã xóa ' + targetCount + ' đoạn tô màu.');
          }
        );
      });
    }

    applyUserHighlightsInTheory();
  }

  /* =====================================================================
     4B. MODE 7: TỔNG ÔN CẤP TỐC 1 GIỜ (19 mục · 100 câu · đồng hồ 60 phút)
  ===================================================================== */
  function formatCramClock(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function updateCramTimerDom() {
    const clockEl = document.getElementById('cram-timer-clock');
    const badgeEl = document.getElementById('cram-timer-badge');
    const barEl = document.getElementById('cram-timer-bar-fill');
    const btnEl = document.getElementById('btn-cram-timer-toggle');
    const remain = Math.max(0, Math.round(Number.isFinite(state.cramRemainSec) ? state.cramRemainSec : 3600));
    if (clockEl) clockEl.textContent = formatCramClock(remain);
    if (badgeEl) {
      badgeEl.classList.toggle('is-running', !!state.cramTimerRunning && remain > 300);
      badgeEl.classList.toggle('is-low', remain <= 300);
    }
    if (barEl) {
      const elapsedPct = Math.min(100, Math.max(0, ((3600 - remain) / 3600) * 100));
      barEl.style.width = elapsedPct.toFixed(1) + '%';
    }
    if (btnEl) {
      btnEl.textContent = state.cramTimerRunning ? 'Tạm dừng' : (remain < 3600 && remain > 0 ? 'Tiếp tục' : 'Bắt đầu 60p');
      btnEl.className = 'btn btn-xs ' + (state.cramTimerRunning ? 'btn-soft-danger' : 'btn-primary');
    }
  }

  function pauseCramTimer() {
    if (cramTimerInterval) {
      clearInterval(cramTimerInterval);
      cramTimerInterval = null;
    }
    state.cramTimerRunning = false;
    cramTimerPersistCounter = 0;
    updateCramTimerDom();
    saveWorkspaceSession(false);
  }

  function startCramTimer() {
    if (state.cramTimerRunning) return;
    if (state.cramRemainSec <= 0) state.cramRemainSec = 3600;
    state.cramTimerRunning = true;
    cramTimerPersistCounter = 0;
    updateCramTimerDom();
    cramTimerInterval = setInterval(() => {
      if (!state.cramTimerRunning) {
        pauseCramTimer();
        return;
      }
      state.cramRemainSec = Math.max(0, (Number(state.cramRemainSec) || 0) - 1);
      cramTimerPersistCounter++;
      updateCramTimerDom();
      if (cramTimerPersistCounter >= 10) {
        cramTimerPersistCounter = 0;
        saveWorkspaceSession(false);
      }
      if (state.cramRemainSec <= 0) {
        pauseCramTimer();
        showToast('Hết 60 phút! Hãy rà lại các câu sai trong mục 3. Ôn câu sai.');
      }
    }, 1000);
  }

  function resetCramTimer() {
    pauseCramTimer();
    state.cramRemainSec = 3600;
    updateCramTimerDom();
    saveWorkspaceSession(true);
    showToast('Đã đặt lại đồng hồ 60:00.');
  }

  function cramSectionMatchesQuery(sec, normQuery) {
    if (!normQuery) return true;
    const parts = [
      sec.code, sec.title,
      ...(sec.key_chips || []),
      ...(sec.core_points || []).map(p => (p.label || '') + ' ' + (p.text || '')),
      ...(sec.quick_traps || []).map(t => (t.vs || '') + ' ' + (t.note || ''))
    ];
    if (sec.quick_table) {
      parts.push(sec.quick_table.title || '');
      parts.push(...(sec.quick_table.headers || []));
      (sec.quick_table.rows || []).forEach(r => parts.push(...r));
    }
    const hay = stripDiacritics(parts.join(' '));
    const tokens = normQuery.split(/\s+/).filter(Boolean);
    return tokens.every(tok => hay.indexOf(tok) !== -1);
  }

  function getCramQuizIds(secId) {
    const sec = CRAM_SEC_BY_ID[secId];
    if (!sec || !Array.isArray(sec.question_ids)) return [];
    return sec.question_ids.filter(id => !!Q_BY_ID[id]);
  }

  function computeCramQuizStats(secId) {
    const ids = getCramQuizIds(secId);
    let done = 0;
    let correct = 0;
    let wrong = 0;
    ids.forEach(id => {
      const p = state.cramDone[secId + ':' + id];
      if (p && p.attempts > 0) {
        done++;
        if (p.correct) correct++;
        else wrong++;
      }
    });
    return { ids, total: ids.length, done, correct, wrong };
  }

  function computeCramChapterStats(ch) {
    let total = 0;
    let done = 0;
    (ch.sections || []).forEach(sec => {
      const st = computeCramQuizStats(sec.id);
      total += st.total;
      done += st.done;
    });
    return { total, done };
  }

  function buildCramQuizItem(secId, qId, forceFreshOptions) {
    const q = Q_BY_ID[qId];
    if (!q) return null;
    const cacheKey = secId + ':' + qId;
    let options;
    if (!forceFreshOptions && Array.isArray(state.cramQuizOptionCache[cacheKey]) && state.cramQuizOptionCache[cacheKey].length === q.options.length) {
      options = state.cramQuizOptionCache[cacheKey];
    } else {
      options = shuffleOptions(q.options);
      state.cramQuizOptionCache[cacheKey] = options;
    }
    const prog = state.cramDone[cacheKey];
    if (prog && prog.attempts > 0) {
      let pickedIdx = -1;
      if (prog.lastSelectedText) {
        pickedIdx = options.findIndex(o => o.text === prog.lastSelectedText);
      }
      if (pickedIdx === -1) {
        pickedIdx = options.findIndex(o => !!o.is_correct === !!prog.correct);
      }
      if (pickedIdx === -1) pickedIdx = 0;
      return { id: qId, options, pickedIdx, submitted: true };
    }
    return { id: qId, options, pickedIdx: null, submitted: false };
  }

  function renderCramQuizQuestionCardHtml(secId, q, item, qIdx, total, showKbdHints, includeResetAll, doneCount) {
    const isFlagged = !!state.flags[q.id];
    const isExtra = q.id.startsWith('TQ');
    let html = '<div class="sec-quiz-qmeta">' +
      '<div class="sec-quiz-qmeta-left">' +
        '<span class="q-num-badge">Câu ' + (qIdx + 1) + ' / ' + total + '</span>' +
        '<span class="badge ' + (isExtra ? 'badge-purple' : 'badge-normal') + '">' + (isExtra ? 'Giáo trình · ' : 'Đề cũ · ') + esc(q.id) + '</span>' +
      '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">' +
        '<button type="button" class="flag-btn' + (isFlagged ? ' flagged' : '') + '" data-cq-flag="' + esc(secId) + '" data-cq-qid="' + esc(q.id) + '">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          (isFlagged ? 'Đã gắn' : 'Đánh dấu') +
        '</button>' +
        (includeResetAll && doneCount > 0 ? '<button type="button" class="btn btn-xs" data-cq-reset-sec="' + esc(secId) + '">Làm lại ' + total + ' câu mục này</button>' : '') +
      '</div>' +
    '</div>' +
    '<p class="sec-quiz-stem">' + esc(q.question) + '</p>' +
    '<div class="sec-quiz-opts">';

    item.options.forEach((opt, oi) => {
      let cls = 'opt-btn';
      if (item.submitted) {
        if (opt.is_correct) cls += ' correct';
        else if (oi === item.pickedIdx) cls += ' wrong';
      }
      html += '<button type="button" class="' + cls + '" data-cq-opt="' + oi + '" data-cq-sec="' + esc(secId) + '" data-cq-qid="' + esc(q.id) + '"' + (item.submitted ? ' disabled' : '') + '>' +
        '<span class="opt-letter">' + LETTERS[oi] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        (showKbdHints ? '<span class="opt-kbd" title="' + OPT_KEY_TITLES[oi] + '">' + OPT_KEY_HINTS[oi] + '</span>' : '') +
      '</button>';
    });
    html += '</div>';

    if (item.submitted) {
      const isOk = !!(item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct);
      const correctIdx = item.options.findIndex(o => o.is_correct);
      html += '<div class="feedback-box ' + (isOk ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="feedback-status">' +
          '<span>' + (isOk ? '✓ Chính xác!' : '✗ Chưa đúng — Đáp án đúng là ' + LETTERS[correctIdx]) + '</span>' +
          '<button type="button" class="btn btn-xs" data-cq-retry-one="' + esc(secId) + '" data-cq-qid="' + esc(q.id) + '">Làm lại câu này</button>' +
        '</div>' +
        '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
        '<div class="feedback-ref"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg><span><strong>Nguồn:</strong> ' + esc(q.source_ref) + '</span></div>' +
        (!isOk ? '<div class="sec-quiz-wrong-note"><span>✗ Đã tự động đưa vào mục “3. Ôn câu sai”</span><button type="button" class="btn btn-xs btn-soft-danger" data-cq-goto-wrong="1">Mở Ôn câu sai →</button></div>' : '') +
      '</div>';
    }
    return html;
  }

  function renderCramQuizHeadPillHtml(secId) {
    const st = computeCramQuizStats(secId);
    if (st.total === 0) return '';
    const cls = st.done >= st.total ? ' done' : (st.done > 0 ? ' in-progress' : '');
    return '<span class="sec-quiz-head-pill' + cls + '" data-cq-head-pill="' + esc(secId) + '">Quiz: ' + st.done + '/' + st.total + (st.done >= st.total ? ' ✓' : '') + '</span>';
  }

  function renderCramQuizInnerHtml(secId) {
    const st = computeCramQuizStats(secId);
    if (st.total === 0) return '';
    const isOpen = state.cramQuizOpen[secId] !== false;
    const viewMode = state.cramQuizView[secId] === 'all' ? 'all' : 'single';
    let idx = Number(state.cramQuizIdx[secId]);
    if (!Number.isFinite(idx) || idx < 0) {
      const firstOpen = st.ids.findIndex(id => !(state.cramDone[secId + ':' + id] && state.cramDone[secId + ':' + id].attempts > 0));
      idx = firstOpen >= 0 ? firstOpen : 0;
      state.cramQuizIdx[secId] = idx;
    }
    if (idx >= st.total) idx = st.total - 1;

    let html = '<div class="sec-quiz-head">' +
      '<div class="sec-quiz-title-group">' +
        '<span class="sec-quiz-title">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>' +
          'Chốt nhanh (' + st.total + ' câu)' +
        '</span>' +
        '<span class="badge ' + (st.done >= st.total ? 'badge-success' : 'badge-primary') + '">' + st.done + '/' + st.total + ' đã làm</span>' +
        (st.correct > 0 ? '<span class="badge badge-success">' + st.correct + ' đúng</span>' : '') +
        (st.wrong > 0 ? '<span class="badge badge-high">' + st.wrong + ' sai</span>' : '') +
      '</div>' +
      '<div class="sec-quiz-controls">' +
        (isOpen ? '<button type="button" class="btn btn-xs btn-soft-primary" data-cq-view-toggle="' + esc(secId) + '">' + (viewMode === 'all' ? 'Xem từng câu' : 'Xem cả ' + st.total + ' câu') + '</button>' : '') +
        (isOpen && viewMode === 'all' && st.done > 0 ? '<button type="button" class="btn btn-xs" data-cq-reset-sec="' + esc(secId) + '">Làm lại</button>' : '') +
        '<button type="button" class="btn btn-xs ' + (isOpen ? '' : 'btn-primary') + '" data-cq-toggle="' + esc(secId) + '">' +
          (isOpen ? 'Thu gọn ▴' : 'Mở câu hỏi ▾') +
        '</button>' +
      '</div>' +
    '</div>';

    html += '<div class="sec-quiz-pills">';
    st.ids.forEach((qid, i) => {
      const p = state.cramDone[secId + ':' + qid];
      let cls = 'sq-pill';
      if (p && p.attempts > 0) cls += p.correct ? ' sq-correct' : ' sq-wrong';
      if (isOpen && viewMode === 'single' && i === idx) cls += ' sq-current';
      if (state.flags[qid]) cls += ' sq-flagged';
      html += '<button type="button" class="' + cls + '" data-cq-jump="' + esc(secId) + '" data-cq-idx="' + i + '" title="Câu ' + (i + 1) + ' (' + esc(qid) + ')">' + (i + 1) + '</button>';
    });
    html += '</div>';

    if (isOpen) {
      if (viewMode === 'all') {
        html += '<div class="sec-quiz-all-list">';
        st.ids.forEach((qid, i) => {
          const q = Q_BY_ID[qid];
          const item = buildCramQuizItem(secId, qid, false);
          if (!q || !item) return;
          const statusCls = item.submitted
            ? ((item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct) ? ' sq-item-correct' : ' sq-item-wrong')
            : '';
          html += '<div class="sec-quiz-all-item' + statusCls + '" data-cq-card="' + esc(secId + ':' + i) + '">' +
            renderCramQuizQuestionCardHtml(secId, q, item, i, st.total, false, false, st.done) +
          '</div>';
        });
        if (st.done >= st.total) {
          html += '<div class="sec-quiz-complete-banner">' +
            '<span>Xong ' + st.done + '/' + st.total + ' câu mục này (' + st.correct + ' đúng · ' + st.wrong + ' sai)!</span>' +
            (st.wrong > 0 ? '<button type="button" class="btn btn-xs btn-soft-danger" data-cq-goto-wrong="1">Ôn lại câu sai →</button>' : '') +
          '</div>';
        }
        html += '</div>';
      } else {
        const qId = st.ids[idx];
        const q = Q_BY_ID[qId];
        const item = buildCramQuizItem(secId, qId, false);
        if (q && item) {
          html += '<div class="sec-quiz-body">' +
            renderCramQuizQuestionCardHtml(secId, q, item, idx, st.total, true, true, st.done);
          if (st.done >= st.total) {
            html += '<div class="sec-quiz-complete-banner">' +
              '<span>Xong ' + st.done + '/' + st.total + ' câu mục này (' + st.correct + ' đúng · ' + st.wrong + ' sai)!</span>' +
              (st.wrong > 0 ? '<button type="button" class="btn btn-xs btn-soft-danger" data-cq-goto-wrong="1">Ôn lại câu sai →</button>' : '') +
            '</div>';
          }
          html += '<div class="sec-quiz-footer">' +
            '<button type="button" class="btn btn-xs" data-cq-nav="' + esc(secId) + '" data-cq-delta="-1"' + (idx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
            '<span class="sec-quiz-kbd-hint">Phím tắt: <kbd>A</kbd>–<kbd>D</kbd> · <kbd>1</kbd>–<kbd>4</kbd> · <kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> · <kbd>Space</kbd> · <kbd>←</kbd><kbd>→</kbd> · <kbd>F</kbd></span>' +
            '<button type="button" class="btn btn-xs btn-primary" data-cq-nav="' + esc(secId) + '" data-cq-delta="1"' + (idx >= st.total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
          '</div></div>';
        }
      }
    }
    return html;
  }

  function renderCramQuizHtml(sec) {
    const st = computeCramQuizStats(sec.id);
    if (st.total === 0) return '';
    return '<div class="sec-quiz-box cram-quiz-box" data-cq-box="' + esc(sec.id) + '">' + renderCramQuizInnerHtml(sec.id) + '</div>';
  }

  function getActiveCramQuizContext() {
    if (state.mode !== 'cram') return null;
    const boxes = Array.from(document.querySelectorAll('#view-cram [data-cq-box]'));
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const centerY = vh / 2;
    const visible = [];
    boxes.forEach(box => {
      const secId = box.dataset.cqBox;
      if (!secId) return;
      const card = box.closest('.sec-card');
      if (card && card.classList.contains('collapsed')) return;
      if (state.cramQuizOpen[secId] === false) return;
      if (state.cramQuizView[secId] === 'all') return;
      const body = box.querySelector('.sec-quiz-body');
      if (!body) return;
      const rect = body.getBoundingClientRect();
      if (rect.height <= 0) return;
      if (rect.bottom > 90 && rect.top < vh - 90) {
        const boxCenter = (rect.top + rect.bottom) / 2;
        visible.push({ secId, box, dist: Math.abs(boxCenter - centerY) });
      }
    });
    if (!visible.length) return null;
    let chosen = visible.find(v => v.secId === state.activeCramQuizSecId);
    if (!chosen) {
      visible.sort((a, b) => a.dist - b.dist);
      chosen = visible[0];
    }
    const ids = getCramQuizIds(chosen.secId);
    if (!ids.length) return null;
    let idx = Number(state.cramQuizIdx[chosen.secId]) || 0;
    if (idx < 0) idx = 0;
    if (idx >= ids.length) idx = ids.length - 1;
    const qId = ids[idx];
    const item = buildCramQuizItem(chosen.secId, qId, false);
    if (!item) return null;
    return { secId: chosen.secId, box: chosen.box, idx, total: ids.length, qId, item };
  }

  function updateCramQuizKbdFocus() {
    document.querySelectorAll('#view-cram .sec-quiz-box.is-kbd-active').forEach(el => el.classList.remove('is-kbd-active'));
    const ctx = getActiveCramQuizContext();
    if (ctx && ctx.box) ctx.box.classList.add('is-kbd-active');
  }

  function updateCramSprintSummaryDom() {
    const el = document.getElementById('cram-stats-summary');
    if (!el) return;
    const st = computeCramGlobalStats();
    el.innerHTML =
      '<span class="badge badge-primary">' + st.done + '/' + st.total + ' câu</span>' +
      '<span class="badge badge-success">' + st.correct + ' đúng</span>' +
      (st.wrong > 0 ? '<span class="badge badge-high">' + st.wrong + ' sai</span>' : '') +
      '<span class="badge badge-normal">' + st.sectionsCompleted + '/' + st.sectionsTotal + ' mục xong</span>';
    document.querySelectorAll('#view-cram [data-cram-ch-pill]').forEach(pill => {
      const chNum = parseInt(pill.dataset.cramChPill, 10);
      const ch = (CRAM_1H.chapters || []).find(c => c.chapter_number === chNum);
      if (!ch) return;
      const cs = computeCramChapterStats(ch);
      pill.textContent = cs.done + '/' + cs.total;
      pill.className = 'badge ' + (cs.total > 0 && cs.done >= cs.total ? 'badge-success' : (cs.done > 0 ? 'badge-primary' : 'badge-normal'));
    });
  }

  function bindCramQuizEvents(box, secId) {
    if (!box) return;
    box.addEventListener('pointerdown', () => {
      state.activeCramQuizSecId = secId;
      updateCramQuizKbdFocus();
    }, { passive: true });

    box.querySelectorAll('[data-cq-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const curOpen = state.cramQuizOpen[secId] !== false;
        state.cramQuizOpen[secId] = !curOpen;
        if (!curOpen) state.activeCramQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshCramQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-cq-view-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cur = state.cramQuizView[secId] === 'all' ? 'all' : 'single';
        state.cramQuizView[secId] = cur === 'all' ? 'single' : 'all';
        state.activeCramQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshCramQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-cq-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetIdx = parseInt(btn.dataset.cqIdx, 10) || 0;
        state.cramQuizIdx[secId] = targetIdx;
        state.cramQuizOpen[secId] = true;
        state.activeCramQuizSecId = secId;
        saveWorkspaceSession(false);
        if (state.cramQuizView[secId] === 'all') {
          const cardEl = box.querySelector('[data-cq-card="' + secId + ':' + targetIdx + '"]');
          if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          else refreshCramQuizDom(secId);
        } else {
          refreshCramQuizDom(secId);
        }
      });
    });

    box.querySelectorAll('[data-cq-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        const delta = parseInt(btn.dataset.cqDelta, 10) || 0;
        const ids = getCramQuizIds(secId);
        const cur = Number(state.cramQuizIdx[secId]) || 0;
        const next = Math.min(Math.max(0, cur + delta), Math.max(0, ids.length - 1));
        state.cramQuizIdx[secId] = next;
        state.activeCramQuizSecId = secId;
        saveWorkspaceSession(false);
        refreshCramQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-cq-flag]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeCramQuizSecId = secId;
        toggleFlag(btn.dataset.cqQid);
        refreshCramQuizDom(secId);
      });
    });

    box.querySelectorAll('[data-cq-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.cqQid;
        const oi = parseInt(btn.dataset.cqOpt, 10);
        const q = Q_BY_ID[qId];
        const item = buildCramQuizItem(secId, qId, false);
        if (!q || !item || item.submitted) return;
        state.activeCramQuizSecId = secId;
        const chosen = item.options[oi];
        const correctOpt = item.options.find(o => o.is_correct);
        const isOk = !!(chosen && chosen.is_correct);
        persistCramAnswer(secId, q, chosen ? chosen.text : '', correctOpt ? correctOpt.text : '', isOk);
        refreshCramQuizDom(secId);
        if (!isOk) showToast('Đã ghi nhận câu ' + qId + ' vào mục “3. Ôn câu sai”!');
      });
    });

    box.querySelectorAll('[data-cq-retry-one]').forEach(btn => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.cqQid;
        state.activeCramQuizSecId = secId;
        delete state.cramDone[secId + ':' + qId];
        delete state.cramQuizOptionCache[secId + ':' + qId];
        updateGlobalBadges();
        refreshCramQuizDom(secId);
        apiFetch('/api/cram/clear', {
          method: 'POST',
          body: { sectionId: secId, questionIds: [qId] }
        }).then(res => {
          if (res && res.state) applyServerState(res.state);
          refreshCramQuizDom(secId);
        }).catch(() => {
          showToast('Chưa đồng bộ được thao tác làm lại câu này.');
        });
      });
    });

    box.querySelectorAll('[data-cq-reset-sec]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ids = getCramQuizIds(secId);
        if (!ids.length) return;
        openConfirm(
          'Làm lại câu hỏi mục này?',
          'Trạng thái đã chọn của ' + ids.length + ' câu chốt nhanh trong mục này sẽ được đặt lại. Tiến độ Tab 1, Tab 2, danh sách câu sai và lịch sử cũ vẫn được giữ nguyên.',
          'Làm lại',
          async () => {
            ids.forEach(id => {
              delete state.cramDone[secId + ':' + id];
              delete state.cramQuizOptionCache[secId + ':' + id];
            });
            state.cramQuizIdx[secId] = 0;
            state.activeCramQuizSecId = secId;
            updateGlobalBadges();
            refreshCramQuizDom(secId);
            saveWorkspaceSession(false);
            try {
              const res = await apiFetch('/api/cram/clear', {
                method: 'POST',
                body: { sectionId: secId, questionIds: ids }
              });
              if (res && res.state) applyServerState(res.state);
              refreshCramQuizDom(secId);
              showToast('Đã làm mới câu hỏi của mục này!');
            } catch (err) {
              showToast('Lỗi làm mới tiến độ: ' + err.message);
            }
          }
        );
      });
    });

    box.querySelectorAll('[data-cq-goto-wrong]').forEach(btn => {
      btn.addEventListener('click', () => doSwitchMode('wrong'));
    });
  }

  function refreshCramQuizDom(secId) {
    const box = document.querySelector('#view-cram [data-cq-box="' + secId + '"]');
    if (box) {
      box.innerHTML = renderCramQuizInnerHtml(secId);
      bindCramQuizEvents(box, secId);
    }
    const headPill = document.querySelector('#view-cram [data-cq-head-pill="' + secId + '"]');
    if (headPill) {
      const st = computeCramQuizStats(secId);
      headPill.textContent = 'Quiz: ' + st.done + '/' + st.total + (st.done >= st.total ? ' ✓' : '');
      headPill.className = 'sec-quiz-head-pill' + (st.done >= st.total ? ' done' : (st.done > 0 ? ' in-progress' : ''));
    }
    updateCramSprintSummaryDom();
    updateCramQuizKbdFocus();
  }

  function refreshAllVisibleCramQuizzes() {
    document.querySelectorAll('#view-cram [data-cq-box]').forEach(box => {
      const sid = box.dataset.cqBox;
      if (sid) refreshCramQuizDom(sid);
    });
  }

  function renderCramCard(sec, query) {
    const isCollapsed = !!state.cramCollapsed[sec.id];
    const prioCls = sec.priority === 'high' ? 'prio-high' : (sec.priority === 'medium' ? 'prio-medium' : 'prio-normal');
    const prioBadge = sec.priority === 'high'
      ? '<span class="badge badge-high">★ Trọng tâm</span>'
      : '<span class="badge badge-medium">◆ Nên nắm chắc</span>';

    let bodyHtml = '';
    if (sec.core_points && sec.core_points.length) {
      bodyHtml += '<ul class="cram-core-list">' +
        sec.core_points.map(p =>
          '<li>' + (p.label ? '<span class="cram-core-label">' + highlightMatch(p.label, query) + ':</span> ' : '') + highlightMatch(p.text, query) + '</li>'
        ).join('') +
      '</ul>';
    }

    if (sec.key_chips && sec.key_chips.length) {
      bodyHtml += '<div class="cram-chips">' +
        sec.key_chips.map(ch => '<span class="cram-chip">' + highlightMatch(ch, query) + '</span>').join('') +
      '</div>';
    }

    if (sec.quick_table && sec.quick_table.rows && sec.quick_table.rows.length) {
      const t = sec.quick_table;
      const ths = (t.headers || []).map(h => '<th>' + highlightMatch(h, query) + '</th>').join('');
      const trs = (t.rows || []).map(r => '<tr>' + r.map(c => '<td>' + highlightMatch(c, query) + '</td>').join('') + '</tr>').join('');
      bodyHtml += '<div class="sec-block" style="margin-top:10px;"><div class="comp-table-title">' + highlightMatch(t.title || '', query) + '</div><div class="table-wrap"><table class="comp-table"><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div></div>';
    }

    if (sec.quick_traps && sec.quick_traps.length) {
      bodyHtml += '<div class="cram-traps"><div class="cram-traps-title">⚡ Bẫy đề thi cần tránh</div>' +
        sec.quick_traps.map(tr =>
          '<div class="cram-trap-row"><span class="cram-trap-vs">' + highlightMatch(tr.vs, query) + ':</span> ' + highlightMatch(tr.note, query) + '</div>'
        ).join('') +
      '</div>';
    }

    bodyHtml += renderCramQuizHtml(sec);

    return '<article class="card sec-card cram-card ' + prioCls + (isCollapsed ? ' collapsed' : '') + '" data-sec-id="' + esc(sec.id) + '">' +
      '<div class="sec-head" data-toggle-cram-sec="' + esc(sec.id) + '">' +
        '<div class="sec-title-wrap">' +
          '<div class="sec-badges">' +
            '<span class="sec-code">' + esc(sec.code) + '</span>' +
            '<span class="cram-time-pill">⏱ ~' + esc(sec.minutes) + ' phút</span>' +
            prioBadge +
            renderCramQuizHeadPillHtml(sec.id) +
          '</div>' +
          '<h3 class="sec-title">' + highlightMatch(sec.title, query) + '</h3>' +
        '</div>' +
        '<svg class="ico sec-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>' +
      '</div>' +
      '<div class="sec-body">' + bodyHtml + '</div>' +
    '</article>';
  }

  function renderCram() {
    closeNavDrawer();
    updateMobileActionBar();
    const container = document.getElementById('view-cram');
    if (!container) return;
    const chapters = (CRAM_1H && Array.isArray(CRAM_1H.chapters)) ? CRAM_1H.chapters : [];
    if (!chapters.length) {
      container.innerHTML = '<div class="card empty-state"><h3>Chưa có dữ liệu Tổng ôn 1h</h3><p>Hãy kiểm tra file cram_1h.json hoặc khởi động lại server Python.</p></div>';
      return;
    }

    const query = state.cramQuery || '';
    const normQuery = stripDiacritics(query.trim());
    const globalStats = computeCramGlobalStats();
    const totalMins = (CRAM_1H.meta && CRAM_1H.meta.total_minutes) || 60;

    let sideHtml = '<aside class="card theory-sidebar"><div class="sidebar-title">Lộ trình 60 phút</div><div class="theory-ch-list">';
    sideHtml += '<button class="ch-nav-btn' + (state.cramChapter === 0 && !normQuery ? ' active' : '') + '" data-cr-ch="0">' +
      '<div class="ch-nav-top"><span>Tất cả 7 chương</span><span class="badge badge-primary">' + totalMins + 'p · ' + globalStats.sectionsTotal + ' mục</span></div>' +
      '<div class="ch-nav-name">Đọc liền mạch toàn bộ (' + globalStats.done + '/' + globalStats.total + ' câu)</div></button>';

    chapters.forEach(ch => {
      const active = !normQuery && state.cramChapter === ch.chapter_number;
      const cs = computeCramChapterStats(ch);
      sideHtml += '<button class="ch-nav-btn' + (active ? ' active' : '') + '" data-cr-ch="' + ch.chapter_number + '">' +
        '<div class="ch-nav-top"><span>Chương ' + ch.chapter_number + ' · ' + ch.minutes + 'p</span>' +
          '<span class="badge ' + (cs.total > 0 && cs.done >= cs.total ? 'badge-success' : (cs.done > 0 ? 'badge-primary' : 'badge-normal')) + '" data-cram-ch-pill="' + ch.chapter_number + '">' + cs.done + '/' + cs.total + '</span>' +
        '</div>' +
        '<div class="ch-nav-name">' + esc(ch.short_title || ch.title) + '</div></button>';
    });
    sideHtml += '</div></aside>';

    const remain = Math.max(0, Math.round(Number.isFinite(state.cramRemainSec) ? state.cramRemainSec : 3600));
    const elapsedPct = Math.min(100, Math.max(0, ((3600 - remain) / 3600) * 100));

    let mainHtml = '<div>';
    mainHtml += '<div class="cram-sprint-bar">' +
      '<div class="cram-sprint-top">' +
        '<div class="cram-timer-group">' +
          '<div class="cram-timer-badge' + (state.cramTimerRunning && remain > 300 ? ' is-running' : '') + (remain <= 300 ? ' is-low' : '') + '" id="cram-timer-badge">' +
            '<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>' +
            '<span class="cram-timer-val" id="cram-timer-clock">' + formatCramClock(remain) + '</span>' +
          '</div>' +
          '<div class="cram-timer-actions">' +
            '<button type="button" class="btn btn-xs ' + (state.cramTimerRunning ? 'btn-soft-danger' : 'btn-primary') + '" id="btn-cram-timer-toggle">' +
              (state.cramTimerRunning ? 'Tạm dừng' : (remain < 3600 && remain > 0 ? 'Tiếp tục' : 'Bắt đầu 60p')) +
            '</button>' +
            '<button type="button" class="btn btn-xs" id="btn-cram-timer-reset">Đặt lại 60p</button>' +
          '</div>' +
        '</div>' +
        '<div class="cram-stats-summary" id="cram-stats-summary">' +
          '<span class="badge badge-primary">' + globalStats.done + '/' + globalStats.total + ' câu</span>' +
          '<span class="badge badge-success">' + globalStats.correct + ' đúng</span>' +
          (globalStats.wrong > 0 ? '<span class="badge badge-high">' + globalStats.wrong + ' sai</span>' : '') +
          '<span class="badge badge-normal">' + globalStats.sectionsCompleted + '/' + globalStats.sectionsTotal + ' mục xong</span>' +
        '</div>' +
      '</div>' +
      '<div class="cram-progress-track"><div class="cram-progress-fill" id="cram-timer-bar-fill" style="width:' + elapsedPct.toFixed(1) + '%;"></div></div>' +
    '</div>';

    mainHtml += '<div class="card theory-toolbar">' +
      '<div class="search-box">' +
        '<svg class="ico" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
        '<input type="text" class="input" id="cram-search-input" value="' + esc(query) + '" placeholder="Tìm nhanh từ khóa, con số, bẫy đề trong bản rút gọn 1 giờ..." />' +
        (query ? '<button class="search-clear" id="btn-cram-clear-search" title="Xóa từ khóa">&times;</button>' : '') +
      '</div>' +
      '<button class="btn btn-sm" id="btn-cram-toggle-collapse-all">Thu gọn / Mở tất cả</button>' +
      '<div class="hl-toolbar-wrap">' +
        '<button type="button" class="btn btn-sm hl-pen-btn' + (state.hlPenOn ? ' active' : '') + '" id="btn-cram-hl-pen-toggle" title="Phím tắt: H — Bật/tắt bút tô màu">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>' +
          '<span>Bút tô màu (H)</span>' +
          '<span class="badge badge-normal" id="cram-hl-count-badge">0</span>' +
        '</button>' +
        '<div class="hl-swatch-row">' +
          HL_COLORS.map(c =>
            '<button type="button" class="hl-swatch' + (state.hlPenColor === c.key ? ' active' : '') + '" data-cram-hl-pen-color="' + c.key + '" title="Màu bút: ' + c.label + '"></button>'
          ).join('') +
        '</div>' +
        '<button type="button" class="btn btn-xs btn-soft-danger hidden" id="btn-cram-hl-clear-view" title="Xóa các đoạn tô màu đang hiển thị">Xóa màu</button>' +
      '</div>' +
    '</div>';

    const searchAllActive = normQuery.length > 0;
    const targetChapters = (searchAllActive || state.cramChapter === 0)
      ? chapters
      : chapters.filter(c => c.chapter_number === state.cramChapter);

    let renderedSections = 0;
    let contentHtml = '';
    targetChapters.forEach(ch => {
      const matched = (ch.sections || []).filter(sec => cramSectionMatchesQuery(sec, normQuery));
      if (searchAllActive && matched.length === 0) return;
      const cs = computeCramChapterStats(ch);
      contentHtml += '<div class="card chapter-banner cram-chapter-banner">' +
        '<h2>' + esc(ch.title) + '</h2>' +
        '<div class="chapter-meta cram-ch-meta">' +
          '<span class="cram-time-pill">⏱ ' + ch.minutes + ' phút</span>' +
          '<span class="badge badge-primary">' + cs.done + '/' + cs.total + ' câu chốt</span>' +
          '<button class="btn btn-xs btn-soft-primary" data-cram-open-full-theory="' + ch.chapter_number + '">Xem bản chi tiết (Tab 1) →</button>' +
        '</div>' +
        '<p class="chapter-overview">' + esc(ch.summary || '') + '</p>' +
      '</div>';

      matched.forEach(sec => {
        renderedSections++;
        contentHtml += renderCramCard(sec, query);
      });
    });

    if (searchAllActive && renderedSections === 0) {
      contentHtml = '<div class="card empty-state">' +
        '<h3>Không tìm thấy kết quả cho “' + esc(query) + '”</h3>' +
        '<p>Thử rút ngắn từ khóa hoặc chuyển sang Tab 1 (Cẩm nang lý thuyết đầy đủ).</p>' +
      '</div>';
    }

    mainHtml += contentHtml + '</div>';
    container.innerHTML = '<div class="theory-layout">' + sideHtml + mainHtml + '</div>';

    container.querySelectorAll('[data-cr-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cramChapter = parseInt(btn.dataset.crCh, 10) || 0;
        state.cramQuery = '';
        state.cramScrollY = 0;
        state.cramLastSectionId = '';
        saveWorkspaceSession(true);
        renderCram();
        window.scrollTo({ top: 0, behavior: 'auto' });
      });
    });

    const tToggle = document.getElementById('btn-cram-timer-toggle');
    if (tToggle) tToggle.addEventListener('click', () => {
      if (state.cramTimerRunning) pauseCramTimer();
      else startCramTimer();
    });
    const tReset = document.getElementById('btn-cram-timer-reset');
    if (tReset) tReset.addEventListener('click', resetCramTimer);

    const searchInput = document.getElementById('cram-search-input');
    if (searchInput) {
      let debounceTimer = null;
      searchInput.addEventListener('input', () => {
        const val = searchInput.value;
        const pos = searchInput.selectionStart;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          state.cramQuery = val;
          saveWorkspaceSession(false);
          renderCram();
          const el = document.getElementById('cram-search-input');
          if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) {} }
        }, 160);
      });
    }
    const clearSearch = document.getElementById('btn-cram-clear-search');
    if (clearSearch) clearSearch.addEventListener('click', () => {
      state.cramQuery = '';
      saveWorkspaceSession(false);
      renderCram();
    });

    const colAllBtn = document.getElementById('btn-cram-toggle-collapse-all');
    if (colAllBtn) colAllBtn.addEventListener('click', () => {
      const cards = container.querySelectorAll('.sec-card');
      const anyOpen = Array.from(cards).some(c => !c.classList.contains('collapsed'));
      cards.forEach(c => {
        const sid = c.dataset.secId;
        state.cramCollapsed[sid] = anyOpen;
        c.classList.toggle('collapsed', anyOpen);
      });
      saveWorkspaceSession(false);
    });

    container.querySelectorAll('[data-toggle-cram-sec]').forEach(head => {
      head.addEventListener('click', () => {
        const sid = head.dataset.toggleCramSec;
        const card = head.closest('.sec-card');
        const next = !card.classList.contains('collapsed');
        state.cramCollapsed[sid] = next;
        card.classList.toggle('collapsed', next);
        saveWorkspaceSession(false);
      });
    });

    container.querySelectorAll('[data-cram-open-full-theory]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.theoryChapter = parseInt(btn.dataset.cramOpenFullTheory, 10) || 1;
        state.theoryPrevChapter = state.theoryChapter;
        state.theoryQuery = '';
        state.theoryScrollY = 0;
        doSwitchMode('theory');
      });
    });

    container.querySelectorAll('[data-cq-box]').forEach(box => {
      bindCramQuizEvents(box, box.dataset.cqBox);
    });

    const penBtn = document.getElementById('btn-cram-hl-pen-toggle');
    if (penBtn) penBtn.addEventListener('click', toggleHighlightPen);
    container.querySelectorAll('[data-cram-hl-pen-color]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.hlPenColor = btn.dataset.cramHlPenColor;
        container.querySelectorAll('[data-cram-hl-pen-color]').forEach(s => s.classList.toggle('active', s.dataset.cramHlPenColor === state.hlPenColor));
        if (!state.hlPenOn) {
          state.hlPenOn = true;
          if (penBtn) penBtn.classList.add('active');
          container.classList.add('hl-pen-active');
        }
      });
    });
    const clearHlBtn = document.getElementById('btn-cram-hl-clear-view');
    if (clearHlBtn) {
      clearHlBtn.addEventListener('click', () => {
        const secIds = Array.from(container.querySelectorAll('.sec-card')).map(c => c.dataset.secId).filter(Boolean);
        const targetCount = state.highlights.filter(h => secIds.includes(h.sectionId)).length;
        if (!targetCount) return;
        openConfirm(
          'Xóa toàn bộ tô màu đang xem?',
          'Sẽ xóa ' + targetCount + ' đoạn tô màu/ghi chú trong các mục đang hiển thị.',
          'Xóa tô màu',
          () => {
            state.highlights = state.highlights.filter(h => !secIds.includes(h.sectionId));
            applyUserHighlightsInContainer(container);
            secIds.forEach(sid => {
              apiFetch('/api/highlights?section_id=' + encodeURIComponent(sid), { method: 'DELETE' }).catch(() => {});
            });
            showToast('Đã xóa ' + targetCount + ' đoạn tô màu.');
          }
        );
      });
    }

    applyUserHighlightsInContainer(container);
    updateCramQuizKbdFocus();
  }

  /* =====================================================================
     5. MODE 2: HỌC & ÔN TẬP
  ===================================================================== */
  function getFilteredPracticeQuestions() {
    let list;
    if (state.practiceFilter === 'all') {
      list = QUESTIONS.slice();
    } else if (state.practiceFilter === 'flagged') {
      list = QUESTIONS.filter(q => !!state.flags[q.id]);
    } else if (state.practiceFilter.startsWith('ch')) {
      const chNum = parseInt(state.practiceFilter.slice(2), 10);
      list = QUESTIONS.filter(q => q.chapter === chNum);
    } else {
      list = QUESTIONS.slice();
    }
    if (state.practiceShuffleOrder) list = fisherYates(list);
    return list;
  }

  function buildHydratedPracticeItem(q, forceFreshOptions) {
    let options;
    if (!forceFreshOptions && Array.isArray(state.practiceOptionCache[q.id]) && state.practiceOptionCache[q.id].length === q.options.length) {
      options = state.practiceOptionCache[q.id];
    } else {
      options = shuffleOptions(q.options);
      state.practiceOptionCache[q.id] = options;
    }

    const prog = state.practiceDone[q.id];
    if (prog && prog.attempts > 0) {
      let pickedIdx = -1;
      if (prog.lastSelectedText) {
        pickedIdx = options.findIndex(o => o.text === prog.lastSelectedText);
      }
      if (pickedIdx === -1) {
        pickedIdx = options.findIndex(o => !!o.is_correct === !!prog.correct);
      }
      if (pickedIdx === -1) pickedIdx = 0;
      return { id: q.id, options, pickedIdx, submitted: true };
    }
    return { id: q.id, options, pickedIdx: null, submitted: false };
  }

  function syncPracticeSession(opts) {
    const options = opts || {};
    const resetOrder = !!options.resetOrder;
    const forceFreshOptions = !!options.forceFreshOptions;
    const filtered = getFilteredPracticeQuestions();

    if (resetOrder || state.practiceList.length === 0) {
      state.practiceList = filtered.map(q => buildHydratedPracticeItem(q, forceFreshOptions));
    } else {
      // Preserve current order when filtering hasn't changed, only hydrate newly answered/cleared items
      const filteredIds = filtered.map(q => q.id);
      const filteredSet = new Set(filteredIds);
      const currentIds = state.practiceList.map(it => it.id);
      const sameSet = !state.practiceShuffleOrder
        ? (currentIds.length === filteredIds.length && currentIds.every((id, i) => id === filteredIds[i]))
        : (currentIds.length === filteredIds.length && currentIds.every(id => filteredSet.has(id)));

      if (sameSet) {
        state.practiceList = state.practiceList.map(it => {
          const q = Q_BY_ID[it.id];
          return q ? buildHydratedPracticeItem(q, forceFreshOptions) : it;
        });
      } else {
        state.practiceList = filtered.map(q => buildHydratedPracticeItem(q, forceFreshOptions));
      }
    }

    // Restore saved position for this filter
    if (state.practiceList.length === 0) {
      state.practiceIdx = 0;
      return;
    }
    const savedQId = state.practicePositions[state.practiceFilter];
    if (savedQId) {
      const foundIdx = state.practiceList.findIndex(it => it.id === savedQId);
      if (foundIdx >= 0) {
        state.practiceIdx = foundIdx;
        return;
      }
    }
    // Otherwise jump to first unanswered question, or 0 if all done
    const firstOpen = state.practiceList.findIndex(it => !it.submitted);
    state.practiceIdx = firstOpen >= 0 ? firstOpen : 0;
    saveCurrentPracticePosition();
  }

  function initPracticeSession() {
    syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
  }

  function countDoneInList(list) {
    let done = 0;
    for (let i = 0; i < list.length; i++) {
      const p = state.practiceDone[list[i].id];
      if (p && p.attempts > 0) done++;
    }
    return done;
  }

  function renderPractice() {
    const container = document.getElementById('view-practice');
    const flagCount = getFlagCount();
    const allDoneCnt = countDoneInList(QUESTIONS);

    let chOptions = '<option value="all"' + (state.practiceFilter === 'all' ? ' selected' : '') + '>Toàn bộ ngân hàng (' + allDoneCnt + '/' + QUESTIONS.length + ' đã làm)</option>';
    for (let c = 1; c <= 7; c++) {
      const chQs = QUESTIONS.filter(q => q.chapter === c);
      const chDone = countDoneInList(chQs);
      chOptions += '<option value="ch' + c + '"' + (state.practiceFilter === 'ch' + c ? ' selected' : '') + '>' + esc(CHAPTER_SHORT[c]) + ' (' + chDone + '/' + chQs.length + ' đã làm)</option>';
    }
    const flaggedQs = QUESTIONS.filter(q => !!state.flags[q.id]);
    const flaggedDone = countDoneInList(flaggedQs);
    chOptions += '<option value="flagged"' + (state.practiceFilter === 'flagged' ? ' selected' : '') + '>★ Chỉ câu đã đánh dấu (' + flaggedDone + '/' + flagCount + ' đã làm)</option>';

    const openCnt = state.practiceList.filter(x => !x.submitted).length;

    let html = '<div class="card filter-bar">' +
      '<div class="filter-group">' +
        '<select class="select" id="practice-filter-select" style="width:auto;min-width:265px;">' + chOptions + '</select>' +
        '<button class="btn btn-sm ' + (state.practiceFilter === 'flagged' ? 'btn-soft-warning' : '') + '" id="btn-practice-flagged-quick">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          'Đã đánh dấu (' + flagCount + ')' +
        '</button>' +
        (state.practiceList.length > 0 && openCnt > 0 ? '<button class="btn btn-sm btn-soft-primary" id="btn-practice-next-unanswered">Tiếp câu chưa làm (' + openCnt + ')</button>' : '') +
      '</div>' +
      '<div class="filter-group">' +
        '<label class="switch-label"><input type="checkbox" class="switch-input" id="chk-practice-shuffle"' + (state.practiceShuffleOrder ? ' checked' : '') + ' /><span class="switch-track"></span><span>Tráo thứ tự câu</span></label>' +
        '<button class="btn btn-sm btn-soft-danger" id="btn-practice-restart">Làm lại mục này</button>' +
      '</div>' +
    '</div>';

    if (state.practiceList.length === 0) {
      html += '<div class="card empty-state">' +
        '<h3>Chưa có câu hỏi nào trong mục lọc này</h3>' +
        '<p>' + (state.practiceFilter === 'flagged' ? 'Bạn chưa đánh dấu câu hỏi nào. Hãy bấm nút “Đánh dấu” trên bất kỳ câu hỏi nào để lưu lại ôn riêng.' : 'Vui lòng chọn bộ lọc khác.') + '</p>' +
        '<button class="btn btn-primary btn-sm" id="btn-practice-show-all">Xem toàn bộ ngân hàng</button>' +
      '</div>';
      container.innerHTML = html;
      bindPracticeFilterEvents();
      const showAll = document.getElementById('btn-practice-show-all');
      if (showAll) showAll.addEventListener('click', () => {
        state.practiceFilter = 'all';
        syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
        saveWorkspaceSession(true);
        renderPractice();
      });
      updateMobileActionBar();
      return;
    }

    if (state.practiceIdx >= state.practiceList.length) state.practiceIdx = state.practiceList.length - 1;
    const item = state.practiceList[state.practiceIdx];
    const q = Q_BY_ID[item.id];
    const isFlagged = !!state.flags[q.id];

    const total = state.practiceList.length;
    const doneCnt = state.practiceList.filter(x => x.submitted).length;
    const rightCnt = state.practiceList.filter(x => x.submitted && x.options[x.pickedIdx] && x.options[x.pickedIdx].is_correct).length;
    const wrongCnt = doneCnt - rightCnt;

    let qHtml = '<div class="card q-card">' +
      '<div class="q-header">' +
        '<div class="q-meta">' +
          '<span class="q-num-badge">Câu ' + (state.practiceIdx + 1) + ' / ' + total + '</span>' +
          '<span class="badge badge-normal">' + esc(q.id) + '</span>' +
          '<span class="badge badge-primary">Chương ' + q.chapter + '</span>' +
          (q.frequency >= 2 ? '<span class="badge badge-high">Xuất hiện ' + q.frequency + ' lần</span>' : '') +
        '</div>' +
        '<button class="flag-btn' + (isFlagged ? ' flagged' : '') + '" id="btn-practice-flag">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          (isFlagged ? 'Đã đánh dấu' : 'Đánh dấu') +
        '</button>' +
      '</div>' +
      '<p class="q-stem">' + esc(q.question) + '</p>' +
      '<div class="opt-list">';

    item.options.forEach((opt, idx) => {
      let cls = 'opt-btn';
      if (item.submitted) {
        if (opt.is_correct) cls += ' correct';
        else if (idx === item.pickedIdx) cls += ' wrong';
      }
      qHtml += '<button class="' + cls + '" data-p-opt="' + idx + '"' + (item.submitted ? ' disabled' : '') + '>' +
        '<span class="opt-letter">' + LETTERS[idx] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        '<span class="opt-kbd" title="' + OPT_KEY_TITLES[idx] + '">' + OPT_KEY_HINTS[idx] + '</span>' +
      '</button>';
    });
    qHtml += '</div>';

    if (item.submitted) {
      const pickedOpt = item.options[item.pickedIdx];
      const isCorrect = pickedOpt && pickedOpt.is_correct;
      const correctIdx = item.options.findIndex(o => o.is_correct);
      qHtml += '<div class="feedback-box ' + (isCorrect ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="feedback-status">' +
          '<span>' + (isCorrect ? '✓ Chính xác!' : '✗ Chưa chính xác — Đáp án đúng là ' + LETTERS[correctIdx] + ' (đã tự động lưu vào “Ôn câu sai” &amp; SQLite)') + '</span>' +
          '<button class="btn btn-xs" id="btn-practice-retry-one">Thử lại câu này (tráo đáp án)</button>' +
        '</div>' +
        '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
        '<div class="feedback-ref"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg><span><strong>Nguồn đối chiếu:</strong> ' + esc(q.source_ref) + '</span></div>' +
      '</div>';
    }

    qHtml += '<div class="q-footer">' +
      '<button class="btn btn-sm mobile-hide-btn" id="btn-p-prev"' + (state.practiceIdx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
      shortcutHintHtml() +
      '<button class="btn btn-primary btn-sm mobile-hide-btn" id="btn-p-next"' + (state.practiceIdx >= total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
    '</div></div>';

    const pct = total > 0 ? Math.round((doneCnt / total) * 100) : 0;
    let navHtml = '<aside class="card nav-panel' + (state.navDrawerOpen ? ' drawer-open' : '') + '">' +
      drawerHeadHtml('Bảng điều hướng (' + doneCnt + '/' + total + ' đã làm)') +
      '<div style="font-weight:700;font-size:14px;margin-bottom:8px;">Bảng điều hướng câu hỏi</div>' +
      '<div class="prog-track"><div class="prog-fill" style="width:' + pct + '%;"></div></div>' +
      '<div class="nav-stats">' +
        '<div class="nav-stat-box"><div class="nav-stat-val">' + doneCnt + '/' + total + '</div><div class="nav-stat-lbl">Đã làm</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--success);">' + rightCnt + '</div><div class="nav-stat-lbl">Đúng</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--danger);">' + wrongCnt + '</div><div class="nav-stat-lbl">Sai</div></div>' +
      '</div>' +
      '<div class="nav-grid">';

    state.practiceList.forEach((x, idx) => {
      let cls = 'nav-cell';
      if (idx === state.practiceIdx) cls += ' current';
      if (x.submitted) {
        const ok = x.options[x.pickedIdx] && x.options[x.pickedIdx].is_correct;
        cls += ok ? ' st-correct' : ' st-wrong';
      }
      if (state.flags[x.id]) cls += ' is-flagged';
      navHtml += '<button class="' + cls + '" data-p-jump="' + idx + '">' + (idx + 1) + '</button>';
    });

    navHtml += '</div>' +
      '<div class="nav-legend">' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--success);"></span>Đúng</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--danger);"></span>Sai</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:#f59e0b;border-radius:50%;"></span>Đánh dấu</span>' +
      '</div>' +
    '</aside>';

    html += '<div class="quiz-workspace">' + qHtml + navHtml + '</div>';
    container.innerHTML = html;

    bindPracticeFilterEvents();
    container.querySelectorAll('[data-p-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (item.submitted) return;
        const idx = parseInt(btn.dataset.pOpt, 10);
        item.pickedIdx = idx;
        item.submitted = true;
        const chosen = item.options[idx];
        const correctOpt = item.options.find(o => o.is_correct);
        const isOk = !!(chosen && chosen.is_correct);
        persistPracticeAnswer('practice', q, chosen ? chosen.text : '', correctOpt ? correctOpt.text : '', isOk);
        renderPractice();
      });
    });

    const retryOne = document.getElementById('btn-practice-retry-one');
    if (retryOne) retryOne.addEventListener('click', () => {
      const freshOpts = shuffleOptions(q.options);
      state.practiceOptionCache[q.id] = freshOpts;
      item.options = freshOpts;
      item.pickedIdx = null;
      item.submitted = false;
      delete state.practiceDone[q.id];
      updateGlobalBadges();
      apiFetch('/api/practice/clear', {
        method: 'POST',
        body: { questionIds: [q.id] }
      }).catch(() => {});
      renderPractice();
    });

    document.getElementById('btn-practice-flag').addEventListener('click', () => {
      toggleFlag(q.id);
      renderPractice();
    });
    document.getElementById('btn-p-prev').addEventListener('click', () => {
      if (state.practiceIdx > 0) {
        state.practiceIdx--;
        saveCurrentPracticePosition();
        saveWorkspaceSession(false);
        renderPractice();
      }
    });
    document.getElementById('btn-p-next').addEventListener('click', () => {
      if (state.practiceIdx < total - 1) {
        state.practiceIdx++;
        saveCurrentPracticePosition();
        saveWorkspaceSession(false);
        renderPractice();
      }
    });
    container.querySelectorAll('[data-p-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.practiceIdx = parseInt(btn.dataset.pJump, 10);
        saveCurrentPracticePosition();
        saveWorkspaceSession(false);
        closeNavDrawer();
        renderPractice();
      });
    });
    bindDrawerCloseButtons(container);
    updateMobileActionBar();
  }

  function bindPracticeFilterEvents() {
    const sel = document.getElementById('practice-filter-select');
    if (sel) sel.addEventListener('change', () => {
      saveCurrentPracticePosition();
      state.practiceFilter = sel.value;
      syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
      saveWorkspaceSession(true);
      renderPractice();
    });
    const quickFlag = document.getElementById('btn-practice-flagged-quick');
    if (quickFlag) quickFlag.addEventListener('click', () => {
      saveCurrentPracticePosition();
      state.practiceFilter = state.practiceFilter === 'flagged' ? 'all' : 'flagged';
      syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
      saveWorkspaceSession(true);
      renderPractice();
    });
    const nextOpenBtn = document.getElementById('btn-practice-next-unanswered');
    if (nextOpenBtn) nextOpenBtn.addEventListener('click', () => {
      const len = state.practiceList.length;
      if (len === 0) return;
      let target = -1;
      for (let step = 1; step <= len; step++) {
        const idx = (state.practiceIdx + step) % len;
        if (!state.practiceList[idx].submitted) { target = idx; break; }
      }
      if (target >= 0) {
        state.practiceIdx = target;
        saveCurrentPracticePosition();
        saveWorkspaceSession(false);
        renderPractice();
      } else {
        showToast('Bạn đã hoàn thành tất cả câu hỏi trong mục lọc này!');
      }
    });
    const shufChk = document.getElementById('chk-practice-shuffle');
    if (shufChk) shufChk.addEventListener('change', () => {
      state.practiceShuffleOrder = shufChk.checked;
      syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
      saveWorkspaceSession(true);
      renderPractice();
      showToast(state.practiceShuffleOrder ? 'Đã tráo thứ tự câu (vẫn giữ nguyên tiến độ đã làm)!' : 'Đã xếp lại thứ tự gốc (vẫn giữ nguyên tiến độ đã làm)!');
    });
    const restartBtn = document.getElementById('btn-practice-restart');
    if (restartBtn) restartBtn.addEventListener('click', () => {
      const targetIds = state.practiceList.map(it => it.id);
      if (targetIds.length === 0) return;
      openConfirm(
        'Làm lại mục này?',
        'Tiến độ đã chọn của ' + targetIds.length + ' câu trong mục đang lọc sẽ được xóa để làm lại từ đầu và tráo mới đáp án. (Lịch sử làm bài trong tab 5 và danh sách Ôn câu sai vẫn được giữ nguyên.)',
        'Làm lại',
        async () => {
          try {
            const res = await apiFetch('/api/practice/clear', {
              method: 'POST',
              body: { questionIds: targetIds }
            });
            if (res && res.state) applyServerState(res.state);
          } catch (_) {
            targetIds.forEach(id => { delete state.practiceDone[id]; });
          }
          targetIds.forEach(id => { delete state.practiceOptionCache[id]; });
          delete state.practicePositions[state.practiceFilter];
          syncPracticeSession({ resetOrder: true, forceFreshOptions: true });
          saveWorkspaceSession(true);
          renderPractice();
          showToast('Đã đặt lại tiến độ mục đang lọc và tráo mới đáp án!');
        }
      );
    });
  }

  /* =====================================================================
     6. MODE 3: ÔN CÂU SAI
  ===================================================================== */
  /* ---------- Mode 6: Tổng ôn 350 câu theo lộ trình SP1035 ---------- */
  function getFilteredTongonQuestions() {
    const f = state.tongonFilter || 'all';
    let list;
    if (f === 'all') list = TONGON_QUESTIONS.slice();
    else if (f === 'stage1') list = TONGON_QUESTIONS.filter(q => q.stage === 1);
    else if (f === 'stage2') list = TONGON_QUESTIONS.filter(q => q.stage === 2);
    else if (f === 'stage3') list = TONGON_QUESTIONS.filter(q => q.stage === 3);
    else if (f === 'flagged') list = TONGON_QUESTIONS.filter(q => !!state.flags[q.id]);
    else if (f.startsWith('ch')) {
      const chNum = parseInt(f.slice(2), 10);
      list = TONGON_QUESTIONS.filter(q => q.chapter === chNum);
    } else {
      list = TONGON_QUESTIONS.slice();
    }
    if (state.tongonShuffleOrder) list = fisherYates(list);
    return list;
  }

  function buildHydratedTongonItem(q, forceFreshOptions) {
    let options;
    if (!forceFreshOptions && Array.isArray(state.tongonOptionCache[q.id]) && state.tongonOptionCache[q.id].length === q.options.length) {
      options = state.tongonOptionCache[q.id];
    } else {
      options = shuffleOptions(q.options);
      state.tongonOptionCache[q.id] = options;
    }
    const prog = state.tongonDone[q.id];
    if (prog && prog.attempts > 0) {
      let pickedIdx = -1;
      if (prog.lastSelectedText) pickedIdx = options.findIndex(o => o.text === prog.lastSelectedText);
      if (pickedIdx === -1) pickedIdx = options.findIndex(o => !!o.is_correct === !!prog.correct);
      if (pickedIdx === -1) pickedIdx = 0;
      return { id: q.id, options, pickedIdx, submitted: true };
    }
    return { id: q.id, options, pickedIdx: null, submitted: false };
  }

  function syncTongonSession(opts) {
    const options = opts || {};
    const resetOrder = !!options.resetOrder;
    const forceFreshOptions = !!options.forceFreshOptions;
    const filtered = getFilteredTongonQuestions();

    if (resetOrder || state.tongonList.length === 0) {
      state.tongonList = filtered.map(q => buildHydratedTongonItem(q, forceFreshOptions));
    } else {
      const filteredIds = filtered.map(q => q.id);
      const filteredSet = new Set(filteredIds);
      const currentIds = state.tongonList.map(it => it.id);
      const sameSet = !state.tongonShuffleOrder
        ? (currentIds.length === filteredIds.length && currentIds.every((id, i) => id === filteredIds[i]))
        : (currentIds.length === filteredIds.length && currentIds.every(id => filteredSet.has(id)));
      if (sameSet) {
        state.tongonList = state.tongonList.map(it => {
          const q = Q_BY_ID[it.id];
          return q ? buildHydratedTongonItem(q, forceFreshOptions) : it;
        });
      } else {
        state.tongonList = filtered.map(q => buildHydratedTongonItem(q, forceFreshOptions));
      }
    }

    if (state.tongonList.length === 0) {
      state.tongonIdx = 0;
      return;
    }
    const savedId = state.tongonPositions[state.tongonFilter];
    if (savedId) {
      const found = state.tongonList.findIndex(it => it.id === savedId);
      if (found >= 0) { state.tongonIdx = found; return; }
    }
    const firstOpen = state.tongonList.findIndex(it => !it.submitted);
    state.tongonIdx = firstOpen >= 0 ? firstOpen : 0;
    saveCurrentTongonPosition();
  }

  function countTongonDone(list) {
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const p = state.tongonDone[list[i].id];
      if (p && p.attempts > 0) n++;
    }
    return n;
  }

  function renderTongon() {
    const container = document.getElementById('view-tongon');
    if (!container) return;

    const flaggedCnt = TONGON_QUESTIONS.filter(q => !!state.flags[q.id]).length;
    const allDone = countTongonDone(TONGON_QUESTIONS);
    const s1List = TONGON_QUESTIONS.filter(q => q.stage === 1);
    const s2List = TONGON_QUESTIONS.filter(q => q.stage === 2);
    const s3List = TONGON_QUESTIONS.filter(q => q.stage === 3);
    const s1Done = countTongonDone(s1List);
    const s2Done = countTongonDone(s2List);
    const s3Done = countTongonDone(s3List);

    let optHtml = '<option value="all"' + (state.tongonFilter === 'all' ? ' selected' : '') + '>Toàn bộ 350 câu (' + allDone + '/' + TONGON_QUESTIONS.length + ' đã làm)</option>';
    optHtml += '<option value="stage1"' + (state.tongonFilter === 'stage1' ? ' selected' : '') + '>Giai đoạn 1: Ch.1–2 (' + s1Done + '/' + s1List.length + ')</option>';
    optHtml += '<option value="stage2"' + (state.tongonFilter === 'stage2' ? ' selected' : '') + '>Giai đoạn 2: Ch.3–4 (' + s2Done + '/' + s2List.length + ')</option>';
    optHtml += '<option value="stage3"' + (state.tongonFilter === 'stage3' ? ' selected' : '') + '>Giai đoạn 3: Ch.5–7 (' + s3Done + '/' + s3List.length + ')</option>';
    optHtml += '<option value="flagged"' + (state.tongonFilter === 'flagged' ? ' selected' : '') + '>★ Câu đã đánh dấu (' + flaggedCnt + ')</option>';
    for (let c = 1; c <= 7; c++) {
      const chList = TONGON_QUESTIONS.filter(q => q.chapter === c);
      optHtml += '<option value="ch' + c + '"' + (state.tongonFilter === 'ch' + c ? ' selected' : '') + '>' + esc(CHAPTER_SHORT[c]) + ' (' + countTongonDone(chList) + '/' + chList.length + ')</option>';
    }

    const total = state.tongonList.length;
    const unansweredCnt = state.tongonList.filter(x => !x.submitted).length;

    let html = '<div class="card filter-bar">' +
      '<div class="filter-group">' +
        '<select class="select" id="tongon-filter-select" style="width:auto;min-width:250px;">' + optHtml + '</select>' +
        '<button class="btn btn-xs' + (state.tongonFilter === 'flagged' ? ' btn-soft-warning' : '') + '" id="btn-to-flagged">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          'Đã đánh dấu (' + flaggedCnt + ')' +
        '</button>' +
        (unansweredCnt > 0 && total > 0 ? '<button class="btn btn-xs btn-soft-primary" id="btn-to-next-open">Tiếp câu chưa làm (' + unansweredCnt + ')</button>' : '') +
        '<button class="btn btn-xs" id="btn-to-audit-toggle">' + (state.tongonAuditOpen ? 'Ẩn đánh giá lộ trình ▴' : 'Đánh giá &amp; lộ trình ▾') + '</button>' +
      '</div>' +
      '<div class="filter-group">' +
        '<label class="switch-label">' +
          '<input type="checkbox" class="switch-input" id="chk-to-shuffle"' + (state.tongonShuffleOrder ? ' checked' : '') + ' />' +
          '<span class="switch-track"></span>' +
          '<span>Tráo thứ tự câu</span>' +
        '</label>' +
        (total > 0 ? '<button class="btn btn-sm btn-danger" id="btn-to-reset-list">Làm lại mục này</button>' : '') +
      '</div>' +
    '</div>';

    if (state.tongonAuditOpen) {
      html += '<div class="tongon-audit-card">' +
        '<div class="tongon-audit-head">' +
          '<span class="tongon-audit-title">Đánh giá &amp; Chuẩn hóa bộ 350 câu theo lộ trình ôn thi SP1035</span>' +
          '<button type="button" class="btn btn-xs" id="btn-to-audit-close">Đóng</button>' +
        '</div>' +
        '<div class="tongon-roadmap-grid">' +
          '<button type="button" class="tongon-stage-pill' + (state.tongonFilter === 'stage1' ? ' active' : '') + '" data-to-stage="stage1"><strong>Giai đoạn 1 · Ch.1–2 (' + s1Done + '/100)</strong>Nền tảng CNXHKH, tiền đề, 3 phát kiến &amp; SMLS GCCN</button>' +
          '<button type="button" class="tongon-stage-pill' + (state.tongonFilter === 'stage2' ? ' active' : '') + '" data-to-stage="stage2"><strong>Giai đoạn 2 · Ch.3–4 (' + s2Done + '/100)</strong>CNXH, TKQĐ, Cương lĩnh 1991/2011, Dân chủ &amp; Nhà nước</button>' +
          '<button type="button" class="tongon-stage-pill' + (state.tongonFilter === 'stage3' ? ' active' : '') + '" data-to-stage="stage3"><strong>Giai đoạn 3 · Ch.5–7 (' + s3Done + '/150)</strong>Cơ cấu XH-GC, Liên minh, Dân tộc – Tôn giáo &amp; Gia đình</button>' +
        '</div>' +
        '<ul class="tongon-audit-list">' +
          '<li><strong>Khớp đáp án gốc:</strong> 350/350 câu (0 câu lệch đáp án, 0 câu trùng lặp), mỗi chương 50 câu.</li>' +
          '<li><strong>Đã chuẩn hóa 13 câu hỏi số thứ tự phương hướng</strong> (Câu 101, 107, 108, 115, 140, 146, 205, 225, 242, 248, 330, 331, 336) sang hỏi bản chất nội dung để phù hợp với thi trắc nghiệm trộn đáp án và tránh lệch thứ tự giữa Slide BK với Giáo trình K-2021.</li>' +
          '<li><strong>Làm mượt 52 câu dẫn “theo slide”</strong> sang văn phong đề thi tự nhiên, riêng <strong>3 câu phân loại đặc thù Slide BK</strong> (Câu 052, 054, 095) giữ ghi chú rõ nguồn kèm <strong>cảnh báo khác biệt giữa Slide BK và Giáo trình K-2021</strong> trong phần giải thích.</li>' +
          '<li><strong>Bổ sung giải thích đầy đủ cho 350/350 câu</strong> (đặc biệt các câu bẫy, tổ hợp (1)-(2)-(3)-(4) và câu đã chuẩn hóa); tiến độ tách riêng khỏi Tab 2 và câu sai tự gom vào Tab 3.</li>' +
        '</ul>' +
      '</div>';
    }

    if (total === 0) {
      html += '<div class="card empty-state">' +
        '<h3>Chưa có câu hỏi nào trong bộ lọc này</h3>' +
        '<p>' + (state.tongonFilter === 'flagged' ? 'Bạn chưa đánh dấu câu nào trong bộ Tổng ôn 350.' : 'Không tìm thấy câu hỏi.') + '</p>' +
        '<button class="btn btn-primary btn-sm" id="btn-to-back-all">Xem toàn bộ 350 câu</button>' +
      '</div>';
      container.innerHTML = html;
      bindTongonTopEvents();
      const bAll = document.getElementById('btn-to-back-all');
      if (bAll) bAll.addEventListener('click', () => {
        state.tongonFilter = 'all';
        syncTongonSession({ resetOrder: true, forceFreshOptions: false });
        saveWorkspaceSession(true);
        renderTongon();
      });
      updateMobileActionBar();
      return;
    }

    if (state.tongonIdx >= total) state.tongonIdx = total - 1;
    const item = state.tongonList[state.tongonIdx];
    const q = Q_BY_ID[item.id];
    const isFlagged = !!state.flags[q.id];

    let doneCnt = 0, rightCnt = 0, wrongCnt = 0;
    state.tongonList.forEach(x => {
      if (x.submitted) {
        doneCnt++;
        if (x.options[x.pickedIdx] && x.options[x.pickedIdx].is_correct) rightCnt++;
        else wrongCnt++;
      }
    });
    const pct = total > 0 ? Math.round((doneCnt / total) * 100) : 0;

    let qHtml = '<div class="card q-card">' +
      '<div class="q-header">' +
        '<div class="q-meta">' +
          '<span class="q-num-badge">Câu ' + (state.tongonIdx + 1) + ' / ' + total + '</span>' +
          '<span class="badge badge-normal">' + esc(q.id) + '</span>' +
          '<span class="badge badge-primary">Chương ' + q.chapter + '</span>' +
          '<span class="badge badge-purple">Giai đoạn ' + q.stage + '</span>' +
          (q.edited_note ? '<span class="badge badge-medium" title="' + esc(q.edited_note) + '">Đã chuẩn hóa</span>' : '') +
        '</div>' +
        '<button class="flag-btn' + (isFlagged ? ' flagged' : '') + '" id="btn-to-flag">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          (isFlagged ? 'Đã đánh dấu' : 'Đánh dấu') +
        '</button>' +
      '</div>' +
      '<p class="q-stem">' + esc(q.question) + '</p>' +
      '<div class="opt-list">';

    item.options.forEach((opt, idx) => {
      let cls = 'opt-btn';
      if (item.submitted) {
        if (opt.is_correct) cls += ' correct';
        else if (idx === item.pickedIdx) cls += ' wrong';
      }
      qHtml += '<button class="' + cls + '" data-to-opt="' + idx + '"' + (item.submitted ? ' disabled' : '') + '>' +
        '<span class="opt-letter">' + LETTERS[idx] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        '<span class="opt-kbd" title="' + OPT_KEY_TITLES[idx] + '">' + OPT_KEY_HINTS[idx] + '</span>' +
      '</button>';
    });
    qHtml += '</div>';

    if (item.submitted) {
      const isCorrect = !!(item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct);
      const correctIdx = item.options.findIndex(o => o.is_correct);
      qHtml += '<div class="feedback-box ' + (isCorrect ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="feedback-status">' +
          '<span>' + (isCorrect ? '✓ Chính xác!' : '✗ Chưa đúng — Đáp án đúng là ' + LETTERS[correctIdx]) + '</span>' +
          '<button class="btn btn-xs" id="btn-to-retry-one">Thử lại câu này</button>' +
        '</div>' +
        '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
        '<div class="feedback-ref"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg><span><strong>Nguồn:</strong> ' + esc(q.source_ref) + '</span></div>' +
        (q.edited_note ? '<div class="tongon-edited-note">✎ ' + esc(q.edited_note) + '</div>' : '') +
        (!isCorrect ? '<div class="sec-quiz-wrong-note"><span>✗ Đã tự động đưa vào mục “3. Ôn câu sai”</span><button type="button" class="btn btn-xs btn-soft-danger" id="btn-to-goto-wrong">Mở Ôn câu sai →</button></div>' : '') +
      '</div>';
    }

    qHtml += '<div class="q-footer">' +
      '<button class="btn btn-sm mobile-hide-btn" id="btn-to-prev"' + (state.tongonIdx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
      shortcutHintHtml() +
      '<button class="btn btn-primary btn-sm mobile-hide-btn" id="btn-to-next"' + (state.tongonIdx >= total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
    '</div></div>';

    let navHtml = '<aside class="card nav-panel' + (state.navDrawerOpen ? ' drawer-open' : '') + '">' +
      drawerHeadHtml('Bảng điều hướng Tổng ôn 350') +
      '<div style="font-weight:700;font-size:14px;margin-bottom:6px;">Bảng điều hướng câu hỏi</div>' +
      '<div class="progress-bar-wrap"><div class="progress-bar-fill" style="width:' + pct + '%;"></div></div>' +
      '<div class="nav-stats">' +
        '<div class="nav-stat-box"><div class="nav-stat-val">' + doneCnt + '/' + total + '</div><div class="nav-stat-lbl">Đã làm</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--success);">' + rightCnt + '</div><div class="nav-stat-lbl">Đúng</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--danger);">' + wrongCnt + '</div><div class="nav-stat-lbl">Sai</div></div>' +
      '</div>' +
      '<div class="nav-grid">';
    state.tongonList.forEach((x, idx) => {
      let cls = 'nav-cell';
      if (idx === state.tongonIdx) cls += ' current';
      if (x.submitted) {
        const ok = x.options[x.pickedIdx] && x.options[x.pickedIdx].is_correct;
        cls += ok ? ' st-correct' : ' st-wrong';
      }
      if (state.flags[x.id]) cls += ' is-flagged';
      navHtml += '<button class="' + cls + '" data-to-jump="' + idx + '">' + (idx + 1) + '</button>';
    });
    navHtml += '</div>' +
      '<div class="nav-legend">' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--success);"></span>Đúng</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--danger);"></span>Sai</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:#f59e0b;border-radius:50%;"></span>Đánh dấu</span>' +
      '</div>' +
    '</aside>';

    html += '<div class="quiz-workspace">' + qHtml + navHtml + '</div>';
    container.innerHTML = html;

    bindTongonTopEvents();
    container.querySelectorAll('[data-to-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (item.submitted) return;
        const idx = parseInt(btn.dataset.toOpt, 10);
        item.pickedIdx = idx;
        item.submitted = true;
        const chosen = item.options[idx];
        const correctOpt = item.options.find(o => o.is_correct);
        const isOk = !!(chosen && chosen.is_correct);
        persistTongonAnswer(q, chosen ? chosen.text : '', correctOpt ? correctOpt.text : '', isOk);
        renderTongon();
        if (!isOk) showToast('Đã ghi nhận câu ' + q.id + ' vào mục “3. Ôn câu sai”!');
      });
    });
    const retryBtn = document.getElementById('btn-to-retry-one');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      delete state.tongonDone[q.id];
      delete state.tongonOptionCache[q.id];
      item.options = shuffleOptions(q.options);
      state.tongonOptionCache[q.id] = item.options;
      item.pickedIdx = null;
      item.submitted = false;
      updateGlobalBadges();
      renderTongon();
      apiFetch('/api/tongon/clear', { method: 'POST', body: { questionIds: [q.id] } }).then(res => {
        if (res && res.state) applyServerState(res.state);
      }).catch(() => {});
    });
    const gotoWrongBtn = document.getElementById('btn-to-goto-wrong');
    if (gotoWrongBtn) gotoWrongBtn.addEventListener('click', () => doSwitchMode('wrong'));
    document.getElementById('btn-to-flag').addEventListener('click', () => {
      toggleFlag(q.id);
      renderTongon();
    });
    document.getElementById('btn-to-prev').addEventListener('click', () => {
      if (state.tongonIdx > 0) {
        state.tongonIdx--;
        saveCurrentTongonPosition();
        saveWorkspaceSession(false);
        renderTongon();
      }
    });
    document.getElementById('btn-to-next').addEventListener('click', () => {
      if (state.tongonIdx < total - 1) {
        state.tongonIdx++;
        saveCurrentTongonPosition();
        saveWorkspaceSession(false);
        renderTongon();
      }
    });
    container.querySelectorAll('[data-to-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tongonIdx = parseInt(btn.dataset.toJump, 10);
        saveCurrentTongonPosition();
        saveWorkspaceSession(false);
        closeNavDrawer();
        renderTongon();
      });
    });
    bindDrawerCloseButtons(container);
    updateMobileActionBar();
  }

  function bindTongonTopEvents() {
    const sel = document.getElementById('tongon-filter-select');
    if (sel) sel.addEventListener('change', () => {
      saveCurrentTongonPosition();
      state.tongonFilter = sel.value;
      syncTongonSession({ resetOrder: true, forceFreshOptions: false });
      saveWorkspaceSession(true);
      renderTongon();
    });
    const flBtn = document.getElementById('btn-to-flagged');
    if (flBtn) flBtn.addEventListener('click', () => {
      saveCurrentTongonPosition();
      state.tongonFilter = state.tongonFilter === 'flagged' ? 'all' : 'flagged';
      syncTongonSession({ resetOrder: true, forceFreshOptions: false });
      saveWorkspaceSession(true);
      renderTongon();
    });
    const nextOpenBtn = document.getElementById('btn-to-next-open');
    if (nextOpenBtn) nextOpenBtn.addEventListener('click', () => {
      const idx = state.tongonList.findIndex(x => !x.submitted);
      if (idx >= 0) {
        state.tongonIdx = idx;
        saveCurrentTongonPosition();
        saveWorkspaceSession(false);
        renderTongon();
      }
    });
    const auditBtn = document.getElementById('btn-to-audit-toggle');
    if (auditBtn) auditBtn.addEventListener('click', () => {
      state.tongonAuditOpen = !state.tongonAuditOpen;
      renderTongon();
    });
    const auditCloseBtn = document.getElementById('btn-to-audit-close');
    if (auditCloseBtn) auditCloseBtn.addEventListener('click', () => {
      state.tongonAuditOpen = false;
      renderTongon();
    });
    document.querySelectorAll('[data-to-stage]').forEach(btn => {
      btn.addEventListener('click', () => {
        saveCurrentTongonPosition();
        state.tongonFilter = btn.dataset.toStage;
        syncTongonSession({ resetOrder: true, forceFreshOptions: false });
        saveWorkspaceSession(true);
        renderTongon();
      });
    });
    const shuf = document.getElementById('chk-to-shuffle');
    if (shuf) shuf.addEventListener('change', () => {
      state.tongonShuffleOrder = shuf.checked;
      syncTongonSession({ resetOrder: true, forceFreshOptions: true });
      saveWorkspaceSession(true);
      renderTongon();
    });
    const resetBtn = document.getElementById('btn-to-reset-list');
    if (resetBtn) resetBtn.addEventListener('click', () => {
      const ids = state.tongonList.map(x => x.id);
      if (!ids.length) return;
      openConfirm(
        'Làm lại bộ câu đang lọc?',
        'Tiến độ làm bài của ' + ids.length + ' câu trong bộ Tổng ôn 350 này sẽ được đặt lại. Tiến độ Tab 2, danh sách câu sai và lịch sử cũ vẫn được giữ nguyên.',
        'Làm lại mục này',
        async () => {
          ids.forEach(id => {
            delete state.tongonDone[id];
            delete state.tongonOptionCache[id];
          });
          state.tongonIdx = 0;
          delete state.tongonPositions[state.tongonFilter];
          syncTongonSession({ resetOrder: true, forceFreshOptions: true });
          updateGlobalBadges();
          renderTongon();
          saveWorkspaceSession(true);
          try {
            const res = await apiFetch('/api/tongon/clear', { method: 'POST', body: { questionIds: ids } });
            if (res && res.state) applyServerState(res.state);
            showToast('Đã đặt lại tiến độ ' + ids.length + ' câu!');
          } catch (err) {
            showToast('Lỗi đặt lại tiến độ: ' + err.message);
          }
        }
      );
    });
  }
  function syncWrongSession(forceReshuffle) {
    const wrongMap = getCombinedWrongMap();
    let ids = Object.keys(wrongMap).filter(id => {
      const q = Q_BY_ID[id];
      if (!q) return false;
      if (state.wrongFilterCh === 'flagged') return !!state.flags[id];
      if (state.wrongFilterCh !== 'all' && q.chapter !== parseInt(state.wrongFilterCh, 10)) return false;
      return true;
    });
    ids.sort((a, b) => (wrongMap[b].count - wrongMap[a].count) || a.localeCompare(b));

    if (forceReshuffle) {
      ids = fisherYates(ids);
      state.wrongList = ids.map(id => ({
        id,
        options: shuffleOptions(Q_BY_ID[id].options),
        pickedIdx: null,
        submitted: false
      }));
      state.wrongIdx = 0;
      return;
    }

    const existingById = Object.create(null);
    state.wrongList.forEach(x => { existingById[x.id] = x; });
    const prevCurrentId = state.wrongList[state.wrongIdx] ? state.wrongList[state.wrongIdx].id : null;

    state.wrongList = ids.map(id => {
      if (existingById[id]) return existingById[id];
      return {
        id,
        options: shuffleOptions(Q_BY_ID[id].options),
        pickedIdx: null,
        submitted: false
      };
    });

    if (prevCurrentId) {
      const newPos = state.wrongList.findIndex(x => x.id === prevCurrentId);
      state.wrongIdx = newPos >= 0 ? newPos : Math.min(state.wrongIdx, Math.max(0, state.wrongList.length - 1));
    } else if (state.wrongPositions[state.wrongFilterCh]) {
      const savedPos = state.wrongList.findIndex(x => x.id === state.wrongPositions[state.wrongFilterCh]);
      state.wrongIdx = savedPos >= 0 ? savedPos : 0;
    } else {
      state.wrongIdx = 0;
    }
    saveCurrentWrongPosition();
  }

  function renderWrong() {
    const container = document.getElementById('view-wrong');
    const wrongMap = getCombinedWrongMap();
    const totalWrongAll = Object.keys(wrongMap).length;
    const examWrongCnt = Object.keys(state.wrongExam).filter(id => !!Q_BY_ID[id]).length;

    const wrongFlaggedCnt = Object.keys(wrongMap).filter(id => Q_BY_ID[id] && !!state.flags[id]).length;
    let chOpts = '<option value="all"' + (state.wrongFilterCh === 'all' ? ' selected' : '') + '>Tất cả các chương (' + totalWrongAll + ' câu sai)</option>';
    chOpts += '<option value="flagged"' + (state.wrongFilterCh === 'flagged' ? ' selected' : '') + '>★ Chỉ câu sai đã đánh dấu (' + wrongFlaggedCnt + ' câu)</option>';
    for (let c = 1; c <= 7; c++) {
      const cnt = Object.keys(wrongMap).filter(id => Q_BY_ID[id] && Q_BY_ID[id].chapter === c).length;
      if (cnt > 0 || state.wrongFilterCh === String(c)) {
        chOpts += '<option value="' + c + '"' + (state.wrongFilterCh === String(c) ? ' selected' : '') + '>Chương ' + c + ' (' + cnt + ' câu sai)</option>';
      }
    }

    let html = '<div class="card filter-bar">' +
      '<div class="filter-group">' +
        '<span class="badge badge-high" style="font-size:13px;padding:5px 11px;">Còn lại: ' + totalWrongAll + ' câu sai</span>' +
        '<select class="select" id="wrong-ch-select" style="width:auto;min-width:220px;">' + chOpts + '</select>' +
      '</div>' +
      '<div class="filter-group">' +
        '<label class="switch-label">' +
          '<input type="checkbox" class="switch-input" id="chk-include-exam-wrongs"' + (state.prefs.includeExamWrongs ? ' checked' : '') + ' />' +
          '<span class="switch-track"></span>' +
          '<span>Gộp thêm câu sai từ Thi thử (' + examWrongCnt + ')</span>' +
        '</label>' +
        (state.wrongList.length > 0 ? '<button class="btn btn-sm" id="btn-wrong-reshuffle">Làm lại &amp; Tráo mới</button>' : '') +
      '</div>' +
    '</div>';

    if (state.wrongList.length === 0) {
      html += '<div class="card empty-state">' +
        '<svg class="ico ico-lg" style="width:48px;height:48px;color:var(--success);" viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>' +
        '<h3>' + (totalWrongAll === 0 ? 'Tuyệt vời! Danh sách câu sai đang trống' : 'Không có câu sai nào trong chương đang lọc') + '</h3>' +
        '<p>' + (totalWrongAll === 0 ? 'Mọi câu làm sai ở chế độ “Học &amp; Ôn tập”, phần “Cẩm nang lý thuyết (10 câu/mục)” (và “Thi thử” nếu bật công tắc gộp thêm ở trên) sẽ tự động được gom về đây để bạn luyện kỹ.' : 'Chọn “Tất cả các chương” để ôn các câu sai còn lại.') + '</p>' +
        '<button class="btn btn-primary btn-sm" id="btn-wrong-goto-practice">Sang chế độ Học &amp; Ôn tập</button>' +
      '</div>';
      container.innerHTML = html;
      bindWrongTopEvents();
      document.getElementById('btn-wrong-goto-practice').addEventListener('click', () => doSwitchMode('practice'));
      updateMobileActionBar();
      return;
    }

    if (state.wrongIdx >= state.wrongList.length) state.wrongIdx = state.wrongList.length - 1;
    const item = state.wrongList[state.wrongIdx];
    const q = Q_BY_ID[item.id];
    const wInfo = wrongMap[q.id] || { count: 1, practiceCount: 1, examCount: 0 };
    const isFlagged = !!state.flags[q.id];
    const total = state.wrongList.length;

    let wSourceDetail = 'Sai ' + wInfo.count + ' lần';
    if (wInfo.practiceCount > 0 && wInfo.examCount > 0) {
      wSourceDetail += ' (Ôn tập: ' + wInfo.practiceCount + ', Thi thử: ' + wInfo.examCount + ')';
    } else if (wInfo.examCount > 0 && wInfo.practiceCount === 0) {
      wSourceDetail += ' (Thi thử)';
    }

    const isTheoryExtra = !!(q.section_id || q.id.startsWith('TQ'));
    const isTongon = q.id.startsWith('TO');
    let qHtml = '<div class="card q-card">' +
      '<div class="q-header">' +
        '<div class="q-meta">' +
          '<span class="q-num-badge">Câu sai ' + (state.wrongIdx + 1) + ' / ' + total + '</span>' +
          '<span class="badge badge-high">' + esc(wSourceDetail) + '</span>' +
          (isTheoryExtra ? '<span class="badge badge-purple">Ôn lý thuyết' + (q.section_code ? ' · Mục ' + esc(q.section_code) : '') + '</span>' : '') +
          (isTongon ? '<span class="badge badge-medium">Tổng ôn 350</span>' : '') +
          '<span class="badge badge-normal">' + esc(q.id) + '</span>' +
          '<span class="badge badge-primary">Chương ' + q.chapter + '</span>' +
        '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          (isTheoryExtra && q.section_id ? '<button class="btn btn-xs btn-soft-primary" id="btn-wrong-goto-theory">Xem lại lý thuyết</button>' : '') +
          '<button class="flag-btn' + (isFlagged ? ' flagged' : '') + '" id="btn-wrong-flag">' +
            '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
            (isFlagged ? 'Đã đánh dấu' : 'Đánh dấu') +
          '</button>' +
          '<button class="btn btn-xs btn-success" id="btn-wrong-master-top">✓ Đã thuộc / Xóa khỏi danh sách sai</button>' +
        '</div>' +
      '</div>' +
      '<p class="q-stem">' + esc(q.question) + '</p>' +
      '<div class="opt-list">';

    item.options.forEach((opt, idx) => {
      let cls = 'opt-btn';
      if (item.submitted) {
        if (opt.is_correct) cls += ' correct';
        else if (idx === item.pickedIdx) cls += ' wrong';
      }
      qHtml += '<button class="' + cls + '" data-w-opt="' + idx + '"' + (item.submitted ? ' disabled' : '') + '>' +
        '<span class="opt-letter">' + LETTERS[idx] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        '<span class="opt-kbd" title="' + OPT_KEY_TITLES[idx] + '">' + OPT_KEY_HINTS[idx] + '</span>' +
      '</button>';
    });
    qHtml += '</div>';

    if (item.submitted) {
      const isCorrect = item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct;
      const correctIdx = item.options.findIndex(o => o.is_correct);
      qHtml += '<div class="feedback-box ' + (isCorrect ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="feedback-status">' +
          '<span>' + (isCorrect ? '✓ Bạn đã làm đúng lại câu này!' : '✗ Vẫn chưa đúng — Đáp án chuẩn là ' + LETTERS[correctIdx]) + '</span>' +
          '<button class="btn btn-xs" id="btn-wrong-retry-one">Làm lại câu này</button>' +
        '</div>' +
        '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
        '<div class="feedback-ref"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg><span><strong>Nguồn:</strong> ' + esc(q.source_ref) + '</span></div>' +
        (isCorrect ? '<div class="mastered-prompt"><span>Bạn đã nắm được câu này rồi! Gỡ khỏi danh sách câu sai?</span><button class="btn btn-success btn-sm" id="btn-wrong-master-suggest">✓ Gỡ khỏi danh sách sai</button></div>' : '') +
      '</div>';
    }

    qHtml += '<div class="q-footer">' +
      '<button class="btn btn-sm mobile-hide-btn" id="btn-w-prev"' + (state.wrongIdx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
      shortcutHintHtml() +
      '<button class="btn btn-primary btn-sm mobile-hide-btn" id="btn-w-next"' + (state.wrongIdx >= total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
    '</div></div>';

    let navHtml = '<aside class="card nav-panel' + (state.navDrawerOpen ? ' drawer-open' : '') + '">' +
      drawerHeadHtml('Danh sách câu sai (' + total + ')') +
      '<div style="font-weight:700;font-size:14px;margin-bottom:10px;">Danh sách câu sai (' + total + ')</div>' +
      '<div class="nav-grid">';
    state.wrongList.forEach((x, idx) => {
      let cls = 'nav-cell';
      if (idx === state.wrongIdx) cls += ' current';
      if (x.submitted) {
        const ok = x.options[x.pickedIdx] && x.options[x.pickedIdx].is_correct;
        cls += ok ? ' st-correct' : ' st-wrong';
      }
      if (state.flags[x.id]) cls += ' is-flagged';
      navHtml += '<button class="' + cls + '" data-w-jump="' + idx + '">' + (idx + 1) + '</button>';
    });
    navHtml += '</div>' +
      '<div class="nav-legend">' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--success);"></span>Đúng lại</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--danger);"></span>Sai lại</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:#f59e0b;border-radius:50%;"></span>Đánh dấu</span>' +
      '</div>' +
    '</aside>';

    html += '<div class="quiz-workspace">' + qHtml + navHtml + '</div>';
    container.innerHTML = html;

    bindWrongTopEvents();
    container.querySelectorAll('[data-w-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (item.submitted) return;
        const idx = parseInt(btn.dataset.wOpt, 10);
        item.pickedIdx = idx;
        item.submitted = true;
        const chosen = item.options[idx];
        const correctOpt = item.options.find(o => o.is_correct);
        const isOk = !!(chosen && chosen.is_correct);
        persistPracticeAnswer('wrong', q, chosen ? chosen.text : '', correctOpt ? correctOpt.text : '', isOk);
        renderWrong();
      });
    });

    const masterHandler = () => {
      removeWrong(q.id);
      syncWrongSession(false);
      renderWrong();
      showToast('Đã xóa ' + q.id + ' khỏi danh sách câu sai!');
    };
    document.getElementById('btn-wrong-master-top').addEventListener('click', masterHandler);
    const suggestBtn = document.getElementById('btn-wrong-master-suggest');
    if (suggestBtn) suggestBtn.addEventListener('click', masterHandler);

    const retryBtn = document.getElementById('btn-wrong-retry-one');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      item.options = shuffleOptions(q.options);
      item.pickedIdx = null;
      item.submitted = false;
      renderWrong();
    });

    const gotoThBtn = document.getElementById('btn-wrong-goto-theory');
    if (gotoThBtn) gotoThBtn.addEventListener('click', () => {
      state.theoryChapter = q.chapter;
      state.theoryPrevChapter = q.chapter;
      state.theoryQuery = '';
      state.theoryCollapsed[q.section_id] = false;
      state.theoryQuizOpen[q.section_id] = true;
      state.theoryScrollY = 0;
      state.theoryLastSectionId = q.section_id;
      doSwitchMode('theory', { skipScrollTop: true });
      requestAnimationFrame(() => {
        const el = document.querySelector('#view-theory [data-sec-id="' + q.section_id + '"]');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    document.getElementById('btn-wrong-flag').addEventListener('click', () => {
      toggleFlag(q.id);
      renderWrong();
    });
    document.getElementById('btn-w-prev').addEventListener('click', () => {
      if (state.wrongIdx > 0) {
        state.wrongIdx--;
        saveCurrentWrongPosition();
        saveWorkspaceSession(false);
        renderWrong();
      }
    });
    document.getElementById('btn-w-next').addEventListener('click', () => {
      if (state.wrongIdx < total - 1) {
        state.wrongIdx++;
        saveCurrentWrongPosition();
        saveWorkspaceSession(false);
        renderWrong();
      }
    });
    container.querySelectorAll('[data-w-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.wrongIdx = parseInt(btn.dataset.wJump, 10);
        saveCurrentWrongPosition();
        saveWorkspaceSession(false);
        closeNavDrawer();
        renderWrong();
      });
    });
    bindDrawerCloseButtons(container);
    updateMobileActionBar();
  }

  function bindWrongTopEvents() {
    const sel = document.getElementById('wrong-ch-select');
    if (sel) sel.addEventListener('change', () => {
      saveCurrentWrongPosition();
      state.wrongFilterCh = sel.value;
      state.wrongList = [];
      syncWrongSession(false);
      saveWorkspaceSession(true);
      renderWrong();
    });
    const chk = document.getElementById('chk-include-exam-wrongs');
    if (chk) chk.addEventListener('change', () => {
      state.prefs.includeExamWrongs = chk.checked;
      savePrefs();
      updateGlobalBadges();
      syncWrongSession(false);
      renderWrong();
    });
    const reshuf = document.getElementById('btn-wrong-reshuffle');
    if (reshuf) reshuf.addEventListener('click', () => {
      syncWrongSession(true);
      renderWrong();
      showToast('Đã tráo lại danh sách câu sai và đáp án!');
    });
  }

  /* =====================================================================
     7. MODE 4: THI THỬ (Bộ đề cố định + Ngẫu nhiên siêu tráo + Xem lại lịch sử)
  ===================================================================== */
  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function pauseExamTimer() {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
  }

  function resumeExamTimer() {
    pauseExamTimer();
    if (!state.activeExam || !state.activeExam.timerOn || state.examScreen !== 'running') return;
    state.timerInterval = setInterval(() => {
      if (!state.activeExam || state.examScreen !== 'running') { pauseExamTimer(); return; }
      state.activeExam.remainSec -= 1;
      state.timerPersistCounter = (state.timerPersistCounter || 0) + 1;
      if (state.timerPersistCounter >= 5) {
        state.timerPersistCounter = 0;
        saveExamDraft(false);
      }
      const clockEl = document.getElementById('exam-clock-val');
      const pillEl = document.getElementById('exam-timer-pill');
      if (clockEl) clockEl.textContent = formatClock(state.activeExam.remainSec);
      if (pillEl) pillEl.classList.toggle('low', state.activeExam.remainSec <= 120);
      if (state.activeExam.remainSec <= 0) {
        pauseExamTimer();
        showToast('Hết giờ làm bài! Hệ thống tự động nộp bài.');
        submitActiveExam();
      }
    }, 1000);
  }

  function startFixedExam(setIndex, padRemainder) {
    const set = FIXED_SETS.find(s => s.index === setIndex);
    if (!set) return;
    const items = [];
    set.questionIds.forEach(id => {
      const q = Q_BY_ID[id];
      items.push({ id, options: shuffleOptions(q.options), pickedIdx: null, isPad: false });
    });
    let title = set.title + ' (' + set.questionIds.length + ' câu)';
    if (set.isRemainder && padRemainder && set.padIds.length > 0) {
      set.padIds.forEach(id => {
        const q = Q_BY_ID[id];
        items.push({ id, options: shuffleOptions(q.options), pickedIdx: null, isPad: true });
      });
      title = set.title + ' (' + set.questionIds.length + ' câu gốc + ' + set.padIds.length + ' câu bù = 40 câu)';
    }
    launchExam({
      title,
      fixedIndex: set.index,
      isPadded: !!(set.isRemainder && padRemainder),
      questions: items
    });
  }

  function startRandomExam() {
    const pool = QUESTIONS.filter(q => state.randomChapters.indexOf(q.chapter) !== -1);
    if (pool.length === 0) {
      showToast('Hãy chọn ít nhất 1 chương để tạo đề ngẫu nhiên!');
      return;
    }
    const randInputEl = document.getElementById('input-rand-count');
    const rawVal = randInputEl ? parseInt(randInputEl.value, 10) : parseInt(state.randomCount, 10);
    const reqCount = isNaN(rawVal)
      ? Math.min(40, pool.length)
      : Math.max(1, Math.min(pool.length, rawVal));
    state.randomCount = reqCount;
    if (!isNaN(rawVal) && rawVal > pool.length) {
      showToast('Số câu yêu cầu (' + rawVal + ') vượt ngân hàng khả dụng — đã tự điều chỉnh về ' + pool.length + ' câu.');
    }
    const picked = fisherYates(pool).slice(0, reqCount);
    const items = picked.map(q => ({
      id: q.id,
      options: shuffleOptions(q.options),
      pickedIdx: null,
      isPad: false
    }));
    const chDesc = state.randomChapters.length === 7 ? 'Tất cả 7 chương' : 'Ch.' + state.randomChapters.join(',');
    launchExam({
      title: 'Đề Ngẫu nhiên (' + reqCount + ' câu · ' + chDesc + ')',
      fixedIndex: null,
      isPadded: false,
      questions: items
    });
  }

  function launchExam(cfg) {
    const totalSec = Math.max(300, cfg.questions.length * 60);
    state.activeExam = {
      id: 'EX_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      title: cfg.title,
      fixedIndex: cfg.fixedIndex,
      isPadded: cfg.isPadded,
      questions: cfg.questions,
      currentIdx: 0,
      timerOn: state.prefs.examTimerOn,
      totalSec: totalSec,
      remainSec: totalSec,
      startedAt: Date.now(),
      finishedAt: null,
      elapsedSec: 0,
      reviewFilter: 'all',
      fromHistory: false
    };
    state.examScreen = 'running';
    updateGlobalBadges();
    saveExamDraft(true);
    saveWorkspaceSession(true);
    renderExam();
    if (state.activeExam.timerOn) resumeExamTimer();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function openHistoryExamReview(examId) {
    try {
      const detail = await apiFetch('/api/exams/' + encodeURIComponent(examId));
      if (!detail || !Array.isArray(detail.questions) || detail.questions.length === 0) {
        showToast('Bản ghi đề thi này không có dữ liệu chi tiết câu hỏi (có thể nhập từ file sao lưu cũ).');
        return;
      }
      state.activeExam = {
        id: detail.examUid || ('DB_' + detail.id),
        dbId: detail.id,
        title: detail.title,
        fixedIndex: detail.fixedIndex,
        isPadded: detail.isPadded,
        questions: detail.questions.map(x => ({
          id: x.id,
          options: x.options,
          pickedIdx: x.pickedIdx,
          isPad: !!x.isPad
        })),
        startedAt: detail.startedAt ? new Date(detail.startedAt).getTime() : Date.now(),
        finishedAt: detail.finishedAt ? new Date(detail.finishedAt).getTime() : Date.now(),
        elapsedSec: detail.elapsedSec || 0,
        displayDate: detail.date,
        result: {
          correct: detail.correct,
          wrong: detail.wrong,
          blank: detail.blank,
          total: detail.total,
          score: detail.score
        },
        reviewFilter: detail.wrong > 0 ? 'wrong' : (detail.blank > 0 ? 'blank' : 'all'),
        fromHistory: true
      };
      state.examScreen = 'review';
      doSwitchMode('exam');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast('Không thể tải chi tiết bài thi: ' + err.message);
    }
  }

  async function submitActiveExam() {
    if (!state.activeExam) return;
    pauseExamTimer();
    const ex = state.activeExam;
    ex.finishedAt = Date.now();
    const elapsedSec = Math.max(1, Math.round((ex.finishedAt - ex.startedAt) / 1000));
    ex.elapsedSec = elapsedSec;

    let correct = 0, wrong = 0, blank = 0;
    ex.questions.forEach(item => {
      if (item.pickedIdx === null) {
        blank++;
      } else if (item.options[item.pickedIdx] && item.options[item.pickedIdx].is_correct) {
        correct++;
      } else {
        wrong++;
      }
    });
    const total = ex.questions.length;
    const score = Number(((correct / total) * 10).toFixed(2));
    ex.result = { correct, wrong, blank, total, score };
    ex.reviewFilter = wrong > 0 ? 'wrong' : (blank > 0 ? 'blank' : 'all');
    ex.fromHistory = false;

    const payload = {
      examUid: ex.id,
      title: ex.title,
      fixedIndex: ex.fixedIndex,
      isPadded: !!ex.isPadded,
      elapsedSec: elapsedSec,
      startedAt: new Date(ex.startedAt).toISOString(),
      finishedAt: new Date(ex.finishedAt).toISOString(),
      displayDate: new Date().toLocaleString('vi-VN'),
      questions: ex.questions.map(it => ({
        id: it.id,
        options: it.options.map(o => ({ text: o.text, pin_last: !!o.pin_last, is_correct: !!o.is_correct })),
        pickedIdx: it.pickedIdx,
        isPad: !!it.isPad
      }))
    };

    try {
      const res = await apiFetch('/api/exams', { method: 'POST', body: payload });
      if (res && res.examId) ex.dbId = res.examId;
      if (res && res.state) applyServerState(res.state);
      showToast('Đã lưu kết quả &amp; chi tiết bài thi vào bộ nhớ thiết bị!'.replace('&amp;', '&'));
    } catch (err) {
      showToast('Lưu bài thi vào bộ nhớ thiết bị thất bại: ' + err.message);
    }

    clearExamDraft();
    state.examScreen = 'review';
    updateGlobalBadges();
    renderExam();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderExam() {
    const container = document.getElementById('view-exam');
    if (state.examScreen === 'running' && state.activeExam) {
      renderExamRunning(container);
    } else if (state.examScreen === 'review' && state.activeExam) {
      renderExamReview(container);
    } else {
      renderExamLobby(container);
    }
  }

  function renderExamLobby(container) {
    closeNavDrawer();
    updateMobileActionBar();
    const fullSetsCount = FIXED_SETS.filter(s => !s.isRemainder).length;
    const remSet = FIXED_SETS.find(s => s.isRemainder);

    let html = '<div class="card card-pad">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
        '<div>' +
          '<h2 style="margin:0 0 4px;font-size:18px;">Phân hệ A — Bộ đề cố định (Không trùng lặp)</h2>' +
          '<div style="font-size:13.5px;color:var(--text-2);">Toàn bộ <strong>' + QUESTIONS.length + ' câu</strong> được chia thành <strong>' + fullSetsCount + ' bộ đề 40 câu hoàn toàn không trùng nhau</strong>' +
            (remSet ? ' + <strong>Đề ' + remSet.index + ' (' + remSet.questionIds.length + ' câu còn lại)</strong>.' : '.') +
            ' Vị trí đáp án A/B/C/D vẫn được tráo mới mỗi lượt thi.</div>' +
        '</div>' +
        '<label class="switch-label"><input type="checkbox" class="switch-input" id="chk-lobby-timer"' + (state.prefs.examTimerOn ? ' checked' : '') + ' /><span class="switch-track"></span><span>Đồng hồ đếm ngược</span></label>' +
      '</div>' +
      '<div class="exam-grid">';

    FIXED_SETS.forEach(set => {
      const rec = state.fixedScores[String(set.index)];
      const scoreHtml = rec
        ? '<div class="exam-score-box"><span>Điểm cao nhất (' + rec.attempts + ' lượt)</span><span class="exam-score-val">' + rec.bestScore.toFixed(2) + ' / 10</span></div>'
        : '<div class="exam-score-box"><span style="color:var(--text-3);">Trạng thái</span><span class="badge badge-normal">Chưa làm</span></div>';

      const padHtml = set.isRemainder
        ? '<label style="display:flex;align-items:flex-start;gap:7px;font-size:12.5px;color:var(--text-2);cursor:pointer;background:var(--warning-soft);border:1px solid var(--warning-border);padding:8px 10px;border-radius:8px;">' +
            '<input type="checkbox" id="chk-pad-remainder" style="margin-top:2px;accent-color:var(--warning);"' + (state.prefs.padRemainderSet ? ' checked' : '') + ' />' +
            '<span>Bù thêm <strong>' + set.padIds.length + ' câu ít xuất hiện nhất</strong> cho đủ 40 câu (có gắn nhãn phân biệt)</span>' +
          '</label>'
        : '';

      const btnLabel = set.isRemainder
        ? (state.prefs.padRemainderSet ? 'Thi Đề ' + set.index + ' (40 câu - có bù)' : 'Thi Đề ' + set.index + ' (' + set.questionIds.length + ' câu gốc)')
        : (rec ? 'Thi lại Đề ' + set.index : 'Bắt đầu Đề ' + set.index);

      html += '<div class="card exam-set-card">' +
        '<div>' +
          '<div class="exam-set-head">' +
            '<h3 class="exam-set-title">' + esc(set.title) + '</h3>' +
            '<span class="badge ' + (set.isRemainder ? 'badge-medium' : 'badge-primary') + '">' + set.questionIds.length + ' câu' + (set.isRemainder ? ' dư' : '') + '</span>' +
          '</div>' +
          '<div class="exam-set-meta">' + (set.isRemainder ? 'Phần câu còn lại không trùng với Đề 1–' + fullSetsCount : 'Phân bổ đều 7 chương · 0 câu trùng lặp') + '</div>' +
        '</div>' +
        padHtml +
        scoreHtml +
        '<button class="btn btn-primary btn-sm" data-start-fixed="' + set.index + '">' + esc(btnLabel) + '</button>' +
      '</div>';
    });

    html += '</div></div>';

    const availPool = QUESTIONS.filter(q => state.randomChapters.indexOf(q.chapter) !== -1).length;
    const safeCount = Math.min(Math.max(1, state.randomCount), Math.max(1, availPool));
    if (availPool > 0 && state.randomCount > availPool) state.randomCount = availPool;

    html += '<div class="card random-panel">' +
      '<h2 style="margin:0 0 4px;font-size:18px;">Phân hệ B — Chế độ Ngẫu nhiên (Siêu tráo câu)</h2>' +
      '<div style="font-size:13.5px;color:var(--text-2);margin-bottom:14px;">Xáo trộn hoàn toàn thứ tự câu hỏi và đáp án mỗi lần tạo đề. Tùy chọn số lượng câu và phạm vi chương muốn kiểm tra.</div>' +
      '<div style="font-weight:700;font-size:14px;">1. Chọn số câu hỏi (khả dụng: <span id="rand-avail-cnt" style="color:var(--primary);">' + availPool + '</span> câu):</div>' +
      '<div class="quick-counts">' +
        [20, 40, 60, 80].map(n => '<button class="count-chip' + (state.randomCount === n ? ' active' : '') + '" data-quick-cnt="' + n + '">' + n + ' câu</button>').join('') +
        '<button class="count-chip' + (state.randomCount === availPool && ![20,40,60,80].includes(availPool) ? ' active' : '') + '" data-quick-cnt="' + availPool + '">Tất cả (' + availPool + ')</button>' +
        '<div style="display:inline-flex;align-items:center;gap:6px;margin-left:4px;">' +
          '<span style="font-size:13px;color:var(--text-2);">Tùy chỉnh:</span>' +
          '<input type="number" id="input-rand-count" class="input" min="1" max="' + Math.max(1, availPool) + '" value="' + safeCount + '" style="width:86px;padding:7px 10px;font-weight:700;" />' +
        '</div>' +
        '<span id="rand-clamp-hint" style="font-size:12px;color:var(--warning);font-weight:600;"></span>' +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;">' +
        '<span style="font-weight:700;font-size:14px;">2. Lọc theo Chương:</span>' +
        '<div style="display:flex;gap:6px;">' +
          '<button class="btn btn-xs" id="btn-rand-ch-all">Chọn tất cả 7 chương</button>' +
          '<button class="btn btn-xs" id="btn-rand-ch-none">Bỏ chọn hết</button>' +
        '</div>' +
      '</div>' +
      '<div class="ch-check-grid">';

    for (let c = 1; c <= 7; c++) {
      const cCnt = QUESTIONS.filter(q => q.chapter === c).length;
      const checked = state.randomChapters.indexOf(c) !== -1;
      html += '<label class="ch-check-item">' +
        '<input type="checkbox" data-rand-ch="' + c + '"' + (checked ? ' checked' : '') + ' />' +
        '<span><strong>Ch.' + c + '</strong> (' + cCnt + ' câu)</span>' +
      '</label>';
    }

    html += '</div>' +
      '<button class="btn btn-primary" id="btn-start-random"' + (availPool === 0 ? ' disabled' : '') + '>' +
        '<svg class="ico" viewBox="0 0 24 24"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>' +
        '<span id="rand-start-label">Tạo &amp; Bắt đầu đề ngẫu nhiên (' + safeCount + ' câu)</span>' +
      '</button>' +
    '</div>';

    if (state.examHistory.length > 0) {
      html += '<div class="card card-pad" style="margin-top:18px;">' +
        '<div class="history-section-head">' +
          '<h3>Lịch sử thi thử gần đây (SQLite)</h3>' +
          '<button class="btn btn-xs btn-soft-primary" id="btn-lobby-goto-history">Xem toàn bộ lịch sử &amp; thống kê →</button>' +
        '</div>' +
        '<div class="table-wrap"><table class="comp-table"><thead><tr><th>Đề thi</th><th>Thời gian</th><th>Điểm (thang 10)</th><th>Đúng / Sai / Trống</th><th>Chi tiết</th></tr></thead><tbody>' +
        state.examHistory.slice(0, 10).map(h =>
          '<tr>' +
            '<td><strong>' + esc(h.title) + '</strong></td>' +
            '<td>' + esc(h.date) + '</td>' +
            '<td><strong style="color:' + (h.score >= 5 ? 'var(--success)' : 'var(--danger)') + ';">' + Number(h.score).toFixed(2) + '</strong></td>' +
            '<td>' + h.correct + ' / ' + h.wrong + ' / ' + h.blank + ' (' + h.total + ' câu)</td>' +
            '<td>' + (h.hasDetails
              ? '<button class="btn btn-xs btn-soft-primary" data-review-exam-id="' + h.id + '">Xem lại</button>'
              : '<span class="badge badge-normal">Chỉ điểm số</span>') + '</td>' +
          '</tr>'
        ).join('') +
        '</tbody></table></div></div>';
    }

    container.innerHTML = html;

    document.getElementById('chk-lobby-timer').addEventListener('change', e => {
      state.prefs.examTimerOn = e.target.checked;
      savePrefs();
    });

    const padChk = document.getElementById('chk-pad-remainder');
    if (padChk) padChk.addEventListener('change', () => {
      state.prefs.padRemainderSet = padChk.checked;
      savePrefs();
      renderExamLobby(container);
    });

    container.querySelectorAll('[data-start-fixed]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.startFixed, 10);
        startFixedExam(idx, state.prefs.padRemainderSet);
      });
    });

    container.querySelectorAll('[data-review-exam-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        openHistoryExamReview(btn.dataset.reviewExamId);
      });
    });

    const gotoHistBtn = document.getElementById('btn-lobby-goto-history');
    if (gotoHistBtn) gotoHistBtn.addEventListener('click', () => doSwitchMode('history'));

    container.querySelectorAll('[data-quick-cnt]').forEach(btn => {
      btn.addEventListener('click', () => {
        const n = parseInt(btn.dataset.quickCnt, 10);
        state.randomCount = Math.max(1, Math.min(availPool || 1, n));
        renderExamLobby(container);
      });
    });

    const randInput = document.getElementById('input-rand-count');
    const randLabel = document.getElementById('rand-start-label');
    const randHint = document.getElementById('rand-clamp-hint');
    function syncRandomCountUI(commitInputValue) {
      const maxPool = Math.max(1, availPool);
      const raw = parseInt(randInput.value, 10);
      let v;
      if (isNaN(raw)) {
        v = commitInputValue ? 1 : safeCount;
      } else {
        v = Math.max(1, Math.min(maxPool, raw));
      }
      state.randomCount = v;
      if (commitInputValue) randInput.value = String(v);
      if (randLabel) randLabel.textContent = 'Tạo & Bắt đầu đề ngẫu nhiên (' + v + ' câu)';
      if (randHint) {
        if (!isNaN(raw) && availPool > 0 && raw > availPool) {
          randHint.textContent = '(Vượt mức khả dụng — sẽ tự giới hạn tối đa ' + availPool + ' câu)';
        } else if (!isNaN(raw) && raw < 1) {
          randHint.textContent = '(Tối thiểu 1 câu)';
        } else {
          randHint.textContent = '';
        }
      }
      container.querySelectorAll('[data-quick-cnt]').forEach(chip => {
        const cn = parseInt(chip.dataset.quickCnt, 10);
        const isAllChip = chip.textContent.indexOf('Tất cả') === 0;
        const isActive = isAllChip
          ? (v === availPool && ![20, 40, 60, 80].includes(availPool))
          : (v === cn);
        chip.classList.toggle('active', isActive);
      });
    }
    randInput.addEventListener('input', () => syncRandomCountUI(false));
    randInput.addEventListener('change', () => syncRandomCountUI(true));

    container.querySelectorAll('[data-rand-ch]').forEach(chk => {
      chk.addEventListener('change', () => {
        const c = parseInt(chk.dataset.randCh, 10);
        if (chk.checked) {
          if (state.randomChapters.indexOf(c) === -1) state.randomChapters.push(c);
        } else {
          state.randomChapters = state.randomChapters.filter(x => x !== c);
        }
        state.randomChapters.sort((a, b) => a - b);
        renderExamLobby(container);
      });
    });

    document.getElementById('btn-rand-ch-all').addEventListener('click', () => {
      state.randomChapters = [1, 2, 3, 4, 5, 6, 7];
      renderExamLobby(container);
    });
    document.getElementById('btn-rand-ch-none').addEventListener('click', () => {
      state.randomChapters = [];
      renderExamLobby(container);
    });
    document.getElementById('btn-start-random').addEventListener('click', startRandomExam);
  }

  function renderExamRunning(container) {
    const ex = state.activeExam;
    const total = ex.questions.length;
    const item = ex.questions[ex.currentIdx];
    const q = Q_BY_ID[item.id];
    const answeredCnt = ex.questions.filter(x => x.pickedIdx !== null).length;
    const blankCnt = total - answeredCnt;
    const flaggedCnt = ex.questions.filter(x => !!state.flags[x.id]).length;
    const isFlagged = !!state.flags[q.id];

    let html = '<div class="card exam-run-bar">' +
      '<div>' +
        '<div style="font-weight:800;font-size:15.5px;">' + esc(ex.title) + '</div>' +
        '<div style="font-size:12.5px;color:var(--text-2);">Chế độ thi thử: Không hiện đáp án trong lúc làm · Đã chọn ' + answeredCnt + '/' + total + ' câu</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
        '<label class="switch-label" style="font-size:12.5px;"><input type="checkbox" class="switch-input" id="chk-run-timer"' + (ex.timerOn ? ' checked' : '') + ' /><span class="switch-track"></span><span>Đếm ngược</span></label>' +
        (ex.timerOn ? '<div class="timer-pill' + (ex.remainSec <= 120 ? ' low' : '') + '" id="exam-timer-pill"><svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg><span id="exam-clock-val">' + formatClock(ex.remainSec) + '</span></div>' : '') +
        '<button class="btn btn-sm" id="btn-exam-quit">Thoát</button>' +
        '<button class="btn btn-primary btn-sm" id="btn-exam-submit">Nộp bài</button>' +
      '</div>' +
    '</div>';

    let qHtml = '<div class="card q-card">' +
      '<div class="q-header">' +
        '<div class="q-meta">' +
          '<span class="q-num-badge">Câu ' + (ex.currentIdx + 1) + ' / ' + total + '</span>' +
          '<span class="badge badge-primary">Chương ' + q.chapter + '</span>' +
          (item.isPad ? '<span class="badge badge-purple">Câu bù (ôn thêm)</span>' : '') +
        '</div>' +
        '<button class="flag-btn' + (isFlagged ? ' flagged' : '') + '" id="btn-exam-flag">' +
          '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
          (isFlagged ? 'Đã đánh dấu' : 'Đánh dấu xem lại') +
        '</button>' +
      '</div>' +
      '<p class="q-stem">' + esc(q.question) + '</p>' +
      '<div class="opt-list">';

    item.options.forEach((opt, idx) => {
      const cls = 'opt-btn' + (item.pickedIdx === idx ? ' selected' : '');
      qHtml += '<button class="' + cls + '" data-ex-opt="' + idx + '">' +
        '<span class="opt-letter">' + LETTERS[idx] + '</span>' +
        '<span class="opt-text">' + esc(opt.text) + (opt.pin_last ? '<span class="opt-pin-tag">Cố định D</span>' : '') + '</span>' +
        '<span class="opt-kbd" title="' + OPT_KEY_TITLES[idx] + '">' + OPT_KEY_HINTS[idx] + '</span>' +
      '</button>';
    });

    qHtml += '</div><div class="q-footer">' +
      '<div style="display:flex;gap:8px;align-items:center;">' +
        '<button class="btn btn-sm mobile-hide-btn" id="btn-ex-prev"' + (ex.currentIdx === 0 ? ' disabled' : '') + '>← Câu trước</button>' +
        '<button class="btn btn-xs" id="btn-ex-clear"' + (item.pickedIdx === null ? ' disabled' : '') + '>Bỏ chọn</button>' +
      '</div>' +
      shortcutHintHtml() +
      '<button class="btn btn-primary btn-sm mobile-hide-btn" id="btn-ex-next"' + (ex.currentIdx >= total - 1 ? ' disabled' : '') + '>Câu tiếp →</button>' +
    '</div></div>';

    const pct = Math.round((answeredCnt / total) * 100);
    let navHtml = '<aside class="card nav-panel' + (state.navDrawerOpen ? ' drawer-open' : '') + '">' +
      drawerHeadHtml('Phiếu trả lời (' + answeredCnt + '/' + total + ')') +
      '<div style="font-weight:700;font-size:14px;margin-bottom:8px;">Phiếu trả lời</div>' +
      '<div class="prog-track"><div class="prog-fill" style="width:' + pct + '%;"></div></div>' +
      '<div class="nav-stats">' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--primary);">' + answeredCnt + '</div><div class="nav-stat-lbl">Đã làm</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val">' + blankCnt + '</div><div class="nav-stat-lbl">Chưa làm</div></div>' +
        '<div class="nav-stat-box"><div class="nav-stat-val" style="color:var(--warning);">' + flaggedCnt + '</div><div class="nav-stat-lbl">Đánh dấu</div></div>' +
      '</div>' +
      '<div class="nav-grid">';

    ex.questions.forEach((x, idx) => {
      let cls = 'nav-cell';
      if (idx === ex.currentIdx) cls += ' current';
      if (x.pickedIdx !== null) cls += ' st-answered';
      if (state.flags[x.id]) cls += ' is-flagged';
      navHtml += '<button class="' + cls + '" data-ex-jump="' + idx + '">' + (idx + 1) + '</button>';
    });

    navHtml += '</div>' +
      '<div class="nav-legend">' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--primary);"></span>Đã làm</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:var(--surface-3);border:1px solid var(--border-strong);"></span>Chưa làm</span>' +
        '<span class="leg-item"><span class="leg-dot" style="background:#f59e0b;border-radius:50%;"></span>Đã đánh dấu</span>' +
      '</div>' +
      '<div class="drawer-submit-wrap">' +
        '<button type="button" class="btn btn-primary" style="width:100%;" id="btn-drawer-submit">Nộp bài thi (' + answeredCnt + '/' + total + ')</button>' +
      '</div>' +
    '</aside>';

    html += '<div class="quiz-workspace">' + qHtml + navHtml + '</div>';
    container.innerHTML = html;

    document.getElementById('chk-run-timer').addEventListener('change', e => {
      ex.timerOn = e.target.checked;
      state.prefs.examTimerOn = ex.timerOn;
      savePrefs();
      if (ex.timerOn) resumeExamTimer(); else pauseExamTimer();
      renderExam();
    });

    document.getElementById('btn-exam-quit').addEventListener('click', () => {
      openConfirm('Thoát bài thi?', 'Bài làm hiện tại sẽ không được lưu điểm. Bạn có chắc muốn quay về màn hình chọn đề?', 'Thoát bài thi', () => {
        pauseExamTimer();
        clearExamDraft();
        state.activeExam = null;
        state.examScreen = 'lobby';
        updateGlobalBadges();
        renderExam();
      });
    });

    document.getElementById('btn-exam-submit').addEventListener('click', () => {
      const msg = blankCnt > 0
        ? 'Bạn vẫn còn ' + blankCnt + ' câu chưa trả lời. Bạn có chắc chắn muốn nộp bài ngay bây giờ không?'
        : 'Bạn đã trả lời đầy đủ ' + total + '/' + total + ' câu. Xác nhận nộp bài để chấm điểm & lưu vào SQLite?';
      openConfirm('Xác nhận nộp bài', msg, 'Nộp bài & Chấm điểm', submitActiveExam);
    });

    container.querySelectorAll('[data-ex-opt]').forEach(btn => {
      btn.addEventListener('click', () => {
        item.pickedIdx = parseInt(btn.dataset.exOpt, 10);
        saveExamDraft(false);
        renderExam();
      });
    });
    document.getElementById('btn-ex-clear').addEventListener('click', () => {
      item.pickedIdx = null;
      saveExamDraft(false);
      renderExam();
    });
    document.getElementById('btn-exam-flag').addEventListener('click', () => {
      toggleFlag(q.id);
      renderExam();
    });
    document.getElementById('btn-ex-prev').addEventListener('click', () => {
      if (ex.currentIdx > 0) { ex.currentIdx--; saveExamDraft(false); renderExam(); }
    });
    document.getElementById('btn-ex-next').addEventListener('click', () => {
      if (ex.currentIdx < total - 1) { ex.currentIdx++; saveExamDraft(false); renderExam(); }
    });
    container.querySelectorAll('[data-ex-jump]').forEach(btn => {
      btn.addEventListener('click', () => {
        ex.currentIdx = parseInt(btn.dataset.exJump, 10);
        saveExamDraft(false);
        closeNavDrawer();
        renderExam();
      });
    });
    const drawerSubmit = document.getElementById('btn-drawer-submit');
    if (drawerSubmit) {
      drawerSubmit.addEventListener('click', () => {
        closeNavDrawer();
        const submitBtn = document.getElementById('btn-exam-submit');
        if (submitBtn) submitBtn.click();
      });
    }
    bindDrawerCloseButtons(container);
    updateMobileActionBar();
  }

  function renderExamReview(container) {
    closeNavDrawer();
    updateMobileActionBar();
    const ex = state.activeExam;
    const res = ex.result;
    const elapsedSec = ex.elapsedSec || Math.max(1, Math.round((ex.finishedAt - ex.startedAt) / 1000));
    const scoreCls = res.score >= 8 ? 'pass' : (res.score < 5 ? 'low' : '');

    const wrongOnlyCount = ex.questions.filter(x => x.pickedIdx !== null && !x.options[x.pickedIdx].is_correct).length;
    const blankCount = ex.questions.filter(x => x.pickedIdx === null).length;
    const flaggedItemsCount = ex.questions.filter(x => !!state.flags[x.id]).length;

    let html = '<div class="card result-hero">' +
      '<div class="score-circle ' + scoreCls + '">' +
        '<div class="score-big">' + Number(res.score).toFixed(2) + '</div>' +
        '<div class="score-sub">thang 10</div>' +
      '</div>' +
      '<div style="width:100%;">' +
        '<h2 style="margin:0 0 4px;font-size:19px;">' + (ex.fromHistory ? 'Xem lại lịch sử: ' : 'Kết quả: ') + esc(ex.title) + '</h2>' +
        '<div style="font-size:13.5px;color:var(--text-2);">' +
          (ex.displayDate ? 'Ngày làm: <strong>' + esc(ex.displayDate) + '</strong> · ' : '') +
          'Thời gian làm bài: <strong>' + formatClock(elapsedSec) + '</strong>' +
          (ex.fromHistory ? ' · Đã tải chi tiết từ SQLite.' : (res.wrong > 0 ? ' · Các câu sai đã được lưu vào SQLite (bật công tắc trong tab “Ôn câu sai” để luyện lại).' : ' · Xuất sắc! Không có câu nào làm sai.')) +
        '</div>' +
        '<div class="result-stats">' +
          '<div class="res-stat"><div class="res-stat-v" style="color:var(--success);">' + res.correct + '</div><div class="res-stat-l">Câu đúng</div></div>' +
          '<div class="res-stat"><div class="res-stat-v" style="color:var(--danger);">' + res.wrong + '</div><div class="res-stat-l">Câu sai</div></div>' +
          '<div class="res-stat"><div class="res-stat-v">' + res.blank + '</div><div class="res-stat-l">Chưa làm</div></div>' +
          '<div class="res-stat"><div class="res-stat-v" style="color:var(--primary);">' + Math.round((res.correct / res.total) * 100) + '%</div><div class="res-stat-l">Tỷ lệ đúng</div></div>' +
        '</div>' +
        '<div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;">' +
          '<button class="btn btn-primary btn-sm" id="btn-review-retake">Thi lại đề này (Tráo mới)</button>' +
          '<button class="btn btn-sm" id="btn-review-back">Về danh sách đề thi</button>' +
          '<button class="btn btn-sm btn-soft-primary" id="btn-review-history">Xem lịch sử &amp; thống kê</button>' +
        '</div>' +
      '</div>' +
    '</div>';

    html += '<div class="card filter-bar">' +
      '<div class="filter-group">' +
        '<button class="btn btn-sm ' + (ex.reviewFilter === 'wrong' ? 'btn-soft-danger' : '') + '" data-rev-filter="wrong">Chỉ xem câu sai (' + wrongOnlyCount + ')</button>' +
        (blankCount > 0 ? '<button class="btn btn-sm ' + (ex.reviewFilter === 'blank' ? 'btn-soft-warning' : '') + '" data-rev-filter="blank">Chưa làm (' + blankCount + ')</button>' : '') +
        '<button class="btn btn-sm ' + (ex.reviewFilter === 'flagged' ? 'btn-soft-warning' : '') + '" data-rev-filter="flagged">Câu đã đánh dấu (' + flaggedItemsCount + ')</button>' +
        '<button class="btn btn-sm ' + (ex.reviewFilter === 'all' ? 'btn-soft-primary' : '') + '" data-rev-filter="all">Xem tất cả (' + res.total + ')</button>' +
      '</div>' +
    '</div>';

    const filtered = ex.questions.map((x, idx) => ({ item: x, idx })).filter(pair => {
      const it = pair.item;
      if (ex.reviewFilter === 'wrong') return it.pickedIdx !== null && !it.options[it.pickedIdx].is_correct;
      if (ex.reviewFilter === 'blank') return it.pickedIdx === null;
      if (ex.reviewFilter === 'flagged') return !!state.flags[it.id];
      return true;
    });

    if (filtered.length === 0) {
      html += '<div class="card empty-state"><p>Không có câu hỏi nào trong bộ lọc xem lại này.</p></div>';
    } else {
      filtered.forEach(pair => {
        const it = pair.item;
        const q = Q_BY_ID[it.id];
        if (!q) return;
        const isBlank = it.pickedIdx === null;
        const isRight = !isBlank && it.options[it.pickedIdx] && it.options[it.pickedIdx].is_correct;
        const isFlagged = !!state.flags[q.id];
        const statusBadge = isRight
          ? '<span class="badge badge-success">✓ Đúng</span>'
          : (isBlank ? '<span class="badge badge-medium">○ Bỏ trống</span>' : '<span class="badge badge-high">✗ Sai</span>');

        html += '<article class="card review-card">' +
          '<div class="q-header">' +
            '<div class="q-meta">' +
              '<span class="q-num-badge">Câu ' + (pair.idx + 1) + '</span>' +
              statusBadge +
              '<span class="badge badge-normal">' + esc(q.id) + '</span>' +
              '<span class="badge badge-primary">Chương ' + q.chapter + '</span>' +
              (it.isPad ? '<span class="badge badge-purple">Câu bù (ôn thêm)</span>' : '') +
            '</div>' +
            '<button class="flag-btn' + (isFlagged ? ' flagged' : '') + '" data-rev-flag="' + esc(q.id) + '">' +
              '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>' +
              (isFlagged ? 'Đã đánh dấu' : 'Đánh dấu') +
            '</button>' +
          '</div>' +
          '<p class="q-stem" style="margin-bottom:12px;">' + esc(q.question) + '</p>';

        it.options.forEach((opt, oIdx) => {
          const picked = oIdx === it.pickedIdx;
          let oCls = 'review-opt';
          if (opt.is_correct) oCls += ' is-right';
          else if (picked) oCls += ' is-picked-wrong';

          let tags = '';
          if (picked) tags += ' <span class="badge ' + (opt.is_correct ? 'badge-success' : 'badge-high') + '">Bạn chọn</span>';
          if (opt.is_correct) tags += ' <span class="badge badge-success">Đáp án đúng</span>';

          html += '<div class="' + oCls + '"><strong style="min-width:20px;">' + LETTERS[oIdx] + '.</strong><div style="flex:1;">' + esc(opt.text) + tags + '</div></div>';
        });

        html += '<div class="feedback-box ' + (isRight ? 'is-correct' : 'is-wrong') + '" style="margin-top:10px;">' +
          '<p class="feedback-exp"><strong>Giải thích:</strong> ' + esc(q.explanation) + '</p>' +
          '<div class="feedback-ref"><strong>Nguồn đối chiếu:</strong> ' + esc(q.source_ref) + '</div>' +
        '</div></article>';
      });
    }

    container.innerHTML = html;

    document.getElementById('btn-review-back').addEventListener('click', () => {
      state.examScreen = 'lobby';
      state.activeExam = null;
      renderExam();
    });
    document.getElementById('btn-review-history').addEventListener('click', () => {
      doSwitchMode('history');
    });
    document.getElementById('btn-review-retake').addEventListener('click', () => {
      if (ex.fixedIndex !== null && ex.fixedIndex !== undefined) startFixedExam(ex.fixedIndex, ex.isPadded);
      else startRandomExam();
    });
    container.querySelectorAll('[data-rev-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        ex.reviewFilter = btn.dataset.revFilter;
        renderExam();
      });
    });
    container.querySelectorAll('[data-rev-flag]').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleFlag(btn.dataset.revFlag);
        renderExam();
      });
    });
  }

  /* =====================================================================
     8. MODE 5: LỊCH SỬ & THỐNG KÊ (SQLite Dashboard)
  ===================================================================== */
  async function loadAndRenderHistory() {
    closeNavDrawer();
    updateMobileActionBar();
    const container = document.getElementById('view-history');
    state.historyLoading = true;
    container.innerHTML = '<div class="card empty-state"><p>Đang tải thống kê &amp; lịch sử từ bộ nhớ thiết bị...</p></div>';
    try {
      const data = await apiFetch('/api/history?filter=' + encodeURIComponent(state.historyAttemptFilter) + '&limit=120');
      state.historyData = data;
      renderHistory();
    } catch (err) {
      container.innerHTML = '<div class="card empty-state"><h3>Không thể tải lịch sử</h3><p>' + esc(err.message) + '</p></div>';
    } finally {
      state.historyLoading = false;
    }
  }

  function renderHistory() {
    const container = document.getElementById('view-history');
    const data = state.historyData;
    if (!data) {
      container.innerHTML = '<div class="card empty-state"><p>Chưa có dữ liệu.</p></div>';
      return;
    }
    const s = data.summary;
    const practicedPct = s.totalQuestions > 0 ? Math.round((s.practicedUnique / s.totalQuestions) * 100) : 0;

    let html = '<div class="stats-kpi-grid">' +
      '<div class="kpi-card kpi-primary">' +
        '<div class="kpi-label">Câu đã luyện (duy nhất)</div>' +
        '<div class="kpi-value">' + s.practicedUnique + ' / ' + s.totalQuestions + '</div>' +
        '<div class="kpi-sub">Đạt ' + practicedPct + '% ngân hàng · Thuộc (đúng gần nhất): ' + s.masteredUnique + '</div>' +
      '</div>' +
      '<div class="kpi-card ' + (s.overallAccuracy >= 70 ? 'kpi-success' : (s.totalAttempts > 0 ? 'kpi-warning' : '')) + '">' +
        '<div class="kpi-label">Độ chính xác luyện tập</div>' +
        '<div class="kpi-value">' + s.overallAccuracy.toFixed(1) + '%</div>' +
        '<div class="kpi-sub">' + s.correctAttempts + ' / ' + s.totalAttempts + ' lượt trả lời đúng</div>' +
      '</div>' +
      '<div class="kpi-card kpi-danger">' +
        '<div class="kpi-label">Câu sai đang tồn</div>' +
        '<div class="kpi-value">' + s.wrongCount + '</div>' +
        '<div class="kpi-sub">Đang đánh dấu: ' + s.flaggedCount + ' câu</div>' +
      '</div>' +
      '<div class="kpi-card kpi-success">' +
        '<div class="kpi-label">Số bài thi thử đã nộp</div>' +
        '<div class="kpi-value">' + s.examsTaken + '</div>' +
        '<div class="kpi-sub">TB: ' + s.avgExamScore.toFixed(2) + ' · Cao nhất: ' + s.bestExamScore.toFixed(2) + ' / 10</div>' +
      '</div>' +
    '</div>';

    // Chapter Progress
    html += '<div class="card card-pad" style="margin-bottom:18px;">' +
      '<div class="history-section-head">' +
        '<h3>Thống kê theo từng chương</h3>' +
        '<button class="btn btn-xs" id="btn-hist-refresh">↻ Làm mới dữ liệu</button>' +
      '</div>' +
      '<div class="ch-progress-list">';

    (data.chapters || []).forEach(ch => {
      const covPct = ch.totalQuestions > 0 ? Math.round((ch.practicedCount / ch.totalQuestions) * 100) : 0;
      const barCls = ch.totalAttempts === 0 ? '' : (ch.accuracy >= 70 ? 'acc-high' : (ch.accuracy < 50 ? 'acc-low' : ''));
      html += '<div class="ch-progress-row">' +
        '<div class="ch-progress-top">' +
          '<strong>' + esc(CHAPTER_SHORT[ch.chapter] || ('Chương ' + ch.chapter)) + '</strong>' +
          '<span style="color:var(--text-2);font-size:12.5px;">Đã luyện: <strong>' + ch.practicedCount + '/' + ch.totalQuestions + '</strong> (' + covPct + '%) · ' +
          'Chính xác: <strong>' + ch.accuracy.toFixed(1) + '%</strong> (' + ch.correctAttempts + '/' + ch.totalAttempts + ' lượt)</span>' +
        '</div>' +
        '<div class="ch-bar-track"><div class="ch-bar-fill ' + barCls + '" style="width:' + (ch.totalAttempts > 0 ? ch.accuracy : covPct) + '%;"></div></div>' +
      '</div>';
    });
    html += '</div></div>';

    // Full Exam History
    html += '<div class="card card-pad" style="margin-bottom:18px;">' +
      '<div class="history-section-head">' +
        '<h3>Lịch sử bài thi thử (Lưu trong SQLite · ' + (data.examHistory || []).length + ' lượt)</h3>' +
      '</div>';

    if (!data.examHistory || data.examHistory.length === 0) {
      html += '<div class="empty-state" style="padding:26px 12px;"><p>Chưa có bài thi thử nào được lưu. Hãy sang tab <strong>4. Thi thử</strong> để bắt đầu!</p></div>';
    } else {
      html += '<div class="table-wrap"><table class="comp-table"><thead><tr><th>Đề thi</th><th>Thời điểm</th><th>Thời gian làm</th><th>Điểm / 10</th><th>Đúng / Sai / Trống</th><th>Hành động</th></tr></thead><tbody>' +
        data.examHistory.map(h =>
          '<tr>' +
            '<td><strong>' + esc(h.title) + '</strong></td>' +
            '<td>' + esc(h.date) + '</td>' +
            '<td>' + (h.elapsedSec > 0 ? formatClock(h.elapsedSec) : '—') + '</td>' +
            '<td><strong style="color:' + (h.score >= 5 ? 'var(--success)' : 'var(--danger)') + ';">' + Number(h.score).toFixed(2) + '</strong></td>' +
            '<td>' + h.correct + ' / ' + h.wrong + ' / ' + h.blank + ' (' + h.total + ')</td>' +
            '<td><div class="history-actions-cell">' +
              (h.hasDetails ? '<button class="btn btn-xs btn-soft-primary" data-hist-review-id="' + h.id + '">Xem lại</button>' : '<span class="badge badge-normal">Chỉ điểm số</span>') +
              '<button class="btn btn-xs btn-soft-danger" data-hist-del-id="' + h.id + '" data-hist-del-title="' + esc(h.title) + '">Xóa</button>' +
            '</div></td>' +
          '</tr>'
        ).join('') +
        '</tbody></table></div>';
    }
    html += '</div>';

    // Practice Attempts Log
    html += '<div class="card card-pad">' +
      '<div class="history-section-head">' +
        '<h3>Nhật ký làm câu hỏi gần đây (' + s.totalAttemptLogs + ' lượt đã lưu)</h3>' +
        '<div class="attempt-filter-group">' +
          '<button class="btn btn-xs ' + (state.historyAttemptFilter === 'all' ? 'btn-primary' : '') + '" data-att-filter="all">Tất cả</button>' +
          '<button class="btn btn-xs ' + (state.historyAttemptFilter === 'correct' ? 'btn-success' : '') + '" data-att-filter="correct">Chỉ câu đúng</button>' +
          '<button class="btn btn-xs ' + (state.historyAttemptFilter === 'wrong' ? 'btn-danger' : '') + '" data-att-filter="wrong">Chỉ câu sai</button>' +
        '</div>' +
      '</div>';

    if (!data.practiceAttempts || data.practiceAttempts.length === 0) {
      html += '<div class="empty-state" style="padding:26px 12px;"><p>Chưa có lượt trả lời nào khớp bộ lọc.</p></div>';
    } else {
      html += '<div class="table-wrap"><table class="comp-table"><thead><tr><th>Thời gian</th><th>Chế độ</th><th>Câu hỏi</th><th>Kết quả</th><th>Bạn chọn / Đáp án đúng</th></tr></thead><tbody>' +
        data.practiceAttempts.map(a =>
          '<tr>' +
            '<td style="white-space:nowrap;font-size:12.5px;">' + esc(formatIsoVi(a.answeredAt)) + '</td>' +
            '<td><span class="badge ' + (a.mode === 'wrong' ? 'badge-medium' : 'badge-primary') + '">' + (a.mode === 'wrong' ? 'Ôn câu sai' : 'Ôn tập') + '</span></td>' +
            '<td><div class="attempt-q-text" title="' + esc(a.question) + '">' + esc(a.questionId) + ' · ' + esc(a.question) + '</div><div style="font-size:11.5px;color:var(--text-3);">Chương ' + a.chapter + '</div></td>' +
            '<td>' + (a.isCorrect ? '<span class="badge badge-success">✓ Đúng</span>' : '<span class="badge badge-high">✗ Sai</span>') + '</td>' +
            '<td style="font-size:12.5px;">' +
              '<div><strong>Chọn:</strong> ' + esc(a.selectedText) + '</div>' +
              (!a.isCorrect ? '<div style="color:var(--success);margin-top:2px;"><strong>Đúng:</strong> ' + esc(a.correctText) + '</div>' : '') +
            '</td>' +
          '</tr>'
        ).join('') +
        '</tbody></table></div>';
    }
    html += '</div>';

    container.innerHTML = html;

    document.getElementById('btn-hist-refresh').addEventListener('click', loadAndRenderHistory);

    container.querySelectorAll('[data-att-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.historyAttemptFilter = btn.dataset.attFilter;
        loadAndRenderHistory();
      });
    });

    container.querySelectorAll('[data-hist-review-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        openHistoryExamReview(btn.dataset.histReviewId);
      });
    });

    container.querySelectorAll('[data-hist-del-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.histDelId;
        const title = btn.dataset.histDelTitle;
        openConfirm('Xóa bản ghi bài thi?', 'Bạn có chắc muốn xóa “' + title + '” khỏi lịch sử SQLite? Điểm cao nhất của bộ đề cố định (nếu có) sẽ được tự động tính lại.', 'Xóa bài thi', async () => {
          try {
            const res = await apiFetch('/api/exams/' + encodeURIComponent(id), { method: 'DELETE' });
            if (res && res.state) applyServerState(res.state);
            showToast('Đã xóa bản ghi bài thi khỏi SQLite.');
            loadAndRenderHistory();
          } catch (err) {
            showToast('Lỗi khi xóa bài thi: ' + err.message);
          }
        });
      });
    });
  }

  /* =====================================================================
     9. KEYBOARD SHORTCUTS (A/B/C/D, 1/2/3/4, Q/W/E/R, ←/→, F)
  ===================================================================== */
  function getOptionIndexFromKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return -1;

    // Check physical key code first so Vietnamese IME (UniKey/EVKey Telex) never breaks shortcuts
    switch (e.code) {
      case 'Digit1':
      case 'Numpad1':
      case 'KeyA':
      case 'KeyQ':
        return 0;
      case 'Digit2':
      case 'Numpad2':
      case 'KeyB':
      case 'KeyW':
        return 1;
      case 'Digit3':
      case 'Numpad3':
      case 'KeyC':
      case 'KeyE':
        return 2;
      case 'Digit4':
      case 'Numpad4':
      case 'KeyD':
      case 'KeyR':
        return 3;
      default:
        break;
    }

    const k = (e.key || '').toLowerCase();
    if (k === '1' || k === 'a' || k === 'q') return 0;
    if (k === '2' || k === 'b' || k === 'w') return 1;
    if (k === '3' || k === 'c' || k === 'e') return 2;
    if (k === '4' || k === 'd' || k === 'r') return 3;
    return -1;
  }

  /* =====================================================================
     10. GLOBAL EVENTS, BACKUP / RESTORE & RESET
  ===================================================================== */
  function bindGlobalEvents() {
    document.querySelectorAll('.mode-tab[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => switchMode(btn.dataset.mode));
    });

    document.getElementById('btn-toggle-theme').addEventListener('click', () => {
      state.prefs.theme = state.prefs.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      savePrefs();
    });

    document.getElementById('btn-dismiss-storage').addEventListener('click', hideConnectionBanner);

    const drawerBackdrop = document.getElementById('nav-drawer-backdrop');
    if (drawerBackdrop) drawerBackdrop.addEventListener('click', closeNavDrawer);

    // LAN / QR Modal (optional — omitted in Offline PWA builds)
    const lanModal = document.getElementById('lan-modal');
    const btnOpenLan = document.getElementById('btn-open-lan');
    const btnCloseLan = document.getElementById('btn-close-lan');
    const btnCopyLan = document.getElementById('btn-copy-lan-url');

    function selectLanUrl(url) {
      state.selectedLanUrl = url;
      const input = document.getElementById('lan-url-input');
      const img = document.getElementById('lan-qr-img');
      if (input) input.value = url;
      if (img) img.src = '/api/qr.svg?url=' + encodeURIComponent(url);
      document.querySelectorAll('[data-lan-url]').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.lanUrl === url);
      });
    }

    if (lanModal && btnOpenLan) {
      btnOpenLan.addEventListener('click', async () => {
        lanModal.classList.remove('hidden');
        refreshDbStatusIdle();
        const chipsWrap = document.getElementById('lan-ip-chips');
        chipsWrap.innerHTML = '<span style="font-size:12px;color:var(--text-3);">Đang dò IP mạng LAN...</span>';
        try {
          const info = await apiFetch('/api/lan-info');
          state.lanInfo = info;
          const cands = Array.isArray(info.candidates) ? info.candidates : [];
          if (cands.length > 0) {
            chipsWrap.innerHTML = cands.map(c =>
              '<button type="button" class="lan-ip-chip" data-lan-url="' + esc(c.url) + '">' +
                esc(c.ip) + (c.isPrimary ? ' ★' : '') + (c.likelyVirtual ? ' (ảo?)' : '') +
              '</button>'
            ).join('');
            chipsWrap.querySelectorAll('[data-lan-url]').forEach(btn => {
              btn.addEventListener('click', () => selectLanUrl(btn.dataset.lanUrl));
            });
            selectLanUrl(info.primaryUrl);
          } else {
            chipsWrap.innerHTML = '<span style="font-size:12px;color:var(--warning);">Không tìm thấy IP mạng LAN — kiểm tra laptop đã kết nối Wi-Fi chưa.</span>';
            selectLanUrl(info.localUrl);
          }
        } catch (err) {
          chipsWrap.innerHTML = '<span style="font-size:12px;color:var(--danger);">Lỗi lấy thông tin LAN: ' + esc(err.message) + '</span>';
        }
      });
    }
    if (btnCloseLan && lanModal) {
      btnCloseLan.addEventListener('click', () => lanModal.classList.add('hidden'));
    }
    if (lanModal) {
      lanModal.addEventListener('click', e => { if (e.target === lanModal) lanModal.classList.add('hidden'); });
    }
    if (btnCopyLan) {
      btnCopyLan.addEventListener('click', () => {
        const input = document.getElementById('lan-url-input');
        const val = input ? input.value : '';
        if (!val) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(val).then(() => showToast('Đã sao chép địa chỉ LAN!')).catch(() => {
            input.select();
            document.execCommand('copy');
            showToast('Đã sao chép địa chỉ LAN!');
          });
        } else {
          input.select();
          document.execCommand('copy');
          showToast('Đã sao chép địa chỉ LAN!');
        }
      });
    }

    // Swipe Left / Right gesture on mobile to switch questions
    const appMain = document.querySelector('.app-main');
    if (appMain) {
      let touchStartX = 0;
      let touchStartY = 0;
      let touchStartTime = 0;
      let touchBlocked = false;

      appMain.addEventListener('touchstart', e => {
        if (!e.touches || e.touches.length !== 1) { touchBlocked = true; return; }
        const t = e.target;
        if (
          state.navDrawerOpen ||
          (lanModal && !lanModal.classList.contains('hidden')) ||
          !backupModal.classList.contains('hidden') ||
          !document.getElementById('confirm-modal').classList.contains('hidden') ||
          (t && t.closest && t.closest('.table-wrap, .theory-ch-list, .mode-nav, .nav-panel, input, textarea, select'))
        ) {
          touchBlocked = true;
          return;
        }
        touchBlocked = false;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
      }, { passive: true });

      appMain.addEventListener('touchend', e => {
        if (touchBlocked || !e.changedTouches || e.changedTouches.length !== 1) return;
        const dt = Date.now() - touchStartTime;
        if (dt > 600) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          if (dx < 0) goRelativeQuestion(1);
          else goRelativeQuestion(-1);
        }
      }, { passive: true });
    }

    const backupModal = document.getElementById('backup-modal');
    document.getElementById('btn-open-backup').addEventListener('click', () => {
      document.getElementById('input-import-text').value = '';
      document.getElementById('input-import-file').value = '';
      backupModal.classList.remove('hidden');
    });
    document.getElementById('btn-close-backup').addEventListener('click', () => backupModal.classList.add('hidden'));
    backupModal.addEventListener('click', e => { if (e.target === backupModal) backupModal.classList.add('hidden'); });

    document.getElementById('btn-export-file').addEventListener('click', async () => {
      try {
        const payload = await apiFetch('/api/backup/export');
        const jsonStr = JSON.stringify(payload, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const d = new Date();
        const dateTag = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        a.href = url;
        a.download = 'OnThi_CNXHKH_SQLite_SaoLuu_' + dateTag + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('Đã tải xuống file sao lưu từ SQLite!');
      } catch (err) {
        showToast('Lỗi xuất sao lưu: ' + err.message);
      }
    });

    document.getElementById('btn-copy-backup').addEventListener('click', async () => {
      try {
        const payload = await apiFetch('/api/backup/export');
        const jsonStr = JSON.stringify(payload);
        const ta = document.getElementById('input-import-text');
        ta.value = jsonStr;
        ta.select();
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(jsonStr).then(() => showToast('Đã sao chép chuỗi JSON sao lưu!')).catch(() => {
            document.execCommand('copy');
            showToast('Đã sao chép chuỗi JSON sao lưu!');
          });
        } else {
          document.execCommand('copy');
          showToast('Đã sao chép chuỗi JSON sao lưu!');
        }
      } catch (err) {
        showToast('Lỗi chép sao lưu: ' + err.message);
      }
    });

    document.getElementById('input-import-file').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        document.getElementById('input-import-text').value = String(ev.target.result || '');
      };
      reader.readAsText(file, 'utf-8');
    });

    document.getElementById('btn-import-apply').addEventListener('click', async () => {
      const txt = document.getElementById('input-import-text').value.trim();
      if (!txt) { showToast('Vui lòng chọn file hoặc dán nội dung JSON sao lưu trước.'); return; }
      let parsed;
      try {
        parsed = JSON.parse(txt);
      } catch (_) {
        showToast('Lỗi: File hoặc chuỗi JSON không hợp lệ!');
        return;
      }
      try {
        const res = await apiFetch('/api/backup/import', { method: 'POST', body: parsed });
        if (res && res.state) applyServerState(res.state);
        if (state.practiceFilter === 'flagged' || state.practiceList.length === 0) initPracticeSession();
        syncWrongSession(false);
        backupModal.classList.add('hidden');
        doSwitchMode(state.mode);
        showToast('Khôi phục tiến độ vào SQLite thành công!');
      } catch (err) {
        showToast('Lỗi khôi phục: ' + err.message);
      }
    });

    document.getElementById('btn-reset-all').addEventListener('click', () => {
      openConfirm('Xóa toàn bộ tiến độ?', 'Mọi câu sai, câu đã đánh dấu, nhật ký làm bài và lịch sử thi thử trong SQLite sẽ bị xóa vĩnh viễn.', 'Xóa toàn bộ', async () => {
        try {
          const res = await apiFetch('/api/reset', { method: 'POST' });
          if (res && res.state) applyServerState(res.state);
          writeLocalJson(SESSION_STORAGE_KEY, null);
          writeLocalJson(EXAM_DRAFT_STORAGE_KEY, null);
          state.practiceOptionCache = {};
          state.practicePositions = {};
          state.tongonOptionCache = {};
          state.tongonPositions = {};
          state.tongonDone = {};
          state.tongonFilter = 'all';
          state.wrongPositions = {};
          state.theoryScrollY = 0;
          state.theoryLastSectionId = '';
          state.theoryCollapsed = {};
          state.theoryQuizOpen = {};
          state.theoryQuizIdx = {};
          state.theoryQuizView = {};
          state.theoryQuizOptionCache = {};
          state.activeTheoryQuizSecId = '';
          state.theoryDone = {};
          state.cramDone = {};
          state.cramCollapsed = {};
          state.cramQuizOpen = {};
          state.cramQuizIdx = {};
          state.cramQuizView = {};
          state.cramQuizOptionCache = {};
          state.activeCramQuizSecId = '';
          state.cramScrollY = 0;
          state.cramLastSectionId = '';
          state.cramChapter = 0;
          state.cramQuery = '';
          pauseCramTimer();
          state.cramRemainSec = 3600;
          state.highlights = [];
          hideHighlightUi();
          state.theoryQuery = '';
          state.theoryChapter = 1;
          state.practiceFilter = 'all';
          state.wrongFilterCh = 'all';
          pauseExamTimer();
          state.examScreen = 'lobby';
          state.activeExam = null;
          updateGlobalBadges();
          syncPracticeSession({ resetOrder: true, forceFreshOptions: true });
          syncWrongSession(true);
          backupModal.classList.add('hidden');
          doSwitchMode(state.mode, { skipSaveSession: true });
          showToast('Đã đặt lại toàn bộ dữ liệu học tập trong SQLite.');
        } catch (err) {
          showToast('Lỗi khi đặt lại dữ liệu: ' + err.message);
        }
      });
    });

    document.getElementById('btn-close-confirm').addEventListener('click', closeConfirm);
    document.getElementById('btn-confirm-cancel').addEventListener('click', closeConfirm);
    document.getElementById('btn-confirm-ok').addEventListener('click', () => {
      const fn = confirmCallback;
      closeConfirm();
      if (typeof fn === 'function') fn();
    });

    document.addEventListener('click', e => {
      if (state.cornerStatsExpanded) {
        const wrap = document.getElementById('corner-stats-widget');
        if (wrap && !wrap.contains(e.target)) {
          state.cornerStatsExpanded = false;
          renderCornerStatsWidget();
        }
      }
      const hlBar = document.getElementById('hl-toolbar');
      const hlPop = document.getElementById('hl-popover');
      const inHlMark = e.target && e.target.closest && e.target.closest('mark.user-hl');
      if (hlBar && !hlBar.classList.contains('hidden') && !hlBar.contains(e.target)) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) hlBar.classList.add('hidden');
      }
      if (hlPop && !hlPop.classList.contains('hidden') && !hlPop.contains(e.target) && !inHlMark) {
        hlPop.classList.add('hidden');
        state.hlEditingId = null;
      }
      const donatePop = document.getElementById('donate-popover');
      const donateBtn = document.getElementById('btn-donate-toggle');
      if (donatePop && !donatePop.classList.contains('hidden') && !donatePop.contains(e.target) && !(donateBtn && donateBtn.contains(e.target))) {
        donatePop.classList.add('hidden');
        if (donateBtn) {
          donateBtn.classList.remove('is-open');
          donateBtn.setAttribute('aria-expanded', 'false');
        }
      }
    });

    const donateToggleBtn = document.getElementById('btn-donate-toggle');
    const donateCloseBtn = document.getElementById('btn-donate-close');
    const donatePopover = document.getElementById('donate-popover');
    if (donateToggleBtn && donatePopover) {
      donateToggleBtn.addEventListener('click', e => {
        e.stopPropagation();
        const willOpen = donatePopover.classList.contains('hidden');
        donatePopover.classList.toggle('hidden', !willOpen);
        donateToggleBtn.classList.toggle('is-open', willOpen);
        donateToggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (willOpen) {
          const rect = donateToggleBtn.getBoundingClientRect();
          if (window.innerWidth > 900) {
            donatePopover.style.top = (rect.bottom + 8) + 'px';
            donatePopover.style.right = Math.max(12, window.innerWidth - rect.right) + 'px';
            donatePopover.style.left = 'auto';
          } else {
            donatePopover.style.top = (rect.bottom + 8) + 'px';
            donatePopover.style.left = '12px';
            donatePopover.style.right = '12px';
          }
        }
      });
    }
    if (donateCloseBtn && donatePopover) {
      donateCloseBtn.addEventListener('click', () => {
        donatePopover.classList.add('hidden');
        if (donateToggleBtn) {
          donateToggleBtn.classList.remove('is-open');
          donateToggleBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    const viewTheoryEl = document.getElementById('view-theory');
    if (viewTheoryEl) {
      viewTheoryEl.addEventListener('mouseup', () => setTimeout(handleTheorySelectionEnd, 15));
      viewTheoryEl.addEventListener('touchend', () => setTimeout(handleTheorySelectionEnd, 120), { passive: true });
      viewTheoryEl.addEventListener('click', e => {
        const mark = e.target && e.target.closest ? e.target.closest('mark.user-hl') : null;
        if (mark && mark.dataset.hlId) {
          e.stopPropagation();
          openHighlightPopover(mark.dataset.hlId, mark.getBoundingClientRect());
        }
      });
    }

    const viewCramEl = document.getElementById('view-cram');
    if (viewCramEl) {
      viewCramEl.addEventListener('mouseup', () => setTimeout(handleTheorySelectionEnd, 15));
      viewCramEl.addEventListener('touchend', () => setTimeout(handleTheorySelectionEnd, 120), { passive: true });
      viewCramEl.addEventListener('click', e => {
        const mark = e.target && e.target.closest ? e.target.closest('mark.user-hl') : null;
        if (mark && mark.dataset.hlId) {
          e.stopPropagation();
          openHighlightPopover(mark.dataset.hlId, mark.getBoundingClientRect());
        }
      });
    }

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const dp = document.getElementById('donate-popover');
        if (dp && !dp.classList.contains('hidden')) {
          dp.classList.add('hidden');
          const db = document.getElementById('btn-donate-toggle');
          if (db) { db.classList.remove('is-open'); db.setAttribute('aria-expanded', 'false'); }
          return;
        }
        const hlBar = document.getElementById('hl-toolbar');
        const hlPop = document.getElementById('hl-popover');
        if ((hlBar && !hlBar.classList.contains('hidden')) || (hlPop && !hlPop.classList.contains('hidden'))) {
          hideHighlightUi();
          return;
        }
        if (state.cornerStatsExpanded) { state.cornerStatsExpanded = false; renderCornerStatsWidget(); return; }
        if (state.navDrawerOpen) { closeNavDrawer(); return; }
        if (lanModal && !lanModal.classList.contains('hidden')) { lanModal.classList.add('hidden'); return; }
      }
      const target = e.target;
      const tag = (target && target.tagName) ? target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (target && target.isContentEditable)) return;
      if (!document.getElementById('backup-modal').classList.contains('hidden')) return;
      if (!document.getElementById('confirm-modal').classList.contains('hidden')) return;
      if (lanModal && !lanModal.classList.contains('hidden')) return;

      const isFlagKey = !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'KeyF' || (e.key || '').toLowerCase() === 'f');
      const isHighlightKey = !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'KeyH' || (e.key || '').toLowerCase() === 'h');
      const isSpaceKey = !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Space' || e.key === ' ');
      const optIdx = getOptionIndexFromKey(e);

      if (state.mode === 'theory') {
        if (isHighlightKey) {
          e.preventDefault();
          const sel = window.getSelection ? window.getSelection() : null;
          if (state.hlPendingSelection && sel && !sel.isCollapsed) {
            createHighlightFromPending(state.hlPenColor || 'yellow', false);
          } else {
            toggleHighlightPen();
          }
          return;
        }
        const ctx = getActiveTheoryQuizContext();
        if (ctx) {
          if (isSpaceKey) {
            e.preventDefault();
            const delta = e.shiftKey ? -1 : 1;
            const next = Math.min(Math.max(0, ctx.idx + delta), ctx.total - 1);
            if (next !== ctx.idx) {
              state.theoryQuizIdx[ctx.secId] = next;
              state.activeTheoryQuizSecId = ctx.secId;
              saveWorkspaceSession(false);
              refreshSectionQuizDom(ctx.secId);
            }
          } else if (e.key === 'ArrowLeft' && ctx.idx > 0) {
            state.theoryQuizIdx[ctx.secId] = ctx.idx - 1;
            state.activeTheoryQuizSecId = ctx.secId;
            saveWorkspaceSession(false);
            refreshSectionQuizDom(ctx.secId);
          } else if (e.key === 'ArrowRight' && ctx.idx < ctx.total - 1) {
            state.theoryQuizIdx[ctx.secId] = ctx.idx + 1;
            state.activeTheoryQuizSecId = ctx.secId;
            saveWorkspaceSession(false);
            refreshSectionQuizDom(ctx.secId);
          } else if (isFlagKey) {
            e.preventDefault();
            state.activeTheoryQuizSecId = ctx.secId;
            toggleFlag(ctx.qId);
            refreshSectionQuizDom(ctx.secId);
          } else if (!ctx.item.submitted && optIdx !== -1) {
            const btn = ctx.box.querySelector('[data-sq-opt="' + optIdx + '"]');
            if (btn) { e.preventDefault(); btn.click(); }
          }
        }
      } else if (state.mode === 'cram') {
        if (isHighlightKey) {
          e.preventDefault();
          const sel = window.getSelection ? window.getSelection() : null;
          if (state.hlPendingSelection && sel && !sel.isCollapsed) {
            createHighlightFromPending(state.hlPenColor || 'yellow', false);
          } else {
            toggleHighlightPen();
          }
          return;
        }
        const ctx = getActiveCramQuizContext();
        if (ctx) {
          if (isSpaceKey) {
            e.preventDefault();
            const delta = e.shiftKey ? -1 : 1;
            const next = Math.min(Math.max(0, ctx.idx + delta), ctx.total - 1);
            if (next !== ctx.idx) {
              state.cramQuizIdx[ctx.secId] = next;
              state.activeCramQuizSecId = ctx.secId;
              saveWorkspaceSession(false);
              refreshCramQuizDom(ctx.secId);
            }
          } else if (e.key === 'ArrowLeft' && ctx.idx > 0) {
            state.cramQuizIdx[ctx.secId] = ctx.idx - 1;
            state.activeCramQuizSecId = ctx.secId;
            saveWorkspaceSession(false);
            refreshCramQuizDom(ctx.secId);
          } else if (e.key === 'ArrowRight' && ctx.idx < ctx.total - 1) {
            state.cramQuizIdx[ctx.secId] = ctx.idx + 1;
            state.activeCramQuizSecId = ctx.secId;
            saveWorkspaceSession(false);
            refreshCramQuizDom(ctx.secId);
          } else if (isFlagKey) {
            e.preventDefault();
            state.activeCramQuizSecId = ctx.secId;
            toggleFlag(ctx.qId);
            refreshCramQuizDom(ctx.secId);
          } else if (!ctx.item.submitted && optIdx !== -1) {
            const btn = ctx.box.querySelector('[data-cq-opt="' + optIdx + '"]');
            if (btn) { e.preventDefault(); btn.click(); }
          }
        }
      } else if (state.mode === 'practice' && state.practiceList.length > 0) {
        const item = state.practiceList[state.practiceIdx];
        if (isSpaceKey) { e.preventDefault(); goRelativeQuestion(e.shiftKey ? -1 : 1); }
        else if (e.key === 'ArrowLeft' && state.practiceIdx > 0) { state.practiceIdx--; saveCurrentPracticePosition(); saveWorkspaceSession(false); renderPractice(); }
        else if (e.key === 'ArrowRight' && state.practiceIdx < state.practiceList.length - 1) { state.practiceIdx++; saveCurrentPracticePosition(); saveWorkspaceSession(false); renderPractice(); }
        else if (isFlagKey) { e.preventDefault(); toggleFlag(item.id); renderPractice(); }
        else if (!item.submitted && optIdx !== -1) {
          const btn = document.querySelector('[data-p-opt="' + optIdx + '"]');
          if (btn) { e.preventDefault(); btn.click(); }
        }
      } else if (state.mode === 'tongon' && state.tongonList.length > 0) {
        const item = state.tongonList[state.tongonIdx];
        if (isSpaceKey) { e.preventDefault(); goRelativeQuestion(e.shiftKey ? -1 : 1); }
        else if (e.key === 'ArrowLeft' && state.tongonIdx > 0) { state.tongonIdx--; saveCurrentTongonPosition(); saveWorkspaceSession(false); renderTongon(); }
        else if (e.key === 'ArrowRight' && state.tongonIdx < state.tongonList.length - 1) { state.tongonIdx++; saveCurrentTongonPosition(); saveWorkspaceSession(false); renderTongon(); }
        else if (isFlagKey) { e.preventDefault(); toggleFlag(item.id); renderTongon(); }
        else if (!item.submitted && optIdx !== -1) {
          const btn = document.querySelector('[data-to-opt="' + optIdx + '"]');
          if (btn) { e.preventDefault(); btn.click(); }
        }
      } else if (state.mode === 'wrong' && state.wrongList.length > 0) {
        const item = state.wrongList[state.wrongIdx];
        if (isSpaceKey) { e.preventDefault(); goRelativeQuestion(e.shiftKey ? -1 : 1); }
        else if (e.key === 'ArrowLeft' && state.wrongIdx > 0) { state.wrongIdx--; saveCurrentWrongPosition(); saveWorkspaceSession(false); renderWrong(); }
        else if (e.key === 'ArrowRight' && state.wrongIdx < state.wrongList.length - 1) { state.wrongIdx++; saveCurrentWrongPosition(); saveWorkspaceSession(false); renderWrong(); }
        else if (isFlagKey) { e.preventDefault(); toggleFlag(item.id); renderWrong(); }
        else if (!item.submitted && optIdx !== -1) {
          const btn = document.querySelector('[data-w-opt="' + optIdx + '"]');
          if (btn) { e.preventDefault(); btn.click(); }
        }
      } else if (state.mode === 'exam' && state.examScreen === 'running' && state.activeExam) {
        const ex = state.activeExam;
        const item = ex.questions[ex.currentIdx];
        if (isSpaceKey) { e.preventDefault(); goRelativeQuestion(e.shiftKey ? -1 : 1); }
        else if (e.key === 'ArrowLeft' && ex.currentIdx > 0) { ex.currentIdx--; saveExamDraft(false); renderExam(); }
        else if (e.key === 'ArrowRight' && ex.currentIdx < ex.questions.length - 1) { ex.currentIdx++; saveExamDraft(false); renderExam(); }
        else if (isFlagKey) { e.preventDefault(); toggleFlag(item.id); renderExam(); }
        else if (optIdx !== -1) {
          const btn = document.querySelector('[data-ex-opt="' + optIdx + '"]');
          if (btn) { e.preventDefault(); btn.click(); }
        }
      }
    });

    // Save reading scroll position & update active quiz focus in Theory & Cram modes
    let scrollSaveTimer = null;
    window.addEventListener('scroll', () => {
      if (state.mode === 'theory' && !restoringTheoryScroll) {
        updateTheoryQuizKbdFocus();
        clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(() => {
          captureTheoryScrollPosition();
          saveWorkspaceSession(false);
        }, 280);
      } else if (state.mode === 'cram' && !restoringCramScroll) {
        updateCramQuizKbdFocus();
        clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(() => {
          captureCramScrollPosition();
          saveWorkspaceSession(false);
        }, 280);
      }
    }, { passive: true });

    // Flush session & exam draft before reload / tab close / backgrounding
    const flushOnLeave = () => {
      captureTheoryScrollPosition();
      captureCramScrollPosition();
      saveCurrentPracticePosition();
      saveCurrentTongonPosition();
      saveCurrentWrongPosition();
      flushWorkspaceSession(true);
      if (state.examScreen === 'running' && state.activeExam) {
        flushExamDraft(true);
      }
    };
    window.addEventListener('pagehide', flushOnLeave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnLeave();
    });
  }

  /* =====================================================================
     11. BOOTSTRAP (Restores exact tab, filter, question, scroll & exam draft)
  ===================================================================== */
  async function init() {
    bindGlobalEvents();
    try {
      const payload = await apiFetch('/api/bootstrap');
      THEORY = payload.theory || { meta: {}, chapters: [] };
      QUESTIONS = Array.isArray(payload.questions) ? payload.questions : [];
      TONGON_QUESTIONS = Array.isArray(payload.tongonQuestions) ? payload.tongonQuestions : [];
      CRAM_1H = payload.cram1h || { meta: {}, chapters: [] };
      CRAM_SEC_BY_ID = Object.create(null);
      (CRAM_1H.chapters || []).forEach(ch => {
        (ch.sections || []).forEach(sec => {
          CRAM_SEC_BY_ID[sec.id] = sec;
        });
      });
      SECTION_QUIZZES = payload.sectionQuizzes || { meta: {}, sections: {}, extra_questions: [] };
      EXTRA_QUESTIONS = Array.isArray(SECTION_QUIZZES.extra_questions) ? SECTION_QUIZZES.extra_questions : [];
      SEC_META_BY_ID = Object.create(null);
      (THEORY.chapters || []).forEach(ch => {
        (ch.sections || []).forEach(sec => {
          SEC_META_BY_ID[sec.id] = { code: sec.code, title: sec.title, chapter: ch.chapter_number };
        });
      });
      Q_BY_ID = Object.create(null);
      QUESTIONS.forEach(q => { Q_BY_ID[q.id] = q; });
      EXTRA_QUESTIONS.forEach(q => { Q_BY_ID[q.id] = q; });
      TONGON_QUESTIONS.forEach(q => { Q_BY_ID[q.id] = q; });
      FIXED_SETS = buildFixedSets();
      applyServerState(payload.state);

      // Merge SQLite workspace session with localStorage mirror (pick newest)
      const serverSession = (payload.state && payload.state.session) ? payload.state.session : {};
      const serverWs = serverSession.workspace || null;
      const localWs = readLocalJson(SESSION_STORAGE_KEY);
      const serverWsTs = (serverWs && Number(serverWs.updatedAt)) || 0;
      const localWsTs = (localWs && Number(localWs.updatedAt)) || 0;
      if (localWs && localWsTs > serverWsTs) {
        applyWorkspaceSnapshot(localWs);
        flushWorkspaceSession(false);
      } else if (serverWs) {
        applyWorkspaceSnapshot(serverWs);
      }

      // Restore in-progress exam draft (pick newest)
      const serverDraft = serverSession.activeExamDraft || null;
      const localDraft = readLocalJson(EXAM_DRAFT_STORAGE_KEY);
      const serverDraftTs = (serverDraft && Number(serverDraft.updatedAt)) || 0;
      const localDraftTs = (localDraft && Number(localDraft.updatedAt)) || 0;
      const chosenDraft = (localDraft && localDraftTs > serverDraftTs) ? localDraft : serverDraft;
      if (chosenDraft) {
        const restored = restoreExamDraft(chosenDraft);
        if (restored && localDraft && localDraftTs > serverDraftTs) {
          flushExamDraft(false);
        }
      }

      updateGlobalBadges();
      syncPracticeSession({ resetOrder: true, forceFreshOptions: false });
      syncTongonSession({ resetOrder: true, forceFreshOptions: false });
      doSwitchMode(state.mode, { skipScrollTop: true, skipSaveSession: true });
      connectSyncSocket();
    } catch (err) {
      document.getElementById('view-theory').innerHTML =
        '<div class="card empty-state">' +
          '<h3>Không thể tải dữ liệu từ dữ liệu ôn thi</h3>' +
          '<p>' + esc(err.message) + '</p>' +
          '<button class="btn btn-primary btn-sm" onclick="location.reload()">Thử lại</button>' +
        '</div>';
    }
  }

  // Android PWA Install Prompt
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = document.getElementById('btn-install-pwa');
    if (btn) btn.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    const btn = document.getElementById('btn-install-pwa');
    if (btn) btn.classList.add('hidden');
    showToast('Đã cài đặt ứng dụng Ôn Thi CNXHKH lên màn hình chính!');
  });
  const installBtn = document.getElementById('btn-install-pwa');
  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try { await deferredInstallPrompt.userChoice; } catch (_) {}
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });
  }

  init();
})();
