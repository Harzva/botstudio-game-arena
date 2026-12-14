// Wave 8 Mode A Runner:「1 打 10 宗师无双」White Boss GPT-6.3 Astra vs 10 Black Logo Tanks
// Scans deterministic seeds 20261214201..20261214230 using 100% unmodified real bots/*.mjs,
// selects the highest-drama nail-biting full match (~30-65s), verifies bit-exact determinism,
// and exports tank/replays/boss_1v10_white_vs_black.json

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { round1, round2, round3 } from './physics.mjs';
import { BOSS_1V10_CONFIG, Boss1v10Engine } from './physics-boss.mjs';
import { BotSandboxPool } from './sandbox.mjs';
import { EngineFallbackIntrospector } from './introspector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TANK_ROOT = path.resolve(__dirname, '..');
const BOTS_DIR = path.join(TANK_ROOT, 'bots');
const REPLAYS_DIR = path.join(TANK_ROOT, 'replays');

const SEED_SCAN_START = 20261214201;
const SEED_SCAN_END = 20261214230;

// 9 other unique labs + 1 squad clone of DeepSeek Flash = 10 Black Enemy Tanks!
const SWARM_ORDER = [
  { id: 'claude-opus-5.5', baseId: 'claude-opus-5.5', squadTag: '黑甲先锋 #1' },
  { id: 'kimi-pro', baseId: 'kimi-pro', squadTag: '黑甲游骑 #2' },
  { id: 'gemini-4-hydrogen', baseId: 'gemini-4-hydrogen', squadTag: '黑甲寻路 #3' },
  { id: 'muse-ember-1.1', baseId: 'muse-ember-1.1', squadTag: '黑甲包抄 #4' },
  { id: 'deepseek-flash', baseId: 'deepseek-flash', squadTag: '黑甲狙手 #5' },
  { id: 'qwen4-35b', baseId: 'qwen4-35b', squadTag: '黑甲折射 #6' },
  { id: 'mimo-v2.6', baseId: 'mimo-v2.6', squadTag: '黑甲突袭 #7' },
  { id: 'glm-5.4', baseId: 'glm-5.4', squadTag: '黑甲护卫 #8' },
  { id: 'solar-pro-4', baseId: 'solar-pro-4', squadTag: '黑甲压阵 #9' },
  { id: 'deepseek-flash-2', baseId: 'deepseek-flash', squadTag: '黑甲轻骑 #10' },
];

function loadVerifiedRoster() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const codeCards = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'code_cards.json'), 'utf8'));

  const byId = new Map();
  for (const m of manifest.bots) {
    const absFile = path.resolve(TANK_ROOT, m.file);
    const sourceCode = fs.readFileSync(absFile, 'utf8');
    const normalized = sourceCode.replace(/\n$/, '');
    const actualSha = crypto.createHash('sha256').update(normalized).digest('hex');
    if (actualSha !== m.codeSha256) {
      throw new Error(`SHA-256 mismatch on ${m.id}: ${actualSha} !== ${m.codeSha256}`);
    }
    const card = codeCards.cards.find((c) => c.id === m.id);
    byId.set(m.id, { ...m, card, sourceCode, actualSha });
  }

  const bossRec = byId.get('gpt-6.3-astra');
  if (!bossRec || !bossRec.actualSha.startsWith('6b777b9f')) {
    throw new Error('Failed to verify unmodified GPT-6.3 Astra boss bot!');
  }

  const boss = {
    id: bossRec.id,
    lab: bossRec.lab,
    displayName: bossRec.displayName,
    fullName: bossRec.fullName,
    modelId: bossRec.resolvedModel,
    logoKey: bossRec.logoKey,
    colorHex: '#FFFFFF',
    accentHex: '#10B981',
    team: 'white_boss',
    maxHp: BOSS_1V10_CONFIG.bossMaxHp,
    radius: BOSS_1V10_CONFIG.bossRadius,
    evalMode: bossRec.evalMode,
    codeSha256: bossRec.actualSha,
    tacticTags: bossRec.card?.tacticTags || [],
    sourceCode: bossRec.sourceCode,
  };

  const swarm = SWARM_ORDER.map((slot, idx) => {
    const rec = byId.get(slot.baseId);
    if (!rec) throw new Error(`Missing swarm base model ${slot.baseId}`);
    const isClone = slot.id !== slot.baseId;
    return {
      slot: idx + 1,
      id: slot.id,
      baseModelId: slot.baseId,
      lab: rec.lab,
      displayName: isClone ? `${rec.displayName} II` : rec.displayName,
      fullName: isClone ? `${rec.fullName} (轻骑兵 #10)` : rec.fullName,
      modelId: rec.resolvedModel,
      logoKey: rec.logoKey,
      colorHex: '#14171D',
      accentHex: rec.colorHex,
      team: 'black_swarm',
      maxHp: BOSS_1V10_CONFIG.swarmMaxHp,
      radius: BOSS_1V10_CONFIG.swarmRadius,
      squadTag: slot.squadTag,
      isSquadClone: isClone,
      evalMode: rec.evalMode,
      codeSha256: rec.actualSha,
      sourceCode: rec.sourceCode,
    };
  });

  return { boss, swarm, promptHash: manifest.promptHash };
}

function computeBossMatchSha256(engine) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        seed: engine.seed,
        walls: engine.maze.walls,
        collapseSchedule: engine.collapseSchedule,
        frames: engine.frames,
        events: engine.events,
      })
    )
    .digest('hex');
}

async function runBossMatch(seed, boss, swarm) {
  const engine = new Boss1v10Engine({
    seed,
    boss,
    swarm,
    matchId: `boss_1v10_seed_${seed}`,
    config: BOSS_1V10_CONFIG,
  });

  const allBots = [
    { id: boss.id, sourceCode: boss.sourceCode },
    ...swarm.map((s) => ({ id: s.id, sourceCode: s.sourceCode })),
  ];

  const pool = new BotSandboxPool(allBots, engine.getStaticConfig(), {
    vmTimeoutMs: 60,
    hardTimeoutMs: 200,
    maxStrikes: 3,
  });

  const initErrors = await pool.initAll();
  const initErrorCount = Object.keys(initErrors).length;
  for (const [id, err] of Object.entries(initErrors)) {
    engine.eliminateTankTKO(id, `INIT_ERROR:${err}`);
  }

  const maxTicks = Math.round(BOSS_1V10_CONFIG.maxMatchSec * BOSS_1V10_CONFIG.tickRate);

  try {
    while (!engine.finished && engine.tick < maxTicks) {
      const alive = engine.getAliveTanks();
      if (!engine.bossTank.alive || engine.getSwarmAliveCount() === 0) break;

      const statesById = {};
      for (const t of alive) {
        statesById[t.id] = engine.buildWorldState(t.id);
      }
      const results = await pool.decideAll(statesById);
      const decisions = {};
      for (const [id, res] of Object.entries(results)) {
        if (res.tko) engine.eliminateTankTKO(id, res.tkoReason || 'CPU_TIMEOUT');
        else decisions[id] = res.decision;
      }
      engine.step(decisions);
    }
  } finally {
    await pool.closeAll();
  }

  const cpuStatsById = pool.getStatsById();
  const eliminated = 10 - engine.getSwarmAliveCount();
  const bossKills = engine.bossTank.kills;
  const ricochetKills = engine.bossTank.ricochetKills;
  const maxBounce = engine.bossTank.maxBounceKill;
  const durationSec = round2(engine.timeSec);
  const totalStrikes = Object.values(cpuStatsById).reduce((s, x) => s + (x.cpuStrikes || 0), 0);

  return {
    engine,
    cpuStatsById,
    eliminated,
    bossKills,
    ricochetKills,
    maxBounce,
    durationSec,
    totalStrikes,
    initErrorCount,
  };
}

function scoreBossDrama(sim) {
  const { engine, eliminated, ricochetKills, maxBounce, durationSec, totalStrikes, initErrorCount } = sim;
  if (initErrorCount > 0 || durationSec < 12) return -999;
  const bossHp = engine.bossTank.hp;
  const bossSurvived = engine.bossTank.alive;
  const hitCount = engine.events.filter((e) => e.type === 'boss_hit').length;
  const isTimeout = engine.events.some((e) => e.type === 'time_limit');

  // Ideal duration 28-65s, zero CPU strikes, dramatic high kill count (7-10) + real boss damage tension!
  const durScore =
    durationSec >= 30 && durationSec <= 65
      ? 45
      : durationSec >= 22 && durationSec <= 72
        ? 25
        : 5;

  // Nail-biter bonus: either Boss wipes all 10 on low HP (1-2 HP left!) OR heroic 8-9/10 last stand!
  let climaxBonus = 0;
  if (bossSurvived && eliminated === 10) {
    climaxBonus = bossHp === 1 ? 75 : bossHp === 2 ? 60 : bossHp === 3 ? 45 : 30;
  } else if (!bossSurvived && eliminated >= 8) {
    climaxBonus = eliminated === 9 ? 65 : 48;
  } else if (eliminated >= 6) {
    climaxBonus = 20;
  }

  const score =
    durScore +
    climaxBonus +
    eliminated * 12 +
    ricochetKills * 10 +
    Math.min(6, maxBounce) * 8 +
    Math.min(35, engine.peakBullets * 1.1) +
    Math.min(20, hitCount * 4) +
    (isTimeout ? -30 : 0) +
    (totalStrikes > 0 ? -40 : 0);

  return round2(score);
}

function buildBossHighlights(engine, boss, swarm) {
  const introspector = new EngineFallbackIntrospector(BOSS_1V10_CONFIG);
  const nameById = new Map([[boss.id, boss.displayName], ...swarm.map((s) => [s.id, s.displayName])]);
  const maze = {
    walls: engine.maze.walls.map((w) => ({
      id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, perimeter: w.perimeter,
    })),
    collapseSchedule: engine.collapseSchedule,
  };

  const highlights = [];

  // 1. Best multi-bounce kill by Boss (or final decisive kill)
  const killEvents = engine.events.filter((e) => e.type === 'kill');
  const bestBounceKill = [...killEvents]
    .filter((e) => e.killerTeam === 'white_boss' && e.bounces >= 2)
    .sort((a, b) => b.bounces - a.bounces || b.tick - a.tick)[0];

  if (bestBounceKill) {
    highlights.push({
      id: 'hl_boss_snipe',
      kind: 'ricochet_snipe',
      actorId: bestBounceKill.killerId,
      victimId: bestBounceKill.victimId,
      bulletId: bestBounceKill.bulletId,
      bounces: bestBounceKill.bounces,
      startTick: Math.max(1, bestBounceKill.tick - 72),
      peakTick: bestBounceKill.tick,
      endTick: Math.min(engine.frames.length, bestBounceKill.tick + 22),
      playbackSpeed: 0.35,
      ricochetTrail: bestBounceKill.ricochetTrail || [],
      badgeText: `宗师折射斩杀 · ${nameById.get(bestBounceKill.victimId)} (${bestBounceKill.bounces}次反弹)`,
    });
  }

  // 2. Climax final kill (either Boss 10th wipeout OR Swarm finishing Boss!) with EngineFallbackIntrospector
  const finalKill = killEvents[killEvents.length - 1];
  if (finalKill) {
    const evalTick = Math.max(1, finalKill.tick - 10);
    const frame = engine.frames.find((f) => f.tick === evalTick) || engine.frames[Math.max(0, engine.frames.length - 12)];
    const actorId = engine.bossTank.alive ? boss.id : finalKill.victimId;
    const intro = frame
      ? introspector.introspectFrame({ frame, maze, actorId, nativeTelemetry: null, horizonSec: 0.8 })
      : null;

    highlights.push({
      id: 'hl_boss_climax',
      kind: 'boss_climax_slowmo',
      actorId,
      killerId: finalKill.killerId,
      victimId: finalKill.victimId,
      bulletId: finalKill.bulletId,
      bounces: finalKill.bounces,
      startTick: Math.max(1, finalKill.tick - 90),
      peakTick: finalKill.tick,
      endTick: Math.min(engine.frames.length, finalKill.tick + 24),
      playbackSpeed: 0.3,
      ricochetTrail: finalKill.ricochetTrail || [],
      telemetrySource: 'engine_fallback',
      candidates: intro?.candidates || [],
      predictedBullets: intro?.predictedBullets || [],
      fatalCount: intro ? intro.candidates.filter((c) => c.lethal).length : 0,
      badgeText: engine.winnerTeam === 'white_boss'
        ? `宗师清场终结 · 10/10 全歼 (${finalKill.bounces}次反弹)`
        : `黑甲绝杀围剿 · 宗师斩杀 ${10 - engine.getSwarmAliveCount()}/10 虽败犹荣`,
    });
  }

  return highlights;
}

async function main() {
  const { boss, swarm, promptHash } = loadVerifiedRoster();
  console.log(`[boss-1v10] White Boss: ${boss.fullName} (5 HP, r=17, 0.75x reload, SHA=${boss.codeSha256.slice(0, 12)})`);
  console.log(`[boss-1v10] Black Swarm (10): ${swarm.map((s) => s.displayName).join(', ')}`);

  const scanLog = [];
  let best = null;

  for (let seed = SEED_SCAN_START; seed <= SEED_SCAN_END; seed++) {
    const sim = await runBossMatch(seed, boss, swarm);
    const dramaScore = scoreBossDrama(sim);
    const outcome = sim.engine.winnerTeam === 'white_boss'
      ? `BOSS_WIN(HP=${sim.engine.bossTank.hp}/5, 10/10)`
      : `SWARM_WIN(kills=${sim.eliminated}/10)`;

    console.log(
      `[boss-scan] seed=${seed} | dur=${sim.durationSec}s | ${outcome} | ricK=${sim.ricochetKills} (max ${sim.maxBounce}b) | peakB=${sim.engine.peakBullets} | dodges=${sim.engine.bossNearMissIds.size} | drama=${dramaScore}`
    );

    scanLog.push({
      seed,
      durationSec: sim.durationSec,
      winnerTeam: sim.engine.winnerTeam,
      bossHpRemaining: sim.engine.bossTank.hp,
      swarmEliminated: sim.eliminated,
      ricochetKills: sim.ricochetKills,
      maxBounceKill: sim.maxBounce,
      peakBullets: sim.engine.peakBullets,
      dramaScore,
    });

    if (!best || dramaScore > best.dramaScore) {
      best = { seed, sim, dramaScore };
    }
  }

  // Re-run winning seed once to verify 100% bit-exact determinism!
  const verifySim = await runBossMatch(best.seed, boss, swarm);
  const sha1 = computeBossMatchSha256(best.sim.engine);
  const sha2 = computeBossMatchSha256(verifySim.engine);
  if (sha1 !== sha2) {
    throw new Error(`1v10 Boss determinism check failed! ${sha1} !== ${sha2}`);
  }
  console.log(`\n[boss-1v10] Selected seed=${best.seed} (drama=${best.dramaScore}) | Determinism VERIFIED SHA-256: ${sha1.slice(0, 16)}...`);

  const eng = best.sim.engine;
  const highlights = buildBossHighlights(eng, boss, swarm);
  const bossCpu = best.sim.cpuStatsById[boss.id] || {};

  const outDoc = {
    schema: 'botstudio.arena-boss-1v10/1',
    game: 'tank-battle-royale',
    rulesVersion: 'tank-boss-1v10/1',
    meta: {
      matchId: `boss_1v10_seed_${best.seed}`,
      title: '1打10宗师无双：白甲 GPT-6.3 单挑 10 辆黑甲模型军团',
      seed: best.seed,
      tickRate: BOSS_1V10_CONFIG.tickRate,
      durationSec: best.sim.durationSec,
      totalTicks: eng.frames.length,
      peakBullets: eng.peakBullets,
      arena: {
        width: BOSS_1V10_CONFIG.arenaWidth,
        height: BOSS_1V10_CONFIG.arenaHeight,
        cellSize: BOSS_1V10_CONFIG.cellSize,
        wallThickness: BOSS_1V10_CONFIG.wallThickness,
      },
      bossRules: {
        bossMaxHp: BOSS_1V10_CONFIG.bossMaxHp,
        bossRadiusPx: BOSS_1V10_CONFIG.bossRadius,
        bossReloadMultiplier: BOSS_1V10_CONFIG.bossReloadMultiplier,
        bossNormalAmmoCap: BOSS_1V10_CONFIG.bossNormalAmmoCap,
        bossInvulnAfterHitSec: BOSS_1V10_CONFIG.bossInvulnAfterHitSec,
        swarmCount: 10,
        swarmHpEach: BOSS_1V10_CONFIG.swarmMaxHp,
        swarmFriendlyFire: false,
        swarmTargeting: 'white_boss_only',
        rampageDelaySec: BOSS_1V10_CONFIG.rampageTimeTriggerSec,
        maxMatchSec: BOSS_1V10_CONFIG.maxMatchSec,
      },
      promptHash,
      deterministicSha256: sha1,
      seedSelection: {
        method: 'highest_drama_in_deterministic_scan',
        scanRange: [SEED_SCAN_START, SEED_SCAN_END],
        selectedSeed: best.seed,
        selectedDramaScore: best.dramaScore,
        scannedCount: scanLog.length,
        scanLog,
      },
      generatedAt: new Date().toISOString(),
    },
    boss: (({ sourceCode: _omit, ...rest }) => rest)(boss),
    swarm: swarm.map(({ sourceCode: _omit, ...rest }) => rest),
    maze: {
      walls: eng.maze.walls.map((w) => ({
        id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, perimeter: w.perimeter,
      })),
      collapseSchedule: eng.collapseSchedule,
    },
    frames: eng.frames,
    events: eng.events,
    highlights,
    bulletDensitySparkline: eng.getSparkline(),
    summary: {
      winnerTeam: eng.winnerTeam,
      bossSurvived: eng.bossTank.alive,
      bossHpRemaining: eng.bossTank.hp,
      bossMaxHp: eng.bossTank.maxHp,
      swarmEliminated: best.sim.eliminated,
      totalSwarm: 10,
      maxKillStreak: eng.maxKillStreak,
      bossStats: {
        id: boss.id,
        displayName: boss.displayName,
        kills: eng.bossTank.kills,
        ricochetKills: eng.bossTank.ricochetKills,
        maxBounceKill: eng.bossTank.maxBounceKill,
        shotsFired: eng.bossTank.shotsFired,
        hitsDealt: eng.bossTank.hitsDealt,
        damageTaken: eng.bossTank.damageTaken,
        selfHits: eng.bossTank.selfHits,
        nearMissDodges: eng.bossNearMissIds.size,
        avgCpuMs: round3(bossCpu.avgCpuMs || 0),
        p99CpuMs: round3(bossCpu.p99CpuMs || 0),
      },
      swarmStats: swarm.map((s) => {
        const t = eng.tanks.find((x) => x.id === s.id);
        const cpu = best.sim.cpuStatsById[s.id] || {};
        return {
          slot: s.slot,
          id: s.id,
          displayName: s.displayName,
          aliveAtEnd: t.alive,
          shotsFired: t.shotsFired,
          hitsOnBoss: t.hitsDealt,
          killingBlowOnBoss: t.kills > 0,
          eliminationOrder: t.eliminationOrder,
          survivalSec: round2((t.alive ? eng.tick : (t.deathTick ?? 0)) * BOSS_1V10_CONFIG.dt),
          avgCpuMs: round3(cpu.avgCpuMs || 0),
        };
      }),
      eliminationOrder: eng.eliminationOrder,
    },
  };

  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  const outPath = path.join(REPLAYS_DIR, 'boss_1v10_white_vs_black.json');
  fs.writeFileSync(outPath, JSON.stringify(outDoc));

  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(2);
  console.log(`\n=== MODE A: 1v10 WHITE BOSS VS BLACK SWARM ===`);
  console.log(`Winner: ${outDoc.summary.winnerTeam} | Boss HP: ${outDoc.summary.bossHpRemaining}/5 | Swarm Wiped: ${outDoc.summary.swarmEliminated}/10 | Duration: ${best.sim.durationSec}s | Peak Bullets: ${eng.peakBullets} | File: ${outPath} (${sizeMb} MB)`);
  console.log('Boss Stats:', JSON.stringify(outDoc.summary.bossStats));
}

main().catch((err) => {
  console.error('[boss-1v10] FATAL:', err);
  process.exit(1);
});
