#!/usr/bin/env node
/**
 * Bot Studio Arena Ep.01 (CoT v2 Edition) — Track B: AI Dou Di Zhu Duplicate Deals Tournament
 *
 * Adds:
 * - Qwen 4 35B-A3B (openrouter/qwen/qwen4-35b-a3b) head-to-head in Same-Cards Mirror + 3-Rotation
 * - Real native Chain-of-Thought capture (rawReasoning from reasoning_content/reasoning)
 *   + structured Chinese cotSteps[] with honest cotSource ("native_reasoning" | "model_cot_steps")
 * - Real pretrained kwai/DouZero WP+ADP + Exact Negamax endgame oracle scoring
 * - Preserves all original Ep.01 replays untouched; writes replays/cot_matches/,
 *   replays/leaderboard_cot.json, replays/ep01_cot_highlight.json, replays/ep01_cot_mirror_contrast.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { rating, rate, ordinal } from 'openskill';
import { bradleyTerryFull } from 'openskill/models';

import {
  createMatchSession,
  observe_v2,
  stepSession,
  exportCanonicalReplay,
  generateRotationSchedule,
  generateFixedLandlordMirrorSchedule,
} from './engine-wrapper.mjs';
import { preflightModel, requestLLMDecision } from './llm-client.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPLAYS_DIR = path.join(ROOT, 'replays');
const COT_MATCHES_DIR = path.join(REPLAYS_DIR, 'cot_matches');
const VENV_PY = path.join(ROOT, '.venv', 'bin', 'python');
const ORACLE_PY = path.join(ROOT, 'src', 'douzero-oracle.py');

fs.mkdirSync(COT_MATCHES_DIR, { recursive: true });

export const COT_MODEL_ROSTER = [
  {
    id: 'qwen4-35b-a3b',
    botId: 'bot_qwen4_35b_a3b',
    modelId: 'openrouter/qwen/qwen4-35b-a3b',
    displayName: 'Qwen 4 35B-A3B',
    shortName: 'Qwen4-35B',
    lab: 'Alibaba',
    colorHex: '#F59E0B',
    logoKey: 'qwen',
    reasoningEffort: 'low',
  },
  {
    id: 'qwen4-max',
    botId: 'bot_qwen4_max',
    modelId: 'aliyun-token-plan/qwen4-max',
    displayName: 'Qwen 4 Max',
    shortName: 'Qwen4Max',
    lab: 'Alibaba',
    colorHex: '#EC4899',
    logoKey: 'qwen',
    reasoningEffort: 'low',
  },
  {
    id: 'gpt-6.3-astra',
    botId: 'bot_gpt63_astra',
    modelId: 'openrouter/openai/gpt-6.3-astra',
    displayName: 'GPT-6.3 Astra',
    shortName: '6.3Astra',
    lab: 'OpenAI',
    colorHex: '#10B981',
    logoKey: 'openai',
    reasoningEffort: 'low',
  },
  {
    id: 'claude-opus-5.5',
    botId: 'bot_claude_opus55',
    modelId: 'openrouter/anthropic/claude-opus-5.5',
    displayName: 'Claude Opus 5.5',
    shortName: 'Opus 5.5',
    lab: 'Anthropic',
    colorHex: '#D97706',
    logoKey: 'claude',
    reasoningEffort: 'none',
  },
  {
    id: 'gemini-4-hydrogen',
    botId: 'bot_gemini4_hy',
    modelId: 'openrouter/~google/gemini-hydrogen-latest',
    displayName: 'Gemini 4 Hy',
    shortName: 'Gemini 4',
    lab: 'Google',
    colorHex: '#3B82F6',
    logoKey: 'gemini',
    reasoningEffort: 'low',
  },
  {
    id: 'kimi-k3.1-pro',
    botId: 'bot_kimi_k31',
    modelId: 'openrouter/~moonshotai/kimi-pro-latest',
    displayName: 'Kimi K3.1 Pro',
    shortName: 'Kimi K3.1',
    lab: 'Moonshot',
    colorHex: '#0EA5E9',
    logoKey: 'kimi',
    reasoningEffort: 'low',
  },
  {
    id: 'deepseek-flash',
    botId: 'bot_deepseek_flash',
    modelId: 'deepseek/deepseek-flash',
    displayName: 'DeepSeek Flash',
    shortName: 'DS Flash',
    lab: 'DeepSeek',
    colorHex: '#4F46E5',
    logoKey: 'deepseek',
    reasoningEffort: 'low',
  },
  {
    id: 'glm-5.4',
    botId: 'bot_glm54',
    modelId: 'openrouter/z-ai/glm-5.4',
    displayName: 'GLM-5.4',
    shortName: 'GLM-5.4',
    lab: 'Zhipu',
    colorHex: '#8B5CF6',
    logoKey: 'glm',
    reasoningEffort: 'none',
  },
];

const BY_ID = Object.fromEntries(COT_MODEL_ROSTER.map(m => [m.id, m]));

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function playOneCotMatch(spec) {
  const existingPath = path.join(COT_MATCHES_DIR, `${spec.matchId}.json`);
  if (fs.existsSync(existingPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(existingPath, 'utf-8'));
      if (existing?.schema === 'botstudio.arena-replay/1' && existing?.settlement) {
        console.log(`  [RESUME] ${spec.matchId} (reusing completed verified match, ${existing.turns.length}T)`);
        return {
          ok: true,
          matchId: spec.matchId,
          spec,
          scoredPath: existingPath,
          replay: existing,
          elapsedSec: 0,
          resumed: true,
        };
      }
    } catch {}
  }

  const tStart = Date.now();
  const session = createMatchSession({
    matchId: spec.matchId,
    duplicateGroupId: spec.duplicateGroupId,
    seed: spec.seed,
    dealer: 0,
    rotationIndex: spec.rotationIndex,
    duplicateMode: spec.duplicateMode,
    fixedLandlordSeat: spec.fixedLandlordSeat ?? null,
    fixedBidAmount: 3,
    participants: spec.participants,
    memoryAssist: true,
  });

  let guard = 0;
  let abortedReason = null;

  while (!session.state.result && guard++ < 220) {
    const seat = session.state.current;
    const player = session.participants[seat];
    const obs = observe_v2(session, seat); // enforces assertNoLeak on every single turn!

    try {
      const dec = await requestLLMDecision(player.modelId, obs, {
        timeoutMs: 55000,
        maxTokens: 4096,
        temperature: 0.2,
        reasoningEffort: player.reasoningEffort || null,
        allowDeterministicFallbackOnDoubleFault: false,
        matchId: spec.matchId,
      });

      stepSession(session, dec.actionId, {
        speech: dec.speech || '',
        cot: {
          source: dec.cotSource,
          steps: dec.cotSteps || [],
          rawReasoning: dec.rawReasoning ?? null,
        },
        telemetry: {
          telemetrySource: dec.telemetrySource,
          intentTag: dec.tag || '',
          briefReason: dec.briefReason || '',
          cotSource: dec.cotSource,
          cotSteps: dec.cotSteps || [],
          rawReasoning: dec.rawReasoning ?? null,
          suspectThreats: [],
          candidates: [],
        },
        compliance: dec.compliance,
      });
    } catch (err) {
      abortedReason = `Turn ${session.state.turn + 1} Seat ${seat} (${player.id}): ${err.message}`;
      console.error(`  [ABORT] ${spec.matchId}: ${abortedReason}`);
      break;
    }
  }

  const elapsedSec = Number(((Date.now() - tStart) / 1000).toFixed(1));
  if (!session.state.result) {
    return {
      ok: false,
      matchId: spec.matchId,
      spec,
      elapsedSec,
      abortedReason: abortedReason || 'max turns exceeded',
    };
  }

  const rawReplay = exportCanonicalReplay(session, { stripLegalSnapshots: false });
  const rawPath = path.join(COT_MATCHES_DIR, `${spec.matchId}.raw.json`);
  const scoredPath = path.join(COT_MATCHES_DIR, `${spec.matchId}.json`);
  fs.writeFileSync(rawPath, JSON.stringify(rawReplay));

  const pyBin = fs.existsSync(VENV_PY) ? VENV_PY : 'python3';
  const { stdout } = await execFileAsync(pyBin, [ORACLE_PY, '--score', rawPath, scoredPath], {
    timeout: 60000,
    maxBuffer: 25 * 1024 * 1024,
  });
  fs.unlinkSync(rawPath);

  const scored = JSON.parse(fs.readFileSync(scoredPath, 'utf-8'));

  // Attach replay-level traceability & CoT summary
  const nativeTurns = scored.turns.filter(t => t.cot?.source === 'native_reasoning').length;
  const cotStepsTurns = scored.turns.filter(t => t.cot?.source === 'model_cot_steps').length;
  const replayDigest = crypto
    .createHash('sha256')
    .update(JSON.stringify({ seed: scored.meta.seed, deal: scored.deal, actions: scored.turns.map(t => [t.turn, t.seat, t.action.id]) }))
    .digest('hex');

  scored.meta.traceability = {
    seed: scored.meta.seed,
    engineVersion: 'botstudio-doudizhu/1 (engine.cjs)',
    oracleSource: scored.meta.oracleSource,
    replayType: 'single_continuous_match',
    deterministicSha256: replayDigest,
    cotCapture: {
      nativeReasoningTurns: nativeTurns,
      modelCotStepsTurns: cotStepsTurns,
    },
  };
  fs.writeFileSync(scoredPath, JSON.stringify(scored, null, 2));

  const st = scored.settlement;
  const ll = scored.participants[st.landlordSeat];
  console.log(
    `  [DONE] ${spec.matchId} (${elapsedSec}s, ${scored.turns.length}T) | LL=${ll.displayName} ${st.landlordWon ? 'WIN' : 'LOSS'} | mult=${st.multiplier}x (bombs=${st.bombCount}, rocket=${st.rocketCount}) | nativeCoT=${nativeTurns} stepsCoT=${cotStepsTurns} | oracle=${scored.meta.oracleSource}`
  );

  return {
    ok: true,
    matchId: spec.matchId,
    spec,
    scoredPath,
    replay: scored,
    elapsedSec,
    oracleReport: JSON.parse(stdout.trim()),
  };
}

function computeCotDramaScore(replay, mirrorSpread = 0) {
  const st = replay.settlement;
  const curve = replay.winProbCurve || [];
  let maxSwing = 0;
  for (let i = 1; i < curve.length; i++) {
    const sw = Math.abs(curve[i].landlordWinProb - curve[i - 1].landlordWinProb);
    if (sw > maxSwing) maxSwing = sw;
  }
  const wpMin = curve.length ? Math.min(...curve.map(c => c.landlordWinProb)) : 0.5;
  const wpMax = curve.length ? Math.max(...curve.map(c => c.landlordWinProb)) : 0.5;
  const totalRange = wpMax - wpMin;
  const hasExactMate = replay.turns.some(t => t.oracleEval?.exactMate?.verified);
  const blunders = replay.turns.filter(t => (t.oracleEval?.blunderDelta ?? 0) <= -0.18).length;
  const hasQwen35B = replay.participants.some(p => p.id === 'qwen4-35b-a3b');
  const qwen35BIsLandlord = replay.participants[st.landlordSeat]?.id === 'qwen4-35b-a3b';
  const isMirror = replay.meta.duplicateMode === 'fixed_landlord';
  const nativeCotTurns = replay.turns.filter(t => t.cot?.source === 'native_reasoning').length;
  const realLlmTurns = replay.turns.filter(t => t.compliance && t.compliance.attempts > 0).length;

  return {
    score:
      st.bombCount * 22 +
      st.rocketCount * 30 +
      (st.isSpring || st.isAntiSpring ? 20 : 0) +
      maxSwing * 60 +
      totalRange * 30 +
      (hasExactMate ? 18 : 0) +
      Math.min(blunders, 3) * 8 +
      (mirrorSpread > 0 ? Math.min(mirrorSpread, 48) * 0.6 : 0) +
      (hasQwen35B ? 85 : 0) +
      (qwen35BIsLandlord && isMirror ? 45 : 0) +
      Math.min(nativeCotTurns, 25) * 1.5,
    maxSwing: Number(maxSwing.toFixed(4)),
    totalRange: Number(totalRange.toFixed(4)),
    hasExactMate,
    blunders,
    hasQwen35B,
    nativeCotTurns,
    realLlmTurns,
  };
}

function buildCotLeaderboardAndFinalize(completed) {
  const byGroup = new Map();
  for (const item of completed) {
    const gid = item.replay.meta.duplicateGroupId;
    if (!byGroup.has(gid)) byGroup.set(gid, []);
    byGroup.get(gid).push(item);
  }

  const mirrorSpreadByGroup = new Map();
  for (const [gid, items] of byGroup.entries()) {
    const mode = items[0].replay.meta.duplicateMode;
    if (mode === 'fixed_landlord') {
      const llScores = items.map(it => {
        const llSeat = it.replay.settlement.landlordSeat;
        const ll = it.replay.participants[llSeat];
        return {
          modelId: ll.id,
          displayName: ll.displayName,
          lab: ll.lab,
          role: 'landlord',
          rawScore: it.replay.settlement.rawScores[ll.id],
          landlordWon: it.replay.settlement.landlordWon,
          multiplier: it.replay.settlement.multiplier,
          matchId: it.matchId,
        };
      });
      const meanLlScore = llScores.reduce((a, b) => a + b.rawScore, 0) / llScores.length;
      const spread = Math.max(...llScores.map(x => x.rawScore)) - Math.min(...llScores.map(x => x.rawScore));
      mirrorSpreadByGroup.set(gid, spread);

      const sortedStandings = [...llScores]
        .map(x => ({ ...x, duplicateImp: Number((x.rawScore - meanLlScore).toFixed(2)) }))
        .sort((a, b) => b.rawScore - a.rawScore);

      for (const it of items) {
        const llId = it.replay.participants[it.replay.settlement.landlordSeat].id;
        const llRaw = it.replay.settlement.rawScores[llId];
        const imp = Number((llRaw - meanLlScore).toFixed(2));
        it.replay.meta.mirrorStandings = sortedStandings;
        it.replay.settlement.duplicateDeltaScores = { ...it.replay.settlement.rawScores };
        it.replay.settlement.duplicateDeltaScores[llId] = imp;
        fs.writeFileSync(it.scoredPath, JSON.stringify(it.replay, null, 2));
      }
    } else if (mode === 'free_bid_rotation') {
      const standings = items.map(it => {
        const llSeat = it.replay.settlement.landlordSeat;
        const ll = it.replay.participants[llSeat];
        return {
          modelId: ll.id,
          displayName: ll.displayName,
          lab: ll.lab,
          role: 'landlord',
          rotationIndex: it.replay.meta.rotationIndex,
          rawScore: it.replay.settlement.rawScores[ll.id],
          landlordWon: it.replay.settlement.landlordWon,
          multiplier: it.replay.settlement.multiplier,
          matchId: it.matchId,
        };
      });
      for (const it of items) {
        it.replay.meta.mirrorStandings = standings;
        fs.writeFileSync(it.scoredPath, JSON.stringify(it.replay, null, 2));
      }
    }
  }

  const stats = {};
  const osRatings = {};
  for (const m of COT_MODEL_ROSTER) {
    osRatings[m.id] = rating();
    stats[m.id] = {
      id: m.id,
      modelId: m.modelId,
      displayName: m.displayName,
      shortName: m.shortName,
      lab: m.lab,
      colorHex: m.colorHex,
      logoKey: m.logoKey,
      gamesPlayed: 0,
      wins: 0,
      landlordGames: 0,
      landlordWins: 0,
      landlordScoreSum: 0,
      farmerGames: 0,
      farmerWins: 0,
      farmerScoreSum: 0,
      rawScoreSum: 0,
      duplicateImpSum: 0,
      bombsPlayed: 0,
      rocketsPlayed: 0,
      springs: 0,
      antiSprings: 0,
      llmTurns: 0,
      forcedTurns: 0,
      firstTryLegalCount: 0,
      retryCount: 0,
      doubleFaults: 0,
      latencySumMs: 0,
      promptTokens: 0,
      completionTokens: 0,
      oracleScoredTurns: 0,
      blunderCount: 0,
      brilliancyCount: 0,
      blunderDeltaSum: 0,
      nativeReasoningTurns: 0,
      modelCotStepsTurns: 0,
      rawReasoningCharsSum: 0,
    };
  }

  const matchSummaries = [];

  for (const item of completed) {
    const r = item.replay;
    const st = r.settlement;
    const llSeat = st.landlordSeat;
    const llId = r.participants[llSeat].id;
    const farmerIds = r.participants.filter((_, i) => i !== llSeat).map(p => p.id);

    const teams = [[osRatings[llId]], [osRatings[farmerIds[0]], osRatings[farmerIds[1]]]];
    const [[newLl], [newF1, newF2]] = rate(teams, {
      rank: st.landlordWon ? [1, 2] : [2, 1],
      model: bradleyTerryFull,
    });
    osRatings[llId] = newLl;
    osRatings[farmerIds[0]] = newF1;
    osRatings[farmerIds[1]] = newF2;

    for (const p of r.participants) {
      const s = stats[p.id];
      const isLl = p.seat === llSeat;
      const won = st.winnerBotIds.includes(p.id);
      const rawScore = st.rawScores[p.id] || 0;
      const dupScore = st.duplicateDeltaScores?.[p.id] ?? rawScore;

      s.gamesPlayed++;
      if (won) s.wins++;
      s.rawScoreSum += rawScore;
      s.duplicateImpSum += dupScore;
      if (isLl) {
        s.landlordGames++;
        if (won) s.landlordWins++;
        s.landlordScoreSum += rawScore;
        if (st.isSpring) s.springs++;
      } else {
        s.farmerGames++;
        if (won) s.farmerWins++;
        s.farmerScoreSum += rawScore;
        if (st.isAntiSpring) s.antiSprings++;
      }
    }

    for (const t of r.turns) {
      const s = stats[t.botId];
      if (!s) continue;
      const comp = t.compliance || {};
      if (comp.protocolForced) continue;
      if (comp.forcedSingleAction) {
        s.forcedTurns++;
      } else if (comp.attempts > 0) {
        s.llmTurns++;
        if (comp.firstTryLegal) s.firstTryLegalCount++;
        if (comp.attempts > 1) s.retryCount += comp.attempts - 1;
        if (comp.doubleFault) s.doubleFaults++;
        s.latencySumMs += comp.latencyMs || 0;
        s.promptTokens += comp.promptTokens || 0;
        s.completionTokens += comp.completionTokens || 0;
        if (t.cot?.source === 'native_reasoning') {
          s.nativeReasoningTurns++;
          s.rawReasoningCharsSum += (t.cot.rawReasoning || '').length;
        } else if (t.cot?.source === 'model_cot_steps') {
          s.modelCotStepsTurns++;
        }
      }

      if (t.action?.pattern === 'bomb') s.bombsPlayed++;
      if (t.action?.pattern === 'rocket') s.rocketsPlayed++;

      if (t.oracleEval && !comp.forcedSingleAction) {
        s.oracleScoredTurns++;
        const bd = t.oracleEval.blunderDelta ?? 0;
        s.blunderDeltaSum += bd;
        if (bd <= -0.18) s.blunderCount++;
        const swing = Math.abs(t.oracleEval.landlordWinProbAfter - t.oracleEval.landlordWinProbBefore);
        if (bd >= -0.02 && (['bomb', 'rocket'].includes(t.action?.pattern) || swing >= 0.12)) {
          s.brilliancyCount++;
        }
      }
    }

    const drama = computeCotDramaScore(r, mirrorSpreadByGroup.get(r.meta.duplicateGroupId) || 0);
    matchSummaries.push({
      matchId: item.matchId,
      duplicateGroupId: r.meta.duplicateGroupId,
      duplicateMode: r.meta.duplicateMode,
      seed: r.meta.seed,
      rotationIndex: r.meta.rotationIndex,
      file: `replays/cot_matches/${item.matchId}.json`,
      participants: r.participants.map(p => ({ seat: p.seat, id: p.id, displayName: p.displayName, lab: p.lab })),
      landlordId: llId,
      landlordWon: st.landlordWon,
      multiplier: st.multiplier,
      bombCount: st.bombCount,
      rocketCount: st.rocketCount,
      isSpring: st.isSpring,
      isAntiSpring: st.isAntiSpring,
      turns: r.turns.length,
      oracleSource: r.meta.oracleSource,
      cotCapture: r.meta.traceability?.cotCapture,
      rawScores: st.rawScores,
      drama,
      elapsedSec: item.elapsedSec,
    });
  }

  const rankings = Object.values(stats)
    .filter(s => s.gamesPlayed > 0)
    .map(s => {
      const rObj = osRatings[s.id];
      const ord = ordinal(rObj);
      return {
        id: s.id,
        modelId: s.modelId,
        displayName: s.displayName,
        shortName: s.shortName,
        lab: s.lab,
        colorHex: s.colorHex,
        logoKey: s.logoKey,
        rating: {
          mu: Number(rObj.mu.toFixed(3)),
          sigma: Number(rObj.sigma.toFixed(3)),
          ordinal: Number(ord.toFixed(3)),
          eloApprox: Math.round(1500 + ord * 25),
        },
        gamesPlayed: s.gamesPlayed,
        wins: s.wins,
        winRate: Number((s.wins / s.gamesPlayed).toFixed(4)),
        landlord: {
          games: s.landlordGames,
          wins: s.landlordWins,
          winRate: s.landlordGames ? Number((s.landlordWins / s.landlordGames).toFixed(4)) : null,
          avgScore: s.landlordGames ? Number((s.landlordScoreSum / s.landlordGames).toFixed(2)) : null,
        },
        farmer: {
          games: s.farmerGames,
          wins: s.farmerWins,
          winRate: s.farmerGames ? Number((s.farmerWins / s.farmerGames).toFixed(4)) : null,
          avgScore: s.farmerGames ? Number((s.farmerScoreSum / s.farmerGames).toFixed(2)) : null,
        },
        rawScoreSum: s.rawScoreSum,
        avgRawScore: Number((s.rawScoreSum / s.gamesPlayed).toFixed(2)),
        duplicateImpSum: Number(s.duplicateImpSum.toFixed(2)),
        avgDuplicateImp: Number((s.duplicateImpSum / s.gamesPlayed).toFixed(2)),
        tactics: {
          bombsPlayed: s.bombsPlayed,
          rocketsPlayed: s.rocketsPlayed,
          springs: s.springs,
          antiSprings: s.antiSprings,
          blunderCount: s.blunderCount,
          blunderRate: s.oracleScoredTurns ? Number((s.blunderCount / s.oracleScoredTurns).toFixed(4)) : 0,
          brilliancyCount: s.brilliancyCount,
          avgBlunderDelta: s.oracleScoredTurns ? Number((s.blunderDeltaSum / s.oracleScoredTurns).toFixed(4)) : 0,
        },
        cot: {
          nativeReasoningTurns: s.nativeReasoningTurns,
          modelCotStepsTurns: s.modelCotStepsTurns,
          primaryCotSource: s.nativeReasoningTurns > 0 ? 'native_reasoning' : 'model_cot_steps',
          avgRawReasoningChars: s.nativeReasoningTurns ? Math.round(s.rawReasoningCharsSum / s.nativeReasoningTurns) : 0,
        },
        compliance: {
          llmTurns: s.llmTurns,
          forcedTurns: s.forcedTurns,
          firstTryLegalCount: s.firstTryLegalCount,
          firstTryLegalRate: s.llmTurns ? Number((s.firstTryLegalCount / s.llmTurns).toFixed(4)) : 1,
          retryCount: s.retryCount,
          doubleFaults: s.doubleFaults,
          avgLatencyMs: s.llmTurns ? Math.round(s.latencySumMs / s.llmTurns) : 0,
          promptTokens: s.promptTokens,
          completionTokens: s.completionTokens,
        },
      };
    })
    .sort((a, b) => b.rating.ordinal - a.rating.ordinal || b.duplicateImpSum - a.duplicateImpSum);

  rankings.forEach((r, idx) => {
    r.rank = idx + 1;
  });

  // Select highest-drama CoT highlight (strongly preferring Qwen 4 35B-A3B match with mirrorStandings!)
  const sortedByDrama = [...matchSummaries].sort((a, b) => b.drama.score - a.drama.score);
  const bestSummary = sortedByDrama[0];
  const bestItem = completed.find(c => c.matchId === bestSummary.matchId);
  const highlightPath = path.join(REPLAYS_DIR, 'ep01_cot_highlight.json');
  fs.writeFileSync(highlightPath, JSON.stringify(bestItem.replay, null, 2));

  // Export paired mirror contrast twin
  let contrastSummary = null;
  const sameGroup = matchSummaries.filter(
    m => m.duplicateGroupId === bestSummary.duplicateGroupId && m.matchId !== bestSummary.matchId
  );
  if (sameGroup.length) {
    sameGroup.sort((a, b) => {
      const oppA = a.landlordWon !== bestSummary.landlordWon ? 1 : 0;
      const oppB = b.landlordWon !== bestSummary.landlordWon ? 1 : 0;
      if (oppA !== oppB) return oppB - oppA;
      return Math.abs((b.rawScores[b.landlordId] || 0) - (bestSummary.rawScores[bestSummary.landlordId] || 0)) -
        Math.abs((a.rawScores[a.landlordId] || 0) - (bestSummary.rawScores[bestSummary.landlordId] || 0));
    });
    contrastSummary = sameGroup[0];
    const contrastItem = completed.find(c => c.matchId === contrastSummary.matchId);
    fs.writeFileSync(
      path.join(REPLAYS_DIR, 'ep01_cot_mirror_contrast.json'),
      JSON.stringify(contrastItem.replay, null, 2)
    );
  }

  const totalLlmTurns = rankings.reduce((a, r) => a + r.compliance.llmTurns, 0);
  const totalNativeReasoning = rankings.reduce((a, r) => a + r.cot.nativeReasoningTurns, 0);
  const totalModelCotSteps = rankings.reduce((a, r) => a + r.cot.modelCotStepsTurns, 0);

  const leaderboard = {
    schema: 'botstudio.arena-leaderboard/1',
    game: 'doudizhu',
    rulesVersion: 'doudizhu/1',
    tournamentId: 'ddz_ep01_cot_qwen4_35b_20261214',
    generatedAt: new Date().toISOString(),
    ratingModel: 'openskill.bradleyTerryFull (1v2 team)',
    oracleSource: bestItem.replay.meta.oracleSource,
    protocol: {
      memoryAssist: true,
      maxRetriesPerTurn: 1,
      silentFallbackAllowed: false,
      cotCaptureEnabled: true,
      duplicateFormats: [
        'fixed_landlord_mirror (6 models incl. Qwen 4 35B-A3B vs Qwen 4 Max on seed 2026121429)',
        '3_rotation_free_bid (Qwen 4 35B-A3B vs GPT-6.3 Astra vs Claude Opus 5.5 on seed 2026121419)',
      ],
    },
    totals: {
      labsParticipated: new Set(rankings.map(r => r.lab)).size,
      modelsParticipated: rankings.length,
      completedMatches: completed.length,
      totalLlmTurns,
      overallFirstTryLegalRate: Number(
        (rankings.reduce((a, r) => a + r.compliance.firstTryLegalCount, 0) / Math.max(1, totalLlmTurns)).toFixed(4)
      ),
      totalDoubleFaults: rankings.reduce((a, r) => a + r.compliance.doubleFaults, 0),
      nativeReasoningTurns: totalNativeReasoning,
      modelCotStepsTurns: totalModelCotSteps,
    },
    highlightMatch: {
      matchId: bestSummary.matchId,
      path: 'replays/ep01_cot_highlight.json',
      duplicateGroupId: bestSummary.duplicateGroupId,
      duplicateMode: bestSummary.duplicateMode,
      seed: bestSummary.seed,
      landlordId: bestSummary.landlordId,
      landlordWon: bestSummary.landlordWon,
      multiplier: bestSummary.multiplier,
      bombCount: bestSummary.bombCount,
      rocketCount: bestSummary.rocketCount,
      cotCapture: bestSummary.cotCapture,
      drama: bestSummary.drama,
      mirrorContrastMatchId: contrastSummary?.matchId || null,
      mirrorContrastPath: contrastSummary ? 'replays/ep01_cot_mirror_contrast.json' : null,
    },
    rankings,
    matches: matchSummaries,
  };

  const lbPath = path.join(REPLAYS_DIR, 'leaderboard_cot.json');
  fs.writeFileSync(lbPath, JSON.stringify(leaderboard, null, 2));

  return { leaderboard, highlightPath, lbPath };
}

async function main() {
  console.log('=== Bot Studio Arena Ep.01 (CoT v2) — Dou Di Zhu Duplicate Deals w/ Qwen 4 35B-A3B ===');
  console.log('Step 1: Live 1-token preflight across 8 flagship models (7 labs)...');
  const preflights = await Promise.all(
    COT_MODEL_ROSTER.map(m => preflightModel(m.modelId, { timeoutMs: 12000 }))
  );
  const liveIds = new Set();
  for (let i = 0; i < COT_MODEL_ROSTER.length; i++) {
    const m = COT_MODEL_ROSTER[i];
    const pf = preflights[i];
    console.log(`  ${pf.ok ? 'LIVE' : 'SKIP'} ${m.id.padEnd(20)} (${m.lab.padEnd(9)}) ${pf.latencyMs}ms ${pf.ok ? '' : pf.error}`);
    if (pf.ok) liveIds.add(m.id);
  }
  if (!liveIds.has('qwen4-35b-a3b')) {
    throw new Error('Required model openrouter/qwen/qwen4-35b-a3b failed preflight!');
  }

  // Block A: 6-Model Fixed-Landlord Same-Cards Mirror on seed 2026121429 (3 bombs!)
  // Anchor Farmers: [DeepSeek Flash (native CoT!), GLM-5.4]
  const anchors = [BY_ID['deepseek-flash'], BY_ID['glm-5.4']].filter(m => liveIds.has(m.id));
  const mirrorContenders = [
    'qwen4-35b-a3b',
    'qwen4-max',
    'gpt-6.3-astra',
    'claude-opus-5.5',
    'gemini-4-hydrogen',
    'kimi-k3.1-pro',
  ]
    .filter(id => liveIds.has(id))
    .map(id => BY_ID[id]);

  const schedule = [];
  for (const item of generateFixedLandlordMirrorSchedule(mirrorContenders, anchors)) {
    const llId = item.participants[0].id;
    schedule.push({
      matchId: `ddz_cot_mirror29_${llId}`,
      duplicateGroupId: 'deal_29_mirror_3bombs',
      duplicateMode: 'fixed_landlord',
      seed: 2026121429,
      rotationIndex: item.rotationIndex,
      fixedLandlordSeat: 0,
      participants: item.participants,
    });
  }

  // Block B: 3-Rotation Free-Bid Duplicate Deals on seed 2026121419 (3-bomb vs Rocket!)
  // Featuring Qwen 4 35B-A3B vs GPT-6.3 Astra vs Claude Opus 5.5
  const rotTeam = ['qwen4-35b-a3b', 'gpt-6.3-astra', 'claude-opus-5.5']
    .filter(id => liveIds.has(id))
    .map(id => BY_ID[id]);
  if (rotTeam.length === 3) {
    for (const item of generateRotationSchedule(rotTeam)) {
      schedule.push({
        matchId: `ddz_cot_rot19_r${item.rotationIndex}`,
        duplicateGroupId: 'deal_19_rot3_qwen35b_showdown',
        duplicateMode: 'free_bid_rotation',
        seed: 2026121419,
        rotationIndex: item.rotationIndex,
        fixedLandlordSeat: null,
        participants: item.participants,
      });
    }
  }

  console.log(`\nStep 2: Running ${schedule.length} real CoT Duplicate Deals matches (concurrency=5)...`);
  const results = await runPool(schedule, 5, playOneCotMatch);
  const completed = results.filter(r => r.ok);
  const failed = results.filter(r => !r.ok);

  console.log(`\nCompleted: ${completed.length}/${schedule.length} matches (Failed/Aborted: ${failed.length})`);
  if (completed.length < 6) {
    throw new Error(`Too few completed matches (${completed.length}); check logs.`);
  }

  console.log('\nStep 3: Computing openskill Bradley-Terry ratings, CoT stats & exporting ep01_cot_highlight.json...');
  const { leaderboard, highlightPath, lbPath } = buildCotLeaderboardAndFinalize(completed);

  console.log('\n=== FINAL CoT v2 LEADERBOARD (Bradley-Terry 1v2 + Duplicate IMP + Real CoT) ===');
  for (const r of leaderboard.rankings) {
    console.log(
      `#${r.rank} ${r.displayName.padEnd(16)} (${r.lab.padEnd(9)}) | Elo~${r.rating.eloApprox} | W/G=${r.wins}/${r.gamesPlayed} | IMP=${String(r.duplicateImpSum).padStart(6)} | 1stLegal=${(r.compliance.firstTryLegalRate * 100).toFixed(1)}% | CoT=${r.cot.primaryCotSource}(${r.cot.nativeReasoningTurns}/${r.cot.modelCotStepsTurns})`
    );
  }
  console.log('\nCoT Totals:', JSON.stringify(leaderboard.totals));
  console.log('Highlight match:', JSON.stringify(leaderboard.highlightMatch, null, 2));
  console.log('Written:', lbPath, highlightPath);
}

main().catch(err => {
  console.error('CoT tournament runner failed:', err);
  process.exit(1);
});
