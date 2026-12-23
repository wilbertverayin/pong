(() => {
  'use strict';

  // Field is simulated in fixed logical units and scaled to the screen.
  const W = 1600;
  const H = 900;
  const PAD_W = 18;
  const PAD_H = 150;
  const PAD_MARGIN = 64;
  const BALL_R = 12;
  const SERVE_SPEED = 760;
  const MAX_SPEED = 2200;
  const SPEED_UP = 1.055;
  const MAX_ANGLE = 0.95; // radians, about 55 degrees
  const KEY_SPEED = 1150;
  const WIN_SCORE = 11; // classic arcade Pong plays to 11
  const STEP = 1 / 120; // physics tick
  const MAX_MOVE = 6; // max ball travel per collision substep

  const COLORS = ['#3ee6ff', '#ff5c8a', '#eef2ff', '#ffd166'];
  const C_P1 = 0;
  const C_P2 = 1;
  const C_WHITE = 2;
  const C_GOLD = 3;

  const AI_LEVELS = {
    // speed: max paddle speed. react: seconds between looks at the ball.
    // vision: how far away (share of court width) it starts reading the ball.
    // err: aim error in px at serve speed; panic: extra error at top speed.
    easy: { speed: 520, react: 0.22, vision: 0.5, err: 60, panic: 2.2, aim: 0.1 },
    normal: { speed: 760, react: 0.14, vision: 0.62, err: 42, panic: 1.8, aim: 0.25 },
    hard: { speed: 1050, react: 0.08, vision: 0.8, err: 26, panic: 1.5, aim: 0.38 },
    demo: { speed: 820, react: 0.12, vision: 0.65, err: 40, panic: 1.7, aim: 0.3 },
  };

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const canvas = $('game');
  const ctx = canvas.getContext('2d', { alpha: false });

  // ---------- storage ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pong.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pong.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // ---------- state ----------
  const p1 = makePaddle(PAD_MARGIN);
  const p2 = makePaddle(W - PAD_MARGIN - PAD_W);
  const ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, speed: SERVE_SPEED, spin: 0, owner: C_WHITE };

  let mode = 'demo'; // demo | solo | duo
  let state = 'serve'; // serve | play | point | over
  let paused = false;
  let level = store.get('level', 'normal');
  let score = [0, 0];
  let scorePop = [0, 0];
  let serveTimer = 1;
  let serveDir = Math.random() < 0.5 ? -1 : 1;
  let pointTimer = 0;
  let rally = 0;
  let longestRally = 0;
  let bestRally = store.get('bestRally', 0);
  let timeScale = 1;
  let shake = 0;
  let flash = 0;
  let flashColor = C_WHITE;
  let time = 0;

  function makePaddle(x) {
    return { x, y: H / 2, vy: 0, flash: 0, up: false, down: false, pointerY: null, ai: null };
  }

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
    buildBackground();
  }

  function buildBackground() {
    bg.width = canvas.width;
    bg.height = canvas.height;
    const g = bg.getContext('2d');
    g.fillStyle = '#06080f';
    g.fillRect(0, 0, bg.width, bg.height);
    g.setTransform(scale, 0, 0, scale, offX, offY);

    // field
    const fieldGrad = g.createRadialGradient(W / 2, H / 2, 50, W / 2, H / 2, W * 0.7);
    fieldGrad.addColorStop(0, '#0f1426');
    fieldGrad.addColorStop(1, '#090c17');
    g.fillStyle = fieldGrad;
    roundRect(g, 0, 0, W, H, 18);
    g.fill();

    // grid
    g.strokeStyle = 'rgba(140, 160, 255, 0.045)';
    g.lineWidth = 1 / scale;
    g.beginPath();
    for (let x = 50; x < W; x += 50) { g.moveTo(x, 0); g.lineTo(x, H); }
    for (let y = 50; y < H; y += 50) { g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();

    // side tints so each half reads as a team
    const left = g.createLinearGradient(0, 0, W / 2, 0);
    left.addColorStop(0, 'rgba(62, 230, 255, 0.07)');
    left.addColorStop(1, 'rgba(62, 230, 255, 0)');
    g.fillStyle = left;
    g.fillRect(0, 0, W / 2, H);
    const right = g.createLinearGradient(W, 0, W / 2, 0);
    right.addColorStop(0, 'rgba(255, 92, 138, 0.07)');
    right.addColorStop(1, 'rgba(255, 92, 138, 0)');
    g.fillStyle = right;
    g.fillRect(W / 2, 0, W / 2, H);

    // center line and circle
    g.strokeStyle = 'rgba(238, 242, 255, 0.16)';
    g.lineWidth = 4;
    g.setLineDash([18, 18]);
    g.beginPath();
    g.moveTo(W / 2, 12);
    g.lineTo(W / 2, H - 12);
    g.stroke();
    g.setLineDash([]);
    g.lineWidth = 2;
    g.beginPath();
    g.arc(W / 2, H / 2, 110, 0, Math.PI * 2);
    g.stroke();

    // border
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

  // Radial glow sprites, one per color, drawn with drawImage instead of shadowBlur (much cheaper).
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

  function emit(x, y, n, color, speed, dirX = 0, spread = Math.PI) {
    const base = dirX < 0 ? Math.PI : 0;
    for (let i = 0; i < n; i++) {
      const k = pHead;
      pHead = (pHead + 1) % MAXP;
      const a = dirX === 0 ? Math.random() * Math.PI * 2 : base + (Math.random() - 0.5) * spread;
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

  // ---------- ball trail (ring buffer) ----------
  const TRAIL = 22;
  const tx = new Float32Array(TRAIL);
  const ty = new Float32Array(TRAIL);
  let tHead = 0;
  let tCount = 0;
  let trailAcc = 0;

  function pushTrail() {
    tx[tHead] = ball.x;
    ty[tHead] = ball.y;
    tHead = (tHead + 1) % TRAIL;
    if (tCount < TRAIL) tCount++;
  }
  function clearTrail() { tCount = 0; }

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
    p1.y = p2.y = H / 2;
    p1.vy = p2.vy = 0;
    p1.ai = mode === 'demo' ? AI_LEVELS.demo : null;
    p2.ai = mode === 'duo' ? null : AI_LEVELS[mode === 'solo' ? level : 'demo'];
    resetAI(p1);
    resetAI(p2);
    serveDir = Math.random() < 0.5 ? -1 : 1;
    newServe(mode === 'demo' ? 0.6 : 1.1);
    paused = false;
    showOnly(mode === 'demo' ? 'menu' : null);
    $('pauseBtn').hidden = mode === 'demo';
  }

  function newServe(delay) {
    state = 'serve';
    serveTimer = delay;
    ball.x = W / 2;
    ball.y = H / 2;
    ball.vx = ball.vy = ball.spin = 0;
    ball.speed = SERVE_SPEED;
    ball.owner = C_WHITE;
    rally = 0;
    clearTrail();
  }

  function launch() {
    const a = (Math.random() - 0.5) * 0.7;
    ball.vx = Math.cos(a) * SERVE_SPEED * serveDir;
    ball.vy = Math.sin(a) * SERVE_SPEED;
    state = 'play';
    rollAIOffset(serveDir < 0 ? p1 : p2);
    sfx.serve();
  }

  function pointTo(side) {
    // side 0 = left player scored, 1 = right player scored
    score[side]++;
    scorePop[side] = 1;
    state = 'point';
    pointTimer = 0.9;
    serveDir = side === 0 ? 1 : -1; // serve toward the player who lost the point
    longestRally = Math.max(longestRally, rally);
    if (mode !== 'demo' && rally > bestRally) {
      bestRally = rally;
      store.set('bestRally', bestRally);
    }
    const color = side === 0 ? C_P1 : C_P2;
    const gx = side === 0 ? W : 0;
    emit(gx, ball.y, 90, color, 1100, side === 0 ? -1 : 1, 2.2);
    emit(gx, ball.y, 30, C_WHITE, 700, side === 0 ? -1 : 1, 2.6);
    addShake(22);
    flash = 1;
    flashColor = color;
    timeScale = 0.25;
    sfx.score(mode === 'duo' || side === 0);
  }

  function addShake(a) { if (!reduceMotion) shake = Math.min(30, shake + a); }

  // ---------- AI ----------
  function resetAI(p) {
    if (!p.ai) return;
    p.aiTimer = 0;
    p.aiTarget = H / 2;
    p.aiOffset = 0;
  }

  function predictY(x) {
    const t = (x - ball.x) / ball.vx;
    if (t < 0) return H / 2;
    const minY = BALL_R;
    const span = H - 2 * BALL_R;
    let y = ball.y + ball.vy * t - minY;
    y = ((y % (2 * span)) + 2 * span) % (2 * span);
    return minY + (y > span ? 2 * span - y : y);
  }

  function updateAI(p, side, dt) {
    const ai = p.ai;
    p.aiTimer -= dt;
    if (p.aiTimer <= 0) {
      p.aiTimer = ai.react;
      const coming = state === 'play' && (side < 0 ? ball.vx < 0 : ball.vx > 0);
      const dist = Math.abs(ball.x - (p.x + PAD_W / 2));
      if (coming && dist < ai.vision * W) {
        const faceX = side < 0 ? p.x + PAD_W + BALL_R : p.x - BALL_R;
        p.aiTarget = predictY(faceX) + p.aiOffset;
      } else {
        p.aiTarget = H / 2 + (ball.y - H / 2) * 0.3;
      }
    }
    const dy = p.aiTarget - p.y;
    const want = Math.max(-ai.speed, Math.min(ai.speed, dy * 9));
    p.vy += (want - p.vy) * Math.min(1, dt * 14);
  }

  function rollAIOffset(p) {
    if (!p.ai) return;
    const ai = p.ai;
    // aim with the paddle edge sometimes, plus a human-like error
    const aim = (Math.random() < 0.5 ? -1 : 1) * Math.random() * PAD_H * ai.aim;
    // faster balls are harder to read, so the error grows with ball speed
    const pace = Math.max(0, (ball.speed - SERVE_SPEED) / (MAX_SPEED - SERVE_SPEED));
    const err = ai.err * (1 + pace * ai.panic);
    p.aiOffset = aim + (Math.random() - 0.5) * 2 * err;
  }

  // ---------- physics ----------
  function updatePaddle(p, side, dt, otherKeys) {
    if (p.ai) {
      updateAI(p, side, dt);
    } else if (p.pointerY !== null) {
      const want = Math.max(-2600, Math.min(2600, (p.pointerY - p.y) * 22));
      p.vy = want;
    } else {
      let dir = (p.down ? 1 : 0) - (p.up ? 1 : 0);
      if (otherKeys) dir += (otherKeys.down ? 1 : 0) - (otherKeys.up ? 1 : 0);
      dir = Math.max(-1, Math.min(1, dir));
      p.vy += (dir * KEY_SPEED - p.vy) * Math.min(1, dt * 16);
    }
    p.y += p.vy * dt;
    const half = PAD_H / 2;
    if (p.y < half) { p.y = half; p.vy = 0; }
    if (p.y > H - half) { p.y = H - half; p.vy = 0; }
    p.flash = Math.max(0, p.flash - dt * 4);
  }

  function hitPaddle(p, side) {
    const rel = Math.max(-1, Math.min(1, (ball.y - p.y) / (PAD_H / 2 + BALL_R)));
    const angle = rel * MAX_ANGLE;
    ball.speed = Math.min(MAX_SPEED, ball.speed * SPEED_UP + 12);
    const dir = side < 0 ? 1 : -1;
    ball.vx = Math.cos(angle) * ball.speed * dir;
    ball.vy = Math.sin(angle) * ball.speed;
    ball.spin = Math.max(-1600, Math.min(1600, p.vy * 1.1));
    ball.x = side < 0 ? p.x + PAD_W + BALL_R : p.x - BALL_R;
    ball.owner = side < 0 ? C_P1 : C_P2;
    rally++;
    p.flash = 1;
    const power = ball.speed / MAX_SPEED;
    emit(ball.x, ball.y, 14 + Math.round(power * 20), ball.owner, 500 + power * 700, dir, 1.6);
    if (Math.abs(rel) > 0.75) emit(ball.x, ball.y, 10, C_GOLD, 900, dir, 0.8);
    addShake(3 + power * 9);
    sfx.paddle();
    // the paddle that must answer re-rolls its aim
    rollAIOffset(side < 0 ? p2 : p1);
  }

  function moveBall(dt) {
    ball.vy += ball.spin * dt;
    ball.spin *= Math.exp(-2 * dt);
    // keep total speed constant so curve changes direction, not pace
    const v = Math.hypot(ball.vx, ball.vy) || 1;
    const k = ball.speed / v;
    ball.vx *= k;
    ball.vy *= k;
    // keep the ball from going near-vertical after heavy curve
    const minVx = ball.speed * 0.45;
    if (Math.abs(ball.vx) < minVx) {
      ball.vx = Math.sign(ball.vx || 1) * minVx;
      ball.vy = Math.sign(ball.vy || 1) * Math.sqrt(ball.speed * ball.speed - minVx * minVx);
    }

    const travel = ball.speed * dt;
    const steps = Math.max(1, Math.ceil(travel / MAX_MOVE));
    const sdt = dt / steps;
    for (let i = 0; i < steps; i++) {
      const prevX = ball.x;
      const prevY = ball.y;
      ball.x += ball.vx * sdt;
      ball.y += ball.vy * sdt;

      if (ball.y < BALL_R) { ball.y = BALL_R; wallHit(); }
      else if (ball.y > H - BALL_R) { ball.y = H - BALL_R; wallHit(); }

      if (ball.vx < 0) sweepPaddle(p1, -1, prevX, prevY);
      else if (ball.vx > 0) sweepPaddle(p2, 1, prevX, prevY);

      if (ball.x < -BALL_R * 2) { pointTo(1); return; }
      if (ball.x > W + BALL_R * 2) { pointTo(0); return; }
    }
  }

  // Swept test: a hit only counts when the ball crosses the paddle's front face
  // (expanded by the ball radius) this substep. Once the ball is past the face
  // it is a miss, so a paddle sliding into it from the side cannot save it.
  function sweepPaddle(p, side, prevX, prevY) {
    const face = side < 0 ? p.x + PAD_W + BALL_R : p.x - BALL_R;
    const crossed = side < 0 ? prevX >= face && ball.x < face : prevX <= face && ball.x > face;
    if (!crossed) return;
    const t = (prevX - face) / (prevX - ball.x);
    const yc = prevY + (ball.y - prevY) * t;
    // the rounded corners catch a little of the ball, not its full radius
    if (Math.abs(yc - p.y) > PAD_H / 2 + BALL_R * 0.75) return;
    ball.y = Math.max(BALL_R, Math.min(H - BALL_R, yc));
    hitPaddle(p, side);
  }

  function wallHit() {
    ball.vy = -ball.vy;
    ball.spin *= -0.5;
    emit(ball.x, ball.y, 8, ball.owner, 380);
    addShake(2);
    sfx.wall();
  }

  function update(dt) {
    time += dt;
    updatePaddle(p1, -1, dt, mode === 'solo' ? p2 : null);
    updatePaddle(p2, 1, dt, null);

    if (state === 'serve') {
      serveTimer -= dt;
      if (serveTimer <= 0) launch();
    } else if (state === 'play') {
      moveBall(dt);
      trailAcc += dt;
      if (trailAcc >= 1 / 90) { trailAcc = 0; pushTrail(); }
    } else if (state === 'point') {
      pointTimer -= dt;
      if (pointTimer <= 0) {
        if (score[0] >= WIN_SCORE || score[1] >= WIN_SCORE) {
          if (mode === 'demo') { startMatch('demo'); showOnly('menu'); }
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
    const leftWon = score[0] > score[1];
    let title;
    if (mode === 'solo') title = leftWon ? 'You win' : 'CPU wins';
    else title = leftWon ? 'Cyan wins' : 'Rose wins';
    $('winner').textContent = title;
    $('winner').style.color = leftWon ? COLORS[C_P1] : COLORS[C_P2];
    $('final').textContent = `${score[0]} : ${score[1]}`;
    $('overStats').textContent = `Longest rally ${longestRally}. Best ever ${bestRally}.`;
    showOnly('over');
    if (mode === 'duo' || leftWon) sfx.win();
    $('again').focus();
  }

  // ---------- rendering ----------
  const SCORE_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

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

    // goal flash
    if (flash > 0.01) {
      ctx.globalAlpha = flash * 0.18;
      ctx.fillStyle = COLORS[flashColor];
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      flash *= Math.exp(-5 * realDt);
    }

    drawScores(realDt);

    ctx.globalCompositeOperation = 'lighter';

    // trail
    const trailGlow = GLOW[ball.owner];
    for (let i = 0; i < tCount; i++) {
      const idx = (tHead - 1 - i + TRAIL) % TRAIL;
      const f = 1 - i / TRAIL;
      const s = BALL_R * (2.2 + f * 2.4);
      ctx.globalAlpha = f * f * 0.55;
      ctx.drawImage(trailGlow, tx[idx] - s, ty[idx] - s, s * 2, s * 2);
    }

    // particles, batched by color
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

    drawPaddle(p1, C_P1);
    drawPaddle(p2, C_P2);
    drawBall();

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  function drawPaddle(p, c) {
    const top = p.y - PAD_H / 2;
    const gw = PAD_W + 90 + p.flash * 60;
    const gh = PAD_H + 120 + p.flash * 60;
    ctx.globalAlpha = 0.55 + p.flash * 0.45;
    ctx.drawImage(GLOW[c], p.x + PAD_W / 2 - gw / 2, p.y - gh / 2, gw, gh);
    ctx.globalAlpha = 1;
    ctx.fillStyle = COLORS[c];
    roundRect(ctx, p.x, top, PAD_W, PAD_H, 7);
    ctx.fill();
    if (p.flash > 0.02) {
      ctx.globalAlpha = p.flash;
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  function drawBall() {
    let r = BALL_R;
    let alpha = 1;
    if (state === 'serve') {
      // pulse while waiting to serve
      const pulse = 0.5 + 0.5 * Math.sin(time * 14);
      r = BALL_R * (0.85 + pulse * 0.25);
      alpha = 0.6 + pulse * 0.4;
    } else if (state === 'point') {
      return;
    }
    const power = (ball.speed - SERVE_SPEED) / (MAX_SPEED - SERVE_SPEED);
    const g = r * (4 + power * 3);
    ctx.globalAlpha = alpha * (0.7 + power * 0.3);
    ctx.drawImage(GLOW[ball.owner], ball.x - g, ball.y - g, g * 2, g * 2);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawScores(realDt) {
    if (mode === 'demo') return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < 2; i++) {
      const pop = scorePop[i];
      scorePop[i] = Math.max(0, pop - realDt * 2.5);
      const size = Math.round(120 * (1 + pop * 0.35));
      ctx.font = `700 ${size}px ${SCORE_FONT}`;
      ctx.fillStyle = COLORS[i === 0 ? C_P1 : C_P2];
      ctx.globalAlpha = 0.22 + pop * 0.6;
      ctx.fillText(String(score[i]), W / 2 + (i === 0 ? -170 : 170), 50 - (size - 120) / 2);
    }
    if (rally >= 3 && state !== 'serve') {
      ctx.globalAlpha = Math.min(0.85, 0.3 + rally * 0.03);
      ctx.fillStyle = rally >= 15 ? COLORS[C_GOLD] : COLORS[C_WHITE];
      ctx.font = `600 30px ${SCORE_FONT}`;
      ctx.fillText(`Rally ${rally}`, W / 2, H - 70);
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
  const overlays = ['menu', 'paused', 'over'];
  function showOnly(id) {
    for (const o of overlays) $(o).hidden = o !== id;
    canvas.style.cursor = id ? 'default' : 'none';
  }

  function pause() {
    if (mode === 'demo' || paused || state === 'over') return;
    paused = true;
    p1.up = p1.down = p2.up = p2.down = false;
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
    showOnly('menu');
    renderBest();
    $('solo').focus();
  }
  function renderBest() {
    $('bestRally').textContent = bestRally > 0 ? `Best rally: ${bestRally}` : '';
  }
  function setLevel(l) {
    level = l;
    store.set('level', l);
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.level === l)));
  }

  $('solo').addEventListener('click', () => { initAudio(); startMatch('solo'); });
  $('duo').addEventListener('click', () => { initAudio(); startMatch('duo'); });
  $('resume').addEventListener('click', resume);
  $('quit').addEventListener('click', goMenu);
  $('again').addEventListener('click', () => startMatch(mode));
  $('toMenu').addEventListener('click', goMenu);
  $('mute').addEventListener('click', () => setMuted(!muted));
  $('pauseBtn').addEventListener('click', pause);
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setLevel(b.dataset.level)));

  const KEYMAP = {
    KeyW: [p1, 'up'], KeyS: [p1, 'down'],
    ArrowUp: [p2, 'up'], ArrowDown: [p2, 'down'],
  };

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (paused) resume(); else pause();
      return;
    }
    if (e.code === 'KeyM') { setMuted(!muted); return; }
    const m = KEYMAP[e.code];
    if (m && mode !== 'demo' && !paused) {
      e.preventDefault();
      m[0][m[1]] = true;
      // in solo, arrows steer the player's paddle too
      const target = mode === 'solo' ? p1 : m[0];
      target.pointerY = null;
    }
  });
  window.addEventListener('keyup', (e) => {
    const m = KEYMAP[e.code];
    if (m) m[0][m[1]] = false;
  });

  function toField(clientX, clientY) {
    return {
      x: (clientX * dpr - offX) / scale,
      y: (clientY * dpr - offY) / scale,
    };
  }
  function pointerPaddle(fx) {
    if (mode === 'solo') return p1;
    if (mode === 'duo') return fx < W / 2 ? p1 : p2;
    return null;
  }
  const touchMap = new Map();
  canvas.addEventListener('pointerdown', (e) => {
    initAudio();
    const f = toField(e.clientX, e.clientY);
    const p = pointerPaddle(f.x);
    if (!p || paused) return;
    touchMap.set(e.pointerId, p);
    p.pointerY = f.y;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (paused) return;
    const f = toField(e.clientX, e.clientY);
    let p = touchMap.get(e.pointerId);
    if (!p && e.pointerType === 'mouse') p = pointerPaddle(f.x);
    if (p) p.pointerY = f.y;
  });
  const endPointer = (e) => {
    const p = touchMap.get(e.pointerId);
    if (p && e.pointerType !== 'mouse') { p.pointerY = null; p.vy = 0; }
    touchMap.delete(e.pointerId);
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('blur', pause);
  window.addEventListener('resize', resize);

  // Test hook, only with ?debug in the URL.
  if (/[?&]debug\b/.test(location.search)) {
    window.__pong = {
      ball, p1, p2, STEP, PAD_W, PAD_H, BALL_R, W, H, MAX_SPEED,
      get state() { return state; },
      get score() { return score; },
      get rally() { return rally; },
      step(n) { for (let i = 0; i < n; i++) update(STEP); },
      start: startMatch,
      setState(v) { state = v; },
    };
  }

  // ---------- boot ----------
  setLevel(AI_LEVELS[level] && level !== 'demo' ? level : 'normal');
  setMuted(muted);
  renderBest();
  resize();
  startMatch('demo');
  requestAnimationFrame(frame);
})();
