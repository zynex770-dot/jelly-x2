/* ==========================================================
   JELLY X2 — o'yin mantiqi
   Fizika: o'zimizning yengil dumaloq-jism dvigateli (backend yo'q)
   ========================================================== */
(() => {
  'use strict';

  /* ---------- Konstantalar ---------- */
  const W = 360, H = 480;            // mantiqiy o'yin maydoni o'lchami
  const DANGER_Y = 112;              // xavf chizig'i
  const SPAWN_Y = 62;                // jelly paydo bo'ladigan balandlik
  const GRAVITY = 1500;
  const MAX_TIER = 40;
  const OVER_TIME = 2.0;             // chiziq tepasida shuncha sekund tursa — Game Over
  const COST = { hammer: 75, magic: 100, shake: 50, revive: 100 };
  const START_COINS = 150;
  const STORE_KEY = 'jellyx2_save_v1';

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = (a, b) => a + Math.random() * (b - a);

  /* ---------- Saqlash (LocalStorage) ---------- */
  function loadSave() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY));
      if (d && typeof d === 'object') return d;
    } catch (e) { /* e'tiborsiz */ }
    return {};
  }
  const saved = loadSave();

  /* ---------- Holat ---------- */
  let best = Number(saved.best) || 0;
  let coins = Number.isFinite(saved.coins) ? saved.coins : START_COINS;
  let state = 'playing';             // playing | paused | over
  let score = 0, shown = 0, gainAcc = 0, gainTimer = 0;
  let level = 1, bestAtStart = best, bestTier = 0;
  let jellies = [], parts = [], rings = [], floats = [];
  let cur = null, next = null, cooldown = 0;
  let pointerX = W / 2, pointerDown = false, skipDrop = false;
  let hammerMode = false;
  let shake = 0, danger = 0, time = 0, uid = 0;
  let pending = [];
  let viewScale = 1;

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ best, coins, sound: Sound.on }));
    } catch (e) { /* e'tiborsiz */ }
  }

  /* ---------- Rang palitrasi ---------- */
  const HSL = [
    [155, 42, 62], [265, 42, 74], [203, 58, 62], [340, 70, 80], [48, 85, 70],
    [15, 80, 72], [235, 32, 66], [180, 45, 52], [95, 50, 65], [30, 90, 68],
    [305, 50, 68], [205, 55, 82], [45, 95, 62], [0, 70, 68]
  ];
  const PAL = HSL.map(([h, s, l]) => ({
    light: `hsl(${h},${s}%,${Math.min(96, l + 14)}%)`,
    base: `hsl(${h},${s}%,${l}%)`,
    dark: `hsl(${h},${s}%,${Math.max(20, l - 16)}%)`
  }));

  /* ---------- Raqamlarni formatlash ---------- */
  const SUF = ['', 'k', 'm', 'b', 't', 'q', 'Q', 's', 'S', 'o', 'n', 'd'];
  function fmt(v) {                  // jelly ustidagi yozuv
    if (v < 1000) return String(v);
    let k = 0;
    while (v >= 1000 && k < SUF.length - 1) { v /= 1000; k++; }
    const t = v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
    return t + SUF[k];
  }
  function fmtScore(n) {             // balans uchun
    n = Math.floor(n);
    if (n < 1e6) return n.toLocaleString('en-US');
    let v = n, k = 0;
    while (v >= 1000 && k < SUF.length - 1) { v /= 1000; k++; }
    const t = v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : String(Math.round(v));
    const parts = t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t;
    return parts + SUF[k];
  }

  /* ---------- Ovoz (WebAudio, tashqi fayl yo'q) ---------- */
  const Sound = {
    ctx: null,
    on: saved.sound !== false,
    last: {},
    init() {
      if (!this.ctx) {
        try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.ctx = null; }
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },
    tone(f, d, type, v, slide, delay) {
      if (!this.on || !this.ctx) return;
      try {
        const c = this.ctx, t = c.currentTime + (delay || 0);
        const o = c.createOscillator(), g = c.createGain();
        o.type = type || 'sine';
        o.frequency.setValueAtTime(f, t);
        if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f + slide), t + d);
        g.gain.setValueAtTime(v || 0.15, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g); g.connect(c.destination);
        o.start(t); o.stop(t + d + 0.03);
      } catch (e) { /* e'tiborsiz */ }
    },
    throttled(key, ms) {
      const n = performance.now();
      if (this.last[key] && n - this.last[key] < ms) return true;
      this.last[key] = n;
      return false;
    },
    drop()  { this.tone(220, 0.12, 'sine', 0.18, -90); },
    hit()   { if (!this.throttled('hit', 70)) this.tone(130, 0.08, 'sine', 0.1, -40); },
    merge(t) {
      const f = 320 + Math.min(t, 14) * 42;
      this.tone(f, 0.2, 'triangle', 0.2, f * 0.6);
      this.tone(f * 1.5, 0.22, 'sine', 0.1, 0, 0.06);
    },
    coin()  { this.tone(880, 0.1, 'square', 0.06); this.tone(1320, 0.14, 'square', 0.06, 0, 0.08); },
    level() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.16, 0, i * 0.09)); },
    bonus() { this.tone(400, 0.25, 'sawtooth', 0.09, 600); this.tone(800, 0.2, 'sine', 0.1, 400, 0.1); },
    smash() { this.tone(180, 0.2, 'sawtooth', 0.14, -120); this.tone(90, 0.25, 'square', 0.1, -40, 0.03); },
    fail()  { this.tone(200, 0.16, 'square', 0.08, -60); },
    over()  { [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.18, -20, i * 0.18)); },
    click() { this.tone(600, 0.05, 'sine', 0.08); }
  };

  /* ---------- Element havolalari ---------- */
  const canvas = $('game'), ctx = canvas.getContext('2d');
  const els = {
    score: $('score'), gain: $('gain'), best: $('best'),
    level: $('level'), levelBar: $('levelBar'), coins: $('coins'), coinPill: $('coinPill'),
    hint: $('hint'), toast: $('toast'), jar: $('jar'),
    bHammer: $('bHammer'), bMagic: $('bMagic'), bShake: $('bShake'),
    pauseModal: $('pauseModal'), overModal: $('overModal'),
    goScore: $('goScore'), goBest: $('goBest'), newRecord: $('newRecord'),
    reviveBtn: $('reviveBtn'), soundBtn: $('soundBtn')
  };
  const cache = {};
  function setText(key, el, txt) {
    if (cache[key] !== txt) { cache[key] = txt; el.textContent = txt; }
  }

  /* ---------- Jelly yaratish ---------- */
  function radiusOf(tier) { return Math.min(64, 17 + 3.5 * (tier - 1)); }

  function makeJelly(tier, x, y) {
    return {
      id: ++uid, tier, r: radiusOf(tier), x, y, vx: 0, vy: 0,
      rot: rand(0, Math.PI * 2),
      sh: [rand(0.03, 0.07), rand(0.02, 0.055)],
      ph: [rand(0, 6.28), rand(0, 6.28)],
      age: 0, overT: 0, dead: false, mq: false,
      sq: 0, sqT: 99, sqA: 0, popT: 99
    };
  }

  function randTier() {
    const maxT = Math.min(5, 3 + Math.floor(level / 6));
    const weights = [0, 40, 30, 20, 10, 5];
    let total = 0;
    for (let t = 1; t <= maxT; t++) total += weights[t];
    let r = Math.random() * total;
    for (let t = 1; t <= maxT; t++) {
      r -= weights[t];
      if (r <= 0) return t;
    }
    return 1;
  }

  function newNext() {
    next = makeJelly(randTier(), W - 28, 26);
  }

  function spawnCur() {
    if (!next) newNext();
    cur = next;
    cur.y = SPAWN_Y;
    cur.x = clamp(pointerX, cur.r, W - cur.r);
    cur.popT = 0;
    newNext();
  }

  /* ---------- Level tizimi ---------- */
  function levelInfo(s) {
    let L = 1, prev = 0, need = 500;
    while (s >= need && L < 999) { L++; prev = need; need = Math.floor(need * 1.7); }
    return { L, p: clamp((s - prev) / (need - prev), 0, 1) };
  }

  /* ---------- Coin va ball ---------- */
  function addCoins(n) {
    coins += n;
    els.coinPill.classList.remove('bump');
    void els.coinPill.offsetWidth;
    els.coinPill.classList.add('bump');
    save();
  }
  function spend(cost) {
    if (coins < cost) {
      toast('Coin yetarli emas');
      Sound.fail();
      return false;
    }
    coins -= cost;
    save();
    return true;
  }
  function addScore(v) {
    score += v;
    gainAcc += v;
    gainTimer = 2.5;
    if (score > best) best = score;
    const info = levelInfo(score);
    if (info.L > level) {
      level = info.L;
      addCoins(10);
      toast('🎉 Level ' + level + '!  +10 coin');
      Sound.level();
    }
  }

  /* ---------- Effektlar ---------- */
  function burst(x, y, color, n, speed) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), s = rand(0.35, 1) * speed;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 50, t: 0, life: rand(0.4, 0.9), r: rand(2, 5), color });
    }
  }
  function ring(x, y, color, max) { rings.push({ x, y, t: 0, max, color }); }
  function floatText(x, y, text, color) { floats.push({ x, y, text, color: color || '#fff', t: 0 }); }

  function squish(j, nx, ny, speed) {
    const amp = Math.min(0.16, speed / 3000);
    const curAmp = j.sq * Math.exp(-j.sqT * 6);
    if (amp > curAmp * 0.6) { j.sq = amp; j.sqT = 0; j.sqA = Math.atan2(ny, nx); }
  }

  /* ---------- Fizika ---------- */
  function collide() {
    const n = jellies.length;
    for (let i = 0; i < n; i++) {
      const a = jellies[i];
      if (a.dead) continue;
      for (let k = i + 1; k < n; k++) {
        const b = jellies[k];
        if (b.dead) continue;
        const dx = b.x - a.x, dy = b.y - a.y, minD = a.r + b.r;
        if (Math.abs(dx) >= minD || Math.abs(dy) >= minD) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) continue;

        let d = Math.sqrt(d2), nx, ny;
        if (d < 1e-4) { nx = 0; ny = -1; d = 0; } else { nx = dx / d; ny = dy / d; }

        if (a.tier === b.tier && a.tier < MAX_TIER) {
          if (!a.mq && !b.mq) { a.mq = b.mq = true; pending.push(a, b); }
          continue;            // birlashadigan juftlik itarilmaydi
        }

        const overlap = minD - d;
        const ma = a.r * a.r, mb = b.r * b.r, tot = ma + mb;
        const ca = overlap * (mb / tot) * 0.9, cb = overlap * (ma / tot) * 0.9;
        a.x -= nx * ca; a.y -= ny * ca;
        b.x += nx * cb; b.y += ny * cb;

        const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn < 0) {
          const inv = 1 / ma + 1 / mb;
          const jn = -(1 + 0.08) * vn / inv;
          a.vx -= jn * nx / ma; a.vy -= jn * ny / ma;
          b.vx += jn * nx / mb; b.vy += jn * ny / mb;
          // ishqalanish
          const tx = -ny, ty = nx;
          const vt = rvx * tx + rvy * ty;
          const lim = Math.abs(jn) * 0.3;
          const jt = clamp(-vt * 0.15 / inv, -lim, lim);
          a.vx -= jt * tx / ma; a.vy -= jt * ty / ma;
          b.vx += jt * tx / mb; b.vy += jt * ty / mb;
          const sp = -vn;
          if (sp > 70) { squish(a, nx, ny, sp); squish(b, -nx, -ny, sp); }
          if (sp > 320) Sound.hit();
        }
      }
    }
  }

  function walls() {
    for (const j of jellies) {
      if (j.x < j.r) {
        j.x = j.r;
        if (j.vx < 0) { if (-j.vx > 90) squish(j, -1, 0, -j.vx); j.vx *= -0.15; }
      } else if (j.x > W - j.r) {
        j.x = W - j.r;
        if (j.vx > 0) { if (j.vx > 90) squish(j, 1, 0, j.vx); j.vx *= -0.15; }
      }
      if (j.y > H - j.r) {
        j.y = H - j.r;
        if (j.vy > 0) {
          if (j.vy > 180) squish(j, 0, 1, j.vy);
          if (j.vy > 350) Sound.hit();
          j.vy *= -0.12;
          if (Math.abs(j.vy) < 25) j.vy = 0;
        }
        j.vx *= 0.998;
      }
    }
  }

  function physics(dt) {
    const SUB = 4, h = dt / SUB;
    for (let s = 0; s < SUB; s++) {
      for (const j of jellies) {
        j.vy += GRAVITY * h;
        j.vx *= 0.9995; j.vy *= 0.9995;
        const sp = Math.hypot(j.vx, j.vy);
        if (sp > 1100) { j.vx *= 1100 / sp; j.vy *= 1100 / sp; }
        j.x += j.vx * h;
        j.y += j.vy * h;
      }
      for (let it = 0; it < 3; it++) { collide(); walls(); }
    }
    for (const j of jellies) {
      const sp = Math.hypot(j.vx, j.vy);
      if (sp < 8) { j.vx *= 0.8; j.vy *= 0.8; }
      j.rot += (j.vx / j.r) * dt * 0.5;
    }
  }

  /* ---------- Birlashtirish ---------- */
  function processMerges() {
    for (let i = 0; i < pending.length; i += 2) {
      const a = pending[i], b = pending[i + 1];
      a.mq = b.mq = false;
      if (a.dead || b.dead || a.tier !== b.tier || a.tier >= MAX_TIER) continue;
      mergePair(a, b);
    }
    pending = [];
    if (jellies.some((j) => j.dead)) jellies = jellies.filter((j) => !j.dead);
  }

  function mergePair(a, b) {
    const w1 = a.r * a.r, w2 = b.r * b.r, tot = w1 + w2;
    const x = (a.x * w1 + b.x * w2) / tot, y = (a.y * w1 + b.y * w2) / tot;
    const vx = (a.vx * w1 + b.vx * w2) / tot, vy = (a.vy * w1 + b.vy * w2) / tot;
    a.dead = b.dead = true;

    const t = a.tier + 1;
    const n = makeJelly(t, x, y);
    n.vx = vx * 0.5; n.vy = vy * 0.5;
    n.age = Math.max(a.age, b.age);
    n.popT = 0;
    n.x = clamp(n.x, n.r, W - n.r);
    n.y = Math.min(n.y, H - n.r);
    jellies.push(n);

    const val = Math.pow(2, t);
    addScore(val);
    const col = PAL[(t - 1) % PAL.length];
    burst(x, y, col.base, 12 + Math.min(t, 10), 190);
    burst(x, y, '#ffffff', 6, 140);
    ring(x, y, col.light, n.r * 1.9);
    floatText(x, y - n.r * 0.6, '+' + fmt(val), '#ffffff');
    Sound.merge(t);
    shake = Math.min(1, shake + 0.12 + t * 0.012);

    if (t >= 3) addCoins(1);
    if (t > bestTier) {
      bestTier = t;
      if (t >= 5) {
        addCoins(t);
        toast('✨ Yangi jelly: ' + fmt(val) + '  +' + t + ' coin');
        Sound.coin();
      }
    }
  }

  /* ---------- O'yin tsikli ---------- */
  function checkDanger(dt) {
    let maxOver = 0;
    for (const j of jellies) {
      const settled = j.age > 1.0 && Math.hypot(j.vx, j.vy) < 45;
      if (settled && j.y - j.r < DANGER_Y) j.overT += dt;
      else j.overT = Math.max(0, j.overT - dt * 1.5);
      if (j.overT > maxOver) maxOver = j.overT;
    }
    danger = maxOver / OVER_TIME;
    if (maxOver >= OVER_TIME) gameOver();
  }

  function updateFx(dt) {
    for (const p of parts) { p.t += dt; p.vy += 600 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    parts = parts.filter((p) => p.t < p.life);
    for (const r of rings) r.t += dt;
    rings = rings.filter((r) => r.t < 0.5);
    for (const f of floats) { f.t += dt; f.y -= 28 * dt; }
    floats = floats.filter((f) => f.t < 1.0);
    shake = Math.max(0, shake - dt * 2.2);
  }

  function update(dt) {
    time += dt;
    if (cur) {
      cur.popT += dt;
      const tx = clamp(pointerX, cur.r, W - cur.r);
      cur.x += (tx - cur.x) * Math.min(1, dt * 22);
    } else {
      cooldown -= dt;
      if (cooldown <= 0) spawnCur();
    }
    physics(dt);
    processMerges();
    for (const j of jellies) { j.age += dt; j.popT += dt; j.sqT += dt; }
    checkDanger(dt);
    updateFx(dt);
    if (gainTimer > 0) {
      gainTimer -= dt;
      if (gainTimer <= 0) gainAcc = 0;
    }
  }

  /* ---------- Harakatlar ---------- */
  function drop() {
    if (!cur || state !== 'playing') return;
    cur.x = clamp(pointerX, cur.r, W - cur.r);
    cur.y = SPAWN_Y;
    cur.vx = 0; cur.vy = 60;
    cur.age = 0; cur.popT = 99;
    jellies.push(cur);
    cur = null;
    cooldown = 0.5;
    Sound.drop();
  }

  function gameOver() {
    if (state !== 'playing') return;
    state = 'over';
    setHammer(false);
    save();
    els.goScore.textContent = fmtScore(score);
    els.goBest.textContent = fmtScore(best);
    els.newRecord.classList.toggle('show', score > 0 && score > bestAtStart);
    els.reviveBtn.classList.toggle('poor', coins < COST.revive);
    els.overModal.classList.add('show');
    Sound.over();
  }

  function restart() {
    jellies = []; parts = []; rings = []; floats = []; pending = [];
    score = 0; shown = 0; gainAcc = 0; gainTimer = 0;
    level = 1; bestTier = 0; bestAtStart = best;
    danger = 0; shake = 0; cooldown = 0;
    cur = null; next = null;
    setHammer(false);
    els.pauseModal.classList.remove('show');
    els.overModal.classList.remove('show');
    state = 'playing';
    spawnCur();
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    pointerDown = false;
    els.pauseModal.classList.add('show');
    save();
  }
  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    els.pauseModal.classList.remove('show');
  }

  function revive() {
    if (state !== 'over') return;
    if (!spend(COST.revive)) return;
    jellies = jellies.filter((j) => {
      if (j.y - j.r < DANGER_Y + 24) {
        burst(j.x, j.y, PAL[(j.tier - 1) % PAL.length].base, 10, 160);
        return false;
      }
      j.overT = 0;
      return true;
    });
    danger = 0;
    state = 'playing';
    els.overModal.classList.remove('show');
    Sound.bonus();
    toast('Davom etamiz!');
  }

  /* ---------- Bonuslar ---------- */
  function setHammer(on) {
    hammerMode = on;
    els.bHammer.classList.toggle('active', on);
    els.jar.classList.toggle('hammer', on);
    els.hint.textContent = on ? "Yo'q qilish uchun jelly'ni bosing" : '';
    els.hint.classList.toggle('show', on);
  }

  function onHammerButton() {
    Sound.init(); Sound.click();
    if (state !== 'playing') return;
    if (hammerMode) { setHammer(false); return; }
    if (coins < COST.hammer) { toast('Coin yetarli emas'); Sound.fail(); return; }
    setHammer(true);
  }

  function useHammer(x, y) {
    let target = null;
    for (let i = jellies.length - 1; i >= 0; i--) {
      const j = jellies[i];
      if (Math.hypot(j.x - x, j.y - y) <= j.r + 4) { target = j; break; }
    }
    if (!target) { toast("Jelly ustiga bosing"); return; }
    if (!spend(COST.hammer)) { setHammer(false); return; }
    target.dead = true;
    jellies = jellies.filter((j) => !j.dead);
    const col = PAL[(target.tier - 1) % PAL.length];
    burst(target.x, target.y, col.base, 22, 260);
    burst(target.x, target.y, '#fff', 8, 200);
    ring(target.x, target.y, col.light, target.r * 2);
    shake = Math.min(1, shake + 0.4);
    Sound.smash();
    setHammer(false);
  }

  function useMagic() {
    Sound.init(); Sound.click();
    if (state !== 'playing') return;
    if (!jellies.length) { toast("Maydon bo'sh"); return; }
    if (!spend(COST.magic)) return;
    let minT = Infinity;
    for (const j of jellies) if (j.tier < minT) minT = j.tier;
    for (const j of jellies) {
      if (j.tier === minT && j.tier < MAX_TIER) {
        j.tier++;
        j.r = radiusOf(j.tier);
        j.x = clamp(j.x, j.r, W - j.r);
        j.y = Math.min(j.y, H - j.r);
        j.popT = 0;
        const col = PAL[(j.tier - 1) % PAL.length];
        burst(j.x, j.y, col.light, 10, 160);
        ring(j.x, j.y, col.light, j.r * 1.8);
      }
    }
    Sound.bonus();
    toast("Eng kichik jelly'lar 2× bo'ldi!");
  }

  function useShake() {
    Sound.init(); Sound.click();
    if (state !== 'playing') return;
    if (!jellies.length) { toast("Maydon bo'sh"); return; }
    if (!spend(COST.shake)) return;
    for (const j of jellies) {
      j.vy -= rand(380, 650);
      j.vx += rand(-300, 300);
      j.age = 0; j.overT = 0;
    }
    shake = 1;
    Sound.bonus();
    toast('Chayqatildi!');
  }

  /* ---------- Toast ---------- */
  let toastTimer = 0;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1700);
  }

  /* ---------- Chizish ---------- */
  function drawCrown(x, y, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = '#f6c945';
    ctx.strokeStyle = 'rgba(150,100,0,.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-s, s * 0.6); ctx.lineTo(-s, -s * 0.35); ctx.lineTo(-s * 0.5, s * 0.1);
    ctx.lineTo(0, -s * 0.65); ctx.lineTo(s * 0.5, s * 0.1); ctx.lineTo(s, -s * 0.35);
    ctx.lineTo(s, s * 0.6); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function drawBlob(o, scale, alpha, crown) {
    const col = PAL[(o.tier - 1) % PAL.length];
    const r = o.r;
    const pop = 1 - 0.3 * Math.exp(-o.popT * 8) * Math.cos(o.popT * 18);
    const s = o.sqT < 2 ? o.sq * Math.exp(-o.sqT * 6) * Math.sin(o.sqT * 24) : 0;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(o.x, o.y);
    ctx.scale(pop * scale, pop * scale);
    ctx.rotate(o.sqA); ctx.scale(1 - s, 1 + s); ctx.rotate(-o.sqA);

    // Tartibsiz yumshoq shakl
    const N = 20, pts = [];
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      const rad = r * (1 + o.sh[0] * Math.cos(2 * a + o.ph[0]) + o.sh[1] * Math.cos(3 * a + o.ph[1]));
      const ang = a + o.rot;
      pts.push([Math.cos(ang) * rad, Math.sin(ang) * rad]);
    }
    ctx.beginPath();
    const mx = (pts[N - 1][0] + pts[0][0]) / 2, my = (pts[N - 1][1] + pts[0][1]) / 2;
    ctx.moveTo(mx, my);
    for (let k = 0; k < N; k++) {
      const p = pts[k], q = pts[(k + 1) % N];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    ctx.closePath();

    const g = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r * 1.15);
    g.addColorStop(0, col.light);
    g.addColorStop(0.6, col.base);
    g.addColorStop(1, col.dark);
    ctx.fillStyle = g;
    ctx.fill();

    // Yaltiroq nur
    ctx.save();
    ctx.translate(-r * 0.3, -r * 0.4);
    ctx.rotate(-0.6);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 0.33, r * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Yozuv
    const text = fmt(Math.pow(2, o.tier));
    const fs = Math.min(r * 0.75, (r * 1.5) / (text.length * 0.68));
    ctx.rotate(Math.sin(o.rot) * 0.3);
    ctx.font = `800 ${fs}px Orbitron, 'Nunito', Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(30,50,70,0.88)';
    ctx.fillText(text, 0, crown ? r * 0.14 : 0);
    if (crown) drawCrown(0, -r * 0.3, Math.max(6, r * 0.2));

    ctx.restore();
  }

  function drawDanger() {
    ctx.save();
    ctx.lineWidth = 2.5;
    ctx.setLineDash([12, 10]);
    if (danger > 0.05) {
      const pulse = 0.55 + 0.45 * Math.sin(time * 12);
      ctx.strokeStyle = `rgba(255,${Math.round(110 - danger * 60)},${Math.round(110 - danger * 60)},${0.6 + 0.4 * pulse})`;
    } else {
      ctx.strokeStyle = 'rgba(205,205,205,0.75)';
    }
    ctx.beginPath();
    ctx.moveTo(6, DANGER_Y);
    ctx.lineTo(W - 6, DANGER_Y);
    ctx.stroke();
    ctx.restore();
  }

  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0);
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake * 7, (Math.random() - 0.5) * shake * 7);

    drawDanger();

    // Yo'naltiruvchi chiziq
    if (cur && state === 'playing') {
      ctx.save();
      ctx.setLineDash([4, 9]);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cur.x, cur.y + cur.r);
      ctx.lineTo(cur.x, H);
      ctx.stroke();
      ctx.restore();
    }

    // Toj — eng katta jelly'da
    let crownJ = null;
    for (const j of jellies) if (j.tier >= 4 && (!crownJ || j.tier > crownJ.tier)) crownJ = j;

    for (const j of jellies) {
      drawBlob(j, 1, 1, j === crownJ);
      if (j.overT > 0.3) {
        ctx.save();
        ctx.strokeStyle = `rgba(255,90,90,${0.35 + 0.35 * Math.sin(time * 14)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(j.x, j.y, j.r + 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (cur) drawBlob(cur, 1, 1, false);

    // Keyingi jelly
    if (next) {
      ctx.save();
      ctx.font = "800 10px Nunito, Arial, sans-serif";
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('KEYINGI', W - 52, 26);
      ctx.restore();
      drawBlob(next, 0.5, 0.95, false);
    }

    // Halqalar
    for (const r of rings) {
      const k = r.t / 0.5;
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 4 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.max * (0.35 + 0.65 * k), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    // Zarrachalar
    for (const p of parts) {
      const k = 1 - p.t / p.life;
      ctx.globalAlpha = Math.max(0, k);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.4 + 0.6 * k), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Uchuvchi yozuvlar
    for (const f of floats) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - f.t);
      ctx.font = "800 16px Orbitron, 'Nunito', Arial, sans-serif";
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }

  /* ---------- HUD yangilash ---------- */
  let lastLevelScore = -1;
  function updateHUD(dt) {
    shown += (score - shown) * Math.min(1, dt * 9);
    if (Math.abs(score - shown) < 0.5) shown = score;
    setText('score', els.score, fmtScore(shown + 0.0001));
    setText('gain', els.gain, gainAcc > 0 ? '+' + fmtScore(gainAcc) : '');
    els.gain.style.opacity = String(clamp(gainTimer, 0, 1));
    setText('best', els.best, fmtScore(best));
    setText('level', els.level, 'Level ' + level);
    if (lastLevelScore !== score) {
      lastLevelScore = score;
      els.levelBar.style.width = (levelInfo(score).p * 100).toFixed(1) + '%';
    }
    setText('coins', els.coins, String(coins));
    els.bHammer.classList.toggle('poor', coins < COST.hammer && !hammerMode);
    els.bMagic.classList.toggle('poor', coins < COST.magic);
    els.bShake.classList.toggle('poor', coins < COST.shake);
  }

  /* ---------- O'lchamni moslash ---------- */
  function resize() {
    const area = $('board');
    const aw = area.clientWidth - 20, ah = area.clientHeight - 8;
    const frame = 2 * (6 + 4);
    const s = Math.max(0.3, Math.min((aw - frame) / W, (ah - frame) / H));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cssW = Math.floor(W * s), cssH = Math.floor(H * s);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    viewScale = (cssW / W) * dpr;
  }

  /* ---------- Boshqaruv (sichqoncha, touch, klaviatura) ---------- */
  function toX(e) {
    const r = canvas.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * W;
  }
  function toY(e) {
    const r = canvas.getBoundingClientRect();
    return ((e.clientY - r.top) / r.height) * H;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    Sound.init();
    if (state !== 'playing') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* e'tiborsiz */ }
    pointerDown = true;
    skipDrop = false;
    pointerX = toX(e);
    if (hammerMode) { useHammer(toX(e), toY(e)); skipDrop = true; }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' || pointerDown) pointerX = toX(e);
  });
  const endPointer = () => {
    if (!pointerDown) return;
    pointerDown = false;
    if (skipDrop) { skipDrop = false; return; }
    if (state === 'playing') drop();
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', () => { pointerDown = false; skipDrop = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k === 'p' || k === 'P' || k === 'Escape') {
      if (hammerMode) setHammer(false);
      else if (state === 'playing') pause();
      else if (state === 'paused') resume();
      return;
    }
    if (state !== 'playing') return;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') pointerX = clamp(pointerX - 14, 0, W);
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') pointerX = clamp(pointerX + 14, 0, W);
    else if (k === ' ' || k === 'ArrowDown' || k === 'Enter') { e.preventDefault(); Sound.init(); drop(); }
  });

  els.bHammer.addEventListener('click', onHammerButton);
  els.bMagic.addEventListener('click', useMagic);
  els.bShake.addEventListener('click', useShake);

  $('menuBtn').addEventListener('click', () => { Sound.init(); Sound.click(); pause(); });
  $('resumeBtn').addEventListener('click', () => { Sound.click(); resume(); });
  $('restartBtn').addEventListener('click', () => { Sound.click(); restart(); });
  $('againBtn').addEventListener('click', () => { Sound.click(); restart(); });
  els.reviveBtn.addEventListener('click', revive);
  els.soundBtn.addEventListener('click', () => {
    Sound.on = !Sound.on;
    Sound.init();
    updateSoundUI();
    Sound.click();
    save();
  });
  function updateSoundUI() {
    els.soundBtn.textContent = 'Ovoz: ' + (Sound.on ? 'yoqilgan 🔊' : "o'chirilgan 🔇");
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { pause(); save(); }
  });
  window.addEventListener('pagehide', save);
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  if (window.ResizeObserver) new ResizeObserver(resize).observe($('board'));

  /* ---------- Ishga tushirish ---------- */
  let last = performance.now();
  function loop(now) {
    const dt = Math.min(0.033, Math.max(0, (now - last) / 1000));
    last = now;
    if (state === 'playing') update(dt);
    else if (state === 'over') updateFx(dt);
    updateHUD(dt);
    render();
    requestAnimationFrame(loop);
  }

  resize();
  updateSoundUI();
  restart();
  requestAnimationFrame((t) => { last = t; loop(t); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(resize);
})();
