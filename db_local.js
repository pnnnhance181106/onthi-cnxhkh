(function (global) {
  'use strict';

  const DB_NAME = 'onthi_cnxhkh_pwa_v1';
  const DB_VERSION = 1;

  const DEFAULT_PREFS = {
    theme: 'light',
    includeExamWrongs: false,
    theoryHighOnly: false,
    examTimerOn: true,
    padRemainderSet: false
  };

  const DEFAULT_WORKSPACE = {
    mode: 'theory',
    theoryChapter: 1,
    theoryPrevChapter: 1,
    theoryQuery: '',
    theoryCollapsed: {},
    theoryQuizOpen: {},
    theoryQuizIdx: {},
    theoryQuizView: {},
    theoryScrollY: 0,
    theoryLastSectionId: '',
    practiceFilter: 'all',
    practiceShuffleOrder: false,
    practicePositions: {},
    wrongFilterCh: 'all',
    wrongPositions: {},
    tongonFilter: 'all',
    tongonShuffleOrder: false,
    tongonPositions: {},
    cramChapter: 0,
    cramQuery: '',
    cramCollapsed: {},
    cramQuizOpen: {},
    cramQuizIdx: {},
    cramQuizView: {},
    cramScrollY: 0,
    cramLastSectionId: '',
    cramRemainSec: 3600,
    updatedAt: 0
  };

  let dbPromise = null;
  let cachedTheory = null;
  let cachedQuestions = null;
  let cachedSectionQuizzes = null;
  let extraQuestions = [];
  let cachedTongonQuestions = null;
  let cachedCram1h = null;
  let questionsById = Object.create(null);

  // Fallback in-memory store if IndexedDB is blocked
  const memFallback = {
    kv: Object.create(null),
    practice_attempts: [],
    exam_history: [],
    nextAttemptId: 1,
    nextExamId: 1
  };
  let idbAvailable = typeof indexedDB !== 'undefined';

  function openDb() {
    if (!idbAvailable) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.createObjectStore('kv', { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains('practice_attempts')) {
            db.createObjectStore('practice_attempts', { keyPath: 'id', autoIncrement: true });
          }
          if (!db.objectStoreNames.contains('exam_history')) {
            db.createObjectStore('exam_history', { keyPath: 'id', autoIncrement: true });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          idbAvailable = false;
          resolve(null);
        };
      } catch (_) {
        idbAvailable = false;
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function kvGet(key, fallback) {
    const db = await openDb();
    if (!db) {
      return Object.prototype.hasOwnProperty.call(memFallback.kv, key) ? memFallback.kv[key] : fallback;
    }
    return new Promise((resolve) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
      req.onerror = () => resolve(fallback);
    });
  }

  async function kvSet(key, value) {
    memFallback.kv[key] = value;
    const db = await openDb();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function kvDelete(key) {
    delete memFallback.kv[key];
    const db = await openDb();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function storeGetAll(storeName) {
    const db = await openDb();
    if (!db) return (memFallback[storeName] || []).slice();
    return new Promise((resolve) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  }

  async function storeAdd(storeName, record) {
    const db = await openDb();
    if (!db) {
      const id = storeName === 'practice_attempts' ? memFallback.nextAttemptId++ : memFallback.nextExamId++;
      const copy = Object.assign({ id }, record);
      memFallback[storeName].push(copy);
      return id;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).add(record);
      req.onsuccess = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function storeGet(storeName, id) {
    const numId = Number(id);
    const db = await openDb();
    if (!db) {
      return (memFallback[storeName] || []).find(x => x.id === numId) || null;
    }
    return new Promise((resolve) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(numId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  async function storeDelete(storeName, id) {
    const numId = Number(id);
    const db = await openDb();
    if (!db) {
      memFallback[storeName] = (memFallback[storeName] || []).filter(x => x.id !== numId);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(numId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function storeClear(storeName) {
    if (storeName === 'kv') memFallback.kv = Object.create(null);
    else memFallback[storeName] = [];
    const db = await openDb();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function loadStaticData() {
    if (!cachedTheory) {
      const r1 = await fetch('./data/theory.json');
      if (!r1.ok) throw new Error('Không tải được theory.json');
      cachedTheory = await r1.json();
    }
    if (!cachedQuestions) {
      const r2 = await fetch('./data/questions.json');
      if (!r2.ok) throw new Error('Không tải được questions.json');
      cachedQuestions = await r2.json();
    }
    if (!cachedSectionQuizzes) {
      try {
        const r3 = await fetch('./data/section_quizzes.json');
        if (r3.ok) cachedSectionQuizzes = await r3.json();
        else cachedSectionQuizzes = { meta: {}, sections: {}, extra_questions: [] };
      } catch (_) {
        cachedSectionQuizzes = { meta: {}, sections: {}, extra_questions: [] };
      }
      extraQuestions = Array.isArray(cachedSectionQuizzes.extra_questions)
        ? cachedSectionQuizzes.extra_questions
        : [];
    }
    if (!cachedTongonQuestions) {
      try {
        const r4 = await fetch('./data/tong_on_350.json');
        if (r4.ok) cachedTongonQuestions = await r4.json();
        else cachedTongonQuestions = [];
      } catch (_) {
        cachedTongonQuestions = [];
      }
    }
    if (!cachedCram1h) {
      try {
        const r5 = await fetch('./data/cram_1h.json');
        if (r5.ok) cachedCram1h = await r5.json();
        else cachedCram1h = { meta: {}, chapters: [] };
      } catch (_) {
        cachedCram1h = { meta: {}, chapters: [] };
      }
    }
    questionsById = Object.create(null);
    cachedQuestions.forEach(q => { questionsById[q.id] = q; });
    extraQuestions.forEach(q => { questionsById[q.id] = q; });
    cachedTongonQuestions.forEach(q => { questionsById[q.id] = q; });
  }

  function summarizeExam(row) {
    return {
      id: row.id,
      examUid: row.examUid || ('DB_' + row.id),
      title: row.title,
      fixedIndex: row.fixedIndex ?? null,
      isPadded: !!row.isPadded,
      score: Number(Number(row.score || 0).toFixed(2)),
      correct: Number(row.correct || 0),
      wrong: Number(row.wrong || 0),
      blank: Number(row.blank || 0),
      total: Number(row.total || 0),
      elapsedSec: Number(row.elapsedSec || 0),
      startedAt: row.startedAt || '',
      finishedAt: row.finishedAt || '',
      date: row.date || row.displayDate || '',
      hasDetails: Array.isArray(row.questions) && row.questions.length > 0
    };
  }

  async function getFullState() {
    const [prefs, flags, wrongPractice, wrongExam, practiceDone, theoryDone, tongonDone, cramDone, highlights, fixedScores, workspace, activeExamDraft, exams] =
      await Promise.all([
        kvGet('prefs', {}),
        kvGet('flags', {}),
        kvGet('wrong_practice', {}),
        kvGet('wrong_exam', {}),
        kvGet('practice_done', {}),
        kvGet('theory_done', {}),
        kvGet('tongon_done', {}),
        kvGet('cram_done', {}),
        kvGet('highlights', []),
        kvGet('fixed_scores', {}),
        kvGet('session_workspace', null),
        kvGet('session_exam_draft', null),
        storeGetAll('exam_history')
      ]);

    const sortedExams = exams.slice().sort((a, b) => (b.id || 0) - (a.id || 0)).map(summarizeExam);
    return {
      prefs: Object.assign({}, DEFAULT_PREFS, prefs || {}),
      flags: flags || {},
      wrongPractice: wrongPractice || {},
      wrongExam: wrongExam || {},
      practiceDone: practiceDone || {},
      theoryDone: theoryDone || {},
      tongonDone: tongonDone || {},
      cramDone: cramDone || {},
      highlights: Array.isArray(highlights) ? highlights : [],
      fixedScores: fixedScores || {},
      examHistory: sortedExams,
      session: {
        workspace: Object.assign({}, DEFAULT_WORKSPACE, workspace || {}),
        activeExamDraft: activeExamDraft && Array.isArray(activeExamDraft.questions) ? activeExamDraft : null
      }
    };
  }

  async function recomputeFixedScoresFromExams(exams) {
    const map = {};
    exams.forEach(ex => {
      if (ex.fixedIndex === null || ex.fixedIndex === undefined) return;
      const key = String(ex.fixedIndex);
      const prev = map[key];
      const sc = Number(Number(ex.score || 0).toFixed(2));
      if (!prev) {
        map[key] = {
          bestScore: sc,
          bestCorrect: Number(ex.correct || 0),
          total: Number(ex.total || 0),
          attempts: 1,
          lastAt: ex.finishedAt || new Date().toISOString()
        };
      } else {
        prev.attempts += 1;
        if (sc > prev.bestScore) {
          prev.bestScore = sc;
          prev.bestCorrect = Number(ex.correct || 0);
          prev.total = Number(ex.total || 0);
        }
        if (ex.finishedAt && (!prev.lastAt || ex.finishedAt > prev.lastAt)) {
          prev.lastAt = ex.finishedAt;
        }
      }
    });
    await kvSet('fixed_scores', map);
    return map;
  }

  async function request(url, options) {
    const opts = options || {};
    const method = (opts.method || 'GET').toUpperCase();
    const rawBody = opts.body;
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;

    const u = new URL(url, 'http://localhost');
    const path = u.pathname;

    if (path === '/api/bootstrap' && method === 'GET') {
      await loadStaticData();
      const state = await getFullState();
      return {
        theory: cachedTheory,
        questions: cachedQuestions,
        sectionQuizzes: cachedSectionQuizzes,
        tongonQuestions: cachedTongonQuestions,
        cram1h: cachedCram1h,
        state
      };
    }

    if (path === '/api/state' && method === 'GET') {
      return await getFullState();
    }

    if (path === '/api/prefs' && method === 'PUT') {
      const cur = await kvGet('prefs', {});
      const merged = Object.assign({}, DEFAULT_PREFS, cur, body || {});
      await kvSet('prefs', merged);
      return { ok: true, prefs: merged };
    }

    if (path === '/api/flags/toggle' && method === 'POST') {
      const qId = body && body.questionId;
      const flags = Object.assign({}, await kvGet('flags', {}));
      let flagged = false;
      if (flags[qId]) {
        delete flags[qId];
        flagged = false;
      } else {
        flags[qId] = true;
        flagged = true;
      }
      await kvSet('flags', flags);
      return { ok: true, questionId: qId, flagged };
    }

    if (path === '/api/practice/answer' && method === 'POST') {
      const qId = body.questionId;
      const q = questionsById[qId] || { chapter: 1 };
      const isCorrect = !!body.isCorrect;
      const nowIso = new Date().toISOString();

      await storeAdd('practice_attempts', {
        mode: body.mode || 'practice',
        questionId: qId,
        chapter: Number(q.chapter || 1),
        selectedText: body.selectedText || '',
        correctText: body.correctText || '',
        isCorrect,
        answeredAt: nowIso
      });

      const practiceDone = Object.assign({}, await kvGet('practice_done', {}));
      const prev = practiceDone[qId] || { correct: false, attempts: 0, correctCount: 0, wrongCount: 0 };
      const entry = {
        correct: isCorrect,
        attempts: (prev.attempts || 0) + 1,
        correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
        wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
        lastSelectedText: body.selectedText || '',
        lastAnsweredAt: nowIso
      };
      practiceDone[qId] = entry;
      await kvSet('practice_done', practiceDone);

      let wrongEntry = null;
      if (!isCorrect) {
        const wrongPractice = Object.assign({}, await kvGet('wrong_practice', {}));
        const wp = wrongPractice[qId] || { count: 0, lastWrongAt: '' };
        wrongEntry = { count: (wp.count || 0) + 1, lastWrongAt: nowIso };
        wrongPractice[qId] = wrongEntry;
        await kvSet('wrong_practice', wrongPractice);
      }

      return { ok: true, practiceDone: entry, wrongPractice: wrongEntry };
    }

    if (path === '/api/practice/clear' && method === 'POST') {
      const ids = Array.isArray(body && body.questionIds) ? body.questionIds : [];
      const practiceDone = Object.assign({}, await kvGet('practice_done', {}));
      let cleared = 0;
      ids.forEach(id => {
        if (practiceDone[id]) {
          delete practiceDone[id];
          cleared++;
        }
      });
      await kvSet('practice_done', practiceDone);
      return { ok: true, cleared, state: await getFullState() };
    }

    if (path === '/api/theory/answer' && method === 'POST') {
      const secId = body.sectionId || '';
      const qId = body.questionId;
      const key = secId + ':' + qId;
      const q = questionsById[qId] || { chapter: 1 };
      const isCorrect = !!body.isCorrect;
      const nowIso = new Date().toISOString();

      await storeAdd('practice_attempts', {
        mode: 'practice',
        questionId: qId,
        chapter: Number(q.chapter || 1),
        selectedText: body.selectedText || '',
        correctText: body.correctText || '',
        isCorrect,
        answeredAt: nowIso
      });

      const theoryDone = Object.assign({}, await kvGet('theory_done', {}));
      const prev = theoryDone[key] || { attempts: 0, correctCount: 0, wrongCount: 0 };
      const entry = {
        sectionId: secId,
        questionId: qId,
        correct: isCorrect,
        attempts: (prev.attempts || 0) + 1,
        correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
        wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
        lastSelectedText: body.selectedText || '',
        lastAnsweredAt: nowIso
      };
      theoryDone[key] = entry;
      await kvSet('theory_done', theoryDone);

      let wrongEntry = null;
      if (!isCorrect) {
        const wrongPractice = Object.assign({}, await kvGet('wrong_practice', {}));
        const wp = wrongPractice[qId] || { count: 0, lastWrongAt: '' };
        wrongEntry = { count: (wp.count || 0) + 1, lastWrongAt: nowIso };
        wrongPractice[qId] = wrongEntry;
        await kvSet('wrong_practice', wrongPractice);
      }

      return { ok: true, theoryKey: key, theoryDone: entry, wrongPractice: wrongEntry };
    }

    if (path === '/api/theory/clear' && method === 'POST') {
      const secId = body && body.sectionId ? body.sectionId : '';
      const ids = Array.isArray(body && body.questionIds) ? body.questionIds : [];
      const theoryDone = Object.assign({}, await kvGet('theory_done', {}));
      let cleared = 0;
      ids.forEach(id => {
        const k = secId + ':' + id;
        if (theoryDone[k]) {
          delete theoryDone[k];
          cleared++;
        }
      });
      await kvSet('theory_done', theoryDone);
      return { ok: true, cleared, state: await getFullState() };
    }

    if (path === '/api/highlights' && method === 'POST') {
      const allowed = ['yellow', 'green', 'blue', 'pink', 'orange'];
      const color = allowed.includes(body && body.color) ? body.color : 'yellow';
      const list = Array.isArray(await kvGet('highlights', [])) ? (await kvGet('highlights', [])).slice() : [];
      const id = String((body && body.id) || ('hl_' + Date.now()));
      const existingIdx = list.findIndex(x => x && x.id === id);
      let entry;
      if (existingIdx >= 0) {
        entry = Object.assign({}, list[existingIdx], {
          color,
          note: String((body && body.note) || '')
        });
        list[existingIdx] = entry;
      } else {
        entry = {
          id,
          sectionId: String((body && body.sectionId) || ''),
          text: String((body && body.text) || ''),
          color,
          note: String((body && body.note) || ''),
          createdAt: new Date().toISOString()
        };
        list.push(entry);
      }
      await kvSet('highlights', list);
      return { ok: true, highlight: entry };
    }

    if (path.startsWith('/api/highlights/') && method === 'DELETE') {
      const hlId = decodeURIComponent(path.slice('/api/highlights/'.length));
      const list = Array.isArray(await kvGet('highlights', [])) ? await kvGet('highlights', []) : [];
      const next = list.filter(x => x && x.id !== hlId);
      await kvSet('highlights', next);
      return { ok: true, deleted: next.length !== list.length };
    }

    if (path === '/api/highlights' && method === 'DELETE') {
      const secId = u.searchParams.get('section_id');
      const list = Array.isArray(await kvGet('highlights', [])) ? await kvGet('highlights', []) : [];
      const next = secId ? list.filter(x => x && x.sectionId !== secId) : [];
      await kvSet('highlights', next);
      return { ok: true, cleared: list.length - next.length };
    }

    if (path === '/api/tongon/answer' && method === 'POST') {
      const qId = body.questionId;
      const q = questionsById[qId] || { chapter: 1 };
      const isCorrect = !!body.isCorrect;
      const nowIso = new Date().toISOString();

      await storeAdd('practice_attempts', {
        mode: 'practice',
        questionId: qId,
        chapter: Number(q.chapter || 1),
        selectedText: body.selectedText || '',
        correctText: body.correctText || '',
        isCorrect,
        answeredAt: nowIso
      });

      const tongonDone = Object.assign({}, await kvGet('tongon_done', {}));
      const prev = tongonDone[qId] || { correct: false, attempts: 0, correctCount: 0, wrongCount: 0 };
      const entry = {
        correct: isCorrect,
        attempts: (prev.attempts || 0) + 1,
        correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
        wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
        lastSelectedText: body.selectedText || '',
        lastAnsweredAt: nowIso
      };
      tongonDone[qId] = entry;
      await kvSet('tongon_done', tongonDone);

      let wrongEntry = null;
      if (!isCorrect) {
        const wrongPractice = Object.assign({}, await kvGet('wrong_practice', {}));
        const wp = wrongPractice[qId] || { count: 0, lastWrongAt: '' };
        wrongEntry = { count: (wp.count || 0) + 1, lastWrongAt: nowIso };
        wrongPractice[qId] = wrongEntry;
        await kvSet('wrong_practice', wrongPractice);
      }

      return { ok: true, tongonDone: entry, wrongPractice: wrongEntry };
    }

    if (path === '/api/tongon/clear' && method === 'POST') {
      const ids = Array.isArray(body && body.questionIds) ? body.questionIds : [];
      const tongonDone = Object.assign({}, await kvGet('tongon_done', {}));
      let cleared = 0;
      ids.forEach(id => {
        if (tongonDone[id]) {
          delete tongonDone[id];
          cleared++;
        }
      });
      await kvSet('tongon_done', tongonDone);
      return { ok: true, cleared, state: await getFullState() };
    }

    if (path === '/api/cram/answer' && method === 'POST') {
      const secId = body && body.sectionId ? String(body.sectionId) : '';
      const qId = body && body.questionId ? String(body.questionId) : '';
      const q = questionsById[qId] || { chapter: 1 };
      const isCorrect = !!body.isCorrect;
      const nowIso = new Date().toISOString();

      await storeAdd('practice_attempts', {
        mode: 'practice',
        questionId: qId,
        chapter: Number(q.chapter || 1),
        selectedText: body.selectedText || '',
        correctText: body.correctText || '',
        isCorrect,
        answeredAt: nowIso
      });

      const key = secId + ':' + qId;
      const cramDone = Object.assign({}, await kvGet('cram_done', {}));
      const prev = cramDone[key] || { attempts: 0, correctCount: 0, wrongCount: 0 };
      const entry = {
        sectionId: secId,
        questionId: qId,
        correct: isCorrect,
        attempts: (prev.attempts || 0) + 1,
        correctCount: (prev.correctCount || 0) + (isCorrect ? 1 : 0),
        wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
        lastSelectedText: body.selectedText || '',
        lastAnsweredAt: nowIso
      };
      cramDone[key] = entry;
      await kvSet('cram_done', cramDone);

      let wrongEntry = null;
      if (!isCorrect) {
        const wrongPractice = Object.assign({}, await kvGet('wrong_practice', {}));
        const wp = wrongPractice[qId] || { count: 0, lastWrongAt: '' };
        wrongEntry = { count: (wp.count || 0) + 1, lastWrongAt: nowIso };
        wrongPractice[qId] = wrongEntry;
        await kvSet('wrong_practice', wrongPractice);
      }

      return { ok: true, cramKey: key, cramDone: entry, wrongPractice: wrongEntry };
    }

    if (path === '/api/cram/clear' && method === 'POST') {
      const secId = body && body.sectionId ? body.sectionId : '';
      const ids = Array.isArray(body && body.questionIds) ? body.questionIds : [];
      const cramDone = Object.assign({}, await kvGet('cram_done', {}));
      let cleared = 0;
      ids.forEach(id => {
        const k = secId + ':' + id;
        if (cramDone[k]) {
          delete cramDone[k];
          cleared++;
        }
      });
      await kvSet('cram_done', cramDone);
      return { ok: true, cleared, state: await getFullState() };
    }

    if (path.startsWith('/api/wrong/') && method === 'DELETE') {
      const qId = decodeURIComponent(path.slice('/api/wrong/'.length));
      const [wp, we] = await Promise.all([
        kvGet('wrong_practice', {}),
        kvGet('wrong_exam', {})
      ]);
      const nextWp = Object.assign({}, wp);
      const nextWe = Object.assign({}, we);
      delete nextWp[qId];
      delete nextWe[qId];
      await Promise.all([kvSet('wrong_practice', nextWp), kvSet('wrong_exam', nextWe)]);
      return { ok: true };
    }

    if (path === '/api/session/workspace' && method === 'PUT') {
      const cur = await kvGet('session_workspace', {});
      const merged = Object.assign({}, DEFAULT_WORKSPACE, cur, body || {});
      if (!merged.updatedAt) merged.updatedAt = Date.now();
      await kvSet('session_workspace', merged);
      return { ok: true, workspace: merged };
    }

    if (path === '/api/session/exam-draft' && method === 'PUT') {
      await kvSet('session_exam_draft', body || null);
      return { ok: true };
    }

    if (path === '/api/session/exam-draft' && method === 'DELETE') {
      await kvDelete('session_exam_draft');
      return { ok: true };
    }

    if (path === '/api/exams' && method === 'POST') {
      const questions = Array.isArray(body.questions) ? body.questions : [];
      let correct = 0, wrong = 0, blank = 0;
      const wrongExam = Object.assign({}, await kvGet('wrong_exam', {}));
      const nowIso = new Date().toISOString();

      questions.forEach(it => {
        if (it.pickedIdx === null || it.pickedIdx === undefined) {
          blank++;
        } else if (it.options && it.options[it.pickedIdx] && it.options[it.pickedIdx].is_correct) {
          correct++;
        } else {
          wrong++;
          const prevW = wrongExam[it.id] || { count: 0, lastWrongAt: '' };
          wrongExam[it.id] = { count: (prevW.count || 0) + 1, lastWrongAt: nowIso };
        }
      });

      const total = questions.length || 1;
      const score = Number(((correct / total) * 10).toFixed(2));
      const record = {
        examUid: body.examUid || ('EX_' + Date.now()),
        title: body.title || 'Đề thi thử',
        fixedIndex: body.fixedIndex ?? null,
        isPadded: !!body.isPadded,
        score,
        correct,
        wrong,
        blank,
        total,
        elapsedSec: Number(body.elapsedSec || 0),
        startedAt: body.startedAt || nowIso,
        finishedAt: body.finishedAt || nowIso,
        date: body.displayDate || new Date().toLocaleString('vi-VN'),
        questions
      };

      const examId = await storeAdd('exam_history', record);
      await kvSet('wrong_exam', wrongExam);
      const allExams = await storeGetAll('exam_history');
      await recomputeFixedScoresFromExams(allExams);
      const state = await getFullState();
      return { ok: true, examId, state };
    }

    if (path.startsWith('/api/exams/') && method === 'GET') {
      const id = path.slice('/api/exams/'.length);
      const row = await storeGet('exam_history', id);
      if (!row) throw new Error('Không tìm thấy bài thi #' + id);
      return row;
    }

    if (path.startsWith('/api/exams/') && method === 'DELETE') {
      const id = path.slice('/api/exams/'.length);
      await storeDelete('exam_history', id);
      const allExams = await storeGetAll('exam_history');
      await recomputeFixedScoresFromExams(allExams);
      const state = await getFullState();
      return { ok: true, state };
    }

    if (path === '/api/history' && method === 'GET') {
      await loadStaticData();
      const filter = u.searchParams.get('filter') || 'all';
      const limit = Math.max(1, Math.min(500, parseInt(u.searchParams.get('limit') || '120', 10) || 120));

      const [prefs, flags, wrongPractice, wrongExam, practiceDone, theoryDone, tongonDone, cramDone, attempts, exams] = await Promise.all([
        kvGet('prefs', DEFAULT_PREFS),
        kvGet('flags', {}),
        kvGet('wrong_practice', {}),
        kvGet('wrong_exam', {}),
        kvGet('practice_done', {}),
        kvGet('theory_done', {}),
        kvGet('tongon_done', {}),
        kvGet('cram_done', {}),
        storeGetAll('practice_attempts'),
        storeGetAll('exam_history')
      ]);

      const thKeys = Object.keys(theoryDone || {});
      const theoryPracticedUnique = thKeys.filter(k => theoryDone[k] && theoryDone[k].attempts > 0).length;
      const theoryMasteredUnique = thKeys.filter(k => theoryDone[k] && theoryDone[k].correct).length;
      const toKeys = Object.keys(tongonDone || {});
      const tongonPracticedUnique = toKeys.filter(k => tongonDone[k] && tongonDone[k].attempts > 0).length;
      const tongonMasteredUnique = toKeys.filter(k => tongonDone[k] && tongonDone[k].correct).length;
      const crKeys = Object.keys(cramDone || {});
      const cramPracticedUnique = crKeys.filter(k => cramDone[k] && cramDone[k].attempts > 0).length;
      const cramMasteredUnique = crKeys.filter(k => cramDone[k] && cramDone[k].correct).length;

      const progKeys = Object.keys(practiceDone || {});
      const practicedUnique = progKeys.filter(k => practiceDone[k] && practiceDone[k].attempts > 0).length;
      const bankIdSet = new Set(cachedQuestions.map(q => q.id));
      const bankPracticedUnique = progKeys.filter(k => bankIdSet.has(k) && practiceDone[k] && practiceDone[k].attempts > 0).length;
      const masteredUnique = progKeys.filter(k => practiceDone[k] && practiceDone[k].correct).length;
      let totalAttempts = 0;
      let correctAttempts = 0;
      progKeys.forEach(k => {
        const p = practiceDone[k];
        if (!p) return;
        totalAttempts += Number(p.attempts || 0);
        correctAttempts += Number(p.correctCount || 0);
      });
      const overallAccuracy = totalAttempts > 0 ? Number(((correctAttempts / totalAttempts) * 100).toFixed(1)) : 0;

      const totalByCh = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
      const practicedByCh = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
      const masteredByCh = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
      const chAtt = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
      const chOk = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };

      cachedQuestions.forEach(q => {
        const c = Number(q.chapter);
        totalByCh[c] = (totalByCh[c] || 0) + 1;
        const p = practiceDone[q.id];
        if (p && p.attempts > 0) {
          practicedByCh[c] = (practicedByCh[c] || 0) + 1;
          if (p.correct) masteredByCh[c] = (masteredByCh[c] || 0) + 1;
        }
      });

      attempts.forEach(a => {
        const c = Number(a.chapter);
        chAtt[c] = (chAtt[c] || 0) + 1;
        if (a.isCorrect) chOk[c] = (chOk[c] || 0) + 1;
      });

      const chapters = [];
      for (let c = 1; c <= 7; c++) {
        const att = chAtt[c] || 0;
        const ok = chOk[c] || 0;
        chapters.push({
          chapter: c,
          totalQuestions: totalByCh[c] || 0,
          practicedCount: practicedByCh[c] || 0,
          masteredCount: masteredByCh[c] || 0,
          totalAttempts: att,
          correctAttempts: ok,
          accuracy: att > 0 ? Number(((ok / att) * 100).toFixed(1)) : 0
        });
      }

      const includeExamWrongs = !!(prefs && prefs.includeExamWrongs);
      const wrongSet = new Set(Object.keys(wrongPractice || {}));
      if (includeExamWrongs) {
        Object.keys(wrongExam || {}).forEach(k => wrongSet.add(k));
      }

      const sortedExams = exams.slice().sort((a, b) => (b.id || 0) - (a.id || 0)).map(summarizeExam);
      const examsTaken = sortedExams.length;
      const avgExamScore = examsTaken > 0
        ? Number((sortedExams.reduce((acc, e) => acc + e.score, 0) / examsTaken).toFixed(2))
        : 0;
      const bestExamScore = examsTaken > 0
        ? Number(Math.max(...sortedExams.map(e => e.score)).toFixed(2))
        : 0;

      const filteredAttempts = attempts
        .slice()
        .sort((a, b) => (b.id || 0) - (a.id || 0))
        .filter(a => {
          if (filter === 'correct') return !!a.isCorrect;
          if (filter === 'wrong') return !a.isCorrect;
          return true;
        })
        .slice(0, limit)
        .map(a => {
          const q = questionsById[a.questionId];
          return Object.assign({}, a, { question: q ? q.question : a.questionId });
        });

      return {
        summary: {
          totalQuestions: cachedQuestions.length,
          totalAllQuestions: cachedQuestions.length + extraQuestions.length + (cachedTongonQuestions ? cachedTongonQuestions.length : 0),
          bankPracticedUnique,
          practicedUnique,
          masteredUnique,
          theoryPracticedUnique,
          theoryMasteredUnique,
          tongonPracticedUnique,
          tongonMasteredUnique,
          cramPracticedUnique,
          cramMasteredUnique,
          totalAttempts,
          totalAttemptLogs: attempts.length,
          correctAttempts,
          overallAccuracy,
          wrongCount: wrongSet.size,
          flaggedCount: Object.keys(flags || {}).length,
          examsTaken,
          avgExamScore,
          bestExamScore
        },
        chapters,
        examHistory: sortedExams,
        practiceAttempts: filteredAttempts,
        attemptFilter: filter
      };
    }

    if (path === '/api/backup/export' && method === 'GET') {
      const [state, attempts, exams] = await Promise.all([
        getFullState(),
        storeGetAll('practice_attempts'),
        storeGetAll('exam_history')
      ]);
      return {
        app: 'OnThi_CNXHKH',
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        data: {
          wrong_practice: state.wrongPractice,
          wrong_exam: state.wrongExam,
          flags: state.flags,
          practice_done: state.practiceDone,
          theory_done: state.theoryDone,
          tongon_done: state.tongonDone,
          cram_done: state.cramDone,
          highlights: state.highlights,
          fixed_scores: state.fixedScores,
          exam_history: exams,
          practice_attempts: attempts,
          prefs: state.prefs
        }
      };
    }

    if (path === '/api/backup/import' && method === 'POST') {
      const d = (body && body.data) ? body.data : {};
      const isPlainObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
      if (isPlainObj(d.wrong_practice)) await kvSet('wrong_practice', d.wrong_practice);
      if (isPlainObj(d.wrong_exam)) await kvSet('wrong_exam', d.wrong_exam);
      if (isPlainObj(d.flags)) await kvSet('flags', d.flags);
      if (isPlainObj(d.practice_done)) await kvSet('practice_done', d.practice_done);
      if (isPlainObj(d.theory_done)) await kvSet('theory_done', d.theory_done);
      if (isPlainObj(d.tongon_done)) await kvSet('tongon_done', d.tongon_done);
      if (isPlainObj(d.cram_done)) await kvSet('cram_done', d.cram_done);
      if (Array.isArray(d.highlights)) await kvSet('highlights', d.highlights);
      if (isPlainObj(d.prefs)) await kvSet('prefs', Object.assign({}, DEFAULT_PREFS, d.prefs));

      if (Array.isArray(d.exam_history)) {
        await storeClear('exam_history');
        for (const ex of d.exam_history.slice().reverse()) {
          const copy = Object.assign({}, ex);
          delete copy.id;
          await storeAdd('exam_history', copy);
        }
        const allExams = await storeGetAll('exam_history');
        await recomputeFixedScoresFromExams(allExams);
      } else if (isPlainObj(d.fixed_scores)) {
        await kvSet('fixed_scores', d.fixed_scores);
      }

      if (Array.isArray(d.practice_attempts)) {
        await storeClear('practice_attempts');
        for (const att of d.practice_attempts) {
          const copy = Object.assign({}, att);
          delete copy.id;
          await storeAdd('practice_attempts', copy);
        }
      }

      const state = await getFullState();
      return { ok: true, state };
    }

    if (path === '/api/reset' && method === 'POST') {
      const prefs = await kvGet('prefs', DEFAULT_PREFS);
      await Promise.all([
        storeClear('kv'),
        storeClear('practice_attempts'),
        storeClear('exam_history')
      ]);
      await kvSet('prefs', prefs);
      const state = await getFullState();
      return { ok: true, state };
    }

    throw new Error('Unsupported local endpoint: ' + method + ' ' + path);
  }

  global.LocalDB = { request };
})(window);
