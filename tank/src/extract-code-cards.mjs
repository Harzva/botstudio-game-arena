// Deterministic Per-Bot Strategy & Code Card Extractor
// Inspects all 10 real generated bots/*.mjs + bots/manifest.json and emits bots/code_cards.json
// with verified SHA-256 hashes, AST/token-derived tactic tags, 4-6 line real keySnippet excerpts,
// and complete sourceCode for the interactive web-viewer source drawer.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TANK_ROOT = path.resolve(__dirname, '..');
const BOTS_DIR = path.join(TANK_ROOT, 'bots');

const TACTIC_DETECTORS = [
  {
    tag: '反弹瞄准',
    en: 'Ricochet Bank Shot',
    test: (src) => /\b(bankShot|tryBankShot|ricochet|reflect|mirror|traceBullet|maxB|maxBounces)\b|2\s*\*\s*\(?[a-zA-Z0-9_.\s*+-]*dot|bounces\s*\+\+|bounce\s*</i.test(src),
  },
  {
    tag: '弹道躲避',
    en: 'Bullet Trajectory Dodge',
    test: (src) => /\b(evade|dodge|bulletDanger|predictBullet|forecast|trajectories|threat|danger)\b/i.test(src),
  },
  {
    tag: '迷宫寻路',
    en: 'Maze BFS Pathfinding',
    test: (src) => /\b(bfs|runBFS|bfsWaypoint|visited|queue)\b/i.test(src),
  },
  {
    tag: '墙体避障',
    en: 'Wall Raycast Avoidance',
    test: (src) => /\b(wallHit|rayWall|rayWallDist|resolveTankWalls|segWall|raycast|pointToSeg|ptSegDist|segD2|segRayInt|raySeg)\b/i.test(src),
  },
  {
    tag: '视线射击',
    en: 'Line-of-Sight Targeting',
    test: (src) => /\b(hasLOS|losClear|clearLine|lineOfSight|shouldFire|findBestShot|safeShotCheck)\b/i.test(src),
  },
  {
    tag: '道具争夺',
    en: 'Pickup Seeking',
    test: (src) => /\bpickups\b|\brapid_fire\b|\bshield\b/.test(src),
  },
  {
    tag: '狂暴连射',
    en: 'Rampage Adaptation',
    test: (src) => /\brampage\b/.test(src),
  },
  {
    tag: '原生遥测',
    en: 'Native Telemetry',
    test: (_src, bot) => Boolean(bot?.smokeStats?.telemetryNative),
  },
];

/**
 * Extract the most informative 4-6 line contiguous real snippet from a bot's source code
 * (preferring ricochet/bank-shot, bullet-prediction/dodge, or BFS/aim logic).
 */
function extractKeySnippet(sourceCode) {
  const lines = sourceCode.split(/\r?\n/);
  const priorityRegexes = [
    /function\s+(tryBankShot|bankShot|traceBullet|predictBullets|predictBulletHit|evadeBullet|forecast|trajectories|trace|bfsWaypoint|runBFS|findBestShot|safeShotCheck|bulletDanger|moveSafe)\b/,
    /\b(bank|ricochet|reflect|evade|dodge|forecast|predict|telemetry)\b/i,
    /export\s+function\s+decide\b|function\s+decide\b/,
  ];

  let anchorIdx = -1;
  for (const rx of priorityRegexes) {
    for (let i = 0; i < lines.length; i++) {
      if (rx.test(lines[i])) {
        anchorIdx = i;
        break;
      }
    }
    if (anchorIdx !== -1) break;
  }
  if (anchorIdx === -1) anchorIdx = 0;

  // Grab 5-6 non-empty meaningful lines starting at anchorIdx
  const picked = [];
  let startLine = anchorIdx + 1;
  let endLine = startLine;
  for (let i = anchorIdx; i < lines.length && picked.length < 6; i++) {
    const ln = lines[i];
    if (picked.length === 0 && !ln.trim()) {
      startLine = i + 2;
      continue;
    }
    if (ln.trim() === '' && picked.length >= 4) break;
    picked.push(ln.length > 96 ? ln.slice(0, 93) + '...' : ln);
    endLine = i + 1;
  }

  return {
    keySnippet: picked.join('\n'),
    keySnippetLines: [startLine, endLine],
  };
}

function buildStrategySummary(tags, codeLines, avgCpuMs) {
  const top = tags.slice(0, 3).join(' · ') || '基础攻防控制';
  return `${top}（${codeLines}行纯JS · 均耗 ${avgCpuMs}ms/帧）`;
}

export function generateCodeCards() {
  const manifestPath = path.join(BOTS_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const cards = [];

  for (const bot of manifest.bots) {
    const absFile = path.resolve(TANK_ROOT, bot.file);
    const rawFile = fs.readFileSync(absFile, 'utf8');
    const normalized = rawFile.replace(/\n$/, '');
    const actualSha = crypto.createHash('sha256').update(normalized).digest('hex');

    if (bot.codeSha256 && actualSha !== bot.codeSha256) {
      throw new Error(`SHA-256 mismatch for ${bot.id}: manifest=${bot.codeSha256} vs disk=${actualSha}`);
    }

    const lines = normalized.split(/\r?\n/);
    const functions = [...normalized.matchAll(/\bfunction\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/g)].map((m) => m[1]);
    const tacticTags = [];
    for (const det of TACTIC_DETECTORS) {
      if (det.test(normalized, bot)) tacticTags.push(det.tag);
    }
    if (tacticTags.length === 0) tacticTags.push('实时攻防');

    const { keySnippet, keySnippetLines } = extractKeySnippet(normalized);
    const avgCpuMs = bot.smokeStats?.avgCpuMs ?? 0;

    cards.push({
      id: bot.id,
      lab: bot.lab,
      displayName: bot.displayName,
      fullName: bot.fullName,
      colorHex: bot.colorHex,
      logoKey: bot.logoKey,
      file: bot.file,
      channel: bot.channel,
      route: bot.route,
      resolvedModel: bot.resolvedModel,
      evalMode: bot.evalMode,
      repairAttempts: bot.repairAttempts ?? 0,
      codeSha256: actualSha,
      codeBytes: Buffer.byteLength(normalized, 'utf8'),
      codeLines: lines.length,
      latencyMs: bot.latencyMs,
      smokeStats: bot.smokeStats,
      functions: functions.slice(0, 12),
      tacticTags,
      strategySummary: buildStrategySummary(tacticTags, lines.length, avgCpuMs),
      keySnippet,
      keySnippetLines,
      sourceCode: rawFile,
      generatedAt: bot.generatedAt,
    });
  }

  const out = {
    schema: 'botstudio.arena-code-cards/1',
    game: 'tank-battle-royale',
    promptHash: manifest.promptHash,
    generatedAt: new Date().toISOString(),
    count: cards.length,
    cards,
  };

  const outPath = path.join(BOTS_DIR, 'code_cards.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  return { out, outPath };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { out, outPath } = generateCodeCards();
  console.log(`[code-cards] Exported ${out.count} verified real bot code cards -> ${outPath}`);
  for (const c of out.cards) {
    console.log(
      `  - ${c.id.padEnd(18)} | ${c.codeLines}L (${c.codeBytes}B) | ${c.evalMode.padEnd(12)} | tags=[${c.tacticTags.join(', ')}] | lines ${c.keySnippetLines[0]}-${c.keySnippetLines[1]}`
    );
  }
}
