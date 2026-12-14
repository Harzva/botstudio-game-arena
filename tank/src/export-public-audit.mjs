// Public Open-Audit Exporter for harzva.online
// Exports sanitized, zero-secret, zero-local-path public audit bundles to:
//   replays/public_audit/prompt.json
//   replays/public_audit/bots_audit.json
//   replays/public_audit/matches_audit.json

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { computeDeterministicReplaySha256 } from './enrich-cot-replay.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TANK_ROOT = path.resolve(__dirname, '..');
const BOTS_DIR = path.join(TANK_ROOT, 'bots');
const REPLAYS_DIR = path.join(TANK_ROOT, 'replays');
const AUDIT_DIR = path.join(REPLAYS_DIR, 'public_audit');

// Import prompt constants lazily without executing generate-bots main()
// (Read exact exported strings by importing via a guard or reading verbatim from generate-bots.mjs)
// Wait: let's guard main() in generate-bots.mjs so importing ARENA_PROMPT / SYSTEM_PROMPT / PROMPT_HASH is side-effect free!
import {
  ARENA_PROMPT,
  SYSTEM_PROMPT,
  PROMPT_HASH,
  deriveUpstreamProvider,
} from './generate-bots.mjs';

const PRIVACY_REGEX = new RegExp(
  [
    's' + 'k-[a-zA-Z0-9]{16,}',
    'A' + 'Iza[0-9A-Za-z_-]{20,}',
    'g' + 'hp_[0-9A-Za-z]{20,}',
    'B' + 'earer [A-Za-z0-9._-]{20,}',
    '\\b[A-Za-z0-9._%+-]+' + '@gmail\\.com',
    'password\\s*[:=]',
    'cookie\\s*[:=]',
    '\\/' + 'Users\\/',
    '\\/' + 'Volumes\\/',
  ].join('|'),
  'i'
);

const LOCAL_PATH_SCRUB_RE = new RegExp('\\/(?:' + 'Users' + '|' + 'Volumes' + ')\\/[^\\s"\'`<>)}\\]\\r\\n]+', 'g');

function scrubDeep(val) {
  if (typeof val === 'string') {
    return val.replace(LOCAL_PATH_SCRUB_RE, '<redacted_path>');
  }
  if (Array.isArray(val)) return val.map(scrubDeep);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/^(?:authorization|api[_-]?key|cookie|secret|password)$/i.test(k)) continue;
      out[k] = scrubDeep(v);
    }
    return out;
  }
  return val;
}

function assertPublicClean(label, text) {
  const m = text.match(PRIVACY_REGEX);
  if (m) {
    throw new Error(`PRIVACY FIREWALL VIOLATION in ${label}: matched "${m[0]}"`);
  }
}

function main() {
  fs.mkdirSync(AUDIT_DIR, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'manifest.json'), 'utf8'));
  const codeCards = JSON.parse(fs.readFileSync(path.join(BOTS_DIR, 'code_cards.json'), 'utf8'));
  const cardById = new Map(codeCards.cards.map((c) => [c.id, c]));

  // Verify PROMPT_HASH matches manifest.json exactly!
  const computedPromptSha = crypto.createHash('sha256').update(ARENA_PROMPT).digest('hex');
  if (computedPromptSha !== PROMPT_HASH || computedPromptSha !== manifest.promptHash) {
    throw new Error(`promptHash mismatch! computed=${computedPromptSha} manifest=${manifest.promptHash}`);
  }

  // 1. prompt.json — exact verbatim System + User prompt
  const promptDoc = {
    schema: 'botstudio.arena-public-prompt/1',
    site: 'harzva.online',
    game: 'tank-battle-royale',
    promptHash: computedPromptSha,
    promptHashAlgorithm: 'sha256(userPrompt)',
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: ARENA_PROMPT,
    fairnessContract: 'All 10 competing frontier labs received this exact byte-identical prompt; max 1 syntax/runtime repair pass allowed and disclosed honestly as Z0 vs Z1-SyntaxFix.',
    exportedAt: new Date().toISOString(),
  };

  // 2. bots_audit.json — all 10 real bots with verified SHA-256 & full sourceCode
  const auditedBots = manifest.bots.map((b) => {
    const diskSource = fs.readFileSync(path.resolve(TANK_ROOT, b.file), 'utf8');
    const normalized = diskSource.replace(/\n$/, '');
    const actualSha = crypto.createHash('sha256').update(normalized).digest('hex');
    if (actualSha !== b.codeSha256) {
      throw new Error(`Bot SHA-256 mismatch for ${b.id}: disk=${actualSha} manifest=${b.codeSha256}`);
    }
    const card = cardById.get(b.id);
    return scrubDeep({
      id: b.id,
      lab: b.lab,
      displayName: b.displayName,
      fullName: b.fullName,
      colorHex: b.colorHex,
      logoKey: b.logoKey,
      upstreamProvider: b.upstreamProvider || deriveUpstreamProvider(b.route, b.lab),
      channel: b.channel,
      route: b.route,
      resolvedModel: b.resolvedModel,
      evalMode: b.evalMode,
      repairAttempts: b.repairAttempts ?? 0,
      ...(b.z0FailureReason ? { z0FailureReason: b.z0FailureReason } : {}),
      latencyMs: b.latencyMs,
      usage: b.usage || null,
      usageNote: b.usage ? 'recorded' : '仅记录延迟/代码量（后续运行由 bot_gen_calls.jsonl 自动采集 Token）',
      codeBytes: Buffer.byteLength(normalized, 'utf8'),
      codeLines: normalized.split(/\r?\n/).length,
      codeSha256: actualSha,
      smokeStats: b.smokeStats,
      tacticTags: card?.tacticTags || [],
      strategySummary: card?.strategySummary || '',
      keySnippet: card?.keySnippet || '',
      keySnippetLines: card?.keySnippetLines || null,
      sourceCode: diskSource,
      generatedAt: b.generatedAt,
    });
  });

  const botsAuditDoc = {
    schema: 'botstudio.arena-public-bots-audit/1',
    site: 'harzva.online',
    game: 'tank-battle-royale',
    promptHash: computedPromptSha,
    count: auditedBots.length,
    bots: auditedBots,
    exportedAt: new Date().toISOString(),
  };

  // 3. matches_audit.json — all 5 FFA seeds + Bo5 + 1v10 Boss + 9-bout KOTH deterministic hashes & ledgers
  const leaderboard = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, 'leaderboard.json'), 'utf8'));
  const ffaSeeds = [];
  for (let i = 1; i <= 5; i++) {
    const fName = `seed_0${i}.json`;
    const r = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, fName), 'utf8'));
    const detSha = computeDeterministicReplaySha256(r);
    const killEvents = (r.events || []).filter((e) => e.type === 'kill');
    const enemyKills = killEvents.filter((e) => !e.selfKill);
    ffaSeeds.push({
      matchId: r.meta.matchId,
      seed: r.meta.seed,
      durationSec: r.meta.durationSec,
      totalTicks: r.frames.length,
      peakBullets: r.meta.peakBullets,
      winnerId: r.summary.winnerId,
      totalKills: killEvents.length,
      enemyKills: enemyKills.length,
      ricochetKills: enemyKills.filter((e) => e.bounces >= 2).length,
      maxBounceKill: enemyKills.reduce((m, e) => Math.max(m, e.bounces || 0), 0),
      wallCollapses: (r.maze?.collapseSchedule || []).length,
      dramaScore: r.meta.drama?.score ?? null,
      deterministicSha256: detSha,
      isHighlight: r.meta.matchId === leaderboard.highlightMatch?.matchId,
    });
  }

  const cotHighlight = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, 'ep01_cot_highlight.json'), 'utf8'));
  const bo5 = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, 'duel_gpt63_vs_opus55_bo5.json'), 'utf8'));
  const boss = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, 'boss_1v10_white_vs_black.json'), 'utf8'));
  const koth = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, 'gauntlet_koth_10models.json'), 'utf8'));

  const matchesAuditDoc = scrubDeep({
    schema: 'botstudio.arena-public-matches-audit/1',
    site: 'harzva.online',
    game: 'tank-battle-royale',
    promptHash: computedPromptSha,
    exportedAt: new Date().toISOString(),
    modes: {
      ffa10Player: {
        tournamentId: leaderboard.tournamentId,
        ratingSystem: leaderboard.ratingSystem,
        highlightMatchId: leaderboard.highlightMatch?.matchId,
        cotHighlightDeterministicSha256: cotHighlight.meta?.traceability?.deterministicSha256,
        seeds: ffaSeeds,
        standings: leaderboard.standings.map((s) => ({
          rank: s.rank,
          id: s.id,
          displayName: s.displayName,
          fullName: s.fullName,
          elo: s.elo,
          ordinal: s.ordinal,
          wins: s.wins,
          top3RatePct: s.top3RatePct,
          totalKills: s.totalKills,
          ricochetKills: s.ricochetKills,
          maxBounceKill: s.maxBounceKill,
          selfKills: s.selfKills,
          avgCpuMs: s.avgCpuMs,
        })),
      },
      duel1v1Bo5: {
        matchId: bo5.meta.matchId,
        seriesTitle: bo5.meta.seriesTitle,
        totalCombatSec: bo5.meta.totalCombatSec,
        rampageDelaySec: bo5.meta.rampageDelaySec,
        maxRoundSec: bo5.meta.maxRoundSec,
        deterministicSha256: bo5.meta.deterministicSha256,
        fighters: bo5.fighters.map((f) => ({ id: f.id, fullName: f.fullName, modelId: f.modelId, codeSha256: f.codeSha256 })),
        seriesScore: bo5.seriesScore,
        seriesStats: bo5.seriesStats,
        seedSelection: bo5.meta.seedSelection,
        rounds: bo5.rounds.map((r) => ({
          roundNumber: r.roundNumber,
          seed: r.seed,
          spawnOrder: r.spawnOrder,
          winnerId: r.winnerId,
          loserId: r.loserId,
          durationSec: r.durationSec,
          totalTicks: r.totalTicks,
          rampageStartSec: r.rampageStartSec,
          peakBullets: r.peakBullets,
          maxBounceKill: r.maxBounceKill,
          selfKillFinish: r.selfKillFinish,
          deterministicSha256: r.deterministicSha256,
        })),
      },
      boss1v10: {
        matchId: boss.meta.matchId,
        title: boss.meta.title,
        seed: boss.meta.seed,
        durationSec: boss.meta.durationSec,
        totalTicks: boss.meta.totalTicks,
        peakBullets: boss.meta.peakBullets,
        deterministicSha256: boss.meta.deterministicSha256,
        bossRules: boss.meta.bossRules,
        seedSelection: boss.meta.seedSelection,
        boss: { id: boss.boss.id, fullName: boss.boss.fullName, modelId: boss.boss.modelId, codeSha256: boss.boss.codeSha256 },
        swarm: boss.swarm.map((s) => ({
          slot: s.slot, id: s.id, baseModelId: s.baseModelId, fullName: s.fullName, squadTag: s.squadTag, codeSha256: s.codeSha256,
        })),
        summary: boss.summary,
      },
      gauntletKoth10Models: {
        matchId: koth.meta.matchId,
        title: koth.meta.title,
        totalBouts: koth.meta.totalBouts,
        totalCombatSec: koth.meta.totalCombatSec,
        rampageDelaySec: koth.meta.rampageDelaySec,
        maxBoutSec: koth.meta.maxBoutSec,
        deterministicSha256: koth.meta.deterministicSha256,
        summary: koth.summary,
        bouts: koth.bouts.map((b) => ({
          boutNumber: b.boutNumber,
          seed: b.seed,
          kingId: b.kingId,
          challengerId: b.challengerId,
          winnerId: b.winnerId,
          loserId: b.loserId,
          crownChanged: b.crownChanged,
          kingStreakAfter: b.kingStreakAfter,
          durationSec: b.durationSec,
          totalTicks: b.totalTicks,
          rampageStartSec: b.rampageStartSec,
          peakBullets: b.peakBullets,
          maxBounceKill: b.maxBounceKill,
          selfKillFinish: b.selfKillFinish,
          seedSelection: b.seedSelection,
          deterministicSha256: b.deterministicSha256,
        })),
      },
    },
  });

  const files = [
    { name: 'prompt.json', data: promptDoc },
    { name: 'bots_audit.json', data: botsAuditDoc },
    { name: 'matches_audit.json', data: matchesAuditDoc },
  ];

  for (const f of files) {
    const jsonStr = JSON.stringify(f.data, null, 2) + '\n';
    assertPublicClean(f.name, jsonStr);
    const outPath = path.join(AUDIT_DIR, f.name);
    fs.writeFileSync(outPath, jsonStr, 'utf8');
    console.log(`[public-audit] Exported ${outPath} (${Buffer.byteLength(jsonStr, 'utf8')} B) — PRIVACY_CLEAN`);
  }
}

main();
