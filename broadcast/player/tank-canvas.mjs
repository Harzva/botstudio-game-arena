/**
 * Esttwald-grade Deterministic 60fps Canvas Renderer for AI 坦克大乱斗 (Tank Battle Royale).
 * Features:
 * - 16:9 (1920x1080), 9:16 (1080x1920), and 3:4 (1080x1440) native responsive reflow
 * - Persistent Single-Match Continuity & Provenance Top Pill (eliminating "multiple games / fake" confusion)
 * - Dedicated live「AI 实时决策链 & 策略代码」module (in Normal/1v1/Sniper AND Dark X-Ray modes!)
 * - 4 Esttwald visual states (white battle, dark cyan sniper replay w/ white chrome, crimson-gold 1v1 wall collapse, full-dark amber-gold 3-act X-Ray w/ virtual gamepad)
 *
 * Zero Date.now() / requestAnimationFrame drift — pure function of (replay, edl, frameIdx, aspect).
 */
import {
  FONT_SANS,
  FONT_MONO,
  clamp,
  lerp,
  lerpAngle,
  easeOutCubic,
  easeOutBack,
  formatClock,
  fillRoundRect,
  strokeRoundRect,
  drawFitText,
  drawWrappedLines,
  shortSeedLabel,
  resolveTimelineFrame,
  drawModelBadgeIcon,
  drawBattleCityBackdrop,
  drawBattleCityWalls,
} from './shared-utils.mjs';

function binarySearchFrames(frames, targetTick) {
  if (!frames.length) return { a: null, b: null, alpha: 0 };
  if (targetTick <= (frames[0].tick ?? 0)) return { a: frames[0], b: frames[0], alpha: 0 };
  const last = frames[frames.length - 1];
  if (targetTick >= (last.tick ?? 0)) return { a: last, b: last, alpha: 0 };
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if ((frames[mid].tick ?? 0) <= targetTick) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = Math.max(1e-6, (b.tick ?? 0) - (a.tick ?? 0));
  return { a, b, alpha: clamp((targetTick - (a.tick ?? 0)) / span, 0, 1) };
}

function interpolateFrame(frames, targetTick) {
  const { a, b, alpha } = binarySearchFrames(frames, targetTick);
  if (!a) return { tick: 0, t: 0, rampage: false, tanks: [], bullets: [], pickups: [] };
  if (a === b || alpha <= 0.001) return a;
  if (alpha >= 0.999) return b;

  const bTanks = new Map((b.tanks || []).map((t) => [t.id, t]));
  const tanks = (a.tanks || []).map((ta) => {
    const tb = bTanks.get(ta.id);
    if (!tb || !ta.alive || !tb.alive) return ta;
    return {
      ...ta,
      x: lerp(ta.x, tb.x, alpha),
      y: lerp(ta.y, tb.y, alpha),
      a: lerpAngle(ta.a ?? 0, tb.a ?? 0, alpha),
    };
  });

  const bBullets = new Map((b.bullets || []).map((bu) => [bu.id, bu]));
  const bullets = (a.bullets || []).map((ba) => {
    const bb = bBullets.get(ba.id);
    if (!bb) return ba;
    if ((bb.b ?? 0) !== (ba.b ?? 0)) return alpha < 0.5 ? ba : bb;
    return { ...ba, x: lerp(ba.x, bb.x, alpha), y: lerp(ba.y, bb.y, alpha) };
  });

  // Carry nearest decisionChain / decisionChainsById within last 12 ticks (10Hz sampled) so live panel never flickers
  let decisionChain = a.decisionChain || b.decisionChain || null;
  let decisionChainsById = a.decisionChainsById || b.decisionChainsById || null;
  if (!decisionChain || !decisionChainsById) {
    const idxA = frames.indexOf(a);
    for (let k = idxA - 1; k >= Math.max(0, idxA - 14); k--) {
      if (!decisionChain && frames[k].decisionChain) decisionChain = frames[k].decisionChain;
      if (!decisionChainsById && frames[k].decisionChainsById) decisionChainsById = frames[k].decisionChainsById;
      if (decisionChain && decisionChainsById) break;
    }
  }

  return {
    tick: targetTick,
    t: lerp(a.t ?? 0, b.t ?? 0, alpha),
    rampage: Boolean(a.rampage || b.rampage),
    tanks,
    bullets,
    pickups: a.pickups || [],
    decisionChain,
    decisionChainsById,
  };
}

function getParticipantIndex(replay) {
  const map = new Map();
  for (const p of replay.participants || []) map.set(p.id, p);
  return map;
}

function getCodeCard(replay, botId) {
  const cards = replay.botsCodeCards;
  if (!cards || !botId) return null;
  if (Array.isArray(cards)) {
    return cards.find((c) => c.id === botId || c.botId === botId) || null;
  }
  return cards[botId] || null;
}

function computeStatsAtTick(replay, tick) {
  const killsById = new Map();
  const deadIds = new Set();
  const recentKills = [];
  for (const p of replay.participants || []) killsById.set(p.id, 0);
  for (const ev of replay.events || []) {
    if ((ev.tick ?? 0) > tick) break;
    if (ev.type === 'kill') {
      if (ev.victimId) deadIds.add(ev.victimId);
      if (ev.killerId && ev.killerId !== ev.victimId && !ev.selfKill) {
        killsById.set(ev.killerId, (killsById.get(ev.killerId) || 0) + 1);
      }
      recentKills.push(ev);
    }
  }
  return { killsById, deadIds, recentKills };
}

function pickLiveFocusBotId(replay, frameData, stats, explicitFocusId) {
  if (explicitFocusId && (frameData.tanks || []).some((t) => t.id === explicitFocusId)) {
    return explicitFocusId;
  }
  const alive = (frameData.tanks || []).filter((t) => t.alive);
  if (!alive.length) return replay.summary?.winnerId || replay.participants?.[0]?.id || null;
  // Pick current highest-kill alive tank (tie-break by bullet proximity / seat)
  alive.sort((a, b) => (stats.killsById.get(b.id) || 0) - (stats.killsById.get(a.id) || 0));
  return alive[0].id;
}

function extractTankDecisionChain(replay, frameData, focusId, highlight) {
  const tank = (frameData.tanks || []).find((t) => t.id === focusId) || null;
  const card = getCodeCard(replay, focusId);
  const dcById = frameData.decisionChainsById;
  const dc = frameData.decisionChain;
  let steps = null;
  let source = null;

  // Prefer highlight's exact decisionChain during X-Ray / Sniper highlights
  const hlDc = highlight?.decisionChain;
  if (hlDc && (!hlDc.actorId || hlDc.actorId === focusId)) {
    if (Array.isArray(hlDc.steps) && hlDc.steps.length) {
      steps = hlDc.steps.slice(0, 3);
      source = hlDc.telemetrySource || highlight.telemetrySource || null;
    } else if (Array.isArray(hlDc) && hlDc.length) {
      steps = hlDc.slice(0, 3);
      source = highlight.telemetrySource || null;
    }
  }
  if (!steps && dcById && focusId && dcById[focusId]?.steps?.length) {
    steps = dcById[focusId].steps.slice(0, 3);
    source = dcById[focusId].telemetrySource || null;
  }
  if (!steps && dc) {
    const entry = Array.isArray(dc)
      ? dc.find((x) => x.actorId === focusId || x.botId === focusId || x.id === focusId) || dc[0]
      : dc[focusId] || (Array.isArray(dc.steps) ? dc : null);
    if (entry) {
      if (Array.isArray(entry.steps) && entry.steps.length) {
        steps = entry.steps.slice(0, 3);
        source = entry.telemetrySource || entry.source || null;
      } else if (Array.isArray(entry)) {
        steps = entry.slice(0, 3);
      }
    }
  }

  // Deterministic live physics derivation fallback if this tick wasn't sampled in decisionChain
  if (!steps) {
    const bullets = frameData.bullets || [];
    const aliveEnemies = (frameData.tanks || []).filter((t) => t.alive && t.id !== focusId);
    let nearestBulletDist = Infinity;
    if (tank) {
      for (const b of bullets) {
        const d = Math.hypot(b.x - tank.x, b.y - tank.y);
        if (d < nearestBulletDist) nearestBulletDist = d;
      }
    }
    const mvText = tank?.mv > 0 ? '全速前进' : tank?.mv < 0 ? '倒车拉距' : '原地控位';
    const tnText = tank?.tn > 0 ? '右转瞄准' : tank?.tn < 0 ? '左转切角' : '稳态直线';
    const shText = tank?.sh ? ' · 锁定开火' : '';
    const act2 = (highlight?.acts || []).find((a) => a.act === 2);
    const act1 = (highlight?.acts || []).find((a) => a.act === 1);

    if (highlight && act2) {
      const fatal = act2.fatalCount ?? (act2.candidates || []).filter((c) => c.lethal).length;
      const tot = act2.totalCandidates ?? (act2.candidates || []).length ?? 8;
      const chosen = (act2.candidates || []).find((c) => c.chosen);
      const hitSec = act1?.defaultPathRisk?.hitInSec;
      steps = [
        `感知：${bullets.length} 枚在场弹道${hitSec != null ? `（最近 ${Number(hitSec).toFixed(2)}s 命中）` : ''}`,
        `评估：${fatal}/${tot} 方向致命 · 锁定 ${chosen?.minClearancePx != null ? `+${Number(chosen.minClearancePx).toFixed(1)}px` : '最优'} 安全缝`,
        `执行：${chosen?.label || `${mvText}+${tnText}`}${shText}`,
      ];
      source = highlight.telemetrySource || 'engine_fallback';
    } else {
      steps = [
        `感知：${bullets.length} 枚弹道 · 存活对手 ${aliveEnemies.length} 台${Number.isFinite(nearestBulletDist) ? `（近弹 ${Math.round(nearestBulletDist)}px）` : ''}`,
        `评估：${frameData.rampage ? '1v1 崩墙狂暴态 · 高频弹幕走位' : nearestBulletDist < 120 ? '迫近威胁 · 优先规避反弹线' : '迷宫卡角 · 寻找折射射击线'}`,
        `执行：${mvText} + ${tnText}${shText}`,
      ];
      source = card?.telemetryNative ? 'bot' : 'engine_fallback';
    }
  }

  const tactics = Array.isArray(card?.tacticTags) && card.tacticTags.length
    ? card.tacticTags.slice(0, 3)
    : ['折射瞄准', '弹道躲避', '迷宫卡位'];
  const snippetLines = String(card?.keySnippet || '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(0, 3);
  const sha = card?.codeSha256 ? String(card.codeSha256).slice(0, 8) : '';

  return {
    steps,
    sourceLabel: source === 'bot' ? 'AI 内置推演' : '引擎物理反演',
    tactics,
    snippetLines,
    sha,
    evalMode: card?.evalMode || '',
  };
}

function activeWallsAtTick(replay, tick) {
  const schedule = new Map();
  for (const c of replay.maze?.collapseSchedule || []) schedule.set(c.wallId, c);
  const walls = [];
  for (const w of replay.maze?.walls || []) {
    const c = schedule.get(w.id);
    if (c && tick >= c.collapseTick) continue;
    const warning = Boolean(c && tick >= c.warnTick && tick < c.collapseTick);
    const warnFrac = warning ? clamp((tick - c.warnTick) / Math.max(1, c.collapseTick - c.warnTick), 0, 1) : 0;
    walls.push({ ...w, warning, warnFrac });
  }
  return walls;
}

function drawTankContinuityPill(ctx, cx, cy, maxW, h, seg, frameData, replay, isFullRealtime = false) {
  const seedLbl = shortSeedLabel(replay.meta?.seed);
  const clk = formatClock(frameData.t ?? 0);
  const tickNum = Math.round(frameData.tick ?? 0);
  let text, bg, border, fg;

  if (seg.theme === 'dark_cyan') {
    const spd = Number(seg.speed || 0.38);
    text = `↺ 同局慢放回放 · ${spd > 0 ? `${spd.toFixed(2)}×` : '定格'} · 原局 ${clk} · TICK #${tickNum}`;
    bg = '#0C2238';
    border = '#38BDF8';
    fg = '#E0F2FE';
  } else if (seg.theme === 'dark_gold') {
    const spd = Number(seg.speed ?? 0);
    const spdStr = spd > 0 ? `${spd.toFixed(2)}×` : '时停 0.0×';
    text = `◎ 同局通透慢放 · ${spdStr} · 原局 ${clk} · TICK #${tickNum}`;
    bg = '#2A1D0A';
    border = '#F59E0B';
    fg = '#FDE68A';
  } else if (isFullRealtime) {
    text = frameData.rampage
      ? `● 1:1 完整实录 · 种子 ${seedLbl} · 1v1 决战坍塌 · 零剪辑`
      : `● 1:1 完整实录 · 种子 ${seedLbl} · 原速实机连续战局 · 零剪辑`;
    bg = frameData.rampage ? '#7F1D1D' : '#F1F3F5';
    border = frameData.rampage ? '#F59E0B' : '#D1D5DB';
    fg = frameData.rampage ? '#FEF3C7' : '#202123';
  } else if (seg.theme === 'crimson_rampage' || frameData.rampage) {
    text = `● 实机真跑 · 种子 ${seedLbl} · 1v1 同局决战坍塌`;
    bg = '#7F1D1D';
    border = '#F59E0B';
    fg = '#FEF3C7';
  } else {
    text = `● 实机真跑 · 种子 ${seedLbl} · 同一连续物理战局`;
    bg = '#F1F5F9';
    border = '#CBD5E1';
    fg = '#334155';
  }

  ctx.save();
  ctx.font = `800 ${h >= 30 ? 15 : 13.5}px ${FONT_SANS}`;
  const pw = Math.min(maxW, Math.max(300, ctx.measureText(text).width + 36));
  fillRoundRect(ctx, cx - pw / 2, cy - h / 2, pw, h, h / 2, bg);
  strokeRoundRect(ctx, cx - pw / 2, cy - h / 2, pw, h, h / 2, border, 1.4);
  ctx.fillStyle = fg;
  drawFitText(ctx, text, cx, cy + 0.5, pw - 22, 'center', 'middle');
  ctx.restore();
}

function drawWallSegments(ctx, walls, mode, frameIdx) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pulse = 0.5 + 0.5 * Math.sin(frameIdx * 0.25);

  if (mode === 'dark_cyan' || mode === 'dark_gold') {
    const glow = mode === 'dark_cyan' ? '#38BDF8' : '#F59E0B';
    const core = mode === 'dark_cyan' ? '#E0F2FE' : '#FEF3C7';
    ctx.strokeStyle = glow;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 18;
    ctx.beginPath();
    for (const w of walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    ctx.stroke();

    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 10;
    ctx.stroke();

    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = core;
    ctx.lineWidth = 3.5;
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#18181B';
    ctx.lineWidth = 9;
    ctx.beginPath();
    for (const w of walls) {
      if (w.warning) continue;
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
    }
    ctx.stroke();

    for (const w of walls) {
      if (!w.warning) continue;
      ctx.save();
      ctx.strokeStyle = pulse > 0.45 ? '#DC2626' : '#F59E0B';
      ctx.lineWidth = 9 + pulse * 2.5;
      ctx.setLineDash([12, 6]);
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawTank(ctx, tank, participant, isDark, isFocused, isEnemyFocus, frameIdx) {
  if (!tank.alive) return;
  const color = participant?.colorHex || '#3B82F6';
  const name = participant?.displayName || tank.id;
  ctx.save();
  ctx.translate(tank.x, tank.y);

  if (isFocused || isEnemyFocus) {
    ctx.save();
    ctx.rotate(frameIdx * 0.03 * (isFocused ? 1 : -1));
    ctx.strokeStyle = isFocused ? '#FBBF24' : '#FB923C';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.rotate(tank.a ?? 0);
  if (isDark) fillRoundRect(ctx, -16.5, -13.5, 33, 27, 6, '#FFFFFF');
  fillRoundRect(ctx, -15, -12, 30, 5.5, 2.5, '#1E293B');
  fillRoundRect(ctx, -15, 6.5, 30, 5.5, 2.5, '#1E293B');
  fillRoundRect(ctx, -13, -9.5, 26, 19, 4.5, color);
  strokeRoundRect(ctx, -13, -9.5, 26, 19, 4.5, '#0F172A', 1.6);
  fillRoundRect(ctx, 2, -3.2, 19, 6.4, 2.2, '#334155');
  strokeRoundRect(ctx, 2, -3.2, 19, 6.4, 2.2, '#0F172A', 1.2);
  ctx.beginPath();
  ctx.arc(-1, 0, 6.8, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0F172A';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-1, 0, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();

  ctx.font = `700 11px ${FONT_SANS}`;
  const tw = Math.min(84, ctx.measureText(name).width + 12);
  const pillY = -30;
  fillRoundRect(ctx, -tw / 2, pillY - 9, tw, 17, 5, isDark ? 'rgba(9,13,22,0.92)' : 'rgba(255,255,255,0.94)');
  strokeRoundRect(ctx, -tw / 2, pillY - 9, tw, 17, 5, isFocused ? '#FBBF24' : color, 1.4);
  ctx.fillStyle = isDark ? '#F8FAFC' : '#0F172A';
  drawFitText(ctx, name, 0, pillY, tw - 8, 'center', 'middle');
  ctx.restore();
}

function drawGhostTank(ctx, x, y, angle, color, isFatal) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle ?? 0);
  ctx.globalAlpha = 0.65;
  strokeRoundRect(ctx, -13, -9.5, 26, 19, 4.5, color, 2.2);
  ctx.beginPath();
  ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  if (isFatal) {
    ctx.save();
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - 6, y - 6);
    ctx.lineTo(x + 6, y + 6);
    ctx.moveTo(x + 6, y - 6);
    ctx.lineTo(x - 6, y + 6);
    ctx.stroke();
    ctx.restore();
  }
}

function drawPickups(ctx, pickups, frameIdx, isDark) {
  const bob = Math.sin(frameIdx * 0.14) * 2;
  for (const p of pickups || []) {
    ctx.save();
    ctx.translate(p.x, p.y + bob);
    if (p.k === 'rapid_fire' || p.kind === 'rapid_fire') {
      fillRoundRect(ctx, -11, -11, 22, 22, 6, isDark ? '#451A03' : '#FEF3C7');
      strokeRoundRect(ctx, -11, -11, 22, 22, 6, '#F59E0B', 2);
      ctx.fillStyle = '#D97706';
      ctx.font = `800 14px ${FONT_SANS}`;
      drawFitText(ctx, '∞', 0, 0.5, 18, 'center', 'middle');
    } else {
      fillRoundRect(ctx, -11, -11, 22, 22, 6, isDark ? '#450A0A' : '#FEE2E2');
      strokeRoundRect(ctx, -11, -11, 22, 22, 6, '#EF4444', 2);
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#DC2626';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#DC2626';
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawBullets(ctx, bullets, isDark, focusBulletId) {
  for (const b of bullets || []) {
    const isFocus = focusBulletId && b.id === focusBulletId;
    ctx.save();
    const speed = Math.hypot(b.vx || 0, b.vy || 0) || 1;
    const tx = b.x - ((b.vx || 0) / speed) * (isFocus ? 28 : 11);
    const ty = b.y - ((b.vy || 0) / speed) * (isFocus ? 28 : 11);
    ctx.strokeStyle = isFocus ? '#38BDF8' : isDark ? 'rgba(255,255,255,0.32)' : 'rgba(15,23,42,0.22)';
    ctx.lineWidth = isFocus ? 5 : 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    if (isDark) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, isFocus ? 10 : 7.5, 0, Math.PI * 2);
      ctx.fillStyle = isFocus ? 'rgba(56,189,248,0.35)' : 'rgba(255,255,255,0.22)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(b.x, b.y, isFocus ? 5.2 : 4.2, 0, Math.PI * 2);
    ctx.fillStyle = isFocus ? '#E0F2FE' : isDark ? '#FFFFFF' : '#0F172A';
    ctx.fill();
    ctx.restore();
  }
}

function resolveSnipeTrail(replay, highlight) {
  if (!highlight) return [];
  if (Array.isArray(highlight.ricochetTrail) && highlight.ricochetTrail.length >= 2) return highlight.ricochetTrail;
  const ev = (replay.events || []).find(
    (e) =>
      e.type === 'kill' &&
      ((highlight.focusEntityId && e.bulletId === highlight.focusEntityId) ||
        (highlight.peakTick != null && e.tick === highlight.peakTick))
  );
  return Array.isArray(ev?.ricochetTrail) ? ev.ricochetTrail : [];
}

function drawSniperOverlay(ctx, replay, highlight, currentTick, frameIdx) {
  const trail = resolveSnipeTrail(replay, highlight);
  if (trail.length < 2) return [];
  const startT = highlight.startTick ?? 0;
  const peakT = highlight.peakTick ?? startT + 1;
  const frac = clamp((currentTick - startT) / Math.max(1, peakT - startT), 0.05, 1);

  const segLens = [];
  let totalLen = 0;
  for (let i = 0; i < trail.length - 1; i++) {
    const d = Math.hypot(trail[i + 1][0] - trail[i][0], trail[i + 1][1] - trail[i][1]);
    segLens.push(d);
    totalLen += d;
  }
  const targetLen = totalLen * frac;
  let acc = 0;
  const drawn = [trail[0]];
  const bounceHits = [];

  for (let i = 0; i < segLens.length; i++) {
    if (acc + segLens[i] <= targetLen) {
      drawn.push(trail[i + 1]);
      if (i < segLens.length - 1) bounceHits.push({ pt: trail[i + 1], idx: i + 1 });
      acc += segLens[i];
    } else {
      const rem = (targetLen - acc) / Math.max(1e-6, segLens[i]);
      drawn.push([lerp(trail[i][0], trail[i + 1][0], rem), lerp(trail[i][1], trail[i + 1][1], rem)]);
      break;
    }
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(56,189,248,0.35)';
  ctx.lineWidth = 11;
  ctx.beginPath();
  drawn.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();

  ctx.strokeStyle = '#7DD3FC';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  for (const bh of bounceHits) {
    const [bx, by] = bh.pt;
    const ringR = 11 + ((frameIdx * 0.4 + bh.idx * 5) % 10);
    ctx.beginPath();
    ctx.arc(bx, by, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(125,211,252,0.75)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  const head = drawn[drawn.length - 1];
  ctx.beginPath();
  ctx.arc(head[0], head[1], 14 + Math.sin(frameIdx * 0.3) * 2.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#38BDF8';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(head[0], head[1], 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
  return bounceHits;
}

function drawXrayWorldOverlay(ctx, highlight, actorTank, frameData, subAct, progress) {
  if (!actorTank) return;
  const act2 = (highlight?.acts || []).find((a) => a.act === 2) || {};
  const predictedBullets = act2.predictedBullets || [];
  const candidates = act2.candidates || [];

  ctx.save();
  if (subAct === 1) {
    const r1 = 35 + easeOutCubic(progress) * 220;
    ctx.beginPath();
    ctx.arc(actorTank.x, actorTank.y, r1, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(251,191,36,${(1 - progress) * 0.8})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(actorTank.x, actorTank.y, Math.max(24, r1 * 0.55), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(251,191,36,${(1 - progress) * 0.45})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  const bulletReveal = subAct === 1 ? easeOutCubic(progress) : 1.0;
  ctx.strokeStyle = 'rgba(148,163,184,0.48)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 5]);
  if (predictedBullets.length) {
    for (const item of predictedBullets) {
      const poly = Array.isArray(item) ? item : item?.points;
      if (!Array.isArray(poly) || poly.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) {
        ctx.lineTo(lerp(poly[i - 1][0], poly[i][0], bulletReveal), lerp(poly[i - 1][1], poly[i][1], bulletReveal));
      }
      ctx.stroke();
      const last = poly[poly.length - 1];
      const prev = poly[poly.length - 2];
      const ex = lerp(prev[0], last[0], bulletReveal);
      const ey = lerp(prev[1], last[1], bulletReveal);
      if (Math.hypot(ex - prev[0], ey - prev[1]) > 4) {
        ctx.save();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(148,163,184,0.65)';
        ctx.translate(ex, ey);
        ctx.rotate(Math.atan2(ey - prev[1], ex - prev[0]));
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-7, -3.2);
        ctx.lineTo(-7, 3.2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  } else {
    for (const b of frameData.bullets || []) {
      const ex = b.x + (b.vx || 0) * 0.65 * bulletReveal;
      const ey = b.y + (b.vy || 0) * 0.65 * bulletReveal;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  if (subAct >= 2 && candidates.length) {
    const visibleCount = subAct === 2 ? Math.max(1, Math.ceil(progress * candidates.length)) : candidates.length;
    for (let i = 0; i < visibleCount; i++) {
      const c = candidates[i];
      const pts = c.points || [];
      if (pts.length < 2) continue;
      const isChosen = Boolean(c.chosen);
      const isFatal = Boolean(c.lethal);
      if (subAct === 3 && !isChosen) continue;

      ctx.save();
      ctx.beginPath();
      pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      if (isChosen) {
        ctx.strokeStyle = 'rgba(251,191,36,0.35)';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.strokeStyle = '#FBBF24';
        ctx.lineWidth = 3;
        ctx.stroke();
      } else if (isFatal) {
        ctx.strokeStyle = 'rgba(239,68,68,0.85)';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(241,245,249,0.72)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
      }
      ctx.restore();

      const endPt = c.hitAt || pts[pts.length - 1];
      const prevPt = pts[Math.max(0, pts.length - 2)];
      const endAng = Math.atan2(endPt[1] - prevPt[1], endPt[0] - prevPt[0]);
      if (subAct === 2 && (isChosen || i === visibleCount - 1 || isFatal)) {
        drawGhostTank(ctx, endPt[0], endPt[1], endAng, isChosen ? '#FBBF24' : isFatal ? '#EF4444' : '#E2E8F0', isFatal);
      }
    }
  }
  ctx.restore();
}

function drawVirtualGamepad(ctx, x, y, w, h, controls, isDark) {
  const mv = controls?.mv ?? 0;
  const tn = controls?.tn ?? 0;
  const sh = Boolean(controls?.sh);

  const gap = 6;
  const keySize = Math.min(48, Math.floor((h - gap - 8) / 2), Math.floor(w * 0.165));
  const dpadW = keySize * 3 + gap * 2;
  const fireW = Math.min(132, Math.max(84, w - dpadW - 18));
  const groupW = dpadW + 14 + fireW;
  const dpadX = x + Math.max(0, Math.floor((w - groupW) / 2));
  const dpadY = y + Math.floor((h - (keySize * 2 + gap)) / 2);

  function drawKey(kx, ky, kw, kh, label, active) {
    fillRoundRect(ctx, kx, ky, kw, kh, 8, active ? '#F5B82E' : isDark ? '#1B1F26' : '#F1F3F5');
    if (active) {
      strokeRoundRect(ctx, kx, ky, kw, kh, 8, '#FDE68A', 1.6);
    }
    ctx.fillStyle = active ? '#111315' : isDark ? '#9CA3AF' : '#4E5052';
    ctx.font = `800 ${Math.round(Math.min(20, kh * 0.44))}px ${FONT_SANS}`;
    drawFitText(ctx, label, kx + kw / 2, ky + kh / 2 + 0.5, kw - 8, 'center', 'middle');
  }

  drawKey(dpadX + keySize + gap, dpadY, keySize, keySize, '▲', mv > 0);
  drawKey(dpadX, dpadY + keySize + gap, keySize, keySize, '◀', tn < 0);
  drawKey(dpadX + keySize + gap, dpadY + keySize + gap, keySize, keySize, '▼', mv < 0);
  drawKey(dpadX + (keySize + gap) * 2, dpadY + keySize + gap, keySize, keySize, '▶', tn > 0);

  const fireX = dpadX + dpadW + 14;
  const fireH = keySize * 2 + gap;
  drawKey(fireX, dpadY, fireW, fireH, '开火', sh);
}

/**
 * Single-Source Unified Telemetry Builder for Tank X-Ray (ZERO number contradictions!).
 * Drives Hero KPIs, 8-Direction Escape Survival Bar Chart, and 1-Line Decision Verdict from ONE state.
 */
function buildUnifiedTankXrayTelemetry(highlight, frameData, subAct, progress) {
  const act1 = (highlight?.acts || []).find((a) => a.act === 1) || {};
  const act2 = (highlight?.acts || []).find((a) => a.act === 2) || {};
  const act3 = (highlight?.acts || []).find((a) => a.act === 3) || {};
  const horizonSec = Math.max(0.4, Number(act1.horizonSec || 0.8));
  const bulletCount = (frameData.bullets || []).length || Number(act1.activeBulletCount || 0);
  const rawCands = Array.isArray(act2.candidates) && act2.candidates.length ? act2.candidates : [];
  const totalCands = rawCands.length || 8;

  // Sort for instant F1/Bloomberg visual legibility: Chosen optimal -> Safe -> Lethal (longest survival first)
  const sortedCands = rawCands.slice().sort((a, b) => {
    if (Boolean(b.chosen) !== Boolean(a.chosen)) return b.chosen ? 1 : -1;
    if (Boolean(a.lethal) !== Boolean(b.lethal)) return a.lethal ? 1 : -1;
    if (!a.lethal && !b.lethal) return Number(b.minClearancePx || 0) - Number(a.minClearancePx || 0);
    return Number(b.hitInSec || 0) - Number(a.hitInSec || 0);
  });

  const revealedCount =
    subAct === 1
      ? 0
      : subAct === 2
        ? Math.max(1, Math.min(totalCands, Math.ceil(clamp(progress / 0.72, 0, 1) * totalCands)))
        : totalCands;

  const visibleSlice = sortedCands.slice(0, revealedCount);
  const fatalRevealed = visibleSlice.filter((c) => c.lethal).length;
  const safeRevealed = visibleSlice.filter((c) => !c.lethal).length;
  const totalFatal = sortedCands.filter((c) => c.lethal).length;
  const totalSafe = Math.max(0, totalCands - totalFatal);
  const chosenCand = sortedCands.find((c) => c.chosen) || sortedCands[0] || { label: '极限避弹', minClearancePx: 1.0 };

  const defaultRisk = act1.defaultPathRisk || null;
  const defaultHitSec = defaultRisk?.hitInSec ?? act1.defaultHitInSec ?? null;
  const defaultIsLethal = defaultRisk ? Boolean(defaultRisk.lethal) : defaultHitSec !== null;
  const minClearancePx = Number(act3.minClearancePx ?? chosenCand.minClearancePx ?? 0);

  let verdictLine;
  if (subAct === 1) {
    verdictLine = defaultIsLethal && defaultHitSec !== null
      ? `原路线 ${Number(defaultHitSec).toFixed(2)}s 内必中 → 正在全向扫描 ${bulletCount} 枚反弹弹道`
      : `正在预演 ${bulletCount} 枚迫近弹道未来 ${horizonSec.toFixed(1)} 秒轨迹`;
  } else if (subAct === 2) {
    verdictLine = defaultIsLethal && defaultHitSec !== null
      ? `原路线 ${Number(defaultHitSec).toFixed(2)}s 必中 · 已测 ${revealedCount}/${totalCands} 方向（${fatalRevealed} 致命）→ 锁定「${chosenCand.label}」`
      : `已推演 ${revealedCount}/${totalCands} 逃生方向 → 锁定最优「${chosenCand.label}」`;
  } else {
    const clearText = minClearancePx >= 0.5 ? `（最小余量 +${minClearancePx.toFixed(1)}px）` : '（贴边极限擦弹）';
    verdictLine = defaultIsLethal && defaultHitSec !== null
      ? `原路线 ${Number(defaultHitSec).toFixed(2)}s 必中 → 急切「${chosenCand.label}」钻入唯一安全缝${clearText}`
      : `实景兑现「${chosenCand.label}」安全脱险${clearText}`;
  }

  return {
    act1,
    act2,
    act3,
    horizonSec,
    bulletCount,
    totalCands,
    sortedCands,
    revealedCount,
    fatalRevealed,
    safeRevealed,
    totalFatal,
    totalSafe,
    chosenCand,
    defaultHitSec,
    defaultIsLethal,
    minClearancePx,
    sourceLabel: highlight?.telemetrySource === 'bot' ? 'AI 内置推演' : '引擎物理反演',
    verdictLine,
  };
}

/**
 * Draw F1 / Bloomberg Flat 3-Band Telemetry Panel (Dark X-Ray Mode)
 * Pure carbon #111315 + 1px hairline dividers #262B34 · ZERO hollow nested boxes · ZERO tiny JS code!
 */
function drawXrayTelemetryPanel(ctx, box, replay, highlight, frameData, actorTank, participant, assets, subAct, progress, compact = false) {
  const { x, y, w, h } = box;
  const tm = buildUnifiedTankXrayTelemetry(highlight, frameData, subAct, progress);
  const actorName = participant?.displayName || highlight?.actorId || 'AI';
  const card = getCodeCard(replay, highlight?.actorId);
  const tactics = Array.isArray(card?.tacticTags) && card.tacticTags.length ? card.tacticTags.slice(0, 3) : ['弹道躲避', '迷宫寻路', '折射反击'];

  ctx.save();
  // Pure flat carbon surface (ui-web.md §1–§2: ZERO muddy navy/brown card-in-card)
  fillRoundRect(ctx, x, y, w, h, 10, '#111315');
  strokeRoundRect(ctx, x, y, w, h, 10, '#262B34', 1);

  const pad = compact ? 22 : 18;
  const innerW = w - pad * 2;
  let cy = y;

  const drawHairline = (ly) => {
    ctx.strokeStyle = '#262B34';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // ── Header Strip ──────────────────────────────────────────────────────────
  const headH = compact ? 56 : 58;
  const midHeadY = cy + headH / 2;
  const iconSz = compact ? 30 : 26;
  drawModelBadgeIcon(ctx, assets, participant, x + pad + iconSz / 2, midHeadY, iconSz, true);
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${compact ? 25 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, `AI 透视 · ${actorName}`, x + pad + iconSz + 12, midHeadY, compact ? 300 : 220, 'left', 'middle');

  if (compact) {
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 18px ${FONT_MONO}`;
    drawFitText(ctx, `TICK #${Math.round(frameData.tick || 0)} · ${formatClock(frameData.t || 0)}`, x + pad + iconSz + 324, midHeadY + 1, 250, 'left', 'middle');
  }

  const phaseText = subAct === 1 ? '第1幕 · 弹道扫描' : subAct === 2 ? '第2幕 · 全向推演' : `第3幕 · ${(tm.act3.speed || 0.3).toFixed(1)}× 兑现`;
  const phaseColor = subAct === 3 ? '#F5B82E' : '#F4F5F7';
  ctx.fillStyle = phaseColor;
  ctx.font = `800 ${compact ? 19 : 15}px ${FONT_SANS}`;
  drawFitText(ctx, phaseText, x + w - pad, compact ? midHeadY : midHeadY - 8, 220, 'right', 'middle');
  if (!compact) {
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 13px ${FONT_MONO}`;
    drawFitText(ctx, `TICK #${Math.round(frameData.tick || 0)} · ${tm.sourceLabel}`, x + w - pad, midHeadY + 12, 220, 'right', 'middle');
  }
  cy += headH;
  drawHairline(cy);

  // ── Band 1: 3 Big Hero KPI Readouts (48px portrait / 38px 16:9, hairline columns, ZERO boxes) ──
  const kpiH = compact ? 128 : 114;
  const colW = innerW / 3;
  const kpis = [
    {
      value: subAct === 3
        ? (tm.minClearancePx >= 0.5 ? `+${tm.minClearancePx.toFixed(1)}px` : '极限擦弹')
        : tm.defaultIsLethal && tm.defaultHitSec !== null
          ? `${Number(tm.defaultHitSec).toFixed(2)}s`
          : '安全',
      valColor: subAct === 3 ? '#F5B82E' : tm.defaultIsLethal ? '#FF4D4F' : '#94A3B8',
      label: subAct === 3 ? '脱险安全余量' : '致命撞击倒计时',
      sub: subAct === 3
        ? (tm.defaultHitSec !== null ? `已避开 ${Number(tm.defaultHitSec).toFixed(2)}s 必中弹` : '安全穿缝脱险')
        : tm.defaultIsLethal ? '原定轨迹高危预警' : '持续监控反弹线',
      urgency: subAct === 3 ? 0 : tm.defaultIsLethal && tm.defaultHitSec !== null ? clamp(1 - tm.defaultHitSec / tm.horizonSec, 0.25, 0.96) : 0,
    },
    {
      value: String(tm.bulletCount),
      valColor: '#F4F5F7',
      label: '迫近弹幕（枚）',
      sub: `预判未来 ${tm.horizonSec.toFixed(1)}s 轨迹`,
      urgency: 0,
    },
    {
      value: subAct === 1 ? `— / ${tm.totalCands}` : `${tm.safeRevealed} / ${tm.totalCands}`,
      valColor: subAct === 1 ? '#8E95A2' : '#F5B82E',
      label: '生还逃生通道',
      sub: subAct === 1 ? '正在逐向扫描…' : `${tm.fatalRevealed} 条致命 · 已检 ${tm.revealedCount}/${tm.totalCands}`,
      urgency: 0,
    },
  ];

  kpis.forEach((k, i) => {
    const kx = x + pad + i * colW;
    if (i > 0) {
      ctx.strokeStyle = '#262B34';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(kx, cy + 16);
      ctx.lineTo(kx, cy + kpiH - 16);
      ctx.stroke();
    }
    const tx = kx + (i === 0 ? 0 : compact ? 22 : 14);
    const maxW = colW - (i === 0 ? 14 : compact ? 28 : 18);

    ctx.fillStyle = k.valColor;
    ctx.font = `900 ${compact ? 48 : 36}px ${FONT_MONO}`;
    drawFitText(ctx, k.value, tx, cy + (compact ? 42 : 36), maxW, 'left', 'middle');

    ctx.fillStyle = '#E5E7EB';
    ctx.font = `700 ${compact ? 20 : 14.5}px ${FONT_SANS}`;
    drawFitText(ctx, k.label, tx, cy + (compact ? 84 : 72), maxW, 'left', 'middle');

    if (k.urgency > 0) {
      const barY = cy + (compact ? 105 : 92);
      const barW = Math.min(maxW - 8, compact ? 240 : 124);
      fillRoundRect(ctx, tx, barY, barW, compact ? 7 : 6, 3, '#1F242C');
      fillRoundRect(ctx, tx, barY, Math.max(12, barW * k.urgency), compact ? 7 : 6, 3, '#FF4D4F');
    } else {
      ctx.fillStyle = '#8E95A2';
      ctx.font = `600 ${compact ? 16 : 12.5}px ${FONT_SANS}`;
      drawFitText(ctx, k.sub, tx, cy + (compact ? 109 : 95), maxW, 'left', 'middle');
    }
  });
  cy += kpiH;
  drawHairline(cy);

  // ── Band 2: REAL 8-Direction Escape Survival Bar Chart ────────────────────
  const bottomBandH = compact ? 150 : 284;
  const chartH = Math.max(220, y + h - cy - bottomBandH);
  const chartTop = cy;

  // Chart Header + Legend
  const chHeadH = compact ? 42 : 36;
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${compact ? 22 : 17}px ${FONT_SANS}`;
  drawFitText(ctx, '八方向逃生存活推演', x + pad, chartTop + chHeadH / 2 + 2, compact ? 280 : 190, 'left', 'middle');

  const legendItems = [
    { color: '#F5B82E', text: '最优解' },
    { color: '#94A3B8', text: '安全' },
    { color: '#FF4D4F', text: '致命撞击' },
  ];
  let legX = x + w - pad;
  ctx.font = `700 ${compact ? 16 : 12.5}px ${FONT_SANS}`;
  for (let i = legendItems.length - 1; i >= 0; i--) {
    const it = legendItems[i];
    const tw = ctx.measureText(it.text).width;
    ctx.fillStyle = '#CBD5E1';
    drawFitText(ctx, it.text, legX, chartTop + chHeadH / 2 + 2, tw + 4, 'right', 'middle');
    legX -= tw + 14;
    fillRoundRect(ctx, legX, chartTop + chHeadH / 2 - 4, 10, 10, 2, it.color);
    legX -= compact ? 16 : 12;
  }

  // Bar Plot Area
  const rowsTop = chartTop + chHeadH + 4;
  const axisFooterH = compact ? 22 : 20;
  const rowsAvailH = chartH - chHeadH - axisFooterH - 8;
  const barCount = Math.max(1, tm.sortedCands.length || 8);
  const rowPitch = Math.floor(rowsAvailH / barCount);
  const barThick = Math.min(compact ? 24 : 22, Math.max(14, rowPitch - 12));

  const lblW = compact ? 116 : 86;
  const valW = compact ? 186 : 122;
  const trackX = x + pad + lblW + 10;
  const trackW = Math.max(120, innerW - lblW - valW - 22);

  // Subtle vertical time-axis gridlines (0.0s .. horizonSec)
  const ticks = [0, 0.25, 0.5, 0.75, 1.0];
  ctx.strokeStyle = '#1E222A';
  ctx.lineWidth = 1;
  ticks.forEach((frac) => {
    const gx = trackX + trackW * frac;
    ctx.beginPath();
    ctx.moveTo(gx, rowsTop);
    ctx.lineTo(gx, rowsTop + barCount * rowPitch);
    ctx.stroke();
    ctx.fillStyle = '#6B7280';
    ctx.font = `600 ${compact ? 14 : 11.5}px ${FONT_MONO}`;
    drawFitText(ctx, `${(tm.horizonSec * frac).toFixed(1)}s`, gx, rowsTop + barCount * rowPitch + 11, 48, frac === 0 ? 'left' : frac === 1 ? 'right' : 'center', 'middle');
  });

  const candsToDraw = tm.sortedCands.length
    ? tm.sortedCands
    : ['前进直行', '前进左转', '前进右转', '停车让弹', '倒车直退', '倒车左转', '倒车右转', '原地左转'].map((label) => ({ label, lethal: true, hitInSec: 0.2, chosen: false }));

  candsToDraw.forEach((c, idx) => {
    const ry = rowsTop + idx * rowPitch;
    const midY = ry + rowPitch / 2;
    const isRevealed = idx < tm.revealedCount;
    const isChosen = Boolean(c.chosen);
    const isLethal = Boolean(c.lethal);

    // Direction Label
    ctx.fillStyle = !isRevealed ? '#525866' : isChosen ? '#F5B82E' : !isLethal ? '#E5E7EB' : '#B4BAC6';
    ctx.font = `${isChosen ? 800 : 700} ${compact ? 21 : 15.5}px ${FONT_SANS}`;
    drawFitText(ctx, c.label || `方向${idx + 1}`, x + pad, midY, lblW, 'left', 'middle');

    // Flat Bar Track
    fillRoundRect(ctx, trackX, midY - barThick / 2, trackW, barThick, 4, '#191C21');

    if (isRevealed) {
      const survSec = isLethal ? clamp(Number(c.hitInSec || 0.12), 0.05, tm.horizonSec) : tm.horizonSec;
      const frac = clamp(survSec / tm.horizonSec, 0.08, 1.0);
      const fillW = Math.max(12, trackW * frac);
      const barColor = isChosen ? '#F5B82E' : !isLethal ? '#7B8798' : '#FF4D4F';
      fillRoundRect(ctx, trackX, midY - barThick / 2, fillW, barThick, 4, barColor);
      if (isChosen) {
        // Crisp specular top highlight strip on optimal bar
        fillRoundRect(ctx, trackX, midY - barThick / 2, fillW, 3, 2, '#FEF08A');
      }

      // Right Value Readout
      const rightTxt = isChosen
        ? (compact ? '★ 最优 · 存活' : '★ 最优存活')
        : !isLethal
          ? `${tm.horizonSec.toFixed(1)}s 存活`
          : `${Number(c.hitInSec || 0.1).toFixed(2)}s × 致命`;
      ctx.fillStyle = isChosen ? '#F5B82E' : !isLethal ? '#94A3B8' : '#FF4D4F';
      ctx.font = `800 ${compact ? 20 : 14.5}px ${FONT_MONO}`;
      drawFitText(ctx, rightTxt, x + w - pad, midY, valW, 'right', 'middle');
    } else {
      // Scanning state (Act 1 or unrevealed Act 2 bar)
      const scanFrac = subAct === 1 ? clamp((progress * 1.4 - idx * 0.06), 0, 1) : 0.15;
      if (scanFrac > 0) {
        fillRoundRect(ctx, trackX, midY - barThick / 2, Math.max(8, trackW * scanFrac * 0.45), barThick, 4, '#2A303C');
      }
      ctx.fillStyle = '#525866';
      ctx.font = `600 ${compact ? 17 : 13}px ${FONT_MONO}`;
      drawFitText(ctx, '扫描中…', x + w - pad, midY, valW, 'right', 'middle');
    }
  });

  cy += chartH;
  drawHairline(cy);

  // ── Band 3: Bold Decision Verdict + Crisp Flat Virtual Gamepad ────────────
  if (compact) {
    // 9:16 / 3:4: Left = Bold 2-line Verdict (25px bold); Right = Flat Virtual Gamepad
    const gpW = Math.min(320, innerW * 0.33);
    const leftW = innerW - gpW - 22;
    const padV = 14;

    ctx.fillStyle = '#F5B82E';
    ctx.font = `800 18px ${FONT_SANS}`;
    drawFitText(ctx, `AI 决策结论 · ${tm.sourceLabel}`, x + pad, cy + padV + 10, leftW, 'left', 'middle');

    ctx.fillStyle = '#F4F5F7';
    ctx.font = `800 25px ${FONT_SANS}`;
    drawWrappedLines(ctx, tm.verdictLine, x + pad, cy + padV + 48, leftW, 34, 2, 'left');

    // Subtle vertical divider between verdict & gamepad
    ctx.strokeStyle = '#262B34';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad + leftW + 10, cy + 16);
    ctx.lineTo(x + pad + leftW + 10, y + h - 16);
    ctx.stroke();

    drawVirtualGamepad(ctx, x + pad + leftW + 22, cy + 14, gpW, y + h - cy - 28, actorTank, true);
  } else {
    // 16:9: Top = Bold Verdict + Tactic Tags; Bottom = Flat Virtual Gamepad
    const gpH = 128;
    const verdH = y + h - cy - gpH;

    ctx.fillStyle = '#F5B82E';
    ctx.font = `800 15px ${FONT_SANS}`;
    drawFitText(ctx, 'AI 决策结论', x + pad, cy + 20, 140, 'left', 'middle');

    // Compact tactic chips right of eyebrow
    let tx = x + w - pad;
    ctx.font = `700 12.5px ${FONT_SANS}`;
    for (let i = tactics.length - 1; i >= 0; i--) {
      const tw = ctx.measureText(tactics[i]).width + 16;
      if (tx - tw < x + pad + 120) break;
      tx -= tw;
      fillRoundRect(ctx, tx, cy + 9, tw, 22, 4, '#1B1F26');
      ctx.fillStyle = '#9CA3AF';
      drawFitText(ctx, tactics[i], tx + tw / 2, cy + 20, tw - 8, 'center', 'middle');
      tx -= 6;
    }

    ctx.fillStyle = '#F4F5F7';
    ctx.font = `800 20px ${FONT_SANS}`;
    drawWrappedLines(ctx, tm.verdictLine, x + pad, cy + 56, innerW, 29, 3, 'left');

    const gpY = cy + verdH;
    drawHairline(gpY);
    drawVirtualGamepad(ctx, x + pad, gpY + 12, innerW, gpH - 22, actorTank, true);
  }
  ctx.restore();
}

/**
 * Clean Editorial Battle Rail (Light Mode — ZERO hollow nested cards, ZERO 11px JS code!)
 */
function drawRankAndKillRail(ctx, box, replay, frameData, assets, stats, winnerId, focusId, compact = false) {
  const { x, y, w, h } = box;
  const participants = replay.participants || [];
  const aliveCount = participants.filter((p) => !stats.deadIds.has(p.id)).length;
  const pMap = getParticipantIndex(replay);
  const focusP = pMap.get(focusId) || participants[0];
  const dc = extractTankDecisionChain(replay, frameData, focusId, null);

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, '#E5E7EB', 1);

  const pad = compact ? 22 : 16;
  const innerW = w - pad * 2;
  let cy = y + (compact ? 18 : 14);

  const drawHairline = (ly) => {
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // Header
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${compact ? 22 : 17}px ${FONT_SANS}`;
  drawFitText(ctx, '实时战况与击杀排名', x + pad, cy + 12, innerW * 0.65, 'left', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `800 ${compact ? 20 : 15}px ${FONT_MONO}`;
  drawFitText(ctx, `存活 ${aliveCount} / ${participants.length}`, x + w - pad, cy + 12, innerW * 0.35, 'right', 'middle');
  cy += compact ? 34 : 28;
  drawHairline(cy);
  cy += compact ? 10 : 8;

  if (compact) {
    // 9:16 / 3:4: 2×5 Clean Flat Standings + 3-Row Readable Kill Feed + Big Tactical Telemetry Strip (ZERO JS code!)
    const killH = 164;
    const tactH = 176;
    const gridH = Math.max(200, y + h - cy - killH - tactH - 18);
    const cols = 2;
    const rows = Math.ceil(participants.length / cols);
    const colGap = 24;
    const colW = (innerW - colGap) / cols;
    const rowH = Math.floor(gridH / Math.max(1, rows));

    // Vertical center hairline separating 2 columns
    ctx.strokeStyle = '#ECEEF1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad + colW + colGap / 2, cy);
    ctx.lineTo(x + pad + colW + colGap / 2, cy + rows * rowH);
    ctx.stroke();

    participants.forEach((p, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const rx = x + pad + col * (colW + colGap);
      const ry = cy + row * rowH;
      const dead = stats.deadIds.has(p.id);
      const isWin = winnerId && winnerId === p.id;
      const isFocus = focusId && focusId === p.id && !dead;
      const kills = stats.killsById.get(p.id) || 0;

      if (isWin || isFocus) {
        fillRoundRect(ctx, rx - 6, ry + 2, colW + 12, rowH - 4, 6, isWin ? '#FEF3C7' : '#F3F4F6');
      }
      if (row > 0) {
        ctx.strokeStyle = '#F1F3F5';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + colW, ry);
        ctx.stroke();
      }
      fillRoundRect(ctx, rx, ry + 8, 4, rowH - 16, 2, dead ? '#D1D5DB' : p.colorHex || '#3B82F6');

      ctx.save();
      if (dead) ctx.globalAlpha = 0.4;
      drawModelBadgeIcon(ctx, assets, p, rx + 26, ry + rowH / 2, Math.min(28, rowH - 12), false);
      ctx.fillStyle = dead ? '#646669' : '#202123';
      ctx.font = `700 20px ${FONT_SANS}`;
      drawFitText(ctx, p.displayName || p.id, rx + 48, ry + rowH / 2, colW - 110, 'left', 'middle');
      ctx.font = `800 21px ${FONT_MONO}`;
      ctx.fillStyle = dead ? '#9CA3AF' : kills > 0 ? '#111827' : '#646669';
      drawFitText(ctx, dead ? `${kills} ×` : `${kills} 杀`, rx + colW - 4, ry + rowH / 2, 62, 'right', 'middle');
      ctx.restore();
    });

    cy += rows * rowH + 8;
    drawHairline(cy);

    // Band 2: Readable 3-Row Kill & Ricochet Feed (20px bold!)
    const ky = cy + 12;
    ctx.fillStyle = '#202123';
    ctx.font = `800 20px ${FONT_SANS}`;
    drawFitText(ctx, '实时击杀与折射播报', x + pad, ky + 10, innerW, 'left', 'middle');
    const latest = stats.recentKills.slice(-3).reverse();
    if (!latest.length) {
      ctx.fillStyle = '#646669';
      ctx.font = `600 19px ${FONT_SANS}`;
      drawFitText(ctx, '10 台 AI 坦克已就位，迷宫遭遇战全面打响…', x + pad, ky + 66, innerW, 'left', 'middle');
    } else {
      latest.forEach((ev, i) => {
        const ly = ky + 34 + i * 38;
        const kp = pMap.get(ev.killerId);
        const vp = pMap.get(ev.victimId);
        const bounces = Number(ev.bounces || 0);
        fillRoundRect(ctx, x + pad, ly, innerW, 32, 6, bounces >= 2 ? '#FFFBEB' : '#F8F9FA');
        ctx.fillStyle = kp?.colorHex || '#202123';
        ctx.font = `800 19px ${FONT_SANS}`;
        const isSelf = ev.selfKill || ev.killerId === ev.victimId;
        const killMsg = isSelf
          ? `${kp?.displayName || ev.killerId}  反弹误伤自爆`
          : `${kp?.displayName || ev.killerId}  击毁  ${vp?.displayName || ev.victimId}`;
        drawFitText(ctx, killMsg, x + pad + 12, ly + 16.5, innerW - (bounces ? 140 : 24), 'left', 'middle');
        if (bounces >= 1) {
          const bw = 116;
          fillRoundRect(ctx, x + w - pad - bw - 6, ly + 4, bw, 24, 5, bounces >= 3 ? '#F5B82E' : '#FEF08A');
          ctx.fillStyle = '#111315';
          ctx.font = `800 15px ${FONT_SANS}`;
          drawFitText(ctx, `${bounces} 次折射`, x + w - pad - bw / 2 - 6, ly + 16.5, bw - 10, 'center', 'middle');
        }
      });
    }

    cy += killH;
    drawHairline(cy);

    // Band 3: Focused AI Live Tactical Telemetry (22px readable lines, ZERO JS code!)
    const ty = cy + 14;
    drawModelBadgeIcon(ctx, assets, focusP, x + pad + 16, ty + 16, 32, false);
    ctx.fillStyle = '#202123';
    ctx.font = `800 22px ${FONT_SANS}`;
    drawFitText(ctx, `焦点追踪 · ${focusP?.displayName || focusId}`, x + pad + 40, ty + 16, 360, 'left', 'middle');

    let tagX = x + w - pad;
    ctx.font = `700 16px ${FONT_SANS}`;
    for (let i = dc.tactics.length - 1; i >= 0; i--) {
      const tw = ctx.measureText(dc.tactics[i]).width + 20;
      if (tagX - tw < x + pad + 380) break;
      tagX -= tw;
      fillRoundRect(ctx, tagX, ty + 2, tw, 28, 6, '#F1F3F5');
      ctx.fillStyle = '#4E5052';
      drawFitText(ctx, dc.tactics[i], tagX + tw / 2, ty + 16, tw - 10, 'center', 'middle');
      tagX -= 8;
    }

    const cleanSteps = dc.steps.slice(0, 2);
    cleanSteps.forEach((st, idx) => {
      const sy = ty + 52 + idx * 42;
      fillRoundRect(ctx, x + pad, sy + 2, 26, 26, 5, '#191C1D');
      ctx.fillStyle = '#F5B82E';
      ctx.font = `800 15px ${FONT_MONO}`;
      drawFitText(ctx, String(idx + 1), x + pad + 13, sy + 15.5, 22, 'center', 'middle');
      ctx.fillStyle = '#202123';
      ctx.font = `700 21px ${FONT_SANS}`;
      drawFitText(ctx, st, x + pad + 36, sy + 15.5, innerW - 40, 'left', 'middle');
    });
  } else {
    // 16:9: 10 clean flat rows + 3-row Kill Feed + Clean Tactical Readout (ZERO JS code!)
    const killH = 148;
    const tactH = 210;
    const listAvailH = Math.max(300, y + h - cy - killH - tactH - 22);
    const rowH = Math.floor(listAvailH / Math.max(1, participants.length));

    participants.forEach((p, idx) => {
      const dead = stats.deadIds.has(p.id);
      const isWin = winnerId && winnerId === p.id;
      const isFocus = focusId && focusId === p.id && !dead;
      const kills = stats.killsById.get(p.id) || 0;
      const ry = cy + idx * rowH;

      if (isWin || isFocus) {
        fillRoundRect(ctx, x + pad - 6, ry + 2, innerW + 12, rowH - 4, 6, isWin ? '#FEF3C7' : '#F3F4F6');
      }
      if (idx > 0) {
        ctx.strokeStyle = '#F1F3F5';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + pad, ry);
        ctx.lineTo(x + w - pad, ry);
        ctx.stroke();
      }
      fillRoundRect(ctx, x + pad, ry + 7, 4, rowH - 14, 2, dead ? '#D1D5DB' : p.colorHex || '#3B82F6');

      ctx.save();
      if (dead) ctx.globalAlpha = 0.4;
      const iconSz = Math.min(26, rowH - 12);
      drawModelBadgeIcon(ctx, assets, p, x + pad + 24, ry + rowH / 2, iconSz, false);
      ctx.fillStyle = dead ? '#646669' : '#202123';
      ctx.font = `700 16px ${FONT_SANS}`;
      drawFitText(ctx, p.displayName || p.id, x + pad + 44, ry + rowH / 2, innerW - 110, 'left', 'middle');
      ctx.font = `800 16.5px ${FONT_MONO}`;
      ctx.fillStyle = dead ? '#9CA3AF' : '#202123';
      drawFitText(ctx, dead ? `${kills} ×` : `${kills} 杀`, x + w - pad - 4, ry + rowH / 2, 58, 'right', 'middle');
      ctx.restore();
    });

    cy += participants.length * rowH + 8;
    drawHairline(cy);

    const ky = cy + 12;
    ctx.fillStyle = '#202123';
    ctx.font = `800 16px ${FONT_SANS}`;
    drawFitText(ctx, '实时击杀播报', x + pad, ky + 8, innerW, 'left', 'middle');

    const latest = stats.recentKills.slice(-3).reverse();
    latest.forEach((ev, i) => {
      const ly = ky + 28 + i * 34;
      const kp = pMap.get(ev.killerId);
      const vp = pMap.get(ev.victimId);
      const bounces = Number(ev.bounces || 0);
      fillRoundRect(ctx, x + pad, ly, innerW, 28, 5, bounces >= 2 ? '#FFFBEB' : '#F8F9FA');
      ctx.fillStyle = kp?.colorHex || '#202123';
      ctx.font = `700 14.5px ${FONT_SANS}`;
      const isSelf = ev.selfKill || ev.killerId === ev.victimId;
      const killMsg = isSelf
        ? `${kp?.displayName || ev.killerId} 误伤自爆`
        : `${kp?.displayName || ev.killerId} → ${vp?.displayName || ev.victimId}`;
      drawFitText(ctx, killMsg, x + pad + 10, ly + 14.5, innerW - (bounces ? 96 : 20), 'left', 'middle');
      if (bounces >= 1) {
        const bw = 78;
        fillRoundRect(ctx, x + w - pad - bw - 4, ly + 4, bw, 20, 4, bounces >= 3 ? '#F5B82E' : '#FEF08A');
        ctx.fillStyle = '#111315';
        ctx.font = `800 12px ${FONT_SANS}`;
        drawFitText(ctx, `${bounces} 次折射`, x + w - pad - bw / 2 - 4, ly + 14.5, bw - 8, 'center', 'middle');
      }
    });

    cy += killH;
    drawHairline(cy);

    // Focused AI Live Tactical Telemetry (16:9 bottom band — ZERO JS code!)
    const ty = cy + 14;
    drawModelBadgeIcon(ctx, assets, focusP, x + pad + 14, ty + 14, 28, false);
    ctx.fillStyle = '#202123';
    ctx.font = `800 17px ${FONT_SANS}`;
    drawFitText(ctx, `焦点决策 · ${focusP?.displayName || focusId}`, x + pad + 34, ty + 14, innerW - 140, 'left', 'middle');
    ctx.fillStyle = '#646669';
    ctx.font = `600 12.5px ${FONT_SANS}`;
    drawFitText(ctx, dc.sourceLabel, x + w - pad, ty + 14, 110, 'right', 'middle');

    dc.steps.slice(0, 3).forEach((st, idx) => {
      const sy = ty + 44 + idx * 46;
      fillRoundRect(ctx, x + pad, sy, 22, 22, 5, '#191C1D');
      ctx.fillStyle = '#F5B82E';
      ctx.font = `800 12px ${FONT_MONO}`;
      drawFitText(ctx, String(idx + 1), x + pad + 11, sy + 11.5, 18, 'center', 'middle');
      ctx.fillStyle = '#202123';
      ctx.font = `600 15px ${FONT_SANS}`;
      drawWrappedLines(ctx, st, x + pad + 30, sy + 11, innerW - 34, 20, 2, 'left');
    });
  }
  ctx.restore();
}

function drawSeriesTicker(ctx, box, replay, assets, fullDark, useAfterScores) {
  const { x, y, w, h } = box;
  const participants = replay.participants || [];
  const scores = (useAfterScores ? replay.meta?.seriesScoresAfter : replay.meta?.seriesScoresBefore) || {};
  const isCompactBar = w < 1400;
  ctx.save();
  if (isCompactBar) {
    fillRoundRect(ctx, x, y, w, h, 10, fullDark ? '#111315' : '#FFFFFF');
    strokeRoundRect(ctx, x, y, w, h, 10, fullDark ? '#262B34' : '#E5E7EB', 1);
  } else {
    ctx.fillStyle = fullDark ? '#111315' : '#FFFFFF';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = fullDark ? '#262B34' : '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.stroke();
  }

  const labelW = isCompactBar ? 68 : 74;
  ctx.fillStyle = fullDark ? '#8E95A2' : '#4E5052';
  ctx.font = `800 ${isCompactBar ? 18 : 14}px ${FONT_SANS}`;
  drawFitText(ctx, '总比分', x + 16, y + h / 2, labelW, 'left', 'middle');

  const chipAreaX = x + labelW + 14;
  const chipAreaW = w - labelW - 30;
  const perRow = Math.min(participants.length, isCompactBar ? 5 : 10);
  const rows = Math.ceil(participants.length / Math.max(1, perRow));
  const gapX = isCompactBar ? 10 : 8;
  const gapY = 8;
  const chipW = Math.floor((chipAreaW - gapX * (perRow - 1)) / Math.max(1, perRow));
  const chipH = Math.min(isCompactBar ? 48 : 38, Math.floor((h - 18 - gapY * (rows - 1)) / Math.max(1, rows)));
  const startY = y + Math.floor((h - (chipH * rows + gapY * (rows - 1))) / 2);

  participants.forEach((p, i) => {
    const r = Math.floor(i / perRow);
    const c = i % perRow;
    const cx = chipAreaX + c * (chipW + gapX);
    const cy = startY + r * (chipH + gapY);
    const pts = scores[p.id] ?? 0;

    fillRoundRect(ctx, cx, cy, chipW, chipH, 7, fullDark ? '#191C21' : '#F8F9FA');
    const iconSz = Math.min(isCompactBar ? 26 : 22, chipH - 12);
    drawModelBadgeIcon(ctx, assets, p, cx + iconSz / 2 + 8, cy + chipH / 2, iconSz, fullDark);
    ctx.fillStyle = fullDark ? '#F4F5F7' : '#202123';
    ctx.font = `700 ${isCompactBar ? 17 : 13}px ${FONT_SANS}`;
    drawFitText(ctx, p.displayName || p.id, cx + iconSz + 14, cy + chipH / 2, chipW - iconSz - 48, 'left', 'middle');

    const scX = cx + chipW - (isCompactBar ? 18 : 15);
    const scR = isCompactBar ? 13 : 11;
    ctx.beginPath();
    ctx.arc(scX, cy + chipH / 2, scR, 0, Math.PI * 2);
    ctx.fillStyle = p.colorHex || '#3B82F6';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 ${isCompactBar ? 14 : 11.5}px ${FONT_MONO}`;
    drawFitText(ctx, String(pts), scX, cy + chipH / 2 + 0.5, scR * 1.8, 'center', 'middle');
  });
  ctx.restore();
}

function drawLeaderboardScreen(ctx, W, H, replay, assets, progress) {
  ctx.save();
  ctx.fillStyle = '#07090F';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const padX = isPortrait ? 48 : 140;
  const topY = isPortrait ? 180 : 88;
  const contentW = W - padX * 2;
  const placements = replay.summary?.placements || [];
  const pMap = getParticipantIndex(replay);

  ctx.fillStyle = '#FBBF24';
  ctx.font = `800 ${isPortrait ? 38 : 42}px ${FONT_SANS}`;
  drawFitText(ctx, '本局战绩与赛季积分榜', W / 2, topY, contentW, 'center', 'middle');
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 20 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, '10 厂商真实 bot.js 实机真跑 · 下一局谁能掀翻榜首？', W / 2, topY + 46, contentW, 'center', 'middle');

  const tableY = topY + 96;
  const rowH = isPortrait ? 88 : 66;
  const gap = 10;
  const maxRows = Math.min(placements.length, 10);

  for (let i = 0; i < maxRows; i++) {
    const row = placements[i];
    const p = pMap.get(row.id) || { id: row.id, displayName: row.id, colorHex: '#3B82F6' };
    const appear = easeOutCubic(clamp(progress * 1.6 - i * 0.06, 0, 1));
    const ry = tableY + i * (rowH + gap) + (1 - appear) * 18;
    ctx.save();
    ctx.globalAlpha = appear;
    const isTop = row.rank === 1;
    fillRoundRect(ctx, padX, ry, contentW, rowH, 12, isTop ? '#241B0A' : '#111622');
    strokeRoundRect(ctx, padX, ry, contentW, rowH, 12, isTop ? '#F59E0B' : '#1E293B', isTop ? 2.2 : 1.2);

    ctx.fillStyle = isTop ? '#FBBF24' : '#94A3B8';
    ctx.font = `800 22px ${FONT_MONO}`;
    drawFitText(ctx, `#${row.rank}`, padX + 34, ry + rowH / 2, 48, 'center', 'middle');

    drawModelBadgeIcon(ctx, assets, p, padX + 86, ry + rowH / 2, 38, true);

    ctx.fillStyle = '#F8FAFC';
    ctx.font = `800 22px ${FONT_SANS}`;
    drawFitText(ctx, p.fullName || p.displayName || row.id, padX + 120, ry + rowH / 2, contentW * 0.36, 'left', 'middle');

    ctx.fillStyle = '#CBD5E1';
    ctx.font = `700 17px ${FONT_MONO}`;
    const statLine = isPortrait
      ? `击杀 ${row.kills} · 折射 ${row.ricochetKills || 0} · ${Number(row.survivalSec || 0).toFixed(1)}s`
      : `击杀 ${row.kills}   |   折射狙杀 ${row.ricochetKills || 0}   |   最高反弹 ${row.maxBounceKill || 0}   |   存活 ${Number(row.survivalSec || 0).toFixed(1)}s`;
    drawFitText(ctx, statLine, padX + contentW - 24, ry + rowH / 2, contentW * 0.46, 'right', 'middle');
    ctx.restore();
  }
  ctx.restore();
}

function drawTankIntroTitleOverlay(ctx, W, H, replay, seg, assets, progress) {
  const isPortrait = H > W;
  const pop = easeOutBack(clamp(progress * 3.2, 0, 1));
  const fadeIn = easeOutCubic(clamp(progress * 4.5, 0, 1));
  const banner = seg.banner || {};
  const line1 = banner.headlineTop || '10大模型坦克大乱斗：';
  const line2 = banner.headlineAccent || '谁写出了最狠反弹外挂？';
  const sub = banner.caption || '实机60fps代码对决 · 同一局全追踪';
  const eyebrow = banner.eyebrow || 'BOT STUDIO · AI 竞技场 EP.01';
  const participants = (replay.participants || []).slice(0, 10);

  ctx.save();
  // Soft editorial scrim over live X-Ray arena underneath
  ctx.fillStyle = `rgba(5, 8, 15, ${0.72 * fadeIn})`;
  ctx.fillRect(0, 0, W, H);

  // Subtle top/bottom cinematic frame bars for viral hook punch
  const cardW = isPortrait ? W - 64 : Math.min(1340, W - 180);
  const cardH = isPortrait ? 520 : 410;
  const cx = W / 2;
  const cy = isPortrait ? H * 0.44 : H * 0.5;

  ctx.translate(cx, cy);
  const scale = 0.94 + 0.06 * pop;
  ctx.scale(scale, scale);
  ctx.globalAlpha = fadeIn;

  const x = -cardW / 2;
  const y = -cardH / 2;

  // Main obsidian card with warm gold hairline border (zero AI neon-blob clutter)
  fillRoundRect(ctx, x, y, cardW, cardH, 22, 'rgba(10, 14, 24, 0.95)');
  strokeRoundRect(ctx, x, y, cardW, cardH, 22, '#F59E0B', 2.6);
  // Crisp top accent rule
  fillRoundRect(ctx, x + 28, y, cardW - 56, 4, 2, '#FBBF24');

  // Eyebrow badge
  const ebW = isPortrait ? 340 : 360;
  const ebH = 34;
  fillRoundRect(ctx, -ebW / 2, y + 32, ebW, ebH, 17, '#1F170A');
  strokeRoundRect(ctx, -ebW / 2, y + 32, ebW, ebH, 17, '#D97706', 1.4);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 ${isPortrait ? 15 : 16}px ${FONT_MONO}`;
  drawFitText(ctx, eyebrow, 0, y + 32 + ebH / 2 + 0.5, ebW - 24, 'center', 'middle');

  // Main viral title (2 crisp high-contrast lines)
  ctx.fillStyle = '#F8FAFC';
  ctx.font = `900 ${isPortrait ? 52 : 62}px ${FONT_SANS}`;
  drawFitText(ctx, line1, 0, y + (isPortrait ? 136 : 126), cardW - 72, 'center', 'middle');

  ctx.fillStyle = '#FBBF24';
  ctx.font = `900 ${isPortrait ? 56 : 68}px ${FONT_SANS}`;
  drawFitText(ctx, line2, 0, y + (isPortrait ? 214 : 206), cardW - 72, 'center', 'middle');

  // Subtitle pill
  const subW = Math.min(cardW - 80, isPortrait ? 640 : 620);
  const subH = 44;
  const subY = y + (isPortrait ? 286 : 272);
  fillRoundRect(ctx, -subW / 2, subY, subW, subH, 22, '#131B2E');
  strokeRoundRect(ctx, -subW / 2, subY, subW, subH, 22, '#334155', 1.3);
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `700 ${isPortrait ? 22 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, sub, 0, subY + subH / 2 + 0.5, subW - 36, 'center', 'middle');

  // Authentic 10-model logo strip along bottom of card
  if (participants.length > 0) {
    const iconSz = isPortrait ? 38 : 34;
    const gap = isPortrait ? 14 : 18;
    const cols = isPortrait ? 5 : participants.length;
    const rows = Math.ceil(participants.length / cols);
    const stripTop = y + cardH - (rows === 2 ? 124 : 66);
    participants.forEach((p, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const inRow = r === rows - 1 ? participants.length - r * cols : cols;
      const rowW = inRow * iconSz + (inRow - 1) * gap;
      const ix = -rowW / 2 + c * (iconSz + gap) + iconSz / 2;
      const iy = stripTop + r * (iconSz + 14) + iconSz / 2;
      drawModelBadgeIcon(ctx, assets, p, ix, iy, iconSz, true);
    });
  }
  ctx.restore();
}

function drawTankOutroVerdictScreen(ctx, W, H, replay, seg, assets, progress) {
  ctx.save();
  ctx.fillStyle = '#07090F';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const padX = isPortrait ? 44 : 112;
  const contentW = W - padX * 2;
  const topY = isPortrait ? 168 : 74;
  const v = seg.verdict || {};

  const appear0 = easeOutCubic(clamp(progress * 4.5, 0, 1));
  ctx.save();
  ctx.globalAlpha = appear0;
  // Eyebrow
  const ebW = 300;
  fillRoundRect(ctx, W / 2 - ebW / 2, topY - 24, ebW, 30, 15, '#1F170A');
  strokeRoundRect(ctx, W / 2 - ebW / 2, topY - 24, ebW, 30, 15, '#D97706', 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 13px ${FONT_MONO}`;
  drawFitText(ctx, '终局战报 · VERDICT & SUMMARY', W / 2, topY - 9, ebW - 20, 'center', 'middle');

  ctx.fillStyle = '#F8FAFC';
  ctx.font = `900 ${isPortrait ? 40 : 46}px ${FONT_SANS}`;
  drawFitText(ctx, v.title || '本局冠军与 5 图总榜擂主', W / 2, topY + 42, contentW, 'center', 'middle');
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 20 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, v.subtitle || '10 大模型真实 bot.js 实机盲测 · 同一局全追踪结论', W / 2, topY + 86, contentW, 'center', 'middle');
  ctx.restore();

  const matchWinner = v.matchWinner || {
    badge: '🏆 本局吃鸡冠军',
    name: 'Claude Opus 5.5',
    logoKey: 'claude',
    colorHex: '#D97706',
    headline: '24.5 秒决战反杀 GPT-6.3',
    chips: ['本局 2 杀 · 1 折射', '5 局拿下 3/5 吃鸡'],
  };
  const seriesLeader = v.seriesLeader || {
    badge: '👑 5 图总榜暂居擂主',
    name: 'GPT-6.3 Astra',
    logoKey: 'codex',
    colorHex: '#38BDF8',
    headline: 'Elo 1730 · 曾打出 8 次反弹神枪',
    chips: ['100% 前三', '单帧仅 0.33ms'],
  };
  const cards = [
    { ...matchWinner, accent: '#F59E0B', bg: '#1D150A', chipBg: '#2C1E0B', chipFg: '#FDE68A' },
    { ...seriesLeader, accent: '#38BDF8', bg: '#0D1726', chipBg: '#11243B', chipFg: '#BAE6FD' },
  ];

  const cardsTop = topY + (isPortrait ? 132 : 128);
  const gap = isPortrait ? 24 : 28;
  const cardH = isPortrait ? 286 : 334;
  const cardW = isPortrait ? contentW : (contentW - gap) / 2;

  cards.forEach((c, idx) => {
    const ap = easeOutCubic(clamp(progress * 3.2 - idx * 0.14, 0, 1));
    const cx = isPortrait ? padX : padX + idx * (cardW + gap);
    const cy = (isPortrait ? cardsTop + idx * (cardH + gap) : cardsTop) + (1 - ap) * 20;
    ctx.save();
    ctx.globalAlpha = ap;
    fillRoundRect(ctx, cx, cy, cardW, cardH, 18, c.bg);
    strokeRoundRect(ctx, cx, cy, cardW, cardH, 18, c.accent, 2.4);
    fillRoundRect(ctx, cx + 24, cy, cardW - 48, 4, 2, c.accent);

    // Top badge
    const bw = 228;
    fillRoundRect(ctx, cx + 26, cy + 26, bw, 34, 17, c.chipBg);
    strokeRoundRect(ctx, cx + 26, cy + 26, bw, 34, 17, c.accent, 1.3);
    ctx.fillStyle = c.chipFg;
    ctx.font = `800 16px ${FONT_SANS}`;
    drawFitText(ctx, c.badge, cx + 26 + bw / 2, cy + 43, bw - 16, 'center', 'middle');

    // Logo + Model Name
    const rowY = cy + (isPortrait ? 122 : 136);
    drawModelBadgeIcon(ctx, assets, { logoKey: c.logoKey, modelId: c.name, colorHex: c.accent }, cx + 62, rowY, 68, true);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 ${isPortrait ? 36 : 42}px ${FONT_SANS}`;
    drawFitText(ctx, c.name, cx + 114, rowY, cardW - 140, 'left', 'middle');

    // Key Headline
    ctx.fillStyle = c.chipFg;
    ctx.font = `800 ${isPortrait ? 24 : 25}px ${FONT_SANS}`;
    drawFitText(ctx, c.headline, cx + 28, cy + (isPortrait ? 192 : 218), cardW - 56, 'left', 'middle');

    // Stat chips
    let chipX = cx + 28;
    const chipY = cy + cardH - 58;
    for (const ch of c.chips || []) {
      ctx.font = `700 16px ${FONT_SANS}`;
      const cw = Math.min(cardW - 56, ctx.measureText(ch).width + 32);
      if (chipX + cw > cx + cardW - 24) break;
      fillRoundRect(ctx, chipX, chipY, cw, 34, 8, 'rgba(15,23,42,0.75)');
      strokeRoundRect(ctx, chipX, chipY, cw, 34, 8, '#334155', 1.1);
      ctx.fillStyle = '#E2E8F0';
      drawFitText(ctx, ch, chipX + cw / 2, chipY + 17.5, cw - 16, 'center', 'middle');
      chipX += cw + 12;
    }
    ctx.restore();
  });

  // Bottom Full-Width Natural Tech Insight Card
  const insightY = isPortrait ? cardsTop + 2 * (cardH + gap) + 14 : cardsTop + cardH + 34;
  const insightH = isPortrait ? 248 : 206;
  const ap2 = easeOutCubic(clamp(progress * 2.6 - 0.25, 0, 1));
  ctx.save();
  ctx.globalAlpha = ap2;
  fillRoundRect(ctx, padX, insightY, contentW, insightH, 18, '#111626');
  strokeRoundRect(ctx, padX, insightY, contentW, insightH, 18, '#F59E0B', 2.0);

  const tagW = 216;
  fillRoundRect(ctx, padX + 26, insightY + 24, tagW, 32, 8, '#291D0A');
  strokeRoundRect(ctx, padX + 26, insightY + 24, tagW, 32, 8, '#F59E0B', 1.2);
  ctx.fillStyle = '#FBBF24';
  ctx.font = `800 15px ${FONT_SANS}`;
  drawFitText(ctx, '⚡ 一句话技术点题', padX + 26 + tagW / 2, insightY + 40, tagW - 14, 'center', 'middle');

  const insightText = v.insight || 'GPT-6.3 胜在单帧仅 0.33ms 极速避弹+折射，Opus 5.5 靠高攻击性拿下 3/5 局吃鸡';
  ctx.fillStyle = '#F8FAFC';
  ctx.font = `800 ${isPortrait ? 28 : 30}px ${FONT_SANS}`;
  drawWrappedLines(ctx, insightText, padX + 28, insightY + (isPortrait ? 96 : 96), contentW - 56, isPortrait ? 44 : 44, 3, 'left');

  // Footer provenance line
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 16 : 17}px ${FONT_SANS}`;
  drawFitText(
    ctx,
    v.footer || '10 份实机 bot.js 源码与逐帧回放已全部公开 · 零脚本摆拍',
    padX + 28,
    insightY + insightH - 26,
    contentW - 56,
    'left',
    'middle'
  );
  ctx.restore();
  ctx.restore();
}

export function renderTankFrame(ctx, replay, edl, frameIdx, aspect, assets, options = {}) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const seg = tl.segment;
  const frames = replay.frames || [];
  const frameData = interpolateFrame(frames, tl.sourceTick);
  const stats = computeStatsAtTick(replay, tl.sourceTick);
  const pMap = getParticipantIndex(replay);

  if (seg.act === 'leaderboard') {
    drawLeaderboardScreen(ctx, W, H, replay, assets, tl.progress);
    return;
  }
  if (seg.act === 'outro_verdict') {
    drawTankOutroVerdictScreen(ctx, W, H, replay, seg, assets, tl.progress);
    return;
  }

  const skin = options?.skin || edl?.skin || 'clean_light';
  const useBattleCity = skin === 'classic_battle_city';
  const isXrayMode = seg.theme === 'dark_gold';
  const isSniperMode = seg.theme === 'dark_cyan';
  const isRampageMode = seg.theme === 'crimson_rampage' || frameData.rampage;
  const mazeDark = isXrayMode || isSniperMode || useBattleCity;
  const fullDark = isXrayMode;

  const highlight = seg.highlightRef ? (replay.highlights || []).find((h) => h.id === seg.highlightRef) || null : null;
  const focusActorId = pickLiveFocusBotId(replay, frameData, stats, seg.camera?.focusId || highlight?.actorId || null);
  const focusActorTank = focusActorId ? (frameData.tanks || []).find((t) => t.id === focusActorId) : null;

  ctx.save();
  ctx.fillStyle = fullDark ? '#0B0C0E' : '#F8F9FA';
  ctx.fillRect(0, 0, W, H);

  let topBar, arenaBox, railBox, bottomBar;
  const is16x9 = aspect.key === '16x9';
  const is9x16 = aspect.key === '9x16';

  if (is16x9) {
    const topH = 58;
    const botH = 84;
    const pad = 14;
    const midY = topH + 6;
    const midH = H - topH - botH - 12;
    const railW = 488;
    const arenaW = W - railW - pad * 3;
    topBar = { x: 0, y: 0, w: W, h: topH };
    arenaBox = { x: pad, y: midY, w: arenaW, h: midH };
    railBox = { x: pad * 2 + arenaW, y: midY, w: railW, h: midH };
    bottomBar = { x: 0, y: H - botH, w: W, h: botH };
  } else if (is9x16) {
    // 1080x1920 vertical reflow: enlarged 740px arena + 696px F1 telemetry dock + 134px ticker -> clean 110px social safe-zone (ZERO 280px dead void!)
    const safeTop = 112;
    const topH = 88;
    const arenaH = 740;
    const railH = 696;
    const botH = 134;
    const pad = 20;
    topBar = { x: pad, y: safeTop, w: W - pad * 2, h: topH };
    arenaBox = { x: pad, y: safeTop + topH + 12, w: W - pad * 2, h: arenaH };
    railBox = { x: pad, y: arenaBox.y + arenaH + 14, w: W - pad * 2, h: railH };
    bottomBar = { x: pad, y: railBox.y + railH + 14, w: W - pad * 2, h: botH };
  } else {
    const pad = 20;
    const topH = 82;
    const arenaH = 620;
    const railH = 568;
    const botH = 116;
    topBar = { x: pad, y: 16, w: W - pad * 2, h: topH };
    arenaBox = { x: pad, y: topBar.y + topH + 10, w: W - pad * 2, h: arenaH };
    railBox = { x: pad, y: arenaBox.y + arenaH + 10, w: W - pad * 2, h: railH };
    bottomBar = { x: pad, y: railBox.y + railH + 10, w: W - pad * 2, h: botH };
  }

  // 1. Top Header Bar + Persistent Single-Match Continuity Pill
  ctx.save();
  if (is16x9) {
    ctx.fillStyle = fullDark ? '#111315' : '#FFFFFF';
    ctx.fillRect(topBar.x, topBar.y, topBar.w, topBar.h);
    ctx.strokeStyle = fullDark ? '#262B34' : '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, topBar.h);
    ctx.lineTo(W, topBar.h);
    ctx.stroke();
  } else {
    fillRoundRect(ctx, topBar.x, topBar.y, topBar.w, topBar.h, 10, fullDark ? '#111315' : '#FFFFFF');
    strokeRoundRect(ctx, topBar.x, topBar.y, topBar.w, topBar.h, 10, fullDark ? '#262B34' : '#E5E7EB', 1);
  }
  ctx.fillStyle = fullDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${is16x9 ? 23 : 27}px ${FONT_SANS}`;
  const headRowY = is16x9 ? topBar.y + topBar.h / 2 : topBar.y + 26;
  drawFitText(ctx, 'AI 坦克大乱斗', topBar.x + 22, headRowY, 280, 'left', 'middle');

  if (is16x9) {
    drawTankContinuityPill(ctx, topBar.x + topBar.w / 2, topBar.y + topBar.h / 2, 680, 32, seg, frameData, replay, Boolean(edl.fullRealtime));
  } else {
    drawTankContinuityPill(ctx, topBar.x + topBar.w / 2, topBar.y + topBar.h - 22, topBar.w - 32, 30, seg, frameData, replay, Boolean(edl.fullRealtime));
  }

  ctx.font = `800 ${is16x9 ? 23 : 27}px ${FONT_MONO}`;
  ctx.fillStyle = fullDark ? '#F5B82E' : '#202123';
  drawFitText(ctx, formatClock(frameData.t ?? 0), topBar.x + topBar.w - 22, headRowY, 170, 'right', 'middle');
  ctx.restore();

  // 2. Main Maze Arena Viewport
  const arenaW = replay.meta?.arena?.width || 960;
  const arenaH = replay.meta?.arena?.height || 640;
  const cellSize = replay.meta?.arena?.cellSize || 80;

  ctx.save();
  fillRoundRect(ctx, arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h, 10, mazeDark ? '#0D0F12' : '#FFFFFF');
  strokeRoundRect(
    ctx, arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h, 10,
    isXrayMode ? '#F5B82E' : isSniperMode ? '#38BDF8' : isRampageMode ? '#FF4D4F' : '#E5E7EB',
    isRampageMode || mazeDark ? 2.0 : 1.2
  );

  ctx.beginPath();
  ctx.rect(arenaBox.x + 2, arenaBox.y + 2, arenaBox.w - 4, arenaBox.h - 4);
  ctx.clip();

  const fitMargin = 28;
  const baseScale = Math.min((arenaBox.w - fitMargin * 2) / arenaW, (arenaBox.h - fitMargin * 2) / arenaH);
  const zoom = seg.camera?.zoom || 1.0;
  let camX = arenaW / 2;
  let camY = arenaH / 2;

  if (zoom > 1.05) {
    const snipeTrail = seg.camera?.mode === 'track_bullet' ? resolveSnipeTrail(replay, highlight) : [];
    if (snipeTrail.length) {
      const tr = snipeTrail;
      const frac = clamp(
        (tl.sourceTick - (highlight.startTick ?? 0)) / Math.max(1, (highlight.peakTick ?? 1) - (highlight.startTick ?? 0)),
        0, 1
      );
      const idx = Math.min(tr.length - 1, Math.floor(frac * (tr.length - 1)));
      const nextIdx = Math.min(tr.length - 1, idx + 1);
      const localF = frac * (tr.length - 1) - idx;
      camX = lerp(tr[idx][0], tr[nextIdx][0], localF);
      camY = lerp(tr[idx][1], tr[nextIdx][1], localF);
    } else if (focusActorTank) {
      camX = focusActorTank.x;
      camY = focusActorTank.y;
    }
    const visHalfW = arenaBox.w / (2 * baseScale * zoom);
    const visHalfH = arenaBox.h / (2 * baseScale * zoom);
    camX = clamp(camX, Math.min(arenaW / 2, visHalfW), Math.max(arenaW / 2, arenaW - visHalfW));
    camY = clamp(camY, Math.min(arenaH / 2, visHalfH), Math.max(arenaH / 2, arenaH - visHalfH));
  }

  ctx.save();
  ctx.translate(arenaBox.x + arenaBox.w / 2, arenaBox.y + arenaBox.h / 2);
  ctx.scale(baseScale * zoom, baseScale * zoom);
  ctx.translate(-camX, -camY);

  const walls = activeWallsAtTick(replay, tl.sourceTick);
  if (useBattleCity && !isXrayMode && !isSniperMode) {
    drawBattleCityBackdrop(ctx, arenaW, arenaH, cellSize, false);
    if (isRampageMode) {
      strokeRoundRect(ctx, -5, -5, arenaW + 10, arenaH + 10, 4, '#DC2626', 6);
    }
    drawBattleCityWalls(ctx, walls, arenaW, arenaH, frameIdx, false);
  } else {
    ctx.strokeStyle = mazeDark ? 'rgba(148,163,184,0.06)' : '#F1F5F9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 0; gx <= arenaW; gx += cellSize) { ctx.moveTo(gx, 0); ctx.lineTo(gx, arenaH); }
    for (let gy = 0; gy <= arenaH; gy += cellSize) { ctx.moveTo(0, gy); ctx.lineTo(arenaW, gy); }
    ctx.stroke();

    if (isRampageMode && !mazeDark) {
      strokeRoundRect(ctx, -5, -5, arenaW + 10, arenaH + 10, 4, '#DC2626', 6);
      strokeRoundRect(ctx, 2, 2, arenaW - 4, arenaH - 4, 2, '#F59E0B', 2.5);
    }
    drawWallSegments(ctx, walls, isSniperMode ? 'dark_cyan' : isXrayMode ? 'dark_gold' : 'light', frameIdx);
  }
  drawPickups(ctx, frameData.pickups, frameIdx, mazeDark);

  let sniperBounceHits = [];
  if (isSniperMode && highlight) {
    sniperBounceHits = drawSniperOverlay(ctx, replay, highlight, tl.sourceTick, frameIdx);
  }
  if (isXrayMode && highlight && focusActorTank) {
    drawXrayWorldOverlay(ctx, highlight, focusActorTank, frameData, seg.subAct || 2, tl.progress);
  }

  drawBullets(ctx, frameData.bullets, mazeDark, isSniperMode ? highlight?.focusEntityId : null);

  for (const t of frameData.tanks || []) {
    const p = pMap.get(t.id);
    const isFocused = isXrayMode && focusActorId === t.id;
    const isEnemyFocus = isXrayMode && focusActorId !== t.id && t.alive;
    drawTank(ctx, t, p, mazeDark, isFocused, isEnemyFocus, frameIdx);
  }

  ctx.restore(); // exit world camera transform

  // Clamped screen-space bounce badges (#1..#N) below top sniper glass capsule
  if (isSniperMode && sniperBounceHits.length) {
    const scaleTotal = baseScale * zoom;
    const minY = arenaBox.y + 72;
    const maxY = arenaBox.y + arenaBox.h - 34;
    const minX = arenaBox.x + 16;
    const maxX = arenaBox.x + arenaBox.w - 58;
    for (const bh of sniperBounceHits) {
      const sx = arenaBox.x + arenaBox.w / 2 + (bh.pt[0] - camX) * scaleTotal;
      const sy = arenaBox.y + arenaBox.h / 2 + (bh.pt[1] - camY) * scaleTotal;
      if (sx < arenaBox.x - 20 || sx > arenaBox.x + arenaBox.w + 20 || sy < arenaBox.y - 20 || sy > arenaBox.y + arenaBox.h + 20) continue;
      const bx = clamp(sx + 16, minX, maxX);
      const by = clamp(sy - 14, minY, maxY);
      fillRoundRect(ctx, bx, by, 44, 26, 6, 'rgba(7,12,22,0.92)');
      strokeRoundRect(ctx, bx, by, 44, 26, 6, '#38BDF8', 1.4);
      ctx.fillStyle = '#E0F2FE';
      ctx.font = `800 14px ${FONT_MONO}`;
      drawFitText(ctx, `#${bh.idx}`, bx + 22, by + 13.5, 36, 'center', 'middle');
    }
  }

  // Screen-space HUD badges inside arenaBox
  if (isXrayMode) {
    const legW = Math.min(arenaBox.w - 40, 560);
    const legH = 34;
    const legX = arenaBox.x + (arenaBox.w - legW) / 2;
    const legY = arenaBox.y + 16;
    fillRoundRect(ctx, legX, legY, legW, legH, 17, 'rgba(9,13,22,0.92)');
    strokeRoundRect(ctx, legX, legY, legW, legH, 17, '#92400E', 1.4);
    ctx.font = `700 13px ${FONT_SANS}`;
    const items = [
      { color: '#94A3B8', text: '— 灰线: 子弹弹道' },
      { color: '#EF4444', text: '× 红叉: 致命路线' },
      { color: '#F8FAFC', text: '— 白线: 安全备选' },
      { color: '#FBBF24', text: '— 金线: 最优解' },
    ];
    const step = legW / items.length;
    items.forEach((it, idx) => {
      ctx.fillStyle = it.color;
      drawFitText(ctx, it.text, legX + step * idx + step / 2, legY + legH / 2, step - 10, 'center', 'middle');
    });
  } else if (isSniperMode && seg.banner?.badge) {
    const pillW = Math.min(arenaBox.w - 40, 500);
    const pillH = 38;
    const pillX = arenaBox.x + (arenaBox.w - pillW) / 2;
    const pillY = arenaBox.y + 18;
    fillRoundRect(ctx, pillX, pillY, pillW, pillH, 19, 'rgba(8,22,40,0.92)');
    strokeRoundRect(ctx, pillX, pillY, pillW, pillH, 19, '#38BDF8', 1.8);
    ctx.fillStyle = '#E0F2FE';
    ctx.font = `800 16px ${FONT_SANS}`;
    drawFitText(ctx, `🎯  ${seg.banner.badge}`, pillX + pillW / 2, pillY + pillH / 2, pillW - 28, 'center', 'middle');
  } else if (isRampageMode && seg.act !== 'rampage_splash' && seg.act !== 'winner') {
    const pillW = Math.min(arenaBox.w - 40, 340);
    const pillH = 34;
    const pillX = arenaBox.x + (arenaBox.w - pillW) / 2;
    const pillY = arenaBox.y + 18;
    fillRoundRect(ctx, pillX, pillY, pillW, pillH, 17, '#7F1D1D');
    strokeRoundRect(ctx, pillX, pillY, pillW, pillH, 17, '#F59E0B', 1.6);
    ctx.fillStyle = '#FEF3C7';
    ctx.font = `800 15px ${FONT_SANS}`;
    drawFitText(ctx, '⚔  决战狂暴 · 无限连发 · 自动崩墙', pillX + pillW / 2, pillY + pillH / 2, pillW - 24, 'center', 'middle');
  }

  // Subtle corner "同局战术视角（非切换游戏）" watermark during dark sniper / X-Ray slow-mo (16:9 only; 9:16 shows full continuity pill in topBar Row 2)
  if (mazeDark && is16x9 && seg.act !== 'hook' && seg.act !== 'intro_title') {
    const tag = isSniperMode ? '同局折射慢放 · 非切换游戏' : '同局通透视角 · 非切换游戏';
    const tw = 190;
    fillRoundRect(ctx, arenaBox.x + 14, arenaBox.y + 16, tw, 26, 6, 'rgba(7,12,22,0.84)');
    strokeRoundRect(ctx, arenaBox.x + 14, arenaBox.y + 16, tw, 26, 6, isSniperMode ? '#0284C7' : '#92400E', 1);
    ctx.fillStyle = isSniperMode ? '#7DD3FC' : '#FDE68A';
    ctx.font = `700 11.5px ${FONT_SANS}`;
    drawFitText(ctx, tag, arenaBox.x + 14 + tw / 2, arenaBox.y + 29, tw - 12, 'center', 'middle');
  }

  if (seg.act === 'rampage_splash' && seg.banner) {
    const pop = easeOutBack(Math.min(1, tl.progress * 2.5));
    ctx.save();
    ctx.fillStyle = 'rgba(7,9,15,0.68)';
    ctx.fillRect(arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h);
    const cardW = Math.min(arenaBox.w - 60, 620) * (0.85 + 0.15 * pop);
    const cardH = 190 * (0.85 + 0.15 * pop);
    const cx = arenaBox.x + (arenaBox.w - cardW) / 2;
    const cy = arenaBox.y + (arenaBox.h - cardH) / 2;
    fillRoundRect(ctx, cx, cy, cardW, cardH, 16, '#140B0E');
    strokeRoundRect(ctx, cx, cy, cardW, cardH, 16, '#F59E0B', 3);
    ctx.fillStyle = '#FBBF24';
    ctx.font = `900 22px ${FONT_SANS}`;
    drawFitText(ctx, `⚔  ${seg.banner.badge}`, cx + cardW / 2, cy + 44, cardW - 40, 'center', 'middle');
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 34px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.caption, cx + cardW / 2, cy + 102, cardW - 40, 'center', 'middle');
    ctx.fillStyle = '#FCA5A5';
    ctx.font = `700 17px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.verdict, cx + cardW / 2, cy + 152, cardW - 40, 'center', 'middle');
    ctx.restore();
  }

  if (seg.act === 'hook' && seg.banner) {
    const cardW = Math.min(arenaBox.w - 60, 680);
    const cardH = 136;
    const cx = arenaBox.x + (arenaBox.w - cardW) / 2;
    const cy = arenaBox.y + (arenaBox.h - cardH) / 2;
    fillRoundRect(ctx, cx, cy, cardW, cardH, 16, 'rgba(7,9,15,0.88)');
    strokeRoundRect(ctx, cx, cy, cardW, cardH, 16, '#F59E0B', 2.4);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 40px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.badge, cx + cardW / 2, cy + 50, cardW - 40, 'center', 'middle');
    ctx.fillStyle = '#FBBF24';
    ctx.font = `800 21px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.caption, cx + cardW / 2, cy + 98, cardW - 40, 'center', 'middle');
  }

  if ((isXrayMode && seg.act !== 'hook' && seg.act !== 'intro_title' && seg.banner?.caption) || seg.act === 'winner' || (isSniperMode && seg.banner?.verdict)) {
    let text = seg.act === 'winner' ? seg.banner?.badge : seg.banner?.caption || seg.banner?.verdict;
    if (isXrayMode && highlight && (seg.subAct || 2) === 2) {
      const liveTm = buildUnifiedTankXrayTelemetry(highlight, frameData, 2, tl.progress);
      text = liveTm.revealedCount >= liveTm.totalCands
        ? `第 2 幕 · 全向推演完成 (${liveTm.fatalRevealed}/${liveTm.totalCands} 条致命 · 锁定「${liveTm.chosenCand.label}」)`
        : `第 2 幕 · 逐向逃生推演 (${liveTm.revealedCount}/${liveTm.totalCands} · ${liveTm.fatalRevealed} 条致命)`;
    }
    if (text) {
      const capW = Math.min(arenaBox.w - 40, Math.max(320, text.length * 18 + 64));
      const capH = 40;
      const capX = arenaBox.x + (arenaBox.w - capW) / 2;
      const capY = arenaBox.y + arenaBox.h - capH - 18;
      fillRoundRect(ctx, capX, capY, capW, capH, 20, 'rgba(9,13,22,0.94)');
      strokeRoundRect(ctx, capX, capY, capW, capH, 20, isXrayMode ? '#F59E0B' : isSniperMode ? '#38BDF8' : '#0F172A', 1.6);
      ctx.fillStyle = isXrayMode ? '#FEF3C7' : '#FFFFFF';
      ctx.font = `800 16px ${FONT_SANS}`;
      drawFitText(ctx, text, capX + capW / 2, capY + capH / 2, capW - 28, 'center', 'middle');
    }
  }
  ctx.restore();

  // 3. Dynamic Right Rail (Rank+Kill+DecisionChain OR X-Ray Telemetry+DecisionChain+Gamepad)
  if (isXrayMode) {
    drawXrayTelemetryPanel(
      ctx, railBox, replay, highlight, frameData, focusActorTank,
      pMap.get(focusActorId), assets, seg.subAct || 2, tl.progress, !is16x9
    );
  } else {
    drawRankAndKillRail(
      ctx, railBox, replay, frameData, assets, stats,
      seg.act === 'winner' ? replay.summary?.winnerId : null, focusActorId, !is16x9
    );
  }

  // 4. Bottom Series Ticker
  drawSeriesTicker(ctx, bottomBar, replay, assets, fullDark, seg.act === 'winner');

  // 5. Optional Viral Opening Title Card overlay (draws crisply over live X-Ray frame!)
  if (seg.act === 'intro_title') {
    drawTankIntroTitleOverlay(ctx, W, H, replay, seg, assets, tl.progress);
  }
  ctx.restore();
}
