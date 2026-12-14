// Reusable Single-Match Runner combining TankMatchEngine + BotSandboxPool + EngineFallbackIntrospector

import { ARENA_CONFIG, TankMatchEngine } from './physics.mjs';
import { BotSandboxPool } from './sandbox.mjs';
import { detectHighlights } from './introspector.mjs';

/**
 * Run a full 60fps deterministic match with hardened worker sandboxes.
 * Returns { engine, replay, cpuStatsById, initErrors }.
 */
export async function runSandboxMatch({
  seed,
  participants, // [{ id, displayName, fullName, modelId, colorHex, logoKey, evalMode, codeSha256, sourceCode }]
  matchId,
  tournamentId = 'ep01_tank',
  seatRotation = 0,
  maxTicks = null,
  seriesScoresBefore = {},
  seriesScoresAfter = {},
  sandboxOptions = {},
  config = ARENA_CONFIG,
}) {
  const engine = new TankMatchEngine({
    seed,
    participants,
    matchId: matchId || `tank_seed_${seed}`,
    tournamentId,
    seatRotation,
    config,
  });

  const pool = new BotSandboxPool(
    participants.map((p) => ({ id: p.id, sourceCode: p.sourceCode })),
    engine.getStaticConfig(),
    sandboxOptions
  );

  const initErrors = await pool.initAll();
  for (const [id, err] of Object.entries(initErrors)) {
    engine.eliminateTankTKO(id, `INIT_ERROR:${err}`);
  }

  const tickLimit = maxTicks ?? Math.round(config.maxMatchSec * config.tickRate);

  try {
    while (!engine.finished && engine.tick < tickLimit) {
      const aliveTanks = engine.getAliveTanks();
      if (aliveTanks.length <= 1) {
        engine.step({});
        break;
      }

      const statesById = {};
      for (const tank of aliveTanks) {
        statesById[tank.id] = engine.buildWorldState(tank.id);
      }

      const results = await pool.decideAll(statesById);
      const decisionsById = {};

      for (const [id, res] of Object.entries(results)) {
        if (res.strike) {
          engine.events.push({
            tick: engine.tick + 1,
            t: Math.round((engine.tick + 1) * config.dt * 100) / 100,
            type: 'cpu_timeout_strike',
            tankId: id,
            error: res.error || 'CPU_TIMEOUT',
          });
        }
        if (res.tko) {
          engine.eliminateTankTKO(id, res.tkoReason || 'CPU_TIMEOUT');
        } else {
          decisionsById[id] = res.decision;
        }
      }

      engine.step(decisionsById);
    }
  } finally {
    await pool.closeAll();
  }

  const cpuStatsById = pool.getStatsById();
  const highlights = detectHighlights(engine, config);
  const replay = engine.exportReplay({
    highlights,
    cpuStatsById,
    seriesScoresBefore,
    seriesScoresAfter,
  });

  return { engine, replay, cpuStatsById, initErrors };
}
