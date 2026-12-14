// EngineFallbackIntrospector & Auto-Director Highlight Detector
// Computes exact deterministic 0.8s bullet trajectories, TTC collision warning,
// and 8-candidate escape paths using physics.mjs CCD when a bot does not emit native telemetry.
// Tags telemetrySource honestly: "bot" vs "engine_fallback".

import {
  ARENA_CONFIG,
  stepBulletCCD,
  resolveTankWalls,
  round1,
  round2,
} from './physics.mjs';

const CANDIDATE_ACTIONS = [
  { move: 1, turn: 0, label: '前进直行' },
  { move: 1, turn: -1, label: '前进左转' },
  { move: 1, turn: 1, label: '前进右转' },
  { move: 0, turn: 0, label: '停车让弹' },
  { move: -1, turn: 0, label: '倒车直退' },
  { move: -1, turn: -1, label: '倒车左转' },
  { move: -1, turn: 1, label: '倒车右转' },
  { move: 0, turn: -1, label: '原地左转' },
  { move: 0, turn: 1, label: '原地右转' },
];

/**
 * Reconstruct the active walls at a specific tick from maze.walls and maze.collapseSchedule.
 */
export function getWallsAtTick(maze, tick) {
  const collapsedSet = new Set();
  for (const item of maze.collapseSchedule || []) {
    if (item.collapseTick <= tick) collapsedSet.add(item.wallId);
  }
  return maze.walls.map((w) => ({
    ...w,
    intact: !collapsedSet.has(w.id),
  }));
}

/**
 * Forward-simulate all active bullets for `horizonSec` (default 0.8s = 48 ticks).
 * Returns:
 * - predictedBullets: visual polyline traces for X-Ray rendering
 * - bulletPositionsByStep: [step][bulletIdx] = { x, y, ownerId, bounces, ageSec }
 */
export function predictBulletsForward(frameBullets, walls, horizonSec = 0.8, config = ARENA_CONFIG) {
  const steps = Math.max(1, Math.round(horizonSec / config.dt));
  const simBullets = frameBullets.map((b) => ({
    id: b.id,
    ownerId: b.o ?? b.ownerId,
    x: b.x,
    y: b.y,
    vx: b.vx,
    vy: b.vy,
    bounces: b.b ?? b.bounces ?? 0,
    ageSec: 0.5, // already active
    expired: false,
    ricochetHistory: [],
    trail: [[round1(b.x), round1(b.y)]],
  }));

  const bulletPositionsByStep = Array.from({ length: steps }, () => []);

  for (let s = 0; s < steps; s++) {
    for (let bi = 0; bi < simBullets.length; bi++) {
      const b = simBullets[bi];
      if (b.expired) continue;
      stepBulletCCD(b, walls, config.dt, s, s * config.dt, config, true);
      bulletPositionsByStep[s].push({
        id: b.id,
        ownerId: b.ownerId,
        x: b.x,
        y: b.y,
        bounces: b.bounces,
      });
    }
  }

  const predictedBullets = simBullets.map((b) => {
    const pts = [...b.trail];
    const last = pts[pts.length - 1];
    const endPt = [round1(b.x), round1(b.y)];
    if (!last || last[0] !== endPt[0] || last[1] !== endPt[1]) {
      pts.push(endPt);
    }
    return {
      id: b.id,
      ownerId: b.ownerId,
      bounces: b.bounces,
      points: pts,
    };
  });

  return { predictedBullets, bulletPositionsByStep, steps };
}

/**
 * Simulate one candidate (move, turn) action for `steps` ticks against predicted bullet positions.
 */
function simulateCandidate(actorTank, action, walls, bulletPositionsByStep, config = ARENA_CONFIG) {
  const steps = bulletPositionsByStep.length;
  const hitRadius = config.tankRadius + config.bulletRadius;
  const tank = {
    x: actorTank.x,
    y: actorTank.y,
    angle: actorTank.a ?? actorTank.angle ?? 0,
  };

  const points = [[round1(tank.x), round1(tank.y)]];
  let lethal = false;
  let hitAt = null;
  let hitInSec = null;
  let hitBulletId = null;
  let minClearancePx = 999.0;

  const sampleStride = Math.max(1, Math.floor(steps / 10));

  for (let s = 0; s < steps; s++) {
    tank.angle += action.turn * config.turnRate * config.dt;
    const speed = action.move >= 0 ? action.move * config.maxForwardSpeed : action.move * config.maxReverseSpeed;
    tank.x += Math.cos(tank.angle) * speed * config.dt;
    tank.y += Math.sin(tank.angle) * speed * config.dt;
    resolveTankWalls(tank, walls, config);

    const stepBullets = bulletPositionsByStep[s];
    for (let bi = 0; bi < stepBullets.length; bi++) {
      const b = stepBullets[bi];
      const dist = Math.hypot(tank.x - b.x, tank.y - b.y);
      const clearance = dist - hitRadius;
      if (clearance < minClearancePx) minClearancePx = clearance;
      if (clearance <= 0 && !lethal) {
        lethal = true;
        hitAt = [round1(tank.x), round1(tank.y)];
        hitInSec = round2((s + 1) * config.dt);
        hitBulletId = b.id;
      }
    }

    if ((s + 1) % sampleStride === 0 || s === steps - 1 || lethal) {
      points.push([round1(tank.x), round1(tank.y)]);
    }
    if (lethal) break;
  }

  return {
    action: { move: action.move, turn: action.turn, shoot: Boolean(actorTank.sh) },
    label: action.label,
    points,
    lethal,
    hitAt,
    hitInSec,
    hitBulletId,
    minClearancePx: round1(Math.max(0, minClearancePx)),
    chosen: false,
  };
}

/**
 * EngineFallbackIntrospector:
 * Evaluates forward 0.8s bullet trajectories, TTC collision risk, and 8 candidate escape paths.
 * If the bot emitted valid native telemetry for this tick, preserves it and tags "bot";
 * otherwise computes exact counterfactual physics and tags "engine_fallback".
 */
export class EngineFallbackIntrospector {
  constructor(config = ARENA_CONFIG) {
    this.config = config;
  }

  introspectFrame({ frame, maze, actorId, nativeTelemetry = null, horizonSec = 0.8 }) {
    const actor = frame.tanks.find((t) => t.id === actorId);
    if (!actor || !actor.alive) return null;

    const walls = getWallsAtTick(maze, frame.tick);
    const { predictedBullets, bulletPositionsByStep } = predictBulletsForward(
      frame.bullets,
      walls,
      horizonSec,
      this.config
    );

    // Check if native bot telemetry has valid candidate paths
    const hasValidNative =
      nativeTelemetry &&
      Array.isArray(nativeTelemetry.candidates) &&
      nativeTelemetry.candidates.length >= 3;

    if (hasValidNative) {
      const chosen = nativeTelemetry.candidates.find((c) => c.chosen) || nativeTelemetry.candidates[0];
      const defaultRisk = nativeTelemetry.defaultPathRisk || this._computeDefaultRisk(actor, walls, bulletPositionsByStep);
      return {
        telemetrySource: 'bot',
        horizonSec: nativeTelemetry.horizonSec || horizonSec,
        activeBulletCount: frame.bullets.length,
        defaultPathRisk: defaultRisk,
        predictedBullets,
        candidates: nativeTelemetry.candidates.slice(0, 8),
        chosenLabel: nativeTelemetry.intentLabel || chosen?.label || '规避机动',
        minClearancePx: chosen?.minClearancePx ?? 2.0,
      };
    }

    // Engine Fallback deterministic counterfactual evaluation across 8 candidates
    const actualMove = actor.mv ?? 0;
    const actualTurn = actor.tn ?? 0;

    // Pick 8 candidates guaranteeing the actual executed (mv, tn) is included
    const selectedActions = [];
    for (const act of CANDIDATE_ACTIONS) {
      if (act.move === actualMove && act.turn === actualTurn) {
        selectedActions.push(act);
      }
    }
    for (const act of CANDIDATE_ACTIONS) {
      if (selectedActions.length >= 8) break;
      if (!selectedActions.includes(act)) selectedActions.push(act);
    }

    const candidates = selectedActions.map((act) => {
      const sim = simulateCandidate(actor, act, walls, bulletPositionsByStep, this.config);
      if (act.move === actualMove && act.turn === actualTurn) {
        sim.chosen = true;
      }
      return sim;
    });

    // If actual action wasn't the best safe option, still mark actual as chosen;
    // also ensure at least one candidate is marked chosen.
    if (!candidates.some((c) => c.chosen) && candidates.length > 0) {
      candidates[0].chosen = true;
    }

    const defaultSim =
      candidates.find((c) => c.action.move === 1 && c.action.turn === 0) ||
      simulateCandidate(actor, CANDIDATE_ACTIONS[0], walls, bulletPositionsByStep, this.config);

    const chosenCand = candidates.find((c) => c.chosen) || candidates[0];
    const safeCands = candidates.filter((c) => !c.lethal);
    const bestSafe = safeCands.sort((a, b) => b.minClearancePx - a.minClearancePx)[0];

    return {
      telemetrySource: 'engine_fallback',
      horizonSec,
      activeBulletCount: frame.bullets.length,
      defaultPathRisk: {
        lethal: defaultSim.lethal,
        hitInSec: defaultSim.hitInSec,
        ...(defaultSim.hitBulletId ? { hitBulletId: defaultSim.hitBulletId } : {}),
      },
      predictedBullets,
      candidates,
      chosenLabel: chosenCand.label,
      minClearancePx: chosenCand.lethal && bestSafe ? bestSafe.minClearancePx : chosenCand.minClearancePx,
      fatalCount: candidates.filter((c) => c.lethal).length,
      safeCount: safeCands.length,
    };
  }

  _computeDefaultRisk(actor, walls, bulletPositionsByStep) {
    const sim = simulateCandidate(actor, CANDIDATE_ACTIONS[0], walls, bulletPositionsByStep, this.config);
    return {
      lethal: sim.lethal,
      hitInSec: sim.hitInSec,
      ...(sim.hitBulletId ? { hitBulletId: sim.hitBulletId } : {}),
    };
  }
}

/**
 * Auto-Director offline highlight detector:
 * Scans a completed match's frames, events, and telemetryLog to build canonical `highlights[]`:
 * 1) Top `ricochet_snipe` kills (bounces >= 2)
 * 2) Best `xray_transparent_world` narrow-escape crisis moments (3-act structure)
 */
export function detectHighlights(engine, config = ARENA_CONFIG) {
  const introspector = new EngineFallbackIntrospector(config);
  const participantById = new Map(engine.participants.map((p) => [p.id, p]));
  const highlights = [];

  // 1. Detect Ricochet Snipe highlights (kill events with bounces >= 2, non-selfKill preferred)
  const killEvents = engine.events
    .filter((e) => e.type === 'kill' && e.bounces >= 2)
    .sort((a, b) => {
      if (a.selfKill !== b.selfKill) return a.selfKill ? 1 : -1;
      if (b.bounces !== a.bounces) return b.bounces - a.bounces;
      return a.tick - b.tick;
    });

  const chosenSnipes = [];
  for (const ev of killEvents) {
    if (chosenSnipes.length >= 2) break;
    // Keep at least 180 ticks apart
    if (chosenSnipes.some((s) => Math.abs(s.tick - ev.tick) < 180)) continue;
    chosenSnipes.push(ev);
  }

  chosenSnipes.forEach((ev, idx) => {
    const killer = participantById.get(ev.killerId);
    const killerName = killer?.displayName || ev.killerId;
    const startTick = Math.max(1, ev.tick - 75);
    const endTick = Math.min(engine.frames.length, ev.tick + 25);
    highlights.push({
      id: `hl_snipe_${idx + 1}`,
      kind: 'ricochet_snipe',
      focusEntityId: ev.bulletId,
      actorId: ev.killerId,
      victimId: ev.victimId,
      bounces: ev.bounces,
      startTick,
      peakTick: ev.tick,
      endTick,
      playbackSpeed: 0.4,
      badgeText: `几何狙击视角 · ${killerName} · ${ev.bounces} 次折射追踪`,
    });
  });

  // 2. Detect X-Ray Transparent World crisis frames (stride every 12 ticks to stay fast)
  const xrayCandidates = [];
  const totalFrames = engine.frames.length;

  for (let fi = 60; fi < totalFrames - 45; fi += 12) {
    const frame = engine.frames[fi];
    if (frame.bullets.length < 4) continue;

    for (const tank of frame.tanks) {
      if (!tank.alive) continue;
      // Ensure tank survives at least 36 ticks (0.6s) after this crisis frame
      const futureFrame = engine.frames[Math.min(totalFrames - 1, fi + 36)];
      const futureTank = futureFrame.tanks.find((t) => t.id === tank.id);
      if (!futureTank || !futureTank.alive) continue;

      // Quick proximity pre-filter: count bullets within 220px
      let nearbyBullets = 0;
      let closestDist = 999;
      for (const b of frame.bullets) {
        const d = Math.hypot(b.x - tank.x, b.y - tank.y);
        if (d < 220) nearbyBullets++;
        if (d < closestDist) closestDist = d;
      }
      if (nearbyBullets < 2 || closestDist > 160) continue;

      const nativeTel = engine.telemetryLog?.get(frame.tick)?.get(tank.id) || null;
      const result = introspector.introspectFrame({
        frame,
        maze: { walls: engine.maze.walls, collapseSchedule: engine.collapseSchedule },
        actorId: tank.id,
        nativeTelemetry: nativeTel,
        horizonSec: 0.8,
      });
      if (!result) continue;

      const fatalCount = result.candidates.filter((c) => c.lethal).length;
      const safeCount = result.candidates.length - fatalCount;
      const chosenCand = result.candidates.find((c) => c.chosen);

      // Ideal X-Ray moment: real danger (fatalCount >= 2), survives (chosen not lethal or safeCount >= 1), tight clearance!
      if (fatalCount >= 2 && safeCount >= 1) {
        const rampageBonus = frame.rampage ? 25 : 0;
        const chosenSafeBonus = chosenCand && !chosenCand.lethal ? 20 : 0;
        const tightClearanceScore = Math.max(0, 24 - result.minClearancePx) * 2.2;
        const dramaScore =
          fatalCount * 10 +
          Math.min(35, frame.bullets.length * 1.5) +
          tightClearanceScore +
          rampageBonus +
          chosenSafeBonus +
          (result.telemetrySource === 'bot' ? 8 : 0);

        xrayCandidates.push({
          dramaScore,
          frameIdx: fi,
          tick: frame.tick,
          actorId: tank.id,
          fatalCount,
          safeCount,
          result,
        });
      }
    }
  }

  xrayCandidates.sort((a, b) => b.dramaScore - a.dramaScore);

  const chosenXrays = [];
  for (const cand of xrayCandidates) {
    if (chosenXrays.length >= 2) break;
    if (chosenXrays.some((x) => Math.abs(x.tick - cand.tick) < 240)) continue;
    // Avoid overlapping a ricochet snipe window
    if (chosenSnipes.some((s) => Math.abs(s.tick - cand.tick) < 90)) continue;
    chosenXrays.push(cand);
  }

  // Fallback: if a very short smoke match had no >=2-fatal crisis, still pick the tensest frame if bullets >= 2
  if (chosenXrays.length === 0 && totalFrames > 60) {
    let bestFrame = null;
    for (let fi = 30; fi < totalFrames - 25; fi += 15) {
      const f = engine.frames[fi];
      if (!bestFrame || f.bullets.length > bestFrame.bullets.length) bestFrame = f;
    }
    if (bestFrame && bestFrame.bullets.length >= 1) {
      const actor = bestFrame.tanks.find((t) => t.alive);
      if (actor) {
        const nativeTel = engine.telemetryLog?.get(bestFrame.tick)?.get(actor.id) || null;
        const result = introspector.introspectFrame({
          frame: bestFrame,
          maze: { walls: engine.maze.walls, collapseSchedule: engine.collapseSchedule },
          actorId: actor.id,
          nativeTelemetry: nativeTel,
          horizonSec: 0.8,
        });
        if (result) {
          chosenXrays.push({
            dramaScore: 10,
            tick: bestFrame.tick,
            actorId: actor.id,
            fatalCount: result.candidates.filter((c) => c.lethal).length,
            safeCount: result.candidates.filter((c) => !c.lethal).length,
            result,
          });
        }
      }
    }
  }

  chosenXrays.forEach((x, idx) => {
    const actor = participantById.get(x.actorId);
    const actorName = actor?.displayName || x.actorId;
    const triggerTick = x.tick;
    const scanTick = triggerTick;
    const evalTick = Math.min(totalFrames, triggerTick + 8);
    const act3Start = Math.min(totalFrames, evalTick + 2);
    const act3End = Math.min(totalFrames, act3Start + 42);
    const res = x.result;

    highlights.push({
      id: `hl_xray_${idx + 1}`,
      kind: 'xray_transparent_world',
      actorId: x.actorId,
      triggerTick,
      endTick: act3End,
      telemetrySource: res.telemetrySource,
      badgeText: `AI 视角 · ${actorName} · 通透世界`,
      acts: [
        {
          act: 1,
          name: '扫描',
          holdSec: 1.4,
          tick: scanTick,
          activeBulletCount: res.activeBulletCount,
          horizonSec: res.horizonSec,
          defaultPathRisk: res.defaultPathRisk,
        },
        {
          act: 2,
          name: '推演',
          holdSec: 2.2,
          tick: evalTick,
          fatalCount: x.fatalCount,
          totalCandidates: res.candidates.length,
          candidates: res.candidates,
          predictedBullets: res.predictedBullets,
        },
        {
          act: 3,
          name: '慢动作兑现',
          speed: 0.3,
          fromTick: act3Start,
          toTick: act3End,
          caption: `慢动作实景兑现 · ${res.chosenLabel}极限擦弹`,
          minClearancePx: res.minClearancePx,
        },
      ],
    });
  });

  // Sort highlights chronologically
  highlights.sort((a, b) => (a.startTick ?? a.triggerTick) - (b.startTick ?? b.triggerTick));
  return highlights;
}
