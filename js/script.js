(() => {
  'use strict';

  // Vertical court in fixed logical units, scaled to the screen.
  // Player 1 (cyan) defends the bottom, player 2 (rose) the top.
  const W = 900;
  const H = 1600;
  const PAD_LEN = 170;
  const PAD_TH = 18;
  const PAD_MARGIN = 70;
  const BALL_R = 13;
  const SERVE_SPEED = 820;
  const MAX_SPEED = 2300;
  const SPEED_UP = 1.055;
  const MAX_ANGLE = 0.95; // radians from straight, about 55 degrees
  const KEY_SPEED = 1150;
  const WIN_SCORE = 11; // classic arcade Pong plays to 11
  const STEP = 1 / 120; // physics tick
  const MAX_MOVE = 6; // max ball travel per collision substep
  const MAX_BALLS = 4;
  const SHIELD_INSET = 26; // shield line distance from the goal edge
  const MAX_PAD = 420; // longest a paddle can get with power-ups
  // Paddles start each point twice as long and shrink back to PAD_LEN
  // as the rally goes on (time and hits both count).
  const STRETCH_TIME = 18; // seconds of play that use up the stretch
  const STRETCH_HITS = 14; // or this many hits
  // Smash: press forward just before the ball arrives to hit it harder.
  const SMASH_WINDOW = 0.16; // seconds after the press that still count
  const SMASH_PERFECT = 0.07; // press this close to contact for a perfect smash
  const SMASH_COOLDOWN = 0.45;
  const SMASH_BOOST = 1.2;
  const SMASH_PERFECT_BOOST = 1.35;
  const SMASH_MAX = 2900; // smashes may go past MAX_SPEED up to this

  const COLORS = ['#3ee6ff', '#ff5c8a', '#eef2ff', '#ffd166'];
  const C_P1 = 0;
  const C_P2 = 1;
  const C_WHITE = 2;
  const C_GOLD = 3;

  const AI_LEVELS = {
    // speed: max paddle speed. react: seconds between looks at the ball.
    // vision: how far away (share of court length) it starts reading the ball.
    // err: aim error in px at serve speed; panic: extra error at top speed.
    // smash: chance it tries a timed smash on a return.
    easy: { speed: 520, react: 0.22, vision: 0.5, err: 60, panic: 2.2, aim: 0.1, smash: 0 },
    normal: { speed: 760, react: 0.14, vision: 0.62, err: 42, panic: 1.8, aim: 0.25, smash: 0.15 },
    hard: { speed: 1050, react: 0.08, vision: 0.8, err: 26, panic: 1.5, aim: 0.38, smash: 0.35 },
    demo: { speed: 820, react: 0.12, vision: 0.65, err: 40, panic: 1.7, aim: 0.3, smash: 0.25 },
  };

  // Power-ups are collected by bouncing the ball through them; the last hitter gets it.
  const POWERS = [
    { id: 'wide', label: 'Wide paddle' },
    { id: 'shrink', label: 'Shrink rival' },
    { id: 'multi', label: 'Multi-ball' },
    { id: 'shield', label: 'Shield' },
  ];
  const POWER_R = 50; // big enough to aim for on purpose
  const POWER_TIME = 9; // seconds a size effect lasts
  const POWER_LIFE = 12; // seconds a power-up waits on the court

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const canvas = $('game');
  const ctx = canvas.getContext('2d', { alpha: false });

  // ---------- storage ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pong.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pong.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // ---------- entities ----------
  function makePaddle(side) {
    // side +1 = bottom (moves balls up), -1 = top
    return {
      side,
      x: W / 2,
      y: side > 0 ? H - PAD_MARGIN - PAD_TH : PAD_MARGIN, // top edge of the bar
      w: PAD_LEN, vx: 0, flash: 0, kick: 0,
      left: false, right: false, pointerX: null,
      wideT: 0, shrinkT: 0, shield: false, shieldFlash: 0,
      smashT: -1, smashCd: 0, smashGlow: 0,
      ai: null, aiTimer: 0, aiTarget: W / 2, aiOffset: 0, aiSmashTried: false,
    };
  }
  const p1 = makePaddle(1);
  const p2 = makePaddle(-1);

  const TRAIL = 20;
  function makeBall() {
    return {
      active: false, x: W / 2, y: H / 2, vx: 0, vy: 0, speed: SERVE_SPEED, spin: 0,
      owner: C_WHITE, squash: 0,
      tx: new Float32Array(TRAIL), ty: new Float32Array(TRAIL), tHead: 0, tCount: 0, tAcc: 0,
    };
  }
  const balls = Array.from({ length: MAX_BALLS }, makeBall);
  const ball = balls[0]; // the served ball

  const power = { active: false, type: 0, x: 0, y: 0, life: 0, spawnT: 6 };

  const POPS = 6;
  const pops = Array.from({ length: POPS }, () => ({ t: 0, x: 0, y: 0, text: '', color: 0 }));
  let popHead = 0;

  // ---------- state ----------
  let mode = 'demo'; // demo | solo | duo
  let state = 'serve'; // serve | play | point | over
  let paused = false;
  let level = store.get('level', 'normal');
  let powersOn = store.get('powers', true);
  let score = [0, 0];
  let scorePop = [0, 0];
  let serveTimer = 1;
  let serveDir = Math.random() < 0.5 ? -1 : 1; // vy sign of the serve
  let pointTimer = 0;
  let rally = 0;
  let rallyTime = 0;
  let lastHitter = C_WHITE; // who would get a power-up right now
  let longestRally = 0;
  let bestRally = store.get('bestRally', 0);
  let timeScale = 1;
  let shake = 0;
  let flash = 0;
  let flashColor = C_WHITE;
  let time = 0;

  // ---------- canvas sizing and prerendered layers ----------
  let dpr = 1;
  let scale = 1;
  let offX = 0;
  let offY = 0;
  const bg = document.createElement('canvas');

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = window.innerWidth;
    const ch = window.innerHeight;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    scale = Math.min(canvas.width / W, canvas.height / H) * 0.96;
    offX = (canvas.width - W * scale) / 2;
    offY = (canvas.height - H * scale) / 2;
    // side guides show when there is room beside the court; otherwise the ? button
    const side = (cw - (W * scale) / dpr) / 2;
    document.body.style.setProperty('--side', side + 'px');
    document.body.classList.toggle('roomy', side >= 250);
    buildBackground();
  }

  function buildBackground() {
    bg.width = canvas.width;
    bg.height = canvas.height;
    const g = bg.getContext('2d');
    g.fillStyle = '#06080f';
    g.fillRect(0, 0, bg.width, bg.height);
    g.setTransform(scale, 0, 0, scale, offX, offY);

    const fieldGrad = g.createRadialGradient(W / 2, H / 2, 50, W / 2, H / 2, H * 0.7);
    fieldGrad.addColorStop(0, '#0f1426');
    fieldGrad.addColorStop(1, '#090c17');
    g.fillStyle = fieldGrad;
    roundRect(g, 0, 0, W, H, 18);
    g.fill();

    g.strokeStyle = 'rgba(140, 160, 255, 0.045)';
    g.lineWidth = 1 / scale;
    g.beginPath();
    for (let x = 50; x < W; x += 50) { g.moveTo(x, 0); g.lineTo(x, H); }
    for (let y = 50; y < H; y += 50) { g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();

    // team tints: cyan bottom half, rose top half
    const bottom = g.createLinearGradient(0, H, 0, H / 2);
    bottom.addColorStop(0, 'rgba(62, 230, 255, 0.08)');
    bottom.addColorStop(1, 'rgba(62, 230, 255, 0)');
    g.fillStyle = bottom;
    g.fillRect(0, H / 2, W, H / 2);
    const top = g.createLinearGradient(0, 0, 0, H / 2);
    top.addColorStop(0, 'rgba(255, 92, 138, 0.08)');
    top.addColorStop(1, 'rgba(255, 92, 138, 0)');
    g.fillStyle = top;
    g.fillRect(0, 0, W, H / 2);

    g.strokeStyle = 'rgba(238, 242, 255, 0.16)';
    g.lineWidth = 4;
    g.setLineDash([18, 18]);
    g.beginPath();
    g.moveTo(12, H / 2);
    g.lineTo(W - 12, H / 2);
    g.stroke();
    g.setLineDash([]);
    g.lineWidth = 2;
    g.beginPath();
    g.arc(W / 2, H / 2, 110, 0, Math.PI * 2);
    g.stroke();

    g.strokeStyle = 'rgba(238, 242, 255, 0.14)';
    g.lineWidth = 2;
    roundRect(g, 1, 1, W - 2, H - 2, 18);
    g.stroke();
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  // Radial glow sprites, one per color: drawImage is far cheaper than shadowBlur.
  function makeGlow(hex) {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const r = parseInt(hex.slice(1, 3), 16);
    const gr = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grad.addColorStop(0, `rgba(${r},${gr},${b},0.9)`);
    grad.addColorStop(0.2, `rgba(${r},${gr},${b},0.45)`);
    grad.addColorStop(0.5, `rgba(${r},${gr},${b},0.12)`);
    grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
    return c;
  }
  const GLOW = COLORS.map(makeGlow);

  // ---------- particles (preallocated pool, no per-frame allocation) ----------
  const MAXP = 700;
  const px = new Float32Array(MAXP);
  const py = new Float32Array(MAXP);
  const pvx = new Float32Array(MAXP);
  const pvy = new Float32Array(MAXP);
  const plife = new Float32Array(MAXP);
  const pmax = new Float32Array(MAXP);
  const psize = new Float32Array(MAXP);
  const pcol = new Uint8Array(MAXP);
  let pHead = 0;

  // dirY: -1 up, 1 down, 0 all directions
  function emit(x, y, n, color, speed, dirY = 0, spread = Math.PI) {
    const base = dirY < 0 ? -Math.PI / 2 : Math.PI / 2;
    for (let i = 0; i < n; i++) {
      const k = pHead;
      pHead = (pHead + 1) % MAXP;
      const a = dirY === 0 ? Math.random() * Math.PI * 2 : base + (Math.random() - 0.5) * spread;
      const s = speed * (0.3 + Math.random() * 0.7);
      px[k] = x;
      py[k] = y;
      pvx[k] = Math.cos(a) * s;
      pvy[k] = Math.sin(a) * s;
      pmax[k] = plife[k] = 0.35 + Math.random() * 0.45;
      psize[k] = 2 + Math.random() * 4;
      pcol[k] = color;
    }
  }

  function updateParticles(dt) {
    const drag = Math.exp(-3.2 * dt);
    for (let k = 0; k < MAXP; k++) {
      if (plife[k] <= 0) continue;
      plife[k] -= dt;
      pvx[k] *= drag;
      pvy[k] *= drag;
      px[k] += pvx[k] * dt;
      py[k] += pvy[k] * dt;
    }
  }

  function popText(text, x, y, color) {
    const p = pops[popHead];
    popHead = (popHead + 1) % POPS;
    p.text = text;
    p.x = Math.max(120, Math.min(W - 120, x));
    p.y = y;
    p.t = 1.4;
    p.color = color;
  }

  // ---------- audio (tiny WebAudio synth, no files) ----------
  let actx = null;
  let master = null;
  let muted = store.get('muted', false);

  function initAudio() {
    if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    actx = new AC();
    master = actx.createGain();
    master.gain.value = muted ? 0 : 0.5;
    master.connect(actx.destination);
  }

  function tone(freq, dur, type, vol, slide) {
    if (!actx || muted || mode === 'demo') return;
    const t = actx.currentTime;
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  const sfx = {
    paddle: () => tone(380 + Math.min(rally, 20) * 22, 0.09, 'square', 0.12, 1.5),
    wall: () => tone(220, 0.06, 'triangle', 0.12, 0.8),
    score: (good) => {
      tone(good ? 520 : 300, 0.35, 'sawtooth', 0.08, good ? 2 : 0.4);
      tone(good ? 780 : 200, 0.4, 'triangle', 0.08, good ? 1.5 : 0.5);
    },
    serve: () => tone(660, 0.05, 'sine', 0.1),
    power: () => { tone(500, 0.12, 'square', 0.08, 2); setTimeout(() => tone(900, 0.15, 'triangle', 0.08, 1.5), 70); },
    shield: () => tone(140, 0.25, 'sawtooth', 0.1, 2.5),
    smash: (perfect) => { tone(perfect ? 180 : 140, 0.18, 'sawtooth', 0.12, 3); tone(perfect ? 1200 : 900, 0.12, 'square', 0.06, 0.6); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.25, 'triangle', 0.12), i * 110)),
  };

  function setMuted(m) {
    muted = m;
    store.set('muted', m);
    if (master) master.gain.value = m ? 0 : 0.5;
    $('mute').textContent = m ? 'Sound off' : 'Sound on';
  }

  // ---------- game flow ----------
  function startMatch(newMode) {
    mode = newMode;
    score = [0, 0];
    scorePop = [0, 0];
    longestRally = 0;
    for (const p of [p1, p2]) {
      p.x = W / 2;
      p.vx = 0;
      p.w = PAD_LEN * 2;
      p.wideT = p.shrinkT = 0;
      p.smashT = -1;
      p.smashCd = 0;
      p.shield = false;
      p.left = p.right = false;
      p.aiTimer = 0;
      p.aiTarget = W / 2;
      p.aiOffset = 0;
    }
    p1.ai = mode === 'demo' ? AI_LEVELS.demo : null;
    p2.ai = mode === 'duo' ? null : AI_LEVELS[mode === 'solo' ? level : 'demo'];
    serveDir = Math.random() < 0.5 ? -1 : 1;
    newServe(mode === 'demo' ? 0.6 : 1.1);
    paused = false;
    showOnly(mode === 'demo' ? 'menu' : null);
    $('pauseBtn').hidden = mode === 'demo';
  }

  function newServe(delay) {
    state = 'serve';
    serveTimer = delay;
    for (const b of balls) b.active = false;
    resetBall(ball);
    ball.active = true;
    power.active = false;
    power.spawnT = 3 + Math.random() * 3;
    rally = 0;
    rallyTime = 0;
    lastHitter = C_WHITE;
  }

  function resetBall(b) {
    b.x = W / 2;
    b.y = H / 2;
    b.vx = b.vy = b.spin = 0;
    b.speed = SERVE_SPEED;
    b.owner = C_WHITE;
    b.squash = 0;
    b.tCount = 0;
  }

  function launch() {
    const a = (Math.random() - 0.5) * 0.7;
    ball.vx = Math.sin(a) * SERVE_SPEED;
    ball.vy = Math.cos(a) * SERVE_SPEED * serveDir;
    state = 'play';
    rollAIOffset(serveDir > 0 ? p1 : p2);
    sfx.serve();
  }

  // scorer: 0 = bottom player, 1 = top player
  function pointTo(scorer, b) {
    score[scorer]++;
    scorePop[scorer] = 1;
    state = 'point';
    pointTimer = 0.9;
    serveDir = scorer === 0 ? -1 : 1; // serve toward the player who lost the point
    longestRally = Math.max(longestRally, rally);
    if (mode !== 'demo' && rally > bestRally) {
      bestRally = rally;
      store.set('bestRally', bestRally);
    }
    const color = scorer === 0 ? C_P1 : C_P2;
    const gy = scorer === 0 ? 0 : H;
    emit(b.x, gy, 90, color, 1100, scorer === 0 ? 1 : -1, 2.2);
    emit(b.x, gy, 30, C_WHITE, 700, scorer === 0 ? 1 : -1, 2.6);
    for (const o of balls) o.active = false;
    power.active = false;
    addShake(22);
    flash = 1;
    flashColor = color;
    timeScale = 0.25;
    sfx.score(mode === 'duo' || scorer === 0);
  }

  function addShake(a) { if (!reduceMotion) shake = Math.min(30, shake + a); }

  // ---------- AI ----------
  function predictX(b, faceY) {
    const t = (faceY - b.y) / b.vy;
    if (t < 0) return W / 2;
    const span = W - 2 * BALL_R;
    let x = b.x + b.vx * t - BALL_R;
    x = ((x % (2 * span)) + 2 * span) % (2 * span);
    return BALL_R + (x > span ? 2 * span - x : x);
  }

  function faceY(p) { return p.side > 0 ? p.y - BALL_R : p.y + PAD_TH + BALL_R; }

  // The ball that will reach this paddle first.
  function threat(p) {
    let best = null;
    let bestT = Infinity;
    const fy = faceY(p);
    for (const b of balls) {
      if (!b.active || Math.sign(b.vy) !== p.side) continue;
      const t = (fy - b.y) / b.vy;
      if (t >= 0 && t < bestT) { bestT = t; best = b; }
    }
    return best;
  }

  function updateAI(p, dt) {
    const ai = p.ai;
    p.aiTimer -= dt;
    if (p.aiTimer <= 0) {
      p.aiTimer = ai.react;
      const b = state === 'play' ? threat(p) : null;
      const fy = faceY(p);
      if (b && Math.abs(b.y - fy) < ai.vision * H) {
        p.aiTarget = predictX(b, fy) + p.aiOffset * (p.w / PAD_LEN);
      } else {
        p.aiTarget = W / 2 + (ball.x - W / 2) * 0.3;
      }
    }
    const dx = p.aiTarget - p.x;
    const want = Math.max(-ai.speed, Math.min(ai.speed, dx * 9));
    p.vx += (want - p.vx) * Math.min(1, dt * 14);

    // one smash attempt per incoming ball, pressed just before contact
    if (ai.smash > 0 && !p.aiSmashTried && state === 'play') {
      const b = threat(p);
      if (b && (faceY(p) - b.y) / b.vy < 0.05) {
        p.aiSmashTried = true;
        if (Math.random() < ai.smash) trySmash(p);
      }
    }
  }

  function rollAIOffset(p) {
    if (!p.ai) return;
    p.aiSmashTried = false;
    const ai = p.ai;
    const aim = (Math.random() < 0.5 ? -1 : 1) * Math.random() * PAD_LEN * ai.aim;
    // faster balls are harder to read, so the error grows with ball speed
    const fastest = balls.reduce((m, b) => (b.active ? Math.max(m, b.speed) : m), SERVE_SPEED);
    const pace = Math.min(1.3, (fastest - SERVE_SPEED) / (MAX_SPEED - SERVE_SPEED));
    const err = ai.err * (1 + pace * ai.panic);
    p.aiOffset = aim + (Math.random() - 0.5) * 2 * err;
  }

  // ---------- physics ----------
  function updatePaddle(p, dt, extraKeys) {
    if (p.ai) {
      updateAI(p, dt);
    } else if (p.pointerX !== null) {
      p.vx = Math.max(-2600, Math.min(2600, (p.pointerX - p.x) * 22));
    } else {
      let dir = (p.right ? 1 : 0) - (p.left ? 1 : 0);
      if (extraKeys) dir += (extraKeys.right ? 1 : 0) - (extraKeys.left ? 1 : 0);
      dir = Math.max(-1, Math.min(1, dir));
      p.vx += (dir * KEY_SPEED - p.vx) * Math.min(1, dt * 16);
    }
    // power-up timers and size tween
    if (p.wideT > 0) p.wideT -= dt;
    if (p.shrinkT > 0) p.shrinkT -= dt;
    const stretch = state === 'play' || state === 'point'
      ? Math.max(0, 1 - rallyTime / STRETCH_TIME - rally / STRETCH_HITS) : 1;
    const targetW = Math.min(MAX_PAD,
      PAD_LEN * (1 + stretch) * (p.wideT > 0 ? 1.5 : 1) * (p.shrinkT > 0 ? 0.6 : 1));
    p.w += (targetW - p.w) * Math.min(1, dt * 6);

    if (p.smashT >= 0) { p.smashT += dt; if (p.smashT > 0.25) p.smashT = -1; }
    if (p.smashCd > 0) p.smashCd -= dt;
    p.smashGlow = Math.max(0, p.smashGlow - dt * 3);

    p.x += p.vx * dt;
    const half = p.w / 2;
    if (p.x < half) { p.x = half; p.vx = 0; }
    if (p.x > W - half) { p.x = W - half; p.vx = 0; }
    p.flash = Math.max(0, p.flash - dt * 4);
    p.kick *= Math.exp(-14 * dt);
    p.shieldFlash = Math.max(0, p.shieldFlash - dt * 3);
  }

  function trySmash(p) {
    if (p.smashCd > 0 || paused || state === 'over') return;
    p.smashT = 0;
    p.smashCd = SMASH_COOLDOWN;
  }

  function hitPaddle(b, p) {
    const rel = Math.max(-1, Math.min(1, (b.x - p.x) / (p.w / 2 + BALL_R)));
    const angle = rel * MAX_ANGLE;
    const smash = p.smashT >= 0 && p.smashT <= SMASH_WINDOW;
    const perfect = smash && p.smashT <= SMASH_PERFECT;
    if (smash) {
      b.speed = Math.min(SMASH_MAX, Math.max(b.speed, SERVE_SPEED * 1.3) * (perfect ? SMASH_PERFECT_BOOST : SMASH_BOOST));
      p.smashT = -1;
    } else if (b.speed > MAX_SPEED) {
      b.speed = Math.max(MAX_SPEED, b.speed * 0.92); // a smash cools off on the next normal hit
    } else {
      b.speed = Math.min(MAX_SPEED, b.speed * SPEED_UP + 12);
    }
    b.vx = Math.sin(angle) * b.speed;
    b.vy = -Math.cos(angle) * b.speed * p.side;
    b.spin = Math.max(-1600, Math.min(1600, p.vx * 1.1));
    b.y = faceY(p);
    b.owner = p.side > 0 ? C_P1 : C_P2;
    lastHitter = b.owner;
    b.squash = 1;
    rally++;
    p.flash = 1;
    if (smash) {
      p.smashGlow = 1;
      popText(perfect ? 'Perfect smash' : 'Smash', b.x, b.y - p.side * 30, C_GOLD);
      emit(b.x, b.y, perfect ? 50 : 30, C_GOLD, 1300, -p.side, 1.2);
      addShake(perfect ? 16 : 10);
      sfx.smash(perfect);
    }
    p.kick = 10 + (b.speed / MAX_SPEED) * 10;
    const pace = Math.min(1, b.speed / MAX_SPEED);
    emit(b.x, b.y, 14 + Math.round(pace * 20), b.owner, 500 + pace * 700, -p.side, 1.6);
    if (Math.abs(rel) > 0.75) emit(b.x, b.y, 10, C_GOLD, 900, -p.side, 0.8);
    addShake(3 + pace * 9);
    sfx.paddle();
    rollAIOffset(p === p1 ? p2 : p1);
  }

  // Swept test: a hit only counts when the ball crosses the paddle's front face
  // (expanded by the ball radius) this substep. Once the ball is past the face
  // it is a miss, so a paddle sliding into it from the side cannot save it.
  function sweepPaddle(b, p, prevX, prevY) {
    const face = faceY(p);
    const crossed = p.side > 0 ? prevY <= face && b.y > face : prevY >= face && b.y < face;
    if (!crossed) return false;
    const t = (prevY - face) / (prevY - b.y);
    const xc = prevX + (b.x - prevX) * t;
    // the rounded corners catch a little of the ball, not its full radius
    if (Math.abs(xc - p.x) > p.w / 2 + BALL_R * 0.75) return false;
    b.x = Math.max(BALL_R, Math.min(W - BALL_R, xc));
    hitPaddle(b, p);
    return true;
  }

  function shieldLine(p) { return p.side > 0 ? H - SHIELD_INSET : SHIELD_INSET; }

  function sweepShield(b, p, prevY) {
    if (!p.shield) return false;
    const line = shieldLine(p) - p.side * BALL_R;
    const crossed = p.side > 0 ? prevY <= line && b.y > line : prevY >= line && b.y < line;
    if (!crossed) return false;
    b.y = line;
    b.vy = -b.vy;
    p.shield = false;
    p.shieldFlash = 1;
    emit(b.x, b.y, 40, p.side > 0 ? C_P1 : C_P2, 800, -p.side, 2.4);
    addShake(10);
    sfx.shield();
    return true;
  }

  function moveBall(b, dt) {
    b.vx += b.spin * dt;
    b.spin *= Math.exp(-2 * dt);
    // keep total speed constant so the curve changes direction, not pace
    const v = Math.hypot(b.vx, b.vy) || 1;
    b.vx *= b.speed / v;
    b.vy *= b.speed / v;
    // never let the ball go near-horizontal, or rallies stall
    const minVy = b.speed * 0.45;
    if (Math.abs(b.vy) < minVy) {
      b.vy = Math.sign(b.vy || 1) * minVy;
      b.vx = Math.sign(b.vx || 1) * Math.sqrt(b.speed * b.speed - minVy * minVy);
    }
    b.squash = Math.max(0, b.squash - dt * 5);

    const steps = Math.max(1, Math.ceil((b.speed * dt) / MAX_MOVE));
    const sdt = dt / steps;
    for (let i = 0; i < steps; i++) {
      const prevX = b.x;
      const prevY = b.y;
      b.x += b.vx * sdt;
      b.y += b.vy * sdt;

      if (b.x < BALL_R) { b.x = BALL_R; wallHit(b); }
      else if (b.x > W - BALL_R) { b.x = W - BALL_R; wallHit(b); }

      if (b.vy > 0) { if (!sweepPaddle(b, p1, prevX, prevY)) sweepShield(b, p1, prevY); }
      else if (!sweepPaddle(b, p2, prevX, prevY)) sweepShield(b, p2, prevY);

      if (power.active && b.owner !== C_WHITE) {
        const dx = b.x - power.x;
        const dy = b.y - power.y;
        const rr = POWER_R + BALL_R;
        if (dx * dx + dy * dy < rr * rr) collectPower(b);
      }

      if (b.y > H + BALL_R * 2) { pointTo(1, b); return; }
      if (b.y < -BALL_R * 2) { pointTo(0, b); return; }
    }
  }

  function wallHit(b) {
    b.vx = -b.vx;
    b.spin *= -0.5;
    b.squash = 0.6;
    emit(b.x, b.y, 8, b.owner, 380);
    addShake(2);
    sfx.wall();
  }

  // ---------- power-ups ----------
  function updatePower(dt) {
    if (!powersOn || state !== 'play') return;
    if (power.active) {
      power.life -= dt;
      if (power.life <= 0) power.active = false;
      return;
    }
    power.spawnT -= dt;
    if (power.spawnT > 0) return;
    power.active = true;
    power.type = Math.floor(Math.random() * POWERS.length);
    // keep it away from the walls and near the middle, where balls cross most
    power.x = 170 + Math.random() * (W - 340);
    power.y = H * 0.38 + Math.random() * H * 0.24;
    power.life = POWER_LIFE;
    power.spawnT = 5 + Math.random() * 4;
    emit(power.x, power.y, 16, C_GOLD, 300);
  }

  function collectPower(b) {
    power.active = false;
    const mine = b.owner === C_P1 ? p1 : p2;
    const rival = mine === p1 ? p2 : p1;
    const id = POWERS[power.type].id;
    if (id === 'wide') { mine.wideT = POWER_TIME; mine.shrinkT = 0; }
    else if (id === 'shrink') { rival.shrinkT = POWER_TIME; rival.wideT = 0; }
    else if (id === 'shield') mine.shield = true;
    else if (id === 'multi') splitBall(b);
    popText(POWERS[power.type].label, power.x, power.y, b.owner);
    emit(power.x, power.y, 40, b.owner, 700);
    emit(power.x, power.y, 20, C_GOLD, 500);
    addShake(6);
    sfx.power();
  }

  function splitBall(src) {
    let made = 0;
    for (const nb of balls) {
      if (nb.active || made >= 2) continue;
      const a = Math.atan2(src.vx, src.vy) + (made === 0 ? 0.4 : -0.4);
      nb.active = true;
      nb.x = src.x;
      nb.y = src.y;
      nb.speed = src.speed;
      nb.vx = Math.sin(a) * src.speed;
      nb.vy = Math.cos(a) * src.speed;
      nb.spin = 0;
      nb.owner = src.owner;
      nb.squash = 1;
      nb.tCount = 0;
      made++;
    }
  }

  // ---------- update ----------
  function update(dt) {
    time += dt;
    updatePaddle(p1, dt, mode === 'solo' ? p2 : null);
    updatePaddle(p2, dt, null);

    if (state === 'serve') {
      serveTimer -= dt;
      if (serveTimer <= 0) launch();
    } else if (state === 'play') {
      rallyTime += dt;
      updatePower(dt);
      for (const b of balls) {
        if (!b.active) continue;
        moveBall(b, dt);
        if (state !== 'play') break;
        b.tAcc += dt;
        if (b.tAcc >= 1 / 90) {
          b.tAcc = 0;
          b.tx[b.tHead] = b.x;
          b.ty[b.tHead] = b.y;
          b.tHead = (b.tHead + 1) % TRAIL;
          if (b.tCount < TRAIL) b.tCount++;
        }
      }
    } else if (state === 'point') {
      pointTimer -= dt;
      if (pointTimer <= 0) {
        if (score[0] >= WIN_SCORE || score[1] >= WIN_SCORE) {
          if (mode === 'demo') startMatch('demo');
          else endMatch();
        } else {
          newServe(0.8);
        }
      }
    }
  }

  function endMatch() {
    state = 'over';
    $('pauseBtn').hidden = true;
    const bottomWon = score[0] > score[1];
    let title;
    if (mode === 'solo') title = bottomWon ? 'You win' : 'CPU wins';
    else title = bottomWon ? 'Cyan wins' : 'Rose wins';
    $('winner').textContent = title;
    $('winner').style.color = bottomWon ? COLORS[C_P1] : COLORS[C_P2];
    $('final').textContent = `${score[0]} : ${score[1]}`;
    $('overStats').textContent = `Longest rally ${longestRally}. Best ever ${bestRally}.`;
    showOnly('over');
    if (mode === 'duo' || bottomWon) sfx.win();
    $('again').focus();
  }

  // ---------- rendering ----------
  const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

  function render(realDt) {
    let sx = 0;
    let sy = 0;
    if (shake > 0.1) {
      sx = (Math.random() - 0.5) * shake * scale;
      sy = (Math.random() - 0.5) * shake * scale;
    }
    shake *= Math.exp(-10 * realDt);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#06080f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bg, sx, sy);
    ctx.setTransform(scale, 0, 0, scale, offX + sx, offY + sy);

    if (flash > 0.01) {
      ctx.globalAlpha = flash * 0.18;
      ctx.fillStyle = COLORS[flashColor];
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      flash *= Math.exp(-5 * realDt);
    }

    drawScores(realDt);
    if (power.active) drawPower();

    ctx.globalCompositeOperation = 'lighter';

    // with several balls, draw every other trail point: same look, half the fill cost
    let live = 0;
    for (const b of balls) if (b.active) live++;
    const tStep = live > 1 ? 2 : 1;
    for (const b of balls) {
      if (!b.active || b.tCount === 0) continue;
      const glow = GLOW[b.owner];
      for (let i = 0; i < b.tCount; i += tStep) {
        const idx = (b.tHead - 1 - i + TRAIL) % TRAIL;
        const f = 1 - i / TRAIL;
        const s = BALL_R * (2.2 + f * 2.4);
        ctx.globalAlpha = f * f * 0.55;
        ctx.drawImage(glow, b.tx[idx] - s, b.ty[idx] - s, s * 2, s * 2);
      }
    }

    for (let c = 0; c < COLORS.length; c++) {
      ctx.fillStyle = COLORS[c];
      for (let k = 0; k < MAXP; k++) {
        if (plife[k] <= 0 || pcol[k] !== c) continue;
        const f = plife[k] / pmax[k];
        ctx.globalAlpha = f;
        const s = psize[k] * (0.5 + f * 0.5);
        ctx.fillRect(px[k] - s / 2, py[k] - s / 2, s, s);
      }
    }

    drawShield(p1, C_P1);
    drawShield(p2, C_P2);
    drawPaddle(p1, C_P1);
    drawPaddle(p2, C_P2);
    for (const b of balls) if (b.active) drawBall(b);

    ctx.globalCompositeOperation = 'source-over';
    if (mode !== 'demo') { drawEffects(p1, C_P1); drawEffects(p2, C_P2); }
    drawPops(realDt);
    ctx.globalAlpha = 1;
  }

  function drawPaddle(p, c) {
    // lunge toward the court on a smash press, recoil away on a hit
    const lunge = p.smashT >= 0 ? Math.sin(Math.min(1, p.smashT / 0.2) * Math.PI) * 22 : 0;
    const y = p.y + p.kick * p.side - lunge * p.side;
    const cx = p.x;
    if (p.smashGlow > 0.02) {
      ctx.globalAlpha = p.smashGlow;
      ctx.drawImage(GLOW[C_GOLD], cx - p.w / 2 - 80, y - 90, p.w + 160, 200);
    }
    const gw = p.w + 120 + p.flash * 60;
    const gh = PAD_TH + 90 + p.flash * 60;
    ctx.globalAlpha = 0.55 + p.flash * 0.45;
    ctx.drawImage(GLOW[c], cx - gw / 2, y + PAD_TH / 2 - gh / 2, gw, gh);
    ctx.globalAlpha = 1;
    ctx.fillStyle = COLORS[c];
    roundRect(ctx, cx - p.w / 2, y, p.w, PAD_TH, 8);
    ctx.fill();
    if (p.flash > 0.02) {
      ctx.globalAlpha = p.flash;
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  function drawShield(p, c) {
    if (!p.shield && p.shieldFlash <= 0) return;
    const y = shieldLine(p);
    const a = p.shield ? 0.55 + 0.25 * Math.sin(time * 6) : p.shieldFlash;
    ctx.globalAlpha = a * 0.6;
    ctx.drawImage(GLOW[c], 0, y - 40, W, 80);
    ctx.globalAlpha = a;
    ctx.fillStyle = COLORS[c];
    ctx.fillRect(16, y - 2, W - 32, 4);
  }

  function drawBall(b) {
    let r = BALL_R;
    let alpha = 1;
    if (state === 'serve') {
      const pulse = 0.5 + 0.5 * Math.sin(time * 14);
      r = BALL_R * (0.85 + pulse * 0.25);
      alpha = 0.6 + pulse * 0.4;
    }
    const pace = Math.min(1.3, (b.speed - SERVE_SPEED) / (MAX_SPEED - SERVE_SPEED));
    const g = r * (4 + pace * 3);
    ctx.globalAlpha = alpha * (0.7 + pace * 0.3);
    ctx.drawImage(GLOW[b.owner], b.x - g, b.y - g, g * 2, g * 2);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    // squash on impact, stretch along the direction of travel at speed
    const stretch = 1 + pace * 0.3 - b.squash * 0.35;
    if (state === 'play' && Math.abs(stretch - 1) > 0.02) {
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(Math.atan2(b.vy, b.vx));
      ctx.scale(stretch, 1 / stretch);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawPower() {
    const { x, y } = power;
    const fade = Math.min(1, power.life / 1.2); // blink out at the end
    const blink = power.life < 2 ? 0.5 + 0.5 * Math.sin(time * 20) : 1;
    const pulse = 1 + 0.08 * Math.sin(time * 5);
    const r = POWER_R * pulse;
    ctx.globalCompositeOperation = 'lighter';
    // the glow shows who gets it if a ball goes through now (the last hitter)
    const who = lastHitter === C_WHITE ? C_GOLD : lastHitter;
    ctx.globalAlpha = 0.6 * fade * blink;
    ctx.drawImage(GLOW[who], x - r * 2.4, y - r * 2.4, r * 4.8, r * 4.8);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.18 * fade;
    ctx.fillStyle = COLORS[who];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = fade * blink;
    ctx.strokeStyle = COLORS[C_GOLD];
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    // countdown ring
    ctx.globalAlpha = 0.35 * fade;
    ctx.beginPath();
    ctx.arc(x, y, r + 9, -Math.PI / 2, -Math.PI / 2 + (power.life / POWER_LIFE) * Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = fade * blink;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1.35, 1.35);
    drawGlyph(POWERS[power.type].id, 0, 0);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Active effects as small labels with a draining bar, in each player's corner.
  function drawEffects(p, c) {
    let n = 0;
    const y0 = p.side > 0 ? H - 140 : 140; // just inside the paddle, clear of the shield line
    const line = (label, t, max) => {
      const x = 30;
      const y = y0 - p.side * n * 30;
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = COLORS[c];
      ctx.fillText(label, x, y);
      if (max) {
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x + 100, y - 3, 90, 6);
        ctx.globalAlpha = 0.9;
        ctx.fillRect(x + 100, y - 3, 90 * Math.max(0, t / max), 6);
      }
      n++;
    };
    ctx.font = `600 22px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (p.wideT > 0) line('Wide', p.wideT, POWER_TIME);
    if (p.shrinkT > 0) line('Shrunk', p.shrinkT, POWER_TIME);
    if (p.shield) line('Shield', 0, 0);
    ctx.globalAlpha = 1;
  }

  function drawGlyph(id, x, y) {
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (id === 'wide') {
      // <-->
      ctx.moveTo(x - 16, y); ctx.lineTo(x + 16, y);
      ctx.moveTo(x - 9, y - 7); ctx.lineTo(x - 16, y); ctx.lineTo(x - 9, y + 7);
      ctx.moveTo(x + 9, y - 7); ctx.lineTo(x + 16, y); ctx.lineTo(x + 9, y + 7);
      ctx.stroke();
    } else if (id === 'shrink') {
      // >--<
      ctx.moveTo(x - 18, y - 7); ctx.lineTo(x - 11, y); ctx.lineTo(x - 18, y + 7);
      ctx.moveTo(x + 18, y - 7); ctx.lineTo(x + 11, y); ctx.lineTo(x + 18, y + 7);
      ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y);
      ctx.stroke();
    } else if (id === 'multi') {
      ctx.arc(x - 12, y + 5, 5, 0, Math.PI * 2);
      ctx.moveTo(x + 17, y + 5);
      ctx.arc(x + 12, y + 5, 5, 0, Math.PI * 2);
      ctx.moveTo(x + 5, y - 8);
      ctx.arc(x, y - 8, 5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // shield: a bar with an arc over it
      ctx.moveTo(x - 16, y + 9); ctx.lineTo(x + 16, y + 9);
      ctx.moveTo(x - 13, y + 2);
      ctx.quadraticCurveTo(x, y - 16, x + 13, y + 2);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  function drawPops(realDt) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 34px ${MONO}`;
    for (const p of pops) {
      if (p.t <= 0) continue;
      p.t -= realDt;
      p.y -= realDt * 60;
      ctx.globalAlpha = Math.min(1, p.t * 1.5);
      ctx.fillStyle = COLORS[p.color];
      ctx.fillText(p.text, p.x, p.y - 50);
    }
  }

  function drawScores(realDt) {
    if (mode === 'demo') return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 2; i++) {
      const pop = scorePop[i];
      scorePop[i] = Math.max(0, pop - realDt * 2.5);
      const size = Math.round(110 * (1 + pop * 0.35));
      ctx.font = `700 ${size}px ${MONO}`;
      ctx.fillStyle = COLORS[i === 0 ? C_P1 : C_P2];
      ctx.globalAlpha = 0.22 + pop * 0.6;
      ctx.fillText(String(score[i]), W - 110, H / 2 + (i === 0 ? 110 : -110));
    }
    if (rally >= 3 && state !== 'serve') {
      ctx.globalAlpha = Math.min(0.85, 0.3 + rally * 0.03);
      ctx.fillStyle = rally >= 15 ? COLORS[C_GOLD] : COLORS[C_WHITE];
      ctx.font = `600 30px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`Rally ${rally}`, 40, H / 2 - 40);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- main loop ----------
  let last = performance.now();
  let acc = 0;

  function frame(now) {
    const realDt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused) {
      timeScale += (1 - timeScale) * Math.min(1, realDt * 2.5);
      const dt = realDt * timeScale;
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 24) { update(STEP); acc -= STEP; n++; }
      if (n === 24) acc = 0; // drop backlog after a long stall
      updateParticles(dt);
    }
    render(paused ? 0 : realDt);
    requestAnimationFrame(frame);
  }

  // ---------- UI ----------
  const overlays = ['menu', 'paused', 'over', 'help'];

  // fill the side guides and the help popup from the same templates
  const tpl = (id) => document.getElementById(id).content.cloneNode(true);
  $('guideL').appendChild(tpl('guideHow'));
  $('guideR').appendChild(tpl('guidePowers'));
  $('helpBody').appendChild(tpl('guideHow'));
  $('helpBody').appendChild(tpl('guidePowers'));

  let helpReturn = null; // overlay to go back to when help closes
  function openHelp() {
    helpReturn = overlays.find((o) => !$(o).hidden) || null;
    if (mode !== 'demo' && state !== 'over') paused = true;
    showOnly('help');
    $('helpClose').focus();
  }
  function closeHelp() {
    if ($('help').hidden) return;
    if (helpReturn) { showOnly(helpReturn); return; }
    showOnly(null);
    paused = false;
    last = performance.now();
  }
  function showOnly(id) {
    for (const o of overlays) $(o).hidden = o !== id;
  }

  function pause() {
    if (mode === 'demo' || paused || state === 'over') return;
    paused = true;
    p1.left = p1.right = p2.left = p2.right = false;
    showOnly('paused');
    $('resume').focus();
  }
  function resume() {
    if (!paused) return;
    paused = false;
    last = performance.now();
    showOnly(null);
  }
  function goMenu() {
    startMatch('demo');
    renderBest();
    $('solo').focus();
  }
  function renderBest() {
    $('bestRally').textContent = bestRally > 0 ? `Best rally: ${bestRally}` : '';
  }
  function setSeg(attr, value) {
    document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(value))));
  }
  function setLevel(l) {
    level = l;
    store.set('level', l);
    setSeg('level', l);
  }
  function setPowers(on) {
    powersOn = on;
    store.set('powers', on);
    setSeg('powers', on ? 'on' : 'off');
  }

  $('solo').addEventListener('click', () => { initAudio(); startMatch('solo'); });
  $('duo').addEventListener('click', () => { initAudio(); startMatch('duo'); });
  $('resume').addEventListener('click', resume);
  $('quit').addEventListener('click', goMenu);
  $('again').addEventListener('click', () => startMatch(mode));
  $('toMenu').addEventListener('click', goMenu);
  $('mute').addEventListener('click', () => setMuted(!muted));
  $('pauseBtn').addEventListener('click', pause);
  $('helpBtn').addEventListener('click', openHelp);
  $('helpClose').addEventListener('click', closeHelp);
  document.querySelectorAll('[data-level]').forEach((b) => b.addEventListener('click', () => setLevel(b.dataset.level)));
  document.querySelectorAll('[data-powers]').forEach((b) => b.addEventListener('click', () => setPowers(b.dataset.powers === 'on')));

  // A and D move the bottom paddle, the arrow keys the top one (or the bottom one in solo).
  const KEYMAP = {
    KeyA: [p1, 'left'], KeyD: [p1, 'right'],
    ArrowLeft: [p2, 'left'], ArrowRight: [p2, 'right'],
  };

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (!$('help').hidden) closeHelp();
      else if (paused) resume(); else pause();
      return;
    }
    if (e.code === 'KeyM') { setMuted(!muted); return; }
    if (mode !== 'demo' && !paused && !e.repeat) {
      // forward = smash: W for the bottom paddle, the arrows for the top one
      // (in solo, Up also smashes for you)
      let sp = null;
      if (e.code === 'KeyW') sp = p1;
      else if (e.code === 'ArrowUp') sp = mode === 'solo' ? p1 : p2;
      else if (e.code === 'ArrowDown' && mode === 'duo') sp = p2;
      if (sp && !sp.ai) { e.preventDefault(); trySmash(sp); return; }
    }
    const m = KEYMAP[e.code];
    if (m && mode !== 'demo' && !paused) {
      e.preventDefault();
      m[0][m[1]] = true;
      (mode === 'solo' ? p1 : m[0]).pointerX = null;
    }
  });
  window.addEventListener('keyup', (e) => {
    const m = KEYMAP[e.code];
    if (m) m[0][m[1]] = false;
  });

  function toField(clientX, clientY) {
    return { x: (clientX * dpr - offX) / scale, y: (clientY * dpr - offY) / scale };
  }
  function pointerPaddle(fy) {
    if (mode === 'solo') return p1;
    if (mode === 'duo') return fy > H / 2 ? p1 : p2;
    return null;
  }
  const touchMap = new Map();
  canvas.addEventListener('pointerdown', (e) => {
    initAudio();
    const f = toField(e.clientX, e.clientY);
    const p = pointerPaddle(f.y);
    if (!p || paused) return;
    touchMap.set(e.pointerId, p);
    p.pointerX = f.x;
    trySmash(p); // click or tap = smash
  });
  canvas.addEventListener('pointermove', (e) => {
    if (paused) return;
    const f = toField(e.clientX, e.clientY);
    let p = touchMap.get(e.pointerId);
    if (!p && e.pointerType === 'mouse') p = pointerPaddle(f.y);
    if (p) p.pointerX = f.x;
  });
  const endPointer = (e) => {
    const p = touchMap.get(e.pointerId);
    if (p && e.pointerType !== 'mouse') { p.pointerX = null; p.vx = 0; }
    touchMap.delete(e.pointerId);
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  // Show the mouse while it moves, hide it after 3 seconds of stillness.
  let cursorTimer = 0;
  window.addEventListener('mousemove', () => {
    document.body.classList.remove('idle');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => document.body.classList.add('idle'), 3000);
  }, { passive: true });

  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('blur', pause);
  window.addEventListener('resize', resize);

  // Test hook, only with ?debug in the URL.
  if (/[?&]debug\b/.test(location.search)) {
    window.__pong = {
      balls, ball, p1, p2, power, STEP, PAD_LEN, PAD_TH, BALL_R, W, H, MAX_SPEED, faceY,
      get state() { return state; },
      get score() { return score; },
      get rally() { return rally; },
      step(n) { for (let i = 0; i < n; i++) update(STEP); },
      start: startMatch,
      setState(v) { state = v; },
      setPowers, trySmash, PAD_LEN_START: PAD_LEN * 2,
      renderOnce: () => render(1 / 60),
      get rallyTime() { return rallyTime; },
    };
  }

  // ---------- boot ----------
  setLevel(AI_LEVELS[level] && level !== 'demo' ? level : 'normal');
  setPowers(powersOn);
  setMuted(muted);
  renderBest();
  resize();
  startMatch('demo');
  requestAnimationFrame(frame);
})();
