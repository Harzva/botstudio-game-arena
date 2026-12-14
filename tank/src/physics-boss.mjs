// Wave 8 Mode A: 1v10 White-vs-Black Boss Mode Physics Engine (botstudio.arena-boss-1v10/1)
// Reuses ARENA_CONFIG, createRng, generateMaze, resolveTankWalls, stepBulletCCD, rayCapsuleHit
// from physics.mjs without modifying physics.mjs (keeping all 6/6 unit tests untouched).
//
// Alliance & Boss Rules (100% transparent in meta.bossRules):
// - 1 White Boss (maxHp: 5, tankRadius: 17, 0.75x reload cooldown, ammoCap: 7) spawns near center stronghold
// - 10 Black Swarm tanks (1 HP each, tankRadius: 14) spawn evenly around outer perimeter facing inward
// - Zero friendly-fire among the 10 Black Swarm tanks (black bullets only damage White Boss;
//   black bots see ONLY White Boss in state.enemies so all 10 genuinely coordinate to hunt the Boss!)
// - Delayed Sudden Death wall collapse at t >= 25.0s, max match cap 75.0s

import {
  ARENA_CONFIG,
  createRng,
  generateMaze,
  resolveTankWalls,
  stepBulletCCD,
  rayCapsuleHit,
  round1,
  round2,
  round3,
} from './physics.mjs';

export const BOSS_1V10_CONFIG = Object.freeze({
  ...ARENA_CONFIG,
  bossMaxHp: 5,
  bossRadius: 17,
  bossBarrelLength: 23,
  bossReloadMultiplier: 0.75,
  bossNormalAmmoCap: 7,
  bossRampageAmmoCap: 40,
  bossInvulnAfterHitSec: 0.45,
  swarmMaxHp: 1,
  swarmRadius: 14,
  swarmNormalAmmoCap: 4,
  swarmRampageAmmoCap: 16,
  rampageTimeTriggerSec: 25.0,
  wallCollapseIntervalSec: 2.0,
  wallCollapseWarnSec: 0.9,
  maxMatchSec: 75.0,
  pickupSpawnIntervalSec: 10.0,
  maxPickups: 2,
});

function bulletSegHitsCircle(x0, y0, x1, y1, tx, ty, hitRadius) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const fx = x0 - tx;
  const fy = y0 - ty;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - hitRadius * hitRadius;
  if (c <= 0) return { t: 0, x: x0, y: y0 };
  if (a < 1e-12) return null;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t >= 0 && t <= 1) {
    return { t, x: x0 + t * dx, y: y0 + t * dy };
  }
  return null;
}

/**
 * Compute Boss stronghold center spawn + 10 evenly distributed perimeter spawns for the Black Swarm.
 */
export function computeBossAndSwarmSpawns(maze, seed, config = BOSS_1V10_CONFIG) {
  const rng = createRng(seed ^ 0x1b055110);
  const cs = config.cellSize;
  const cols = maze.cols; // 12
  const rows = maze.rows; // 8

  // Boss starts in central stronghold (col 5 or 6, row 3 or 4)
  const bossCol = 5 + (rng.nextUint32() % 2);
  const bossRow = 3 + (rng.nextUint32() % 2);
  const bossX = (bossCol + 0.5) * cs;
  const bossY = (bossRow + 0.5) * cs;
  const bossSpawn = {
    x: bossX,
    y: bossY,
    angle: (rng.next() * 2 - 1) * Math.PI,
    cellX: bossCol,
    cellY: bossRow,
  };

  // 10 evenly spaced perimeter cells encircling all 4 sides of the 12x8 arena
  const perimeterSlots = [
    { c: 1, r: 0 },
    { c: 5, r: 0 },
    { c: 9, r: 0 },
    { c: 11, r: 2 },
    { c: 11, r: 5 },
    { c: 10, r: 7 },
    { c: 6, r: 7 },
    { c: 2, r: 7 },
    { c: 0, r: 5 },
    { c: 0, r: 2 },
  ];
  rng.shuffle(perimeterSlots);

  const swarmSpawns = perimeterSlots.map(({ c, r }) => {
    const x = (c + 0.5) * cs;
    const y = (r + 0.5) * cs;
    const angle = Math.atan2(bossY - y, bossX - x);
    return { x, y, angle, cellX: c, cellY: r };
  });

  return { bossSpawn, swarmSpawns };
}

export class Boss1v10Engine {
  constructor({
    seed,
    boss,       // single white boss metadata
    swarm,      // array of 10 black swarm metadata objects
    matchId,
    config = BOSS_1V10_CONFIG,
  }) {
    this.seed = seed >>> 0;
    this.matchId = matchId || `boss_1v10_seed_${this.seed}`;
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
    this.nextPickupTick = Math.round(config.pickupSpawnIntervalSec * config.tickRate);

    this.rampage = {
      active: false,
      activatedTick: null,
      nextCollapseWallId: null,
      nextCollapseWarnTick: null,
      nextCollapseTick: null,
    };

    const { bossSpawn, swarmSpawns } = computeBossAndSwarmSpawns(this.maze, this.seed, config);

    this.bossMeta = boss;
    this.swarmMeta = swarm;

    this.tanks = [
      {
        id: boss.id,
        seat: 0,
        team: 'white_boss',
        bulletTeam: 'white',
        x: bossSpawn.x,
        y: bossSpawn.y,
        angle: bossSpawn.angle,
        radius: config.bossRadius,
        barrelLength: config.bossBarrelLength,
        hp: config.bossMaxHp,
        maxHp: config.bossMaxHp,
        alive: true,
        fireCooldownSec: 0,
        rapidFireSec: 0,
        invulnSec: 0,
        shieldCharges: 0,
        lastDecision: { move: 0, turn: 0, shoot: false },
        kills: 0,
        ricochetKills: 0,
        maxBounceKill: 0,
        selfHits: 0,
        shotsFired: 0,
        hitsDealt: 0,
        damageTaken: 0,
        deathTick: null,
        eliminationOrder: null,
      },
      ...swarm.map((s, idx) => ({
        id: s.id,
        seat: idx + 1,
        team: 'black_swarm',
        bulletTeam: 'black',
        x: swarmSpawns[idx].x,
        y: swarmSpawns[idx].y,
        angle: swarmSpawns[idx].angle,
        radius: config.swarmRadius,
        barrelLength: config.barrelLength,
        hp: config.swarmMaxHp,
        maxHp: config.swarmMaxHp,
        alive: true,
        fireCooldownSec: 0,
        rapidFireSec: 0,
        invulnSec: 0,
        shieldCharges: 0,
        lastDecision: { move: 0, turn: 0, shoot: false },
        kills: 0,
        ricochetKills: 0,
        maxBounceKill: 0,
        selfHits: 0,
        shotsFired: 0,
        hitsDealt: 0,
        damageTaken: 0,
        deathTick: null,
        eliminationOrder: null,
      })),
    ];

    this.bossTank = this.tanks[0];
    this.bullets = [];
    this.pickups = [];
    this.events = [];
    this.frames = [];
    this.eliminationOrder = [];
    this.killStreak = 0;
    this.maxKillStreak = 0;
    this.peakBullets = 0;
    this.finished = false;
    this.winnerTeam = null;

    // Boss near-miss dodge tracker
    this.bossNearMissIds = new Set();
    this.bossBulletMinDist = new Map();
    this.sparklineBySec = new Map();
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

  getAliveTanks() {
    return this.tanks.filter((t) => t.alive);
  }

  getSwarmAliveCount() {
    let n = 0;
    for (let i = 1; i < this.tanks.length; i++) {
      if (this.tanks[i].alive) n++;
    }
    return n;
  }

  /**
   * Build alliance-aware TankWorldState:
   * - White Boss sees ALL alive Black Swarm tanks as enemies
   * - Each Black Swarm tank sees ONLY the White Boss in state.enemies (true 1v10 hunt!)
   *   and only sees hostile white bullets as threats (plus all bullets if dodging, filtered cleanly)
   */
  buildWorldState(tankId) {
    const selfTank = this.tanks.find((t) => t.id === tankId);
    const isBoss = selfTank.team === 'white_boss';
    const ammoActive = this.bullets.reduce((acc, b) => acc + (b.ownerId === tankId ? 1 : 0), 0);
    const tickSeed = ((this.seed ^ (this.tick * 2654435761) ^ (selfTank.seat * 1597334677)) >>> 0);

    const enemies = isBoss
      ? this.tanks
          .filter((t) => t.team === 'black_swarm')
          .map((t) => ({ id: t.id, x: round2(t.x), y: round2(t.y), angle: round3(t.angle), alive: t.alive }))
      : [
          {
            id: this.bossTank.id,
            x: round2(this.bossTank.x),
            y: round2(this.bossTank.y),
            angle: round3(this.bossTank.angle),
            alive: this.bossTank.alive,
          },
        ];

    // Black swarm bots only need to dodge white boss bullets (friendly black bullets cannot harm them!)
    const visibleBullets = isBoss
      ? this.bullets
      : this.bullets.filter((b) => b.team === 'white');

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
      enemies,
      bullets: visibleBullets.map((b) => ({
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

  eliminateTankTKO(tankId, reason = 'CPU_TIMEOUT') {
    const tank = this.tanks.find((t) => t.id === tankId);
    if (!tank || !tank.alive) return;
    tank.alive = false;
    tank.hp = 0;
    tank.deathTick = this.tick;
    this.events.push({
      tick: this.tick,
      t: round2(this.timeSec),
      type: 'tko',
      victimId: tank.id,
      victimTeam: tank.team,
      reason,
    });
  }

  step(decisionsById = {}) {
    if (this.finished) return;

    const dt = this.config.dt;
    this.tick++;
    this.timeSec = this.tick * dt;

    // 1. Delayed Sudden Death Wall Collapse at t >= 25.0s
    if (!this.rampage.active && this.timeSec >= this.config.rampageTimeTriggerSec) {
      this.rampage.active = true;
      this.rampage.activatedTick = this.tick;
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'rampage_start',
        bossHp: this.bossTank.hp,
        swarmAlive: this.getSwarmAliveCount(),
      });
      this._scheduleNextWallCollapse(this.tick + 24);
    }

    // 2. Wall collapse schedule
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
        const w = this.wallById.get(this.rampage.nextCollapseWallId);
        if (w && w.intact && !w.perimeter) {
          w.intact = false;
          this.collapseSchedule.push({
            wallId: w.id,
            warnTick: this.rampage.nextCollapseWarnTick,
            collapseTick: this.tick,
          });
          this.events.push({
            tick: this.tick,
            t: round2(this.timeSec),
            type: 'wall_collapse',
            wallId: w.id,
          });
        }
        this._scheduleNextWallCollapse(
          this.tick + Math.round((this.config.wallCollapseIntervalSec - this.config.wallCollapseWarnSec) * this.config.tickRate)
        );
      }
    }

    // 3. Tank movement, rotation, wall slide, and shooting
    for (let i = 0; i < this.tanks.length; i++) {
      const tank = this.tanks[i];
      if (!tank.alive) continue;
      const isBoss = tank.team === 'white_boss';

      const raw = decisionsById[tank.id] || { move: 0, turn: 0, shoot: false };
      const move = Math.max(-1, Math.min(1, Number(raw.move) || 0));
      const turn = Math.max(-1, Math.min(1, Number(raw.turn) || 0));
      const shoot = Boolean(raw.shoot);
      tank.lastDecision = {
        move: move > 0.2 ? 1 : move < -0.2 ? -1 : 0,
        turn: turn > 0.2 ? 1 : turn < -0.2 ? -1 : 0,
        shoot,
      };

      tank.angle += turn * this.config.turnRate * dt;
      while (tank.angle > Math.PI) tank.angle -= Math.PI * 2;
      while (tank.angle < -Math.PI) tank.angle += Math.PI * 2;

      const speed = move >= 0 ? move * this.config.maxForwardSpeed : move * this.config.maxReverseSpeed;
      tank.x += Math.cos(tank.angle) * speed * dt;
      tank.y += Math.sin(tank.angle) * speed * dt;

      resolveTankWalls(tank, this.walls, { ...this.config, tankRadius: tank.radius });

      if (tank.fireCooldownSec > 0) tank.fireCooldownSec = Math.max(0, tank.fireCooldownSec - dt);
      if (tank.rapidFireSec > 0) tank.rapidFireSec = Math.max(0, tank.rapidFireSec - dt);
      if (tank.invulnSec > 0) tank.invulnSec = Math.max(0, tank.invulnSec - dt);

      if (shoot && tank.fireCooldownSec <= 0) {
        const activeAmmo = this.bullets.reduce((acc, b) => acc + (b.ownerId === tank.id ? 1 : 0), 0);
        const cap = isBoss
          ? (this.rampage.active || tank.rapidFireSec > 0 ? this.config.bossRampageAmmoCap : this.config.bossNormalAmmoCap)
          : (this.rampage.active || tank.rapidFireSec > 0 ? this.config.swarmRampageAmmoCap : this.config.swarmNormalAmmoCap);

        if (activeAmmo < cap) {
          const cos = Math.cos(tank.angle);
          const sin = Math.sin(tank.angle);
          const muzzleX = tank.x + cos * tank.barrelLength;
          const muzzleY = tank.y + sin * tank.barrelLength;
          let spawnX = muzzleX;
          let spawnY = muzzleY;
          let spawnVx = cos * this.config.bulletSpeed;
          let spawnVy = sin * this.config.bulletSpeed;
          let initialBounces = 0;
          const ricochetHistory = [];
          const trail = [[round1(tank.x), round1(tank.y)]];

          const combinedR = this.config.bulletRadius + this.config.wallThickness / 2;
          let wallHit = null;
          for (let wi = 0; wi < this.walls.length; wi++) {
            const w = this.walls[wi];
            if (!w.intact) continue;
            const h = rayCapsuleHit(tank.x, tank.y, muzzleX - tank.x, muzzleY - tank.y, w.x1, w.y1, w.x2, w.y2, combinedR);
            if (h && (!wallHit || h.t < wallHit.t)) wallHit = { ...h, wallId: w.id };
          }
          if (wallHit) {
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

          const bulletId = `b_${String(this.nextBulletSeq++).padStart(4, '0')}`;
          this.bullets.push({
            id: bulletId,
            ownerId: tank.id,
            team: tank.bulletTeam, // "white" | "black"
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

          const baseCd = tank.rapidFireSec > 0
            ? this.config.rapidFireCooldown
            : this.rampage.active
              ? this.config.rampageFireCooldown
              : this.config.normalFireCooldown;
          tank.fireCooldownSec = isBoss ? baseCd * this.config.bossReloadMultiplier : baseCd;
        }
      }
    }

    // 4. Soft tank-tank separation
    for (let i = 0; i < this.tanks.length; i++) {
      const a = this.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.tanks.length; j++) {
        const b = this.tanks[j];
        if (!b.alive) continue;
        const minDist = a.radius + b.radius;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDist * minDist && dSq > 1e-8) {
          const d = Math.sqrt(dSq);
          const push = (minDist - d) * 0.5;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
          resolveTankWalls(a, this.walls, { ...this.config, tankRadius: a.radius });
          resolveTankWalls(b, this.walls, { ...this.config, tankRadius: b.radius });
        }
      }
    }

    // 5. Step bullets via CCD and resolve alliance-aware hits!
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

          // TRUE 1v10 ALLIANCE RULE: Black Swarm bullets NEVER hit any Black Swarm tank!
          if (b.team === 'black' && tank.team === 'black_swarm') {
            continue;
          }
          // Boss brief post-hit armor i-frames (prevents multi-bullet instant burst melt)
          if (tank.team === 'white_boss' && tank.invulnSec > 0) {
            continue;
          }
          // Boss self-hit grace period (before first bounce)
          if (b.ownerId === tank.id && seg.bouncesBefore === 0 && b.ageSec < this.config.selfHitGraceSec) {
            continue;
          }

          const hitR = tank.radius + this.config.bulletRadius;
          const hit = bulletSegHitsCircle(seg.x0, seg.y0, seg.x1, seg.y1, tank.x, tank.y, hitR);
          if (hit && (!earliestHit || hit.t < earliestHit.t)) {
            earliestHit = { ...hit, tank, bouncesAtHit: seg.bouncesBefore };
          }
        }

        if (earliestHit) {
          consumed = true;
          const victim = earliestHit.tank;
          const attacker = this.tanks.find((t) => t.id === b.ownerId);
          const fullTrail = [...b.trail, [round1(earliestHit.x), round1(earliestHit.y)]];
          const selfHit = b.ownerId === victim.id;

          if (victim.shieldCharges > 0) {
            victim.shieldCharges--;
            this.events.push({
              tick: this.tick,
              t: round2(this.timeSec),
              type: 'shield_break',
              victimId: victim.id,
              victimTeam: victim.team,
              attackerId: b.ownerId,
              bulletId: b.id,
              bounces: earliestHit.bouncesAtHit,
            });
          } else {
            const hpBefore = victim.hp;
            victim.hp = Math.max(0, victim.hp - 1);
            victim.damageTaken++;
            if (selfHit) victim.selfHits++;
            else if (attacker) attacker.hitsDealt++;

            if (victim.team === 'white_boss') {
              victim.invulnSec = this.config.bossInvulnAfterHitSec;
              this.events.push({
                tick: this.tick,
                t: round2(this.timeSec),
                type: 'boss_hit',
                attackerId: b.ownerId,
                victimId: victim.id,
                bulletId: b.id,
                bounces: earliestHit.bouncesAtHit,
                selfHit,
                hpBefore,
                hpAfter: victim.hp,
                hitPos: [round1(earliestHit.x), round1(earliestHit.y)],
                ricochetTrail: fullTrail,
              });
            }

            if (victim.hp <= 0) {
              victim.alive = false;
              victim.deathTick = this.tick;

              let killOrder = null;
              if (victim.team === 'black_swarm') {
                this.killStreak++;
                if (this.killStreak > this.maxKillStreak) this.maxKillStreak = this.killStreak;
                killOrder = this.eliminationOrder.length + 1;
                victim.eliminationOrder = killOrder;
                this.eliminationOrder.push({
                  order: killOrder,
                  victimId: victim.id,
                  tick: this.tick,
                  t: round2(this.timeSec),
                  bounces: earliestHit.bouncesAtHit,
                  bulletId: b.id,
                  bossHpAtKill: this.bossTank.hp,
                });
              }
              if (!selfHit && attacker) {
                attacker.kills++;
                if (earliestHit.bouncesAtHit >= 2) attacker.ricochetKills++;
                if (earliestHit.bouncesAtHit > attacker.maxBounceKill) {
                  attacker.maxBounceKill = earliestHit.bouncesAtHit;
                }
              }

              this.events.push({
                tick: this.tick,
                t: round2(this.timeSec),
                type: 'kill',
                killerId: b.ownerId,
                killerTeam: b.team === 'white' ? 'white_boss' : 'black_swarm',
                victimId: victim.id,
                victimTeam: victim.team,
                bulletId: b.id,
                bounces: earliestHit.bouncesAtHit,
                selfKill: selfHit,
                killOrder,
                bossHpAfter: this.bossTank.hp,
                swarmAliveAfter: this.getSwarmAliveCount(),
                hitPos: [round1(earliestHit.x), round1(earliestHit.y)],
                ricochetTrail: fullTrail,
              });
            }
          }
        }
      }

      if (!consumed && !b.expired) survivingBullets.push(b);
    }

    this.bullets = survivingBullets;
    if (this.bullets.length > this.peakBullets) this.peakBullets = this.bullets.length;

    // Track Boss near-miss dodges on incoming black bullets
    if (this.bossTank.alive) {
      const activeIds = new Set(this.bullets.map((b) => b.id));
      for (const b of this.bullets) {
        if (b.team !== 'black') continue;
        const d = Math.hypot(this.bossTank.x - b.x, this.bossTank.y - b.y);
        if (d <= 44) {
          const prev = this.bossBulletMinDist.get(b.id);
          if (!prev || d < prev) this.bossBulletMinDist.set(b.id, d);
        }
      }
      for (const [bId] of this.bossBulletMinDist.entries()) {
        if (this.bossNearMissIds.has(bId)) continue;
        const bObj = activeIds.has(bId) ? this.bullets.find((x) => x.id === bId) : null;
        if (!bObj || Math.hypot(this.bossTank.x - bObj.x, this.bossTank.y - bObj.y) > 64) {
          this.bossNearMissIds.add(bId);
        }
      }
    }

    // 6. Pickups collection & spawn
    const remainingPickups = [];
    for (const p of this.pickups) {
      let taken = false;
      for (const tank of this.tanks) {
        if (!tank.alive) continue;
        const r = tank.radius + 12;
        if ((tank.x - p.x) ** 2 + (tank.y - p.y) ** 2 <= r * r) {
          taken = true;
          if (p.kind === 'rapid_fire') tank.rapidFireSec = this.config.rapidFireDurationSec;
          else if (p.kind === 'shield') tank.shieldCharges = Math.min(2, tank.shieldCharges + 1);
          this.events.push({
            tick: this.tick,
            t: round2(this.timeSec),
            type: 'pickup',
            tankId: tank.id,
            tankTeam: tank.team,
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
      const col = this.rng.int(2, this.maze.cols - 2);
      const row = this.rng.int(1, this.maze.rows - 1);
      const px = (col + 0.5) * this.config.cellSize;
      const py = (row + 0.5) * this.config.cellSize;
      const kind = this.rng.next() < 0.5 ? 'rapid_fire' : 'shield';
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

    // 7. Record frame snapshot
    const swarmAlive = this.getSwarmAliveCount();
    this.frames.push({
      tick: this.tick,
      t: round2(this.timeSec),
      rampage: this.rampage.active,
      bossHp: this.bossTank.hp,
      bossMaxHp: this.bossTank.maxHp,
      swarmAlive,
      killStreak: this.killStreak,
      activeBullets: this.bullets.length,
      tanks: this.tanks.map((t) => ({
        id: t.id,
        team: t.team,
        x: round1(t.x),
        y: round1(t.y),
        a: round2(t.angle),
        alive: t.alive ? 1 : 0,
        hp: t.hp,
        maxHp: t.maxHp,
        r: t.radius,
        mv: t.lastDecision.move,
        tn: t.lastDecision.turn,
        sh: t.lastDecision.shoot ? 1 : 0,
        ...(t.shieldCharges > 0 ? { shield: t.shieldCharges } : {}),
        ...(t.rapidFireSec > 0 ? { rapid: 1 } : {}),
      })),
      bullets: this.bullets.map((b) => ({
        id: b.id,
        o: b.ownerId,
        team: b.team, // "white" | "black"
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

    const secBucket = Math.floor(this.timeSec);
    const prevBucket = this.sparklineBySec.get(secBucket);
    if (!prevBucket || this.bullets.length > prevBucket.activeBullets) {
      this.sparklineBySec.set(secBucket, {
        sec: secBucket,
        activeBullets: this.bullets.length,
        swarmAlive,
        bossHp: this.bossTank.hp,
        rampage: this.rampage.active,
      });
    }

    // 8. Check win condition
    if (!this.bossTank.alive) {
      this.finished = true;
      this.winnerTeam = 'black_swarm';
    } else if (swarmAlive === 0) {
      this.finished = true;
      this.winnerTeam = 'white_boss';
    } else if (this.timeSec >= this.config.maxMatchSec) {
      this.finished = true;
      this.winnerTeam = swarmAlive <= 2 ? 'white_boss' : 'black_swarm';
      this.events.push({
        tick: this.tick,
        t: round2(this.timeSec),
        type: 'time_limit',
        winnerTeam: this.winnerTeam,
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

  getSparkline() {
    return [...this.sparklineBySec.values()].sort((a, b) => a.sec - b.sec);
  }
}
