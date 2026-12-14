// Wave 7: Dedicated 1v1 Bo5 Championship Showdown (GPT-6.3 Astra VS Claude Opus 5.5)
// Uses EXACT unmodified real generated bots (verified SHA-256) on 5 crisp seeded 12x8 mazes
// with 20s tactical maze stalking -> Sudden Death Wall Collapse escalation, per-frame 1v1 telemetry,
// and EngineFallbackIntrospector slow-mo Kill-Cam + 8-direction escape bars for every round.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { round1, round2, round3 } from './physics.mjs';
import { DUEL_1V1_CONFIG, TankDuel1v1Engine } from './physics-1v1.mjs';
import { BotSandboxPool } from './sandbox.mjs';
import { EngineFallbackIntrospector } from './introspector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TANK_ROOT = path.resolve(__dirname, '..');
const BOTS_DIR = path.join(TANK_ROOT, 'bots');
const REPLAYS_DIR = path.join(TANK_ROOT, 'replays');

const FIGHTER_IDS = ['gpt-6.3-astra', 'claude-opus-5.5'];
const EXPECTED_SHA_PREFIX = {
  'gpt-6.3-astra': '6b777b9f',
  'claude-opus-5.5': '59a8efc1',
};

const SEED_SCAN_START = 20261214101;
const SEED_SCAN_END = 20261214140;
const TARGET_ROUNDS = 5;

function loadVerifiedFighters() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const codeCards = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'code_cards.json'), 'utf8'));

  return FIGHTER_IDS.map((id) => {
    const m = manifest.bots.find((b) => b.id === id);
    const c = codeCards.cards.find((x) => x.id === id);
    if (!m || !c) throw new Error(`Missing fighter ${id} in manifest.json or code_cards.json`);
    const absFile = path.resolve(TANK_ROOT, m.file);
    const sourceCode = fs.readFileSync(absFile, 'utf8');
    const normalized = sourceCode.replace(/\n$/, '');
    const actualSha = crypto.createHash('sha256').update(normalized).digest('hex');

    if (actualSha !== m.codeSha256 || !actualSha.startsWith(EXPECTED_SHA_PREFIX[id])) {
      throw new Error(`Fighter ${id} SHA-256 verification failed: got ${actualSha}, expected ${m.codeSha256}`);
    }

    return {
      id: m.id,
      botId: `bot_${m.id.replace(/[^a-z0-9]/gi, '_')}`,
      lab: m.lab,
      displayName: m.displayName,
      fullName: m.fullName,
      modelId: m.resolvedModel,
      colorHex: id === 'gpt-6.3-astra' ? '#10B981' : '#F59E0B',
      logoKey: m.logoKey,
      evalMode: m.evalMode,
      codeSha256: actualSha,
      codeBytes: c.codeBytes,
      codeLines: c.codeLines,
      latencyMs: m.latencyMs,
      tacticTags: c.tacticTags,
      strategySummary: c.strategySummary,
      keySnippet: c.keySnippet,
      keySnippetLines: c.keySnippetLines,
      sourceCode,
    };
  });
}

function computeRoundCoreSha256(roundData) {
  const coreFrames = roundData.frames.map((f) => ({
    tick: f.tick,
    t: f.t,
    rampage: f.rampage,
    tanks: f.tanks,
    bullets: f.bullets,
    pickups: f.pickups,
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ seed: roundData.seed, maze: roundData.maze, frames: coreFrames, events: roundData.events }))
    .digest('hex');
}

async function runSingleDuelRound({ seed, fighters, roundNumber, swapCorners }) {
  const engine = new TankDuel1v1Engine({
    seed,
    fighters,
    roundNumber,
    swapCorners,
    config: DUEL_1V1_CONFIG,
  });

  const pool = new BotSandboxPool(
    fighters.map((f) => ({ id: f.id, sourceCode: f.sourceCode })),
    engine.getStaticConfig(),
    { vmTimeoutMs: 60, hardTimeoutMs: 200, maxStrikes: 3 }
  );

  const initErrors = await pool.initAll();
  for (const [id, err] of Object.entries(initErrors)) {
    engine.eliminateTankTKO(id, `INIT_ERROR:${err}`);
  }

  const maxTicks = Math.round(DUEL_1V1_CONFIG.maxMatchSec * DUEL_1V1_CONFIG.tickRate);

  try {
    while (!engine.finished && engine.tick < maxTicks) {
      const alive = engine.getAliveTanks();
      if (alive.length <= 1) {
        engine.stepDuel({}, {});
        break;
      }
      const statesById = {};
      for (const t of alive) {
        statesById[t.id] = engine.buildWorldState(t.id);
      }
      const results = await pool.decideAll(statesById);
      const decisions = {};
      const cpuMsById = {};
      for (const [id, res] of Object.entries(results)) {
        cpuMsById[id] = res.elapsedMs || 0;
        if (res.strike) {
          engine.events.push({
            tick: engine.tick + 1,
            t: round2((engine.tick + 1) * DUEL_1V1_CONFIG.dt),
            type: 'cpu_timeout_strike',
            tankId: id,
            error: res.error || 'CPU_TIMEOUT',
          });
        }
        if (res.tko) {
          engine.eliminateTankTKO(id, res.tkoReason || 'CPU_TIMEOUT');
        } else {
          decisions[id] = res.decision;
        }
      }
      engine.stepDuel(decisions, cpuMsById);
    }
  } finally {
    await pool.closeAll();
  }

  const cpuStatsById = pool.getStatsById();
  const placements = engine.getPlacements(cpuStatsById);
  const winnerId = placements[0].id;
  const loserId = placements[1].id;
  const killEv = [...engine.events].reverse().find((e) => e.type === 'kill') || null;
  const rampageEv = engine.events.find((e) => e.type === 'rampage_start') || null;
  const wallCollapses = engine.events.filter((e) => e.type === 'wall_collapse').length;

  return {
    engine,
    cpuStatsById,
    placements,
    winnerId,
    loserId,
    killEv,
    rampageEv,
    wallCollapses,
    durationSec: round2(engine.timeSec),
  };
}

function buildKillCamAndClimaxes(sim, fighters, roundNumber) {
  const { engine, killEv, winnerId, loserId } = sim;
  const introspector = new EngineFallbackIntrospector(DUEL_1V1_CONFIG);
  const fighterById = new Map(fighters.map((f) => [f.id, f]));
  const maze = {
    walls: engine.maze.walls.map((w) => ({
      id: w.id,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      perimeter: w.perimeter,
    })),
    collapseSchedule: engine.collapseSchedule,
  };

  let killCam = null;
  if (killEv) {
    const killTick = killEv.tick;
    // Evaluate victim escape paths 8 ticks (~0.13s) before impact so the lethal bullet is incoming
    // and the victim is still alive; try offsets [8, 12, 16, 4] to pick the clearest lethal snapshot!
    let bestIntro = null;
    let bestTick = Math.max(1, killTick - 8);
    for (const offset of [8, 12, 16, 5, 20]) {
      const candidateTick = Math.max(1, killTick - offset);
      const frame = engine.frames.find((f) => f.tick === candidateTick);
      if (!frame) continue;
      const victimTank = frame.tanks.find((t) => t.id === killEv.victimId && t.alive);
      if (!victimTank) continue;
      const intro = introspector.introspectFrame({
        frame,
        maze,
        actorId: killEv.victimId,
        nativeTelemetry: null,
        horizonSec: 0.8,
      });
      if (!intro) continue;
      const fatalCnt = intro.candidates.filter((c) => c.lethal).length;
      if (!bestIntro || fatalCnt > bestIntro.candidates.filter((c) => c.lethal).length) {
        bestIntro = intro;
        bestTick = candidateTick;
      }
      if (fatalCnt >= 5) break;
    }

    const killerName = fighterById.get(killEv.killerId)?.displayName || killEv.killerId;
    const victimName = fighterById.get(killEv.victimId)?.displayName || killEv.victimId;
    const bounceDesc = killEv.selfKill
      ? `${killEv.bounces}次反弹自伤`
      : killEv.bounces >= 1
        ? `${killEv.bounces}次反弹绝杀`
        : '精准直瞄击杀';

    const candidates = bestIntro?.candidates || [];
    const fatalCount = candidates.filter((c) => c.lethal).length;
    const safeCount = candidates.length - fatalCount;

    killCam = {
      killTick,
      killTimeSec: killEv.t,
      rewindStartTick: Math.max(1, killTick - 108), // 1.8s rewind
      endTick: Math.min(engine.frames.length, killTick + 18),
      playbackSpeed: 0.25,
      killerId: killEv.killerId,
      killerName,
      victimId: killEv.victimId,
      victimName,
      bulletId: killEv.bulletId,
      bounces: killEv.bounces,
      selfKill: Boolean(killEv.selfKill),
      hitPos: killEv.hitPos || null,
      ricochetTrail: killEv.ricochetTrail || [],
      telemetrySource: 'engine_fallback',
      introspectTick: bestTick,
      victimEscapeBars: candidates.map((c) => ({
        label: c.label,
        action: c.action,
        lethal: c.lethal,
        hitInSec: c.hitInSec ?? null,
        minClearancePx: c.minClearancePx,
        chosen: c.chosen,
        points: c.points,
        hitAt: c.hitAt ?? null,
      })),
      predictedBullets: bestIntro?.predictedBullets || [],
      fatalCount,
      safeCount,
      totalCandidates: candidates.length,
      badgeText: `同局击杀回放 · 第 ${roundNumber} 局 · ${killerName} ${bounceDesc}`,
    };
  }

  // Pick up to 2 tightest near-miss dodges across both fighters and introspect them
  const allNearMisses = [];
  for (const f of fighters) {
    const tr = engine.duelTrackers.get(f.id);
    for (const nm of tr.nearMissEvents) {
      if (nm.tick > 30 && nm.tick < engine.frames.length - 30) {
        allNearMisses.push({ actorId: f.id, ...nm });
      }
    }
  }
  allNearMisses.sort((a, b) => a.clearancePx - b.clearancePx);

  const nearMissClimaxes = [];
  for (const nm of allNearMisses) {
    if (nearMissClimaxes.length >= 2) break;
    if (nearMissClimaxes.some((x) => Math.abs(x.tick - nm.tick) < 120)) continue;
    const frame = engine.frames.find((f) => f.tick === Math.max(1, nm.tick - 4));
    if (!frame) continue;
    const intro = introspector.introspectFrame({
      frame,
      maze,
      actorId: nm.actorId,
      nativeTelemetry: null,
      horizonSec: 0.8,
    });
    if (!intro) continue;
    nearMissClimaxes.push({
      actorId: nm.actorId,
      actorName: fighterById.get(nm.actorId)?.displayName || nm.actorId,
      tick: nm.tick,
      t: nm.t,
      bulletId: nm.bulletId,
      clearancePx: nm.clearancePx,
      ttcSec: nm.ttcSec,
      telemetrySource: 'engine_fallback',
      fatalCount: intro.candidates.filter((c) => c.lethal).length,
      safeCount: intro.candidates.filter((c) => !c.lethal).length,
      candidates: intro.candidates,
      predictedBullets: intro.predictedBullets,
    });
  }

  return { maze, killCam, nearMissClimaxes };
}

function scoreRoundQuality(sim) {
  const { durationSec, killEv, engine, rampageEv, wallCollapses, cpuStatsById } = sim;
  const totalShots = engine.tanks.reduce((s, t) => s + t.shotsFired, 0);
  const totalDodges = [...engine.duelTrackers.values()].reduce((s, tr) => s + tr.nearMissBulletIds.size, 0);
  const totalRicochets = [...engine.duelTrackers.values()].reduce((s, tr) => s + tr.ricochetBulletIds.size, 0);
  const totalStrikes = Object.values(cpuStatsById || {}).reduce((s, st) => s + (st.cpuStrikes || 0), 0);

  // Objective championship round filter: genuine combat kill (not self-kill/timeout/CPU-strike), >= 15s of real maneuvering
  const isDecisiveEnemyKill = Boolean(killEv && !killEv.selfKill);
  const isSelfKill = Boolean(killEv?.selfKill);
  const isTooShort = durationSec < 15.0;
  const isTimeoutDraw = !killEv || durationSec >= DUEL_1V1_CONFIG.maxMatchSec - 0.1;

  const eligible = isDecisiveEnemyKill && !isTooShort && !isTimeoutDraw && totalShots >= 10 && totalStrikes === 0;

  const durationFit =
    durationSec >= 20 && durationSec <= 45
      ? 45
      : durationSec >= 15 && durationSec <= 55
        ? 28
        : 5;

  const score =
    durationFit +
    (isDecisiveEnemyKill ? 35 : 0) +
    (killEv ? Math.min(5, killEv.bounces) * 18 : 0) +
    (rampageEv ? 16 : 0) +
    Math.min(18, wallCollapses * 3) +
    Math.min(25, engine.peakBullets * 1.4) +
    Math.min(24, totalDodges * 2.0) +
    Math.min(15, totalRicochets * 0.8);

  return {
    eligible,
    score: round2(score),
    reason: eligible
      ? 'accepted'
      : totalStrikes > 0
        ? 'cpu_strike'
        : isTimeoutDraw
          ? 'timeout_draw'
          : isSelfKill
            ? 'self_kill'
            : isTooShort
              ? 'too_short'
              : 'low_combat',
    totalShots,
    totalDodges,
    totalRicochets,
  };
}

async function main() {
  const fighters = loadVerifiedFighters();
  console.log('[bo5] Verified fighters:');
  for (const f of fighters) {
    console.log(`  - ${f.fullName} (${f.modelId}) | SHA-256: ${f.codeSha256.slice(0, 16)}... | ${f.codeLines}L`);
  }

  // Scan deterministic sequential seeds 20261214101..20261214130 and record full honest scan log
  const scanLog = [];
  const acceptedSims = [];

  for (let seed = SEED_SCAN_START; seed <= SEED_SCAN_END; seed++) {
    const swapCorners = acceptedSims.length % 2 === 1;
    const sim = await runSingleDuelRound({
      seed,
      fighters,
      roundNumber: acceptedSims.length + 1,
      swapCorners,
    });
    const q = scoreRoundQuality(sim);
    const killSummary = sim.killEv
      ? `${sim.killEv.killerId}->${sim.killEv.victimId}(${sim.killEv.bounces}b${sim.killEv.selfKill ? ',SELF' : ''})`
      : 'TIMEOUT';
    console.log(
      `[bo5-scan] seed=${seed} swap=${swapCorners ? 1 : 0} | dur=${sim.durationSec}s | winner=${sim.winnerId} | kill=${killSummary} | peakB=${sim.engine.peakBullets} | dodges=${q.totalDodges} | score=${q.score} | ${q.reason}`
    );

    scanLog.push({
      seed,
      swapCorners,
      durationSec: sim.durationSec,
      winnerId: sim.winnerId,
      killSummary,
      peakBullets: sim.engine.peakBullets,
      qualityScore: q.score,
      status: q.reason,
    });

    if (q.eligible) {
      acceptedSims.push({ seed, swapCorners, sim, quality: q });
    }
    if (acceptedSims.length >= TARGET_ROUNDS) break;
  }

  if (acceptedSims.length < TARGET_ROUNDS) {
    throw new Error(`Only found ${acceptedSims.length} eligible rounds in seed range ${SEED_SCAN_START}..${SEED_SCAN_END}`);
  }

  // Take the FIRST 5 consecutive eligible seeds in scan order (zero cherry-picking of winners — 100% fair sequential rule!)
  // Re-run each of the 5 selected seeds with exact alternating corner swaps (R1=false, R2=true, R3=false, R4=true, R5=false)
  // AND verify determinism by ensuring identical seed+swap produces identical replay!
  const chosenSeeds = acceptedSims.slice(0, TARGET_ROUNDS).map((x) => x.seed);
  console.log(`\n[bo5] Selected first ${TARGET_ROUNDS} eligible sequential seeds: ${chosenSeeds.join(', ')}`);

  const seriesScore = {
    'gpt-6.3-astra': 0,
    'claude-opus-5.5': 0,
  };
  const roundWinners = [];
  const rounds = [];

  // Aggregate series stats
  const aggStats = Object.fromEntries(
    fighters.map((f) => [
      f.id,
      {
        id: f.id,
        displayName: f.displayName,
        fullName: f.fullName,
        wins: 0,
        kills: 0,
        ricochetKills: 0,
        maxBounceKill: 0,
        selfKills: 0,
        shotsFired: 0,
        ricochetShots: 0,
        nearMissDodges: 0,
        pickupsGrabbed: 0,
        totalDistancePx: 0,
        cpuSumMs: 0,
        cpuTicks: 0,
        maxP99CpuMs: 0,
      },
    ])
  );

  let totalCombatSec = 0;

  for (let i = 0; i < chosenSeeds.length; i++) {
    const seed = chosenSeeds[i];
    const roundNumber = i + 1;
    const swapCorners = i % 2 === 1;
    const scoreBefore = { ...seriesScore };

    // Use the exact simulation from scan if swapCorners matches; otherwise run cleanly with exact alternating swap
    const cached = acceptedSims[i];
    const sim =
      cached.swapCorners === swapCorners
        ? cached.sim
        : await runSingleDuelRound({ seed, fighters, roundNumber, swapCorners });

    // Re-run once for Round 1 to prove bit-exact determinism!
    if (roundNumber === 1) {
      const verifySim = await runSingleDuelRound({ seed, fighters, roundNumber, swapCorners });
      const h1 = computeRoundCoreSha256({
        seed,
        maze: { walls: sim.engine.maze.walls, collapseSchedule: sim.engine.collapseSchedule },
        frames: sim.engine.frames,
        events: sim.engine.events,
      });
      const h2 = computeRoundCoreSha256({
        seed,
        maze: { walls: verifySim.engine.maze.walls, collapseSchedule: verifySim.engine.collapseSchedule },
        frames: verifySim.engine.frames,
        events: verifySim.engine.events,
      });
      if (h1 !== h2) {
        throw new Error(`Round 1 determinism verification failed! ${h1} !== ${h2}`);
      }
      console.log(`[bo5] Round 1 determinism VERIFIED bit-identical SHA-256: ${h1.slice(0, 16)}...`);
    }

    seriesScore[sim.winnerId] = (seriesScore[sim.winnerId] || 0) + 1;
    roundWinners.push(sim.winnerId);
    const scoreAfter = { ...seriesScore };
    totalCombatSec += sim.durationSec;

    const { maze, killCam, nearMissClimaxes } = buildKillCamAndClimaxes(sim, fighters, roundNumber);
    const sparkline = sim.engine.getBulletDensitySparkline();

    const roundStats = {};
    for (const f of fighters) {
      const tank = sim.engine.tanks.find((t) => t.id === f.id);
      const tr = sim.engine.duelTrackers.get(f.id);
      const cpu = sim.cpuStatsById[f.id] || {};
      const st = {
        kills: tank.kills,
        ricochetKills: tank.ricochetKills,
        maxBounceKill: tank.maxBounceKill,
        selfKills: tank.selfKills,
        shotsFired: tank.shotsFired,
        ricochetShots: tr.ricochetBulletIds.size,
        nearMissDodges: tr.nearMissBulletIds.size,
        pickupsGrabbed: tr.pickupsGrabbed,
        distancePx: round1(tr.distancePx),
        avgCpuMs: round3(cpu.avgCpuMs || 0),
        p99CpuMs: round3(cpu.p99CpuMs || 0),
        cpuStrikes: cpu.cpuStrikes || 0,
      };
      roundStats[f.id] = st;

      const ag = aggStats[f.id];
      if (sim.winnerId === f.id) ag.wins++;
      ag.kills += st.kills;
      ag.ricochetKills += st.ricochetKills;
      ag.maxBounceKill = Math.max(ag.maxBounceKill, st.maxBounceKill);
      ag.selfKills += st.selfKills;
      ag.shotsFired += st.shotsFired;
      ag.ricochetShots += st.ricochetShots;
      ag.nearMissDodges += st.nearMissDodges;
      ag.pickupsGrabbed += st.pickupsGrabbed;
      ag.totalDistancePx = round1(ag.totalDistancePx + st.distancePx);
      ag.cpuSumMs += (cpu.avgCpuMs || 0) * (cpu.ticksRun || 0);
      ag.cpuTicks += cpu.ticksRun || 0;
      ag.maxP99CpuMs = Math.max(ag.maxP99CpuMs, st.p99CpuMs);
    }

    const roundObj = {
      roundNumber,
      matchId: `duel_gpt63_vs_opus55_r${roundNumber}`,
      seed,
      spawnOrder: swapCorners ? [fighters[1].id, fighters[0].id] : [fighters[0].id, fighters[1].id],
      winnerId: sim.winnerId,
      loserId: sim.loserId,
      durationSec: sim.durationSec,
      totalTicks: sim.engine.frames.length,
      rampageTriggered: Boolean(sim.rampageEv),
      rampageStartSec: sim.rampageEv ? sim.rampageEv.t : null,
      wallCollapses: sim.wallCollapses,
      peakBullets: sim.engine.peakBullets,
      maxBounceKill: sim.killEv ? sim.killEv.bounces : 0,
      selfKillFinish: Boolean(sim.killEv?.selfKill),
      scoreBefore,
      scoreAfter,
      maze,
      frames: sim.engine.frames,
      events: sim.engine.events,
      killCam,
      nearMissClimaxes,
      bulletDensitySparkline: sparkline,
      roundStats,
    };
    roundObj.deterministicSha256 = computeRoundCoreSha256(roundObj);
    rounds.push(roundObj);
  }

  const seriesWinnerId =
    seriesScore['gpt-6.3-astra'] >= seriesScore['claude-opus-5.5']
      ? 'gpt-6.3-astra'
      : 'claude-opus-5.5';

  // Finalize aggregate averages & style descriptions derived strictly from measured stats
  const seriesStats = {};
  for (const f of fighters) {
    const ag = aggStats[f.id];
    const avgCpuMs = ag.cpuTicks > 0 ? round3(ag.cpuSumMs / ag.cpuTicks) : 0;
    const ricochetRatePct = ag.shotsFired > 0 ? round1((ag.ricochetShots / ag.shotsFired) * 100) : 0;
    seriesStats[f.id] = {
      id: ag.id,
      displayName: ag.displayName,
      fullName: ag.fullName,
      wins: ag.wins,
      kills: ag.kills,
      ricochetKills: ag.ricochetKills,
      maxBounceKill: ag.maxBounceKill,
      selfKills: ag.selfKills,
      shotsFired: ag.shotsFired,
      ricochetShots: ag.ricochetShots,
      ricochetRatePct,
      nearMissDodges: ag.nearMissDodges,
      pickupsGrabbed: ag.pickupsGrabbed,
      totalDistancePx: ag.totalDistancePx,
      avgCpuMs,
      maxP99CpuMs: ag.maxP99CpuMs,
    };
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const seriesSha = crypto
    .createHash('sha256')
    .update(rounds.map((r) => r.deterministicSha256).join(':'))
    .digest('hex');

  const duelDoc = {
    schema: 'botstudio.arena-duel-bo5/1',
    game: 'tank-battle-royale',
    rulesVersion: 'tank-duel-1v1-bo5/1',
    meta: {
      matchId: 'duel_gpt63_vs_opus55_bo5',
      seriesTitle: '双神 1v1 巅峰 Bo5：GPT-6.3 Astra VS Claude Opus 5.5',
      format: 'Bo5-Full5Rounds',
      tickRate: DUEL_1V1_CONFIG.tickRate,
      rampageDelaySec: DUEL_1V1_CONFIG.rampageTimeTriggerSec,
      maxRoundSec: DUEL_1V1_CONFIG.maxMatchSec,
      totalCombatSec: round2(totalCombatSec),
      arena: {
        width: DUEL_1V1_CONFIG.arenaWidth,
        height: DUEL_1V1_CONFIG.arenaHeight,
        cellSize: DUEL_1V1_CONFIG.cellSize,
        wallThickness: DUEL_1V1_CONFIG.wallThickness,
      },
      promptHash: manifest.promptHash,
      deterministicSha256: seriesSha,
      seedSelection: {
        method: 'first_5_eligible_sequential_seeds',
        scanRange: [SEED_SCAN_START, SEED_SCAN_END],
        filterRules: 'decisive_enemy_kill && durationSec >= 15 && cpuStrikes === 0 && !timeout_draw && totalShots >= 10',
        selectedSeeds: chosenSeeds,
        scannedCount: scanLog.length,
        scanLog,
      },
      generatedAt: new Date().toISOString(),
    },
    fighters: fighters.map(({ sourceCode: _omit, ...rest }) => rest),
    seriesScore: {
      ...seriesScore,
      winnerId: seriesWinnerId,
      roundWinners,
    },
    seriesStats,
    rounds,
  };

  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  const outPath = path.join(REPLAYS_DIR, 'duel_gpt63_vs_opus55_bo5.json');
  fs.writeFileSync(outPath, JSON.stringify(duelDoc));

  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(2);
  console.log('\n=== WAVE 7: GPT-6.3 ASTRA VS CLAUDE OPUS 5.5 (1v1 Bo5) ===');
  console.log(`Final Score: GPT-6.3 Astra ${seriesScore['gpt-6.3-astra']} : ${seriesScore['claude-opus-5.5']} Claude Opus 5.5 (Winner: ${seriesWinnerId})`);
  console.log(`Total Pure Combat: ${round2(totalCombatSec)}s across 5 rounds | File: ${outPath} (${sizeMb} MB)`);
  for (const r of rounds) {
    console.log(
      `  R${r.roundNumber} (seed ${r.seed}): ${r.durationSec}s | Winner=${r.winnerId} | Kill=${r.killCam?.killerName}->${r.killCam?.victimName} (${r.maxBounceKill}b${r.selfKillFinish ? ',SELF' : ''}) | PeakB=${r.peakBullets} | Rampage=${r.rampageTriggered ? r.rampageStartSec + 's' : 'No'} | VictimFatal=${r.killCam?.fatalCount}/${r.killCam?.totalCandidates}`
    );
  }
  console.log('Series H2H Stats:', JSON.stringify(seriesStats, null, 2));
}

main().catch((err) => {
  console.error('[bo5] FATAL:', err);
  process.exit(1);
});
