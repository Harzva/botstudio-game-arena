// Deterministic 60fps Tank Trouble Physics Engine (botstudio.arena-replay/1)
// Zero external dependencies; bit-reproducible given identical seed and bot decisions.

export const ARENA_CONFIG = Object.freeze({
  arenaWidth: 960,
  arenaHeight: 640,
  cellSize: 80,            // 12 x 8 grid
  wallThickness: 8,
  dt: 1 / 60,
  tickRate: 60,
  tankRadius: 14,
  barrelLength: 20,
  maxForwardSpeed: 150,
  maxReverseSpeed: 100,
  turnRate: 3.6,
  bulletSpeed: 320,
  bulletRadius: 3.5,
  bulletTtlSec: 7.0,
  bulletMaxBounces: 8,
  normalAmmoCap: 5,
  rampageAmmoCap: 40,
  normalFireCooldown: 0.25,
  rampageFireCooldown: 0.12,
  rapidFireCooldown: 0.10,
  rapidFireDurationSec: 6.0,
  selfHitGraceSec: 0.18,
  rampageTimeTriggerSec: 45.0,
  wallCollapseIntervalSec: 2.6,
  wallCollapseWarnSec: 1.0,
  maxMatchSec: 110.0,
  pickupSpawnIntervalSec: 11.0,
  maxPickups: 2,
});

export function round1(v) {
  return Math.round(v * 10) / 10;
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}

export function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/**
 * Deterministic xorshift32 PRNG.
 */
export function createRng(seed) {
  let state = (seed >>> 0) || 0x9e3779b9;
  return {
    nextUint32() {
      let x = state;
      x ^= (x << 13) >>> 0;
      x ^= (x >>> 17) >>> 0;
      x ^= (x << 5) >>> 0;
      state = x >>> 0;
      return state;
    },
    next() {
      return this.nextUint32() / 4294967296;
    },
    int(min, maxExclusive) {
      return min + (this.nextUint32() % (maxExclusive - min));
    },
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = this.nextUint32() % (i + 1);
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    },
    getState() {
      return state;
    },
  };
}

/**
 * Generate a connected 12x8 maze with ~24% internal walls removed for loops/ricochets,
 * plus 10 fair well-separated spawns (pairwise BFS distance >= 3).
 */
export function generateMaze(seed, config = ARENA_CONFIG) {
  const rng = createRng(seed ^ 0x51f15e5d);
  const cols = Math.round(config.arenaWidth / config.cellSize);
  const rows = Math.round(config.arenaHeight / config.cellSize);
  const cs = config.cellSize;

  // Track walls between adjacent cells:
  // vWalls[r][c] is vertical wall between (c-1, r) and (c, r), c in 0..cols
  // hWalls[r][c] is horizontal wall between (c, r-1) and (c, r), r in 0..rows
  const vWalls = Array.from({ length: rows }, () => Array(cols + 1).fill(true));
  const hWalls = Array.from({ length: rows + 1 }, () => Array(cols).fill(true));

  // Randomized DFS spanning tree (guaranteed 100% connectivity)
  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
  const stack = [[rng.int(0, cols), rng.int(0, rows)]];
  visited[stack[0][1]][stack[0][0]] = true;

  const dirs = [
    [0, -1, 'N'],
    [1, 0, 'E'],
    [0, 1, 'S'],
    [-1, 0, 'W'],
  ];

  while (stack.length > 0) {
    const [cx, cy] = stack[stack.length - 1];
    const neighbors = [];
    for (const [dx, dy, dir] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx >= 0 && nx < cols && ny >= 0 && ny < rows && !visited[ny][nx]) {
        neighbors.push([nx, ny, dir]);
      }
    }
    if (neighbors.length === 0) {
      stack.pop();
      continue;
    }
    const [nx, ny, dir] = neighbors[rng.int(0, neighbors.length)];
    if (dir === 'N') hWalls[cy][cx] = false;
    else if (dir === 'S') hWalls[cy + 1][cx] = false;
    else if (dir === 'W') vWalls[cy][cx] = false;
    else if (dir === 'E') vWalls[cy][cx + 1] = false;
    visited[ny][nx] = true;
    stack.push([nx, ny]);
  }

  // Braid ~26% of remaining internal walls to create loops, tactical corridors, and long ricochet alleys
  const internalCandidates = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 1; c < cols; c++) {
      if (vWalls[r][c]) internalCandidates.push({ kind: 'v', r, c });
    }
  }
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) internalCandidates.push({ kind: 'h', r, c });
    }
  }
  rng.shuffle(internalCandidates);
  const removeCount = Math.floor(internalCandidates.length * 0.26);
  for (let i = 0; i < removeCount; i++) {
    const w = internalCandidates[i];
    if (w.kind === 'v') vWalls[w.r][w.c] = false;
    else hWalls[w.r][w.c] = false;
  }

  // Build wall segments (keep each cell edge as an individual segment for internal walls
  // so progressive wall collapse removes crisp single-cell segments; merge perimeter borders into 4 walls)
  const walls = [];
  let nextId = 0;

  // Perimeter walls (4 full borders, perimeter: true, never collapse)
  walls.push({ id: nextId++, x1: 0, y1: 0, x2: cols * cs, y2: 0, perimeter: true, intact: true });
  walls.push({ id: nextId++, x1: cols * cs, y1: 0, x2: cols * cs, y2: rows * cs, perimeter: true, intact: true });
  walls.push({ id: nextId++, x1: cols * cs, y1: rows * cs, x2: 0, y2: rows * cs, perimeter: true, intact: true });
  walls.push({ id: nextId++, x1: 0, y1: rows * cs, x2: 0, y2: 0, perimeter: true, intact: true });

  // Internal vertical segments
  for (let r = 0; r < rows; r++) {
    for (let c = 1; c < cols; c++) {
      if (vWalls[r][c]) {
        walls.push({
          id: nextId++,
          x1: c * cs,
          y1: r * cs,
          x2: c * cs,
          y2: (r + 1) * cs,
          perimeter: false,
          intact: true,
        });
      }
    }
  }

  // Internal horizontal segments
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) {
        walls.push({
          id: nextId++,
          x1: c * cs,
          y1: r * cs,
          x2: (c + 1) * cs,
          y2: r * cs,
          perimeter: false,
          intact: true,
        });
      }
    }
  }

  // Compute BFS distance matrix on cells to pick 10 well-spaced spawn cells
  const cellCount = cols * rows;
  const adj = Array.from({ length: cellCount }, () => []);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (r > 0 && !hWalls[r][c]) adj[idx].push((r - 1) * cols + c);
      if (r < rows - 1 && !hWalls[r + 1][c]) adj[idx].push((r + 1) * cols + c);
      if (c > 0 && !vWalls[r][c]) adj[idx].push(r * cols + (c - 1));
      if (c < cols - 1 && !vWalls[r][c + 1]) adj[idx].push(r * cols + (c + 1));
    }
  }

  function bfsDistances(startIdx) {
    const dist = new Int16Array(cellCount).fill(-1);
    const q = new Int16Array(cellCount);
    let head = 0;
    let tail = 0;
    dist[startIdx] = 0;
    q[tail++] = startIdx;
    while (head < tail) {
      const u = q[head++];
      const du = dist[u];
      for (const v of adj[u]) {
        if (dist[v] === -1) {
          dist[v] = du + 1;
          q[tail++] = v;
        }
      }
    }
    return dist;
  }

  const distAll = Array.from({ length: cellCount }, (_, i) => bfsDistances(i));

  // Greedy farthest-point sampling for 10 spawn cells (guarantees max separation & BFS dist >= 3)
  const spawnCells = [rng.int(0, cellCount)];
  while (spawnCells.length < 10) {
    let bestCell = -1;
    let bestMinDist = -1;
    let bestEuclid = -1;
    const order = Array.from({ length: cellCount }, (_, i) => i);
    rng.shuffle(order);
    for (const cIdx of order) {
      if (spawnCells.includes(cIdx)) continue;
      const cx = cIdx % cols;
      const cy = Math.floor(cIdx / cols);
      let minBfs = 9999;
      let minEuc = 9999;
      for (const sIdx of spawnCells) {
        const d = distAll[sIdx][cIdx];
        if (d < minBfs) minBfs = d;
        const sx = sIdx % cols;
        const sy = Math.floor(sIdx / cols);
        const e = Math.hypot(cx - sx, cy - sy);
        if (e < minEuc) minEuc = e;
      }
      if (minBfs > bestMinDist || (minBfs === bestMinDist && minEuc > bestEuclid)) {
        bestMinDist = minBfs;
        bestEuclid = minEuc;
        bestCell = cIdx;
      }
    }
    spawnCells.push(bestCell);
  }

  const centerX = config.arenaWidth / 2;
  const centerY = config.arenaHeight / 2;
  const spawns = spawnCells.map((cIdx) => {
    const c = cIdx % cols;
    const r = Math.floor(cIdx / cols);
    const x = (c + 0.5) * cs;
    const y = (r + 0.5) * cs;
    // Face generally toward arena center with slight deterministic jitter
    const baseAngle = Math.atan2(centerY - y, centerX - x);
    const angle = baseAngle + (rng.next() - 0.5) * 0.6;
    return { x, y, angle, cellX: c, cellY: r };
  });

  // Deterministic collapse order for internal walls (prefer central walls first for exciting 1v1!)
  const internalWallIds = walls
    .filter((w) => !w.perimeter)
    .map((w) => {
      const mx = (w.x1 + w.x2) / 2;
      const my = (w.y1 + w.y2) / 2;
      const distCenter = Math.hypot(mx - centerX, my - centerY);
      return { id: w.id, score: distCenter + (rng.next() - 0.5) * 140 };
    })
    .sort((a, b) => a.score - b.score)
    .map((x) => x.id);

  return {
    cols,
    rows,
    walls,
    spawns,
    internalWallIds,
    adj,
    isConnected: distAll[0].every((d) => d >= 0),
  };
}

/**
 * Closest point on segment AB to point P.
 */
export function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { x: x1, y: y1, t: 0 };
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return { x: x1 + t * dx, y: y1 + t * dy, t };
}

/**
 * Resolve tank circle (R = tankRadius) against all intact capsule walls (halfThick = wallThickness/2).
 */
export function resolveTankWalls(tank, walls, config = ARENA_CONFIG) {
  const minDist = config.tankRadius + config.wallThickness / 2;
  const minDistSq = minDist * minDist;

  for (let iter = 0; iter < 4; iter++) {
    let pushed = false;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!w.intact) continue;
      const cp = closestPointOnSegment(tank.x, tank.y, w.x1, w.y1, w.x2, w.y2);
      const dx = tank.x - cp.x;
      const dy = tank.y - cp.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < minDistSq) {
        const dist = Math.sqrt(distSq);
        if (dist > 1e-6) {
          const overlap = minDist - dist;
          tank.x += (dx / dist) * overlap;
          tank.y += (dy / dist) * overlap;
        } else {
          // Exact center overlap: push along wall perpendicular toward arena center
          const wx = w.x2 - w.x1;
          const wy = w.y2 - w.y1;
          const wLen = Math.hypot(wx, wy) || 1;
          let nx = -wy / wLen;
          let ny = wx / wLen;
          if ((config.arenaWidth / 2 - tank.x) * nx + (config.arenaHeight / 2 - tank.y) * ny < 0) {
            nx = -nx;
            ny = -ny;
          }
          tank.x += nx * minDist;
          tank.y += ny * minDist;
        }
        pushed = true;
      }
    }
    if (!pushed) break;
  }

  // Hard clamp inside outer bounds
  const margin = config.tankRadius + config.wallThickness / 2;
  if (tank.x < margin) tank.x = margin;
  if (tank.x > config.arenaWidth - margin) tank.x = config.arenaWidth - margin;
  if (tank.y < margin) tank.y = margin;
  if (tank.y > config.arenaHeight - margin) tank.y = config.arenaHeight - margin;
}

/**
 * Exact ray-vs-circle intersection for ray P(t) = P0 + t*D, t in [0, 1].
 * Returns smallest t in [0, 1] where ray enters circle (center C, radius R), or null.
 */
function rayCircleHit(px, py, dx, dy, cx, cy, R) {
  const fx = px - cx;
  const fy = py - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) return null;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - R * R;

  // If already slightly inside circle and moving deeper into it, report t = 0
  if (c <= 0) {
    if (b < 0) {
      const dist = Math.hypot(fx, fy) || 1;
      return { t: 0, nx: fx / dist, ny: fy / dist };
    }
    return null;
  }

  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(disc);
  const t = (-b - sqrtDisc) / (2 * a);
  if (t >= 0 && t <= 1) {
    const hx = px + t * dx;
    const hy = py + t * dy;
    const nx = (hx - cx) / R;
    const ny = (hy - cy) / R;
    return { t, nx, ny };
  }
  return null;
}

/**
 * Exact ray-vs-capsule intersection for moving circle against wall segment AB with combined radius R.
 * Returns { t, nx, ny, hitX, hitY } or null.
 */
export function rayCapsuleHit(px, py, dx, dy, x1, y1, x2, y2, R) {
  const wx = x2 - x1;
  const wy = y2 - y1;
  const segLen = Math.hypot(wx, wy);
  if (segLen < 1e-9) {
    const hit = rayCircleHit(px, py, dx, dy, x1, y1, R);
    if (!hit) return null;
    return { ...hit, hitX: px + hit.t * dx, hitY: py + hit.t * dy };
  }

  const ux = wx / segLen;
  const uy = wy / segLen;
  // Unit normal to segment
  const nx0 = -uy;
  const ny0 = ux;

  let best = null;

  // 1) Check the two flat side slabs offset by +R and -R along normal
  const denom = dx * nx0 + dy * ny0;
  const signedDist0 = (px - x1) * nx0 + (py - y1) * ny0;

  if (Math.abs(denom) > 1e-12) {
    // Only consider approaching the side from outside (or slightly penetrated moving inward)
    for (const side of [1, -1]) {
      const nx = side * nx0;
      const ny = side * ny0;
      const dDotN = dx * nx + dy * ny;
      if (dDotN >= -1e-12) continue; // moving parallel or away from this face

      const targetDist = side * R;
      const t = (targetDist - signedDist0) / denom;
      if (t >= -1e-6 && t <= 1) {
        const tc = t < 0 ? 0 : t;
        // If t < 0 only accept if currently slightly penetrating this face
        if (t < 0 && Math.abs(signedDist0) > R + 0.5) continue;
        const hx = px + tc * dx;
        const hy = py + tc * dy;
        const proj = (hx - x1) * ux + (hy - y1) * uy;
        if (proj >= 0 && proj <= segLen) {
          if (!best || tc < best.t) {
            best = { t: tc, nx, ny, hitX: hx, hitY: hy };
          }
        }
      }
    }
  }

  // 2) Check the two circular end-caps at A and B
  const capA = rayCircleHit(px, py, dx, dy, x1, y1, R);
  if (capA && (!best || capA.t < best.t)) {
    best = { ...capA, hitX: px + capA.t * dx, hitY: py + capA.t * dy };
  }
  const capB = rayCircleHit(px, py, dx, dy, x2, y2, R);
  if (capB && (!best || capB.t < best.t)) {
    best = { ...capB, hitX: px + capB.t * dx, hitY: py + capB.t * dy };
  }

  return best;
}

/**
 * Advance a single bullet by `dt` using recursive ray-swept CCD against intact walls.
 * Mutates `bullet` (x, y, vx, vy, bounces, ageSec, ricochetHistory, trail) and returns
 * an array of sub-segments traveled during this step: [{ x0, y0, x1, y1, bouncesBefore }]
 * so bullet-vs-tank CCD can check every sub-segment accurately.
 */
export function stepBulletCCD(bullet, walls, dt, tick, timeSec, config = ARENA_CONFIG, recordHistory = true) {
  const combinedR = config.bulletRadius + config.wallThickness / 2;
  const segments = [];
  let tRem = dt;
  let subSteps = 0;

  while (tRem > 1e-7 && subSteps < 6) {
    subSteps++;
    const x0 = bullet.x;
    const y0 = bullet.y;
    const dx = bullet.vx * tRem;
    const dy = bullet.vy * tRem;

    let earliest = null;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!w.intact) continue;
      // Fast AABB reject
      const minX = Math.min(w.x1, w.x2) - combinedR - 2;
      const maxX = Math.max(w.x1, w.x2) + combinedR + 2;
      const minY = Math.min(w.y1, w.y2) - combinedR - 2;
      const maxY = Math.max(w.y1, w.y2) + combinedR + 2;
      if (Math.max(x0, x0 + dx) < minX || Math.min(x0, x0 + dx) > maxX ||
          Math.max(y0, y0 + dy) < minY || Math.min(y0, y0 + dy) > maxY) {
        continue;
      }
      const hit = rayCapsuleHit(x0, y0, dx, dy, w.x1, w.y1, w.x2, w.y2, combinedR);
      if (hit && (!earliest || hit.t < earliest.t)) {
        earliest = { ...hit, wallId: w.id };
      }
    }

    if (!earliest) {
      bullet.x = x0 + dx;
      bullet.y = y0 + dy;
      segments.push({ x0, y0, x1: bullet.x, y1: bullet.y, bouncesBefore: bullet.bounces });
      tRem = 0;
      break;
    }

    const hitX = earliest.hitX;
    const hitY = earliest.hitY;
    segments.push({ x0, y0, x1: hitX, y1: hitY, bouncesBefore: bullet.bounces });

    // Reflect velocity: v' = v - 2(v·n)n
    const vDotN = bullet.vx * earliest.nx + bullet.vy * earliest.ny;
    if (vDotN < 0) {
      bullet.vx -= 2 * vDotN * earliest.nx;
      bullet.vy -= 2 * vDotN * earliest.ny;
    }

    // Push slightly off wall normal to avoid sticking
    bullet.x = hitX + earliest.nx * 0.05;
    bullet.y = hitY + earliest.ny * 0.05;
    bullet.bounces++;

    if (recordHistory) {
      const hitTime = round3(timeSec - tRem + earliest.t * tRem);
      bullet.ricochetHistory.push({
        tick,
        t: hitTime,
        x: round1(hitX),
        y: round1(hitY),
        nx: round3(earliest.nx),
        ny: round3(earliest.ny),
        bounceIndex: bullet.bounces,
        wallId: earliest.wallId,
      });
      bullet.trail.push([round1(hitX), round1(hitY)]);
    }

    tRem *= Math.max(0, 1 - earliest.t);

    if (bullet.bounces > config.bulletMaxBounces) {
      bullet.expired = true;
      break;
    }
  }

  bullet.ageSec += dt;
  if (bullet.ageSec >= config.bulletTtlSec) {
    bullet.expired = true;
  }
  return segments;
}

/**
 * Continuous check: does a bullet segment (x0,y0)->(x1,y1) hit tank circle (tx,ty,R)?
 */
function bulletSegmentHitsTank(x0, y0, x1, y1, tx, ty, hitRadius) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const hit = rayCircleHit(x0, y0, dx, dy, tx, ty, hitRadius);
  if (hit) {
    return { t: hit.t, x: x0 + hit.t * dx, y: y0 + hit.t * dy };
  }
  // Also check if start point is already inside
  const distSq = (x0 - tx) * (x0 - tx) + (y0 - ty) * (y0 - ty);
  if (distSq <= hitRadius * hitRadius) {
    return { t: 0, x: x0, y: y0 };
  }
  return null;
}

/**
 * Compute spawn muzzle point and check if a bullet would immediately clip an intact wall.
 */
function computeMuzzle(tank, config = ARENA_CONFIG) {
  const cos = Math.cos(tank.angle);
  const sin = Math.sin(tank.angle);
  return {
    x: tank.x + cos * config.barrelLength,
    y: tank.y + sin * config.barrelLength,
    vx: cos * config.bulletSpeed,
    vy: sin * config.bulletSpeed,
  };
}

/**
 * TankMatchEngine: deterministic tick-by-tick physics simulation.
 */
export class TankMatchEngine {
  constructor({
    seed,
    participants,
    matchId = `tank_seed_${seed}`,
    tournamentId = 'ep01_tank',
    seatRotation = 0,
    config = ARENA_CONFIG,
  }) {
    this.seed = seed >>> 0;
    this.matchId = matchId;
    this.tournamentId = tournamentId;
    this.config = config;
    this.rng = createRng(this.seed);
    this.maze = generateMaze(this.seed, config);
    this.walls = this.maze.walls.map((w) => ({ ...w }));
    this.wallById = new Map(this.walls.map((w) => [w.id, w]));
    this.collapseQueue = [...this.maze.internalWallIds];
    this.collapseSchedule = [];

    this.tick = 0;
    this.timeSec = 0;
    this.nextBulletSeq = 1;
    this.nextPickupSeq = 1;

    this.rampage = {
      active: false,
      activatedTick: null,
      nextCollapseWallId: null,
      nextCollapseWarnTick: null,
      nextCollapseTick: null,
    };

    this.nextPickupTick = Math.round(config.pickupSpawnIntervalSec * config.tickRate);

    // Initialize tanks using rotated spawns for seat fairness
    const n = participants.length;
    this.participants = participants.map((p, idx) => ({ ...p, seat: idx }));
    this.tanks = this.participants.map((p, idx) => {
      const spawn = this.maze.spawns[(idx + seatRotation) % this.maze.spawns.length];
      return {
        id: p.id,
        seat: idx,
        x: spawn.x,
        y: spawn.y,
        angle: spawn.angle,
        alive: true,
        fireCooldownSec: 0,
        rapidFireSec: 0,
        shieldCharges: 0,
        lastDecision: { move: 0, turn: 0, shoot: false },
        kills: 0,
        ricochetKills: 0,
        maxBounceKill: 0,
        selfKills: 0,
        shotsFired: 0,
        deathTick: null,
        eliminationReason: null,
      };
    });

    this.bullets = [];
    this.pickups = [];
    this.events = [];
    this.frames = [];
    this.telemetryLog = new Map(); // tick -> Map(tankId -> telemetry)
    this.finished = false;
    this.winnerId = null;
    this.peakBullets = 0;
  }

  getAliveTanks() {
    return this.tanks.filter((t) => t.alive);
  }

  getStaticConfig() {
    return {
      arenaWidth: this.config.arenaWidth,
      arenaHeight: this.config.arenaHeight,
      cellSize: this.config.cellSize,
      wallThickness: this.config.wallThickness,
      dt: this.config.dt,
      tankRadius: this.config.tankRadius,
      barrelLength: this.config.barrelLength,
      maxForwardSpeed: this.config.maxForwardSpeed,
      maxReverseSpeed: this.config.maxReverseSpeed,
      turnRate: this.config.turnRate,
      bulletSpeed: this.config.bulletSpeed,
      bulletRadius: this.config.bulletRadius,
      bulletTtlSec: this.config.bulletTtlSec,
      bulletMaxBounces: this.config.bulletMaxBounces,
      normalAmmoCap: this.config.normalAmmoCap,
      normalFireCooldown: this.config.normalFireCooldown,
      rampageFireCooldown: this.config.rampageFireCooldown,
      selfHitGraceSec: this.config.selfHitGraceSec,
    };
  }

  /**
   * Build deterministic TankWorldState for a given alive tank.
   */
  buildWorldState(tankId) {
    const selfTank = this.tanks.find((t) => t.id === tankId);
    const ammoActive = this.bullets.reduce((acc, b) => acc + (b.ownerId === tankId ? 1 : 0), 0);
    const tickSeed = ((this.seed ^ (this.tick * 2654435761) ^ (selfTank.seat * 1597334677)) >>> 0);

    return {
      tick: this.tick,
      timeSec: round3(this.timeSec),
      rngSeed: tickSeed,
      rampage: {
        active: this.rampage.active,
        nextCollapseWallId: this.rampage.nextCollapseWallId,
        nextCollapseInSec:
          this.rampage.nextCollapseTick !== null
            ? round2(Math.max(0, (this.rampage.nextCollapseTick - this.tick) * this.config.dt))
            : null,
      },
      walls: this.walls.map((w) => ({
        id: w.id,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        intact: w.intact,
      })),
      self: {
        id: selfTank.id,
        x: round2(selfTank.x),
        y: round2(selfTank.y),
        angle: round3(selfTank.angle),
        ammoActive,
        fireCooldownSec: round3(selfTank.fireCooldownSec),
        rapidFireSec: round2(selfTank.rapidFireSec),
        shieldCharges: selfTank.shieldCharges,
      },
      enemies: this.tanks
        .filter((t) => t.id !== tankId)
        .map((t) => ({
          id: t.id,
          x: round2(t.x),
          y: round2(t.y),
          angle: round3(t.angle),
          alive: t.alive,
        })),
      bullets: this.bullets.map((b) => ({
        id: b.id,
        ownerId: b.ownerId,
        x: round2(b.x),
        y: round2(b.y),
        vx: round2(b.vx),
        vy: round2(b.vy),
        bounces: b.bounces,
        ageSec: round3(b.ageSec),
        ttlSec: round3(Math.max(0, this.config.bulletTtlSec - b.ageSec)),
      })),
      pickups: this.pickups.map((p) => ({
        id: p.id,
        kind: p.kind,
        x: round1(p.x),
        y: round1(p.y),
      })),
    };
  }

  /**
   * Eliminate a tank externally (e.g. 3-strike CPU timeout / OOM TKO).
   */
  eliminateTankTKO(tankId, reason = 'CPU_TIMEOUT') {
    const tank = this.tanks.find((t) => t.id === tankId);
    if (!tank || !tank.alive) return;
    tank.alive = false;
    tank.deathTick = this.tick;
    tank.eliminationReason = reason;
    this.events.push({
      tick: this.tick,
      t: round2(this.timeSec),
      type: 'tko',
      victimId: tank.id,
      reason,
    });
  }

  /**
   * Advance the match by 1 fixed tick (1/60s) given map of decisions: { [tankId]: { move, turn, shoot, telemetry? } }.
   */
  step(decisionsById = {}) {
    if (this.finished) return;

    const dt = this.config.dt;
    this.tick++;
    this.timeSec = this.tick * dt;

    // 1. Check Sudden Death Rampage trigger (alive <= 2 or timeSec >= 45s)
    const aliveNow = this.getAliveTanks();
    if (!this.rampage.active && (aliveNow.length <= 2 || this.timeSec >= this.config.rampageTimeTriggerSec)) {
      this.rampage.active = true;
      this.rampage.activatedTick = this.tick;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'rampage_start',
        aliveCount: aliveNow.length,
        aliveIds: aliveNow.map((t) => t.id),
      });
      this._scheduleNextWallCollapse(this.tick + 30); // first warning 0.5s after rampage starts
    }

    // 2. Process scheduled wall collapse warning & dissolution
    if (this.rampage.active && this.rampage.nextCollapseWallId !== null) {
      if (this.tick === this.rampage.nextCollapseWarnTick) {
        this.events.push({
          tick: this.tick,
          t: round2(this.timeSec),
          type: 'wall_collapse_warn',
          wallId: this.rampage.nextCollapseWallId,
        });
      }
      if (this.tick >= this.rampage.nextCollapseTick) {
        const wall = this.wallById.get(this.rampage.nextCollapseWallId);
        if (wall && wall.intact && !wall.perimeter) {
          wall.intact = false;
          this.collapseSchedule.push({
            wallId: wall.id,
            warnTick: this.rampage.nextCollapseWarnTick,
            collapseTick: this.tick,
          });
          this.events.push({
            tick: this.tick,
            t: round2(this.timeSec),
            type: 'wall_collapse',
            wallId: wall.id,
          });
        }
        this._scheduleNextWallCollapse(
          this.tick + Math.round((this.config.wallCollapseIntervalSec - this.config.wallCollapseWarnSec) * this.config.tickRate)
        );
      }
    }

    // 3. Apply tank movement, turning, and shooting in deterministic seat order
    const tickTelemetry = new Map();
    for (let i = 0; i < this.tanks.length; i++) {
      const tank = this.tanks[i];
      if (!tank.alive) continue;

      const raw = decisionsById[tank.id] || { move: 0, turn: 0, shoot: false };
      const move = Math.max(-1, Math.min(1, Number(raw.move) || 0));
      const turn = Math.max(-1, Math.min(1, Number(raw.turn) || 0));
      const shoot = Boolean(raw.shoot);
      tank.lastDecision = {
        move: move > 0.2 ? 1 : move < -0.2 ? -1 : 0,
        turn: turn > 0.2 ? 1 : turn < -0.2 ? -1 : 0,
        shoot,
      };

      if (raw.telemetry && typeof raw.telemetry === 'object') {
        tickTelemetry.set(tank.id, raw.telemetry);
      }

      // Rotate
      tank.angle += turn * this.config.turnRate * dt;
      // Wrap angle to [-PI, PI]
      while (tank.angle > Math.PI) tank.angle -= Math.PI * 2;
      while (tank.angle < -Math.PI) tank.angle += Math.PI * 2;

      // Move
      const speed = move >= 0 ? move * this.config.maxForwardSpeed : move * this.config.maxReverseSpeed;
      tank.x += Math.cos(tank.angle) * speed * dt;
      tank.y += Math.sin(tank.angle) * speed * dt;

      // Slide against walls
      resolveTankWalls(tank, this.walls, this.config);

      // Timers
      if (tank.fireCooldownSec > 0) tank.fireCooldownSec = Math.max(0, tank.fireCooldownSec - dt);
      if (tank.rapidFireSec > 0) tank.rapidFireSec = Math.max(0, tank.rapidFireSec - dt);

      // Shoot
      if (shoot && tank.fireCooldownSec <= 0) {
        const activeAmmo = this.bullets.reduce((acc, b) => acc + (b.ownerId === tank.id ? 1 : 0), 0);
        const cap = this.rampage.active || tank.rapidFireSec > 0 ? this.config.rampageAmmoCap : this.config.normalAmmoCap;
        if (activeAmmo < cap) {
          const muzzle = computeMuzzle(tank, this.config);
          // Prevent firing through a wall that the barrel pokes across: trace from tank center to muzzle
          const segDx = muzzle.x - tank.x;
          const segDy = muzzle.y - tank.y;
          const combinedR = this.config.bulletRadius + this.config.wallThickness / 2;
          let spawnX = muzzle.x;
          let spawnY = muzzle.y;
          let spawnVx = muzzle.vx;
          let spawnVy = muzzle.vy;
          let initialBounces = 0;
          const ricochetHistory = [];
          const trail = [[round1(tank.x), round1(tank.y)]];

          let wallHit = null;
          for (let wi = 0; wi < this.walls.length; wi++) {
            const w = this.walls[wi];
            if (!w.intact) continue;
            const h = rayCapsuleHit(tank.x, tank.y, segDx, segDy, w.x1, w.y1, w.x2, w.y2, combinedR);
            if (h && (!wallHit || h.t < wallHit.t)) {
              wallHit = { ...h, wallId: w.id };
            }
          }
          if (wallHit) {
            // Barrel pressed against wall: reflect immediately from wall face!
            const vDotN = spawnVx * wallHit.nx + spawnVy * wallHit.ny;
            if (vDotN < 0) {
              spawnVx -= 2 * vDotN * wallHit.nx;
              spawnVy -= 2 * vDotN * wallHit.ny;
            }
            spawnX = wallHit.hitX + wallHit.nx * 0.1;
            spawnY = wallHit.hitY + wallHit.ny * 0.1;
            initialBounces = 1;
            ricochetHistory.push({
              tick: this.tick,
              t: round3(this.timeSec),
              x: round1(wallHit.hitX),
              y: round1(wallHit.hitY),
              nx: round3(wallHit.nx),
              ny: round3(wallHit.ny),
              bounceIndex: 1,
              wallId: wallHit.wallId,
            });
            trail.push([round1(wallHit.hitX), round1(wallHit.hitY)]);
          } else {
            trail[0] = [round1(spawnX), round1(spawnY)];
          }

          const bulletId = `b_${String(this.nextBulletSeq++).padStart(3, '0')}`;
          this.bullets.push({
            id: bulletId,
            ownerId: tank.id,
            x: spawnX,
            y: spawnY,
            vx: spawnVx,
            vy: spawnVy,
            bounces: initialBounces,
            ageSec: 0,
            expired: false,
            ricochetHistory,
            trail,
          });
          tank.shotsFired++;
          const cd = tank.rapidFireSec > 0
            ? this.config.rapidFireCooldown
            : this.rampage.active
              ? this.config.rampageFireCooldown
              : this.config.normalFireCooldown;
          tank.fireCooldownSec = cd;
        }
      }
    }

    if (tickTelemetry.size > 0) {
      this.telemetryLog.set(this.tick, tickTelemetry);
    }

    // 4. Soft tank-tank separation
    const minTankDist = this.config.tankRadius * 2;
    const minTankDistSq = minTankDist * minTankDist;
    for (let i = 0; i < this.tanks.length; i++) {
      const a = this.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.tanks.length; j++) {
        const b = this.tanks[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minTankDistSq && dSq > 1e-8) {
          const d = Math.sqrt(dSq);
          const push = (minTankDist - d) * 0.5;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
          resolveTankWalls(a, this.walls, this.config);
          resolveTankWalls(b, this.walls, this.config);
        }
      }
    }

    // 5. Step bullets via CCD and resolve hits against tanks
    const hitRadius = this.config.tankRadius + this.config.bulletRadius;
    const survivingBullets = [];

    for (let bi = 0; bi < this.bullets.length; bi++) {
      const b = this.bullets[bi];
      const segments = stepBulletCCD(b, this.walls, dt, this.tick, this.timeSec, this.config, true);

      let consumed = false;
      for (let si = 0; si < segments.length && !consumed; si++) {
        const seg = segments[si];
        let earliestHit = null;

        for (let ti = 0; ti < this.tanks.length; ti++) {
          const tank = this.tanks[ti];
          if (!tank.alive) continue;

          // Self-hit grace period (only applies before first bounce)
          if (b.ownerId === tank.id && seg.bouncesBefore === 0 && b.ageSec < this.config.selfHitGraceSec) {
            continue;
          }

          const hit = bulletSegmentHitsTank(seg.x0, seg.y0, seg.x1, seg.y1, tank.x, tank.y, hitRadius);
          if (hit && (!earliestHit || hit.t < earliestHit.t)) {
            earliestHit = { ...hit, tank, bouncesAtHit: seg.bouncesBefore };
          }
        }

        if (earliestHit) {
          consumed = true;
          const victim = earliestHit.tank;
          if (victim.shieldCharges > 0) {
            victim.shieldCharges--;
            this.events.push({
              tick: this.tick,
              t: round2(this.timeSec),
              type: 'shield_break',
              victimId: victim.id,
              attackerId: b.ownerId,
              bulletId: b.id,
              bounces: earliestHit.bouncesAtHit,
            });
          } else {
            victim.alive = false;
            victim.deathTick = this.tick;
            const selfKill = b.ownerId === victim.id;
            const killer = this.tanks.find((t) => t.id === b.ownerId);
            if (selfKill) {
              victim.selfKills++;
            } else if (killer) {
              killer.kills++;
              if (earliestHit.bouncesAtHit >= 2) killer.ricochetKills++;
              if (earliestHit.bouncesAtHit > killer.maxBounceKill) {
                killer.maxBounceKill = earliestHit.bouncesAtHit;
              }
            }
            const fullTrail = [...b.trail, [round1(earliestHit.x), round1(earliestHit.y)]];
            this.events.push({
              tick: this.tick,
              t: round2(this.timeSec),
              type: 'kill',
              killerId: b.ownerId,
              victimId: victim.id,
              bulletId: b.id,
              bounces: earliestHit.bouncesAtHit,
              selfKill,
              hitPos: [round1(earliestHit.x), round1(earliestHit.y)],
              ricochetTrail: fullTrail,
            });
          }
        }
      }

      if (!consumed && !b.expired) {
        survivingBullets.push(b);
      }
    }

    this.bullets = survivingBullets;
    if (this.bullets.length > this.peakBullets) {
      this.peakBullets = this.bullets.length;
    }

    // 6. Pickups collection & deterministic spawning
    const pickupCollectR = this.config.tankRadius + 12;
    const pickupCollectRSq = pickupCollectR * pickupCollectR;
    const remainingPickups = [];
    for (const p of this.pickups) {
      let taken = false;
      for (const tank of this.tanks) {
        if (!tank.alive) continue;
        const dx = tank.x - p.x;
        const dy = tank.y - p.y;
        if (dx * dx + dy * dy <= pickupCollectRSq) {
          taken = true;
          if (p.kind === 'rapid_fire') {
            tank.rapidFireSec = this.config.rapidFireDurationSec;
          } else if (p.kind === 'shield') {
            tank.shieldCharges = Math.min(2, tank.shieldCharges + 1);
          }
          this.events.push({
            tick: this.tick,
            t: round2(this.timeSec),
            type: 'pickup',
            tankId: tank.id,
            pickupId: p.id,
            kind: p.kind,
          });
          break;
        }
      }
      if (!taken) remainingPickups.push(p);
    }
    this.pickups = remainingPickups;

    if (this.tick >= this.nextPickupTick && this.pickups.length < this.config.maxPickups) {
      const col = this.rng.int(1, this.maze.cols - 1);
      const row = this.rng.int(1, this.maze.rows - 1);
      const px = (col + 0.5) * this.config.cellSize;
      const py = (row + 0.5) * this.config.cellSize;
      const kind = this.rng.next() < 0.55 ? 'rapid_fire' : 'shield';
      const pid = `p_${this.nextPickupSeq++}`;
      this.pickups.push({ id: pid, kind, x: px, y: py });
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'pickup_spawn',
        pickupId: pid,
        kind,
        x: px,
        y: py,
      });
      this.nextPickupTick = this.tick + Math.round(this.config.pickupSpawnIntervalSec * this.config.tickRate);
    }

    // 7. Record compact frame snapshot (1 decimal precision)
    const ammoByTank = new Map();
    for (const b of this.bullets) {
      ammoByTank.set(b.ownerId, (ammoByTank.get(b.ownerId) || 0) + 1);
    }
    this.frames.push({
      tick: this.tick,
      t: round2(this.timeSec),
      rampage: this.rampage.active,
      tanks: this.tanks.map((t) => ({
        id: t.id,
        x: round1(t.x),
        y: round1(t.y),
        a: round2(t.angle),
        alive: t.alive ? 1 : 0,
        ammo: ammoByTank.get(t.id) || 0,
        mv: t.lastDecision.move,
        tn: t.lastDecision.turn,
        sh: t.lastDecision.shoot ? 1 : 0,
        ...(t.shieldCharges > 0 ? { shield: t.shieldCharges } : {}),
        ...(t.rapidFireSec > 0 ? { rapid: 1 } : {}),
      })),
      bullets: this.bullets.map((b) => ({
        id: b.id,
        o: b.ownerId,
        x: round1(b.x),
        y: round1(b.y),
        vx: round1(b.vx),
        vy: round1(b.vy),
        b: b.bounces,
      })),
      pickups: this.pickups.map((p) => ({
        id: p.id,
        k: p.kind,
        x: round1(p.x),
        y: round1(p.y),
      })),
    });

    // 8. Check win / hard timeout termination
    const aliveAfter = this.getAliveTanks();
    if (aliveAfter.length <= 1) {
      this.finished = true;
      this.winnerId = aliveAfter.length === 1 ? aliveAfter[0].id : this._tiebreakWinner();
    } else if (this.timeSec >= this.config.maxMatchSec) {
      this.finished = true;
      this.winnerId = this._tiebreakWinner();
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'time_limit',
        winnerId: this.winnerId,
      });
    }
  }

  _scheduleNextWallCollapse(warnTick) {
    while (this.collapseQueue.length > 0) {
      const nextId = this.collapseQueue.shift();
      const w = this.wallById.get(nextId);
      if (w && w.intact && !w.perimeter) {
        this.rampage.nextCollapseWallId = nextId;
        this.rampage.nextCollapseWarnTick = warnTick;
        this.rampage.nextCollapseTick = warnTick + Math.round(this.config.wallCollapseWarnSec * this.config.tickRate);
        return;
      }
    }
    this.rampage.nextCollapseWallId = null;
    this.rampage.nextCollapseWarnTick = null;
    this.rampage.nextCollapseTick = null;
  }

  _tiebreakWinner() {
    // Among alive (or last eliminated), sort by alive desc, kills desc, ricochetKills desc, deathTick desc
    const sorted = this.getPlacements();
    return sorted[0]?.id || null;
  }

  /**
   * Compute final ranked placements (1..N).
   */
  getPlacements(cpuStatsById = {}) {
    const ranked = [...this.tanks].sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      const aDeath = a.deathTick ?? Number.MAX_SAFE_INTEGER;
      const bDeath = b.deathTick ?? Number.MAX_SAFE_INTEGER;
      if (aDeath !== bDeath) return bDeath - aDeath;
      if (a.kills !== b.kills) return b.kills - a.kills;
      if (a.ricochetKills !== b.ricochetKills) return b.ricochetKills - a.ricochetKills;
      return a.seat - b.seat;
    });

    return ranked.map((t, idx) => {
      const stats = cpuStatsById[t.id] || {};
      const survivalTicks = t.alive ? this.tick : (t.deathTick ?? 0);
      return {
        id: t.id,
        rank: idx + 1,
        kills: t.kills,
        ricochetKills: t.ricochetKills,
        maxBounceKill: t.maxBounceKill,
        selfKills: t.selfKills,
        shotsFired: t.shotsFired,
        survivalSec: round2(survivalTicks * this.config.dt),
        avgCpuMs: round3(stats.avgCpuMs || 0),
        p99CpuMs: round3(stats.p99CpuMs || 0),
        cpuStrikes: stats.cpuStrikes || 0,
        ...(t.eliminationReason ? { eliminationReason: t.eliminationReason } : {}),
      };
    });
  }

  /**
   * Export canonical botstudio.arena-replay/1 JSON object.
   */
  exportReplay({
    highlights = [],
    cpuStatsById = {},
    seriesScoresBefore = {},
    seriesScoresAfter = {},
  } = {}) {
    const placements = this.getPlacements(cpuStatsById);
    const winnerId = placements[0]?.id || this.winnerId;

    return {
      schema: 'botstudio.arena-replay/1',
      game: 'tank-battle-royale',
      rulesVersion: 'tank-battle-royale/1',
      meta: {
        matchId: this.matchId,
        tournamentId: this.tournamentId,
        seed: this.seed,
        tickRate: this.config.tickRate,
        durationSec: round2(this.timeSec),
        peakBullets: this.peakBullets,
        arena: {
          width: this.config.arenaWidth,
          height: this.config.arenaHeight,
          cellSize: this.config.cellSize,
          wallThickness: this.config.wallThickness,
        },
        seriesScoresBefore,
        seriesScoresAfter,
      },
      participants: this.participants.map((p) => ({
        seat: p.seat,
        id: p.id,
        botId: p.botId || `bot_${p.id}`,
        modelId: p.modelId || p.id,
        displayName: p.displayName || p.id,
        fullName: p.fullName || p.displayName || p.id,
        colorHex: p.colorHex || '#3B82F6',
        logoKey: p.logoKey || 'generic',
        evalMode: p.evalMode || 'Z0',
        codeSha256: p.codeSha256 || '',
        telemetryNative: Boolean(cpuStatsById[p.id]?.telemetryNative ?? p.telemetryNative ?? false),
      })),
      maze: {
        walls: this.maze.walls.map((w) => ({
          id: w.id,
          x1: w.x1,
          y1: w.y1,
          x2: w.x2,
          y2: w.y2,
          perimeter: w.perimeter,
        })),
        collapseSchedule: this.collapseSchedule,
      },
      frames: this.frames,
      events: this.events,
      highlights,
      summary: {
        winnerId,
        placements,
      },
    };
  }
}
