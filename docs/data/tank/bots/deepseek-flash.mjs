const TAU = Math.PI * 2;
const norm = a => { a %= TAU; if (a > Math.PI) a -= TAU; if (a < -Math.PI) a += TAU; return a; };
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

let cfg = { w: 960, h: 640 };

export function init(c) { if (c) cfg = Object.assign(cfg, c); }

// Segment-circle intersection test
function segCircle(x1, y1, x2, y2, cx, cy, r) {
  const dx = x2 - x1, dy = y2 - y1;
  const fx = x1 - cx, fy = y1 - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-9) return fx * fx + fy * fy <= r * r;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  let disc = b * b - 4 * a * c;
  if (disc < 0) return false;
  disc = Math.sqrt(disc);
  const t1 = (-b - disc) / (2 * a), t2 = (-b + disc) / (2 * a);
  return (t1 >= 0 && t1 <= 1) || (t2 >= 0 && t2 <= 1) || (t1 < 0 && t2 > 1);
}

// Ray vs segment (returns t in [0,1] or -1)
function raySeg(px, py, dx, dy, x1, y1, x2, y2) {
  const sx = x2 - x1, sy = y2 - y1;
  const den = dx * sy - dy * sx;
  if (Math.abs(den) < 1e-9) return -1;
  const t = ((x1 - px) * sy - (y1 - py) * sx) / den;
  const u = ((x1 - px) * dy - (y1 - py) * dx) / den;
  if (t >= 0 && u >= 0 && u <= 1) return t;
  return -1;
}

// Simulate bullet path, return {hitSelf, hitEnemy, path}
function traceBullet(sx, sy, ang, walls, selfId, enemies, maxBounces) {
  let px = sx, py = sy;
  let dx = Math.cos(ang), dy = Math.sin(ang);
  let bounces = 0;
  const path = [[px, py]];
  let hitSelf = false, hitEnemy = false;
  const R = 14;
  for (let step = 0; step < 12; step++) {
    let bestT = Infinity, bestWall = null, bestAxis = 0;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!w.intact) continue;
      const t = raySeg(px, py, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (t > 1e-4 && t < bestT) {
        bestT = t; bestWall = w;
        // determine axis: horizontal wall (y1==y2) -> reflect dy
        bestAxis = Math.abs(w.y1 - w.y2) < 0.5 ? 0 : 1;
      }
    }
    // check enemies along segment
    const ex = px + dx * (bestT === Infinity ? 2000 : bestT);
    const ey = py + dy * (bestT === Infinity ? 2000 : bestT);
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.alive) continue;
      if (segCircle(px, py, ex, ey, e.x, e.y, R + 3.5)) {
        if (e.id !== selfId) hitEnemy = true;
      }
    }
    if (bestT === Infinity) { path.push([ex, ey]); break; }
    px += dx * bestT; py += dy * bestT;
    path.push([px, py]);
    bounces++;
    if (bounces > maxBounces) break;
    if (bestAxis === 0) dy = -dy; else dx = -dx;
    // self-hit check after bounce
    if (bounces >= 1) {
      // check if path from bounce point could hit self
      // approximate: check if self is near the reflected ray
      const sdx = dx, sdy = dy;
      // distance from self to ray
      const rx = sx - px, ry = sy - py;
      const tproj = rx * sdx + ry * sdy;
      if (tproj > 0) {
        const perp = Math.abs(rx * sdy - ry * sdx);
        if (perp < R + 3.5) hitSelf = true;
      }
    }
  }
  return { hitSelf, hitEnemy, path };
}

// Check if a movement direction is safe (no wall collision)
function moveSafe(x, y, ang, move, walls) {
  const spd = move > 0 ? 150 : 100;
  const nx = x + Math.cos(ang) * move * spd * 0.05;
  const ny = y + Math.sin(ang) * move * spd * 0.05;
  const R = 14;
  if (nx < R || nx > cfg.w - R || ny < R || ny > cfg.h - R) return false;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    if (segCircle(w.x1, w.y1, w.x2, w.y2, nx, ny, R)) return false;
  }
  return true;
}

// Predict bullet danger at position
function bulletDanger(bx, by, bvx, bvy, px, py, horizon) {
  // closest approach
  const rx = px - bx, ry = py - by;
  const vv = bvx * bvx + bvy * bvy;
  if (vv < 1e-6) return 0;
  let t = (rx * bvx + ry * bvy) / vv;
  if (t < 0) t = 0;
  if (t > horizon) t = horizon;
  const cx = bx + bvx * t, cy = by + bvy * t;
  const d = Math.hypot(px - cx, py - cy);
  return d < 30 ? (30 - d) / 30 : 0;
}

export function decide(state) {
  const self = state.self;
  const walls = state.walls;
  const enemies = state.enemies;
  const bullets = state.bullets;
  const pickups = state.pickups || [];
  const rampage = state.rampage && state.rampage.active;
  const sx = self.x, sy = self.y, sang = self.angle;

  // --- Threat assessment ---
  let threat = 0;
  let threatDir = 0;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.ownerId === self.id && b.bounces === 0 && b.ageSec < 0.18) continue;
    const d = bulletDanger(b.x, b.y, b.vx, b.vy, sx, sy, 0.8);
    if (d > threat) {
      threat = d;
      // direction to dodge: perpendicular to bullet velocity
      const bvx = b.vx, bvy = b.vy;
      const rx = sx - b.x, ry = sy - b.y;
      const cross = bvx * ry - bvy * rx;
      threatDir = cross > 0 ? 1 : -1;
    }
  }

  // --- Find nearest enemy ---
  let nearest = null, nd = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive) continue;
    const d = Math.hypot(e.x - sx, e.y - sy);
    if (d < nd) { nd = d; nearest = e; }
  }

  // --- Find nearest pickup ---
  let nearestPickup = null, pd = Infinity;
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i];
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (d < pd) { pd = d; nearestPickup = p; }
  }

  // --- Decide target angle ---
  let targetAng = sang;
  let mode = 'roam';
  let intent = 'patrol';

  if (threat > 0.3) {
    mode = 'evade';
    intent = 'dodge';
    // dodge perpendicular to threat
    targetAng = sang + threatDir * 0.8;
  } else if (nearestPickup && pd < 250 && (self.shieldCharges === 0 || self.rapidFireSec < 1)) {
    mode = 'pickup';
    intent = 'grab';
    targetAng = Math.atan2(nearestPickup.y - sy, nearestPickup.x - sx);
  } else if (nearest) {
    mode = 'hunt';
    intent = 'engage';
    targetAng = Math.atan2(nearest.y - sy, nearest.x - sx);
  }

  // --- Wall avoidance: check ahead ---
  const lookAhead = 40;
  const ax = sx + Math.cos(sang) * lookAhead;
  const ay = sy + Math.sin(sang) * lookAhead;
  let wallAhead = false;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    if (segCircle(w.x1, w.y1, w.x2, w.y2, ax, ay, 16)) { wallAhead = true; break; }
  }

  // --- Shooting decision ---
  let shoot = false;
  let bestShotScore = -1;
  let bestShotAng = sang;

  if (self.ammoActive < (rampage ? 40 : 5) && self.fireCooldownSec <= 0) {
    // Try direct shot at nearest enemy
    if (nearest) {
      const directAng = Math.atan2(nearest.y - sy, nearest.x - sx);
      const tr = traceBullet(sx + Math.cos(directAng) * 20, sy + Math.sin(directAng) * 20, directAng, walls, self.id, enemies, 0);
      if (tr.hitEnemy && !tr.hitSelf) {
        shoot = true; bestShotAng = directAng; bestShotScore = 100;
      } else {
        // Try bank shots
        for (let a = -0.6; a <= 0.6; a += 0.15) {
          const ang = directAng + a;
          const tr2 = traceBullet(sx + Math.cos(ang) * 20, sy + Math.sin(ang) * 20, ang, walls, self.id, enemies, 2);
          if (tr2.hitEnemy && !tr2.hitSelf) {
            const score = 80 - Math.abs(a) * 20;
            if (score > bestShotScore) { bestShotScore = score; bestShotAng = ang; shoot = true; }
          }
        }
      }
    }
    // In rampage, shoot more freely
    if (rampage && !shoot && nearest) {
      const directAng = Math.atan2(nearest.y - sy, nearest.x - sx);
      const tr = traceBullet(sx + Math.cos(directAng) * 20, sy + Math.sin(directAng) * 20, directAng, walls, self.id, enemies, 1);
      if (!tr.hitSelf) { shoot = true; bestShotAng = directAng; }
    }
  }

  // --- Movement decision ---
  let move = 0, turn = 0;

  if (threat > 0.3) {
    // Evasive: move perpendicular to threat
    const perpAng = sang + threatDir * Math.PI / 2;
    const diff = norm(perpAng - sang);
    turn = diff > 0.1 ? 1 : diff < -0.1 ? -1 : 0;
    move = 1;
    // If wall ahead, reverse
    if (wallAhead) { move = -1; turn = -turn; }
  } else {
    // Navigate toward target
    const diff = norm(targetAng - sang);
    turn = diff > 0.15 ? 1 : diff < -0.15 ? -1 : 0;
    if (Math.abs(diff) < 0.5) {
      move = 1;
    } else {
      move = 0.5 > Math.random() ? 1 : 0;
      if (wallAhead) move = 0;
    }
    if (wallAhead && Math.abs(diff) < 0.3) {
      // steer away
      turn = 1;
      move = -1;
    }
  }

  // Safety: if move forward is unsafe, try reverse
  if (move === 1 && !moveSafe(sx, sy, sang, 1, walls)) {
    if (moveSafe(sx, sy, sang, -1, walls)) move = -1;
    else { move = 0; turn = 1; }
  }

  // --- Aim: if shooting, align barrel ---
  if (shoot) {
    const diff = norm(bestShotAng - sang);
    if (Math.abs(diff) > 0.05) {
      turn = diff > 0 ? 1 : -1;
      move = 0;
      shoot = false; // wait until aligned
    }
  }

  // --- Telemetry ---
  const telemetry = {
    mode,
    intentLabel: intent.slice(0, 16),
    horizonSec: 0.8,
    candidates: []
  };

  if (threat > 0.2) {
    // Add candidate info
    const cands = [];
    for (let m = -1; m <= 1; m++) {
      for (let t = -1; t <= 1; t++) {
        const na = sang + t * 0.1;
        const nx = sx + Math.cos(na) * m * 5;
        const ny = sy + Math.sin(na) * m * 5;
        let minClear = 999;
        for (let i = 0; i < walls.length; i++) {
          const w = walls[i];
          if (!w.intact) continue;
          const d = Math.hypot((w.x1 + w.x2) / 2 - nx, (w.y1 + w.y2) / 2 - ny);
          if (d < minClear) minClear = d;
        }
        let lethal = false;
        for (let i = 0; i < bullets.length; i++) {
          const b = bullets[i];
          if (bulletDanger(b.x, b.y, b.vx, b.vy, nx, ny, 0.8) > 0.5) { lethal = true; break; }
        }
        cands.push({
          action: { move: m, turn: t, shoot: false },
          label: `m${m}t${t}`,
          points: [[nx, ny]],
          lethal,
          minClearancePx: minClear,
          hitAt: null,
          chosen: m === move && t === turn
        });
      }
    }
    telemetry.candidates = cands;
  }

  return { move, turn, shoot, telemetry };
}
