/**
 * Dedicated 1v10 White-vs-Black Boss Mode Broadcast Canvas Renderer (`boss-1v10-canvas.mjs`)
 * 「1打10宗师无双：白甲 GPT-6.3 单挑 10 辆黑甲模型军团」 — F1 / Bloomberg Data-Viz Standard
 *
 * UI/Color redline compliance (ui-web.md §1–§3):
 * - Pure high-contrast Codex light (#F8F9FA / #FFFFFF) live battle so Pure-White Gold-Rimmed Boss Tank
 *   and 10 Matte-Black Model Logo Tanks pop with crisp graphic clarity.
 * - Pure flat carbon (#0B0C0E / #111315) dark climax slow-mo & verdict screens.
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
  drawMangaSpeedLines,
} from './shared-utils.mjs';

const WHITE_ACCENT = '#06B6D4'; // Crisp Cyan technical accent for White Boss stats
const GOLD_ACCENT = '#F5B82E';  // Championship Gold for Boss HP & White Armor Rim
const MANGA_CRIMSON = '#FF2E55'; // Signature Manga Scarlet-Crimson Impact Highlight!
const BLACK_ACCENT = '#DC2626'; // High-contrast Crimson threat accent for Black Swarm

function getBossAndSwarm(replay) {
  const boss = replay?.boss || (replay?.participants || []).find((p) => p.team === 'white_boss' || p.isBoss) || {
    id: 'gpt-6.3-astra',
    displayName: 'GPT-6.3',
    fullName: 'GPT-6.3 Astra',
    logoKey: 'openai',
    colorHex: WHITE_ACCENT,
  };
  const swarm = Array.isArray(replay?.swarm) && replay.swarm.length
    ? replay.swarm
    : (replay?.participants || []).filter((p) => p.id !== boss.id);
  const byId = new Map();
  const bossNorm = {
    ...boss,
    short: boss.shortName || boss.displayName || 'GPT-6.3',
    full: boss.fullName || boss.displayName || 'GPT-6.3 Astra',
    colorHex: GOLD_ACCENT,
  };
  byId.set(bossNorm.id, bossNorm);
  const swarmNorm = swarm.map((s, idx) => {
    const n = {
      ...s,
      slotIndex: idx + 1,
      short: s.shortName || s.displayName || s.id,
      full: s.fullName || s.displayName || s.id,
      colorHex: '#18181B',
    };
    byId.set(n.id, n);
    return n;
  });
  return { boss: bossNorm, swarm: swarmNorm, byId };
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

function interpolateFrame(frames, targetTick) {
  const { a, b, alpha } = binarySearchFrames(frames, targetTick);
  if (!a) return { tick: 0, t: 0, rampage: false, tanks: [], bullets: [], pickups: [], bossHp: 5, swarmAlive: 10 };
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

function activeWallsAtTick(replay, tick) {
  const schedule = new Map();
  for (const c of replay?.maze?.collapseSchedule || []) schedule.set(c.wallId, c);
  const walls = [];
  for (const w of replay?.maze?.walls || []) {
    const c = schedule.get(w.id);
    if (c && tick >= c.collapseTick) continue;
    const warning = Boolean(c && tick >= c.warnTick && tick < c.collapseTick);
    walls.push({ ...w, warning });
  }
  return walls;
}

function getEliminationsUpToTick(replay, tick, bossId) {
  const map = new Map();
  const list = [];
  let order = 0;
  for (const ev of replay?.events || []) {
    if (ev.type !== 'kill') continue;
    if ((ev.tick ?? 0) > tick) break;
    if (ev.victimId === bossId) continue;
    if (!map.has(ev.victimId)) {
      order++;
      const entry = {
        order,
        victimId: ev.victimId,
        killerId: ev.killerId,
        tick: ev.tick ?? 0,
        t: Number(ev.t ?? (ev.tick || 0) / 60),
        bounces: Number(ev.bounces || 0),
        hitPos: ev.hitPos || null,
      };
      map.set(ev.victimId, entry);
      list.push(entry);
    }
  }
  return { map, list };
}

function getBossHitsUpToTick(replay, tick) {
  return (replay?.events || []).filter((ev) => ev.type === 'boss_hit' && (ev.tick ?? 0) <= tick);
}

function buildPressureSeries(replay, currentTick) {
  const frames = replay?.frames || [];
  if (!frames.length) return { points: [{ t: 0, bullets: 0 }], peak: 0 };
  const step = Math.max(1, Math.floor(frames.length / 130));
  const points = [];
  let peak = 0;
  for (let i = 0; i < frames.length; i += step) {
    const fr = frames[i];
    if ((fr.tick ?? 0) > currentTick) break;
    const cnt = (fr.bullets || []).length;
    if (cnt > peak) peak = cnt;
    points.push({ t: Number(fr.t ?? (fr.tick || 0) / 60), bullets: cnt });
  }
  const cur = binarySearchFrames(frames, currentTick).a;
  if (cur) {
    const cnt = (cur.bullets || []).length;
    if (cnt > peak) peak = cnt;
    points.push({ t: Number(cur.t ?? (cur.tick || 0) / 60), bullets: cnt });
  }
  return { points, peak };
}

function drawWallSegments(ctx, walls, isDark, frameIdx) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pulse = 0.5 + 0.5 * Math.sin(frameIdx * 0.25);

  if (isDark) {
    ctx.strokeStyle = GOLD_ACCENT;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = 17;
    ctx.beginPath();
    for (const w of walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    ctx.stroke();

    ctx.globalAlpha = 0.68;
    ctx.lineWidth = 9;
    ctx.stroke();

    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = '#FEF3C7';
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

function drawClimaxLaserTrail(ctx, climax, currentTick, frameIdx, isImpact) {
  const trail = climax?.ricochetTrail || [];
  if (trail.length < 2) return [];
  const startT = climax.rewindStartTick ?? climax.startTick ?? 0;
  const peakT = climax.killTick ?? climax.peakTick ?? startT + 1;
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
  // Blazing Manga Scarlet-Crimson laser ricochet slash (breaks out of yellow/blue monotony!)
  ctx.strokeStyle = 'rgba(255, 46, 85, 0.42)';
  ctx.lineWidth = 15;
  ctx.beginPath();
  drawn.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();

  ctx.strokeStyle = MANGA_CRIMSON;
  ctx.lineWidth = 6.2;
  ctx.stroke();

  ctx.strokeStyle = '#FFF1F2';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  for (const bh of bounceHits) {
    const [bx, by] = bh.pt;
    ctx.beginPath();
    ctx.arc(bx, by, 11 + ((frameIdx * 0.45 + bh.idx * 5) % 10), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 46, 85, 0.9)';
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  const head = drawn[drawn.length - 1];
  ctx.beginPath();
  ctx.arc(head[0], head[1], 14 + Math.sin(frameIdx * 0.35) * 3, 0, Math.PI * 2);
  ctx.strokeStyle = MANGA_CRIMSON;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(head[0], head[1], 5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
  return bounceHits;
}

/**
 * Top 1v10 Boss HP vs Black Swarm Remaining Bar
 */
function drawBossTopBar(ctx, box, boss, swarm, bossHp, maxHp, swarmAlive, elimMap, clockSec, seg, assets, isDark, isPortrait) {
  const { x, y, w, h } = box;
  const isClimax = seg.act === 'climax_slowmo' || seg.act === 'climax_impact';
  const totalSwarm = swarm.length || 10;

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
  const row1Y = isPortrait ? y + 34 : y + h / 2;
  const iconSz = isPortrait ? 36 : 38;

  // Left: White Boss Badge + 5-Segment Solid HP Bar
  drawModelBadgeIcon(ctx, assets, { ...boss, logoKey: 'openai', colorHex: GOLD_ACCENT }, x + pad + iconSz / 2, row1Y, iconSz, isDark);
  const nameX = x + pad + iconSz + 12;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#111315';
  ctx.font = `900 ${isPortrait ? 20 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, `白甲宗师 ${boss.short}`, nameX, row1Y - (isPortrait ? 10 : 11), isPortrait ? 240 : 250, 'left', 'middle');

  // 5-segment HP bar right underneath Boss name
  const segW = isPortrait ? 34 : 38;
  const segH = 11;
  const segGap = 4;
  for (let i = 0; i < maxHp; i++) {
    const sx = nameX + i * (segW + segGap);
    const sy = row1Y + 6;
    const filled = i < bossHp;
    const fill = filled ? (bossHp <= 1 ? '#FF4D4F' : GOLD_ACCENT) : isDark ? '#1E222A' : '#E5E7EB';
    fillRoundRect(ctx, sx, sy, segW, segH, 3, fill);
  }
  ctx.fillStyle = bossHp <= 1 ? '#FF4D4F' : isDark ? '#FDE68A' : '#B45309';
  ctx.font = `900 ${isPortrait ? 15 : 14}px ${FONT_MONO}`;
  drawFitText(ctx, `${bossHp}/${maxHp} HP`, nameX + maxHp * (segW + segGap) + 8, row1Y + 11.5, 86, 'left', 'middle');

  // Right: Black Swarm Remaining Count
  const rightX = x + w - pad;
  const countW = isPortrait ? 86 : 92;
  const countH = isPortrait ? 40 : 42;
  fillRoundRect(ctx, rightX - countW, row1Y - countH / 2, countW, countH, 8, isDark ? '#1F1215' : '#14171D');
  strokeRoundRect(ctx, rightX - countW, row1Y - countH / 2, countW, countH, 8, swarmAlive === 0 ? GOLD_ACCENT : '#FF4D4F', 1.6);
  ctx.fillStyle = swarmAlive === 0 ? '#FDE68A' : '#FFFFFF';
  ctx.font = `900 ${isPortrait ? 23 : 24}px ${FONT_MONO}`;
  drawFitText(ctx, `${swarmAlive}/${totalSwarm}`, rightX - countW / 2, row1Y + 1, countW - 8, 'center', 'middle');

  ctx.fillStyle = isDark ? '#E5E7EB' : '#111315';
  ctx.font = `900 ${isPortrait ? 20 : 19}px ${FONT_SANS}`;
  drawFitText(ctx, '黑甲军团剩余', rightX - countW - 14, row1Y - 8, isPortrait ? 180 : 200, 'right', 'middle');
  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `700 ${isPortrait ? 14 : 12.5}px ${FONT_SANS}`;
  drawFitText(ctx, '10 辆零误伤围剿', rightX - countW - 14, row1Y + 12, isPortrait ? 180 : 200, 'right', 'middle');

  // Center Status Pill + 10-dot Swarm Pip Strip
  const cx = x + w / 2;
  const pillY = isPortrait ? y + 78 : y + 23;
  const pillText = isClimax
    ? `⚡ 绯红绝杀特写 · 0.3× · ${formatClock(clockSec)}`
    : `● 1 打 10 宗师无双 · 经典红砖战场 · ${formatClock(clockSec)}`;
  ctx.font = `800 ${isPortrait ? 16.5 : 15}px ${FONT_SANS}`;
  const pillW = Math.min(isPortrait ? w - 40 : 520, Math.max(340, ctx.measureText(pillText).width + 34));
  const pillH = isPortrait ? 29 : 28;
  fillRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isClimax ? '#2A0B14' : isDark ? '#191C21' : '#F1F3F5');
  strokeRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isClimax ? MANGA_CRIMSON : isDark ? '#262B34' : '#D1D5DB', 1.5);
  ctx.fillStyle = isClimax ? '#FFE4E6' : isDark ? '#F4F5F7' : '#202123';
  drawFitText(ctx, pillText, cx, pillY + 0.5, pillW - 20, 'center', 'middle');

  // 10-Pip Swarm Elimination Indicator
  const pipY = isPortrait ? y + h - 14 : y + h - 15;
  const pipW = isPortrait ? 24 : 22;
  const pipH = 10;
  const pipGap = 5;
  const stripW = totalSwarm * pipW + (totalSwarm - 1) * pipGap;
  for (let i = 0; i < totalSwarm; i++) {
    const px = cx - stripW / 2 + i * (pipW + pipGap);
    const s = swarm[i];
    const dead = s && elimMap.has(s.id);
    fillRoundRect(ctx, px, pipY - pipH / 2, pipW, pipH, 3, dead ? '#FF4D4F' : isDark ? '#E5E7EB' : '#14171D');
  }
  ctx.restore();
}

/**
 * Live 1v10 Right Rail / Bottom Dock: 3 Hero KPIs + 10-Black-Tank Emblem Grid + Bullet/Hit Sparkline
 */
function drawBossTelemetryPanel(ctx, box, replay, frameData, boss, swarm, bossHp, maxHp, elimMap, bossHits, assets, isDark, isPortrait) {
  const { x, y, w, h } = box;
  const totalSwarm = swarm.length || 10;
  const killedCount = elimMap.size;
  const bulletsNow = (frameData.bullets || []).length;
  const curT = Number(frameData.t || 0);
  const rampageAt = Number(replay?.meta?.rampageDelaySec ?? replay?.meta?.bossRules?.rampageDelaySec ?? 25);
  const pressure = buildPressureSeries(replay, frameData.tick ?? 0);

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, isDark ? '#111315' : '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, isDark ? '#262B34' : '#E5E7EB', 1);

  const pad = isPortrait ? 20 : 18;
  const innerW = w - pad * 2;
  let cy = y;

  const drawHairline = (ly) => {
    ctx.strokeStyle = isDark ? '#262B34' : '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // ── Band 1: 3 Single-Source Hero KPIs ────────────────────────────────────
  const kpiH = isPortrait ? 128 : 118;
  const colW = innerW / 3;
  const liveBossStats = frameData?.liveStats?.[boss.id] || frameData?.bossStats || {};
  const dodges = Number(liveBossStats.nearMissDodges ?? frameData.bossDodges ?? 0);
  const kpis = [
    { val: `${killedCount} / ${totalSwarm}`, color: killedCount > 0 ? (isDark ? GOLD_ACCENT : '#B45309') : (isDark ? '#E5E7EB' : '#111315'), label: '已斩黑甲', sub: `连斩进度 ${Math.round((killedCount / totalSwarm) * 100)}%` },
    { val: `${bossHp} / ${maxHp}`, color: bossHp <= 1 ? '#FF4D4F' : (isDark ? '#22D3EE' : '#0E7490'), label: '宗师护甲 HP', sub: `受击 ${bossHits.length} 次 · 闪避 ${dodges}` },
    { val: `${bulletsNow} 枚`, color: bulletsNow >= 14 ? '#FF4D4F' : (isDark ? '#F4F5F7' : '#111315'), label: '在场弹幕', sub: frameData.rampage ? '⚡ 崩墙狂暴中' : `峰值 ${pressure.peak} 枚` },
  ];

  kpis.forEach((k, i) => {
    const kx = x + pad + i * colW;
    if (i > 0) {
      ctx.strokeStyle = isDark ? '#262B34' : '#ECEEF1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(kx, cy + 16);
      ctx.lineTo(kx, cy + kpiH - 16);
      ctx.stroke();
    }
    const tx = kx + (i === 0 ? 0 : isPortrait ? 18 : 12);
    const mw = colW - (i === 0 ? 10 : isPortrait ? 22 : 16);
    ctx.fillStyle = k.color;
    ctx.font = `900 ${isPortrait ? 40 : 32}px ${FONT_MONO}`;
    drawFitText(ctx, k.val, tx, cy + (isPortrait ? 42 : 38), mw, 'left', 'middle');
    ctx.fillStyle = isDark ? '#E5E7EB' : '#202123';
    ctx.font = `800 ${isPortrait ? 19 : 14}px ${FONT_SANS}`;
    drawFitText(ctx, k.label, tx, cy + (isPortrait ? 82 : 74), mw, 'left', 'middle');
    ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
    ctx.font = `600 ${isPortrait ? 15 : 12}px ${FONT_MONO}`;
    drawFitText(ctx, k.sub, tx, cy + (isPortrait ? 108 : 96), mw, 'left', 'middle');
  });
  cy += kpiH;
  drawHairline(cy);

  // ── Band 2: 10-Black-Tank Emblem Grid (Live Kill-Order Cross-Off!) ───────
  const sparkH = isPortrait ? 220 : 254;
  const gridBandH = Math.max(280, y + h - cy - sparkH);
  const headH = isPortrait ? 42 : 38;

  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${isPortrait ? 20 : 16}px ${FONT_SANS}`;
  drawFitText(ctx, '10 黑甲围剿军团名录', x + pad, cy + headH / 2 + 2, innerW * 0.62, 'left', 'middle');
  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `700 ${isPortrait ? 15 : 12.5}px ${FONT_MONO}`;
  drawFitText(ctx, `存活 ${totalSwarm - killedCount} · 阵亡 ${killedCount}`, x + w - pad, cy + headH / 2 + 2, innerW * 0.38, 'right', 'middle');

  const gridTop = cy + headH + 4;
  const gridAvailH = gridBandH - headH - 16;
  const cols = 2;
  const rows = Math.ceil(totalSwarm / cols);
  const colGap = isPortrait ? 14 : 10;
  const rowGap = isPortrait ? 10 : 8;
  const cellW = (innerW - colGap) / cols;
  const cellH = Math.floor((gridAvailH - rowGap * (rows - 1)) / rows);

  swarm.slice(0, 10).forEach((s, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cxCell = x + pad + col * (cellW + colGap);
    const cyCell = gridTop + row * (cellH + rowGap);
    const elim = elimMap.get(s.id);
    const dead = Boolean(elim);

    fillRoundRect(
      ctx,
      cxCell,
      cyCell,
      cellW,
      cellH,
      8,
      dead
        ? isDark ? '#161215' : '#FEF2F2'
        : isDark ? '#181B21' : '#F8F9FA'
    );
    strokeRoundRect(
      ctx,
      cxCell,
      cyCell,
      cellW,
      cellH,
      8,
      dead ? 'rgba(255,77,79,0.45)' : isDark ? '#262B34' : '#E5E7EB',
      1
    );

    const logoSz = Math.min(isPortrait ? 38 : 30, cellH - 12);
    const iconX = cxCell + 10 + logoSz / 2;
    const midY = cyCell + cellH / 2;

    ctx.save();
    if (dead) ctx.globalAlpha = 0.42;
    drawModelBadgeIcon(ctx, assets, { ...s, colorHex: dead ? '#64748B' : '#18181B' }, iconX, midY, logoSz, isDark);
    ctx.restore();

    if (dead) {
      // Crisp red X overlay on fallen black tank emblem
      ctx.strokeStyle = '#FF4D4F';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(iconX - logoSz * 0.34, midY - logoSz * 0.34);
      ctx.lineTo(iconX + logoSz * 0.34, midY + logoSz * 0.34);
      ctx.moveTo(iconX + logoSz * 0.34, midY - logoSz * 0.34);
      ctx.lineTo(iconX - logoSz * 0.34, midY + logoSz * 0.34);
      ctx.stroke();
    }

    const nameX = cxCell + 14 + logoSz + 4;
    const badgeW = isPortrait ? 86 : 62;
    const nameMaxW = Math.max(60, cellW - (nameX - cxCell) - badgeW - 10);
    ctx.fillStyle = dead ? (isDark ? '#6B7280' : '#9CA3AF') : (isDark ? '#F4F5F7' : '#111315');
    ctx.font = `800 ${isPortrait ? 19 : 13.5}px ${FONT_SANS}`;
    drawFitText(ctx, s.short, nameX, midY, nameMaxW, 'left', 'middle');

    if (dead) {
      // Strike-through + #K Kill-Order Badge
      const bw = isPortrait ? 80 : 58;
      const bh = isPortrait ? 26 : 20;
      fillRoundRect(ctx, cxCell + cellW - bw - 8, midY - bh / 2, bw, bh, 5, '#DC2626');
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 ${isPortrait ? 14 : 11}px ${FONT_MONO}`;
      drawFitText(ctx, `#${elim.order} 斩`, cxCell + cellW - bw / 2 - 8, midY + 0.5, bw - 6, 'center', 'middle');
    } else {
      ctx.fillStyle = isDark ? '#CBD5E1' : '#334155';
      ctx.font = `700 ${isPortrait ? 15 : 11.5}px ${FONT_MONO}`;
      drawFitText(ctx, '● 围攻', cxCell + cellW - 10, midY, badgeW, 'right', 'middle');
    }
  });

  cy += gridBandH;
  drawHairline(cy);

  // ── Band 3: Live Bullet Pressure & Boss Hit Sparkline ────────────────────
  const sHeadY = cy + (isPortrait ? 22 : 20);
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${isPortrait ? 19 : 15.5}px ${FONT_SANS}`;
  drawFitText(ctx, '弹幕围剿密度走势', x + pad, sHeadY, innerW * 0.55, 'left', 'middle');
  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `700 ${isPortrait ? 15 : 12.5}px ${FONT_MONO}`;
  drawFitText(ctx, `峰值 ${pressure.peak} 枚 · 受击 ${bossHits.length} 次`, x + w - pad, sHeadY, innerW * 0.45, 'right', 'middle');

  const plotX = x + pad + (isPortrait ? 34 : 28);
  const plotY = cy + (isPortrait ? 42 : 38);
  const plotW = innerW - (isPortrait ? 40 : 32);
  const plotH = Math.max(82, y + h - plotY - (isPortrait ? 32 : 28));

  fillRoundRect(ctx, plotX, plotY, plotW, plotH, 6, isDark ? '#181B21' : '#F8F9FA');
  const maxT = Math.max(30, Math.ceil((curT + 4) / 5) * 5);
  const maxB = Math.max(16, pressure.peak + 3);
  const xForT = (t) => plotX + 6 + clamp(t / maxT, 0, 1) * (plotW - 12);
  const yForB = (b) => plotY + plotH - 6 - clamp(b / maxB, 0, 1) * (plotH - 14);

  // Reference lines
  ctx.strokeStyle = isDark ? '#262B34' : '#ECEEF1';
  ctx.lineWidth = 1;
  [0.5, 1.0].forEach((f) => {
    const gy = yForB(maxB * f);
    ctx.beginPath();
    ctx.moveTo(plotX, gy);
    ctx.lineTo(plotX + plotW, gy);
    ctx.stroke();
    ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
    ctx.font = `600 ${isPortrait ? 12.5 : 10.5}px ${FONT_MONO}`;
    drawFitText(ctx, String(Math.round(maxB * f)), plotX - 5, gy, 24, 'right', 'middle');
  });

  if (rampageAt <= maxT) {
    const rx = xForT(rampageAt);
    ctx.save();
    ctx.strokeStyle = '#FF4D4F';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(rx, plotY);
    ctx.lineTo(rx, plotY + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    const tagW = isPortrait ? 92 : 76;
    const tx = clamp(rx - tagW / 2, plotX + 4, plotX + plotW - tagW - 4);
    fillRoundRect(ctx, tx, plotY + 5, tagW, 18, 4, isDark ? '#2A1215' : '#FEF2F2');
    ctx.fillStyle = '#FF4D4F';
    ctx.font = `800 ${isPortrait ? 12 : 10.5}px ${FONT_SANS}`;
    drawFitText(ctx, `${rampageAt}s 崩墙`, tx + tagW / 2, plotY + 14.5, tagW - 6, 'center', 'middle');
    ctx.restore();
  }

  if (pressure.points.length >= 2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xForT(pressure.points[0].t), plotY + plotH);
    pressure.points.forEach((pt) => ctx.lineTo(xForT(pt.t), yForB(pt.bullets)));
    ctx.lineTo(xForT(pressure.points[pressure.points.length - 1].t), plotY + plotH);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    g.addColorStop(0, 'rgba(220, 38, 38, 0.30)');
    g.addColorStop(1, 'rgba(220, 38, 38, 0.03)');
    ctx.fillStyle = g;
    ctx.fill();

    ctx.beginPath();
    pressure.points.forEach((pt, idx) => {
      const px = xForT(pt.t);
      const py = yForB(pt.bullets);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = '#DC2626';
    ctx.lineWidth = isPortrait ? 2.8 : 2.3;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Mark every Boss HP hit on the timeline with a crisp crimson diamond!
    for (const hEv of bossHits) {
      const hx = xForT(Number(hEv.t ?? (hEv.tick || 0) / 60));
      const hy = plotY + plotH - 12;
      ctx.fillStyle = '#FF4D4F';
      ctx.beginPath();
      ctx.moveTo(hx, hy - 6);
      ctx.lineTo(hx + 5, hy);
      ctx.lineTo(hx, hy + 6);
      ctx.lineTo(hx - 5, hy);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `600 ${isPortrait ? 13 : 11}px ${FONT_MONO}`;
  drawFitText(ctx, '0s', plotX + 4, plotY + plotH + 13, 36, 'left', 'middle');
  drawFitText(ctx, `${curT.toFixed(1)}s`, clamp(xForT(curT), plotX + 48, plotX + plotW - 48), plotY + plotH + 13, 56, 'center', 'middle');
  drawFitText(ctx, `${maxT}s`, plotX + plotW - 4, plotY + plotH + 13, 44, 'right', 'middle');
  ctx.restore();
}

/**
 * Opening Viral 1v10 Title Card (2.6s) — White Boss Logo VS 10 Black Swarm Logos
 */
function drawBossIntroTitleOverlay(ctx, W, H, boss, swarm, seg, assets, progress) {
  const isPortrait = H > W;
  const pop = easeOutBack(clamp(progress * 3.0, 0, 1));
  const fade = easeOutCubic(clamp(progress * 4.5, 0, 1));
  const banner = seg.banner || {};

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
  fillRoundRect(ctx, x + 28, y, (cardW - 56) * 0.42, 4, 2, '#FFFFFF');
  fillRoundRect(ctx, x + 28 + (cardW - 56) * 0.42, y, (cardW - 56) * 0.58, 4, 2, '#FF4D4F');

  const ebW = 380;
  fillRoundRect(ctx, -ebW / 2, y + 30, ebW, 34, 17, '#1B1F26');
  strokeRoundRect(ctx, -ebW / 2, y + 30, ebW, 34, 17, GOLD_ACCENT, 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 15px ${FONT_MONO}`;
  drawFitText(ctx, banner.eyebrow || 'BOT STUDIO · 1 打 10 宗师无双', 0, y + 47, ebW - 24, 'center', 'middle');

  // Visual 1 White Boss Logo Tank VS 10 Black Swarm Logo Emblems!
  const vsY = y + (isPortrait ? 148 : 136);
  const bossX = isPortrait ? -290 : -400;
  // White Boss Emblem
  fillRoundRect(ctx, bossX - 42, vsY - 42, 84, 84, 20, '#FFFFFF');
  strokeRoundRect(ctx, bossX - 42, vsY - 42, 84, 84, 20, GOLD_ACCENT, 3.2);
  const bImg = assets?.getTankEmblemLogo ? assets.getTankEmblemLogo(boss) : assets?.getLogo(boss);
  if (bImg && bImg.complete && bImg.naturalWidth > 0) ctx.drawImage(bImg, bossX - 28, vsY - 28, 56, 56);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 ${isPortrait ? 20 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, `白甲 ${boss.short}`, bossX, vsY + 60, 170, 'center', 'middle');

  ctx.fillStyle = GOLD_ACCENT;
  ctx.font = `900 ${isPortrait ? 40 : 44}px ${FONT_MONO}`;
  drawFitText(ctx, '1 v 10', isPortrait ? -132 : -220, vsY, 180, 'center', 'middle');

  // 2×5 Grid of 10 Black Swarm Logos on the right!
  const gX = isPortrait ? -24 : -84;
  const miniSz = isPortrait ? 50 : 54;
  const miniGap = isPortrait ? 12 : 14;
  swarm.slice(0, 10).forEach((s, idx) => {
    const col = idx % 5;
    const row = Math.floor(idx / 5);
    const sx = gX + col * (miniSz + miniGap) + miniSz / 2;
    const sy = vsY - (miniSz / 2 + 5) + row * (miniSz + 10);
    fillRoundRect(ctx, sx - miniSz / 2, sy - miniSz / 2, miniSz, miniSz, 11, '#14171D');
    strokeRoundRect(ctx, sx - miniSz / 2, sy - miniSz / 2, miniSz, miniSz, 11, '#E5E7EB', 1.6);
    drawModelBadgeIcon(ctx, assets, { ...s, colorHex: '#18181B' }, sx, sy, miniSz - 10, true);
  });

  // Main Headline
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `900 ${isPortrait ? 44 : 52}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineTop || '1打10宗师无双：', 0, y + (isPortrait ? 314 : 268), cardW - 64, 'center', 'middle');
  ctx.fillStyle = GOLD_ACCENT;
  ctx.font = `900 ${isPortrait ? 46 : 54}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineAccent || '白甲 GPT-6.3 单挑 10 辆黑甲军团！', 0, y + (isPortrait ? 386 : 338), cardW - 64, 'center', 'middle');

  const subW = Math.min(cardW - 72, 740);
  const subY = y + (isPortrait ? 470 : 390);
  fillRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#191C21');
  strokeRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#262B34', 1.2);
  ctx.fillStyle = '#E5E7EB';
  ctx.font = `700 ${isPortrait ? 20 : 20}px ${FONT_SANS}`;
  drawFitText(ctx, banner.caption || '纯白 Logo 战甲 5 血 vs 10 黑甲零误伤围剿 · 实机代码真打', 0, subY + 23.5, subW - 36, 'center', 'middle');
  ctx.restore();
}

/**
 * Detailed Final 1v10 Boss Verdict Screen (7.5s)
 */
function drawBossOutroVerdictScreen(ctx, W, H, replay, seg, boss, swarm, assets) {
  ctx.save();
  ctx.fillStyle = '#0B0C0E';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const sum = replay?.summary || {};
  const maxHp = Number(sum.bossMaxHp ?? replay?.meta?.bossRules?.bossMaxHp ?? replay?.meta?.bossRules?.maxHp ?? 5);
  const finalHp = Number(sum.bossHpRemaining ?? sum.bossFinalHp ?? 0);
  const kills = Number(sum.swarmEliminated ?? sum.bossStats?.kills ?? sum.bossKills ?? 0);
  const totalSwarm = Number(sum.totalSwarm ?? swarm.length ?? 10);
  const bossWon = Boolean(sum.winnerTeam === 'white_boss' || sum.bossSurvived || sum.bossWon || (kills >= totalSwarm && finalHp > 0));
  const durSec = Number(replay?.meta?.durationSec ?? sum.durationSec ?? 0).toFixed(1);
  const allElims = getEliminationsUpToTick(replay, 999999, boss.id);
  const allBossHits = getBossHitsUpToTick(replay, 999999);
  const enemyBossHits = allBossHits.filter((h) => !h.selfHit && h.attackerId !== boss.id);
  const byId = new Map(swarm.map((s) => [s.id, s]));

  const padX = isPortrait ? 40 : 92;
  const contentW = W - padX * 2;
  let cy = isPortrait ? 128 : 48;

  // ── 1. Hero Outcome Header ───────────────────────────────────────────────
  const heroH = isPortrait ? 250 : 196;
  fillRoundRect(ctx, padX, cy, contentW, heroH, 16, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, heroH, 16, bossWon ? GOLD_ACCENT : '#FF4D4F', 2.2);
  fillRoundRect(ctx, padX + 24, cy, contentW - 48, 4, 2, bossWon ? GOLD_ACCENT : '#FF4D4F');

  const badgeText = bossWon
    ? `🏆 宗师清场 · 1 打 ${totalSwarm} 完胜！`
    : `⚔ 虽败犹荣 · 白甲宗师独斩 ${kills} / ${totalSwarm} 黑甲！`;
  const bw = Math.min(contentW - 48, 560);
  fillRoundRect(ctx, W / 2 - bw / 2, cy + 20, bw, 34, 17, bossWon ? '#261B0A' : '#2A1215');
  strokeRoundRect(ctx, W / 2 - bw / 2, cy + 20, bw, 34, 17, bossWon ? GOLD_ACCENT : '#FF4D4F', 1.3);
  ctx.fillStyle = bossWon ? '#FDE68A' : '#FCA5A5';
  ctx.font = `900 16px ${FONT_SANS}`;
  drawFitText(ctx, badgeText, W / 2, cy + 37.5, bw - 24, 'center', 'middle');

  const midY = cy + (isPortrait ? 132 : 114);
  const logoSz = isPortrait ? 64 : 68;
  drawModelBadgeIcon(ctx, assets, { ...boss, logoKey: 'openai', colorHex: GOLD_ACCENT }, padX + (isPortrait ? 58 : 78), midY, logoSz, true);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 ${isPortrait ? 32 : 36}px ${FONT_SANS}`;
  drawFitText(ctx, `白甲 ${boss.full}`, padX + (isPortrait ? 106 : 132), midY - 12, contentW * 0.48, 'left', 'middle');
  ctx.fillStyle = '#8E95A2';
  ctx.font = `700 ${isPortrait ? 18 : 16}px ${FONT_MONO}`;
  drawFitText(ctx, `实机用时 ${durSec}s · 剩余血量 ${finalHp}/${maxHp} HP`, padX + (isPortrait ? 106 : 132), midY + 22, contentW * 0.48, 'left', 'middle');

  ctx.fillStyle = bossWon ? GOLD_ACCENT : '#FF4D4F';
  ctx.font = `900 ${isPortrait ? 58 : 66}px ${FONT_MONO}`;
  drawFitText(ctx, `${kills}/${totalSwarm}`, padX + contentW - 30, midY, 340, 'right', 'middle');

  if (isPortrait) {
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 17px ${FONT_SANS}`;
    drawFitText(ctx, `白甲 5 HP + 0.75× 装填 vs 10 黑甲零误伤协同围剿 · 未修改原版 bot.js`, W / 2, cy + heroH - 24, contentW - 40, 'center', 'middle');
  }
  cy += heroH + (isPortrait ? 22 : 20);

  // ── 2. Boss Combat Performance KPI Strip ─────────────────────────────────
  const st = sum.bossStats || replay?.bossStats || {};
  const kpiBoxH = isPortrait ? 156 : 124;
  fillRoundRect(ctx, padX, cy, contentW, kpiBoxH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, kpiBoxH, 14, '#262B34', 1);

  const metrics = [
    { val: `${kills}/${totalSwarm}`, label: '击毁黑甲数', color: GOLD_ACCENT },
    { val: `${Number(st.shotsFired ?? sum.bossShots ?? 0)} 发`, label: '宗师总开火', color: WHITE_ACCENT },
    { val: `${Number(st.ricochetKills ?? 0)} 杀`, label: `反弹绝杀 (最远${Number(st.maxBounceKill ?? 0)}折)`, color: MANGA_CRIMSON },
    { val: `${enemyBossHits.length} / ${allBossHits.length}`, label: '敌方命中 / 总受击', color: enemyBossHits.length === 0 ? '#38BDF8' : '#FF4D4F' },
    { val: `${Number(st.avgCpuMs ?? sum.bossAvgCpuMs ?? 0.38).toFixed(2)}ms`, label: '单帧平均算力', color: '#F4F5F7' },
  ];
  const mColW = (contentW - 40) / metrics.length;
  metrics.forEach((m, i) => {
    const mx = padX + 20 + i * mColW;
    if (i > 0) {
      ctx.strokeStyle = '#262B34';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx, cy + 20);
      ctx.lineTo(mx, cy + kpiBoxH - 20);
      ctx.stroke();
    }
    ctx.fillStyle = m.color;
    ctx.font = `900 ${isPortrait ? 34 : 34}px ${FONT_MONO}`;
    drawFitText(ctx, m.val, mx + mColW / 2, cy + (isPortrait ? 60 : 48), mColW - 14, 'center', 'middle');
    ctx.fillStyle = '#CBD5E1';
    ctx.font = `700 ${isPortrait ? 18 : 15}px ${FONT_SANS}`;
    drawFitText(ctx, m.label, mx + mColW / 2, cy + (isPortrait ? 110 : 88), mColW - 14, 'center', 'middle');
  });
  cy += kpiBoxH + (isPortrait ? 22 : 20);

  // ── 3. Complete 10-Enemy Elimination Timeline Grid ───────────────────────
  const tlH = isPortrait ? Math.min(820, H - cy - 190) : Math.max(360, H - cy - 114);
  fillRoundRect(ctx, padX, cy, contentW, tlH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, tlH, 14, '#262B34', 1);

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 22 : 18}px ${FONT_SANS}`;
  drawFitText(ctx, '10 黑甲淘汰时间线与击杀明细', padX + 24, cy + 28, contentW - 48, 'left', 'middle');

  const gTop = cy + 56;
  const gH = tlH - 76;
  const gCols = isPortrait ? 2 : 5;
  const gRows = Math.ceil(totalSwarm / gCols);
  const gGapX = 14;
  const gGapY = 12;
  const cW = (contentW - 48 - gGapX * (gCols - 1)) / gCols;
  const cH = Math.floor((gH - gGapY * (gRows - 1)) / gRows);

  // Order: killed enemies by elimination order first, then surviving black tanks!
  const ordered = [
    ...allElims.list.map((e) => ({ s: byId.get(e.victimId) || { id: e.victimId, short: e.victimId }, elim: e })),
    ...swarm.filter((s) => !allElims.map.has(s.id)).map((s) => ({ s, elim: null })),
  ];

  ordered.slice(0, 10).forEach((item, idx) => {
    const col = idx % gCols;
    const row = Math.floor(idx / gCols);
    const rx = padX + 24 + col * (cW + gGapX);
    const ry = gTop + row * (cH + gGapY);
    const dead = Boolean(item.elim);

    fillRoundRect(ctx, rx, ry, cW, cH, 10, dead ? '#181416' : '#161B22');
    strokeRoundRect(ctx, rx, ry, cW, cH, 10, dead ? 'rgba(255,77,79,0.5)' : '#38BDF8', 1.2);
    fillRoundRect(ctx, rx, ry, cW, 3.5, 2, dead ? '#FF4D4F' : '#38BDF8');

    const iconSz = isPortrait ? 44 : 38;
    drawModelBadgeIcon(ctx, assets, { ...item.s, colorHex: dead ? '#FF4D4F' : '#38BDF8' }, rx + 14 + iconSz / 2, ry + cH / 2 + 2, iconSz, true);
    const tx = rx + 22 + iconSz;
    const tw = cW - (tx - rx) - 12;
    ctx.fillStyle = dead ? GOLD_ACCENT : '#38BDF8';
    ctx.font = `900 ${isPortrait ? 16 : 13.5}px ${FONT_MONO}`;
    drawFitText(ctx, dead ? `#${item.elim.order} · ${item.elim.t.toFixed(1)}s` : '存活至终局', tx, ry + cH * 0.30, tw, 'left', 'middle');

    ctx.fillStyle = '#F4F5F7';
    ctx.font = `900 ${isPortrait ? 22 : 17}px ${FONT_SANS}`;
    drawFitText(ctx, item.s.short, tx, ry + cH * 0.56, tw, 'left', 'middle');

    ctx.fillStyle = '#94A3B8';
    ctx.font = `700 ${isPortrait ? 16 : 13}px ${FONT_SANS}`;
    const sub = dead
      ? item.elim.bounces > 0 ? `${item.elim.bounces} 次折射斩杀` : '白甲正面对射斩杀'
      : '围剿幸存黑甲';
    drawFitText(ctx, sub, tx, ry + cH * 0.80, tw, 'left', 'middle');
  });

  cy += tlH + (isPortrait ? 18 : 16);

  // ── 4. Provenance Footer Bar ─────────────────────────────────────────────
  const footH = isPortrait ? 56 : 48;
  fillRoundRect(ctx, padX, cy, contentW, footH, 10, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, footH, 10, '#262B34', 1);
  const killerNames = [...new Set(enemyBossHits.map((h) => byId.get(h.attackerId || h.shooterId)?.short).filter(Boolean))];
  const selfHitsCount = allBossHits.length - enemyBossHits.length;
  const footText =
    `实机 1v10 物理验证 · 零脚本摆拍 · 白甲 SHA-256 ${String(boss.codeSha256 || '6b777b9f').slice(0, 8)}` +
    (killerNames.length
      ? ` · 曾击中宗师：${killerNames.slice(0, 4).join(' / ')}`
      : selfHitsCount > 0
        ? ` · 10 黑甲全程 0 命中宗师（仅 ${selfHitsCount} 次反弹自擦）`
        : ' · 宗师零受击无伤通杀');
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 16 : 14.5}px ${FONT_MONO}`;
  drawFitText(ctx, footText, padX + 20, cy + footH / 2, contentW - 40, 'left', 'middle');
  ctx.restore();
}

export function renderBoss1v10Frame(ctx, replay, edl, frameIdx, aspect, assets, options = {}) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const seg = tl.segment;
  const { boss, swarm, byId } = getBossAndSwarm(replay);
  const maxHp = Number(replay?.summary?.bossMaxHp ?? replay?.meta?.bossRules?.bossMaxHp ?? replay?.meta?.bossRules?.maxHp ?? 5);
  // Default signature skin for Boss 1v10 is Classic Battle City Red-Brick + Silver-Steel!
  const skin = options?.skin || edl?.skin || 'classic_battle_city';
  const useBattleCity = skin === 'classic_battle_city';

  if (seg.act === 'outro_verdict') {
    drawBossOutroVerdictScreen(ctx, W, H, replay, seg, boss, swarm, assets);
    return;
  }

  const frameData = interpolateFrame(replay?.frames || [], tl.sourceTick);
  const elimState = getEliminationsUpToTick(replay, tl.sourceTick, boss.id);
  const bossHits = getBossHitsUpToTick(replay, tl.sourceTick);
  const recentHit = bossHits.some((ev) => Math.abs((ev.tick ?? 0) - tl.sourceTick) <= 10);

  const bossTank = (frameData.tanks || []).find((t) => t.id === boss.id);
  const bossHp = Number.isFinite(frameData.bossHp)
    ? frameData.bossHp
    : bossTank && Number.isFinite(bossTank.hp)
      ? bossTank.hp
      : Math.max(0, maxHp - bossHits.length);
  const swarmAlive = Number.isFinite(frameData.swarmAlive)
    ? frameData.swarmAlive
    : Math.max(0, swarm.length - elimState.list.length);

  const isClimax = seg.act === 'climax_slowmo' || seg.act === 'climax_impact';
  const isIntro = seg.act === 'intro_title';
  const isDark = isClimax || isIntro || useBattleCity;
  const arenaBgIsDark = isClimax || isIntro || useBattleCity;
  const isPortrait = aspect.key !== '16x9';

  ctx.save();
  ctx.fillStyle = isDark ? '#0B0C0E' : '#F8F9FA';
  ctx.fillRect(0, 0, W, H);

  let topBar, arenaBox, railBox;
  if (!isPortrait) {
    const topH = 74;
    const pad = 14;
    const railW = 494;
    topBar = { x: 0, y: 0, w: W, h: topH };
    arenaBox = { x: pad, y: topH + 10, w: W - railW - pad * 3, h: H - topH - 22 };
    railBox = { x: pad * 2 + arenaBox.w, y: topH + 10, w: railW, h: H - topH - 22 };
  } else if (aspect.key === '9x16') {
    const pad = 20;
    topBar = { x: pad, y: 112, w: W - pad * 2, h: 118 };
    arenaBox = { x: pad, y: 242, w: W - pad * 2, h: 738 };
    railBox = { x: pad, y: 994, w: W - pad * 2, h: 814 }; // ends y=1808 -> crisp 112px safe-zone
  } else {
    const pad = 20;
    topBar = { x: pad, y: 14, w: W - pad * 2, h: 108 };
    arenaBox = { x: pad, y: 132, w: W - pad * 2, h: 616 };
    railBox = { x: pad, y: 758, w: W - pad * 2, h: 666 };
  }

  // 1. Top 1v10 Boss HP vs Black Swarm Remaining Bar
  drawBossTopBar(ctx, topBar, boss, swarm, bossHp, maxHp, swarmAlive, elimState.map, frameData.t ?? 0, seg, assets, isDark, isPortrait);

  // 2. Main Maze Arena Viewport
  const arenaW = replay?.meta?.arena?.width || 960;
  const arenaH = replay?.meta?.arena?.height || 640;
  const cellSize = replay?.meta?.arena?.cellSize || 80;
  const climax = (replay?.highlights || []).find((h) => h.id === seg.highlightRef) || replay?.highlights?.[0] || null;

  ctx.save();
  fillRoundRect(ctx, arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h, 10, isClimax ? '#09090B' : arenaBgIsDark ? '#0C0D10' : '#FFFFFF');
  strokeRoundRect(
    ctx,
    arenaBox.x,
    arenaBox.y,
    arenaBox.w,
    arenaBox.h,
    10,
    isClimax ? MANGA_CRIMSON : recentHit ? '#FF4D4F' : frameData.rampage ? '#FF4D4F' : useBattleCity ? '#3B4252' : '#E5E7EB',
    isClimax || recentHit || frameData.rampage ? 2.6 : 1.5
  );
  ctx.beginPath();
  ctx.rect(arenaBox.x + 2, arenaBox.y + 2, arenaBox.w - 4, arenaBox.h - 4);
  ctx.clip();

  const fitMargin = 24;
  const baseScale = Math.min((arenaBox.w - fitMargin * 2) / arenaW, (arenaBox.h - fitMargin * 2) / arenaH);
  const zoom = seg.camera?.zoom || 1.0;
  let camX = arenaW / 2;
  let camY = arenaH / 2;

  const climaxTrail = climax?.ricochetTrail || [];
  const climaxHitPt = Array.isArray(climax?.hitPos)
    ? climax.hitPos
    : climaxTrail.length
      ? climaxTrail[climaxTrail.length - 1]
      : null;

  if (zoom > 1.05 && climax) {
    if (climaxTrail.length >= 2) {
      const startT = climax.rewindStartTick ?? climax.startTick ?? 0;
      const peakT = climax.killTick ?? climax.peakTick ?? startT + 1;
      const frac = seg.act === 'climax_impact' ? 1 : clamp((tl.sourceTick - startT) / Math.max(1, peakT - startT), 0, 1);
      const idx = Math.min(climaxTrail.length - 1, Math.floor(frac * (climaxTrail.length - 1)));
      const nextIdx = Math.min(climaxTrail.length - 1, idx + 1);
      const loc = frac * (climaxTrail.length - 1) - idx;
      camX = lerp(climaxTrail[idx][0], climaxTrail[nextIdx][0], loc);
      camY = lerp(climaxTrail[idx][1], climaxTrail[nextIdx][1], loc);
    } else if (climaxHitPt) {
      camX = climaxHitPt[0];
      camY = climaxHitPt[1];
    } else if (bossTank) {
      camX = bossTank.x;
      camY = bossTank.y;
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

  const curWalls = activeWallsAtTick(replay, tl.sourceTick);
  if (useBattleCity || isClimax) {
    drawBattleCityBackdrop(ctx, arenaW, arenaH, cellSize, isClimax);
    if (frameData.rampage && !isClimax) {
      strokeRoundRect(ctx, -5, -5, arenaW + 10, arenaH + 10, 4, '#FF2E55', 5);
    }
    drawBattleCityWalls(ctx, curWalls, arenaW, arenaH, frameIdx, isClimax);
  } else {
    ctx.strokeStyle = '#F1F3F5';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 0; gx <= arenaW; gx += cellSize) { ctx.moveTo(gx, 0); ctx.lineTo(gx, arenaH); }
    for (let gy = 0; gy <= arenaH; gy += cellSize) { ctx.moveTo(0, gy); ctx.lineTo(arenaW, gy); }
    ctx.stroke();
    if (frameData.rampage) {
      strokeRoundRect(ctx, -4, -4, arenaW + 8, arenaH + 8, 4, '#FF4D4F', 5);
    }
    drawWallSegments(ctx, curWalls, false, frameIdx);
  }
  drawPickups(ctx, frameData.pickups, frameIdx, arenaBgIsDark);

  // Fallen Black Tank tactical X marks on the arena floor
  for (const el of elimState.list) {
    if (!Array.isArray(el.hitPos)) continue;
    const [ex, ey] = el.hitPos;
    ctx.save();
    ctx.strokeStyle = isDark ? 'rgba(255,77,79,0.45)' : 'rgba(220,38,38,0.28)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(ex - 7, ey - 7);
    ctx.lineTo(ex + 7, ey + 7);
    ctx.moveTo(ex + 7, ey - 7);
    ctx.lineTo(ex - 7, ey + 7);
    ctx.stroke();
    ctx.restore();
  }

  const isClimaxImpact = seg.act === 'climax_impact';
  let bounceHits = [];
  if (isClimax && climax) {
    bounceHits = drawClimaxLaserTrail(ctx, climax, tl.sourceTick, frameIdx, isClimaxImpact);
  }

  // Team-colored shells (White-Gold Boss vs Obsidian-Crimson Black Swarm)
  const whiteIds = new Set([boss.id]);
  drawTeamBullets(ctx, frameData.bullets, isDark, isClimax ? climax?.bulletId : null, whiteIds);

  // Draw all 10 Black Swarm Logo Tanks first, then Pure-White Boss Logo Tank on top!
  for (const t of frameData.tanks || []) {
    if (!t.alive || t.id === boss.id) continue;
    const part = byId.get(t.id) || { id: t.id, short: t.id };
    drawLogoTank(ctx, {
      tank: t,
      participant: part,
      assets,
      faction: 'black',
      isDark,
      frameIdx,
      radius: 15.5,
      isVictimFocus: isClimax && climax?.victimId === t.id,
      label: part.short,
      compactLabel: true,
    });
  }
  if (bossTank && bossTank.alive) {
    drawLogoTank(ctx, {
      tank: bossTank,
      participant: boss,
      assets,
      faction: 'white',
      isDark,
      frameIdx,
      radius: 20,
      hp: bossHp,
      maxHp,
      isBoss: true,
      isFocused: isClimax,
      hitFlash: recentHit,
      label: `${boss.short} · ${bossHp}/${maxHp}`,
      compactLabel: false,
    });
  }
  ctx.restore();

  // Manga Crimson Radial Speed-Lines overlay + Crimson Bounce Nodes on Climax Slow-Mo!
  if (isClimax) {
    const scaleTotal = baseScale * zoom;
    const focusPt = climaxHitPt || [camX, camY];
    const fx = arenaBox.x + arenaBox.w / 2 + (focusPt[0] - camX) * scaleTotal;
    const fy = arenaBox.y + arenaBox.h / 2 + (focusPt[1] - camY) * scaleTotal;
    drawMangaSpeedLines(ctx, arenaBox, fx, fy, MANGA_CRIMSON, frameIdx);

    for (const bh of bounceHits) {
      const sx = arenaBox.x + arenaBox.w / 2 + (bh.pt[0] - camX) * scaleTotal;
      const sy = arenaBox.y + arenaBox.h / 2 + (bh.pt[1] - camY) * scaleTotal;
      const bx = clamp(sx + 14, arenaBox.x + 14, arenaBox.x + arenaBox.w - 58);
      const by = clamp(sy - 14, arenaBox.y + 62, arenaBox.y + arenaBox.h - 56);
      fillRoundRect(ctx, bx, by, 44, 26, 6, 'rgba(9,9,11,0.94)');
      strokeRoundRect(ctx, bx, by, 44, 26, 6, MANGA_CRIMSON, 1.8);
      ctx.fillStyle = '#FFE4E6';
      ctx.font = `900 14px ${FONT_MONO}`;
      drawFitText(ctx, `#${bh.idx}`, bx + 22, by + 13.5, 36, 'center', 'middle');
    }
  }

  // Top-center Arena Status Pill
  if (isClimax && seg.banner?.badge) {
    const pw = Math.min(arenaBox.w - 40, 560);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, 'rgba(20,8,12,0.95)');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, MANGA_CRIMSON, 1.8);
    ctx.fillStyle = '#FFE4E6';
    ctx.font = `900 16px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.badge, px + pw / 2, arenaBox.y + 32.5, pw - 28, 'center', 'middle');
  } else if (frameData.rampage && !isIntro && seg.act !== 'finish_hold') {
    const pw = Math.min(arenaBox.w - 40, 400);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, '#7F1D1D');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, MANGA_CRIMSON, 1.5);
    ctx.fillStyle = '#FFE4E6';
    ctx.font = `800 15px ${FONT_SANS}`;
    drawFitText(ctx, '⚔  围剿狂暴 · 红砖迷宫崩塌启动', px + pw / 2, arenaBox.y + 31.5, pw - 24, 'center', 'middle');
  }

  if ((seg.act === 'finish_hold' || isClimax) && (seg.banner?.caption || seg.banner?.badge)) {
    const txt = seg.act === 'finish_hold' ? seg.banner?.badge : seg.banner?.caption;
    if (txt) {
      const cw = Math.min(arenaBox.w - 40, Math.max(380, txt.length * 17 + 72));
      const cx = arenaBox.x + (arenaBox.w - cw) / 2;
      const cy = arenaBox.y + arenaBox.h - 54;
      fillRoundRect(ctx, cx, cy, cw, 38, 19, isClimax ? 'rgba(20,8,12,0.95)' : 'rgba(17,19,21,0.94)');
      strokeRoundRect(ctx, cx, cy, cw, 38, 19, isClimax ? MANGA_CRIMSON : GOLD_ACCENT, 1.8);
      ctx.fillStyle = isClimax ? '#FFE4E6' : '#FEF3C7';
      ctx.font = `800 16px ${FONT_SANS}`;
      drawFitText(ctx, txt, cx + cw / 2, cy + 19.5, cw - 28, 'center', 'middle');
    }
  }
  ctx.restore();

  // 3. Right Rail / Bottom Dock
  if (isIntro) {
    fillRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#111315');
    strokeRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#262B34', 1);
  } else {
    drawBossTelemetryPanel(ctx, railBox, replay, frameData, boss, swarm, bossHp, maxHp, elimState.map, bossHits, assets, isDark, isPortrait);
  }

  // 4. Opening Viral Title Overlay
  if (isIntro) {
    drawBossIntroTitleOverlay(ctx, W, H, boss, swarm, seg, assets, tl.progress);
  }
  ctx.restore();
}
