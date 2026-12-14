/**
 * Dedicated 10-Model 1v1 King-of-the-Hill Gauntlet Broadcast Canvas Renderer (`gauntlet-koth-canvas.mjs`)
 * 「10大模型 1v1 车轮擂台赛：白方守擂 vs 黑方攻擂」 — F1 / Bloomberg Data-Viz Standard
 *
 * UI/Color redline compliance (ui-web.md §1–§3):
 * - Pure light studio (#F8F9FA / #FFFFFF) live bouts so White Defending King Logo Tank
 *   and Matte-Black Challenger Logo Tank pop with instant visual clarity.
 * - Pure flat carbon (#0B0C0E / #111315) dark Kill-Cam highlights, Crown-Change splashes, & Finale.
 * - Strict 1px hairline dividers (#E5E7EB / #262B34), ZERO hollow boxes, ZERO dark green.
 * - Deterministic pure function of (replay, edl, frameIdx, aspect, assets).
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
  resolveTimelineFrame,
  drawModelBadgeIcon,
  drawLogoTank,
  drawTeamBullets,
  drawBattleCityBackdrop,
  drawBattleCityWalls,
} from './shared-utils.mjs';

const KING_CYAN = '#06B6D4';
const GOLD_ACCENT = '#F5B82E';
const UV_VIOLET = '#A855F7';    // Ultraviolet Magenta signature Kill-Cam laser!
const UV_MAGENTA = '#EC4899';   // Hot Magenta secondary accent!
const CROWN_SCARLET = '#F43F5E'; // Pearl-White & Scarlet Crown-Change upset!
const CHALLENGER_CRIMSON = '#DC2626';

function getRosterMap(replay) {
  const list = Array.isArray(replay?.roster) && replay.roster.length
    ? replay.roster
    : Array.isArray(replay?.participants)
      ? replay.participants
      : [];
  const byId = new Map();
  const norm = list.map((m, i) => {
    const isGpt = /gpt|openai/i.test(String(m.id || m.modelId || m.displayName || ''));
    const o = {
      ...m,
      logoKey: isGpt ? 'openai' : m.logoKey,
      seedIndex: i,
      short: m.shortName || m.displayName || m.id,
      full: m.fullName || m.displayName || m.id,
    };
    byId.set(o.id, o);
    return o;
  });
  return { roster: norm, byId };
}

function binarySearchFrames(frames, targetTick) {
  if (!frames || !frames.length) return { a: null, b: null, alpha: 0 };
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

function interpolateBoutFrame(frames, targetTick) {
  const { a, b, alpha } = binarySearchFrames(frames, targetTick);
  if (!a) return { tick: 0, t: 0, rampage: false, tanks: [], bullets: [], pickups: [] };
  if (a === b || alpha <= 0.001) return a;
  if (alpha >= 0.999) return b;

  const bTanks = new Map((b.tanks || []).map((t) => [t.id, t]));
  const tanks = (a.tanks || []).map((ta) => {
    const tb = bTanks.get(ta.id);
    if (!tb || !ta.alive || !tb.alive) return ta;
    return { ...ta, x: lerp(ta.x, tb.x, alpha), y: lerp(ta.y, tb.y, alpha), a: lerpAngle(ta.a ?? 0, tb.a ?? 0, alpha) };
  });

  const bBullets = new Map((b.bullets || []).map((bu) => [bu.id, bu]));
  const bullets = (a.bullets || []).map((ba) => {
    const bb = bBullets.get(ba.id);
    if (!bb) return ba;
    if ((bb.b ?? 0) !== (ba.b ?? 0)) return alpha < 0.5 ? ba : bb;
    return { ...ba, x: lerp(ba.x, bb.x, alpha), y: lerp(ba.y, bb.y, alpha) };
  });

  return {
    ...a,
    tick: targetTick,
    t: lerp(a.t ?? 0, b.t ?? 0, alpha),
    rampage: Boolean(a.rampage || b.rampage),
    tanks,
    bullets,
    pickups: a.pickups || [],
  };
}

function activeWallsAtTick(bout, tick) {
  const schedule = new Map();
  for (const c of bout?.maze?.collapseSchedule || []) schedule.set(c.wallId, c);
  const walls = [];
  for (const w of bout?.maze?.walls || []) {
    const c = schedule.get(w.id);
    if (c && tick >= c.collapseTick) continue;
    const warning = Boolean(c && tick >= c.warnTick && tick < c.collapseTick);
    walls.push({ ...w, warning });
  }
  return walls;
}

function extractFighterStats(bout, frameData, fighterId) {
  const src = frameData?.liveStats?.[fighterId] || frameData?.statsById?.[fighterId] || {};
  const fb = bout?.roundStats?.[fighterId] || bout?.boutStats?.[fighterId] || {};
  const tankObj = (frameData?.tanks || []).find((t) => t.id === fighterId);
  return {
    shotsFired: Number(src.shotsFired ?? fb.shotsFired ?? 0),
    ricochetShots: Number(src.ricochetShots ?? fb.ricochetShots ?? 0),
    nearMissDodges: Number(src.nearMissDodges ?? fb.nearMissDodges ?? 0),
    avgCpuMs: Number(src.avgCpuMs ?? fb.avgCpuMs ?? 0),
    tacticalState:
      src.tacticalState ||
      (tankObj && !tankObj.alive ? '已被击毁' : frameData?.rampage ? '死斗压制' : '迷宫博弈'),
  };
}

function drawWallSegments(ctx, walls, isDark, frameIdx) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pulse = 0.5 + 0.5 * Math.sin(frameIdx * 0.25);

  if (isDark) {
    // Ultraviolet-Magenta geometric maze neon during KOTH Kill-Cam!
    ctx.strokeStyle = UV_VIOLET;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 17;
    ctx.beginPath();
    for (const w of walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    ctx.stroke();

    ctx.globalAlpha = 0.74;
    ctx.lineWidth = 9;
    ctx.stroke();

    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = '#F5D0FE';
    ctx.lineWidth = 3.2;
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
      ctx.strokeStyle = pulse > 0.45 ? '#FF4D4F' : GOLD_ACCENT;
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

function drawPickups(ctx, pickups, frameIdx, isDark) {
  const bob = Math.sin(frameIdx * 0.14) * 2;
  for (const p of pickups || []) {
    ctx.save();
    ctx.translate(p.x, p.y + bob);
    const isRapid = p.k === 'rapid_fire' || p.kind === 'rapid_fire';
    fillRoundRect(ctx, -11, -11, 22, 22, 6, isRapid ? (isDark ? '#451A03' : '#FEF3C7') : isDark ? '#450A0A' : '#FEE2E2');
    strokeRoundRect(ctx, -11, -11, 22, 22, 6, isRapid ? GOLD_ACCENT : '#FF4D4F', 2);
    ctx.fillStyle = isRapid ? '#D97706' : '#DC2626';
    ctx.font = `800 14px ${FONT_SANS}`;
    drawFitText(ctx, isRapid ? '∞' : '◎', 0, 0.5, 18, 'center', 'middle');
    ctx.restore();
  }
}

function drawKillCamOverlay(ctx, killCam, currentTick, frameIdx, isImpact) {
  if (!killCam) return [];
  const introTick = killCam.introspectTick ?? ((killCam.killTick ?? 0) - 8);
  const reveal = isImpact ? 1 : clamp((currentTick - (introTick - 24)) / 24, 0, 1);
  if (reveal > 0.02) {
    ctx.save();
    for (const pb of killCam.predictedBullets || []) {
      const pts = pb.points || [];
      if (pts.length < 2) continue;
      ctx.strokeStyle = 'rgba(255, 77, 79, 0.24)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const bar of killCam.victimEscapeBars || []) {
      const pts = bar.points || [];
      if (pts.length < 2) continue;
      ctx.globalAlpha = reveal * (bar.lethal ? 0.65 : 0.9);
      ctx.strokeStyle = bar.lethal ? '#FF4D4F' : '#38BDF8';
      ctx.lineWidth = bar.lethal ? 2.0 : 2.8;
      ctx.beginPath();
      pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
    }
    ctx.restore();
  }

  const trail = killCam.ricochetTrail || [];
  if (trail.length < 2) return [];
  const startT = killCam.rewindStartTick ?? killCam.startTick ?? 0;
  const peakT = killCam.killTick ?? killCam.peakTick ?? startT + 1;
  const frac = isImpact ? 1 : clamp((currentTick - startT) / Math.max(1, peakT - startT), 0.1, 1);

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
  // Ultraviolet Magenta (#A855F7 -> #EC4899 -> #FDF4FF) signature KOTH geometric snipe laser!
  ctx.strokeStyle = 'rgba(168, 85, 247, 0.38)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  drawn.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
  ctx.strokeStyle = UV_MAGENTA;
  ctx.lineWidth = 5.4;
  ctx.stroke();
  ctx.strokeStyle = '#FDF4FF';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  for (const bh of bounceHits) {
    const [bx, by] = bh.pt;
    ctx.beginPath();
    ctx.arc(bx, by, 11 + ((frameIdx * 0.4 + bh.idx * 5) % 9), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(236, 72, 153, 0.88)';
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  const head = drawn[drawn.length - 1];
  ctx.beginPath();
  ctx.arc(head[0], head[1], 13 + Math.sin(frameIdx * 0.3) * 2.5, 0, Math.PI * 2);
  ctx.strokeStyle = UV_MAGENTA;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(head[0], head[1], 4.8, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
  return bounceHits;
}

/**
 * Top 10-Model Gauntlet Queue Strip + Live White King vs Black Challenger Matchup Bar
 */
function drawGauntletTopBar(ctx, box, replay, bout, boutIdx, completedBouts, king, challenger, streakBefore, clockSec, seg, roster, byId, assets, isDark, isPortrait) {
  const { x, y, w, h } = box;
  const isKillCam = seg.act === 'kill_cam' || seg.act === 'kill_cam_impact';
  const totalBouts = (replay?.bouts || []).length || 9;

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, isPortrait ? 10 : 0, isDark ? '#111315' : '#FFFFFF');
  if (isPortrait) {
    strokeRoundRect(ctx, x, y, w, h, 10, isDark ? '#262B34' : '#E5E7EB', 1);
  } else {
    ctx.strokeStyle = isDark ? '#262B34' : '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + w, y + h);
    ctx.stroke();
  }

  const pad = isPortrait ? 18 : 22;
  const row1Y = isPortrait ? y + 34 : y + 29;
  const iconSz = isPortrait ? 36 : 36;

  // Left: White Defending King + Live Win Streak Pill
  drawModelBadgeIcon(ctx, assets, { ...king, colorHex: GOLD_ACCENT }, x + pad + iconSz / 2, row1Y, iconSz, isDark);
  const leftTextX = x + pad + iconSz + 12;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#111315';
  ctx.font = `900 ${isPortrait ? 20 : 20}px ${FONT_SANS}`;
  drawFitText(ctx, `👑 ${king.short}`, leftTextX, row1Y - 9, isPortrait ? 190 : 220, 'left', 'middle');

  const streakLabel = streakBefore > 0 ? `白方擂主 · ${streakBefore} 连胜守擂` : '白方首任擂主';
  ctx.fillStyle = isDark ? '#FDE68A' : '#B45309';
  ctx.font = `800 ${isPortrait ? 14 : 12.5}px ${FONT_SANS}`;
  drawFitText(ctx, streakLabel, leftTextX, row1Y + 11, isPortrait ? 210 : 230, 'left', 'middle');

  // Right: Black Challenger
  const rightX = x + w - pad;
  drawModelBadgeIcon(ctx, assets, { ...challenger, colorHex: '#18181B' }, rightX - iconSz / 2, row1Y, iconSz, isDark);
  const rightTextX = rightX - iconSz - 12;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#111315';
  ctx.font = `900 ${isPortrait ? 20 : 20}px ${FONT_SANS}`;
  drawFitText(ctx, `⚔ ${challenger.short}`, rightTextX, row1Y - 9, isPortrait ? 190 : 220, 'right', 'middle');
  ctx.fillStyle = '#DC2626';
  ctx.font = `800 ${isPortrait ? 14 : 12.5}px ${FONT_SANS}`;
  drawFitText(ctx, `黑方挑战者 · 第 ${boutIdx + 1}/${totalBouts} 场`, rightTextX, row1Y + 11, isPortrait ? 210 : 230, 'right', 'middle');

  // Center Status Pill
  const cx = x + w / 2;
  const pillY = isPortrait ? y + 78 : y + 25;
  const pillText = isKillCam
    ? `↺ 擂台绝杀慢放 · 第 ${boutIdx + 1} 场 · 0.28×`
    : `● 车轮擂台赛 第 ${boutIdx + 1}/${totalBouts} 场 · ${formatClock(clockSec)}`;
  ctx.font = `800 ${isPortrait ? 16 : 14.5}px ${FONT_SANS}`;
  const pillW = Math.min(isPortrait ? w - 40 : 480, Math.max(300, ctx.measureText(pillText).width + 32));
  const pillH = isPortrait ? 27 : 26;
  fillRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isKillCam ? '#221130' : isDark ? '#191C21' : '#F1F3F5');
  strokeRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isKillCam ? UV_VIOLET : isDark ? '#262B34' : '#D1D5DB', 1.4);
  ctx.fillStyle = isKillCam ? '#F5D0FE' : isDark ? '#F4F5F7' : '#202123';
  drawFitText(ctx, pillText, cx, pillY + 0.5, pillW - 18, 'center', 'middle');

  // 10-Model Visual Gauntlet Queue Strip along the bottom of Top Bar!
  const qY = isPortrait ? y + h - 22 : y + h - 21;
  const elimIds = new Set();
  for (let i = 0; i < completedBouts && i < (replay?.bouts || []).length; i++) {
    const b = replay.bouts[i];
    if (b.loserId) elimIds.add(b.loserId);
  }
  const qSz = isPortrait ? 28 : 26;
  const qGap = isPortrait ? 14 : 16;
  const count = Math.min(10, roster.length);
  const stripW = count * qSz + (count - 1) * qGap;
  for (let i = 0; i < count; i++) {
    const m = roster[i];
    const qx = cx - stripW / 2 + i * (qSz + qGap) + qSz / 2;
    const isCurKing = m.id === king.id;
    const isCurChal = m.id === challenger.id;
    const isElim = elimIds.has(m.id) && !isCurKing && !isCurChal;

    ctx.save();
    if (isElim) ctx.globalAlpha = 0.28;
    const ring = isCurKing ? GOLD_ACCENT : isCurChal ? '#FF4D4F' : isDark ? '#334155' : '#CBD5E1';
    drawModelBadgeIcon(ctx, assets, { ...m, colorHex: ring }, qx, qY, isCurKing || isCurChal ? qSz + 4 : qSz, isDark);
    ctx.restore();

    if (isElim) {
      ctx.strokeStyle = '#FF4D4F';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(qx - 8, qY - 8);
      ctx.lineTo(qx + 8, qY + 8);
      ctx.moveTo(qx + 8, qY - 8);
      ctx.lineTo(qx - 8, qY + 8);
      ctx.stroke();
    } else if (isCurKing) {
      // Tiny gold dot beneath active White King
      ctx.beginPath();
      ctx.arc(qx, qY + qSz / 2 + 5, 3, 0, Math.PI * 2);
      ctx.fillStyle = GOLD_ACCENT;
      ctx.fill();
    } else if (isCurChal) {
      ctx.beginPath();
      ctx.arc(qx, qY + qSz / 2 + 5, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#FF4D4F';
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Live Gauntlet Telemetry + 9-Bout Crown Ladder Log (Light Battle Mode)
 */
function drawGauntletLivePanel(ctx, box, replay, bout, boutIdx, completedBouts, frameData, king, challenger, byId, assets, isPortrait) {
  const { x, y, w, h } = box;
  const stK = extractFighterStats(bout, frameData, king.id);
  const stC = extractFighterStats(bout, frameData, challenger.id);
  const tK = (frameData.tanks || []).find((t) => t.id === king.id);
  const tC = (frameData.tanks || []).find((t) => t.id === challenger.id);
  const distPx = Number.isFinite(frameData.fighterDistPx)
    ? Math.round(frameData.fighterDistPx)
    : tK && tC
      ? Math.round(Math.hypot(tK.x - tC.x, tK.y - tC.y))
      : 0;
  const bulletsNow = (frameData.bullets || []).length;
  const rampageAt = Number(replay?.meta?.rampageDelaySec ?? 20);
  const curT = Number(frameData.t || 0);

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, '#E5E7EB', 1);

  const pad = isPortrait ? 20 : 18;
  const innerW = w - pad * 2;
  let cy = y + 12;

  const drawHairline = (ly) => {
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // ── Band 1: Current Bout Dual Tactical State ─────────────────────────────
  const band1H = isPortrait ? 124 : 134;
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 19 : 15.5}px ${FONT_SANS}`;
  drawFitText(ctx, `第 ${boutIdx + 1} 场攻守态势`, x + pad, cy + 10, innerW * 0.5, 'left', 'middle');
  const sdText = frameData.rampage
    ? '⚡ 死斗崩墙已启动'
    : `距 ${rampageAt}s 崩墙 ${Math.max(0, rampageAt - curT).toFixed(1)}s`;
  ctx.fillStyle = frameData.rampage ? '#DC2626' : '#646669';
  ctx.font = `800 ${isPortrait ? 16 : 13}px ${FONT_MONO}`;
  drawFitText(ctx, sdText, x + w - pad, cy + 10, innerW * 0.5, 'right', 'middle');

  const rY = cy + 32;
  const colW = innerW / 3;
  // White King
  fillRoundRect(ctx, x + pad, rY, 5, isPortrait ? 78 : 84, 2.5, GOLD_ACCENT);
  ctx.fillStyle = '#B45309';
  ctx.font = `800 ${isPortrait ? 15.5 : 13}px ${FONT_SANS}`;
  drawFitText(ctx, `👑 ${king.short}`, x + pad + 13, rY + 12, colW - 18, 'left', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 24 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, stK.tacticalState, x + pad + 13, rY + 42, colW - 16, 'left', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `600 ${isPortrait ? 14 : 12}px ${FONT_MONO}`;
  drawFitText(ctx, `算力 ${stK.avgCpuMs.toFixed(2)}ms`, x + pad + 13, rY + 70, colW - 16, 'left', 'middle');

  // Center Distance
  const midX = x + pad + colW;
  ctx.strokeStyle = '#ECEEF1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(midX, rY + 6);
  ctx.lineTo(midX, rY + 76);
  ctx.moveTo(midX + colW, rY + 6);
  ctx.lineTo(midX + colW, rY + 76);
  ctx.stroke();
  ctx.fillStyle = '#646669';
  ctx.font = `700 ${isPortrait ? 14 : 12}px ${FONT_SANS}`;
  drawFitText(ctx, '间距 · 弹幕', midX + colW / 2, rY + 12, colW - 10, 'center', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 29 : 24}px ${FONT_MONO}`;
  drawFitText(ctx, `${distPx}px`, midX + colW / 2, rY + 42, colW - 10, 'center', 'middle');
  ctx.fillStyle = bulletsNow >= 8 ? '#DC2626' : '#4E5052';
  ctx.font = `800 ${isPortrait ? 15 : 12.5}px ${FONT_MONO}`;
  drawFitText(ctx, `在场 ${bulletsNow} 枚`, midX + colW / 2, rY + 70, colW - 10, 'center', 'middle');

  // Black Challenger
  fillRoundRect(ctx, x + w - pad - 5, rY, 5, isPortrait ? 78 : 84, 2.5, '#18181B');
  ctx.fillStyle = '#DC2626';
  ctx.font = `800 ${isPortrait ? 15.5 : 13}px ${FONT_SANS}`;
  drawFitText(ctx, `⚔ ${challenger.short}`, x + w - pad - 13, rY + 12, colW - 18, 'right', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 24 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, stC.tacticalState, x + w - pad - 13, rY + 42, colW - 16, 'right', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `600 ${isPortrait ? 14 : 12}px ${FONT_MONO}`;
  drawFitText(ctx, `算力 ${stC.avgCpuMs.toFixed(2)}ms`, x + w - pad - 13, rY + 70, colW - 16, 'right', 'middle');

  cy += band1H;
  drawHairline(cy);
  cy += 12;

  // ── Band 2: Compact Live Bout Dual-Sided H2H Bars ────────────────────────
  const band2H = isPortrait ? 176 : 190;
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 19 : 15}px ${FONT_SANS}`;
  drawFitText(ctx, '本场数据对抗', x + pad, cy + 8, innerW * 0.45, 'left', 'middle');
  ctx.font = `800 ${isPortrait ? 15 : 12.5}px ${FONT_SANS}`;
  ctx.fillStyle = '#B45309';
  drawFitText(ctx, `◀ 白方 ${king.short}`, x + w - pad - (isPortrait ? 168 : 132), cy + 8, 150, 'right', 'middle');
  ctx.fillStyle = '#18181B';
  drawFitText(ctx, `黑方 ${challenger.short} ▶`, x + w - pad, cy + 8, 150, 'right', 'middle');

  const metrics = [
    { label: '开火弹幕', a: stK.shotsFired, b: stC.shotsFired, fmt: (v) => String(Math.round(v)), minMax: 8 },
    { label: '反弹狙击', a: stK.ricochetShots, b: stC.ricochetShots, fmt: (v) => String(Math.round(v)), minMax: 5 },
    { label: '绝境闪避', a: stK.nearMissDodges, b: stC.nearMissDodges, fmt: (v) => String(Math.round(v)), minMax: 4 },
  ];
  const mTop = cy + 28;
  const mPitch = Math.floor((band2H - 34) / metrics.length);
  const cAxis = x + pad + innerW / 2;
  const vW = isPortrait ? 66 : 52;
  const lW = isPortrait ? 116 : 88;
  const halfT = Math.max(60, (innerW - vW * 2 - lW - 22) / 2);
  const bH = isPortrait ? 18 : 15;

  metrics.forEach((m, idx) => {
    const midY = mTop + idx * mPitch + mPitch / 2;
    const maxV = Math.max(m.minMax, m.a, m.b, 1);
    ctx.fillStyle = '#B45309';
    ctx.font = `900 ${isPortrait ? 20 : 15}px ${FONT_MONO}`;
    drawFitText(ctx, m.fmt(m.a), x + pad, midY, vW, 'left', 'middle');
    ctx.fillStyle = '#18181B';
    drawFitText(ctx, m.fmt(m.b), x + w - pad, midY, vW, 'right', 'middle');
    ctx.fillStyle = '#4E5052';
    ctx.font = `800 ${isPortrait ? 16 : 13}px ${FONT_SANS}`;
    drawFitText(ctx, m.label, cAxis, midY, lW, 'center', 'middle');

    const lEdge = cAxis - lW / 2 - 8;
    fillRoundRect(ctx, lEdge - halfT, midY - bH / 2, halfT, bH, 4, '#F1F3F5');
    const aW = m.a > 0 ? Math.max(8, (m.a / maxV) * halfT) : 0;
    if (aW > 0) fillRoundRect(ctx, lEdge - aW, midY - bH / 2, aW, bH, 4, GOLD_ACCENT);

    const rEdge = cAxis + lW / 2 + 8;
    fillRoundRect(ctx, rEdge, midY - bH / 2, halfT, bH, 4, '#F1F3F5');
    const bW = m.b > 0 ? Math.max(8, (m.b / maxV) * halfT) : 0;
    if (bW > 0) fillRoundRect(ctx, rEdge, midY - bH / 2, bW, bH, 4, '#18181B');
  });

  cy += band2H;
  drawHairline(cy);
  cy += 12;

  // ── Band 3: Live 9-Bout King-of-the-Hill Crown Ladder Log ────────────────
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 19 : 15.5}px ${FONT_SANS}`;
  drawFitText(ctx, '9 场车轮擂台实时战报', x + pad, cy + 10, innerW * 0.65, 'left', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `700 ${isPortrait ? 14 : 12}px ${FONT_MONO}`;
  drawFitText(ctx, `已完成 ${completedBouts}/9`, x + w - pad, cy + 10, innerW * 0.35, 'right', 'middle');

  const bouts = replay?.bouts || [];
  const listTop = cy + 30;
  const listH = Math.max(240, y + h - listTop - 12);
  const rowPitch = Math.floor(listH / Math.max(1, bouts.length));

  bouts.forEach((b, i) => {
    const ry = listTop + i * rowPitch;
    const isCur = i === boutIdx;
    const isDone = i < completedBouts;
    const kM = byId.get(b.kingId) || { short: b.kingId };
    const cM = byId.get(b.challengerId) || { short: b.challengerId };
    const wM = byId.get(b.winnerId) || { short: b.winnerId };

    if (isCur) {
      fillRoundRect(ctx, x + pad - 6, ry + 1, innerW + 12, rowPitch - 3, 6, '#FFFBEB');
      strokeRoundRect(ctx, x + pad - 6, ry + 1, innerW + 12, rowPitch - 3, 6, GOLD_ACCENT, 1.4);
    } else if (i > 0) {
      ctx.strokeStyle = '#F1F3F5';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + pad, ry);
      ctx.lineTo(x + w - pad, ry);
      ctx.stroke();
    }

    const midY = ry + rowPitch / 2;
    ctx.fillStyle = isCur ? '#B45309' : '#646669';
    ctx.font = `800 ${isPortrait ? 15.5 : 12.5}px ${FONT_MONO}`;
    drawFitText(ctx, `B${i + 1}`, x + pad + 2, midY, 34, 'left', 'middle');

    const matchupX = x + pad + (isPortrait ? 44 : 34);
    const matchupW = innerW * (isPortrait ? 0.56 : 0.54);
    if (isDone || isCur) {
      ctx.fillStyle = '#111315';
      ctx.font = `${isCur ? 900 : 700} ${isPortrait ? 17.5 : 13.5}px ${FONT_SANS}`;
      drawFitText(ctx, `${kM.short} vs ${cM.short}`, matchupX, midY, matchupW, 'left', 'middle');
    } else {
      ctx.fillStyle = '#9CA3AF';
      ctx.font = `600 ${isPortrait ? 16.5 : 13}px ${FONT_SANS}`;
      drawFitText(ctx, `擂主 vs ${cM.short} (候场)`, matchupX, midY, matchupW, 'left', 'middle');
    }

    if (isDone) {
      const rightTxt = b.crownChanged
        ? `👑 新王 ${wM.short}`
        : `${wM.short} ${b.kingStreakAfter || 1}连胜`;
      ctx.fillStyle = b.crownChanged ? '#DC2626' : '#0E7490';
      ctx.font = `800 ${isPortrait ? 16 : 12.5}px ${FONT_SANS}`;
      drawFitText(ctx, rightTxt, x + w - pad, midY, innerW * 0.36, 'right', 'middle');
    } else if (isCur) {
      ctx.fillStyle = '#B45309';
      ctx.font = `900 ${isPortrait ? 15.5 : 12.5}px ${FONT_MONO}`;
      drawFitText(ctx, '● 激战中', x + w - pad, midY, innerW * 0.3, 'right', 'middle');
    }
  });
  ctx.restore();
}

/**
 * Slow-Mo Kill-Cam Telemetry Panel (F1 Flat Carbon #111315 + 8-Direction Escape Bar Chart)
 */
function drawGauntletKillCamPanel(ctx, box, bout, boutIdx, byId, assets, progress, isPortrait) {
  const { x, y, w, h } = box;
  const kc = bout?.killCam || {};
  const killer = byId.get(kc.killerId) || { id: kc.killerId, short: kc.killerName || '胜者' };
  const victim = byId.get(kc.victimId) || { id: kc.victimId, short: kc.victimName || '败者' };
  const bounces = Number(kc.bounces || 0);
  const horizonSec = 0.8;
  const rawBars = Array.isArray(kc.victimEscapeBars) ? kc.victimEscapeBars : [];
  const sorted = rawBars.slice().sort((a, b) => (Boolean(a.lethal) !== Boolean(b.lethal) ? (a.lethal ? 1 : -1) : Number(b.hitInSec || 0) - Number(a.hitInSec || 0)));
  const totalDirs = Number(kc.totalCandidates ?? (sorted.length || 8));
  const lethalCount = Number(kc.fatalCount ?? sorted.filter((c) => c.lethal).length);
  const safeCount = Number(kc.safeCount ?? Math.max(0, totalDirs - lethalCount));
  const minHit = sorted.filter((c) => c.lethal && c.hitInSec != null).reduce((m, c) => Math.min(m, Number(c.hitInSec)), Infinity);
  const hitShow = Number.isFinite(minHit) ? minHit : 0.1;

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, '#111315');
  strokeRoundRect(ctx, x, y, w, h, 10, '#262B34', 1);
  const pad = isPortrait ? 22 : 18;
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

  // Header (Ultraviolet-Magenta accent, ZERO truncation on 9:16 or 16:9!)
  const headH = 58;
  drawModelBadgeIcon(ctx, assets, { ...killer, colorHex: UV_VIOLET }, x + pad + 16, cy + headH / 2, 30, true);
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 23 : 18}px ${FONT_SANS}`;
  drawFitText(ctx, `第 ${boutIdx + 1} 场绝杀 · ${killer.short} → ${victim.short}`, x + pad + 40, cy + headH / 2, innerW - (isPortrait ? 196 : 138), 'left', 'middle');
  ctx.fillStyle = UV_MAGENTA;
  ctx.font = `800 ${isPortrait ? 18 : 14}px ${FONT_MONO}`;
  drawFitText(ctx, '0.28× 慢放', x + w - pad, cy + headH / 2, isPortrait ? 148 : 96, 'right', 'middle');
  cy += headH;
  drawHairline(cy);

  // 3 Hero KPIs
  const kpiH = isPortrait ? 128 : 118;
  const colW = innerW / 3;
  const kpis = [
    { val: bounces > 0 ? `${bounces} 次` : '直瞄', color: UV_VIOLET, label: '紫外折射绝杀', sub: bounces > 0 ? '精准借墙盲杀' : '贴脸高速直击' },
    { val: `${hitShow.toFixed(2)}s`, color: CROWN_SCARLET, label: '最近致命撞击', sub: `${victim.short} 避弹窗口` },
    { val: `${safeCount} / ${totalDirs}`, color: safeCount === 0 ? CROWN_SCARLET : '#F472B6', label: '败者生还通道', sub: `${lethalCount} 条方向致命` },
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
    const tx = kx + (i === 0 ? 0 : isPortrait ? 18 : 12);
    const mw = colW - (i === 0 ? 10 : isPortrait ? 22 : 16);
    ctx.fillStyle = k.color;
    ctx.font = `900 ${isPortrait ? 44 : 34}px ${FONT_MONO}`;
    drawFitText(ctx, k.val, tx, cy + (isPortrait ? 42 : 36), mw, 'left', 'middle');
    ctx.fillStyle = '#E5E7EB';
    ctx.font = `700 ${isPortrait ? 19 : 14}px ${FONT_SANS}`;
    drawFitText(ctx, k.label, tx, cy + (isPortrait ? 82 : 74), mw, 'left', 'middle');
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 ${isPortrait ? 15.5 : 12}px ${FONT_SANS}`;
    drawFitText(ctx, k.sub, tx, cy + (isPortrait ? 108 : 96), mw, 'left', 'middle');
  });
  cy += kpiH;
  drawHairline(cy);

  // 8-Direction Escape Survival Bar Chart
  const footerH = isPortrait ? 150 : 172;
  const chartH = Math.max(240, y + h - cy - footerH);
  const chHeadH = isPortrait ? 42 : 36;
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 21 : 16.5}px ${FONT_SANS}`;
  drawFitText(ctx, `${victim.short} 八方向逃生推演`, x + pad, cy + chHeadH / 2 + 2, innerW * 0.62, 'left', 'middle');
  ctx.font = `700 ${isPortrait ? 15.5 : 12.5}px ${FONT_SANS}`;
  ctx.fillStyle = '#38BDF8';
  drawFitText(ctx, '■ 可逃生', x + w - pad, cy + chHeadH / 2 + 2, 92, 'right', 'middle');
  ctx.fillStyle = '#FF4D4F';
  drawFitText(ctx, '■ 致命撞击', x + w - pad - (isPortrait ? 84 : 68), cy + chHeadH / 2 + 2, 110, 'right', 'middle');

  const rowsTop = cy + chHeadH + 4;
  const rowsAvailH = chartH - chHeadH - 26;
  const list = sorted.length
    ? sorted
    : ['前进直行', '前进左转', '前进右转', '停车让弹', '倒车直退', '倒车左转', '倒车右转', '原地左转'].map((label) => ({ label, lethal: true, hitInSec: 0.1 }));
  const rowPitch = Math.floor(rowsAvailH / Math.max(1, list.length));
  const barThick = Math.min(isPortrait ? 24 : 22, Math.max(14, rowPitch - 12));
  const lblW = isPortrait ? 116 : 86;
  const valW = isPortrait ? 176 : 118;
  const trackX = x + pad + lblW + 10;
  const trackW = Math.max(110, innerW - lblW - valW - 20);
  const reveal = Math.max(1, Math.min(list.length, Math.ceil(clamp(progress / 0.55, 0, 1) * list.length)));

  list.forEach((c, idx) => {
    const midY = rowsTop + idx * rowPitch + rowPitch / 2;
    const vis = idx < reveal;
    const lethal = Boolean(c.lethal);
    ctx.fillStyle = !vis ? '#525866' : !lethal ? '#38BDF8' : '#D1D5DB';
    ctx.font = `${!lethal ? 800 : 700} ${isPortrait ? 20 : 15}px ${FONT_SANS}`;
    drawFitText(ctx, c.label || `方向${idx + 1}`, x + pad, midY, lblW, 'left', 'middle');
    fillRoundRect(ctx, trackX, midY - barThick / 2, trackW, barThick, 4, '#191C21');
    if (vis) {
      const surv = lethal ? clamp(Number(c.hitInSec || 0.08), 0.03, horizonSec) : horizonSec;
      const fillW = Math.max(14, (surv / horizonSec) * trackW);
      fillRoundRect(ctx, trackX, midY - barThick / 2, fillW, barThick, 4, lethal ? '#FF4D4F' : '#38BDF8');
      ctx.fillStyle = lethal ? '#FF4D4F' : '#38BDF8';
      ctx.font = `800 ${isPortrait ? 19 : 14}px ${FONT_MONO}`;
      drawFitText(ctx, lethal ? `${Number(c.hitInSec || 0.08).toFixed(2)}s × 致命` : `${horizonSec.toFixed(1)}s 可逃生`, x + w - pad, midY, valW, 'right', 'middle');
    }
  });

  cy += chartH;
  drawHairline(cy);
  const verdict = bout.crownChanged
    ? `👑 新王登基！${killer.short} ${bounces > 0 ? `${bounces} 次折射` : '正面'}击落擂主 ${victim.short}，接管白甲王座！`
    : `${killer.short} ${bounces > 0 ? `${bounces} 次折射` : '干脆'}斩落挑战者 ${victim.short}，守擂达成 ${bout.kingStreakAfter || 1} 连胜！`;
  ctx.fillStyle = UV_MAGENTA;
  ctx.font = `800 ${isPortrait ? 17 : 14.5}px ${FONT_SANS}`;
  drawFitText(ctx, `第 ${boutIdx + 1} 场擂台绝杀复盘`, x + pad, cy + 26, innerW, 'left', 'middle');
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 24 : 19}px ${FONT_SANS}`;
  drawWrappedLines(ctx, verdict, x + pad, cy + 64, innerW, isPortrait ? 34 : 28, 3, 'left');
  ctx.restore();
}

/**
 * Opening Viral Gauntlet Title Card (2.6s)
 */
function drawGauntletIntroOverlay(ctx, W, H, roster, seg, assets, progress) {
  const isPortrait = H > W;
  const pop = easeOutBack(clamp(progress * 3.0, 0, 1));
  const fade = easeOutCubic(clamp(progress * 4.5, 0, 1));
  const banner = seg.banner || {};
  const firstKing = roster[0] || { id: 'gpt-6.3-astra', short: 'GPT-6.3' };
  const challengers = roster.slice(1, 10);

  ctx.save();
  ctx.fillStyle = `rgba(5, 7, 10, ${0.84 * fade})`;
  ctx.fillRect(0, 0, W, H);

  const cardW = isPortrait ? W - 64 : Math.min(1440, W - 160);
  const cardH = isPortrait ? 620 : 470;
  ctx.translate(W / 2, isPortrait ? H * 0.45 : H * 0.5);
  const sc = 0.94 + 0.06 * pop;
  ctx.scale(sc, sc);
  ctx.globalAlpha = fade;

  const x = -cardW / 2;
  const y = -cardH / 2;
  fillRoundRect(ctx, x, y, cardW, cardH, 20, 'rgba(17, 19, 21, 0.97)');
  strokeRoundRect(ctx, x, y, cardW, cardH, 20, GOLD_ACCENT, 2.4);
  fillRoundRect(ctx, x + 28, y, (cardW - 56) / 2, 4, 2, '#FFFFFF');
  fillRoundRect(ctx, x + 28 + (cardW - 56) / 2, y, (cardW - 56) / 2, 4, 2, '#FF4D4F');

  const ebW = 400;
  fillRoundRect(ctx, -ebW / 2, y + 28, ebW, 34, 17, '#1B1F26');
  strokeRoundRect(ctx, -ebW / 2, y + 28, ebW, 34, 17, GOLD_ACCENT, 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 15px ${FONT_MONO}`;
  drawFitText(ctx, banner.eyebrow || 'BOT STUDIO · 10 大模型 1v1 车轮擂台赛', 0, y + 45, ebW - 24, 'center', 'middle');

  // Visual: White Opening King Logo VS 9-Challenger Queue Strip!
  const vsY = y + (isPortrait ? 148 : 138);
  const kX = isPortrait ? -295 : -430;
  fillRoundRect(ctx, kX - 38, vsY - 38, 76, 76, 18, '#FFFFFF');
  strokeRoundRect(ctx, kX - 38, vsY - 38, 76, 76, 18, GOLD_ACCENT, 3);
  const kImg = assets?.getTankEmblemLogo ? assets.getTankEmblemLogo(firstKing) : assets?.getLogo(firstKing);
  if (kImg && kImg.complete && kImg.naturalWidth > 0) ctx.drawImage(kImg, kX - 25, vsY - 25, 50, 50);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `900 ${isPortrait ? 18 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, `👑 ${firstKing.short}`, kX, vsY + 56, 160, 'center', 'middle');

  ctx.fillStyle = GOLD_ACCENT;
  ctx.font = `900 ${isPortrait ? 34 : 38}px ${FONT_MONO}`;
  drawFitText(ctx, 'VS 9 强', isPortrait ? -148 : -270, vsY, 160, 'center', 'middle');

  // 9 Challenger Black Logo Queue!
  const qSz = isPortrait ? 50 : 58;
  const qGap = isPortrait ? 10 : 12;
  const cols = isPortrait ? 5 : 9;
  const startX = isPortrait ? -28 : -160;
  challengers.forEach((c, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cx = startX + col * (qSz + qGap) + qSz / 2;
    const cy = isPortrait ? vsY - 30 + row * (qSz + 10) : vsY;
    fillRoundRect(ctx, cx - qSz / 2, cy - qSz / 2, qSz, qSz, 11, '#14171D');
    strokeRoundRect(ctx, cx - qSz / 2, cy - qSz / 2, qSz, qSz, 11, idx === challengers.length - 1 ? GOLD_ACCENT : '#E5E7EB', 1.6);
    drawModelBadgeIcon(ctx, assets, { ...c, colorHex: '#18181B' }, cx, cy, qSz - 10, true);
  });

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `900 ${isPortrait ? 44 : 52}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineTop || '10大模型 1v1 车轮擂台赛：', 0, y + (isPortrait ? 314 : 268), cardW - 64, 'center', 'middle');
  ctx.fillStyle = GOLD_ACCENT;
  ctx.font = `900 ${isPortrait ? 48 : 56}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineAccent || '谁能一穿到底守住王座？', 0, y + (isPortrait ? 386 : 338), cardW - 64, 'center', 'middle');

  const subW = Math.min(cardW - 72, 740);
  const subY = y + (isPortrait ? 470 : 390);
  fillRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#191C21');
  strokeRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#262B34', 1.2);
  ctx.fillStyle = '#E5E7EB';
  ctx.font = `700 ${isPortrait ? 20 : 20}px ${FONT_SANS}`;
  drawFitText(ctx, banner.caption || '白方守擂 vs 黑方攻擂 · 赢家留台连战 9 场实录', 0, subY + 23.5, subW - 36, 'center', 'middle');
  ctx.restore();
}

/**
 * Crisp 1.6s Between-Bout Transition / Pearl-White & Scarlet Crown-Change Impact Flash!
 */
function drawBoutTransitionBanner(ctx, arenaBox, bout, boutIdx, byId, assets, progress) {
  const winM = byId.get(bout.winnerId) || { id: bout.winnerId, short: bout.winnerId };
  const loseM = byId.get(bout.loserId) || { id: bout.loserId, short: bout.loserId };
  const isCrown = Boolean(bout.crownChanged);
  const pop = easeOutBack(clamp(progress * 3.5, 0, 1));
  const cx = arenaBox.x + arenaBox.w / 2;
  const cy = arenaBox.y + arenaBox.h / 2;
  const cardW = Math.min(arenaBox.w - 64, 700);
  const cardH = 204;

  ctx.save();
  // Brief Pearl-White & Scarlet radial impact wash on Crown Change upset!
  if (isCrown && progress < 0.28) {
    ctx.fillStyle = `rgba(244, 63, 94, ${0.28 * (1 - progress / 0.28)})`;
    ctx.fillRect(arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h);
  }
  ctx.translate(cx, cy);
  ctx.scale(0.92 + 0.08 * pop, 0.92 + 0.08 * pop);

  if (isCrown) {
    // Signature Pearl-White & Scarlet (#FFFFFF + #F43F5E) Editorial Upset Impact Flash!
    fillRoundRect(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 16, 'rgba(255, 255, 255, 0.98)');
    strokeRoundRect(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 16, CROWN_SCARLET, 3.2);
    fillRoundRect(ctx, -cardW / 2 + 24, -cardH / 2, cardW - 48, 6, 3, CROWN_SCARLET);

    const pillW = 360;
    fillRoundRect(ctx, -pillW / 2, -cardH / 2 + 20, pillW, 30, 15, '#FFF1F2');
    strokeRoundRect(ctx, -pillW / 2, -cardH / 2 + 20, pillW, 30, 15, CROWN_SCARLET, 1.4);
    ctx.fillStyle = CROWN_SCARLET;
    ctx.font = `900 16px ${FONT_SANS}`;
    drawFitText(ctx, `👑 新王登基！第 ${boutIdx + 1} 场王座易主`, 0, -cardH / 2 + 35.5, pillW - 20, 'center', 'middle');

    drawModelBadgeIcon(ctx, assets, { ...winM, colorHex: CROWN_SCARLET }, -146, 12, 56, false);
    ctx.fillStyle = '#111315';
    ctx.font = `900 34px ${FONT_SANS}`;
    drawFitText(ctx, `${winM.short} 夺冠登基`, -102, 12, cardW / 2 + 100, 'left', 'middle');

    const b = Number(bout.killCam?.bounces || 0);
    const isSelf = Boolean(bout.killCam?.selfKill);
    const isTimeout = !bout.killCam;
    const methodTxt = isTimeout
      ? '读秒判定险胜'
      : isSelf
        ? `逼迫对手 ${b > 0 ? `${b}折` : ''}反弹自毁`
        : b > 0
          ? `${b}次折射击落`
          : '正面击落';
    const sub = `${winM.short}（黑方）${methodTxt} ${loseM.short}，披上白甲成为新任擂主！`;
    ctx.fillStyle = '#4E5052';
    ctx.font = `800 17px ${FONT_SANS}`;
    drawFitText(ctx, sub, 0, cardH / 2 - 28, cardW - 48, 'center', 'middle');
  } else {
    fillRoundRect(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 16, 'rgba(17, 19, 21, 0.96)');
    strokeRoundRect(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 16, GOLD_ACCENT, 2.5);
    fillRoundRect(ctx, -cardW / 2 + 24, -cardH / 2, cardW - 48, 4, 2, GOLD_ACCENT);

    ctx.fillStyle = GOLD_ACCENT;
    ctx.font = `900 18px ${FONT_SANS}`;
    drawFitText(ctx, `🛡 守擂成功！第 ${boutIdx + 1} 场 · ${bout.kingStreakAfter || 1} 连胜`, 0, -cardH / 2 + 34, cardW - 48, 'center', 'middle');

    drawModelBadgeIcon(ctx, assets, { ...winM, colorHex: GOLD_ACCENT }, -140, 8, 52, true);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 32px ${FONT_SANS}`;
    drawFitText(ctx, `${winM.short} 守擂胜出`, -98, 8, cardW / 2 + 100, 'left', 'middle');

    const b = Number(bout.killCam?.bounces || 0);
    const isSelf = Boolean(bout.killCam?.selfKill);
    const isTimeout = !bout.killCam;
    const methodTxt = isTimeout
      ? '读秒判定力压'
      : isSelf
        ? `（${loseM.short} ${b > 0 ? `${b}折` : ''}反弹自毁）淘汰`
        : b > 0
          ? `${b}次折射淘汰`
          : '正面对决淘汰';
    const sub = `${winM.short}（白方）${methodTxt} ${loseM.short}，继续坐镇擂台迎战下一位挑战者`;
    ctx.fillStyle = '#CBD5E1';
    ctx.font = `700 17px ${FONT_SANS}`;
    drawFitText(ctx, sub, 0, cardH / 2 - 30, cardW - 48, 'center', 'middle');
  }
  ctx.restore();
}

/**
 * Final 9-Bout King-of-the-Hill Gauntlet Verdict Screen (8.5s)
 */
function drawGauntletOutroVerdictScreen(ctx, W, H, replay, byId, assets) {
  ctx.save();
  ctx.fillStyle = '#0B0C0E';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const bouts = replay?.bouts || [];
  const sum = replay?.summary || {};
  const finalKing = byId.get(sum.finalKingId) || byId.get(bouts[bouts.length - 1]?.winnerId) || { id: 'king', short: '终极擂主' };
  const streakKing = byId.get(sum.longestStreakModelId || sum.longestStreakModel) || finalKing;
  const streakCnt = Number(sum.longestStreakCount || 1);
  const crownChanges = bouts.filter((b) => b.crownChanged).length;

  const padX = isPortrait ? 40 : 88;
  const contentW = W - padX * 2;
  let cy = isPortrait ? 124 : 44;

  // ── 1. Split Hero Banner: Final Crown Holder + Longest Win-Streak King ──
  const heroH = isPortrait ? 310 : 188;
  const gap = 20;
  if (isPortrait) {
    // 2 stacked compact hero rows inside 1 unified card
    fillRoundRect(ctx, padX, cy, contentW, heroH, 16, '#111315');
    strokeRoundRect(ctx, padX, cy, contentW, heroH, 16, GOLD_ACCENT, 2.2);
    fillRoundRect(ctx, padX + 24, cy, contentW - 48, 4, 2, GOLD_ACCENT);

    const rowH = heroH / 2;
    // Row 1: Final Crown Holder
    drawModelBadgeIcon(ctx, assets, { ...finalKing, colorHex: GOLD_ACCENT }, padX + 62, cy + rowH / 2 + 4, 68, true);
    ctx.fillStyle = GOLD_ACCENT;
    ctx.font = `900 18px ${FONT_SANS}`;
    drawFitText(ctx, '🏆 终极守擂之王 · 笑到最后', padX + 114, cy + 44, contentW - 140, 'left', 'middle');
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 38px ${FONT_SANS}`;
    drawFitText(ctx, finalKing.full || finalKing.short, padX + 114, cy + 92, contentW - 140, 'left', 'middle');
    ctx.fillStyle = '#94A3B8';
    ctx.font = `700 17px ${FONT_MONO}`;
    drawFitText(ctx, `9 场车轮战最终王座归属 · 全程易主 ${crownChanges} 次`, padX + 114, cy + 128, contentW - 140, 'left', 'middle');

    ctx.strokeStyle = '#262B34';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX + 24, cy + rowH);
    ctx.lineTo(padX + contentW - 24, cy + rowH);
    ctx.stroke();

    // Row 2: Longest Win-Streak King
    drawModelBadgeIcon(ctx, assets, { ...streakKing, colorHex: KING_CYAN }, padX + 62, cy + rowH + rowH / 2, 64, true);
    ctx.fillStyle = '#22D3EE';
    ctx.font = `900 18px ${FONT_SANS}`;
    drawFitText(ctx, '🔥 本届连胜之王 · 最长守擂纪录', padX + 114, cy + rowH + 42, contentW - 140, 'left', 'middle');
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 34px ${FONT_SANS}`;
    drawFitText(ctx, `${streakKing.full || streakKing.short}  ·  ${streakCnt} 连胜`, padX + 114, cy + rowH + 92, contentW - 140, 'left', 'middle');
    ctx.fillStyle = '#94A3B8';
    ctx.font = `700 17px ${FONT_SANS}`;
    drawFitText(ctx, '10 份未修改原版 bot.js 实机车轮盲测', padX + 114, cy + rowH + 128, contentW - 140, 'left', 'middle');
  } else {
    const colW = (contentW - gap) / 2;
    const cards = [
      { badge: '🏆 终极守擂之王 · 笑到最后', model: finalKing, big: finalKing.full || finalKing.short, sub: `拿下第 9 场收官战 · 全程王座易主 ${crownChanges} 次`, accent: GOLD_ACCENT },
      { badge: '🔥 本届连胜之王 · 最长守擂纪录', model: streakKing, big: `${streakKing.short} · ${streakCnt} 连胜`, sub: '连续击退多路黑方挑战者 · 实机 1:1 战绩', accent: KING_CYAN },
    ];
    cards.forEach((c, i) => {
      const cx = padX + i * (colW + gap);
      fillRoundRect(ctx, cx, cy, colW, heroH, 16, '#111315');
      strokeRoundRect(ctx, cx, cy, colW, heroH, 16, c.accent, 2);
      fillRoundRect(ctx, cx + 22, cy, colW - 44, 4, 2, c.accent);
      drawModelBadgeIcon(ctx, assets, { ...c.model, colorHex: c.accent }, cx + 64, cy + heroH / 2 + 4, 68, true);
      ctx.fillStyle = c.accent;
      ctx.font = `900 16px ${FONT_SANS}`;
      drawFitText(ctx, c.badge, cx + 116, cy + 50, colW - 138, 'left', 'middle');
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 36px ${FONT_SANS}`;
      drawFitText(ctx, c.big, cx + 116, cy + 102, colW - 138, 'left', 'middle');
      ctx.fillStyle = '#94A3B8';
      ctx.font = `700 15.5px ${FONT_SANS}`;
      drawFitText(ctx, c.sub, cx + 116, cy + 148, colW - 138, 'left', 'middle');
    });
  }
  cy += heroH + (isPortrait ? 24 : 20);

  // ── 2. Complete 9-Bout Vertical Bracket / Ledger ─────────────────────────
  const ledgerH = isPortrait ? Math.min(1260, H - cy - 132) : Math.max(520, H - cy - 46);
  fillRoundRect(ctx, padX, cy, contentW, ledgerH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, ledgerH, 14, '#262B34', 1);

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 23 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, '9 场车轮擂台完整战报（白方守擂 vs 黑方攻擂）', padX + 24, cy + 30, contentW - 48, 'left', 'middle');

  const rTop = cy + 58;
  const rAvail = ledgerH - 74;
  const rPitch = Math.floor(rAvail / Math.max(1, bouts.length));

  bouts.forEach((b, i) => {
    const ry = rTop + i * rPitch;
    const midY = ry + rPitch / 2;
    const kM = byId.get(b.kingId) || { id: b.kingId, short: b.kingId };
    const cM = byId.get(b.challengerId) || { id: b.challengerId, short: b.challengerId };
    const wM = byId.get(b.winnerId) || { id: b.winnerId, short: b.winnerId };
    const bounces = Number(b.killCam?.bounces || b.maxBounceKill || 0);
    const dur = Number(b.durationSec || 0).toFixed(1);

    if (i > 0) {
      ctx.strokeStyle = '#1E222A';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX + 24, ry);
      ctx.lineTo(padX + contentW - 24, ry);
      ctx.stroke();
    }

    // Left bar: Red on Crown Change, Gold on King Defense
    fillRoundRect(ctx, padX + 24, ry + 8, 5, rPitch - 16, 2.5, b.crownChanged ? '#FF4D4F' : GOLD_ACCENT);

    ctx.fillStyle = '#8E95A2';
    ctx.font = `900 ${isPortrait ? 18 : 16}px ${FONT_MONO}`;
    drawFitText(ctx, `B${i + 1}`, padX + 42, midY, 44, 'left', 'middle');

    const iconSz = isPortrait ? 38 : 34;
    const kIconX = padX + (isPortrait ? 106 : 112);
    drawModelBadgeIcon(ctx, assets, { ...kM, colorHex: GOLD_ACCENT }, kIconX, midY, iconSz, true);
    ctx.fillStyle = b.winnerId === kM.id ? '#FFFFFF' : '#6B7280';
    ctx.font = `800 ${isPortrait ? 20 : 18}px ${FONT_SANS}`;
    drawFitText(ctx, kM.short, kIconX + iconSz / 2 + 10, midY, isPortrait ? 148 : 190, 'left', 'middle');

    const vsX = padX + (isPortrait ? 302 : 346);
    ctx.fillStyle = '#6B7280';
    ctx.font = `800 ${isPortrait ? 16 : 15}px ${FONT_MONO}`;
    drawFitText(ctx, 'VS', vsX, midY, 40, 'center', 'middle');

    const cIconX = vsX + (isPortrait ? 44 : 46);
    drawModelBadgeIcon(ctx, assets, { ...cM, colorHex: '#475569' }, cIconX, midY, iconSz, true);
    ctx.fillStyle = b.winnerId === cM.id ? '#FFFFFF' : '#6B7280';
    ctx.font = `800 ${isPortrait ? 20 : 18}px ${FONT_SANS}`;
    drawFitText(ctx, cM.short, cIconX + iconSz / 2 + 10, midY, isPortrait ? 148 : 190, 'left', 'middle');

    // Right Verdict Pill + Bounces + Time (generous right meta width — ZERO truncation on 9:16!)
    const rightTxt = b.crownChanged
      ? `👑 新王 ${wM.short}`
      : `${wM.short} ${b.kingStreakAfter || 1}连胜`;
    const pillW = isPortrait ? 184 : 210;
    const pillH = isPortrait ? 34 : 30;
    const metaReserve = isPortrait ? 160 : 242;
    const pillX = padX + contentW - 24 - metaReserve - pillW;
    fillRoundRect(ctx, pillX, midY - pillH / 2, pillW, pillH, 6, b.crownChanged ? '#2A1215' : '#261B0A');
    strokeRoundRect(ctx, pillX, midY - pillH / 2, pillW, pillH, 6, b.crownChanged ? '#FF4D4F' : GOLD_ACCENT, 1.2);
    ctx.fillStyle = b.crownChanged ? '#FCA5A5' : '#FDE68A';
    ctx.font = `800 ${isPortrait ? 16.5 : 15}px ${FONT_SANS}`;
    drawFitText(ctx, rightTxt, pillX + pillW / 2, midY + 0.5, pillW - 14, 'center', 'middle');

    const isSelf = Boolean(b.killCam?.selfKill);
    const isTimeout = !b.killCam;
    const metaTxt = isPortrait
      ? `${isTimeout ? '判定胜' : isSelf ? '自毁' : bounces > 0 ? `${bounces}折` : '直杀'} · ${dur}s`
      : `${isTimeout ? '读秒判定守擂' : isSelf ? `对手${bounces}折自毁` : bounces > 0 ? `${bounces}次折射绝杀` : '正面高速击杀'}  ·  ${dur}s`;
    ctx.fillStyle = '#CBD5E1';
    ctx.font = `700 ${isPortrait ? 16 : 15.5}px ${FONT_MONO}`;
    drawFitText(ctx, metaTxt, padX + contentW - 24, midY, metaReserve - 8, 'right', 'middle');
  });

  ctx.restore();
}

export function renderGauntletKothFrame(ctx, replay, edl, frameIdx, aspect, assets, options = {}) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const seg = tl.segment;
  const { roster, byId } = getRosterMap(replay);
  const skin = options?.skin || edl?.skin || 'clean_light';
  const useBattleCity = skin === 'classic_battle_city';

  if (seg.act === 'outro_verdict') {
    drawGauntletOutroVerdictScreen(ctx, W, H, replay, byId, assets);
    return;
  }

  const bouts = replay?.bouts || [];
  const boutIdx = clamp(Number(seg.boutIndex ?? 0), 0, Math.max(0, bouts.length - 1));
  const bout = bouts[boutIdx] || { frames: [], maze: { walls: [] }, events: [], killCam: null };
  const completedBouts = Number(seg.completedBouts ?? boutIdx);
  const king = byId.get(bout.kingId) || roster[0] || { id: bout.kingId, short: '白方擂主' };
  const challenger = byId.get(bout.challengerId) || roster[1] || { id: bout.challengerId, short: '黑方挑战者' };
  const streakBefore = Number(bout.kingStreakBefore ?? (boutIdx === 0 ? 0 : bouts[boutIdx - 1]?.kingStreakAfter ?? 0));

  const frameData = interpolateBoutFrame(bout.frames || [], tl.sourceTick);
  const isKillCam = seg.act === 'kill_cam' || seg.act === 'kill_cam_impact';
  const isKillImpact = seg.act === 'kill_cam_impact';
  const isTransition = seg.act === 'bout_transition';
  const isIntro = seg.act === 'intro_title';
  const isDark = isKillCam || isIntro;
  const arenaBgIsDark = isKillCam || isIntro || useBattleCity;
  const isPortrait = aspect.key !== '16x9';

  ctx.save();
  ctx.fillStyle = isDark ? '#0B0C0E' : '#F8F9FA';
  ctx.fillRect(0, 0, W, H);

  let topBar, arenaBox, railBox;
  if (!isPortrait) {
    const topH = 86;
    const pad = 14;
    const railW = 494;
    topBar = { x: 0, y: 0, w: W, h: topH };
    arenaBox = { x: pad, y: topH + 10, w: W - railW - pad * 3, h: H - topH - 22 };
    railBox = { x: pad * 2 + arenaBox.w, y: topH + 10, w: railW, h: H - topH - 22 };
  } else if (aspect.key === '9x16') {
    const pad = 20;
    topBar = { x: pad, y: 108, w: W - pad * 2, h: 136 };
    arenaBox = { x: pad, y: 256, w: W - pad * 2, h: 726 };
    railBox = { x: pad, y: 996, w: W - pad * 2, h: 812 }; // ends y=1808 -> crisp 112px safe-zone
  } else {
    const pad = 20;
    topBar = { x: pad, y: 12, w: W - pad * 2, h: 124 };
    arenaBox = { x: pad, y: 146, w: W - pad * 2, h: 604 };
    railBox = { x: pad, y: 760, w: W - pad * 2, h: 664 };
  }

  // 1. Top 10-Model Gauntlet Queue Strip + Live Matchup Bar
  drawGauntletTopBar(ctx, topBar, replay, bout, boutIdx, completedBouts, king, challenger, streakBefore, frameData.t ?? 0, seg, roster, byId, assets, isDark, isPortrait);

  // 2. Main Maze Arena Viewport
  const arenaW = replay?.meta?.arena?.width || 960;
  const arenaH = replay?.meta?.arena?.height || 640;
  const cellSize = replay?.meta?.arena?.cellSize || 80;

  ctx.save();
  fillRoundRect(ctx, arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h, 10, arenaBgIsDark ? '#0C0D10' : '#FFFFFF');
  strokeRoundRect(
    ctx,
    arenaBox.x,
    arenaBox.y,
    arenaBox.w,
    arenaBox.h,
    10,
    isKillCam ? UV_VIOLET : frameData.rampage ? '#FF4D4F' : useBattleCity ? '#3B4252' : '#E5E7EB',
    isKillCam || frameData.rampage ? 2.4 : 1.2
  );
  ctx.beginPath();
  ctx.rect(arenaBox.x + 2, arenaBox.y + 2, arenaBox.w - 4, arenaBox.h - 4);
  ctx.clip();

  const fitMargin = 24;
  const baseScale = Math.min((arenaBox.w - fitMargin * 2) / arenaW, (arenaBox.h - fitMargin * 2) / arenaH);
  const zoom = seg.camera?.zoom || 1.0;
  let camX = arenaW / 2;
  let camY = arenaH / 2;

  if (zoom > 1.05 && bout.killCam) {
    const tr = bout.killCam.ricochetTrail || [];
    const startT = bout.killCam.rewindStartTick ?? bout.killCam.startTick ?? 0;
    const peakT = bout.killCam.killTick ?? bout.killCam.peakTick ?? startT + 1;
    if (tr.length >= 2) {
      const frac = isKillImpact ? 1 : clamp((tl.sourceTick - startT) / Math.max(1, peakT - startT), 0, 1);
      const idx = Math.min(tr.length - 1, Math.floor(frac * (tr.length - 1)));
      const nextIdx = Math.min(tr.length - 1, idx + 1);
      const loc = frac * (tr.length - 1) - idx;
      camX = lerp(tr[idx][0], tr[nextIdx][0], loc);
      camY = lerp(tr[idx][1], tr[nextIdx][1], loc);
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

  const curWalls = activeWallsAtTick(bout, tl.sourceTick);
  if (useBattleCity && !isKillCam) {
    drawBattleCityBackdrop(ctx, arenaW, arenaH, cellSize, false);
    if (frameData.rampage) strokeRoundRect(ctx, -4, -4, arenaW + 8, arenaH + 8, 4, '#FF4D4F', 5);
    drawBattleCityWalls(ctx, curWalls, arenaW, arenaH, frameIdx, false);
  } else {
    ctx.strokeStyle = isDark ? 'rgba(168,85,247,0.09)' : '#F1F3F5';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 0; gx <= arenaW; gx += cellSize) { ctx.moveTo(gx, 0); ctx.lineTo(gx, arenaH); }
    for (let gy = 0; gy <= arenaH; gy += cellSize) { ctx.moveTo(0, gy); ctx.lineTo(arenaW, gy); }
    ctx.stroke();

    if (frameData.rampage && !isDark) {
      strokeRoundRect(ctx, -4, -4, arenaW + 8, arenaH + 8, 4, '#FF4D4F', 5);
    }
    drawWallSegments(ctx, curWalls, isDark, frameIdx);
  }
  drawPickups(ctx, frameData.pickups, frameIdx, arenaBgIsDark);

  let bounceHits = [];
  if (isKillCam && bout.killCam) {
    bounceHits = drawKillCamOverlay(ctx, bout.killCam, tl.sourceTick, frameIdx, isKillImpact);
  }

  const whiteIds = new Set([king.id]);
  drawTeamBullets(ctx, frameData.bullets, arenaBgIsDark, isKillCam ? bout.killCam?.bulletId : null, whiteIds);

  for (const t of frameData.tanks || []) {
    const isWhiteKing = t.id === king.id;
    const part = isWhiteKing ? king : challenger;
    if (t.alive) {
      drawLogoTank(ctx, {
        tank: t,
        participant: part,
        assets,
        faction: isWhiteKing ? 'white' : 'black',
        isDark: arenaBgIsDark,
        frameIdx,
        radius: isWhiteKing ? 18.5 : 17.5,
        isKing: isWhiteKing,
        isFocused: isKillCam && bout.killCam?.killerId === t.id,
        isVictimFocus: isKillCam && bout.killCam?.victimId === t.id,
        label: isWhiteKing ? `👑 ${part.short}` : `⚔ ${part.short}`,
        compactLabel: false,
      });
    } else if (Array.isArray(bout.killCam?.hitPos)) {
      const [hx, hy] = bout.killCam.hitPos;
      const pulse = (frameIdx % 24) / 24;
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, 12 + pulse * 22, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(236, 72, 153, ${0.88 - pulse * 0.56})`;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();

  if (isKillCam && bounceHits.length) {
    const scaleTotal = baseScale * zoom;
    for (const bh of bounceHits) {
      const sx = arenaBox.x + arenaBox.w / 2 + (bh.pt[0] - camX) * scaleTotal;
      const sy = arenaBox.y + arenaBox.h / 2 + (bh.pt[1] - camY) * scaleTotal;
      const bx = clamp(sx + 14, arenaBox.x + 14, arenaBox.x + arenaBox.w - 58);
      const by = clamp(sy - 14, arenaBox.y + 62, arenaBox.y + arenaBox.h - 56);
      fillRoundRect(ctx, bx, by, 44, 26, 6, 'rgba(17,10,28,0.94)');
      strokeRoundRect(ctx, bx, by, 44, 26, 6, UV_MAGENTA, 1.6);
      ctx.fillStyle = '#F5D0FE';
      ctx.font = `900 14px ${FONT_MONO}`;
      drawFitText(ctx, `#${bh.idx}`, bx + 22, by + 13.5, 36, 'center', 'middle');
    }
  }

  if (isKillCam && seg.banner?.badge) {
    const pw = Math.min(arenaBox.w - 40, 560);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, 'rgba(20,10,32,0.95)');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, UV_VIOLET, 1.8);
    ctx.fillStyle = '#F5D0FE';
    ctx.font = `800 16px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.badge, px + pw / 2, arenaBox.y + 32.5, pw - 28, 'center', 'middle');
  } else if (frameData.rampage && !isIntro && !isTransition) {
    const pw = Math.min(arenaBox.w - 40, 380);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, '#7F1D1D');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, GOLD_ACCENT, 1.5);
    ctx.fillStyle = '#FEF3C7';
    ctx.font = `800 15px ${FONT_SANS}`;
    drawFitText(ctx, '⚔  20s 死斗崩墙 · 无限连发模式', px + pw / 2, arenaBox.y + 31.5, pw - 24, 'center', 'middle');
  }

  if (isTransition) {
    drawBoutTransitionBanner(ctx, arenaBox, bout, boutIdx, byId, assets, tl.progress);
  }
  ctx.restore();

  // 3. Right Rail / Bottom Dock
  if (isIntro) {
    fillRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#111315');
    strokeRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#262B34', 1);
  } else if (isKillCam) {
    drawGauntletKillCamPanel(ctx, railBox, bout, boutIdx, byId, assets, isKillImpact ? 1.0 : tl.progress, isPortrait);
  } else {
    drawGauntletLivePanel(ctx, railBox, replay, bout, boutIdx, completedBouts, frameData, king, challenger, byId, assets, isPortrait);
  }

  // 4. Opening Viral Title Overlay
  if (isIntro) {
    drawGauntletIntroOverlay(ctx, W, H, roster, seg, assets, tl.progress);
  }
  ctx.restore();
}
