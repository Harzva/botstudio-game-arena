export function init(config) {}
const TAU = Math.PI * 2;
function angDiff(a, b) { let d = a - b; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; }
function dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
function segInt(ax, ay, bx, by, cx, cy, dx, dy) {
  const r1 = bx - ax, r2 = by - ay, s1 = dx - cx, s2 = dy - cy;
  const den = r1 * s2 - r2 * s1; if (!den) return false;
  const t = ((cx - ax) * s2 - (cy - ay) * r2) / den;
  const u = ((cx - ax) * r2 - (cy - ay) * r1) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
function ptSegDist(px, py, w) {
  const vx = w.x2 - w.x1, vy = w.y2 - w.y1;
  const wx = px - w.x1, wy = py - w.y1;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? (wx * vx + wy * vy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = wx - vx * t, dy = wy - vy * t;
  return dx * dx + dy * dy;
}
function hasLOS(x1, y1, x2, y2, walls) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]; if (!w.intact) continue;
    if (segInt(x1, y1, x2, y2, w.x1, w.y1, w.x2, w.y2)) return false;
  }
  return true;
}
function rayWallDist(x, y, ang, walls) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const ex = x + dx * 800, ey = y + dy * 800;
  let best = 1e9, bw = null;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]; if (!w.intact) continue;
    const sx = w.x2 - w.x1, sy = w.y2 - w.y1;
    const den = dx * sy - dy * sx; if (!den) continue;
    const t = ((w.x1 - x) * sy - (w.y1 - y) * sx) / den;
    const u = ((w.x1 - x) * dy - (w.y1 - y) * dx) / den;
    if (t > 0 && t < best && u >= 0 && u <= 1) { best = t; bw = w; }
  }
  return { d: best, w: bw, x: x + dx * best, y: y + dy * best };
}
function bfsWaypoint(sx, sy, tx, ty, walls) {
  const scx = Math.max(0, Math.min(11, (sx / 80) | 0)), scy = Math.max(0, Math.min(7, (sy / 80) | 0));
  const tcx = Math.max(0, Math.min(11, (tx / 80) | 0)), tcy = Math.max(0, Math.min(7, (ty / 80) | 0));
  if (scx === tcx && scy === tcy) return { x: tx, y: ty };
  const blocked = new Set();
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i]; if (!w.intact) continue;
    const vert = Math.abs(w.x2 - w.x1) < Math.abs(w.y2 - w.y1);
    if (vert) {
      const gx = Math.round(w.x1 / 80); if (gx <= 0 || gx >= 12 || Math.abs(w.x1 - gx * 80) > 4) continue;
      const y0 = Math.min(w.y1, w.y2), y1 = Math.max(w.y1, w.y2);
      for (let cy = (y0 / 80) | 0; cy <= ((y1 - 1) / 80) | 0; cy++) if (cy >= 0 && cy < 8) blocked.add(((gx - 1) * 8 + cy) * 2);
    } else {
      const gy = Math.round(w.y1 / 80); if (gy <= 0 || gy >= 8 || Math.abs(w.y1 - gy * 80) > 4) continue;
      const x0 = Math.min(w.x1, w.x2), x1 = Math.max(w.x1, w.x2);
      for (let cx = (x0 / 80) | 0; cx <= ((x1 - 1) / 80) | 0; cx++) if (cx >= 0 && cx < 12) blocked.add((cx * 8 + (gy - 1)) * 2 + 1);
    }
  }
  const start = scx * 8 + scy, goal = tcx * 8 + tcy;
  const parent = new Int16Array(96).fill(-2); parent[start] = -1;
  const q = [start]; let head = 0;
  while (head < q.length) {
    const cur = q[head++]; if (cur === goal) break;
    const cx = (cur / 8) | 0, cy = cur % 8;
    // east
    if (cx < 11 && !blocked.has(cur * 2) && parent[cur + 8] === -2) { parent[cur + 8] = cur; q.push(cur + 8); }
    // west: edge key of west neighbor east = (cur-8)*2
    if (cx > 0 && !blocked.has((cur - 8) * 2) && parent[cur - 8] === -2) { parent[cur - 8] = cur; q.push(cur - 8); }
    // south
    if (cy < 7 && !blocked.has(cur * 2 + 1) && parent[cur + 1] === -2) { parent[cur + 1] = cur; q.push(cur + 1); }
    // north
    if (cy > 0 && !blocked.has((cur - 1) * 2 + 1) && parent[cur - 1] === -2) { parent[cur - 1] = cur; q.push(cur - 1); }
  }
  if (parent[goal] === -2) return { x: tx, y: ty };
  let cur = goal;
  while (parent[cur] !== start && parent[cur] >= 0) cur = parent[cur];
  const ncx = (cur / 8) | 0, ncy = cur % 8;
  return { x: ncx * 80 + 40, y: ncy * 80 + 40 };
}
export function decide(state) {
  const me = state.self, walls = state.walls || [], enemies = state.enemies || [];
  const bullets = state.bullets || [], pickups = state.pickups || [];
  const rampage = !!(state.rampage && state.rampage.active);
  const ammoCap = rampage ? 40 : 5;
  const mx = me.x, my = me.y;
  // ---- target selection ----
  let target = null, targetDist = 1e9, losTarget = null, losDist = 1e9;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i]; if (!e.alive) continue;
    const d = Math.sqrt(dist2(mx, my, e.x, e.y));
    if (d < targetDist) { targetDist = d; target = e; }
    if (d < 420 && d < losDist && hasLOS(mx, my, e.x, e.y, walls)) { losDist = d; losTarget = e; }
  }
  let pickup = null, pickupDist = 1e9;
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i];
    const want = p.kind === 'shield' ? me.shieldCharges < 1 : me.rapidFireSec < 1;
    if (!want && pickupDist < 9999) continue;
    const d = Math.sqrt(dist2(mx, my, p.x, p.y));
    if (d < pickupDist) { pickupDist = d; pickup = p; }
  }
  const goPickup = pickup && (pickupDist < 130 || (!losTarget && pickupDist < 230 && targetDist > 260));
  const goalX = goPickup ? pickup.x : target ? target.x : 480;
  const goalY = goPickup ? pickup.y : target ? target.y : 320;
  const wp = goPickup || !target ? { x: goalX, y: goalY } : bfsWaypoint(mx, my, goalX, goalY, walls);
  // if we have LOS, waypoint is enemy itself (handled by BFS same/next logic via direct)
  const useWP = losTarget ? { x: losTarget.x, y: losTarget.y } : wp;
  // ---- bullet future prediction (with bounces) ----
  const STEPS = 10, DT = 0.08;
  const bFut = []; // per step: flat [x,y,canKill,...]
  const simB = [];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (dist2(mx, my, b.x, b.y) > 380 * 380 && b.ownerId !== me.id) continue;
    simB.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, can: (b.bounces >= 1 || b.ageSec >= 0.18 || b.ownerId !== me.id), own: b.ownerId === me.id, age: b.ageSec, bnc: b.bounces });
  }
  for (let s = 0; s < STEPS; s++) {
    const arr = [];
    for (let i = 0; i < simB.length; i++) {
      const b = simB[i];
      const nx = b.x + b.vx * DT, ny = b.y + b.vy * DT;
      let hit = null;
      for (let j = 0; j < walls.length; j++) {
        const w = walls[j]; if (!w.intact) continue;
        if (segInt(b.x, b.y, nx, ny, w.x1, w.y1, w.x2, w.y2)) { hit = w; break; }
      }
      if (hit) {
        const vert = Math.abs(hit.x2 - hit.x1) < Math.abs(hit.y2 - hit.y1);
        if (vert) b.vx = -b.vx; else b.vy = -b.vy;
        b.bnc++; b.can = true;
        b.x += b.vx * DT * 0.5; b.y += b.vy * DT * 0.5;
      } else { b.x = nx; b.y = ny; }
      if (b.x < 4) { b.x = 4; b.vx = Math.abs(b.vx); b.can = true; }
      if (b.x > 956) { b.x = 956; b.vx = -Math.abs(b.vx); b.can = true; }
      if (b.y < 4) { b.y = 4; b.vy = Math.abs(b.vy); b.can = true; }
      if (b.y > 636) { b.y = 636; b.vy = -Math.abs(b.vy); b.can = true; }
      const canKill = b.can && !(b.own && b.bnc === 0 && b.age + (s + 1) * DT < 0.18);
      arr.push(b.x, b.y, canKill ? 1 : 0);
    }
    bFut.push(arr);
  }
  // ---- candidate movement scoring ----
  let best = null, bestScore = -1e18;
  const cands = [];
  const desiredAng = Math.atan2(useWP.y - my, useWP.x - mx);
  for (let mv = -1; mv <= 1; mv++) for (let tn = -1; tn <= 1; tn++) {
    let x = mx, y = my, a = me.angle;
    let minWall = 999, minBullet = 999, lethal = false, wallHit = false;
    const pts = [[x, y]];
    for (let s = 0; s < STEPS; s++) {
      a += tn * 3.6 * DT;
      const sp = mv > 0 ? 150 : mv < 0 ? -100 : 0;
      x += Math.cos(a) * sp * DT; y += Math.sin(a) * sp * DT;
      x = x < 16 ? 16 : x > 944 ? 944 : x; y = y < 16 ? 16 : y > 624 ? 624 : y;
      if (s % 2 === 1 || s === STEPS - 1) pts.push([x, y]);
      for (let j = 0; j < walls.length; j++) {
        const w = walls[j]; if (!w.intact) continue;
        const d2 = ptSegDist(x, y, w);
        if (d2 < minWall * minWall) minWall = Math.sqrt(d2);
        if (d2 < 15 * 15) wallHit = true;
      }
      const arr = bFut[s];
      for (let i = 0; i < arr.length; i += 3) {
        if (!arr[i + 2]) continue;
        const d2 = dist2(x, y, arr[i], arr[i + 1]);
        if (d2 < minBullet * minBullet) minBullet = Math.sqrt(d2);
        if (d2 < 18 * 18) lethal = true;
      }
    }
    const wpDist = Math.sqrt(dist2(x, y, useWP.x, useWP.y));
    const goalDist = Math.sqrt(dist2(x, y, goalX, goalY));
    let score = -wpDist * 2.2 - goalDist * 0.35;
    score += Math.min(minWall, 60) * 0.6 + Math.min(minBullet, 80) * 1.2;
    if (minWall < 28) score -= (28 - minWall) * 9;
    if (minBullet < 45) score -= (45 - minBullet) * 14;
    if (lethal) score -= 100000;
    if (wallHit) score -= 60000;
    // face waypoint / target
    score += Math.cos(angDiff(a, desiredAng)) * 6;
    if (losTarget) score += Math.cos(angDiff(a, Math.atan2(losTarget.y - my, losTarget.x - mx))) * 4;
    if (mv < 0) score -= 3;
    if (tn !== 0) score -= 0.5;
    const cand = { move: mv, turn: tn, shoot: false, label: `m${mv}t${tn}`, points: pts, lethal: lethal || wallHit, minClearancePx: Math.min(minWall, minBullet), hitAt: lethal ? pts[pts.length - 1] : null, chosen: false, score };
    cands.push(cand);
    if (score > bestScore) { bestScore = score; best = cand; }
  }
  if (best) best.chosen = true;
  const danger = best && best.lethal === false && cands.some(c => c.lethal);
  const anyLethal = cands.some(c => c.lethal);
  // ---- shooting ----
  let shoot = false, aimAng = null, mode = 'roam';
  const canFire = me.fireCooldownSec <= 0 && me.ammoActive < ammoCap;
  if (canFire && losTarget) {
    aimAng = Math.atan2(losTarget.y - my, losTarget.x - mx);
    const diff = Math.abs(angDiff(me.angle, aimAng));
    const tol = Math.max(0.035, Math.atan2(11, Math.max(30, losDist))) * (rampage ? 1.5 : 1);
    const rw = rayWallDist(mx + Math.cos(aimAng) * 20, my + Math.sin(aimAng) * 20, aimAng, walls);
    const wallD = rw.d;
    const safe = wallD > losDist - 10 && !(wallD < 42 && losDist > wallD);
    if (diff < tol && safe) { shoot = true; mode = 'snipe'; }
    else if (rampage && losDist < 170 && diff < 0.28 && safe) { shoot = true; mode = 'snipe'; }
  }
  if (!shoot && canFire && target && !losTarget) {
    // 1-bounce bank shot: mirror target across each wall line
    let bestBank = null, bestBankDiff = 1e9;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i]; if (!w.intact) continue;
      const vert = Math.abs(w.x2 - w.x1) < Math.abs(w.y2 - w.y1);
      let mirX, mirY;
      if (vert) { mirX = 2 * w.x1 - target.x; mirY = target.y; }
      else { mirX = target.x; mirY = 2 * w.y1 - target.y; }
      if (mirX < -100 || mirX > 1060 || mirY < -100 || mirY > 740) continue;
      const ang = Math.atan2(mirY - my, mirX - mx);
      const rw = rayWallDist(mx + Math.cos(ang) * 20, my + Math.sin(ang) * 20, ang, walls);
      if (!rw.w || rw.w !== w) continue;
      if (rw.d < 55) continue; // avoid rebound into self
      const bx = rw.x, by = rw.y;
      if (!hasLOS(mx, my, bx, by, walls)) continue;
      if (!hasLOS(bx, by, target.x, target.y, walls)) continue;
      const diff = Math.abs(angDiff(me.angle, ang));
      if (diff < bestBankDiff) { bestBankDiff = diff; bestBank = ang; }
    }
    if (bestBank !== null) {
      aimAng = bestBank;
      const tol = Math.max(0.03, Math.atan2(10, Math.max(40, targetDist)));
      if (bestBankDiff < tol) { shoot = true; mode = 'snipe'; }
    }
  }
  if (!shoot && rampage && canFire && target && targetDist < 220) {
    const ang = Math.atan2(target.y - my, target.x - mx);
    if (Math.abs(angDiff(me.angle, ang)) < 0.35 && hasLOS(mx, my, target.x, target.y, walls)) { shoot = true; mode = 'snipe'; }
  }
  if (anyLethal && best && !best.lethal) mode = 'evade';
  else if (!shoot) mode = goPickup ? 'pickup' : target ? 'hunt' : 'roam';
  // if best turn is badly misaligned to a firing solution, nudge turn toward aim
  let outTurn = best ? best.turn : 0, outMove = best ? best.move : 0;
  if (shoot && aimAng !== null && !anyLethal) {
    const d = angDiff(aimAng, me.angle);
    outTurn = d > 0.02 ? 1 : d < -0.02 ? -1 : 0;
    if (Math.abs(d) > 0.5) outMove = 0;
  }
  // point-blank wall guard: never shoot if wall <38px ahead and no enemy before it
  if (shoot) {
    const rw = rayWallDist(mx + Math.cos(me.angle) * 20, my + Math.sin(me.angle) * 20, me.angle, walls);
    if (rw.d < 38) {
      let enemyBefore = false;
      if (losTarget) { const ea = Math.atan2(losTarget.y - my, losTarget.x - mx); if (Math.abs(angDiff(ea, me.angle)) < 0.1 && losDist < rw.d) enemyBefore = true; }
      if (!enemyBefore) shoot = false;
    }
  }
  return {
    move: outMove, turn: outTurn, shoot,
    telemetry: {
      mode, intentLabel: mode === 'evade' ? 'dodge!' : mode === 'snipe' ? 'fire!' : mode === 'pickup' ? 'get pickup' : mode === 'hunt' ? 'hunt' : 'roam',
      horizonSec: 0.8,
      candidates: cands.map(c => ({ action: { move: c.move, turn: c.turn, shoot: false }, label: c.label, points: c.points, lethal: c.lethal, minClearancePx: Math.round(c.minClearancePx), hitAt: c.hitAt, chosen: c === best }))
    }
  };
}
