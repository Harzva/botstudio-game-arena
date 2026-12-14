/**
 * Dedicated 1v1 Bo5 Championship Broadcast Canvas Renderer (`duel-1v1-canvas.mjs`)
 * GPT-6.3 Astra VS Claude Opus 5.5 — F1 / Bloomberg Data-Viz Standard
 *
 * UI/Color redline compliance (ui-web.md §1–§3):
 * - Flat pure carbon (#0B0C0E / #111315) dark Kill-Cam & pure Codex light (#F8F9FA / #FFFFFF) live duel.
 * - Strict 1px hairline dividers (#262B34 / #E5E7EB), ZERO hollow nested boxes, ZERO muddy navy/brown, ZERO dark green.
 * - High-contrast Fighter A Cyan (#06B6D4) vs Fighter B Championship Orange (#F59E0B / #EA580C).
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
  shortSeedLabel,
  resolveTimelineFrame,
  drawModelBadgeIcon,
  drawBattleCityBackdrop,
  drawBattleCityWalls,
} from './shared-utils.mjs';

const FIGHTER_A_COLOR = '#06B6D4'; // Electric Cyan (GPT-6.3 Astra)
const FIGHTER_B_COLOR = '#F59E0B'; // Championship Orange-Gold (Claude Opus 5.5)

function getFighters(replay) {
  const list = Array.isArray(replay?.fighters) && replay.fighters.length >= 2
    ? replay.fighters
    : Array.isArray(replay?.participants) && replay.participants.length >= 2
      ? replay.participants
      : [
          { id: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra', shortName: 'GPT-6.3', logoKey: 'codex', colorHex: FIGHTER_A_COLOR },
          { id: 'claude-opus-5.5', displayName: 'Claude Opus 5.5', shortName: 'Opus 5.5', logoKey: 'claude', colorHex: FIGHTER_B_COLOR },
        ];
  return [
    {
      ...list[0],
      fullName: list[0].fullName || list[0].displayName || 'GPT-6.3 Astra',
      displayName: list[0].fullName || list[0].displayName || 'GPT-6.3 Astra',
      colorHex: FIGHTER_A_COLOR,
      displayColor: FIGHTER_A_COLOR,
      short: list[0].shortName || list[0].displayName || 'GPT-6.3',
    },
    {
      ...list[1],
      fullName: list[1].fullName || list[1].displayName || 'Claude Opus 5.5',
      displayName: list[1].fullName || list[1].displayName || 'Claude Opus 5.5',
      colorHex: FIGHTER_B_COLOR,
      displayColor: FIGHTER_B_COLOR,
      short: list[1].shortName || list[1].displayName || 'Opus 5.5',
    },
  ];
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

function interpolateRoundFrame(frames, targetTick) {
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

function activeWallsAtTick(round, tick) {
  const schedule = new Map();
  for (const c of round?.maze?.collapseSchedule || []) schedule.set(c.wallId, c);
  const walls = [];
  for (const w of round?.maze?.walls || []) {
    const c = schedule.get(w.id);
    if (c && tick >= c.collapseTick) continue;
    const warning = Boolean(c && tick >= c.warnTick && tick < c.collapseTick);
    walls.push({ ...w, warning });
  }
  return walls;
}

function getScoreUpToRound(replay, completedCount, idA, idB) {
  let a = 0;
  let b = 0;
  const rounds = replay?.rounds || [];
  const results = [];
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    if (i < completedCount) {
      if (r.winnerId === idA) a++;
      else if (r.winnerId === idB) b++;
      results.push(r.winnerId || null);
    } else {
      results.push(null);
    }
  }
  return { a, b, results };
}

function extractFighterStats(round, frameData, fighterId) {
  const fromFrame =
    frameData?.liveStats?.[fighterId] ||
    frameData?.statsById?.[fighterId] ||
    frameData?.stats?.[fighterId] ||
    frameData?.fighterStats?.[fighterId] ||
    null;
  const tankObj = (frameData?.tanks || []).find((t) => t.id === fighterId) || null;
  const fromTank = tankObj?.stats || null;
  const fromRound = round?.roundStats?.[fighterId] || round?.stats?.[fighterId] || null;
  const src = fromFrame || fromTank || {};
  const fallback = fromRound || {};
  return {
    shotsFired: Number(src.shotsFired ?? src.shots ?? fallback.shotsFired ?? 0),
    ricochetShots: Number(src.ricochetShots ?? src.ricochets ?? fallback.ricochetShots ?? 0),
    nearMissDodges: Number(src.nearMissDodges ?? src.dodges ?? fallback.nearMissDodges ?? 0),
    pickupsGrabbed: Number(src.pickupsGrabbed ?? src.pickups ?? fallback.pickupsGrabbed ?? 0),
    distancePx: Number(src.distancePx ?? fallback.distancePx ?? 0),
    avgCpuMs: Number(src.avgCpuMs ?? fallback.avgCpuMs ?? 0),
    tacticalState:
      src.tacticalState ||
      frameData?.tacticalStates?.[fighterId] ||
      tankObj?.tacticalState ||
      (tankObj && !tankObj.alive ? '已被击毁' : frameData?.rampage ? '死斗压制' : '迷宫博弈'),
  };
}

function buildPressureSeries(round, currentTick) {
  const frames = round?.frames || [];
  if (!frames.length) return { points: [{ t: 0, bullets: 0 }], peak: 0 };
  const step = Math.max(1, Math.floor(frames.length / 120));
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
    ctx.strokeStyle = '#F5B82E';
    ctx.globalAlpha = 0.26;
    ctx.lineWidth = 17;
    ctx.beginPath();
    for (const w of walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    ctx.stroke();

    ctx.globalAlpha = 0.7;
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
      ctx.strokeStyle = pulse > 0.45 ? '#FF4D4F' : '#F5B82E';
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

function drawTankSprite(ctx, tank, fighter, isDark, isFocused, isVictimFocus, frameIdx) {
  if (!tank.alive) return;
  const color = fighter?.displayColor || '#06B6D4';
  const name = fighter?.short || tank.id;
  ctx.save();
  ctx.translate(tank.x, tank.y);

  if (isFocused || isVictimFocus) {
    ctx.save();
    ctx.rotate(frameIdx * 0.035 * (isFocused ? 1 : -1));
    ctx.strokeStyle = isVictimFocus ? '#FF4D4F' : '#F5B82E';
    ctx.lineWidth = 2.6;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, 27, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.rotate(tank.a ?? 0);
  if (isDark) fillRoundRect(ctx, -17, -14, 34, 28, 6, '#FFFFFF');
  fillRoundRect(ctx, -15.5, -12.5, 31, 5.8, 2.5, '#1E293B');
  fillRoundRect(ctx, -15.5, 6.7, 31, 5.8, 2.5, '#1E293B');
  fillRoundRect(ctx, -13.5, -9.8, 27, 19.6, 4.5, color);
  strokeRoundRect(ctx, -13.5, -9.8, 27, 19.6, 4.5, '#0F172A', 1.6);
  fillRoundRect(ctx, 2, -3.4, 20, 6.8, 2.2, '#334155');
  strokeRoundRect(ctx, 2, -3.4, 20, 6.8, 2.2, '#0F172A', 1.2);
  ctx.beginPath();
  ctx.arc(-1, 0, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0F172A';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-1, 0, 3.3, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();

  ctx.font = `800 12px ${FONT_SANS}`;
  const tw = Math.min(92, ctx.measureText(name).width + 14);
  const pillY = -31;
  fillRoundRect(ctx, -tw / 2, pillY - 9, tw, 18, 5, isDark ? 'rgba(11,12,14,0.94)' : 'rgba(255,255,255,0.95)');
  strokeRoundRect(ctx, -tw / 2, pillY - 9, tw, 18, 5, isVictimFocus ? '#FF4D4F' : color, 1.6);
  ctx.fillStyle = isDark ? '#F4F5F7' : '#111315';
  drawFitText(ctx, name, 0, pillY + 0.5, tw - 8, 'center', 'middle');
  ctx.restore();
}

function drawPickups(ctx, pickups, frameIdx, isDark) {
  const bob = Math.sin(frameIdx * 0.14) * 2;
  for (const p of pickups || []) {
    ctx.save();
    ctx.translate(p.x, p.y + bob);
    const isRapid = p.k === 'rapid_fire' || p.kind === 'rapid_fire';
    fillRoundRect(ctx, -11, -11, 22, 22, 6, isRapid ? (isDark ? '#451A03' : '#FEF3C7') : isDark ? '#450A0A' : '#FEE2E2');
    strokeRoundRect(ctx, -11, -11, 22, 22, 6, isRapid ? '#F5B82E' : '#FF4D4F', 2);
    ctx.fillStyle = isRapid ? '#D97706' : '#DC2626';
    ctx.font = `800 14px ${FONT_SANS}`;
    drawFitText(ctx, isRapid ? '∞' : '◎', 0, 0.5, 18, 'center', 'middle');
    ctx.restore();
  }
}

function drawBullets(ctx, bullets, isDark, focusBulletId) {
  for (const b of bullets || []) {
    const isFocus = focusBulletId && b.id === focusBulletId;
    ctx.save();
    const speed = Math.hypot(b.vx || 0, b.vy || 0) || 1;
    const tx = b.x - ((b.vx || 0) / speed) * (isFocus ? 28 : 12);
    const ty = b.y - ((b.vy || 0) / speed) * (isFocus ? 28 : 12);
    ctx.strokeStyle = isFocus ? '#38BDF8' : isDark ? 'rgba(255,255,255,0.34)' : 'rgba(17,19,21,0.24)';
    ctx.lineWidth = isFocus ? 5 : 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    if (isDark) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, isFocus ? 10 : 7, 0, Math.PI * 2);
      ctx.fillStyle = isFocus ? 'rgba(56,189,248,0.36)' : 'rgba(255,255,255,0.2)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(b.x, b.y, isFocus ? 5.2 : 4.2, 0, Math.PI * 2);
    ctx.fillStyle = isFocus ? '#E0F2FE' : isDark ? '#FFFFFF' : '#111315';
    ctx.fill();
    ctx.restore();
  }
}

function drawKillCamIntrospectionOverlay(ctx, killCam, currentTick, isImpact) {
  if (!killCam) return;
  const introTick = killCam.introspectTick ?? ((killCam.killTick ?? 0) - 8);
  const reveal = isImpact ? 1 : clamp((currentTick - (introTick - 24)) / 24, 0, 1);
  if (reveal <= 0.02) return;

  ctx.save();
  // Predicted bullet threat rays (subtle dark-room vector geometry)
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

  // Victim 8-direction escape path fan around victim position
  for (const bar of killCam.victimEscapeBars || []) {
    const pts = bar.points || [];
    if (pts.length < 2) continue;
    ctx.globalAlpha = reveal * (bar.lethal ? 0.65 : 0.9);
    ctx.strokeStyle = bar.lethal ? '#FF4D4F' : '#38BDF8';
    ctx.lineWidth = bar.lethal ? 2.0 : 2.8;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.stroke();
    if (bar.lethal && Array.isArray(bar.hitAt)) {
      const [hx, hy] = bar.hitAt;
      ctx.beginPath();
      ctx.moveTo(hx - 4, hy - 4);
      ctx.lineTo(hx + 4, hy + 4);
      ctx.moveTo(hx + 4, hy - 4);
      ctx.lineTo(hx - 4, hy + 4);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawDestroyedTankAndImpact(ctx, tank, fighter, hitPos, isDark, frameIdx, isImpact) {
  if (tank && !tank.alive) {
    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.a ?? 0);
    ctx.globalAlpha = 0.42;
    fillRoundRect(ctx, -13.5, -9.8, 27, 19.6, 4.5, '#334155');
    strokeRoundRect(ctx, -13.5, -9.8, 27, 19.6, 4.5, '#FF4D4F', 2);
    ctx.restore();
  }
  if (Array.isArray(hitPos) && hitPos.length >= 2 && (isImpact || (tank && !tank.alive))) {
    const [hx, hy] = hitPos;
    const pulse = (frameIdx % 24) / 24;
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, 12 + pulse * 24, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 77, 79, ${0.88 - pulse * 0.58})`;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy, 10, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? 'rgba(255, 77, 79, 0.32)' : 'rgba(255, 77, 79, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#FEF08A';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(hx - 7, hy - 7);
    ctx.lineTo(hx + 7, hy + 7);
    ctx.moveTo(hx + 7, hy - 7);
    ctx.lineTo(hx - 7, hy + 7);
    ctx.stroke();
    ctx.restore();
  }
}

function drawKillCamLaserTrail(ctx, killCam, currentTick, frameIdx, isImpact) {
  const trail = killCam?.ricochetTrail || [];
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
  ctx.strokeStyle = 'rgba(245,184,46,0.34)';
  ctx.lineWidth = 12;
  ctx.beginPath();
  drawn.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();

  ctx.strokeStyle = '#FEF08A';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  for (const bh of bounceHits) {
    const [bx, by] = bh.pt;
    ctx.beginPath();
    ctx.arc(bx, by, 11 + ((frameIdx * 0.4 + bh.idx * 5) % 9), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245,184,46,0.8)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  const head = drawn[drawn.length - 1];
  ctx.beginPath();
  ctx.arc(head[0], head[1], 13 + Math.sin(frameIdx * 0.3) * 2.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#FF4D4F';
  ctx.lineWidth = 2.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(head[0], head[1], 5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();
  return bounceHits;
}

/**
 * Top 1v1 Championship Scoreboard Bar (16:9 & 9:16)
 */
function drawDuelScoreboardBar(ctx, box, fighters, scoreState, roundIdx, totalRounds, clockSec, seg, isDark, isPortrait) {
  const { x, y, w, h } = box;
  const [fA, fB] = fighters;
  const isKillCam = seg.act === 'kill_cam' || seg.act === 'kill_cam_impact';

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
  const iconSz = isPortrait ? 34 : 36;

  // Left: Fighter A (Cyan)
  drawModelBadgeIcon(ctx, fighters._assets, fA, x + pad + iconSz / 2, row1Y, iconSz, isDark);
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `900 ${isPortrait ? 22 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fA.short : fA.displayName, x + pad + iconSz + 12, row1Y, isPortrait ? 180 : 240, 'left', 'middle');

  const scoreBoxW = isPortrait ? 48 : 52;
  const scoreBoxH = isPortrait ? 40 : 42;
  const sAx = isPortrait ? x + pad + iconSz + 188 : x + pad + iconSz + 260;
  fillRoundRect(ctx, sAx, row1Y - scoreBoxH / 2, scoreBoxW, scoreBoxH, 8, isDark ? '#0D262D' : '#ECFEFF');
  strokeRoundRect(ctx, sAx, row1Y - scoreBoxH / 2, scoreBoxW, scoreBoxH, 8, FIGHTER_A_COLOR, 1.6);
  ctx.fillStyle = isDark ? '#22D3EE' : '#0E7490';
  ctx.font = `900 ${isPortrait ? 28 : 30}px ${FONT_MONO}`;
  drawFitText(ctx, String(scoreState.a), sAx + scoreBoxW / 2, row1Y + 1, scoreBoxW - 6, 'center', 'middle');

  // Right: Fighter B (Orange-Gold)
  drawModelBadgeIcon(ctx, fighters._assets, fB, x + w - pad - iconSz / 2, row1Y, iconSz, isDark);
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `900 ${isPortrait ? 22 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fB.short : fB.displayName, x + w - pad - iconSz - 12, row1Y, isPortrait ? 180 : 240, 'right', 'middle');

  const sBx = isPortrait ? x + w - pad - iconSz - 188 - scoreBoxW : x + w - pad - iconSz - 260 - scoreBoxW;
  fillRoundRect(ctx, sBx, row1Y - scoreBoxH / 2, scoreBoxW, scoreBoxH, 8, isDark ? '#2A1D0A' : '#FFFBEB');
  strokeRoundRect(ctx, sBx, row1Y - scoreBoxH / 2, scoreBoxW, scoreBoxH, 8, FIGHTER_B_COLOR, 1.6);
  ctx.fillStyle = isDark ? '#FBBF24' : '#B45309';
  ctx.font = `900 ${isPortrait ? 28 : 30}px ${FONT_MONO}`;
  drawFitText(ctx, String(scoreState.b), sBx + scoreBoxW / 2, row1Y + 1, scoreBoxW - 6, 'center', 'middle');

  // Center Status Pill + Round Pips (R1..R5)
  const cx = x + w / 2;
  const pillY = isPortrait ? y + 76 : y + 23;
  const pillText = isKillCam
    ? `↺ 同局击杀回放 · 第 ${roundIdx + 1} 局 · 0.25×`
    : `● Bo5 第 ${roundIdx + 1}/${totalRounds} 局 · 1:1 实机对决 · ${formatClock(clockSec)}`;
  ctx.font = `800 ${isPortrait ? 17 : 15}px ${FONT_SANS}`;
  const pillW = Math.min(isPortrait ? w - 40 : 500, Math.max(320, ctx.measureText(pillText).width + 34));
  const pillH = isPortrait ? 30 : 28;
  fillRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isKillCam ? '#261B0A' : isDark ? '#191C21' : '#F1F3F5');
  strokeRoundRect(ctx, cx - pillW / 2, pillY - pillH / 2, pillW, pillH, pillH / 2, isKillCam ? '#F5B82E' : isDark ? '#262B34' : '#D1D5DB', 1.3);
  ctx.fillStyle = isKillCam ? '#FDE68A' : isDark ? '#F4F5F7' : '#202123';
  drawFitText(ctx, pillText, cx, pillY + 0.5, pillW - 20, 'center', 'middle');

  // Round-by-round pip strip (R1..R5)
  const pipY = isPortrait ? y + h - 14 : y + h - 15;
  const pipW = isPortrait ? 52 : 44;
  const pipH = 14;
  const pipGap = 8;
  const stripW = totalRounds * pipW + (totalRounds - 1) * pipGap;
  for (let i = 0; i < totalRounds; i++) {
    const px = cx - stripW / 2 + i * (pipW + pipGap);
    const wId = scoreState.results[i];
    const isCur = i === roundIdx;
    const fill = wId === fA.id ? FIGHTER_A_COLOR : wId === fB.id ? FIGHTER_B_COLOR : isDark ? '#191C21' : '#E5E7EB';
    fillRoundRect(ctx, px, pipY - pipH / 2, pipW, pipH, 4, fill);
    if (isCur && !wId) {
      strokeRoundRect(ctx, px, pipY - pipH / 2, pipW, pipH, 4, isDark ? '#F4F5F7' : '#202123', 1.6);
    }
    ctx.fillStyle = wId ? '#111315' : isDark ? '#8E95A2' : '#4E5052';
    ctx.font = `800 10.5px ${FONT_MONO}`;
    drawFitText(ctx, `R${i + 1}`, px + pipW / 2, pipY + 0.5, pipW - 4, 'center', 'middle');
  }
  ctx.restore();
}

/**
 * Dual-Fighter Live Tactical Comparison Panel (Light Battle Mode — F1/Bloomberg Flat Design)
 */
function drawLiveDuelTelemetryPanel(ctx, box, replay, round, frameData, fighters, assets, isPortrait) {
  const { x, y, w, h } = box;
  const [fA, fB] = fighters;
  const stA = extractFighterStats(round, frameData, fA.id);
  const stB = extractFighterStats(round, frameData, fB.id);
  const tA = (frameData.tanks || []).find((t) => t.id === fA.id);
  const tB = (frameData.tanks || []).find((t) => t.id === fB.id);
  const distPx = Number.isFinite(frameData.fighterDistPx)
    ? Math.round(frameData.fighterDistPx)
    : tA && tB
      ? Math.round(Math.hypot(tA.x - tB.x, tA.y - tB.y))
      : 0;
  const bulletsNow = (frameData.bullets || []).length;
  const rampageAt = Number(replay.meta?.rampageDelaySec ?? replay.meta?.rampageAtSec ?? 20);
  const curT = Number(frameData.t || 0);
  const pressure = buildPressureSeries(round, frameData.tick ?? 0);

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, '#E5E7EB', 1);

  const pad = isPortrait ? 22 : 18;
  const innerW = w - pad * 2;
  let cy = y + (isPortrait ? 16 : 14);

  const drawHairline = (ly) => {
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // ── Band 1: Live Tactical State + Inter-Tank Distance / Sudden-Death Clock ──
  const band1H = isPortrait ? 146 : 158;
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 21 : 16}px ${FONT_SANS}`;
  drawFitText(ctx, '双神实时战术态', x + pad, cy + 12, innerW * 0.55, 'left', 'middle');

  const sdText = frameData.rampage
    ? '⚡ 死斗崩墙已启动'
    : `距 ${rampageAt}s 崩墙倒计时 ${Math.max(0, rampageAt - curT).toFixed(1)}s`;
  ctx.fillStyle = frameData.rampage ? '#DC2626' : '#646669';
  ctx.font = `800 ${isPortrait ? 18 : 13.5}px ${FONT_MONO}`;
  drawFitText(ctx, sdText, x + w - pad, cy + 12, innerW * 0.5, 'right', 'middle');

  const stateRowY = cy + (isPortrait ? 40 : 38);
  const colW = innerW / 3;

  // Col A: GPT-6.3
  fillRoundRect(ctx, x + pad, stateRowY, 5, isPortrait ? 88 : 96, 2.5, FIGHTER_A_COLOR);
  ctx.fillStyle = '#0E7490';
  ctx.font = `800 ${isPortrait ? 17 : 13.5}px ${FONT_SANS}`;
  drawFitText(ctx, fA.short, x + pad + 14, stateRowY + 13, colW - 20, 'left', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 27 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, stA.tacticalState, x + pad + 14, stateRowY + (isPortrait ? 48 : 48), colW - 18, 'left', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `600 ${isPortrait ? 15.5 : 12.5}px ${FONT_MONO}`;
  drawFitText(ctx, `算力 ${stA.avgCpuMs.toFixed(2)}ms`, x + pad + 14, stateRowY + (isPortrait ? 80 : 78), colW - 18, 'left', 'middle');

  // Col Center: Live Inter-Tank Distance + Active Bullets
  const midX = x + pad + colW;
  ctx.strokeStyle = '#ECEEF1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(midX, stateRowY + 6);
  ctx.lineTo(midX, stateRowY + (isPortrait ? 82 : 88));
  ctx.moveTo(midX + colW, stateRowY + 6);
  ctx.lineTo(midX + colW, stateRowY + (isPortrait ? 82 : 88));
  ctx.stroke();

  ctx.fillStyle = '#646669';
  ctx.font = `700 ${isPortrait ? 15 : 12.5}px ${FONT_SANS}`;
  drawFitText(ctx, '两车间距 · 在场弹幕', midX + colW / 2, stateRowY + 13, colW - 12, 'center', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 32 : 25}px ${FONT_MONO}`;
  drawFitText(ctx, `${distPx}px`, midX + colW / 2, stateRowY + (isPortrait ? 48 : 48), colW - 12, 'center', 'middle');
  ctx.fillStyle = bulletsNow >= 8 ? '#DC2626' : '#4E5052';
  ctx.font = `800 ${isPortrait ? 17 : 13.5}px ${FONT_MONO}`;
  drawFitText(ctx, `在场 ${bulletsNow} 枚`, midX + colW / 2, stateRowY + (isPortrait ? 80 : 78), colW - 12, 'center', 'middle');

  // Col B: Opus 5.5
  const colBx = x + pad + colW * 2;
  fillRoundRect(ctx, x + w - pad - 5, stateRowY, 5, isPortrait ? 88 : 96, 2.5, FIGHTER_B_COLOR);
  ctx.fillStyle = '#B45309';
  ctx.font = `800 ${isPortrait ? 17 : 13.5}px ${FONT_SANS}`;
  drawFitText(ctx, fB.short, x + w - pad - 14, stateRowY + 13, colW - 20, 'right', 'middle');
  ctx.fillStyle = '#111315';
  ctx.font = `900 ${isPortrait ? 27 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, stB.tacticalState, x + w - pad - 14, stateRowY + (isPortrait ? 48 : 48), colW - 18, 'right', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `600 ${isPortrait ? 15.5 : 12.5}px ${FONT_MONO}`;
  drawFitText(ctx, `算力 ${stB.avgCpuMs.toFixed(2)}ms`, x + w - pad - 14, stateRowY + (isPortrait ? 80 : 78), colW - 18, 'right', 'middle');

  cy += band1H;
  drawHairline(cy);
  cy += isPortrait ? 14 : 14;

  // ── Band 2: Head-to-Head Dual-Sided Horizontal Comparison Bars ────────────
  const band3H = isPortrait ? 268 : 300;
  const band2H = Math.max(240, y + h - cy - band3H - 22);

  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 21 : 16}px ${FONT_SANS}`;
  drawFitText(ctx, '双神本局数据对抗', x + pad, cy + 10, innerW * 0.5, 'left', 'middle');

  ctx.font = `800 ${isPortrait ? 16 : 13}px ${FONT_SANS}`;
  ctx.fillStyle = '#0E7490';
  drawFitText(ctx, `◀ ${fA.short}`, x + w - pad - (isPortrait ? 136 : 108), cy + 10, 120, 'right', 'middle');
  ctx.fillStyle = '#B45309';
  drawFitText(ctx, `${fB.short} ▶`, x + w - pad, cy + 10, 120, 'right', 'middle');

  const metrics = [
    { label: '开火弹幕', a: stA.shotsFired, b: stB.shotsFired, fmt: (v) => String(Math.round(v)), minMax: 10 },
    { label: '反弹狙击', a: stA.ricochetShots, b: stB.ricochetShots, fmt: (v) => String(Math.round(v)), minMax: 5 },
    { label: '绝境闪避', a: stA.nearMissDodges, b: stB.nearMissDodges, fmt: (v) => String(Math.round(v)), minMax: 4 },
    { label: '单帧耗时', a: stA.avgCpuMs, b: stB.avgCpuMs, fmt: (v) => `${v.toFixed(2)}ms`, minMax: 2.0 },
  ];

  const rowsTop = cy + (isPortrait ? 36 : 32);
  const rowPitch = Math.floor((band2H - 42) / metrics.length);
  const centerAxisX = x + pad + innerW / 2;
  const valW = isPortrait ? 92 : 68;
  const labelSpanW = isPortrait ? 132 : 96;
  const halfTrackW = Math.max(70, (innerW - valW * 2 - labelSpanW - 24) / 2);
  const barH = isPortrait ? 22 : 18;

  metrics.forEach((m, idx) => {
    const ry = rowsTop + idx * rowPitch;
    const midY = ry + rowPitch / 2;
    const scaleMax = Math.max(m.minMax, m.a, m.b, 0.01);

    // Left value (Fighter A)
    ctx.fillStyle = '#0E7490';
    ctx.font = `900 ${isPortrait ? 23 : 16}px ${FONT_MONO}`;
    drawFitText(ctx, m.fmt(m.a), x + pad, midY, valW, 'left', 'middle');

    // Right value (Fighter B)
    ctx.fillStyle = '#B45309';
    ctx.font = `900 ${isPortrait ? 23 : 16}px ${FONT_MONO}`;
    drawFitText(ctx, m.fmt(m.b), x + w - pad, midY, valW, 'right', 'middle');

    // Center Metric Label
    ctx.fillStyle = '#4E5052';
    ctx.font = `800 ${isPortrait ? 18 : 14}px ${FONT_SANS}`;
    drawFitText(ctx, m.label, centerAxisX, midY, labelSpanW, 'center', 'middle');

    // Left track (grows leftward from center-left edge)
    const leftEdge = centerAxisX - labelSpanW / 2 - 8;
    const leftTrackX = leftEdge - halfTrackW;
    fillRoundRect(ctx, leftTrackX, midY - barH / 2, halfTrackW, barH, 4, '#F1F3F5');
    const aFill = m.a > 0 ? Math.max(8, (m.a / scaleMax) * halfTrackW) : 0;
    if (aFill > 0) fillRoundRect(ctx, leftEdge - aFill, midY - barH / 2, aFill, barH, 4, FIGHTER_A_COLOR);

    // Right track (grows rightward from center-right edge)
    const rightEdge = centerAxisX + labelSpanW / 2 + 8;
    fillRoundRect(ctx, rightEdge, midY - barH / 2, halfTrackW, barH, 4, '#F1F3F5');
    const bFill = m.b > 0 ? Math.max(8, (m.b / scaleMax) * halfTrackW) : 0;
    if (bFill > 0) fillRoundRect(ctx, rightEdge, midY - barH / 2, bFill, barH, 4, FIGHTER_B_COLOR);
  });

  cy += band2H;
  drawHairline(cy);
  cy += isPortrait ? 14 : 14;

  // ── Band 3: Live Round Bullet-Density / Pressure Sparkline (0s -> now, 20s Collapse marker!) ──
  ctx.fillStyle = '#202123';
  ctx.font = `800 ${isPortrait ? 21 : 16}px ${FONT_SANS}`;
  drawFitText(ctx, '本局火力密度走势', x + pad, cy + 10, innerW * 0.55, 'left', 'middle');
  ctx.fillStyle = '#646669';
  ctx.font = `800 ${isPortrait ? 17 : 13.5}px ${FONT_MONO}`;
  drawFitText(ctx, `峰值 ${pressure.peak} 枚 · 当前 ${bulletsNow} 枚`, x + w - pad, cy + 10, innerW * 0.45, 'right', 'middle');

  const plotX = x + pad + (isPortrait ? 38 : 30);
  const plotY = cy + (isPortrait ? 34 : 30);
  const plotW = innerW - (isPortrait ? 44 : 34);
  const plotH = Math.max(100, y + h - plotY - (isPortrait ? 36 : 30));

  fillRoundRect(ctx, plotX, plotY, plotW, plotH, 6, '#F8F9FA');
  const maxT = Math.max(25, Math.ceil((curT + 3) / 5) * 5);
  const maxB = Math.max(12, pressure.peak + 2);
  const xForT = (t) => plotX + 6 + clamp(t / maxT, 0, 1) * (plotW - 12);
  const yForB = (b) => plotY + plotH - 6 - clamp(b / maxB, 0, 1) * (plotH - 14);

  // Horizontal reference gridlines
  ctx.strokeStyle = '#ECEEF1';
  ctx.lineWidth = 1;
  [0.5, 1.0].forEach((f) => {
    const gy = yForB(maxB * f);
    ctx.beginPath();
    ctx.moveTo(plotX, gy);
    ctx.lineTo(plotX + plotW, gy);
    ctx.stroke();
    ctx.fillStyle = '#646669';
    ctx.font = `600 ${isPortrait ? 13 : 11}px ${FONT_MONO}`;
    drawFitText(ctx, String(Math.round(maxB * f)), plotX - 6, gy, 28, 'right', 'middle');
  });

  // 20s Sudden Death Wall-Collapse vertical marker!
  if (rampageAt <= maxT) {
    const rx = xForT(rampageAt);
    ctx.save();
    ctx.strokeStyle = '#FF4D4F';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(rx, plotY);
    ctx.lineTo(rx, plotY + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    const tagW = isPortrait ? 104 : 84;
    const tx = clamp(rx - tagW / 2, plotX + 4, plotX + plotW - tagW - 4);
    fillRoundRect(ctx, tx, plotY + 6, tagW, 20, 4, '#FEF2F2');
    ctx.fillStyle = '#DC2626';
    ctx.font = `800 ${isPortrait ? 13 : 11}px ${FONT_SANS}`;
    drawFitText(ctx, `${rampageAt}s 崩墙`, tx + tagW / 2, plotY + 16.5, tagW - 6, 'center', 'middle');
    ctx.restore();
  }

  // Area & Stroke sparkline
  if (pressure.points.length >= 2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xForT(pressure.points[0].t), plotY + plotH);
    pressure.points.forEach((pt) => ctx.lineTo(xForT(pt.t), yForB(pt.bullets)));
    ctx.lineTo(xForT(pressure.points[pressure.points.length - 1].t), plotY + plotH);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    g.addColorStop(0, 'rgba(245, 184, 46, 0.34)');
    g.addColorStop(1, 'rgba(245, 184, 46, 0.04)');
    ctx.fillStyle = g;
    ctx.fill();

    ctx.beginPath();
    pressure.points.forEach((pt, idx) => {
      const px = xForT(pt.t);
      const py = yForB(pt.bullets);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = frameData.rampage ? '#DC2626' : '#D97706';
    ctx.lineWidth = isPortrait ? 3 : 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    const lastPt = pressure.points[pressure.points.length - 1];
    ctx.beginPath();
    ctx.arc(xForT(lastPt.t), yForB(lastPt.bullets), isPortrait ? 5.5 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = frameData.rampage ? '#DC2626' : '#F5B82E';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  // X-axis time labels
  ctx.fillStyle = '#646669';
  ctx.font = `600 ${isPortrait ? 14 : 11.5}px ${FONT_MONO}`;
  drawFitText(ctx, '0s', plotX + 4, plotY + plotH + 14, 40, 'left', 'middle');
  drawFitText(ctx, `${curT.toFixed(1)}s`, clamp(xForT(curT), plotX + 52, plotX + plotW - 52), plotY + plotH + 14, 60, 'center', 'middle');
  drawFitText(ctx, `${maxT}s`, plotX + plotW - 4, plotY + plotH + 14, 48, 'right', 'middle');

  ctx.restore();
}

/**
 * Slow-Mo Kill-Cam Telemetry Panel (F1 Flat Carbon #111315 + 8-Direction Escape Survival Bar Chart!)
 */
function drawKillCamPanel(ctx, box, round, frameData, fighters, assets, progress, isPortrait) {
  const { x, y, w, h } = box;
  const kc = round?.killCam || {};
  const [fA, fB] = fighters;
  const killer = kc.killerId === fA.id ? fA : kc.killerId === fB.id ? fB : fA;
  const victim = kc.victimId === fA.id ? fA : kc.victimId === fB.id ? fB : fB;
  const bounces = Number(kc.bounces || 0);
  const horizonSec = Math.max(0.4, Number(kc.horizonSec || 0.8));
  const rawBars = Array.isArray(kc.victimEscapeBars) && kc.victimEscapeBars.length
    ? kc.victimEscapeBars
    : Array.isArray(kc.candidates) && kc.candidates.length
      ? kc.candidates
      : [];

  const sorted = rawBars.slice().sort((a, b) => {
    if (Boolean(a.lethal) !== Boolean(b.lethal)) return a.lethal ? 1 : -1;
    return Number(b.hitInSec || 0) - Number(a.hitInSec || 0);
  });
  const totalDirs = Number(kc.totalCandidates ?? (sorted.length || 8));
  const lethalCount = Number(kc.fatalCount ?? sorted.filter((c) => c.lethal).length);
  const safeCount = Number(kc.safeCount ?? Math.max(0, totalDirs - lethalCount));
  const minHitSec = sorted.filter((c) => c.lethal && c.hitInSec != null).reduce((m, c) => Math.min(m, Number(c.hitInSec)), Infinity);
  const hitSecShow = Number.isFinite(kc.defaultHitInSec) ? Number(kc.defaultHitInSec) : Number.isFinite(minHitSec) ? minHitSec : 0.12;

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

  // Header
  const headH = isPortrait ? 58 : 58;
  drawModelBadgeIcon(ctx, assets, killer, x + pad + 16, cy + headH / 2, 30, true);
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 24 : 18}px ${FONT_SANS}`;
  drawFitText(ctx, `击杀拆解 · ${killer.short} → ${victim.short}`, x + pad + 40, cy + headH / 2, innerW - (isPortrait ? 196 : 138), 'left', 'middle');
  ctx.fillStyle = '#F5B82E';
  ctx.font = `800 ${isPortrait ? 18 : 14}px ${FONT_MONO}`;
  drawFitText(ctx, '0.25× 慢放', x + w - pad, cy + headH / 2, isPortrait ? 148 : 96, 'right', 'middle');
  cy += headH;
  drawHairline(cy);

  // Band 1: 3 Hero Kill-Cam KPIs
  const kpiH = isPortrait ? 132 : 122;
  const colW = innerW / 3;
  const kpis = [
    { val: bounces > 0 ? `${bounces} 次` : '直瞄', color: '#F5B82E', label: '绝杀反弹折射', sub: bounces > 0 ? '精准借墙盲杀' : '贴脸高速直击' },
    { val: `${hitSecShow.toFixed(2)}s`, color: '#FF4D4F', label: '最近致命撞击', sub: `${victim.short} 绝境避弹窗口` },
    { val: `${safeCount} / ${totalDirs}`, color: safeCount === 0 ? '#FF4D4F' : '#38BDF8', label: '败者生还通道', sub: `${lethalCount} 条方向致命` },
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
    const tx = kx + (i === 0 ? 0 : isPortrait ? 20 : 12);
    const mw = colW - (i === 0 ? 12 : isPortrait ? 24 : 16);
    ctx.fillStyle = k.color;
    ctx.font = `900 ${isPortrait ? 46 : 36}px ${FONT_MONO}`;
    drawFitText(ctx, k.val, tx, cy + (isPortrait ? 44 : 38), mw, 'left', 'middle');
    ctx.fillStyle = '#E5E7EB';
    ctx.font = `700 ${isPortrait ? 20 : 14.5}px ${FONT_SANS}`;
    drawFitText(ctx, k.label, tx, cy + (isPortrait ? 86 : 76), mw, 'left', 'middle');
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 ${isPortrait ? 16 : 12.5}px ${FONT_SANS}`;
    drawFitText(ctx, k.sub, tx, cy + (isPortrait ? 112 : 99), mw, 'left', 'middle');
  });
  cy += kpiH;
  drawHairline(cy);

  // Band 2: 8-Direction Victim Escape Survival Bar Chart
  const footerH = isPortrait ? 156 : 178;
  const chartH = Math.max(240, y + h - cy - footerH);
  const chHeadH = isPortrait ? 44 : 38;
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 22 : 17}px ${FONT_SANS}`;
  drawFitText(ctx, `${victim.short} 八方向逃生存活推演`, x + pad, cy + chHeadH / 2 + 2, innerW * 0.65, 'left', 'middle');

  ctx.font = `700 ${isPortrait ? 16 : 12.5}px ${FONT_SANS}`;
  ctx.fillStyle = '#38BDF8';
  drawFitText(ctx, '■ 可逃生', x + w - pad, cy + chHeadH / 2 + 2, 92, 'right', 'middle');
  ctx.fillStyle = '#FF4D4F';
  drawFitText(ctx, '■ 致命撞击', x + w - pad - (isPortrait ? 86 : 68), cy + chHeadH / 2 + 2, 110, 'right', 'middle');

  const rowsTop = cy + chHeadH + 4;
  const rowsAvailH = chartH - chHeadH - 28;
  const list = sorted.length
    ? sorted
    : ['前进直行', '前进左转', '前进右转', '停车让弹', '倒车直退', '倒车左转', '倒车右转', '原地左转'].map((label, idx) => ({
        label,
        lethal: true,
        hitInSec: 0.12 + idx * 0.04,
      }));
  const rowPitch = Math.floor(rowsAvailH / Math.max(1, list.length));
  const barThick = Math.min(isPortrait ? 26 : 24, Math.max(14, rowPitch - 12));
  const lblW = isPortrait ? 118 : 88;
  const valW = isPortrait ? 182 : 118;
  const trackX = x + pad + lblW + 10;
  const trackW = Math.max(110, innerW - lblW - valW - 20);

  // Subtle vertical time gridlines
  ctx.strokeStyle = '#1E222A';
  ctx.lineWidth = 1;
  [0, 0.25, 0.5, 0.75, 1.0].forEach((f) => {
    const gx = trackX + trackW * f;
    ctx.beginPath();
    ctx.moveTo(gx, rowsTop);
    ctx.lineTo(gx, rowsTop + list.length * rowPitch);
    ctx.stroke();
    ctx.fillStyle = '#6B7280';
    ctx.font = `600 ${isPortrait ? 14 : 11.5}px ${FONT_MONO}`;
    drawFitText(ctx, `${(horizonSec * f).toFixed(1)}s`, gx, rowsTop + list.length * rowPitch + 12, 46, f === 0 ? 'left' : f === 1 ? 'right' : 'center', 'middle');
  });

  const reveal = Math.max(1, Math.min(list.length, Math.ceil(clamp(progress / 0.55, 0, 1) * list.length)));
  list.forEach((c, idx) => {
    const ry = rowsTop + idx * rowPitch;
    const midY = ry + rowPitch / 2;
    const vis = idx < reveal;
    const lethal = Boolean(c.lethal);

    ctx.fillStyle = !vis ? '#525866' : !lethal ? '#38BDF8' : '#D1D5DB';
    ctx.font = `${!lethal ? 800 : 700} ${isPortrait ? 21 : 15.5}px ${FONT_SANS}`;
    drawFitText(ctx, c.label || `方向${idx + 1}`, x + pad, midY, lblW, 'left', 'middle');

    fillRoundRect(ctx, trackX, midY - barThick / 2, trackW, barThick, 4, '#191C21');
    if (vis) {
      const surv = lethal ? clamp(Number(c.hitInSec || 0.08), 0.03, horizonSec) : horizonSec;
      const fillW = Math.max(14, (surv / horizonSec) * trackW);
      fillRoundRect(ctx, trackX, midY - barThick / 2, fillW, barThick, 4, lethal ? '#FF4D4F' : '#38BDF8');
      ctx.fillStyle = lethal ? '#FF4D4F' : '#38BDF8';
      ctx.font = `800 ${isPortrait ? 20 : 14.5}px ${FONT_MONO}`;
      drawFitText(ctx, lethal ? `${Number(c.hitInSec || 0.08).toFixed(2)}s × 致命` : `${horizonSec.toFixed(1)}s 可逃生`, x + w - pad, midY, valW, 'right', 'middle');
    }
  });

  cy += chartH;
  drawHairline(cy);

  // Band 3: Bold Kill-Cam Conclusion Verdict
  const padV = isPortrait ? 18 : 16;
  ctx.fillStyle = '#F5B82E';
  ctx.font = `800 ${isPortrait ? 18 : 15}px ${FONT_SANS}`;
  drawFitText(ctx, `第 ${round?.roundNumber || round?.round || 1} 局绝杀复盘结论`, x + pad, cy + padV + 10, innerW, 'left', 'middle');

  const isSelfKill = Boolean(kc.selfKill || kc.killerId === kc.victimId);
  const verdict = isSelfKill
    ? `${victim.short} 密集弹幕反弹误伤自爆，${killer.short} 惊险收下本局！`
    : safeCount === 0
      ? `${killer.short} ${bounces > 0 ? `打出 ${bounces} 次折射` : '正面封锁'}锁死全部 ${totalDirs} 条退路，${victim.short} ${hitSecShow.toFixed(2)}s 无处可逃！`
      : `${killer.short} ${bounces > 0 ? `${bounces} 次折射神枪绝杀` : '贴脸高速狙杀'} ${victim.short}（${lethalCount}/${totalDirs} 条逃生通道致命）`;

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 25 : 20}px ${FONT_SANS}`;
  drawWrappedLines(ctx, verdict, x + pad, cy + padV + (isPortrait ? 52 : 48), innerW, isPortrait ? 35 : 30, 3, 'left');
  ctx.restore();
}

/**
 * Opening Bo5 Viral Championship Title Card (2.8s over dimmed live battle arena)
 */
function drawDuelIntroTitleOverlay(ctx, W, H, fighters, seg, assets, progress) {
  const isPortrait = H > W;
  const [fA, fB] = fighters;
  const pop = easeOutBack(clamp(progress * 3.0, 0, 1));
  const fade = easeOutCubic(clamp(progress * 4.5, 0, 1));
  const banner = seg.banner || {};

  ctx.save();
  ctx.fillStyle = `rgba(5, 7, 10, ${0.84 * fade})`;
  ctx.fillRect(0, 0, W, H);

  const cardW = isPortrait ? W - 64 : Math.min(1400, W - 180);
  const cardH = isPortrait ? 560 : 440;
  ctx.translate(W / 2, isPortrait ? H * 0.45 : H * 0.5);
  const sc = 0.94 + 0.06 * pop;
  ctx.scale(sc, sc);
  ctx.globalAlpha = fade;

  const x = -cardW / 2;
  const y = -cardH / 2;

  fillRoundRect(ctx, x, y, cardW, cardH, 20, 'rgba(17, 19, 21, 0.97)');
  strokeRoundRect(ctx, x, y, cardW, cardH, 20, '#F5B82E', 2.4);
  // Dual Cyan -> Orange championship top rule
  fillRoundRect(ctx, x + 28, y, (cardW - 56) / 2, 4, 2, FIGHTER_A_COLOR);
  fillRoundRect(ctx, x + 28 + (cardW - 56) / 2, y, (cardW - 56) / 2, 4, 2, FIGHTER_B_COLOR);

  // Eyebrow
  const ebW = 360;
  fillRoundRect(ctx, -ebW / 2, y + 32, ebW, 34, 17, '#1B1F26');
  strokeRoundRect(ctx, -ebW / 2, y + 32, ebW, 34, 17, '#F5B82E', 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 15px ${FONT_MONO}`;
  drawFitText(ctx, banner.eyebrow || 'BOT STUDIO · 1v1 巅峰 Bo5', 0, y + 49, ebW - 24, 'center', 'middle');

  // VS Fighter Matchup Row (generous spacing — ZERO truncation!)
  const vsY = y + (isPortrait ? 132 : 124);
  const logoSz = isPortrait ? 58 : 64;
  const logoOffset = isPortrait ? 300 : 440;
  const nameStart = isPortrait ? 254 : 390;
  const nameMaxW = isPortrait ? 196 : 330;
  drawModelBadgeIcon(ctx, assets, fA, -logoOffset, vsY, logoSz, true);
  ctx.fillStyle = '#22D3EE';
  ctx.font = `900 ${isPortrait ? 30 : 32}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fA.short : fA.displayName, -nameStart, vsY, nameMaxW, 'left', 'middle');

  ctx.fillStyle = '#F5B82E';
  ctx.font = `900 ${isPortrait ? 38 : 42}px ${FONT_MONO}`;
  drawFitText(ctx, 'VS', 0, vsY, 90, 'center', 'middle');

  drawModelBadgeIcon(ctx, assets, fB, logoOffset, vsY, logoSz, true);
  ctx.fillStyle = '#FBBF24';
  ctx.font = `900 ${isPortrait ? 30 : 32}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fB.short : fB.displayName, nameStart, vsY, nameMaxW, 'right', 'middle');

  // Main Headline
  ctx.fillStyle = '#F4F5F7';
  ctx.font = `900 ${isPortrait ? 46 : 54}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineTop || '双神 1v1 巅峰 Bo5：', 0, y + (isPortrait ? 236 : 220), cardW - 64, 'center', 'middle');
  ctx.fillStyle = '#F5B82E';
  ctx.font = `900 ${isPortrait ? 52 : 60}px ${FONT_SANS}`;
  drawFitText(ctx, banner.headlineAccent || '代码硬碰硬，谁才是终极枪王？', 0, y + (isPortrait ? 308 : 294), cardW - 64, 'center', 'middle');

  // Subtitle pill
  const subW = Math.min(cardW - 80, 680);
  const subY = y + (isPortrait ? 390 : 356);
  fillRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#191C21');
  strokeRoundRect(ctx, -subW / 2, subY, subW, 46, 23, '#262B34', 1.2);
  ctx.fillStyle = '#E5E7EB';
  ctx.font = `700 ${isPortrait ? 21 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, banner.caption || '真实 bot.js 代码硬碰硬 · 5 局全细节 + 慢放击杀拆解', 0, subY + 23.5, subW - 36, 'center', 'middle');
  ctx.restore();
}

/**
 * Detailed Final Bo5 Technical Verdict Screen (8.0s — F1 Carbon Finale!)
 */
function drawDuelOutroVerdictScreen(ctx, W, H, replay, seg, fighters, assets, progress) {
  ctx.save();
  ctx.fillStyle = '#0B0C0E';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const [fA, fB] = fighters;
  const rounds = replay?.rounds || [];
  const score = getScoreUpToRound(replay, rounds.length, fA.id, fB.id);
  const champ = score.a > score.b ? fA : score.b > score.a ? fB : null;
  const sA = replay?.seriesStats?.[fA.id] || {};
  const sB = replay?.seriesStats?.[fB.id] || {};
  const v = seg.verdict || {};

  const padX = isPortrait ? 40 : 96;
  const contentW = W - padX * 2;
  let cy = isPortrait ? 132 : 52;

  // ── 1. Championship Scoreboard Hero Header ────────────────────────────────
  const heroH = isPortrait ? 236 : 184;
  fillRoundRect(ctx, padX, cy, contentW, heroH, 16, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, heroH, 16, '#F5B82E', 2);
  fillRoundRect(ctx, padX + 24, cy, (contentW - 48) / 2, 4, 2, FIGHTER_A_COLOR);
  fillRoundRect(ctx, padX + 24 + (contentW - 48) / 2, cy, (contentW - 48) / 2, 4, 2, FIGHTER_B_COLOR);

  const badgeW = 340;
  fillRoundRect(ctx, W / 2 - badgeW / 2, cy + 20, badgeW, 32, 16, '#261B0A');
  strokeRoundRect(ctx, W / 2 - badgeW / 2, cy + 20, badgeW, 32, 16, '#F5B82E', 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 15px ${FONT_SANS}`;
  drawFitText(ctx, champ ? `🏆 Bo5 总冠军 · ${champ.displayName}` : '⚔ Bo5 终局战平', W / 2, cy + 36.5, badgeW - 20, 'center', 'middle');

  const midY = cy + (isPortrait ? 132 : 114);
  const logoSz = isPortrait ? 60 : 66;
  drawModelBadgeIcon(ctx, assets, fA, padX + (isPortrait ? 52 : 76), midY, logoSz, true);
  ctx.fillStyle = '#22D3EE';
  ctx.font = `900 ${isPortrait ? 30 : 34}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fA.short : fA.displayName, padX + (isPortrait ? 96 : 126), midY, contentW * 0.3, 'left', 'middle');

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 ${isPortrait ? 64 : 70}px ${FONT_MONO}`;
  drawFitText(ctx, `${score.a} : ${score.b}`, W / 2, midY + 2, 340, 'center', 'middle');

  drawModelBadgeIcon(ctx, assets, fB, padX + contentW - (isPortrait ? 52 : 76), midY, logoSz, true);
  ctx.fillStyle = '#FBBF24';
  ctx.font = `900 ${isPortrait ? 30 : 34}px ${FONT_SANS}`;
  drawFitText(ctx, isPortrait ? fB.short : fB.displayName, padX + contentW - (isPortrait ? 96 : 126), midY, contentW * 0.3, 'right', 'middle');

  if (isPortrait) {
    ctx.fillStyle = '#8E95A2';
    ctx.font = `600 17px ${FONT_SANS}`;
    drawFitText(ctx, '5 张独立迷宫实机原速 Bo5 · 零代码修改 · 全部击杀慢放溯源', W / 2, cy + heroH - 26, contentW - 40, 'center', 'middle');
  }
  cy += heroH + (isPortrait ? 24 : 22);

  // ── 2. 5-Round Match Ledger ───────────────────────────────────────────────
  const ledgerH = isPortrait ? 350 : 146;
  fillRoundRect(ctx, padX, cy, contentW, ledgerH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, ledgerH, 14, '#262B34', 1);

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 22 : 17}px ${FONT_SANS}`;
  drawFitText(ctx, '5 局逐局战报明细', padX + 22, cy + 26, contentW - 44, 'left', 'middle');

  if (isPortrait) {
    const rTop = cy + 52;
    const rPitch = Math.floor((ledgerH - 64) / Math.max(1, rounds.length));
    rounds.forEach((r, i) => {
      const ry = rTop + i * rPitch;
      if (i > 0) {
        ctx.strokeStyle = '#1E222A';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX + 22, ry);
        ctx.lineTo(padX + contentW - 22, ry);
        ctx.stroke();
      }
      const wF = r.winnerId === fA.id ? fA : r.winnerId === fB.id ? fB : null;
      const b = Number(r.killCam?.bounces || 0);
      const dur = Number(r.durationSec || 0).toFixed(1);
      fillRoundRect(ctx, padX + 22, ry + 10, 5, rPitch - 20, 2.5, wF ? wF.displayColor : '#64748B');
      ctx.fillStyle = '#8E95A2';
      ctx.font = `800 19px ${FONT_MONO}`;
      drawFitText(ctx, `R${i + 1}`, padX + 40, ry + rPitch / 2, 48, 'left', 'middle');
      ctx.fillStyle = wF ? wF.displayColor : '#CBD5E1';
      ctx.font = `800 22px ${FONT_SANS}`;
      drawFitText(ctx, wF ? `${wF.short} 胜` : '平局', padX + 98, ry + rPitch / 2, 220, 'left', 'middle');
      ctx.fillStyle = '#CBD5E1';
      ctx.font = `700 19px ${FONT_MONO}`;
      const killTag = r.killCam?.selfKill ? '对手自爆' : b > 0 ? `${b}次折射绝杀` : '正面击毁';
      drawFitText(ctx, `${killTag}  ·  ${dur}s`, padX + contentW - 22, ry + rPitch / 2, 340, 'right', 'middle');
    });
  } else {
    const gap = 14;
    const colW = (contentW - 44 - gap * (Math.max(1, rounds.length) - 1)) / Math.max(1, rounds.length);
    rounds.forEach((r, i) => {
      const rx = padX + 22 + i * (colW + gap);
      const ry = cy + 48;
      const rh = ledgerH - 64;
      const wF = r.winnerId === fA.id ? fA : r.winnerId === fB.id ? fB : null;
      const b = Number(r.killCam?.bounces || 0);
      const dur = Number(r.durationSec || 0).toFixed(1);
      fillRoundRect(ctx, rx, ry, colW, rh, 8, '#171A1F');
      fillRoundRect(ctx, rx, ry, colW, 3.5, 2, wF ? wF.displayColor : '#64748B');
      ctx.fillStyle = '#8E95A2';
      ctx.font = `800 13.5px ${FONT_MONO}`;
      drawFitText(ctx, `ROUND ${i + 1} · ${dur}s`, rx + 12, ry + 22, colW - 24, 'left', 'middle');
      ctx.fillStyle = wF ? wF.displayColor : '#E5E7EB';
      ctx.font = `900 21px ${FONT_SANS}`;
      drawFitText(ctx, wF ? `${wF.short} 胜` : '平局', rx + 12, ry + 50, colW - 24, 'left', 'middle');
      ctx.fillStyle = '#CBD5E1';
      ctx.font = `700 13.5px ${FONT_SANS}`;
      const killTag = r.killCam?.selfKill ? '对手反弹自爆' : b > 0 ? `${b} 次折射绝杀` : '正面高速击杀';
      drawFitText(ctx, killTag, rx + 12, ry + rh - 14, colW - 24, 'left', 'middle');
    });
  }
  cy += ledgerH + (isPortrait ? 24 : 22);

  // ── 3. Full 5-Round Head-to-Head Dual-Sided Comparison Bars ───────────────
  const statsH = isPortrait ? 450 : 310;
  fillRoundRect(ctx, padX, cy, contentW, statsH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, statsH, 14, '#262B34', 1);

  ctx.fillStyle = '#F4F5F7';
  ctx.font = `800 ${isPortrait ? 22 : 18}px ${FONT_SANS}`;
  drawFitText(ctx, '5 局全场硬核数据对比', padX + 24, cy + 28, contentW * 0.5, 'left', 'middle');
  ctx.font = `800 ${isPortrait ? 18 : 15}px ${FONT_SANS}`;
  ctx.fillStyle = '#22D3EE';
  drawFitText(ctx, `◀ ${fA.short}`, padX + contentW - 24 - (isPortrait ? 160 : 140), cy + 28, 150, 'right', 'middle');
  ctx.fillStyle = '#FBBF24';
  drawFitText(ctx, `${fB.short} ▶`, padX + contentW - 24, cy + 28, 150, 'right', 'middle');

  const h2h = [
    { label: '总开火弹幕', a: Number(sA.shotsFired || 0), b: Number(sB.shotsFired || 0), fmt: (v) => `${Math.round(v)} 发`, minMax: 20 },
    { label: '反弹折射枪', a: Number(sA.ricochetShots || 0), b: Number(sB.ricochetShots || 0), fmt: (v) => `${Math.round(v)} 次`, minMax: 10 },
    { label: '绝境避弹数', a: Number(sA.nearMissDodges || 0), b: Number(sB.nearMissDodges || 0), fmt: (v) => `${Math.round(v)} 次`, minMax: 10 },
    { label: '机动里程', a: Number(sA.totalDistancePx || 0), b: Number(sB.totalDistancePx || 0), fmt: (v) => `${Math.round(v)}px`, minMax: 2000 },
    { label: '单帧均耗', a: Number(sA.avgCpuMs || 0), b: Number(sB.avgCpuMs || 0), fmt: (v) => `${v.toFixed(2)}ms`, minMax: 2.0 },
  ];

  const rStart = cy + 56;
  const rPitch = Math.floor((statsH - 72) / h2h.length);
  const centerX = W / 2;
  const valW = isPortrait ? 120 : 130;
  const lblW = isPortrait ? 166 : 160;
  const halfTrackW = Math.max(110, (contentW - 48 - valW * 2 - lblW - 28) / 2);
  const bH = isPortrait ? 24 : 22;

  h2h.forEach((m, idx) => {
    const ry = rStart + idx * rPitch;
    const midY = ry + rPitch / 2;
    const maxV = Math.max(m.minMax, m.a, m.b, 0.01);

    ctx.fillStyle = '#22D3EE';
    ctx.font = `900 ${isPortrait ? 24 : 22}px ${FONT_MONO}`;
    drawFitText(ctx, m.fmt(m.a), padX + 24, midY, valW, 'left', 'middle');

    ctx.fillStyle = '#FBBF24';
    ctx.font = `900 ${isPortrait ? 24 : 22}px ${FONT_MONO}`;
    drawFitText(ctx, m.fmt(m.b), padX + contentW - 24, midY, valW, 'right', 'middle');

    ctx.fillStyle = '#CBD5E1';
    ctx.font = `800 ${isPortrait ? 20 : 17}px ${FONT_SANS}`;
    drawFitText(ctx, m.label, centerX, midY, lblW, 'center', 'middle');

    const lEdge = centerX - lblW / 2 - 12;
    fillRoundRect(ctx, lEdge - halfTrackW, midY - bH / 2, halfTrackW, bH, 4, '#191C21');
    const aW = m.a > 0 ? Math.max(10, (m.a / maxV) * halfTrackW) : 0;
    if (aW > 0) fillRoundRect(ctx, lEdge - aW, midY - bH / 2, aW, bH, 4, FIGHTER_A_COLOR);

    const rEdge = centerX + lblW / 2 + 12;
    fillRoundRect(ctx, rEdge, midY - bH / 2, halfTrackW, bH, 4, '#191C21');
    const bW = m.b > 0 ? Math.max(10, (m.b / maxV) * halfTrackW) : 0;
    if (bW > 0) fillRoundRect(ctx, rEdge, midY - bH / 2, bW, bH, 4, FIGHTER_B_COLOR);
  });

  cy += statsH + (isPortrait ? 24 : 22);

  // ── 4. Dual-Fighter Technical Style Breakdown (F1/Bloomberg Dense Layout, ZERO dead gap!) ──
  const insH = isPortrait ? Math.min(488, H - cy - 124) : Math.max(204, H - cy - 42);
  fillRoundRect(ctx, padX, cy, contentW, insH, 14, '#111315');
  strokeRoundRect(ctx, padX, cy, contentW, insH, 14, '#F5B82E', 1.8);

  const tagW = 248;
  fillRoundRect(ctx, padX + 24, cy + 16, tagW, 30, 6, '#261B0A');
  ctx.fillStyle = '#F5B82E';
  ctx.font = `800 15px ${FONT_SANS}`;
  drawFitText(ctx, '⚡ 双神代码风格终局复盘', padX + 24 + tagW / 2, cy + 31.5, tagW - 14, 'center', 'middle');

  const speedRatio = (Number(sB.avgCpuMs || 1.65) / Math.max(0.01, Number(sA.avgCpuMs || 0.37))).toFixed(1);
  const distRatio = (Number(sB.totalDistancePx || 8738) / Math.max(1, Number(sA.totalDistancePx || 4026))).toFixed(2);
  const styles = [
    {
      color: FIGHTER_A_COLOR,
      textColor: '#22D3EE',
      title: `${fA.displayName} · 极速防守反击型（${score.a} 胜 · ${fA.codeLines || 235} 行纯 JS）`,
      body: `单帧均耗仅 ${Number(sA.avgCpuMs || 0.37).toFixed(2)}ms（快 ${speedRatio}×），打出 ${Math.round(sA.nearMissDodges || 0)} 次绝境避弹与 ${Number(sA.ricochetRatePct || 87).toFixed(1)}% 反弹射击，零自爆稳健拿下 ${score.a}:${score.b} 总冠军`,
    },
    {
      color: FIGHTER_B_COLOR,
      textColor: '#FBBF24',
      title: `${fB.displayName} · 高机动几何狙击型（${score.b} 胜 · ${fB.codeLines || 100} 行纯 JS）`,
      body: `累计机动 ${Math.round(sB.totalDistancePx || 0)}px（${distRatio}× 穿插走位），反弹占比高达 ${Number(sB.ricochetRatePct || 97.1).toFixed(1)}%，第 5 局打出全场最高 ${sB.maxBounceKill || 7} 次折射神枪`,
    },
  ];

  if (isPortrait) {
    let sy = cy + 64;
    const rowH = Math.floor((insH - 122) / 2);
    styles.forEach((st, idx) => {
      if (idx > 0) {
        ctx.strokeStyle = '#1E222A';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX + 24, sy - 10);
        ctx.lineTo(padX + contentW - 24, sy - 10);
        ctx.stroke();
      }
      fillRoundRect(ctx, padX + 24, sy + 4, 6, rowH - 22, 3, st.color);
      ctx.fillStyle = st.textColor;
      ctx.font = `900 23px ${FONT_SANS}`;
      drawFitText(ctx, st.title, padX + 44, sy + 20, contentW - 68, 'left', 'middle');
      ctx.fillStyle = '#E5E7EB';
      ctx.font = `700 22px ${FONT_SANS}`;
      drawWrappedLines(ctx, st.body, padX + 44, sy + 58, contentW - 68, 34, 3, 'left');
      sy += rowH + 6;
    });
  } else {
    const colGap = 28;
    const colW = (contentW - 48 - colGap) / 2;
    const sy = cy + 58;
    const colH = insH - 102;
    styles.forEach((st, idx) => {
      const sx = padX + 24 + idx * (colW + colGap);
      fillRoundRect(ctx, sx, sy, 5, colH, 2.5, st.color);
      ctx.fillStyle = st.textColor;
      ctx.font = `900 18px ${FONT_SANS}`;
      drawFitText(ctx, st.title, sx + 16, sy + 14, colW - 18, 'left', 'middle');
      ctx.fillStyle = '#E5E7EB';
      ctx.font = `700 17px ${FONT_SANS}`;
      drawWrappedLines(ctx, st.body, sx + 16, sy + 44, colW - 18, 26, 3, 'left');
    });
  }

  ctx.strokeStyle = '#1E222A';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX + 24, cy + insH - 40);
  ctx.lineTo(padX + contentW - 24, cy + insH - 40);
  ctx.stroke();

  ctx.fillStyle = '#8E95A2';
  ctx.font = `600 ${isPortrait ? 16 : 14.5}px ${FONT_MONO}`;
  drawFitText(
    ctx,
    `bot.js 校验 SHA-256：${fA.short} ${String(fA.codeSha256 || '6b777b9f').slice(0, 8)} · ${fB.short} ${String(fB.codeSha256 || '59a8efc1').slice(0, 8)} · 零人工干预`,
    padX + 24,
    cy + insH - 20,
    contentW - 48,
    'left',
    'middle'
  );
  ctx.restore();
}

export function renderDuel1v1Frame(ctx, replay, edl, frameIdx, aspect, assets, options = {}) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const seg = tl.segment;
  const fighters = getFighters(replay);
  fighters._assets = assets;
  const [fA, fB] = fighters;

  if (seg.act === 'outro_verdict') {
    drawDuelOutroVerdictScreen(ctx, W, H, replay, seg, fighters, assets, tl.progress);
    return;
  }

  const rounds = replay?.rounds || [];
  const roundIdx = clamp(Number(seg.roundIndex ?? 0), 0, Math.max(0, rounds.length - 1));
  const round = rounds[roundIdx] || { frames: [], maze: { walls: [] }, events: [], killCam: null };
  const frameData = interpolateRoundFrame(round.frames || [], tl.sourceTick);
  const completedCount = Number(seg.completedRounds ?? roundIdx);
  const scoreState = getScoreUpToRound(replay, completedCount, fA.id, fB.id);

  const skin = options?.skin || edl?.skin || 'clean_light';
  const useBattleCity = skin === 'classic_battle_city';
  const isKillCam = seg.act === 'kill_cam' || seg.act === 'kill_cam_impact';
  const isIntro = seg.act === 'intro_title';
  const isDark = isKillCam || isIntro;
  const arenaDark = isDark || useBattleCity;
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
    topBar = { x: pad, y: 112, w: W - pad * 2, h: 116 };
    arenaBox = { x: pad, y: 240, w: W - pad * 2, h: 740 };
    railBox = { x: pad, y: 994, w: W - pad * 2, h: 814 }; // ends y=1808 -> crisp 112px social safe-zone!
  } else {
    const pad = 20;
    topBar = { x: pad, y: 14, w: W - pad * 2, h: 108 };
    arenaBox = { x: pad, y: 132, w: W - pad * 2, h: 616 };
    railBox = { x: pad, y: 758, w: W - pad * 2, h: 666 };
  }

  // 1. Top 1v1 Championship Scoreboard
  drawDuelScoreboardBar(ctx, topBar, fighters, scoreState, roundIdx, rounds.length || 5, frameData.t ?? 0, seg, isDark, isPortrait);

  // 2. Main Maze Arena Viewport
  const arenaW = replay.meta?.arena?.width || 960;
  const arenaH = replay.meta?.arena?.height || 640;
  const cellSize = replay.meta?.arena?.cellSize || 80;

  ctx.save();
  fillRoundRect(ctx, arenaBox.x, arenaBox.y, arenaBox.w, arenaBox.h, 10, arenaDark ? '#0C0D10' : '#FFFFFF');
  strokeRoundRect(
    ctx,
    arenaBox.x,
    arenaBox.y,
    arenaBox.w,
    arenaBox.h,
    10,
    isKillCam ? '#F5B82E' : frameData.rampage ? '#FF4D4F' : '#E5E7EB',
    isKillCam || frameData.rampage ? 2.2 : 1.2
  );
  ctx.beginPath();
  ctx.rect(arenaBox.x + 2, arenaBox.y + 2, arenaBox.w - 4, arenaBox.h - 4);
  ctx.clip();

  const fitMargin = 26;
  const baseScale = Math.min((arenaBox.w - fitMargin * 2) / arenaW, (arenaBox.h - fitMargin * 2) / arenaH);
  const zoom = seg.camera?.zoom || 1.0;
  let camX = arenaW / 2;
  let camY = arenaH / 2;

  if (zoom > 1.05 && round.killCam) {
    const tr = round.killCam.ricochetTrail || [];
    const startT = round.killCam.rewindStartTick ?? round.killCam.startTick ?? 0;
    const peakT = round.killCam.killTick ?? round.killCam.peakTick ?? startT + 1;
    const victimTank = (frameData.tanks || []).find((t) => t.id === round.killCam.victimId);
    if (tr.length >= 2) {
      const frac = seg.act === 'kill_cam_impact' ? 1 : clamp((tl.sourceTick - startT) / Math.max(1, peakT - startT), 0, 1);
      const idx = Math.min(tr.length - 1, Math.floor(frac * (tr.length - 1)));
      const nextIdx = Math.min(tr.length - 1, idx + 1);
      const loc = frac * (tr.length - 1) - idx;
      camX = lerp(tr[idx][0], tr[nextIdx][0], loc);
      camY = lerp(tr[idx][1], tr[nextIdx][1], loc);
    } else if (victimTank) {
      camX = victimTank.x;
      camY = victimTank.y;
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

  const curWalls = activeWallsAtTick(round, tl.sourceTick);
  if (useBattleCity && !isDark) {
    drawBattleCityBackdrop(ctx, arenaW, arenaH, cellSize, false);
    if (frameData.rampage) strokeRoundRect(ctx, -4, -4, arenaW + 8, arenaH + 8, 4, '#FF4D4F', 5);
    drawBattleCityWalls(ctx, curWalls, arenaW, arenaH, frameIdx, false);
  } else {
    // Clean subtle grid
    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.06)' : '#F1F3F5';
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
  drawPickups(ctx, frameData.pickups, frameIdx, arenaDark);

  const isKillImpact = seg.act === 'kill_cam_impact';
  let bounceHits = [];
  if (isKillCam && round.killCam) {
    drawKillCamIntrospectionOverlay(ctx, round.killCam, tl.sourceTick, isKillImpact);
    bounceHits = drawKillCamLaserTrail(ctx, round.killCam, tl.sourceTick, frameIdx, isKillImpact);
  }

  drawBullets(ctx, frameData.bullets, arenaDark, isKillCam ? round.killCam?.bulletId : null);

  for (const t of frameData.tanks || []) {
    const fighter = t.id === fA.id ? fA : fB;
    const isKillFocus = isKillCam && round.killCam?.killerId === t.id;
    const isVictimFocus = isKillCam && round.killCam?.victimId === t.id;
    if (t.alive) {
      drawTankSprite(ctx, t, fighter, arenaDark, isKillFocus, isVictimFocus, frameIdx);
    } else {
      drawDestroyedTankAndImpact(ctx, t, fighter, round.killCam?.hitPos, arenaDark, frameIdx, isKillImpact);
    }
  }
  if (isKillImpact && round.killCam?.hitPos) {
    drawDestroyedTankAndImpact(ctx, null, null, round.killCam.hitPos, isDark, frameIdx, true);
  }
  ctx.restore();

  // Screen-space bounce badges (#1..#N) during Kill-Cam
  if (isKillCam && bounceHits.length) {
    const scaleTotal = baseScale * zoom;
    for (const bh of bounceHits) {
      const sx = arenaBox.x + arenaBox.w / 2 + (bh.pt[0] - camX) * scaleTotal;
      const sy = arenaBox.y + arenaBox.h / 2 + (bh.pt[1] - camY) * scaleTotal;
      const bx = clamp(sx + 14, arenaBox.x + 14, arenaBox.x + arenaBox.w - 58);
      const by = clamp(sy - 14, arenaBox.y + 62, arenaBox.y + arenaBox.h - 56);
      fillRoundRect(ctx, bx, by, 44, 26, 6, 'rgba(11,12,14,0.92)');
      strokeRoundRect(ctx, bx, by, 44, 26, 6, '#F5B82E', 1.4);
      ctx.fillStyle = '#FEF08A';
      ctx.font = `800 14px ${FONT_MONO}`;
      drawFitText(ctx, `#${bh.idx}`, bx + 22, by + 13.5, 36, 'center', 'middle');
    }
  }

  // Top-center Arena Pill (Sudden Death OR Kill-Cam)
  if (isKillCam && seg.banner?.badge) {
    const pw = Math.min(arenaBox.w - 40, 560);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, 'rgba(17,19,21,0.94)');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 36, 18, '#F5B82E', 1.6);
    ctx.fillStyle = '#FDE68A';
    ctx.font = `800 16px ${FONT_SANS}`;
    drawFitText(ctx, seg.banner.badge, px + pw / 2, arenaBox.y + 32.5, pw - 28, 'center', 'middle');
  } else if (frameData.rampage && !isIntro && seg.act !== 'round_winner') {
    const pw = Math.min(arenaBox.w - 40, 380);
    const px = arenaBox.x + (arenaBox.w - pw) / 2;
    fillRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, '#7F1D1D');
    strokeRoundRect(ctx, px, arenaBox.y + 14, pw, 34, 17, '#F5B82E', 1.5);
    ctx.fillStyle = '#FEF3C7';
    ctx.font = `800 15px ${FONT_SANS}`;
    drawFitText(ctx, '⚔  20s 死斗崩墙 · 无限连发模式', px + pw / 2, arenaBox.y + 31.5, pw - 24, 'center', 'middle');
  }

  // Bottom Arena Banner (Round Winner or Kill-Cam Caption)
  if ((seg.act === 'round_winner' || isKillCam) && (seg.banner?.caption || seg.banner?.badge)) {
    const txt = seg.act === 'round_winner' ? seg.banner?.badge : seg.banner?.caption;
    if (txt) {
      const cw = Math.min(arenaBox.w - 40, Math.max(360, txt.length * 17 + 72));
      const cx = arenaBox.x + (arenaBox.w - cw) / 2;
      const cy = arenaBox.y + arenaBox.h - 54;
      fillRoundRect(ctx, cx, cy, cw, 38, 19, 'rgba(17,19,21,0.94)');
      strokeRoundRect(ctx, cx, cy, cw, 38, 19, '#F5B82E', 1.6);
      ctx.fillStyle = '#FEF3C7';
      ctx.font = `800 16px ${FONT_SANS}`;
      drawFitText(ctx, txt, cx + cw / 2, cy + 19.5, cw - 28, 'center', 'middle');
    }
  }
  ctx.restore();

  // 3. Right Rail (16:9) / Bottom Dock (9:16)
  if (isKillCam) {
    drawKillCamPanel(ctx, railBox, round, frameData, fighters, assets, isKillImpact ? 1.0 : tl.progress, isPortrait);
  } else if (isIntro) {
    fillRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#111315');
    strokeRoundRect(ctx, railBox.x, railBox.y, railBox.w, railBox.h, 10, '#262B34', 1);
  } else {
    drawLiveDuelTelemetryPanel(ctx, railBox, replay, round, frameData, fighters, assets, isPortrait);
  }

  // 4. Optional Opening Bo5 Viral Title Card Overlay
  if (isIntro) {
    drawDuelIntroTitleOverlay(ctx, W, H, fighters, seg, assets, tl.progress);
  }

  ctx.restore();
}
