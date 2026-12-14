// Dedicated 1v1 Championship Physics Wrapper (botstudio.arena-duel-bo5/1)
// Reuses ARENA_CONFIG, generateMaze, stepBulletCCD, resolveTankWalls, and TankMatchEngine
// from physics.mjs without modifying physics.mjs (keeping all existing 6/6 tests untouched).
//
// Key 1v1 Championship rules:
// - Diagonally opposed fair spawns on 12x8 maze (alternating corners each round)
// - Delayed Sudden Death Wall-Collapse + Rapid Fire at t >= 20.0s (pure tactical maze stalking first!)
// - Max cap 65.0s per round
// - Live cumulative per-frame 1v1 telemetry: shotsFired, ricochetShots, nearMissDodges,
//   pickupsGrabbed, distancePx, tacticalState, fighterDistPx, activeBullets

import {
  ARENA_CONFIG,
  TankMatchEngine,
  round1,
  round2,
  round3,
} from './physics.mjs';

export const DUEL_1V1_CONFIG = Object.freeze({
  ...ARENA_CONFIG,
  rampageTimeTriggerSec: 20.0,   // 20s pure tactical maze duel before Sudden Death wall collapse!
  wallCollapseIntervalSec: 2.2,  // brisk wall collapse escalation once Sudden Death begins
  wallCollapseWarnSec: 0.9,
  maxMatchSec: 65.0,
  pickupSpawnIntervalSec: 8.5,   // slightly livelier pickup contests in 1v1
  maxPickups: 2,
});

/**
 * Pick two diagonally opposed fair cell centers on the 12x8 maze,
 * guaranteed separated by maximum BFS/Euclidean distance across opposite corners.
 */
export function computeDiagonalSpawns(maze, swapCorners = false, config = DUEL_1V1_CONFIG) {
  const cs = config.cellSize;
  const cols = maze.cols; // 12
  const rows = maze.rows; // 8

  // Opposite diagonal corner zones (1 cell inset from border so tanks have multiple exits)
  const cornerA = { c: 1, r: 1 };
  const cornerB = { c: cols - 2, r: rows - 2 };
  const first = swapCorners ? cornerB : cornerA;
  const second = swapCorners ? cornerA : cornerB;

  const centerX = config.arenaWidth / 2;
  const centerY = config.arenaHeight / 2;

  return [first, second].map(({ c, r }) => {
    const x = (c + 0.5) * cs;
    const y = (r + 0.5) * cs;
    const angle = Math.atan2(centerY - y, centerX - x);
    return { x, y, angle, cellX: c, cellY: r };
  });
}

/**
 * Check if line segment (x1,y1)-(x2,y2) is clear of intact walls.
 */
function hasLineOfSight(x1, y1, x2, y2, walls) {
  const d1x = x2 - x1;
  const d1y = y2 - y1;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const d2x = w.x2 - w.x1;
    const d2y = w.y2 - w.y1;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-6) continue;
    const t = ((w.x1 - x1) * d2y - (w.y1 - y1) * d2x) / den;
    const u = ((w.x1 - x1) * d1y - (w.y1 - y1) * d1x) / den;
    if (t > 0.01 && t < 0.99 && u >= 0 && u <= 1) return false;
  }
  return true;
}

/**
 * TankDuel1v1Engine extends TankMatchEngine with:
 * - Diagonally opposed spawns
 * - Delayed 20s Sudden Death trigger (NOT instant at alive === 2!)
 * - Rich per-frame 1v1 telemetry tracking (ricochetShots, nearMissDodges, distancePx, tacticalState)
 */
export class TankDuel1v1Engine extends TankMatchEngine {
  constructor({
    seed,
    fighters, // exact 2 fighters [fighterA, fighterB]
    matchId,
    roundNumber = 1,
    swapCorners = false,
    config = DUEL_1V1_CONFIG,
  }) {
    super({
      seed,
      participants: fighters,
      matchId: matchId || `duel_r${roundNumber}_seed_${seed}`,
      tournamentId: 'ep01_duel_1v1_bo5',
      seatRotation: 0,
      config,
    });

    this.roundNumber = roundNumber;
    this.swapCorners = swapCorners;

    // Override spawns to exact diagonally opposed fair corners
    const diagSpawns = computeDiagonalSpawns(this.maze, swapCorners, config);
    for (let i = 0; i < this.tanks.length; i++) {
      this.tanks[i].x = diagSpawns[i].x;
      this.tanks[i].y = diagSpawns[i].y;
      this.tanks[i].angle = diagSpawns[i].angle;
    }

    // Per-fighter cumulative 1v1 telemetry trackers
    this.duelTrackers = new Map();
    for (const t of this.tanks) {
      this.duelTrackers.set(t.id, {
        prevX: t.x,
        prevY: t.y,
        distancePx: 0,
        pickupsGrabbed: 0,
        ricochetBulletIds: new Set(),
        nearMissBulletIds: new Set(),
        bulletMinDist: new Map(), // bulletId -> { minDist, minTtc, ownerId, tick }
        nearMissEvents: [],       // [{ tick, t, bulletId, minDistPx, ttcSec }]
        lastShootTick: -999,
        recentCpuSum: 0,
        recentCpuCount: 0,
      });
    }
    this.sparklineBySec = new Map(); // sec -> { sec, activeBullets, rampage }
  }

  /**
   * Step 1 tick with delayed 20s rampage trigger (instead of instant alive <= 2)
   * and rich per-frame 1v1 telemetry annotation.
   */
  stepDuel(decisionsById = {}, cpuMsById = {}) {
    if (this.finished) return;

    // Snapshot pickup events length before step
    const eventsBefore = this.events.length;

    // Temporarily mask alive-count rampage trigger inside super.step() while timeSec < rampageTimeTriggerSec:
    // super.step() triggers rampage if (!this.rampage.active && (aliveNow.length <= 2 || this.timeSec >= trigger)).
    // So before t = 20.0s, we prevent early activation by marking a sentinel, then restore cleanly!
    const nextTimeSec = (this.tick + 1) * this.config.dt;
    const allowRampage = nextTimeSec >= this.config.rampageTimeTriggerSec;
    const prevRampageActive = this.rampage.active;

    if (!allowRampage && !prevRampageActive) {
      // Temporarily fool super.step() so it doesn't activate rampage early on alive === 2
      this.rampage.active = true;
      // Use normal ammo cap / fire cooldown by temporarily overriding rampage caps
      const savedConfig = this.config;
      this.config = {
        ...savedConfig,
        rampageAmmoCap: savedConfig.normalAmmoCap,
        rampageFireCooldown: savedConfig.normalFireCooldown,
      };
      super.step(decisionsById);
      this.config = savedConfig;
      this.rampage.active = false;
      // Fix the recorded frame's rampage flag back to false
      const lastFrame = this.frames[this.frames.length - 1];
      if (lastFrame) lastFrame.rampage = false;
    } else {
      super.step(decisionsById);
    }

    // Update pickup counters from newly emitted events
    for (let ei = eventsBefore; ei < this.events.length; ei++) {
      const ev = this.events[ei];
      if (ev.type === 'pickup') {
        const tr = this.duelTrackers.get(ev.tankId);
        if (tr) tr.pickupsGrabbed++;
      }
    }

    // Track bullet ricochets (bounces >= 1) per owner
    for (const b of this.bullets) {
      if (b.bounces >= 1) {
        const ownerTr = this.duelTrackers.get(b.ownerId);
        if (ownerTr) ownerTr.ricochetBulletIds.add(b.id);
      }
    }

    // Track movement distance, near-miss dodges, CPU running avg, and tactical state
    const activeBulletIds = new Set(this.bullets.map((b) => b.id));
    const frame = this.frames[this.frames.length - 1];
    const [t0, t1] = this.tanks;
    const fighterDistPx = round1(Math.hypot(t0.x - t1.x, t0.y - t1.y));
    const liveStats = {};

    for (let i = 0; i < this.tanks.length; i++) {
      const tank = this.tanks[i];
      const opp = this.tanks[1 - i];
      const tr = this.duelTrackers.get(tank.id);

      if (tank.alive) {
        const moved = Math.hypot(tank.x - tr.prevX, tank.y - tr.prevY);
        tr.distancePx += moved;
        tr.prevX = tank.x;
        tr.prevY = tank.y;
      }

      if (typeof cpuMsById[tank.id] === 'number') {
        tr.recentCpuSum += cpuMsById[tank.id];
        tr.recentCpuCount++;
      }
      if (tank.lastDecision.shoot) {
        tr.lastShootTick = this.tick;
      }

      // Near-miss dodge detection: track hostile or bounced bullets passing close without hitting
      let immediateThreat = false;
      for (const b of this.bullets) {
        if (b.ownerId === tank.id && b.bounces === 0 && b.ageSec < this.config.selfHitGraceSec) continue;
        const dx = tank.x - b.x;
        const dy = tank.y - b.y;
        const dist = Math.hypot(dx, dy);
        const speed = Math.hypot(b.vx, b.vy) || 320;
        const closing = (b.vx * dx + b.vy * dy) / (dist * speed + 1e-6);
        const ttc = closing > 0.55 ? dist / speed : 9.9;

        if (dist < 115 && closing > 0.5) immediateThreat = true;

        if (tank.alive && (dist <= 36 || (dist <= 68 && ttc < 0.25))) {
          const prev = tr.bulletMinDist.get(b.id);
          if (!prev || dist < prev.minDist) {
            tr.bulletMinDist.set(b.id, { minDist: dist, minTtc: ttc, tick: this.tick, t: round2(this.timeSec) });
          }
        }
      }

      // Finalize near-miss count once a tracked close bullet moves away (> 56px) or expires while tank is still alive
      if (tank.alive) {
        for (const [bId, info] of tr.bulletMinDist.entries()) {
          if (tr.nearMissBulletIds.has(bId)) continue;
          const stillActive = activeBulletIds.has(bId);
          let movedAway = !stillActive;
          if (stillActive) {
            const bObj = this.bullets.find((x) => x.id === bId);
            if (bObj) {
              const curD = Math.hypot(tank.x - bObj.x, tank.y - bObj.y);
              if (curD > 56 && this.tick - info.tick >= 4) movedAway = true;
            }
          }
          if (movedAway) {
            tr.nearMissBulletIds.add(bId);
            tr.nearMissEvents.push({
              tick: info.tick,
              t: info.t,
              bulletId: bId,
              minDistPx: round1(info.minDist),
              clearancePx: round1(Math.max(0.5, info.minDist - (this.config.tankRadius + this.config.bulletRadius))),
              ttcSec: round2(Math.min(0.99, info.minTtc)),
            });
          }
        }
      }

      // Determine live Chinese tactical state
      let tacticalState = '迂回包抄';
      if (!tank.alive) {
        tacticalState = '已被淘汰';
      } else if (immediateThreat) {
        tacticalState = '极限闪避';
      } else {
        // Check pickup seeking
        let nearPickup = false;
        for (const p of this.pickups) {
          const pd = Math.hypot(p.x - tank.x, p.y - tank.y);
          if (pd < 210) {
            const pAng = Math.atan2(p.y - tank.y, p.x - tank.x);
            let ad = pAng - tank.angle;
            while (ad > Math.PI) ad -= Math.PI * 2;
            while (ad < -Math.PI) ad += Math.PI * 2;
            if (Math.abs(ad) < 0.7 && tank.lastDecision.move > 0) nearPickup = true;
          }
        }
        const los = opp.alive && hasLineOfSight(tank.x, tank.y, opp.x, opp.y, this.walls);
        const hasOwnRicochetActive = this.bullets.some((b) => b.ownerId === tank.id && b.bounces >= 1);
        const recentlyShot = this.tick - tr.lastShootTick <= 24;

        if (nearPickup) {
          tacticalState = '抢夺道具';
        } else if ((!los && recentlyShot) || hasOwnRicochetActive) {
          tacticalState = '借墙狙击';
        } else if (los && (recentlyShot || this.rampage.active || fighterDistPx < 300)) {
          tacticalState = '正面压制';
        } else {
          tacticalState = '迂回包抄';
        }
      }

      liveStats[tank.id] = {
        shotsFired: tank.shotsFired,
        ricochetShots: tr.ricochetBulletIds.size,
        nearMissDodges: tr.nearMissBulletIds.size,
        pickupsGrabbed: tr.pickupsGrabbed,
        distancePx: round1(tr.distancePx),
        avgCpuMs: tr.recentCpuCount > 0 ? round3(tr.recentCpuSum / tr.recentCpuCount) : 0,
        tacticalState,
      };
    }

    // Annotate the latest frame with 1v1 live telemetry
    if (frame) {
      frame.fighterDistPx = fighterDistPx;
      frame.activeBullets = this.bullets.length;
      frame.liveStats = liveStats;
    }

    // Record per-second bullet density sparkline bucket
    const secBucket = Math.floor(this.timeSec);
    const existing = this.sparklineBySec.get(secBucket);
    if (!existing || this.bullets.length > existing.activeBullets) {
      this.sparklineBySec.set(secBucket, {
        sec: secBucket,
        activeBullets: this.bullets.length,
        rampage: this.rampage.active,
      });
    }
  }

  getBulletDensitySparkline() {
    return [...this.sparklineBySec.values()].sort((a, b) => a.sec - b.sec);
  }
}
