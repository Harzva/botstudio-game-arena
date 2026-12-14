// Enrich real Seed 01 ep01_highlight.json -> ep01_cot_highlight.json
// Preserves 100% identical physics, frames, maze, events, and summary (verified by SHA-256)
// while adding meta.traceability, botsCodeCards, and per-tick live 3-step decisionChain traces.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { ARENA_CONFIG, round1, round2 } from './physics.mjs';
import { EngineFallbackIntrospector } from './introspector.mjs';
import { generateCodeCards } from './extract-code-cards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TANK_ROOT = path.resolve(__dirname, '..');
const REPLAYS_DIR = path.join(TANK_ROOT, 'replays');
const BOTS_DIR = path.join(TANK_ROOT, 'bots');

export function computeDeterministicReplaySha256(replay) {
  const coreFrames = (replay.frames || []).map((f) => ({
    tick: f.tick,
    t: f.t,
    rampage: f.rampage,
    tanks: f.tanks,
    bullets: f.bullets,
    pickups: f.pickups,
  }));
  const payload = JSON.stringify({
    maze: replay.maze,
    frames: coreFrames,
    events: replay.events,
    summary: replay.summary,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function describeAction(mv, tn, sh, hasBullets = true) {
  const moveStr = mv > 0 ? '前进' : mv < 0 ? '倒车' : '停车';
  const turnStr = tn < 0 ? '左转' : tn > 0 ? '右转' : mv === 0 ? '悬停' : '直行';
  const base = mv === 0 && tn === 0 ? (hasBullets ? '原地制动让弹' : '原地观察瞄准') : `${moveStr}${turnStr}`;
  return sh ? `${base}+开火` : base;
}

function formatClearance(px) {
  if (px === null || px === undefined || px >= 200) return '安全空旷';
  return `净空 +${round1(px)}px`;
}

function buildTankDecisionChain({ frame, tank, maze, introspector, participantById, activeKillEvent = null, activeHighlight = null }) {
  const part = participantById.get(tank.id);
  const actorName = part?.displayName || tank.id;
  const nativeTel = Boolean(part?.telemetryNative);
  const telemetrySource = activeHighlight?.telemetrySource || (nativeTel ? 'bot' : 'engine_fallback');

  // If this tick is inside a ricochet snipe highlight for this actor
  if (activeHighlight && activeHighlight.kind === 'ricochet_snipe' && activeHighlight.actorId === tank.id) {
    const victimName = participantById.get(activeHighlight.victimId)?.displayName || activeHighlight.victimId || '敌方';
    const bCount = activeHighlight.bounces || 2;
    return {
      actorId: tank.id,
      actorName,
      telemetrySource,
      mode: 'snipe',
      tacticTag: `${bCount}次折射狙杀`,
      actionLabel: describeAction(tank.mv, tank.tn, tank.sh),
      steps: [
        `感知: 锁定掩体后 ${victimName} · 测算墙面折射角`,
        `评估: ${bCount} 次反弹路径可穿透盲区且避开自伤`,
        `执行: ${describeAction(tank.mv, tank.tn, tank.sh)} · 命中绝杀`,
      ],
      activeBullets: frame.bullets.length,
      lethalPaths: null,
      totalPaths: 8,
      minClearancePx: null,
    };
  }

  // Run deterministic EngineFallbackIntrospector for exact physics numbers
  const intro = introspector.introspectFrame({
    frame,
    maze,
    actorId: tank.id,
    nativeTelemetry: null,
    horizonSec: 0.8,
  });

  // Count nearby bullets & nearest enemy
  let nearbyBullets = 0;
  let closestBulletDist = 999;
  for (const b of frame.bullets) {
    const d = Math.hypot(b.x - tank.x, b.y - tank.y);
    if (d < 260) nearbyBullets++;
    if (d < closestBulletDist) closestBulletDist = d;
  }

  let nearestEnemy = null;
  let nearestEnemyDist = 9999;
  for (const other of frame.tanks) {
    if (!other.alive || other.id === tank.id) continue;
    const d = Math.hypot(other.x - tank.x, other.y - tank.y);
    if (d < nearestEnemyDist) {
      nearestEnemyDist = d;
      nearestEnemy = other;
    }
  }
  const nearestEnemyName = nearestEnemy ? (participantById.get(nearestEnemy.id)?.displayName || nearestEnemy.id) : '无';

  const fatalCount = intro ? intro.candidates.filter((c) => c.lethal).length : 0;
  const totalPaths = intro ? intro.candidates.length : 8;
  const rawClearance = intro ? round1(intro.minClearancePx) : null;
  const minClearancePx = rawClearance !== null && rawClearance < 200 ? rawClearance : null;
  const ttc = intro?.defaultPathRisk?.hitInSec ?? (closestBulletDist < 260 ? round2(closestBulletDist / ARENA_CONFIG.bulletSpeed) : null);
  const actLabel = describeAction(tank.mv, tank.tn, tank.sh, frame.bullets.length > 0);

  // If this tick is inside an X-Ray highlight for this actor, match highlight metrics identically!
  if (activeHighlight && activeHighlight.kind === 'xray_transparent_world' && activeHighlight.actorId === tank.id) {
    const act1 = activeHighlight.acts?.find((a) => a.act === 1);
    const act2 = activeHighlight.acts?.find((a) => a.act === 2);
    const act3 = activeHighlight.acts?.find((a) => a.act === 3);
    const bCnt = act1?.activeBulletCount ?? frame.bullets.length;
    const fCnt = act2?.fatalCount ?? fatalCount;
    const tot = act2?.totalCandidates ?? totalPaths;
    const clr = act3?.minClearancePx ?? minClearancePx ?? 1.0;
    const ttcStr = act1?.defaultPathRisk?.hitInSec ? `最近${act1.defaultPathRisk.hitInSec}s` : (ttc ? `最近${ttc}s` : '极近威胁');
    return {
      actorId: tank.id,
      actorName,
      telemetrySource: activeHighlight.telemetrySource || 'engine_fallback',
      mode: 'evade',
      tacticTag: '通透世界极限擦弹',
      actionLabel: actLabel,
      steps: [
        `感知: ${bCnt} 枚在场子弹 (${ttcStr})`,
        `评估: ${fCnt}/${tot} 路线致命 · 锁定 +${clr}px 安全缝`,
        `执行: ${actLabel} 极限穿缝规避`,
      ],
      activeBullets: bCnt,
      lethalPaths: fCnt,
      totalPaths: tot,
      minClearancePx: clr,
    };
  }

  // Kill tick attribution
  if (activeKillEvent && activeKillEvent.killerId === tank.id && !activeKillEvent.selfKill) {
    const victimName = participantById.get(activeKillEvent.victimId)?.displayName || activeKillEvent.victimId;
    const bTxt = activeKillEvent.bounces >= 1 ? `${activeKillEvent.bounces}次反弹` : '直瞄';
    return {
      actorId: tank.id,
      actorName,
      telemetrySource,
      mode: activeKillEvent.bounces >= 2 ? 'snipe' : 'hunt',
      tacticTag: activeKillEvent.bounces >= 2 ? `${activeKillEvent.bounces}次反弹绝杀` : '精准直瞄击杀',
      actionLabel: actLabel,
      steps: [
        `感知: 目标 ${victimName} 进入射界 (在场 ${frame.bullets.length} 弹)`,
        `评估: ${bTxt}弹道命中确认 · 自身净距 +${minClearancePx ?? 12}px`,
        `执行: ${actLabel} 淘汰 ${victimName}`,
      ],
      activeBullets: frame.bullets.length,
      lethalPaths: fatalCount,
      totalPaths,
      minClearancePx,
    };
  }

  // Danger / evasion mode
  if (fatalCount >= 2 || (ttc !== null && ttc < 0.65 && nearbyBullets >= 2)) {
    const safeCount = Math.max(0, totalPaths - fatalCount);
    return {
      actorId: tank.id,
      actorName,
      telemetrySource,
      mode: 'evade',
      tacticTag: frame.rampage ? '狂暴弹幕规避' : '多弹道闪避',
      actionLabel: actLabel,
      steps: [
        `感知: ${Math.max(nearbyBullets, frame.bullets.length)} 枚迫近子弹${ttc ? `(最近${ttc}s)` : ''}`,
        `评估: ${fatalCount}/${totalPaths} 方向致命 · ${safeCount} 条安全(+${minClearancePx ?? 0}px)`,
        `执行: ${actLabel} 避开致死弹线`,
      ],
      activeBullets: frame.bullets.length,
      lethalPaths: fatalCount,
      totalPaths,
      minClearancePx,
    };
  }

  // Rampage 1v1 duel pressure mode
  if (frame.rampage) {
    return {
      actorId: tank.id,
      actorName,
      telemetrySource,
      mode: 'rampage',
      tacticTag: '1v1狂暴压制',
      actionLabel: actLabel,
      steps: [
        `感知: 1v1 决战锁定 ${nearestEnemyName} (${Math.round(nearestEnemyDist)}px)`,
        `评估: 墙体坍塌加速 · ${fatalCount}/${totalPaths} 路受威胁 · 弹幕${frame.bullets.length}发`,
        `执行: ${actLabel} 持续走位压迫`,
      ],
      activeBullets: frame.bullets.length,
      lethalPaths: fatalCount,
      totalPaths,
      minClearancePx,
    };
  }

  // Standard hunt / roam mode
  return {
    actorId: tank.id,
    actorName,
    telemetrySource,
    mode: tank.sh ? 'hunt' : 'roam',
    tacticTag: tank.sh ? '迷宫接敌开火' : '迷宫机动占位',
    actionLabel: actLabel,
    steps: [
      `感知: 最近对手 ${nearestEnemyName} (${Math.round(nearestEnemyDist)}px) · 在场${frame.bullets.length}弹`,
      `评估: ${fatalCount}/${totalPaths} 路径受阻 · ${formatClearance(minClearancePx)}`,
      `执行: ${actLabel}`,
    ],
    activeBullets: frame.bullets.length,
    lethalPaths: fatalCount,
    totalPaths,
    minClearancePx,
  };
}

export function enrichCotReplay() {
  const { out: codeCardsDoc } = generateCodeCards();
  const cardById = new Map(codeCardsDoc.cards.map((c) => [c.id, c]));

  const srcPath = path.join(REPLAYS_DIR, 'ep01_highlight.json');
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing ${srcPath}`);
  }
  const origReplay = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
  const origSha = computeDeterministicReplaySha256(origReplay);

  const enriched = structuredClone(origReplay);
  const participantById = new Map(enriched.participants.map((p) => [p.id, p]));
  const introspector = new EngineFallbackIntrospector(ARENA_CONFIG);

  // 1. Add meta.traceability
  enriched.meta.traceability = {
    seed: enriched.meta.seed,
    engineVersion: 'tank-physics/1',
    deterministicSha256: origSha,
    replayType: 'single_continuous_match',
    botCount: enriched.participants.length,
    promptHash: codeCardsDoc.promptHash,
  };

  // 2. Add compact botsCodeCards per participant (full sourceCode stays in bots/code_cards.json)
  enriched.botsCodeCards = enriched.participants.map((p) => {
    const c = cardById.get(p.id);
    if (!c) {
      return {
        id: p.id,
        displayName: p.displayName,
        resolvedModel: p.modelId,
        evalMode: p.evalMode,
        codeSha256: p.codeSha256,
        tacticTags: ['实时攻防'],
        strategySummary: '实时攻防控制',
        keySnippet: '',
      };
    }
    return {
      id: c.id,
      lab: c.lab,
      displayName: c.displayName,
      fullName: c.fullName,
      colorHex: c.colorHex,
      logoKey: c.logoKey,
      resolvedModel: c.resolvedModel,
      evalMode: c.evalMode,
      codeSha256: c.codeSha256,
      codeBytes: c.codeBytes,
      codeLines: c.codeLines,
      latencyMs: c.latencyMs,
      avgCpuMs: c.smokeStats?.avgCpuMs ?? 0,
      tacticTags: c.tacticTags,
      strategySummary: c.strategySummary,
      keySnippet: c.keySnippet,
      keySnippetLines: c.keySnippetLines,
    };
  });

  // Index events and highlights by tick for fast lookup
  const killByTick = new Map();
  const specialTicks = new Set();
  for (const ev of enriched.events) {
    if (ev.type === 'kill') {
      killByTick.set(ev.tick, ev);
      specialTicks.add(ev.tick);
    } else if (ev.type === 'rampage_start' || ev.type === 'wall_collapse') {
      specialTicks.add(ev.tick);
    }
  }

  for (const hl of enriched.highlights || []) {
    const s = hl.startTick ?? hl.triggerTick;
    const e = hl.endTick;
    if (s) specialTicks.add(s);
    if (hl.peakTick) specialTicks.add(hl.peakTick);
    if (e) specialTicks.add(e);
    for (const act of hl.acts || []) {
      if (act.tick) specialTicks.add(act.tick);
      if (act.fromTick) specialTicks.add(act.fromTick);
      if (act.toTick) specialTicks.add(act.toTick);
    }
  }

  // Helper to find active highlight covering a tick
  function findActiveHighlight(tick) {
    for (const hl of enriched.highlights || []) {
      const s = hl.startTick ?? hl.triggerTick;
      const e = hl.endTick ?? s;
      if (tick >= s && tick <= e) return hl;
    }
    return null;
  }

  // Pick focus tank on a normal frame
  function pickFocusTank(frame, activeHl, killEv) {
    if (activeHl) {
      const t = frame.tanks.find((x) => x.id === activeHl.actorId && x.alive);
      if (t) return t;
    }
    if (killEv && !killEv.selfKill) {
      const t = frame.tanks.find((x) => x.id === killEv.killerId && x.alive);
      if (t) return t;
    }
    const alive = frame.tanks.filter((x) => x.alive);
    if (alive.length === 0) return frame.tanks[0];
    // Prefer the alive tank with the closest incoming bullet threat (or winner in tie)
    let best = alive[0];
    let bestScore = -1;
    for (const t of alive) {
      let threat = 0;
      for (const b of frame.bullets) {
        const d = Math.hypot(b.x - t.x, b.y - t.y);
        if (d < 220) threat += (220 - d) / 40;
      }
      if (t.sh) threat += 2;
      if (t.id === enriched.summary.winnerId) threat += 0.5;
      if (threat > bestScore) {
        bestScore = threat;
        best = t;
      }
    }
    return best;
  }

  // 3. Enrich sampled frames (every 6 ticks = 10 Hz + all special/highlight ticks) with decisionChain
  let enrichedFrameCount = 0;
  for (let i = 0; i < enriched.frames.length; i++) {
    const f = enriched.frames[i];
    const activeHl = findActiveHighlight(f.tick);
    const killEv = killByTick.get(f.tick) || null;
    const isSampled = i === 0 || i === enriched.frames.length - 1 || f.tick % 6 === 0 || specialTicks.has(f.tick) || Boolean(activeHl);
    if (!isSampled) continue;

    const focusTank = pickFocusTank(f, activeHl, killEv);
    if (!focusTank) continue;

    f.decisionChain = buildTankDecisionChain({
      frame: f,
      tank: focusTank,
      maze: enriched.maze,
      introspector,
      participantById,
      activeKillEvent: killEv,
      activeHighlight: activeHl,
    });

    // On 5 Hz ticks or highlight ticks, also provide per-alive-tank decisionChainsById for web-viewer tank clicking
    if (f.tick % 12 === 0 || specialTicks.has(f.tick)) {
      const byId = {};
      for (const t of f.tanks) {
        if (!t.alive) continue;
        byId[t.id] =
          t.id === focusTank.id
            ? f.decisionChain
            : buildTankDecisionChain({
                frame: f,
                tank: t,
                maze: enriched.maze,
                introspector,
                participantById,
                activeKillEvent: killEv,
                activeHighlight: activeHl,
              });
      }
      f.decisionChainsById = byId;
    }

    enrichedFrameCount++;
  }

  // Also attach summary decisionChain onto each highlight entry
  for (const hl of enriched.highlights || []) {
    const targetTick = hl.peakTick ?? hl.acts?.find((a) => a.act === 2)?.tick ?? hl.triggerTick ?? hl.startTick;
    const frame = enriched.frames.find((f) => f.tick === targetTick) || enriched.frames.find((f) => f.tick >= targetTick);
    if (frame?.decisionChain) {
      hl.decisionChain = frame.decisionChain;
    }
  }

  // Verify determinism SHA-256 is 100% UNCHANGED!
  const afterSha = computeDeterministicReplaySha256(enriched);
  if (afterSha !== origSha) {
    throw new Error(`Determinism violation: origSha=${origSha} !== afterSha=${afterSha}`);
  }

  const outPath = path.join(REPLAYS_DIR, 'ep01_cot_highlight.json');
  fs.writeFileSync(outPath, JSON.stringify(enriched));

  const bytes = fs.statSync(outPath).size;
  return {
    outPath,
    origSha,
    afterSha,
    enrichedFrameCount,
    totalFrames: enriched.frames.length,
    bytes,
    sampleChains: {
      opening: enriched.frames[0]?.decisionChain,
      snipe: enriched.highlights.find((h) => h.kind === 'ricochet_snipe')?.decisionChain,
      xray: enriched.highlights.find((h) => h.kind === 'xray_transparent_world')?.decisionChain,
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = enrichCotReplay();
  console.log('[cot-enrich] Exported:', res.outPath);
  console.log('[cot-enrich] Deterministic SHA-256 UNCHANGED:', res.origSha);
  console.log('[cot-enrich] Enriched frames:', `${res.enrichedFrameCount}/${res.totalFrames}`, '| size:', `${(res.bytes / 1024 / 1024).toFixed(2)} MB`);
  console.log('[cot-enrich] Sample decision chains:', JSON.stringify(res.sampleChains, null, 2));
}
