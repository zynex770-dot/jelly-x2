/* =========================================================
   JELLY X2 — game.js (v2: to'liq holatni saqlash va tiklash)
   ========================================================= */
(() => {
  'use strict';

  /* ---------- Konstantalar ---------- */
  const COLS = 5;
  const ROWS = 6;
  const CELLS = COLS * ROWS;
  const MAX_LEVEL = 1000;
  const SAVE_KEY = 'jellyx2.save.v1';
  const SWAP_COST = 5;
  const BOMB_COST = 15;
  const PAGE_SIZE = 50;
  const CHAIN_DELAY = 190;
  const AUTOSAVE_EVERY = 5; // soniya
  const HUES = [196, 140, 48, 20, 350, 320, 282, 252, 222, 170, 90, 32];

  /* ---------- Yordamchi funksiyalar ---------- */
  const $ = (sel) => document.querySelector(sel);
  const rand = (n) => Math.floor(Math.random() * n);

  function clampInt(v, min, max, def) {
    const n = Math.floor(Number(v));
    if (!isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  // Level maqsadlari avtomatik hisoblanadi: 16, 32, 64, 128, ...
  const levelBase = (l) => Math.pow(2, l - 1);
  const levelTarget = (l) => 16 * levelBase(l);

  // Qiymat shu levelning bazasiga nisbatan 2 ning darajasimi?
  function validVal(v, base) {
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) return false;
    const k = Math.log2(v / base);
    return k >= -1e-9 && Math.abs(k - Math.round(k)) < 1e-9;
  }

  // Katta sonlarni qisqa ko'rinishga o'tkazish
  function fmt(n) {
    if (!isFinite(n)) return '∞';
    if (n < 10000) return String(Math.round(n));
    const units = [[1e15, 'Qa'], [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    if (n < 1e18) {
      for (const [u, s] of units) {
        if (n >= u) {
          const x = n / u;
          let t = x >= 100 ? x.toFixed(0) : x.toFixed(1);
          t = t.replace(/\.0$/, '');
          return t + s;
        }
      }
    }
    return n.toExponential(1).replace('e+', 'e').replace('.0e', 'e');
  }

  function fmtTime(t) {
    const m = Math.floor(t / 60);
    const s = t % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function neighbors(i) {
    const r = Math.floor(i / COLS);
    const c = i % COLS;
    const list = [];
    if (r > 0) list.push(i - COLS);
    if (r < ROWS - 1) list.push(i + COLS);
    if (c > 0) list.push(i - 1);
    if (c < COLS - 1) list.push(i + 1);
    return list;
  }

  /* ---------- Saqlash (localStorage) ---------- */
  function defaultSave() {
    return {
      unlocked: 1,   // ochilgan eng yuqori level
      current: 1,    // oxirgi o'ynalayotgan level
      coins: 0,
      best: 0,       // rekord ball
      sound: true,
      merges: 0,
      game: null     // joriy o'yin surati (maydon, ball, vaqt, yurish, jellylar)
    };
  }

  function loadSave() {
    const d = defaultSave();
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object') {
          d.unlocked = clampInt(p.unlocked, 1, MAX_LEVEL, 1);
          d.current = clampInt(p.current, 1, d.unlocked, d.unlocked);
          d.coins = Math.max(0, Math.floor(Number(p.coins)) || 0);
          d.best = Math.max(0, Number(p.best) || 0);
          d.sound = p.sound !== false;
          d.merges = Math.max(0, Math.floor(Number(p.merges)) || 0);
          d.game = (p.game && typeof p.game === 'object') ? p.game : null;
        }
      }
    } catch (e) { /* localStorage mavjud emas yoki buzilgan */ }
    return d;
  }

  let save = loadSave();

  // Joriy o'yinning to'liq surati (faqat o'yin davom etayotgan bo'lsa)
  function snapshot() {
    if (S.state !== 'play') return null;
    return {
      level: S.level,
      grid: S.grid.slice(),
      cur: S.cur,
      next: S.next,
      score: S.score,
      time: S.time,
      moves: S.moves
    };
  }

  function persist() {
    try {
      save.game = snapshot();
      localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    } catch (e) { /* e'tiborsiz */ }
  }

  /* ---------- O'yin holati ---------- */
  const S = {
    session: 0,
    level: 1,
    base: 1,
    target: 16,
    grid: new Array(CELLS).fill(0),
    cur: 1,
    next: 1,
    score: 0,
    time: 0,
    moves: 0,
    maxVal: 0,
    bonus: 0,
    state: 'idle', // idle | play | won | over
    paused: false,
    pending: false,
    busy: false,
    bomb: false
  };

  let drag = null;
  let lvPage = 0;
  let resetArmed = false;
  let resetTimer = null;

  /* ---------- DOM ---------- */
  const boardEl = $('#board');
  const trayCurEl = $('#trayCur');
  const trayNextEl = $('#trayNext');
  const toastEl = $('#toast');
  const cellEls = [];

  const hud = {
    level: $('#hudLevel'),
    target: $('#hudTarget'),
    score: $('#hudScore'),
    best: $('#hudBest'),
    coins: $('#hudCoins'),
    time: $('#hudTime'),
    fill: $('#progressFill')
  };

  /* ---------- Ovoz ---------- */
  let actx = null;

  function beep(freq, dur, type, vol, when) {
    if (!save.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = actx || new AC();
      if (actx.state === 'suspended') actx.resume();
      const t = actx.currentTime + (when || 0);
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.1));
      o.connect(g);
      g.connect(actx.destination);
      o.start(t);
      o.stop(t + (dur || 0.1) + 0.03);
    } catch (e) { /* ovoz ishlamasa ham o'yin davom etadi */ }
  }

  function sfx(name, step) {
    switch (name) {
      case 'drop':
        beep(300, 0.09, 'sine', 0.07);
        break;
      case 'merge':
        beep(420 + Math.min(step || 0, 8) * 70, 0.14, 'triangle', 0.09);
        break;
      case 'error':
        beep(130, 0.16, 'square', 0.05);
        break;
      case 'win':
        [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.22, 'triangle', 0.09, i * 0.12));
        break;
      case 'over':
        [400, 320, 250, 180].forEach((f, i) => beep(f, 0.25, 'sawtooth', 0.05, i * 0.14));
        break;
      case 'bomb':
        beep(160, 0.25, 'sawtooth', 0.08);
        break;
      default:
        break;
    }
  }

  function vibrate(ms) {
    try {
      if (save.sound && navigator.vibrate) navigator.vibrate(ms);
    } catch (e) { /* e'tiborsiz */ }
  }

  /* ---------- Toast ---------- */
  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2100);
  }

  /* ---------- Jelly yaratish va bo'yash ---------- */
  function tierOf(v) {
    return Math.max(0, Math.round(Math.log2(v / S.base)));
  }

  function hueOf(v) {
    return HUES[tierOf(v) % HUES.length];
  }

  function createJelly(v) {
    const j = document.createElement('div');
    j.className = 'jelly';
    j.style.setProperty('--wd', (-Math.random() * 3).toFixed(2) + 's');
    const n = document.createElement('span');
    n.className = 'num';
    j.appendChild(n);
    j._v = null;
    j.addEventListener('animationend', (e) => {
      if (e.animationName !== 'wobble') j.classList.remove('spawn', 'pop', 'shake');
    });
    paintJelly(j, v);
    return j;
  }

  function paintJelly(j, v) {
    j._v = v;
    const t = fmt(v);
    j.style.setProperty('--h', String(hueOf(v)));
    j.firstChild.textContent = t;
    j.dataset.len = String(Math.min(t.length, 7));
    j.dataset.tier = tierOf(v) >= 4 ? 'big' : 'normal';
  }

  function playAnim(j, cls) {
    j.classList.remove('spawn', 'pop', 'shake');
    void j.offsetWidth; // reflow
    j.classList.add(cls);
  }

  /* ---------- Render ---------- */
  function buildBoard() {
    boardEl.innerHTML = '';
    cellEls.length = 0;
    for (let i = 0; i < CELLS; i++) {
      const c = document.createElement('div');
      c.className = 'cell';
      c.dataset.i = String(i);
      boardEl.appendChild(c);
      cellEls.push(c);
    }
  }

  function renderBoard(fx) {
    const pop = (fx && fx.pop) || [];
    for (let i = 0; i < CELLS; i++) {
      const cell = cellEls[i];
      const v = S.grid[i];
      let j = cell.querySelector('.jelly');
      if (v) {
        if (!j) {
          j = createJelly(v);
          cell.insertBefore(j, cell.firstChild);
          playAnim(j, 'spawn');
        } else if (j._v !== v) {
          paintJelly(j, v);
        }
        if (pop.indexOf(i) !== -1) playAnim(j, 'pop');
      } else if (j) {
        cell.removeChild(j);
      }
    }
  }

  function paintTray(box, v) {
    let j = box.querySelector('.jelly');
    if (!j) {
      j = createJelly(v);
      box.appendChild(j);
    } else {
      paintJelly(j, v);
    }
    playAnim(j, 'spawn');
  }

  function renderTray() {
    paintTray(trayCurEl, S.cur);
    paintTray(trayNextEl, S.next);
  }

  function renderTime() {
    hud.time.textContent = fmtTime(S.time);
  }

  function renderHUD() {
    hud.level.textContent = String(S.level);
    hud.target.textContent = fmt(S.target);
    hud.score.textContent = fmt(S.score);
    hud.best.textContent = fmt(Math.max(save.best, S.score));
    hud.coins.textContent = fmt(save.coins);
    renderTime();

    const maxV = Math.max.apply(null, S.grid);
    const k = maxV > 0 ? Math.log2(maxV / S.base) : 0;
    const pct = Math.min(100, Math.max(0, (k / 4) * 100));
    hud.fill.style.width = pct.toFixed(1) + '%';

    $('#btnSwap').classList.toggle('dim', save.coins < SWAP_COST);
    $('#btnBomb').classList.toggle('dim', save.coins < BOMB_COST);
    $('#btnBomb').classList.toggle('active', S.bomb);
    $('#soundIcon').textContent = save.sound ? '🔊' : '🔇';
  }

  function renderAll() {
    cellEls.forEach((c) => { c.innerHTML = ''; });
    trayCurEl.innerHTML = '';
    trayNextEl.innerHTML = '';
    renderBoard();
    renderTray();
    renderHUD();
  }

  /* ---------- Effektlar ---------- */
  function floatText(idx, text) {
    const f = document.createElement('span');
    f.className = 'float';
    f.textContent = text;
    cellEls[idx].appendChild(f);
    setTimeout(() => f.remove(), 900);
  }

  function burst(idx, hue) {
    const cell = cellEls[idx];
    for (let i = 0; i < 8; i++) {
      const p = document.createElement('i');
      p.className = 'spark';
      const a = (Math.PI * 2 * i) / 8 + Math.random() * 0.5;
      const d = 28 + Math.random() * 26;
      p.style.setProperty('--dx', (Math.cos(a) * d).toFixed(1) + 'px');
      p.style.setProperty('--dy', (Math.sin(a) * d).toFixed(1) + 'px');
      p.style.background = 'hsl(' + hue + ',95%,70%)';
      cell.appendChild(p);
      setTimeout(() => p.remove(), 650);
    }
  }

  function confetti() {
    const box = $('#confetti');
    box.innerHTML = '';
    for (let i = 0; i < 60; i++) {
      const s = document.createElement('i');
      s.style.left = (Math.random() * 100).toFixed(1) + '%';
      s.style.background = 'hsl(' + Math.floor(Math.random() * 360) + ',90%,60%)';
      s.style.animationDelay = (Math.random() * 0.6).toFixed(2) + 's';
      s.style.animationDuration = (1.8 + Math.random() * 1.6).toFixed(2) + 's';
      s.style.setProperty('--dx', (Math.random() * 160 - 80).toFixed(0) + 'px');
      box.appendChild(s);
    }
    setTimeout(() => { box.innerHTML = ''; }, 4600);
  }

  /* ---------- Spawn qoidalari ---------- */
  function spawnValue() {
    const w0 = Math.max(30, 56 - Math.floor(S.level / 12));
    const w1 = 34;
    const r = Math.random() * 100;
    let k = 2;
    if (r < w0) k = 0;
    else if (r < w0 + w1) k = 1;
    return S.base * Math.pow(2, k);
  }

  function prefill() {
    const n = Math.min(4 + Math.floor((S.level - 1) / 6), 14);
    const weights = [4, 3, 2];
    let placed = 0;
    let guard = 0;
    while (placed < n && guard < 800) {
      guard++;
      const i = rand(CELLS);
      if (S.grid[i]) continue;
      const r = Math.random() * 9;
      const k = r < weights[0] ? 0 : (r < weights[0] + weights[1] ? 1 : 2);
      const v = S.base * Math.pow(2, k);
      if (neighbors(i).some((nb) => S.grid[nb] === v)) continue;
      S.grid[i] = v;
      placed++;
    }
  }

  // Saqlangan maydonda yonma-yon bir xil jellylar qolgan bo'lsa (masalan, zanjir
  // o'rtasida chiqib ketilgan bo'lsa), ularni ball hisoblamasdan birlashtiradi.
  function normalizeGrid() {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < CELLS; i++) {
        const v = S.grid[i];
        if (!v) continue;
        const nb = neighbors(i).find((n) => S.grid[n] === v);
        if (nb !== undefined) {
          S.grid[nb] = 0;
          S.grid[i] = v * 2;
          changed = true;
          break;
        }
      }
    }
  }

  /* ---------- Level boshlash va tiklash ---------- */
  function resetRuntime() {
    S.session++;
    S.busy = false;
    S.paused = false;
    S.pending = false;
    S.maxVal = 0;
    S.bonus = 0;
    cancelDrag();
    setBomb(false);
  }

  function startLevel(n) {
    n = clampInt(n, 1, MAX_LEVEL, 1);
    if (n > save.unlocked) n = save.unlocked;

    resetRuntime();
    S.level = n;
    S.base = levelBase(n);
    S.target = levelTarget(n);
    S.grid = new Array(CELLS).fill(0);
    S.score = 0;
    S.time = 0;
    S.moves = 0;
    S.state = 'play';

    prefill();
    S.cur = spawnValue();
    S.next = spawnValue();

    save.current = n;
    persist();

    hideOverlays();
    renderAll();
  }

  // Saqlangan o'yinni tiklash. Muvaffaqiyatli bo'lsa true qaytaradi.
  function restoreGame() {
    const g = save.game;
    if (!g || typeof g !== 'object') return false;

    const level = clampInt(g.level, 1, MAX_LEVEL, 0);
    if (!level || level > save.unlocked) return false;
    const base = levelBase(level);

    if (!Array.isArray(g.grid) || g.grid.length !== CELLS) return false;
    for (let i = 0; i < CELLS; i++) {
      const v = g.grid[i];
      if (v !== 0 && !validVal(v, base)) return false;
    }
    if (!validVal(g.cur, base) || !validVal(g.next, base)) return false;

    resetRuntime();
    S.level = level;
    S.base = base;
    S.target = levelTarget(level);
    S.grid = g.grid.slice();
    S.cur = g.cur;
    S.next = g.next;
    S.score = Math.max(0, Number(g.score) || 0);
    S.time = clampInt(g.time, 0, 359999999, 0);
    S.moves = clampInt(g.moves, 0, 1000000000, 0);
    S.state = 'play';
    S.pending = true; // tiklangandan keyin g'alaba/yurish qolmaganini tekshirish uchun

    normalizeGrid();
    save.current = level;
    renderAll();
    return true;
  }

  /* ---------- Overlaylar ---------- */
  function showOverlay(id) {
    cancelDrag();
    document.querySelectorAll('.overlay').forEach((o) => o.classList.remove('show'));
    $('#' + id).classList.add('show');
    if (S.state === 'play') S.paused = true;
    if (id === 'menuOverlay') updateMenu();
  }

  function hideOverlays() {
    document.querySelectorAll('.overlay').forEach((o) => o.classList.remove('show'));
    if (S.state === 'play' && S.paused) {
      S.paused = false;
      if (S.pending) settle();
    }
  }

  // Levellar / yordam yopilganda o'yin holatiga qaytish
  function closeToGame() {
    if (S.state === 'won') showOverlay('winOverlay');
    else if (S.state === 'over') showOverlay('overOverlay');
    else hideOverlays();
  }

  function updateMenu() {
    $('#mBest').textContent = fmt(save.best);
    $('#mCoins').textContent = fmt(save.coins);
    $('#mUnlocked').textContent = String(save.unlocked);
    $('#mContinue').textContent = '▶ Davom etish (Level ' + S.level + ')';
    resetArmed = false;
    $('#mReset').textContent = 'Progressni tozalash';
  }

  function pauseGame() {
    if (S.state !== 'play' || S.paused) return;
    showOverlay('pauseOverlay');
  }

  /* ---------- Drag and drop ---------- */
  function canInteract() {
    return S.state === 'play' && !S.paused && !S.busy && !drag;
  }

  function canDrop(d, idx) {
    if (idx < 0) return false;
    if (d.type === 'board' && idx === d.idx) return false;
    const t = S.grid[idx];
    return t === 0 || t === d.v;
  }

  function findCell(x, y) {
    const tol = 4;
    for (let i = 0; i < CELLS; i++) {
      const r = cellEls[i].getBoundingClientRect();
      if (x >= r.left - tol && x <= r.right + tol && y >= r.top - tol && y <= r.bottom + tol) return i;
    }
    return -1;
  }

  function startDrag(e, type, idx) {
    if (!canInteract()) return;
    const v = type === 'tray' ? S.cur : S.grid[idx];
    if (!v) return;
    e.preventDefault();

    const cellRect = cellEls[0].getBoundingClientRect();
    const size = (cellRect.width || 60) * 0.86;

    const ghost = createJelly(v);
    ghost.classList.add('ghost');
    ghost.style.width = size + 'px';
    ghost.style.height = size + 'px';
    ghost.style.setProperty('--cell', (size / 0.86) + 'px');
    document.body.appendChild(ghost);

    const srcEl = type === 'tray'
      ? trayCurEl.querySelector('.jelly')
      : cellEls[idx].querySelector('.jelly');
    if (srcEl) srcEl.classList.add('dragging');

    drag = {
      pid: e.pointerId,
      type: type,
      idx: idx,
      v: v,
      ghost: ghost,
      srcEl: srcEl,
      size: size,
      touch: e.pointerType === 'touch',
      hover: -1,
      cx: e.clientX,
      cy: e.clientY
    };

    moveGhost(e.clientX, e.clientY);
    window.addEventListener('pointermove', onDragMove, { passive: false });
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragCancel);
  }

  function moveGhost(x, y) {
    const lift = drag.touch ? drag.size * 0.85 : 0;
    const cy = y - lift;
    drag.ghost.style.left = x + 'px';
    drag.ghost.style.top = cy + 'px';
    drag.cx = x;
    drag.cy = cy;
  }

  function clearHover() {
    if (drag && drag.hover >= 0) cellEls[drag.hover].classList.remove('hot', 'bad');
    if (drag) drag.hover = -1;
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
    const idx = findCell(drag.cx, drag.cy);
    if (idx !== drag.hover) {
      clearHover();
      drag.hover = idx;
      const isSelf = drag.type === 'board' && idx === drag.idx;
      if (idx >= 0 && !isSelf) {
        cellEls[idx].classList.add(canDrop(drag, idx) ? 'hot' : 'bad');
      }
    }
  }

  function teardownDrag() {
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragCancel);
    if (!drag) return null;
    clearHover();
    if (drag.ghost.parentNode) drag.ghost.parentNode.removeChild(drag.ghost);
    if (drag.srcEl) drag.srcEl.classList.remove('dragging');
    const d = drag;
    drag = null;
    return d;
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const idx = findCell(drag.cx, drag.cy);
    const d = teardownDrag();
    if (!d) return;
    if (idx < 0) return;
    if (d.type === 'board' && idx === d.idx) return;
    if (canDrop(d, idx)) {
      applyMove(d, idx);
    } else {
      sfx('error');
      const j = cellEls[idx].querySelector('.jelly');
      if (j) playAnim(j, 'shake');
    }
  }

  function onDragCancel(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    teardownDrag();
  }

  function cancelDrag() {
    if (drag) teardownDrag();
  }

  /* ---------- Yurish va birlashtirish ---------- */
  function advanceTray() {
    S.cur = S.next;
    S.next = spawnValue();
    renderTray();
  }

  function onMerge(idx, newV, step) {
    const pts = Math.round((newV / S.base) * 10);
    S.score += pts;
    save.coins += 1;
    save.merges += 1;
    if (S.score > save.best) save.best = S.score;
    floatText(idx, '+' + fmt(pts));
    burst(idx, hueOf(newV));
    sfx('merge', step);
    vibrate(12);
    renderHUD();
    persist(); // har bir birlashuvdan keyin saqlanadi
  }

  function chain(idx, step, sess, done) {
    if (sess !== S.session) return;
    const v = S.grid[idx];
    const nb = v ? neighbors(idx).find((n) => S.grid[n] === v) : undefined;
    if (nb === undefined) {
      done();
      return;
    }
    S.grid[nb] = 0;
    S.grid[idx] = v * 2;
    onMerge(idx, v * 2, step);
    renderBoard({ pop: [idx] });
    setTimeout(() => chain(idx, step + 1, sess, done), CHAIN_DELAY);
  }

  function applyMove(d, idx) {
    const sess = S.session;
    const fromTray = d.type === 'tray';
    S.busy = true;
    if (fromTray) S.moves++;

    const finish = () => {
      if (sess !== S.session) return;
      S.busy = false;
      persist();
      settle();
    };

    if (fromTray) advanceTray();

    if (S.grid[idx] === 0) {
      S.grid[idx] = d.v;
      if (!fromTray) S.grid[d.idx] = 0;
      sfx('drop');
      renderBoard();
      persist(); // yurishdan keyin darhol saqlanadi
      chain(idx, 0, sess, finish);
    } else {
      if (!fromTray) S.grid[d.idx] = 0;
      S.grid[idx] = d.v * 2;
      onMerge(idx, S.grid[idx], 0);
      renderBoard({ pop: [idx] });
      setTimeout(() => chain(idx, 1, sess, finish), CHAIN_DELAY);
    }
  }

  /* ---------- G'alaba / mag'lubiyat tekshiruvi ---------- */
  function isStuck() {
    if (S.grid.some((v) => v === 0)) return false;
    if (S.grid.indexOf(S.cur) !== -1) return false;
    const seen = new Set();
    for (const v of S.grid) {
      if (seen.has(v)) return false;
      seen.add(v);
    }
    return true;
  }

  // Level tugaganda: tanga bonusi, keyingi levelni ochish va saqlash
  function completeLevel() {
    S.bonus = 10 + S.level;
    save.coins += S.bonus;
    if (S.score > save.best) save.best = S.score;
    if (S.level >= save.unlocked && S.level < MAX_LEVEL) save.unlocked = S.level + 1;
    save.current = Math.min(MAX_LEVEL, S.level + 1);
    persist(); // S.state === 'won' bo'lgani uchun game surati tozalanadi
    renderHUD();
  }

  function settle() {
    if (S.paused) {
      S.pending = true;
      return;
    }
    S.pending = false;
    if (S.state !== 'play') return;

    S.maxVal = Math.max.apply(null, S.grid);
    renderHUD();
    const sess = S.session;

    if (S.maxVal >= S.target) {
      S.state = 'won';
      completeLevel();
      setTimeout(() => {
        if (sess === S.session) showWin();
      }, 480);
      return;
    }

    if (isStuck()) {
      const canRescue = save.coins >= BOMB_COST ||
        (save.coins >= SWAP_COST && S.grid.indexOf(S.next) !== -1);
      if (canRescue) {
        toast('Yurish qolmadi! Kuchaytirgichdan foydalaning 💥');
      } else {
        S.state = 'over';
        persist();
        setTimeout(() => {
          if (sess === S.session) showOver();
        }, 550);
      }
    }
  }

  function showWin() {
    const last = S.level >= MAX_LEVEL;
    $('#wTitle').textContent = last ? '🏆 Siz g\'olibsiz!' : '🎉 Level tugadi!';
    $('#wText').textContent = last
      ? 'Barcha 1000 ta levelni tugatdingiz. Tabriklaymiz!'
      : 'Level ' + S.level + ' bajarildi. Level ' + (S.level + 1) + ' ochildi!';
    $('#wScore').textContent = fmt(S.score);
    $('#wTime').textContent = fmtTime(S.time);
    $('#wMoves').textContent = String(S.moves);
    $('#wCoins').textContent = '+' + fmt(S.bonus);
    $('#wNext').style.display = last ? 'none' : '';

    showOverlay('winOverlay');
    sfx('win');
    vibrate(60);
    confetti();
  }

  function showOver() {
    if (S.score > save.best) save.best = S.score;
    persist();
    $('#oScore').textContent = fmt(S.score);
    $('#oBest').textContent = fmt(save.best);
    showOverlay('overOverlay');
    sfx('over');
    vibrate(120);
  }

  /* ---------- Kuchaytirgichlar ---------- */
  function setBomb(on) {
    S.bomb = on;
    boardEl.classList.toggle('bomb', on);
    $('#btnBomb').classList.toggle('active', on);
  }

  function toggleBomb() {
    if (S.state !== 'play' || S.paused) return;
    if (S.bomb) {
      setBomb(false);
      return;
    }
    if (S.busy || drag) return;
    if (save.coins < BOMB_COST) {
      toast('Tanga yetarli emas (' + BOMB_COST + '🪙 kerak)');
      sfx('error');
      return;
    }
    setBomb(true);
    toast('O\'chirmoqchi bo\'lgan jellyni bosing');
  }

  function useBomb(idx) {
    if (!S.grid[idx]) return;
    save.coins -= BOMB_COST;
    burst(idx, hueOf(S.grid[idx]));
    S.grid[idx] = 0;
    setBomb(false);
    renderBoard();
    renderHUD();
    sfx('bomb');
    vibrate(30);
    persist();
    settle();
  }

  function swapJelly() {
    if (!canInteract()) return;
    if (S.cur === S.next) {
      toast('Keyingi jelly ham xuddi shunday');
      return;
    }
    if (save.coins < SWAP_COST) {
      toast('Tanga yetarli emas (' + SWAP_COST + '🪙 kerak)');
      sfx('error');
      return;
    }
    save.coins -= SWAP_COST;
    const t = S.cur;
    S.cur = S.next;
    S.next = t;
    renderTray();
    renderHUD();
    sfx('drop');
    persist();
    settle();
  }

  /* ---------- Levellar oynasi ---------- */
  function renderLevels() {
    const pages = Math.ceil(MAX_LEVEL / PAGE_SIZE);
    lvPage = Math.min(pages - 1, Math.max(0, lvPage));
    const start = lvPage * PAGE_SIZE + 1;
    const end = Math.min(MAX_LEVEL, start + PAGE_SIZE - 1);
    const grid = $('#lvGrid');
    grid.innerHTML = '';

    for (let l = start; l <= end; l++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lv';
      const locked = l > save.unlocked;
      if (locked) {
        b.classList.add('locked');
        b.disabled = true;
      } else if (l < save.unlocked) {
        b.classList.add('done');
      } else {
        b.classList.add('current');
      }
      if (l === S.level) b.classList.add('playing');
      b.innerHTML = '<b>' + l + '</b><small>' + (locked ? '🔒' : fmt(levelTarget(l))) + '</small>';
      if (!locked) b.addEventListener('click', () => startLevel(l));
      grid.appendChild(b);
    }

    $('#lvPage').textContent = start + '–' + end + ' / ' + MAX_LEVEL;
    $('#lvPrev').disabled = lvPage <= 0;
    $('#lvNext').disabled = lvPage >= pages - 1;
  }

  function openLevels() {
    lvPage = Math.floor((Math.min(save.unlocked, MAX_LEVEL) - 1) / PAGE_SIZE);
    renderLevels();
    showOverlay('levelsOverlay');
  }

  /* ---------- Menyu amallari ---------- */
  function continueGame() {
    if (S.state === 'play') {
      hideOverlays();
    } else if (S.state === 'won') {
      startLevel(Math.min(save.unlocked, MAX_LEVEL));
    } else {
      startLevel(S.level);
    }
  }

  function resetProgress() {
    if (!resetArmed) {
      resetArmed = true;
      $('#mReset').textContent = 'Aniq tozalaysizmi? Yana bosing';
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        resetArmed = false;
        $('#mReset').textContent = 'Progressni tozalash';
      }, 3500);
      return;
    }
    resetArmed = false;
    clearTimeout(resetTimer);
    const keepSound = save.sound;
    save = defaultSave();
    save.sound = keepSound;
    startLevel(1);
    showOverlay('menuOverlay');
    toast('Progress tozalandi');
  }

  function toggleSound() {
    save.sound = !save.sound;
    persist();
    renderHUD();
    toast(save.sound ? 'Ovoz yoqildi' : 'Ovoz o\'chirildi');
    if (save.sound) sfx('drop');
  }

  /* ---------- Hodisalarni ulash ---------- */
  function bind() {
    // O'yin maydonidagi jellylar
    boardEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const j = e.target.closest('.jelly');
      if (!j) return;
      const idx = Number(j.parentElement.dataset.i);
      if (S.state !== 'play' || S.paused || S.busy || drag) return;
      if (S.bomb) {
        e.preventDefault();
        useBomb(idx);
        return;
      }
      startDrag(e, 'board', idx);
    });

    // Pastdagi joriy jelly
    trayCurEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (S.bomb) setBomb(false);
      startDrag(e, 'tray', -1);
    });

    // Pastki panel
    $('#btnMenu').addEventListener('click', () => showOverlay('menuOverlay'));
    $('#btnLevels').addEventListener('click', openLevels);
    $('#btnPause').addEventListener('click', pauseGame);
    $('#btnRestart').addEventListener('click', () => startLevel(S.level));
    $('#btnSound').addEventListener('click', toggleSound);
    $('#btnHelp').addEventListener('click', () => showOverlay('helpOverlay'));

    // Kuchaytirgichlar
    $('#btnSwap').addEventListener('click', swapJelly);
    $('#btnBomb').addEventListener('click', toggleBomb);

    // Menyu
    $('#mContinue').addEventListener('click', continueGame);
    $('#mLevels').addEventListener('click', openLevels);
    $('#mHelp').addEventListener('click', () => showOverlay('helpOverlay'));
    $('#mReset').addEventListener('click', resetProgress);

    // Pauza
    $('#pResume').addEventListener('click', hideOverlays);
    $('#pRestart').addEventListener('click', () => startLevel(S.level));
    $('#pLevels').addEventListener('click', openLevels);
    $('#pMenu').addEventListener('click', () => showOverlay('menuOverlay'));

    // G'alaba
    $('#wNext').addEventListener('click', () => startLevel(S.level + 1));
    $('#wReplay').addEventListener('click', () => startLevel(S.level));
    $('#wMenu').addEventListener('click', () => showOverlay('menuOverlay'));

    // Game over
    $('#oRetry').addEventListener('click', () => startLevel(S.level));
    $('#oLevels').addEventListener('click', openLevels);
    $('#oMenu').addEventListener('click', () => showOverlay('menuOverlay'));

    // Levellar
    $('#lvPrev').addEventListener('click', () => { lvPage--; renderLevels(); });
    $('#lvNext').addEventListener('click', () => { lvPage++; renderLevels(); });
    $('#lvCurrent').addEventListener('click', () => startLevel(save.unlocked));
    $('#lvClose').addEventListener('click', closeToGame);

    // Yordam
    $('#hClose').addEventListener('click', closeToGame);

    // Klaviatura
    window.addEventListener('keydown', (e) => {
      if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
        if (S.state === 'play' && !S.paused) pauseGame();
        else if (S.state === 'play' && S.paused) hideOverlays();
      } else if (e.key === 'r' || e.key === 'R') {
        if (S.state !== 'idle') startLevel(S.level);
      }
    });

    // Sahifa yashirilganda avtomatik pauza va saqlash
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (S.state === 'play' && !S.paused) pauseGame();
        persist();
      }
    });

    // Kontekst menyuni o'chirish (uzoq bosishda chiqmasligi uchun)
    document.addEventListener('contextmenu', (e) => e.preventDefault());

    // Brauzer yangilanganda yoki yopilganda saqlash
    window.addEventListener('pagehide', persist);
    window.addEventListener('beforeunload', persist);

    // Ekran balandligi (mobil brauzerlar uchun)
    const setH = () => {
      document.documentElement.style.setProperty('--appH', window.innerHeight + 'px');
    };
    window.addEventListener('resize', setH);
    window.addEventListener('orientationchange', setH);
    setH();
  }

  /* ---------- Vaqt hisoblagich va avtomatik saqlash ---------- */
  setInterval(() => {
    if (S.state === 'play' && !S.paused) {
      S.time++;
      renderTime();
      if (S.time % AUTOSAVE_EVERY === 0) persist();
    }
  }, 1000);

  /* ---------- Ishga tushirish ---------- */
  function init() {
    buildBoard();
    bind();
    // Oxirgi o'ynalayotgan o'yinni (maydon, ball, vaqt va h.k.) tiklash.
    // Tiklab bo'lmasa — oxirgi o'ynalgan leveldan yangi o'yin boshlanadi.
    if (!restoreGame()) {
      startLevel(clampInt(save.current, 1, save.unlocked, save.unlocked));
    }
    persist();
    showOverlay('menuOverlay');
  }

  init();
})();
