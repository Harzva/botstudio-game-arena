export function init(config) {
  // optional init, nothing needed
}

const W = 960, H = 640, R = 14, BL = 20, FS = 150, RS = 100, TR = 3.6, BS = 320;
const WALL_T = 8, CELL = 80, COLS = 12, ROWS = 8;

function dist(x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  return Math.sqrt(dx * dx + dy * dy);
}

function clamp(v, mn, mx) { return v < mn ? mn : v > mx ? mx : v; }

function pointToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return dist(px, py, x1, y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  const cx = x1 + t * dx, cy = y1 + t * dy;
  return dist(px, py, cx, cy);
}

function circleSegCollision(cx, cy, r, x1, y1, x2, y2) {
  const d = pointToSeg(cx, cy, x1, y1, x2, y2);
  return d < r;
}

function lineOfSight(ax, ay, bx, by, walls) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    if (circleSegCollision((ax + bx) / 2, (ay + by) / 2, R * 0.6, w.x1, w.y1, w.x2, w.y2)) {
      return false;
    }
  }
  return true;
}

function predictBulletHit(b, self, dt) {
  const steps = 120;
  let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
  for (let i = 0; i < steps; i++) {
    x += vx * dt;
    y += vy * dt;
    if (x < R || x > W - R || y < R || y > H - R) return null;
    if (dist(x, y, self.x, self.y) < R + 3.5) return { x, y };
  }
  return null;
}

function safeShotCheck(angle, self, walls, bullets) {
  const bx = self.x + Math.cos(angle) * (R + BL + 2);
  const by = self.y + Math.sin(angle) * (R + BL + 2);
  const dx = Math.cos(angle) * BS;
  const dy = Math.sin(angle) * BS;
  let x = bx, y = by;
  for (let i = 0; i < 60; i++) {
    x += dx * (1 / 60);
    y += dy * (1 / 60);
    if (x < R || x > W - R || y < R || y > H - R) {
      // bounce check: if it would bounce back toward self
      return false;
    }
    if (dist(x, y, self.x, self.y) < R + 3.5 + 2) return false;
  }
  return true;
}

function findBestShot(self, enemies, walls, bullets, rampage) {
  let best = null;
  const ammoOk = rampage ? true : self.ammoActive < 5;
  const cdOk = self.fireCooldownSec <= 0;
  if (!ammoOk || !cdOk) return best;

  const candidates = [];
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    if (!e.alive) continue;
    const dx = e.x - self.x, dy = e.y - self.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 700) continue;
    const baseAngle = Math.atan2(dy, dx);
    for (let off = -0.15; off <= 0.15; off += 0.05) {
      const ang = baseAngle + off;
      if (!safeShotCheck(ang, self, walls, bullets)) continue;
      if (!lineOfSight(self.x, self.y, e.x, e.y, walls)) {
        // try bank shot: reflect off a wall
        let bankOk = false;
        for (let wi = 0; wi < walls.length && !bankOk; wi++) {
          const w = walls[wi];
          if (!w.intact) continue;
          const wx = (w.x1 + w.x2) / 2, wy = (w.y1 + w.y2) / 2;
          const wdx = w.x2 - w.x1, wdy = w.y2 - w.y1;
          const wlen = Math.sqrt(wdx * wdx + wdy * wdy);
          if (wlen < 1) continue;
          const nx = -wdy / wlen, ny = wdx / wlen;
          const toWall = Math.atan2(wy - self.y, wx - self.x);
          const hitAngle = toWall + 0.1;
          const refX = wx + nx * 20, refY = wy + ny * 20;
          const afterAngle = 2 * Math.atan2(ny, nx) - hitAngle;
          const ex = e.x, ey = e.y;
          if (lineOfSight(refX, refY, ex, ey, walls) && safeShotCheck(hitAngle, self, walls, bullets)) {
            bankOk = true;
            const score = 100 / (d + 10) + (off === 0 ? 5 : 0);
            candidates.push({ ang: hitAngle, score, label: 'bank', lethal: true });
          }
        }
        if (!bankOk) continue;
      }
      const score = 100 / (d + 10) + (off === 0 ? 5 : 0);
      candidates.push({ ang: baseAngle + off, score, label: 'direct', lethal: true });
    }
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    best = candidates[0];
  }
  return best;
}

function evadeBullet(self, bullets, walls, dt) {
  let danger = null;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.ownerId === self.id) continue;
    const hit = predictBulletHit(b, self, dt);
    if (hit) {
      const d = dist(hit.x, hit.y, self.x, self.y);
      if (d < 60) {
        if (!danger || d < danger.d) danger = { b, hit, d };
      }
    }
  }
  if (!danger) return null;

  const escapeAngle = Math.atan2(self.y - danger.hit.y, self.x - danger.hit.x);
  const options = [];
  for (let mv of [-1, 0, 1]) {
    for (let tr of [-1, 0, 1]) {
      const ang = self.angle + tr * TR * 0.15;
      const nx = self.x + Math.cos(ang) * (mv === 1 ? FS : mv === -1 ? RS : 0) * 0.15;
      const ny = self.y + Math.sin(ang) * (mv === 1 ? FS : mv === -1 ? RS : 0) * 0.15;
      if (nx < R || nx > W - R || ny < R || ny > H - R) continue;
      let blocked = false;
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        if (!w.intact) continue;
        if (circleSegCollision(nx, ny, R, w.x1, w.y1, w.x2, w.y2)) { blocked = true; break; }
      }
      if (blocked) continue;
      const clear = dist(nx, ny, danger.hit.x, danger.hit.y);
      options.push({ mv, tr, ang, clear, nx, ny });
    }
  }
  if (options.length === 0) return { move: 0, turn: 0 };
  options.sort((a, b) => b.clear - a.clear);
  const best = options[0];
  return { move: best.mv, turn: best.tr };
}

function steerAwayFromWalls(self, walls) {
  const aheadX = self.x + Math.cos(self.angle) * 40;
  const aheadY = self.y + Math.sin(self.angle) * 40;
  let minDist = Infinity;
  let turnHint = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const d = pointToSeg(aheadX, aheadY, w.x1, w.y1, w.x2, w.y2);
    if (d < minDist) {
      minDist = d;
      const cx = (w.x1 + w.x2) / 2, cy = (w.y1 + w.y2) / 2;
      const rel = Math.atan2(cy - self.y, cx - self.x) - self.angle;
      turnHint = rel > 0 ? 1 : -1;
    }
  }
  if (minDist < 30) return turnHint;
  return 0;
}

function seekPickup(self, pickups, walls) {
  let best = null;
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i];
    const d = dist(self.x, self.y, p.x, p.y);
    if (d > 500) continue;
    const ang = Math.atan2(p.y - self.y, p.x - self.x);
    const diff = ang - self.angle;
    const turn = Math.abs(diff) > Math.PI ? (diff > 0 ? -1 : 1) : (diff > 0 ? 1 : -1);
    if (!best || d < best.d) {
      best = { p, d, ang, turn, move: 1 };
    }
  }
  return best;
}

export function decide(state) {
  const { self, enemies, bullets, walls, pickups, rampage, timeSec } = state;
  const dt = 1 / 60;

  // 1. Evade incoming bullets
  const evade = evadeBullet(self, bullets, walls, dt);
  if (evade) {
    return {
      move: evade.move,
      turn: evade.turn,
      shoot: false,
      telemetry: {
        mode: 'evade',
        intentLabel: 'dodge',
        horizonSec: 0.8,
        candidates: [{
          action: evade,
          label: 'evade',
          points: [[self.x, self.y], [self.x + Math.cos(self.angle) * 30, self.y + Math.sin(self.angle) * 30]],
          lethal: false,
          minClearancePx: 20,
          hitAt: null,
          chosen: true
        }]
      }
    };
  }

  // 2. Seek pickups if close and no immediate threat
  const pickup = seekPickup(self, pickups, walls);
  if (pickup && pickup.d < 200) {
    return {
      move: pickup.move,
      turn: pickup.turn,
      shoot: false,
      telemetry: {
        mode: 'pickup',
        intentLabel: 'grab',
        horizonSec: 0.8,
        candidates: [{
          action: { move: pickup.move, turn: pickup.turn, shoot: false },
          label: 'pickup',
          points: [[self.x, self.y], [pickup.p.x, pickup.p.y]],
          lethal: false,
          minClearancePx: 20,
          hitAt: null,
          chosen: true
        }]
      }
    };
  }

  // 3. Find best shot
  const shot = findBestShot(self, enemies, walls, bullets, rampage);
  const wallTurn = steerAwayFromWalls(self, walls);

  let move = 1;
  let turn = 0;
  let shoot = false;

  if (shot) {
    const targetAngle = shot.ang;
    let diff = targetAngle - self.angle;
    if (diff > Math.PI) diff -= 2 * Math.PI;
    if (diff < -Math.PI) diff += 2 * Math.PI;
    turn = diff > 0.1 ? 1 : diff < -0.1 ? -1 : 0;
    shoot = Math.abs(diff) < 0.2;
    if (shoot && shot.lethal) {
      return {
        move: 1,
        turn: 0,
        shoot: true,
        telemetry: {
          mode: 'snipe',
          intentLabel: 'shoot',
          horizonSec: 0.8,
          candidates: [{
            action: { move: 1, turn: 0, shoot: true },
            label: shot.label,
            points: [[self.x, self.y], [self.x + Math.cos(targetAngle) * 100, self.y + Math.sin(targetAngle) * 100]],
            lethal: true,
            minClearancePx: 20,
            hitAt: null,
            chosen: true
          }]
        }
      };
    }
  } else {
    turn = wallTurn;
    if (wallTurn !== 0) move = 0;
  }

  // 4. Default roam / hunt
  const mode = enemies.some(e => e.alive) ? 'hunt' : 'roam';
  return {
    move,
    turn,
    shoot,
    telemetry: {
      mode,
      intentLabel: mode === 'hunt' ? 'hunt' : 'roam',
      horizonSec: 0.8,
      candidates: [{
        action: { move, turn, shoot },
        label: mode,
        points: [[self.x, self.y], [self.x + Math.cos(self.angle) * 50, self.y + Math.sin(self.angle) * 50]],
        lethal: false,
        minClearancePx: 20,
        hitAt: null,
        chosen: true
      }]
    }
  };
}
