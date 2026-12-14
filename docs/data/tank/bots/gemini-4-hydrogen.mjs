const W = 960, H = 640, CELL = 80, COLS = 12, ROWS = 8;
const FWD_SPD = 150, REV_SPD = 100, TURN_RATE = 3.6, BUL_SPD = 320;
const TANK_PAD = 18, BUL_PAD = 7.5, STEPS = 10, DT = 0.06, HORIZON = STEPS * DT;

const bfsDist = new Int16Array(96);
const bfsQueue = new Int8Array(96);
const openDir = new Uint8Array(96);
const cellWalls = Array.from({ length: 96 }, () => []);
const bSeg = new Float64Array(64 * 7);
const ACTIONS = [
  { move: 1, turn: 0 }, { move: 1, turn: -1 }, { move: 1, turn: 1 },
  { move: 0, turn: -1 }, { move: 0, turn: 1 },
  { move: -1, turn: 0 }, { move: -1, turn: -1 }, { move: -1, turn: 1 },
  { move: 0, turn: 0 }
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const normAng = (a) => {
  while (a > Math.PI) a -= 6.283185307179586;
  while (a <= -Math.PI) a += 6.283185307179586;
  return a;
};

function raycast(ox, oy, dx, dy, maxDist, pad, hWalls, vWalls) {
  let bestT = maxDist, nx = 0, ny = 0, hit = false;
  if (dx > 1e-6) {
    const t = (W - pad - ox) / dx;
    if (t >= 0 && t < bestT) { bestT = t; nx = -1; ny = 0; hit = true; }
  } else if (dx < -1e-6) {
    const t = (pad - ox) / dx;
    if (t >= 0 && t < bestT) { bestT = t; nx = 1; ny = 0; hit = true; }
  }
  if (dy > 1e-6) {
    const t = (H - pad - oy) / dy;
    if (t >= 0 && t < bestT) { bestT = t; nx = 0; ny = -1; hit = true; }
  } else if (dy < -1e-6) {
    const t = (pad - oy) / dy;
    if (t >= 0 && t < bestT) { bestT = t; nx = 0; ny = 1; hit = true; }
  }
  if (Math.abs(dy) > 1e-6) {
    for (let i = 0; i < hWalls.length; i++) {
      const w = hWalls[i], y = w[2];
      const t = ((dy > 0 ? y - pad : y + pad) - oy) / dy;
      if (t >= 0 && t < bestT) {
        const hx = ox + t * dx;
        if (hx >= w[0] - pad && hx <= w[1] + pad) {
          bestT = t; nx = 0; ny = dy > 0 ? -1 : 1; hit = true;
        }
      }
    }
  }
  if (Math.abs(dx) > 1e-6) {
    for (let i = 0; i < vWalls.length; i++) {
      const w = vWalls[i], x = w[0];
      const t = ((dx > 0 ? x - pad : x + pad) - ox) / dx;
      if (t >= 0 && t < bestT) {
        const hy = oy + t * dy;
        if (hy >= w[1] - pad && hy <= w[2] + pad) {
          bestT = t; nx = dx > 0 ? -1 : 1; ny = 0; hit = true;
        }
      }
    }
  }
  return { x: ox + bestT * dx, y: oy + bestT * dy, dist: bestT, nx, ny, hit };
}

function buildWorld(walls) {
  const hWalls = [], vWalls = [];
  for (let i = 0; i < 96; i++) { cellWalls[i].length = 0; openDir[i] = 15; }
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.intact === false) continue;
    const minX = Math.min(w.x1, w.x2), maxX = Math.max(w.x1, w.x2);
    const minY = Math.min(w.y1, w.y2), maxY = Math.max(w.y1, w.y2);
    const c0 = clamp(Math.floor((minX - 22) / CELL), 0, COLS - 1);
    const c1 = clamp(Math.floor((maxX + 22) / CELL), 0, COLS - 1);
    const r0 = clamp(Math.floor((minY - 22) / CELL), 0, ROWS - 1);
    const r1 = clamp(Math.floor((maxY + 22) / CELL), 0, ROWS - 1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) cellWalls[r * COLS + c].push(w);
    }
    if (Math.abs(w.y1 - w.y2) < 1) {
      hWalls.push([minX, maxX, w.y1]);
      const row = Math.round(w.y1 / CELL);
      if (row > 0 && row < ROWS && Math.abs(w.y1 - row * CELL) < 6) {
        const cs = clamp(Math.floor((minX + 12) / CELL), 0, COLS - 1);
        const ce = clamp(Math.floor((maxX - 12) / CELL), 0, COLS - 1);
        for (let c = cs; c <= ce; c++) {
          openDir[(row - 1) * COLS + c] &= ~2;
          openDir[row * COLS + c] &= ~8;
        }
      }
    } else if (Math.abs(w.x1 - w.x2) < 1) {
      vWalls.push([w.x1, minY, maxY]);
      const col = Math.round(w.x1 / CELL);
      if (col > 0 && col < COLS && Math.abs(w.x1 - col * CELL) < 6) {
        const rs = clamp(Math.floor((minY + 12) / CELL), 0, ROWS - 1);
        const re = clamp(Math.floor((maxY - 12) / CELL), 0, ROWS - 1);
        for (let r = rs; r <= re; r++) {
          openDir[r * COLS + (col - 1)] &= ~1;
          openDir[r * COLS + col] &= ~4;
        }
      }
    }
  }
  for (let r = 0; r < ROWS; r++) { openDir[r * COLS] &= ~4; openDir[r * COLS + COLS - 1] &= ~1; }
  for (let c = 0; c < COLS; c++) { openDir[c] &= ~8; openDir[(ROWS - 1) * COLS + c] &= ~2; }
  return { hWalls, vWalls };
}

function runBFS(tx, ty) {
  bfsDist.fill(999);
  const start = clamp(Math.floor(ty / CELL), 0, ROWS - 1) * COLS + clamp(Math.floor(tx / CELL), 0, COLS - 1);
  bfsDist[start] = 0;
  let head = 0, tail = 0;
  bfsQueue[tail++] = start;
  while (head < tail) {
    const idx = bfsQueue[head++], d = bfsDist[idx] + 1, mask = openDir[idx];
    if ((mask & 1) && bfsDist[idx + 1] > d) { bfsDist[idx + 1] = d; bfsQueue[tail++] = idx + 1; }
    if ((mask & 2) && bfsDist[idx + COLS] > d) { bfsDist[idx + COLS] = d; bfsQueue[tail++] = idx + COLS; }
    if ((mask & 4) && bfsDist[idx - 1] > d) { bfsDist[idx - 1] = d; bfsQueue[tail++] = idx - 1; }
    if ((mask & 8) && bfsDist[idx - COLS] > d) { bfsDist[idx - COLS] = d; bfsQueue[tail++] = idx - COLS; }
  }
}

function resolveTankWalls(x, y) {
  let px = clamp(x, TANK_PAD, W - TANK_PAD), py = clamp(y, TANK_PAD, H - TANK_PAD);
  const idx = clamp(Math.floor(py / CELL), 0, ROWS - 1) * COLS + clamp(Math.floor(px / CELL), 0, COLS - 1);
  const list = cellWalls[idx];
  let hit = false;
  for (let i = 0; i < list.length; i++) {
    const w = list[i], vx = w.x2 - w.x1, vy = w.y2 - w.y1, l2 = vx * vx + vy * vy;
    const u = l2 > 0 ? clamp(((px - w.x1) * vx + (py - w.y1) * vy) / l2, 0, 1) : 0;
    const dx = px - (w.x1 + u * vx), dy = py - (w.y1 + u * vy), d2 = dx * dx + dy * dy;
    if (d2 < TANK_PAD * TANK_PAD) {
      hit = true;
      if (d2 > 1e-6) {
        const d = Math.sqrt(d2), push = TANK_PAD - d;
        px += (dx / d) * push; py += (dy / d) * push;
      } else { px += 2; }
    }
  }
  return { x: clamp(px, TANK_PAD, W - TANK_PAD), y: clamp(py, TANK_PAD, H - TANK_PAD), hit };
}

function predictBullets(bullets, meId, hWalls, vWalls) {
  let count = 0;
  for (let i = 0; i < bullets.length && count < 60; i++) {
    const b = bullets[i];
    const spd = b.speed || (b.vx !== undefined ? Math.hypot(b.vx, b.vy) : BUL_SPD);
    if (spd < 1) continue;
    let vx = b.vx !== undefined ? b.vx : Math.cos(b.angle || 0) * spd;
    let vy = b.vy !== undefined ? b.vy : Math.sin(b.angle || 0) * spd;
    let ox = b.x, oy = b.y, t0 = 0;
    const isSelf = meId !== undefined && b.ownerId === meId && (b.age || 0) < 0.2;
    for (let bounce = 0; bounce < 3 && t0 < HORIZON && count < 60; bounce++) {
      const dx = vx / spd, dy = vy / spd;
      const r = raycast(ox, oy, dx, dy, (HORIZON - t0) * spd, BUL_PAD, hWalls, vWalls);
      const dt = r.dist / spd, t1 = t0 + dt;
      const base = count * 7;
      bSeg[base] = ox; bSeg[base + 1] = oy; bSeg[base + 2] = vx; bSeg[base + 3] = vy;
      bSeg[base + 4] = t0; bSeg[base + 5] = t1; bSeg[base + 6] = isSelf && bounce === 0 ? 0.14 : 0;
      count++;
      if (!r.hit) break;
      ox = r.x + r.nx * 0.5; oy = r.y + r.ny * 0.5;
      if (r.nx !== 0) vx = -vx;
      if (r.ny !== 0) vy = -vy;
      t0 = t1;
    }
  }
  return count;
}

function shouldFire(me, enemy, hWalls, vWalls) {
  if (me.ammo !== undefined && me.ammo <= 0) return false;
  if (me.reloadTimer !== undefined && me.reloadTimer > 0) return false;
  let ox = me.x + Math.cos(me.angle) * 20, oy = me.y + Math.sin(me.angle) * 20;
  let dx = Math.cos(me.angle), dy = Math.sin(me.angle);
  const evx = enemy.vx || 0, evy = enemy.vy || 0;
  let totalDist = 0;
  for (let b = 0; b < 3; b++) {
    const r = raycast(ox, oy, dx, dy, 650 - totalDist, BUL_PAD, hWalls, vWalls);
    const tFlight = (totalDist + r.dist * 0.5) / BUL_SPD;
    const tx = enemy.x + evx * clamp(tFlight, 0, 0.5), ty = enemy.y + evy * clamp(tFlight, 0, 0.5);
    const proj = clamp((tx - ox) * dx + (ty - oy) * dy, 0, r.dist);
    const dEnemy = Math.hypot(ox + dx * proj - tx, oy + dy * proj - ty);
    if (dEnemy < 16) {
      if (b === 0) return true;
      const pMe = clamp((me.x - ox) * dx + (me.y - oy) * dy, 0, proj);
      if (Math.hypot(ox + dx * pMe - me.x, oy + dy * pMe - me.y) > 22) return true;
    }
    if (!r.hit) break;
    totalDist += r.dist;
    ox = r.x + r.nx * 0.5; oy = r.y + r.ny * 0.5;
    if (r.nx !== 0) dx = -dx;
    if (r.ny !== 0) dy = -dy;
  }
  return false;
}

function decide(state) {
  const me = state.me || state.self;
  const enemy = state.enemy || (state.enemies && state.enemies[0]);
  if (!me || !enemy) return { move: 0, turn: 0, fire: false };
  const { hWalls, vWalls } = buildWorld(state.walls || []);
  runBFS(enemy.x, enemy.y);
  const segCount = predictBullets(state.bullets || [], me.id, hWalls, vWalls);

  const meCell = clamp(Math.floor(me.y / CELL), 0, ROWS - 1) * COLS + clamp(Math.floor(me.x / CELL), 0, COLS - 1);
  let aimX = enemy.x, aimY = enemy.y;
  if (bfsDist[meCell] > 0 && bfsDist[meCell] < 999) {
    const mc = meCell % COLS, mr = (meCell / COLS) | 0, m = openDir[meCell];
    let bestD = bfsDist[meCell], bc = mc, br = mr;
    if ((m & 1) && bfsDist[meCell + 1] < bestD) { bestD = bfsDist[meCell + 1]; bc = mc + 1; br = mr; }
    if ((m & 2) && bfsDist[meCell + COLS] < bestD) { bestD = bfsDist[meCell + COLS]; bc = mc; br = mr + 1; }
    if ((m & 4) && bfsDist[meCell - 1] < bestD) { bestD = bfsDist[meCell - 1]; bc = mc - 1; br = mr; }
    if ((m & 8) && bfsDist[meCell - COLS] < bestD) { bestD = bfsDist[meCell - COLS]; bc = mc; br = mr - 1; }
    aimX = bc * CELL + CELL * 0.5; aimY = br * CELL + CELL * 0.5;
  }

  let bestScore = -1e9, bestAct = ACTIONS[0];
  for (let a = 0; a < ACTIONS.length; a++) {
    const act = ACTIONS[a];
    let x = me.x, y = me.y, ang = me.angle, score = 0, minBulD = 999;
    const spd = act.move > 0 ? FWD_SPD : act.move < 0 ? -REV_SPD : 0;
    for (let s = 1; s <= STEPS; s++) {
      ang = normAng(ang + act.turn * TURN_RATE * DT);
      const res = resolveTankWalls(x + Math.cos(ang) * spd * DT, y + Math.sin(ang) * spd * DT);
      x = res.x; y = res.y;
      if (res.hit) score -= 18;
      const t = s * DT;
      for (let k = 0; k < segCount; k++) {
        const b = k * 7;
        if (t < bSeg[b + 4] || t > bSeg[b + 5] || t < bSeg[b + 6]) continue;
        const dt = t - bSeg[b + 4];
        const d = Math.hypot(x - (bSeg[b] + bSeg[b + 2] * dt), y - (bSeg[b + 1] + bSeg[b + 3] * dt));
        if (d < minBulD) minBulD = d;
      }
    }
    if (minBulD < 21) score -= 50000 - minBulD * 500;
    else if (minBulD < 45) score -= (45 - minBulD) * 40;
    const cell = clamp(Math.floor(y / CELL), 0, ROWS - 1) * COLS + clamp(Math.floor(x / CELL), 0, COLS - 1);
    const dEnemy = Math.hypot(enemy.x - x, enemy.y - y);
    score -= bfsDist[cell] * 140 + Math.hypot(aimX - x, aimY - y) * 0.6;
    if (dEnemy < 130) score -= (130 - dEnemy) * 1.5;
    const angErr = Math.abs(normAng(Math.atan2(enemy.y - y, enemy.x - x) - ang));
    if (bfsDist[cell] <= 2) score -= angErr * 28;
    if (act.move > 0) score += 6;
    if (score > bestScore) { bestScore = score; bestAct = act; }
  }

  return { move: bestAct.move, turn: bestAct.turn, fire: shouldFire(me, enemy, hWalls, vWalls) };
}
