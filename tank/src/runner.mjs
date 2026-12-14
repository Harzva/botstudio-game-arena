// 5-Seed 10-Player Tournament Runner + OpenSkill Plackett-Luce Leaderboard + Highlight Selector
// Exports replays/seed_01.json..seed_05.json, replays/leaderboard.json, and replays/ep01_highlight.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rating, rate, ordinal } from 'openskill';

import { ARENA_CONFIG, round2, round3 } from './physics.mjs';
import { runSandboxMatch } from './match-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOTS_DIR = path.resolve(__dirname, '../bots');
const REPLAYS_DIR = path.resolve(__dirname, '../replays');

const TOURNAMENT_SEEDS = [
  2026121401,
  2026121402,
  2026121403,
  2026121404,
  2026121405,
];

function scoreMatchDrama(replay) {
  const killEvents = replay.events.filter((e) => e.type === 'kill');
  const enemyKills = killEvents.filter((e) => !e.selfKill);
  const ricochetKills = enemyKills.filter((e) => e.bounces >= 2);
  const maxBounceKill = enemyKills.reduce((m, e) => Math.max(m, e.bounces || 0), 0);

  const rampageEv = replay.events.find((e) => e.type === 'rampage_start');
  const rampageDurationSec = rampageEv ? Math.max(0, replay.meta.durationSec - rampageEv.t) : 0;
  const wallCollapses = replay.events.filter((e) => e.type === 'wall_collapse').length;

  const peakBullets = replay.meta.peakBullets || 0;
  const snipeHighlights = (replay.highlights || []).filter((h) => h.kind === 'ricochet_snipe');
  const xrayHighlights = (replay.highlights || []).filter((h) => h.kind === 'xray_transparent_world');

  let xrayScore = 0;
  for (const h of xrayHighlights) {
    const act2 = h.acts?.find((a) => a.act === 2);
    const act3 = h.acts?.find((a) => a.act === 3);
    const fatal = act2?.fatalCount || 0;
    const clearance = act3?.minClearancePx ?? 15;
    xrayScore += fatal * 5 + Math.max(0, 18 - clearance) * 1.5;
  }

  // Prefer crisp, action-packed 25s–95s matches with multi-bounce kills, intense 1v1 rampage, and tight X-Ray escapes
  const durationFit =
    replay.meta.durationSec >= 20 && replay.meta.durationSec <= 95
      ? 25
      : replay.meta.durationSec >= 12
        ? 10
        : 0;

  const score =
    enemyKills.length * 6 +
    ricochetKills.length * 22 +
    maxBounceKill * 12 +
    Math.min(40, rampageDurationSec * 1.4) +
    Math.min(18, wallCollapses * 3) +
    Math.min(35, peakBullets * 1.0) +
    snipeHighlights.length * 14 +
    xrayScore +
    durationFit;

  return {
    score: round2(score),
    enemyKills: enemyKills.length,
    totalKills: killEvents.length,
    ricochetKills: ricochetKills.length,
    maxBounceKill,
    rampageDurationSec: round2(rampageDurationSec),
    wallCollapses,
    peakBullets,
    snipeCount: snipeHighlights.length,
    xrayCount: xrayHighlights.length,
    durationSec: replay.meta.durationSec,
  };
}

async function main() {
  const manifestPath = path.join(BOTS_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}. Run src/generate-bots.mjs first.`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.bots) || manifest.bots.length < 2) {
    throw new Error('bots/manifest.json has fewer than 2 bots.');
  }

  fs.mkdirSync(REPLAYS_DIR, { recursive: true });

  const participants = manifest.bots.map((b) => {
    const sourceCode = fs.readFileSync(path.resolve(__dirname, '..', b.file), 'utf8');
    return {
      id: b.id,
      botId: `bot_${b.id.replace(/[^a-z0-9]/gi, '_')}`,
      modelId: b.resolvedModel || b.id,
      displayName: b.displayName,
      fullName: b.fullName,
      lab: b.lab,
      colorHex: b.colorHex,
      logoKey: b.logoKey,
      evalMode: b.evalMode,
      codeSha256: b.codeSha256,
      telemetryNative: Boolean(b.smokeStats?.telemetryNative),
      sourceCode,
    };
  });

  // Initialize OpenSkill Plackett-Luce ratings and aggregate stats per competitor
  const osRatings = new Map(participants.map((p) => [p.id, rating()]));
  const seriesScores = Object.fromEntries(participants.map((p) => [p.id, 0]));
  const agg = new Map(
    participants.map((p) => [
      p.id,
      {
        id: p.id,
        lab: p.lab,
        displayName: p.displayName,
        fullName: p.fullName,
        modelId: p.modelId,
        colorHex: p.colorHex,
        logoKey: p.logoKey,
        evalMode: p.evalMode,
        matches: 0,
        wins: 0,
        top3: 0,
        rankSum: 0,
        kills: 0,
        ricochetKills: 0,
        maxBounceKill: 0,
        selfKills: 0,
        shotsFired: 0,
        survivalSecSum: 0,
        avgCpuMsSum: 0,
        maxP99CpuMs: 0,
        cpuStrikes: 0,
        telemetryNativeMatches: 0,
      },
    ])
  );

  const matchSummaries = [];
  let bestMatch = null;

  for (let i = 0; i < TOURNAMENT_SEEDS.length; i++) {
    const seed = TOURNAMENT_SEEDS[i];
    const roundNum = String(i + 1).padStart(2, '0');
    const matchId = `tank_ep01_seed_${roundNum}`;
    const seriesScoresBefore = { ...seriesScores };

    console.log(`\n[tourney] Running Match ${i + 1}/${TOURNAMENT_SEEDS.length} (${matchId}, seed=${seed}, seatRotation=${i * 2})...`);
    const t0 = performance.now();

    const { replay } = await runSandboxMatch({
      seed,
      participants,
      matchId,
      tournamentId: 'ep01_tank_top10',
      seatRotation: i * 2,
      seriesScoresBefore,
      seriesScoresAfter: seriesScoresBefore, // updated right after match
      config: ARENA_CONFIG,
    });

    const wallMs = Math.round(performance.now() - t0);
    const placements = replay.summary.placements;

    // Update series scores (1st = +3, 2nd = +2, 3rd = +1)
    for (const pl of placements) {
      if (pl.rank === 1) seriesScores[pl.id] = (seriesScores[pl.id] || 0) + 3;
      else if (pl.rank === 2) seriesScores[pl.id] = (seriesScores[pl.id] || 0) + 2;
      else if (pl.rank === 3) seriesScores[pl.id] = (seriesScores[pl.id] || 0) + 1;
    }
    replay.meta.seriesScoresAfter = { ...seriesScores };

    // Update OpenSkill Plackett-Luce ratings (10-player FFA: each player is a 1-member team)
    const teams = placements.map((pl) => [osRatings.get(pl.id)]);
    const ranks = placements.map((pl) => pl.rank);
    const updatedTeams = rate(teams, { rank: ranks });
    placements.forEach((pl, idx) => {
      osRatings.set(pl.id, updatedTeams[idx][0]);
      const st = agg.get(pl.id);
      st.matches++;
      if (pl.rank === 1) st.wins++;
      if (pl.rank <= 3) st.top3++;
      st.rankSum += pl.rank;
      st.kills += pl.kills;
      st.ricochetKills += pl.ricochetKills;
      st.maxBounceKill = Math.max(st.maxBounceKill, pl.maxBounceKill);
      st.selfKills += pl.selfKills;
      st.shotsFired += pl.shotsFired || 0;
      st.survivalSecSum += pl.survivalSec;
      st.avgCpuMsSum += pl.avgCpuMs;
      st.maxP99CpuMs = Math.max(st.maxP99CpuMs, pl.p99CpuMs);
      st.cpuStrikes += pl.cpuStrikes;
      const partMeta = replay.participants.find((p) => p.id === pl.id);
      if (partMeta?.telemetryNative) st.telemetryNativeMatches++;
    });

    const drama = scoreMatchDrama(replay);
    replay.meta.drama = drama;

    const outFile = path.join(REPLAYS_DIR, `seed_${roundNum}.json`);
    fs.writeFileSync(outFile, JSON.stringify(replay));

    const winner = placements[0];
    console.log(
      `[tourney] Done ${matchId} in ${wallMs}ms | dur=${drama.durationSec}s | winner=${winner.id} (${winner.kills}k) | enemyKills=${drama.enemyKills} | ricochetKills=${drama.ricochetKills} (max ${drama.maxBounceKill}b) | peakBullets=${drama.peakBullets} | rampage=${drama.rampageDurationSec}s | xray=${drama.xrayCount} | drama=${drama.score}`
    );

    const summaryItem = {
      matchId,
      seed,
      file: `replays/seed_${roundNum}.json`,
      winnerId: winner.id,
      drama,
      highlights: replay.highlights.map((h) => ({
        id: h.id,
        kind: h.kind,
        actorId: h.actorId,
        telemetrySource: h.telemetrySource || null,
        badgeText: h.badgeText,
      })),
    };
    matchSummaries.push(summaryItem);

    if (!bestMatch || drama.score > bestMatch.drama.score) {
      bestMatch = { replay, summaryItem, drama };
    }
  }

  // Export highest-drama match as canonical ep01_highlight.json
  const highlightPath = path.join(REPLAYS_DIR, 'ep01_highlight.json');
  fs.writeFileSync(highlightPath, JSON.stringify(bestMatch.replay));

  // Build Plackett-Luce leaderboard sorted by OpenSkill ordinal descending
  const standings = [...agg.values()]
    .map((st) => {
      const r = osRatings.get(st.id);
      const ord = ordinal(r);
      const elo = Math.round(1500 + ord * 25);
      return {
        id: st.id,
        lab: st.lab,
        displayName: st.displayName,
        fullName: st.fullName,
        modelId: st.modelId,
        colorHex: st.colorHex,
        logoKey: st.logoKey,
        evalMode: st.evalMode,
        mu: round3(r.mu),
        sigma: round3(r.sigma),
        ordinal: round3(ord),
        elo,
        seriesPoints: seriesScores[st.id] || 0,
        matches: st.matches,
        wins: st.wins,
        winRatePct: round2((st.wins / st.matches) * 100),
        top3RatePct: round2((st.top3 / st.matches) * 100),
        avgRank: round2(st.rankSum / st.matches),
        totalKills: st.kills,
        avgKills: round2(st.kills / st.matches),
        ricochetKills: st.ricochetKills,
        maxBounceKill: st.maxBounceKill,
        selfKills: st.selfKills,
        avgSurvivalSec: round2(st.survivalSecSum / st.matches),
        avgCpuMs: round3(st.avgCpuMsSum / st.matches),
        maxP99CpuMs: round3(st.maxP99CpuMs),
        cpuStrikes: st.cpuStrikes,
        telemetryNative: st.telemetryNativeMatches > 0,
      };
    })
    .sort((a, b) => b.ordinal - a.ordinal);

  standings.forEach((row, idx) => {
    row.rank = idx + 1;
  });

  const leaderboard = {
    schema: 'botstudio.arena-leaderboard/1',
    game: 'tank-battle-royale',
    tournamentId: 'ep01_tank_top10',
    ratingSystem: 'openskill-plackett-luce',
    promptHash: manifest.promptHash,
    seeds: TOURNAMENT_SEEDS,
    generatedAt: new Date().toISOString(),
    highlightMatch: {
      matchId: bestMatch.summaryItem.matchId,
      seed: bestMatch.summaryItem.seed,
      file: 'replays/ep01_highlight.json',
      winnerId: bestMatch.summaryItem.winnerId,
      drama: bestMatch.drama,
    },
    matches: matchSummaries,
    standings,
  };

  const leaderboardPath = path.join(REPLAYS_DIR, 'leaderboard.json');
  fs.writeFileSync(leaderboardPath, JSON.stringify(leaderboard, null, 2) + '\n', 'utf8');

  console.log('\n=== EP.01 5-SEED PLACKETT-LUCE LEADERBOARD ===');
  for (const row of standings) {
    console.log(
      `#${String(row.rank).padStart(2, ' ')} ${row.displayName.padEnd(10)} | Elo ${row.elo} (ord ${row.ordinal}) | W:${row.wins} Top3:${row.top3RatePct}% | K:${row.totalKills} (ric:${row.ricochetKills}, maxB:${row.maxBounceKill}) | SelfK:${row.selfKills} | Surv:${row.avgSurvivalSec}s | CPU:${row.avgCpuMs}ms`
    );
  }
  console.log(`\n[tourney] Highlight exported -> ${highlightPath} (${bestMatch.summaryItem.matchId}, drama=${bestMatch.drama.score})`);
  console.log(`[tourney] Leaderboard exported -> ${leaderboardPath}`);
}

main().catch((err) => {
  console.error('[tourney] FATAL:', err);
  process.exit(1);
});
