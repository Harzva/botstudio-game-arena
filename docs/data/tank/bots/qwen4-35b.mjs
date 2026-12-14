export function decide(state) {
  const { self, enemies, bullets, walls, pickups, rampage } = state;
  const sx = self.x, sy = self.y, sa = self.angle;
  const cosA = Math.cos(sa), sinA = Math.sin(sa);
  const CS = 80, TR = 4, R = 14;

  // --- Threat detection: incoming bullets ---
  let threatX = 0, threatY = 0, threatDist = 9999, hasThreat = false;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.ownerId === self.id) continue;
    const dx = b.x - sx, dy = b.y - sy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 300) continue;
    // Check if bullet is heading toward us
    const closing = -(dx * b.vx + dy * b.vy);
    if (closing <= 0) continue;
    const timeToClose = d / (Math.sqrt(b.vx * b.vx + b.vy * b.vy) + 1);
    if (timeToClose < 0.8) {
      const predX = b.x + b.vx * timeToClose;
      const predY = b.y + b.vy * timeToClose;
      const pd = Math.sqrt((predX - sx) ** 2 + (predY - sy) ** 2);
      if (pd < 40 && d < threatDist) {
        threatDist = d; threatX = predX; threatY = predY; hasThreat = true;
      }
    }
  }

  // --- Wall avoidance: cast rays ahead ---
  let wallAngle = 0, wallDist = 9999;
  const rayAngles = [0, 0.5, -0.5, 1.2, -1.2];
  const rayLen = 60;
  let minAhead = 9999;
  for (let ri = 0; ri < rayAngles.length; ri++) {
    const ra = sa + rayAngles[ri];
    const rc = Math.cos(ra), rs = Math.sin(ra);
    for (let wi = 0; wi < walls.length; wi++) {
      const w = walls[wi];
      if (!w.intact) continue;
      const hit = segRayInt(sx, sy, rc, rs, w.x1, w.y1, w.x2, w.y2);
      if (hit > 0 && hit < rayLen && hit < minAhead) {
        minAhead = hit; wallAngle = rayAngles[ri];
      }
    }
  }

  // --- Nearest enemy ---
  let nearE = null, nearED = 9999;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e.alive) continue;
    const d = Math.sqrt((e.x - sx) ** 2 + (e.y - sy) ** 2);
    if (d < nearED) { nearED = d; nearE = e; }
  }

  // --- Pickup seeking ---
  let nearP = null, nearPD = 9999;
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i];
    const d = Math.sqrt((p.x - sx) ** 2 + (p.y - sy) ** 2);
    if (d < nearPD && d < 200) { nearPD = d; nearP = p; }
  }

  // --- Decide movement ---
  let move = 1, turn = 0, shoot = false;
  let mode = 'roam', label = 'roam';

  if (hasThreat) {
    // Evade: turn away from threat
    mode = 'evade'; label = 'evade';
    const ta = Math.atan2(threatY - sy, threatX - sx);
    let diff = normAngle(ta - sa);
    turn = diff > 0 ? 1 : -1;
    move = threatDist < 80 ? -1 : 1;
  } else if (minAhead < 35) {
    // Wall avoidance
    mode = 'roam'; label = 'wall_avoid';
    turn = wallAngle > 0 ? -1 : 1;
    move = minAhead < 20 ? -1 : 0;
  } else if (nearP && nearPD < 180) {
    mode = 'pickup'; label = 'get_pickup';
    const pa = Math.atan2(nearP.y - sy, nearP.x - sx);
    let diff = normAngle(pa - sa);
    turn = Math.abs(diff) > 0.15 ? (diff > 0 ? 1 : -1) : 0;
    move = 1;
  } else if (nearE) {
    mode = 'hunt'; label = 'hunt';
    const ea = Math.atan2(nearE.y - sy, nearE.x - sx);
    let diff = normAngle(ea - sa);
    turn = Math.abs(diff) > 0.12 ? (diff > 0 ? 1 : -1) : 0;
    move = nearED > 200 ? 1 : (nearED < 80 ? -1 : 1);

    // --- Shooting logic ---
    const canFire = self.fireCooldownSec <= 0 && self.ammoActive < (rampage.active ? 40 : 5);
    if (canFire && Math.abs(diff) < 0.35 && nearED < 400) {
      // Check LOS
      if (hasLOS(sx, sy, nearE.x, nearE.y, walls)) {
        shoot = true; label = 'snipe';
      } else {
        // Try bank shot off walls
        const bank = tryBankShot(sx, sy, nearE, walls);
        if (bank) shoot = true;
      }
    }
    // Rampage: spray fire
    if (rampage.active && canFire && Math.abs(diff) < 0.6 && nearED < 350) {
      shoot = true;
    }
  }

  // Clamp turn for safety
  if (turn !== 0 && minAhead < 25) {
    // If wall is on turning side, reverse turn
    turn = -turn;
  }

  return { move, turn, shoot, telemetry: { mode, intentLabel: label, horizonSec: 0.8 } };
}

function normAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function segRayInt(ox, oy, dx, dy, x1, y1, x2, y2) {
  const ex = x2 - x1, ey = y2 - y1;
  const det = dx * (-ey) - (-ex) * dy;
  if (Math.abs(det) < 1e-8) return -1;
  const t = ((x1 - ox) * (-ey) - (-ex) * (y1 - oy)) / det;
  const u = ((x1 - ox) * dy - dx * (y1 - oy)) / det;
  if (t > 0 && u >= 0 && u <= 1) return t;
  return -1;
}

function hasLOS(x1, y1, x2, y2, walls) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1) return true;
  const ndx = dx / len, ndy = dy / len;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const hit = segRayInt(x1, y1, ndx, ndy, w.x1, w.y1, w.x2, w.y2);
    if (hit > 0 && hit < len) return false;
  }
  return true;
}

function tryBankShot(sx, sy, enemy, walls) {
  // Try reflecting off arena boundaries (simple box walls)
  const W = 960, H = 640;
  const targets = [
    { rx: sx, ry: 2 * H - sy },  // reflect off bottom
    { rx: sx, ry: -2 * H + sy }, // reflect off top (negative)
    { rx: 2 * W - sx, ry: sy },  // reflect off right
    { rx: -2 * W + sx, ry: sy }, // reflect off left
  ];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    // Check if reflected path to enemy is clear from shooter
    if (hasLOS(sx, sy, t.rx, t.ry, walls)) {
      // Check reflected path from target to enemy
      if (hasLOS(t.rx, t.ry, enemy.x, enemy.y, walls)) {
        // Angle toward reflection point
        const ba = Math.atan2(t.ry - sy, t.rx - sx);
        // Verify we won't hit ourselves (bullet travels away)
        return true;
      }
    }
  }
  return false;
}
