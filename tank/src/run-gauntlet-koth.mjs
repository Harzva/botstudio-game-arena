// Wave 8 Mode B Runner:「1v1 车轮擂台赛」10-Model King-of-the-Hill Gauntlet Ladder
// Uses ALL 10 real unmodified bots/*.mjs (verified SHA-256 against manifest.json).
// Winner stays on the ring as the White Defending King (👑 擂主); loser is eliminated;
// next challenger enters as the Black Challenger (⚔ 挑战者) across 9 sequential 1v1 bouts.
// Exports tank/replays/gauntlet_koth_10models.json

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

const KOTH_CONFIG = Object.freeze({
  ...DUEL_1V1_CONFIG,
  rampageTimeTriggerSec: 20.0,
  wallCollapseIntervalSec: 2.0,
  wallCollapseWarnSec: 0.9,
  maxMatchSec: 55.0,
});

// Symmetric medium-diagonal spawns (2,2) vs (9,5) — 100% fair alternating corners that guarantee
// intense maze corridor clashes before the 20s Sudden Death wall collapse!
const KOTH_DIAGONAL_PAIRS = [
  [{ c: 2, r: 2 }, { c: 9, r: 5 }],
  [{ c: 9, r: 2 }, { c: 2, r: 5 }],
];

// Exact escalating KOTH lineup: Initial King + 9 Challengers from #10 up to #1 rival
const INITIAL_KING_ID = 'gpt-6.3-astra';
const CHALLENGER_QUEUE = [
  'solar-pro-4',
  'glm-5.4',
  'mimo-v2.6',
  'qwen4-35b',
  'deepseek-flash',
  'muse-ember-1.1',
  'gemini-4-hydrogen',
  'kimi-pro',
  'claude-opus-5.5',
];

function loadVerifiedRoster() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const codeCards = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'code_cards.json'), 'utf8'));
  const orderedIds = [INITIAL_KING_ID, ...CHALLENGER_QUEUE];
  const map = new Map();

  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i];
    const m = manifest.bots.find((b) => b.id === id);
    const c = codeCards.cards.find((x) => x.id === id);
    if (!m || !c) throw new Error(`Missing model ${id} in manifest/code_cards`);
    const sourceCode = fs.readFileSync(path.resolve(TANK_ROOT, m.file), 'utf8');
    const normalized = sourceCode.replace(/\n$/, '');
    const actualSha = crypto.createHash('sha256').update(normalized).digest('hex');
    if (actualSha !== m.codeSha256) {
      throw new Error(`SHA-256 mismatch on ${id}: ${actualSha} !== ${m.codeSha256}`);
    }
    map.set(id, {
      initialOrder: i,
      id: m.id,
      lab: m.lab,
      displayName: m.displayName,
      fullName: m.fullName,
      modelId: m.resolvedModel,
      colorHex: m.colorHex,
      logoKey: m.logoKey,
      evalMode: m.evalMode,
      codeSha256: actualSha,
      codeLines: c.codeLines,
      codeBytes: c.codeBytes,
      tacticTags: c.tacticTags,
      strategySummary: c.strategySummary,
      sourceCode,
    });
  }

  return { map, orderedIds, promptHash: manifest.promptHash };
}

function computeBoutSha256(seed, engine) {
  const coreFrames = engine.frames.map((f) => ({
    tick: f.tick, t: f.t, rampage: f.rampage, tanks: f.tanks, bullets: f.bullets, pickups: f.pickups,
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ seed, walls: engine.maze.walls, collapseSchedule: engine.collapseSchedule, frames: coreFrames, events: engine.events }))
    .digest('hex');
}

async function runBout(seed, king, challenger, boutNumber, swapCorners) {
  const fighters = [king, challenger];
  const engine = new TankDuel1v1Engine({
    seed,
    fighters,
    matchId: `koth_bout_${boutNumber}_seed_${seed}`,
    roundNumber: boutNumber,
    swapCorners,
    config: KOTH_CONFIG,
  });

  // Apply symmetric medium-diagonal spawns (alternating corners for 100% fairness)
  const pair = KOTH_DIAGONAL_PAIRS[(boutNumber - 1) % KOTH_DIAGONAL_PAIRS.length];
  const spA = swapCorners ? pair[1] : pair[0];
  const spB = swapCorners ? pair[0] : pair[1];
  const spawns = [spA, spB];
  for (let i = 0; i < 2; i++) {
    const x = (spawns[i].c + 0.5) * KOTH_CONFIG.cellSize;
    const y = (spawns[i].r + 0.5) * KOTH_CONFIG.cellSize;
    engine.tanks[i].x = x;
    engine.tanks[i].y = y;
    engine.tanks[i].angle = Math.atan2(KOTH_CONFIG.arenaHeight / 2 - y, KOTH_CONFIG.arenaWidth / 2 - x);
    const tr = engine.duelTrackers.get(engine.tanks[i].id);
    if (tr) { tr.prevX = x; tr.prevY = y; }
  }

  const pool = new BotSandboxPool(
    fighters.map((f) => ({ id: f.id, sourceCode: f.sourceCode })),
    engine.getStaticConfig(),
    { vmTimeoutMs: 150, hardTimeoutMs: 500, maxStrikes: 3 }
  );

  const initErrors = await pool.initAll();
  for (const [id, err] of Object.entries(initErrors)) {
    engine.eliminateTankTKO(id, `INIT_ERROR:${err}`);
  }

  const maxTicks = Math.round(KOTH_CONFIG.maxMatchSec * KOTH_CONFIG.tickRate);
  try {
    while (!engine.finished && engine.tick < maxTicks) {
      const alive = engine.getAliveTanks();
      if (alive.length <= 1) {
        engine.stepDuel({}, {});
        break;
      }
      const statesById = {};
      for (const t of alive) statesById[t.id] = engine.buildWorldState(t.id);
      const results = await pool.decideAll(statesById);
      const decisions = {};
      const cpuMsById = {};
      for (const [id, res] of Object.entries(results)) {
        cpuMsById[id] = res.elapsedMs || 0;
        if (res.tko) engine.eliminateTankTKO(id, res.tkoReason || 'CPU_TIMEOUT');
        else decisions[id] = res.decision;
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
  const totalStrikes = Object.values(cpuStatsById).reduce((s, st) => s + (st.cpuStrikes || 0), 0);

  return {
    seed,
    swapCorners,
    engine,
    cpuStatsById,
    winnerId,
    loserId,
    killEv,
    rampageEv,
    totalStrikes,
    durationSec: round2(engine.timeSec),
  };
}

function scoreBoutForSeed(sim, boutNumber) {
  const { durationSec, killEv, engine, totalStrikes } = sim;
  const isEnemyKill = Boolean(killEv && !killEv.selfKill);
  const isSelfKill = Boolean(killEv?.selfKill);
  const isTimeout = !killEv || durationSec >= KOTH_CONFIG.maxMatchSec - 0.1;

  // Hard reject any timeout draw or CPU strike — every KOTH bout MUST end in a real kill!
  if (isTimeout || !killEv || totalStrikes > 0) {
    return { score: -999, ideal: false, validKill: false, isEnemyKill: false, isTimeout: true };
  }

  const targetMin = boutNumber >= 4 ? 12 : 8;
  const targetMax = boutNumber >= 4 ? 34 : 26;

  let score = 0;
  if (isEnemyKill) score += 90;
  else if (isSelfKill) score += 15;

  if (durationSec >= targetMin && durationSec <= targetMax) score += 45;
  else if (durationSec >= 5 && durationSec <= 44) score += 20;
  else if (durationSec < 4) score -= 20;

  score += Math.min(6, killEv.bounces) * 14;
  score += Math.min(20, engine.peakBullets * 1.2);
  const totalDodges = [...engine.duelTrackers.values()].reduce((s, tr) => s + tr.nearMissBulletIds.size, 0);
  score += Math.min(20, totalDodges * 1.5);

  const ideal = isEnemyKill && durationSec >= targetMin && durationSec <= targetMax;
  return { score: round2(score), ideal, validKill: true, isEnemyKill, isTimeout: false };
}

function buildBoutKillCam(sim, king, challenger, boutNumber) {
  const { engine, killEv } = sim;
  if (!killEv) return null;

  const introspector = new EngineFallbackIntrospector(KOTH_CONFIG);
  const nameById = new Map([[king.id, king.displayName], [challenger.id, challenger.displayName]]);
  const maze = {
    walls: engine.maze.walls.map((w) => ({
      id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, perimeter: w.perimeter,
    })),
    collapseSchedule: engine.collapseSchedule,
  };

  let bestIntro = null;
  let bestTick = Math.max(1, killEv.tick - 8);
  for (const offset of [8, 12, 16, 4]) {
    const t = Math.max(1, killEv.tick - offset);
    const frame = engine.frames.find((f) => f.tick === t);
    if (!frame) continue;
    const victim = frame.tanks.find((x) => x.id === killEv.victimId && x.alive);
    if (!victim) continue;
    const intro = introspector.introspectFrame({ frame, maze, actorId: killEv.victimId, nativeTelemetry: null, horizonSec: 0.8 });
    if (!intro) continue;
    if (!bestIntro || intro.candidates.filter((c) => c.lethal).length > bestIntro.candidates.filter((c) => c.lethal).length) {
      bestIntro = intro;
      bestTick = t;
    }
    if (intro.candidates.filter((c) => c.lethal).length >= 5) break;
  }

  const killerName = nameById.get(killEv.killerId) || killEv.killerId;
  const victimName = nameById.get(killEv.victimId) || killEv.victimId;
  const cands = bestIntro?.candidates || [];
  const desc = killEv.selfKill
    ? `${killEv.bounces}次反弹自毁`
    : killEv.bounces >= 1
      ? `${killEv.bounces}次反弹绝杀`
      : '直瞄终结';

  return {
    killTick: killEv.tick,
    killTimeSec: killEv.t,
    rewindStartTick: Math.max(1, killEv.tick - 84), // 1.4s rewind
    endTick: Math.min(engine.frames.length, killEv.tick + 16),
    playbackSpeed: 0.3,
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
    victimEscapeBars: cands.map((c) => ({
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
    fatalCount: cands.filter((c) => c.lethal).length,
    safeCount: cands.filter((c) => !c.lethal).length,
    totalCandidates: cands.length,
    badgeText: `第 ${boutNumber} 场终结回放 · ${killerName} ${desc}`,
  };
}

async function main() {
  const { map: rosterMap, orderedIds, promptHash } = loadVerifiedRoster();
  console.log(`[koth] Loaded 10 verified real bots. Initial White King: ${INITIAL_KING_ID}`);

  let currentKingId = INITIAL_KING_ID;
  let currentStreak = 0;
  let longestStreakModel = INITIAL_KING_ID;
  let longestStreakCount = 0;
  let crownChangesCount = 0;

  const eliminatedSoFar = [];
  const bouts = [];
  const boutLedger = [];
  let totalCombatSec = 0;
  let maxBounceOverall = 0;
  let totalKillsOverall = 0;

  for (let bi = 0; bi < CHALLENGER_QUEUE.length; bi++) {
    const boutNumber = bi + 1;
    const challengerId = CHALLENGER_QUEUE[bi];
    const king = rosterMap.get(currentKingId);
    const challenger = rosterMap.get(challengerId);
    const remainingQueue = CHALLENGER_QUEUE.slice(bi + 1);
    const swapCorners = bi % 2 === 1;

    // Scan deterministic sequential seeds for this bout to get a genuine non-timeout, rich bout
    // (stop at the first `ideal` seed to avoid winner bias; fallback to highest-scored non-timeout in 12 seeds)
    const baseSeed = 20261214300 + boutNumber * 100;
    const scanLog = [];
    let selected = null;
    let bestFallback = null;

    for (let offset = 0; offset < 16; offset++) {
      const seed = baseSeed + offset;
      const sim = await runBout(seed, king, challenger, boutNumber, swapCorners);
      const q = scoreBoutForSeed(sim, boutNumber);
      scanLog.push({
        seed,
        durationSec: sim.durationSec,
        winnerId: sim.winnerId,
        bounces: sim.killEv?.bounces ?? 0,
        selfKill: Boolean(sim.killEv?.selfKill),
        score: q.score,
        ideal: q.ideal,
      });
      if (q.validKill && (!bestFallback || q.score > bestFallback.q.score)) {
        bestFallback = { sim, q };
      }
      if (q.ideal) {
        selected = { sim, q };
        break;
      }
    }

    const chosen = selected || bestFallback;
    if (!chosen || !chosen.sim.killEv) {
      throw new Error(`Bout ${boutNumber} (${king.id} vs ${challenger.id}) found no decisive kill in 16 seeds!`);
    }
    const sim = chosen.sim;

    // Verify bit-exact determinism on Bout 1 & Finale Bout 9!
    if (boutNumber === 1 || boutNumber === CHALLENGER_QUEUE.length) {
      const verify = await runBout(sim.seed, king, challenger, boutNumber, swapCorners);
      const s1 = computeBoutSha256(sim.seed, sim.engine);
      const s2 = computeBoutSha256(verify.seed, verify.engine);
      if (s1 !== s2) {
        throw new Error(`Bout ${boutNumber} determinism failed: ${s1} !== ${s2}`);
      }
    }

    const kingStreakBefore = currentStreak;
    const crownChanged = sim.winnerId === challengerId;
    if (crownChanged) {
      crownChangesCount++;
      currentKingId = challengerId;
      currentStreak = 1;
    } else {
      currentStreak++;
    }
    if (currentStreak > longestStreakCount) {
      longestStreakCount = currentStreak;
      longestStreakModel = currentKingId;
    }

    eliminatedSoFar.push(sim.loserId);
    totalCombatSec += sim.durationSec;
    if (sim.killEv) {
      totalKillsOverall++;
      if (!sim.killEv.selfKill && sim.killEv.bounces > maxBounceOverall) {
        maxBounceOverall = sim.killEv.bounces;
      }
    }

    // Tag frames with explicit team ("white_king" vs "black_challenger" and bullet team "white" vs "black")
    const kingIdAtBout = king.id;
    const taggedFrames = sim.engine.frames.map((f) => ({
      ...f,
      tanks: f.tanks.map((t) => ({
        ...t,
        team: t.id === kingIdAtBout ? 'white_king' : 'black_challenger',
      })),
      bullets: f.bullets.map((b) => ({
        ...b,
        team: b.o === kingIdAtBout ? 'white' : 'black',
      })),
    }));

    const killCam = buildBoutKillCam(sim, king, challenger, boutNumber);
    const roundStats = {};
    for (const f of [king, challenger]) {
      const tank = sim.engine.tanks.find((t) => t.id === f.id);
      const tr = sim.engine.duelTrackers.get(f.id);
      const cpu = sim.cpuStatsById[f.id] || {};
      roundStats[f.id] = {
        role: f.id === kingIdAtBout ? 'white_king' : 'black_challenger',
        kills: tank.kills,
        ricochetKills: tank.ricochetKills,
        maxBounceKill: tank.maxBounceKill,
        selfKills: tank.selfKills,
        shotsFired: tank.shotsFired,
        ricochetShots: tr.ricochetBulletIds.size,
        nearMissDodges: tr.nearMissBulletIds.size,
        distancePx: round1(tr.distancePx),
        avgCpuMs: round3(cpu.avgCpuMs || 0),
      };
    }

    const boutSha = computeBoutSha256(sim.seed, sim.engine);
    const boutObj = {
      boutNumber,
      matchId: `koth_bout_${boutNumber}`,
      seed: sim.seed,
      swapCorners,
      kingId: king.id,
      kingName: king.displayName,
      challengerId: challenger.id,
      challengerName: challenger.displayName,
      kingStreakBefore,
      winnerId: sim.winnerId,
      winnerName: rosterMap.get(sim.winnerId).displayName,
      loserId: sim.loserId,
      loserName: rosterMap.get(sim.loserId).displayName,
      crownChanged,
      newKingId: currentKingId,
      kingStreakAfter: currentStreak,
      durationSec: sim.durationSec,
      totalTicks: taggedFrames.length,
      rampageTriggered: Boolean(sim.rampageEv),
      rampageStartSec: sim.rampageEv ? sim.rampageEv.t : null,
      peakBullets: sim.engine.peakBullets,
      maxBounceKill: sim.killEv ? sim.killEv.bounces : 0,
      selfKillFinish: Boolean(sim.killEv?.selfKill),
      eliminatedSoFar: [...eliminatedSoFar],
      remainingQueue,
      maze: {
        walls: sim.engine.maze.walls.map((w) => ({
          id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, perimeter: w.perimeter,
        })),
        collapseSchedule: sim.engine.collapseSchedule,
      },
      frames: taggedFrames,
      events: sim.engine.events,
      killCam,
      bulletDensitySparkline: sim.engine.getBulletDensitySparkline(),
      roundStats,
      seedSelection: {
        baseSeed,
        selectedSeed: sim.seed,
        scannedCount: scanLog.length,
        idealFound: Boolean(selected),
        scanLog,
      },
      deterministicSha256: boutSha,
    };

    bouts.push(boutObj);
    boutLedger.push({
      boutNumber,
      seed: sim.seed,
      kingId: king.id,
      kingName: king.displayName,
      challengerId: challenger.id,
      challengerName: challenger.displayName,
      winnerId: sim.winnerId,
      winnerName: rosterMap.get(sim.winnerId).displayName,
      crownChanged,
      kingStreakAfter: currentStreak,
      durationSec: sim.durationSec,
      bounces: sim.killEv?.bounces ?? 0,
      selfKillFinish: Boolean(sim.killEv?.selfKill),
      peakBullets: sim.engine.peakBullets,
    });

    console.log(
      `[koth] Bout ${boutNumber}/9: 👑 ${king.displayName} vs ⚔ ${challenger.displayName} (seed=${sim.seed}) -> Winner: ${rosterMap.get(sim.winnerId).displayName} (${sim.durationSec}s, ${sim.killEv?.bounces ?? 0}b${sim.killEv?.selfKill ? ',SELF' : ''}) | ${crownChanged ? '👑 NEW KING!' : `Defense #${currentStreak}`}`
    );
  }

  const gauntletSha = crypto
    .createHash('sha256')
    .update(bouts.map((b) => b.deterministicSha256).join(':'))
    .digest('hex');

  const outDoc = {
    schema: 'botstudio.arena-gauntlet-koth/1',
    game: 'tank-battle-royale',
    rulesVersion: 'tank-gauntlet-koth/1',
    meta: {
      matchId: 'gauntlet_koth_10models',
      title: '10大模型 1v1 车轮擂台赛：谁能一穿到底守住王座？',
      tickRate: KOTH_CONFIG.tickRate,
      rampageDelaySec: KOTH_CONFIG.rampageTimeTriggerSec,
      maxBoutSec: KOTH_CONFIG.maxMatchSec,
      totalBouts: bouts.length,
      totalCombatSec: round2(totalCombatSec),
      arena: {
        width: KOTH_CONFIG.arenaWidth,
        height: KOTH_CONFIG.arenaHeight,
        cellSize: KOTH_CONFIG.cellSize,
        wallThickness: KOTH_CONFIG.wallThickness,
      },
      promptHash,
      deterministicSha256: gauntletSha,
      generatedAt: new Date().toISOString(),
    },
    roster: orderedIds.map((id) => {
      const { sourceCode: _omit, ...rest } = rosterMap.get(id);
      return rest;
    }),
    bouts,
    summary: {
      initialKingId: INITIAL_KING_ID,
      finalKingId: currentKingId,
      finalKingName: rosterMap.get(currentKingId).fullName,
      finalKingShortName: rosterMap.get(currentKingId).displayName,
      longestStreakModel,
      longestStreakName: rosterMap.get(longestStreakModel).fullName,
      longestStreakShortName: rosterMap.get(longestStreakModel).displayName,
      longestStreakCount,
      crownChangesCount,
      totalKills: totalKillsOverall,
      maxBounceKill: maxBounceOverall,
      boutLedger,
    },
  };

  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  const outPath = path.join(REPLAYS_DIR, 'gauntlet_koth_10models.json');
  fs.writeFileSync(outPath, JSON.stringify(outDoc));

  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(2);
  console.log(`\n=== MODE B: 10-MODEL 1v1 KING-OF-THE-HILL GAUNTLET ===`);
  console.log(`Final King: 👑 ${outDoc.summary.finalKingName} | Longest Streak: ${outDoc.summary.longestStreakName} (${longestStreakCount}连胜) | Crown Changes: ${crownChangesCount}`);
  console.log(`Total Pure Combat: ${round2(totalCombatSec)}s across 9 bouts | Max Bounce Kill: ${maxBounceOverall}b | File: ${outPath} (${sizeMb} MB)`);
}

main().catch((err) => {
  console.error('[koth] FATAL:', err);
  process.exit(1);
});
