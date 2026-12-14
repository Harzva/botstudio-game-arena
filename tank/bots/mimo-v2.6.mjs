export function init(config) {}

export function decide(state) {
  const { self, enemies, bullets, walls, pickups, rampage } = state;
  const CS = 80, WT = 8, R = 14, BL = 20, FS = 150, RS = 100, TR = 3.6;
  const HORIZON = 0.8;
  const alive = enemies.filter(e => e.alive);
  const intact = walls.filter(w => w.intact);

  // --- helpers ---
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const norm = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

  // Segment vs walls (for LOS)
  function segWall(x1, y1, x2, y2) {
    for (const w of intact) {
      const dx = x2 - x1, dy = y2 - y1;
      const wx = w.x2 - w.x1, wy = w.y2 - w.y1;
      const den = dx * wy - dy * wx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((w.x1 - x1) * wy - (w.y1 - y1) * wx) / den;
      const u = ((w.x1 - x1) * dy - (w.y1 - y1) * dx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
    }
    return false;
  }

  // Raycast from (x,y) dir (dx,dy) up to maxD, return hit distance
  function raycast(x, y, dx, dy, maxD) {
    let best = maxD;
    for (const w of intact) {
      const wx = w.x2 - w.x1, wy = w.y2 - w.y1;
      const den = dx * wy - dy * wx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((w.x1 - x) * wy - (w.y1 - y) * wx) / den;
      const u = ((w.x1 - x) * dy - (w.y1 - y) * dx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < best) best = t;
    }
    return best;
  }

  // --- 1. Threat assessment: predict incoming bullets ---
  let threat = null, minT = 1e9;
  for (const b of bullets) {
    if (b.ownerId === self.id) continue;
    // predict closest approach over horizon
    const relx = self.x - b.x, rely = self.y - b.y;
    const v = b.vx * b.vx + b.vy * b.vy;
    if (v < 1) continue;
    const t = (relx * b.vx + rely * b.vy) / v;
    if (t < 0 || t > HORIZON) continue;
    const px = b.x + b.vx * t, py = b.y + b.vy * t;
    const d = Math.hypot(px - self.x, py - self.y);
    if (d < R + 6 && t < minT) { minT = t; threat = { b, t, px, py }; }
  }

  // --- 2. Find best target (LOS or bank shot) ---
  let bestTarget = null, bestScore = -1e9, bestAngle = 0, bestBank = false;
  for (const e of alive) {
    const d = dist(self, e);
    const ang = Math.atan2(e.y - self.y, e.x - self.x);
    const diff = Math.abs(norm(ang - self.angle));
    // Direct LOS?
    const bx = self.x + Math.cos(self.angle) * BL, by = self.y + Math.sin(self.angle) * BL;
    const blocked = segWall(bx, by, e.x, e.y);
    let score = 1000 - d - diff * 200;
    if (blocked) {
      // Try bank shot: check 1-bounce off nearest wall
      // Simplified: reduce score heavily if no LOS
      score -= 800;
      // Attempt simple bank: aim at reflection point on nearest wall
      let bankOk = false;
      for (const w of intact) {
        const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
        const d1 = Math.hypot(mx - self.x, my - self.y);
        const d2 = Math.hypot(e.x - mx, e.y - my);
        if (d1 + d2 > 600) continue;
        if (segWall(self.x, self.y, mx, my) || segWall(mx, my, e.x, e.y)) continue;
        const bankAng = Math.atan2(my - self.y, mx - self.x);
        const bd = Math.abs(norm(bankAng - self.angle));
        if (bd < 1.2) { score = 500 - d1 - d2 - bd * 100; bestAngle = bankAng; bestBank = true; bankOk = true; break; }
      }
      if (!bankOk) continue;
    } else {
      bestAngle = ang; bestBank = false;
    }
    if (score > bestScore) { bestScore = score; bestTarget = e; }
  }

  // --- 3. Pickup seeking ---
  let pickupTarget = null;
  if (pickups.length && self.shieldCharges === 0) {
    let pd = 1e9;
    for (const p of pickups) {
      const d = dist(self, p);
      if (d < pd && d < 300) { pd = d; pickupTarget = p; }
    }
  }

  // --- 4. Wall avoidance: raycast ahead ---
  const aheadD = raycast(self.x, self.y, Math.cos(self.angle), Math.sin(self.angle), 120);
  const wallAhead = aheadD < 40;

  // --- 5. Choose action ---
  let move = 1, turn = 0, shoot = false, mode = 'roam', label = 'roam';

  if (threat) {
    mode = 'evade'; label = 'dodge';
    // Turn perpendicular to threat to dodge
    const toThreat = Math.atan2(threat.py - self.y, threat.px - self.x);
    const perp = toThreat + Math.PI / 2;
    const diff = norm(perp - self.angle);
    turn = diff > 0.15 ? 1 : diff < -0.15 ? -1 : 0;
    move = 1;
    // Shoot while dodging if enemy in sight
    if (bestTarget && Math.abs(norm(bestAngle - self.angle)) < 0.25 && self.fireCooldownSec <= 0 && self.ammoActive < (rampage.active ? 40 : 5)) shoot = true;
  } else if (pickupTarget) {
    mode = 'pickup'; label = 'getPickup';
    const ang = Math.atan2(pickupTarget.y - self.y, pickupTarget.x - self.x);
    const diff = norm(ang - self.angle);
    turn = diff > 0.1 ? 1 : diff < -0.1 ? -1 : 0;
    move = Math.abs(diff) < 1.0 ? 1 : 0;
  } else if (bestTarget) {
    mode = bestBank ? 'snipe' : 'hunt';
    label = bestBank ? 'bankShot' : 'engage';
    const diff = norm(bestAngle - self.angle);
    turn = diff > 0.08 ? 1 : diff < -0.08 ? -1 : 0;
    const d = dist(self, bestTarget);
    if (wallAhead) {
      // Steer around wall
      move = 0;
      turn = turn || 1;
    } else {
      move = d > 150 ? 1 : d < 80 ? -1 : 0;
    }
    if (Math.abs(diff) < 0.12 && self.fireCooldownSec <= 0 && self.ammoActive < (rampage.active ? 40 : 5)) shoot = true;
  } else {
    // Roam: pick direction with most open space
    mode = 'roam'; label = 'roam';
    if (wallAhead) { move = 0; turn = 1; }
    else { move = 1; turn = 0; }
  }

  // Emergency: if very close to wall ahead and not turning, force turn
  if (wallAhead && turn === 0) turn = 1;

  const out = { move, turn, shoot };
  if (threat || mode === 'evade') {
    out.telemetry = {
      mode, intentLabel: label, horizonSec: HORIZON,
      candidates: [{
        action: { move, turn, shoot },
        label,
        points: [[self.x, self.y]],
        lethal: !!threat,
        minClearancePx: aheadD,
        hitAt: threat ? [threat.px, threat.py] : null,
        chosen: true
      }]
    };
  }
  return out;
}
