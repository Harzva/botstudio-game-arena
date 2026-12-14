const DT = 0.08, STEPS = 10, R = 19, R2 = R * R;
let hitI = -1, hitT = 0, hitNX = 0, hitNY = 0;
const d2 = (x, y, a, b) => (x - a) * (x - a) + (y - b) * (y - b);
const angleDiff = a => Math.atan2(Math.sin(a), Math.cos(a));

function cast(walls, x, y, dx, dy) {
  hitI = -1; hitT = 2;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const sx = w.x2 - w.x1, sy = w.y2 - w.y1;
    const den = dx * sy - dy * sx;
    if (den > -1e-8 && den < 1e-8) continue;
    const ax = w.x1 - x, ay = w.y1 - y;
    const t = (ax * sy - ay * sx) / den;
    const u = (ax * dy - ay * dx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < hitT) {
      hitT = t; hitI = i;
      if (sx * sx > sy * sy) { hitNX = 0; hitNY = 1; }
      else { hitNX = 1; hitNY = 0; }
    }
  }
  return hitI;
}
function clearLine(walls, x, y, tx, ty) {
  return cast(walls, x, y, tx - x, ty - y) < 0;
}
function segD2(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  let t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = x - ax - t * dx, ey = y - ay - t * dy;
  return ex * ex + ey * ey;
}
function trajectories(state) {
  const out = [], walls = state.walls, bullets = state.bullets;
  const count = Math.min(bullets.length, 10);
  for (let j = 0; j < count; j++) {
    const b = bullets[j];
    let x = b.x, y = b.y, vx = b.vx, vy = b.vy, bounces = b.bounces;
    const speed = Math.sqrt(vx * vx + vy * vy) || 320;
    const xs = new Float64Array(STEPS + 1), ys = new Float64Array(STEPS + 1);
    const danger = new Uint8Array(STEPS + 1);
    const hostile = b.ownerId !== state.self.id;
    xs[0] = x; ys[0] = y;
    danger[0] = hostile || bounces > 0 || b.ageSec >= 0.18 ? 1 : 0;
    for (let k = 1; k <= STEPS; k++) {
      let remain = speed * DT;
      for (let n = 0; n < 2 && remain > 0.01; n++) {
        const dx = vx / speed * remain, dy = vy / speed * remain;
        if (cast(walls, x, y, dx, dy) < 0) {
          x += dx; y += dy; remain = 0; break;
        }
        x += dx * hitT; y += dy * hitT;
        const dot = vx * hitNX + vy * hitNY;
        vx -= 2 * dot * hitNX; vy -= 2 * dot * hitNY;
        const push = dot < 0 ? 0.08 : -0.08;
        x += hitNX * push; y += hitNY * push;
        remain *= 1 - hitT; bounces++;
      }
      xs[k] = x; ys[k] = y;
      danger[k] = hostile || bounces > 0 || b.ageSec + k * DT >= 0.18 ? 1 : 0;
    }
    out.push({ xs, ys, danger });
  }
  return out;
}
function bankShot(state, target, mx, my) {
  const walls = state.walls;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    let rx = target.x, ry = target.y;
    if (Math.abs(w.x2 - w.x1) < 1) rx = 2 * w.x1 - rx;
    else if (Math.abs(w.y2 - w.y1) < 1) ry = 2 * w.y1 - ry;
    else continue;
    const dx = rx - mx, dy = ry - my, dd = dx * dx + dy * dy;
    if (dd < 1225 || dd > 810000) continue;
    if (cast(walls, mx, my, dx, dy) !== i || hitT * hitT * dd < 900) continue;
    const hx = mx + dx * hitT, hy = my + dy * hitT;
    if (!clearLine(walls, hx, hy, target.x, target.y)) continue;
    if (segD2(state.self.x, state.self.y, hx, hy, target.x, target.y) < 625) continue;
    return Math.atan2(dy, dx);
  }
  return null;
}

export function decide(state) {
  const s = state.self, walls = state.walls, paths = trajectories(state);
  let target = null, visible = null, targetD = Infinity, visibleScore = Infinity;
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const dd = d2(s.x, s.y, e.x, e.y);
    if (dd < targetD) { targetD = dd; target = e; }
    if (clearLine(walls, s.x, s.y, e.x, e.y)) {
      const score = Math.sqrt(dd) + Math.abs(angleDiff(Math.atan2(e.y - s.y, e.x - s.x) - s.angle)) * 180;
      if (score < visibleScore) { visibleScore = score; visible = e; }
    }
  }
  let pickup = null, pickupD = 32400;
  for (const p of state.pickups) {
    if ((p.kind === "shield" && s.shieldCharges) || (p.kind === "rapid_fire" && s.rapidFireSec > 3)) continue;
    const dd = d2(s.x, s.y, p.x, p.y);
    if (dd < pickupD && clearLine(walls, s.x, s.y, p.x, p.y)) { pickup = p; pickupD = dd; }
  }
  const ca = Math.cos(s.angle), sa = Math.sin(s.angle), mx = s.x + ca * 20, my = s.y + sa * 20;
  let aim = null, canShoot = false;
  if (visible) {
    const dx = visible.x - mx, dy = visible.y - my, dist = Math.sqrt(dx * dx + dy * dy);
    aim = Math.atan2(dy, dx);
    canShoot = clearLine(walls, mx, my, visible.x, visible.y) && Math.abs(angleDiff(aim - s.angle)) < 0.045 + 16 / dist;
  } else if (target) {
    aim = bankShot(state, target, mx, my);
    canShoot = aim !== null && Math.abs(angleDiff(aim - s.angle)) < 0.055;
  }
  const goal = pickup || visible || target || { x: 480 + 300 * Math.cos(state.tick / 240), y: 320 + 200 * Math.sin(state.tick / 190) };
  const desired = aim !== null && !pickup ? aim : Math.atan2(goal.y - s.y, goal.x - s.x);
  let threat = false;
  for (const p of paths) for (let k = 0; k <= STEPS; k++) {
    if (p.danger[k] && d2(s.x, s.y, p.xs[k], p.ys[k]) < 4225) { threat = true; break; }
  }
  let bestMove = 0, bestTurn = 0, bestScore = -Infinity, bestLethal = false, bestClear = 999;
  for (let move = -1; move <= 1; move++) for (let turn = -1; turn <= 1; turn++) {
    let x = s.x, y = s.y, a = s.angle, score = 0, lethal = false, minClear2 = 999999;
    const speed = move > 0 ? 150 : move < 0 ? -100 : 0;
    for (let k = 1; k <= STEPS; k++) {
      a += turn * 3.6 * DT;
      const nx = x + Math.cos(a) * speed * DT, ny = y + Math.sin(a) * speed * DT;
      let blocked = nx < R || nx > 941 || ny < R || ny > 621;
      if (!blocked) for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        if (w.intact && segD2(nx, ny, w.x1, w.y1, w.x2, w.y2) < R2) { blocked = true; break; }
      }
      if (blocked) score -= 350;
      else { x = nx; y = ny; }
      for (const p of paths) {
        if (!p.danger[k]) continue;
        const dd = d2(x, y, p.xs[k], p.ys[k]);
        if (dd < minClear2) minClear2 = dd;
        if (dd < 484) { lethal = true; score -= 100000 / k; }
        else if (dd < 7225) score -= (85 - Math.sqrt(dd)) * (threat ? 9 : 2) / k;
      }
    }
    score -= Math.sqrt(d2(x, y, goal.x, goal.y)) * (threat ? 0.004 : 0.025);
    score += Math.cos(angleDiff(a - desired)) * (threat ? 1 : 9);
    if (move === 1) score += 1.5;
    if (lethal) score -= 1e7;
    if (score > bestScore) {
      bestScore = score; bestMove = move; bestTurn = turn; bestLethal = lethal;
      bestClear = Math.sqrt(minClear2);
    }
  }
  const ammoCap = state.rampage.active ? 40 : 5;
  let shoot = canShoot && s.fireCooldownSec <= 0 && s.ammoActive < ammoCap;
  if (shoot && cast(walls, mx, my, ca * 32, sa * 32) >= 0) shoot = false;
  if (state.rampage.active && !shoot && aim !== null && s.fireCooldownSec <= 0 && s.ammoActive < 40 &&
      Math.abs(angleDiff(aim - s.angle)) < 0.16 && cast(walls, mx, my, ca * 36, sa * 36) < 0) shoot = true;
  const result = { move: bestMove, turn: bestTurn, shoot };
  if (threat) result.telemetry = {
    mode: "evade", intentLabel: bestLethal ? "desperate dodge" : "bullet dodge", horizonSec: 0.8,
    candidates: [{ action: { move: bestMove, turn: bestTurn, shoot }, label: "chosen",
      points: [[s.x, s.y]], lethal: bestLethal, minClearancePx: Math.round(bestClear), hitAt: null, chosen: true }]
  };
  return result;
}
