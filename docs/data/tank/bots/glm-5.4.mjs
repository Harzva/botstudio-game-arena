// Tank Trouble Battle Royale bot
const CS = 80, W = 960, H = 640, R = 14, BL = 20;
let lastGoal = null;

export function init() { lastGoal = null; }

function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function norm(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

// segment (x1,y1)-(x2,y2) vs circle at (cx,cy) radius r
function segCircle(x1, y1, x2, y2, cx, cy, r) {
  const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
  let t = ((cx - x1) * dx + (cy - y1) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x1 + t * dx - cx, y1 + t * dy - cy) < r;
}

// raycast from (x,y) dir (dx,dy) up to maxD; returns hit dist or maxD
function rayWall(walls, x, y, dx, dy, maxD) {
  let best = maxD;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]; if (!w.intact) continue;
    // param intersection ray vs segment
    const rx = dx, ry = dy, sx = w.x2 - w.x1, sy = w.y2 - w.y1;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((w.x1 - x) * sy - (w.y1 - y) * sx) / den;
    const u = ((w.x1 - x) * ry - (w.y1 - y) * rx) / den;
    if (t > 0 && t < best && u >= 0 && u <= 1) best = t;
  }
  return best;
}

function losClear(walls, x1, y1, x2, y2) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]; if (!w.intact) continue;
    if (segCircle(x1, y1, x2, y2, (w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2, dist(w.x1, w.y1, w.x2, w.y2) / 2 + 4)) {
      // precise: segment-segment intersect
      const d1x = x2 - x1, d1y = y2 - y1, d2x = w.x2 - w.x1, d2y = w.y2 - w.y1;
      const den = d1x * d2y - d1y * d2x;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((w.x1 - x1) * d2y - (w.y1 - y1) * d2x) / den;
      const u = ((w.x1 - x1) * d1y - (w.y1 - y1) * d1x) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) return false;
    }
  }
  return true;
}

export function decide(state) {
  const s = state.self, walls = state.walls, bullets = state.bullets;
  const alive = state.enemies.filter(e => e.alive);
  const out = { move: 1, turn: 0, shoot: false };

  // ---- 1. Bullet threat: find most dangerous incoming bullet ----
  let threat = null, threatT = 1e9;
  for (const b of bullets) {
    const rx = s.x - b.x, ry = s.y - b.y;
    const d = Math.hypot(rx, ry); if (d > 260) continue;
    const sp = Math.hypot(b.vx, b.vy) || 1;
    const closing = (rx * b.vx + ry * b.vy) / sp;
    if (closing <= 0) continue;
    const t = closing / sp;
    const miss = Math.abs(rx * b.vy - ry * b.vx) / sp; // perpendicular miss distance
    if (miss < 40 && t < threatT) { threatT = t; threat = b; }
  }

  // ---- 2. Movement goal ----
  let gx = s.x, gy = s.y, mode = 'roam', label = 'roam';
  if (alive.length) {
    let ne = alive[0], nd = 1e9;
    for (const e of alive) { const d = dist(s.x, s.y, e.x, e.y); if (d < nd) { nd = d; ne = e; } }
    gx = ne.x; gy = ne.y; mode = 'hunt'; label = 'hunt';
    if (nd < 180) { // too close: orbit/keep distance
      const a = Math.atan2(s.y - ne.y, s.x - ne.x) + 0.9;
      gx = s.x + Math.cos(a) * 120; gy = s.y + Math.sin(a) * 120; label = 'orbit';
    }
  }
  // pickups if close
  for (const p of state.pickups) {
    if (dist(s.x, s.y, p.x, p.y) < 220) { gx = p.x; gy = p.y; mode = 'pickup'; label = p.kind === 'shield' ? 'get shield' : 'get rapid'; }
  }

  // ---- 3. Dodge override ----
  let evade = false;
  if (threat && threatT < 0.9) {
    evade = true; mode = 'evade'; label = 'evade';
    // move perpendicular to bullet velocity, away from walls
    const sp = Math.hypot(threat.vx, threat.vy) || 1;
    const px = -threat.vy / sp, py = threat.vx / sp;
    const c1x = s.x + px * 90, c1y = s.y + py * 90, c2x = s.x - px * 90, c2y = s.y - py * 90;
    const d1 = rayWall(walls, s.x, s.y, px, py, 90), d2 = rayWall(walls, s.x, s.y, -px, -py, 90);
    if (d1 >= d2) { gx = c1x; gy = c1y; } else { gx = c2x; gy = c2y; }
  }

  // ---- 4. Steering toward goal with wall avoidance ----
  let ta = Math.atan2(gy - s.y, gx - s.x);
  const ahead = rayWall(walls, s.x, s.y, Math.cos(s.angle), Math.sin(s.angle), 70);
  if (ahead < 45 && !evade) {
    // wall ahead: pick side with more clearance
    const l = rayWall(walls, s.x, s.y, Math.cos(s.angle - 1.2), Math.sin(s.angle - 1.2), 120);
    const r = rayWall(walls, s.x, s.y, Math.cos(s.angle + 1.2), Math.sin(s.angle + 1.2), 120);
    ta = s.angle + (l > r ? -1.4 : 1.4);
    label = 'avoid wall';
  }
  const da = norm(ta - s.angle);
  out.turn = da > 0.08 ? 1 : da < -0.08 ? -1 : 0;
  out.move = Math.abs(da) > 2.2 ? -1 : (ahead < 30 && Math.abs(da) > 0.5 ? 0 : 1);

  // ---- 5. Shooting ----
  const cap = state.rampage.active ? 40 : 5;
  const cd = state.rampage.active ? 0.12 : 0.25;
  if (s.fireCooldownSec <= 0 && s.ammoActive < cap && alive.length) {
    for (const e of alive) {
      const d = dist(s.x, s.y, e.x, e.y);
      // direct LOS shot with lead
      const bx = s.x + Math.cos(s.angle) * BL, by = s.y + Math.sin(s.angle) * BL;
      if (losClear(walls, bx, by, e.x, e.y)) {
        const aim = Math.atan2(e.y - by, e.x - bx);
        if (Math.abs(norm(aim - s.angle)) < 0.06) {
          // ensure muzzle not inside wall & no self-rebound risk at point blank
          if (rayWall(walls, bx, by, Math.cos(s.angle), Math.sin(s.angle), 30) > 26 || d < 60) {
            out.shoot = true; label = 'fire LOS'; break;
          }
        }
      } else if (d < 400) {
        // 1-bounce bank shot: mirror enemy across nearest axis wall line
        // try horizontal mirror (bounce off vertical wall): mirror x
        for (const w of walls) {
          if (!w.intact) continue;
          const vert = Math.abs(w.x2 - w.x1) < 1;
          const mx = vert ? 2 * w.x1 - e.x : e.x, my = vert ? e.y : 2 * w.y1 - e.y;
          const aim = Math.atan2(my - s.y, mx - s.x);
          if (Math.abs(norm(aim - s.angle)) > 0.05) continue;
          const hitD = rayWall(walls, s.x, s.y, Math.cos(aim), Math.sin(aim), 500);
          const wallD = vert ? Math.abs(w.x1 - s.x) : Math.abs(w.y1 - s.y);
          if (Math.abs(hitD - wallD) < 12 && hitD > 30) { out.shoot = true; label = 'bank shot'; break; }
        }
        if (out.shoot) break;
      }
    }
    // rampage suppression: spray toward nearest enemy even without perfect aim
    if (!out.shoot && state.rampage.active && alive.length) {
      const e = alive[0];
      const aim = Math.atan2(e.y - s.y, e.x - s.x);
      if (Math.abs(norm(aim - s.angle)) < 0.35 && rayWall(walls, s.x, s.y, Math.cos(s.angle), Math.sin(s.angle), 40) > 30) {
        out.shoot = true; label = 'spray';
      }
    }
  }

  out.telemetry = { mode, intentLabel: label.slice(0, 16), horizonSec: 0.8 };
  return out;
}
