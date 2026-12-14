/**
 * Broadcast-grade Deterministic 60fps Canvas Renderer for AI 斗地主复式测评 (Dou Di Zhu).
 * Features:
 * - Bot Studio 1.0.39's 55 original poker SVGs with strict-fit zero-overlap fanning
 * - Persistent Single-Match Continuity & Provenance Top Pill (zero "multiple games / fake" confusion)
 * - Live DouZero Win-Rate Tug-of-War bar + Remaining Big-Card Counter + Duplicate Mirror Comparison
 * - Dedicated live「AI 实时思维链」panel on EVERY turn (16:9 right rail & 9:16/3:4 bottom dock)
 * - Dark Tactical「同局读心慢放 · AI 读心视角」3-candidate WP% delta play tree
 *
 * UI/Color redline compliance (ui-web.md): ZERO dark-green / army-green / olive surfaces.
 */
import {
  FONT_SANS,
  FONT_MONO,
  clamp,
  lerp,
  easeOutCubic,
  easeOutBack,
  fillRoundRect,
  strokeRoundRect,
  drawFitText,
  drawWrappedLines,
  resolveTimelineFrame,
  cardIdToMeta,
  drawModelBadgeIcon,
  extractDdzCot,
} from './shared-utils.mjs';

function sortCardDesc(a, b) {
  return Number(b) - Number(a);
}

const PATTERN_LABELS = {
  single: '单张',
  pair: '对子',
  triple: '三张',
  'triple-single': '三带一',
  'triple-pair': '三带二',
  straight: '顺子',
  'pair-run': '连对',
  'triple-run': '飞机',
  'airplane-single': '飞机带单',
  'airplane-pair': '飞机带对',
  'four-singles': '四带二',
  'four-pairs': '四带两对',
  bomb: '💣 炸弹 ×2',
  rocket: '🚀 王炸 ×2',
  pass: '不出',
};

function formatDealLabel(rawId) {
  if (!rawId) return '复式同牌局';
  const s = String(rawId).trim();
  const numMatch = s.match(/(\d+)/);
  if (numMatch) {
    return `复式 #${numMatch[1].padStart(2, '0')} 局`;
  }
  return '复式同牌局';
}

function participantBySeat(replay, seat) {
  return (
    (replay.participants || []).find((p) => Number(p.seat) === Number(seat)) || {
      seat,
      id: `seat_${seat}`,
      displayName: `AI-${seat + 1}`,
      colorHex: seat === 0 ? '#D97706' : seat === 1 ? '#2563EB' : '#7C3AED',
    }
  );
}

/**
 * Reconstruct exact God-view table state at `turnIdx`.
 * When `beforeTurn === true`, stops right before applying `turns[turnIdx]` so viewers
 * see the AI still holding its cards while deliberating in `AI 读心视角`.
 */
function reconstructDdzState(replay, turnIdx, beforeTurn = false) {
  const initialHands = (replay.deal?.initialHands || [[], [], []]).map((h) => h.slice());
  const bottomCards = (replay.deal?.bottomCards || []).slice();
  const turns = replay.turns || [];
  let landlordSeat = null;
  let multiplier = 1;
  let baseBid = 1;
  let highestBid = 0;
  let highestSeat = replay.deal?.dealer ?? 0;
  let bottomRevealed = false;
  const bids = [];
  const lastActionBySeat = [null, null, null];
  let centerPlay = null;
  const recentPlays = [];

  const limit = beforeTurn ? turnIdx - 1 : turnIdx;
  const firstPlay = turns.find((x) => x && x.phase !== 'bid' && x.oracleEval?.landlordWinProbBefore != null);
  let winProb = firstPlay?.oracleEval?.landlordWinProbBefore ?? 0.5;
  let winProbBefore = winProb;
  const winProbCurve = [{ turn: 1, wp: winProb, isBomb: false, blunderDelta: 0, label: '开局' }];

  for (let i = 0; i <= Math.min(limit, turns.length - 1); i++) {
    const t = turns[i];
    if (!t) continue;
    const seat = Number(t.seat ?? 0);
    if (t.phase === 'bid' || t.action?.type === 'bid') {
      const amt = Number(t.action?.amount ?? (/\d/.test(t.action?.label || '') ? Number(t.action.label.match(/\d/)[0]) : 0));
      bids.push({ seat, amount: amt, label: t.action?.label || (amt ? `叫 ${amt} 分` : '不叫') });
      lastActionBySeat[seat] = { type: 'bid', label: amt ? `叫 ${amt} 分` : '不叫', speech: t.speech || '' };
      if (amt > highestBid) {
        highestBid = amt;
        highestSeat = seat;
      }
      if (amt === 3 || bids.length === 3) {
        landlordSeat = highestBid > 0 ? highestSeat : replay.deal?.dealer ?? 0;
        baseBid = Math.max(1, highestBid);
        if (!bottomRevealed) {
          initialHands[landlordSeat].push(...bottomCards);
          bottomRevealed = true;
        }
      }
    } else {
      if (landlordSeat === null) {
        landlordSeat = replay.settlement?.landlordSeat ?? (t.role === 'landlord' ? seat : 0);
        if (!bottomRevealed) {
          initialHands[landlordSeat].push(...bottomCards);
          bottomRevealed = true;
        }
      }
      if (t.action?.type === 'pass') {
        lastActionBySeat[seat] = { type: 'pass', label: '不出', cards: [], speech: t.speech || '' };
      } else {
        const cards = (t.action?.cards || []).slice();
        for (const c of cards) {
          const idx = initialHands[seat].indexOf(c);
          if (idx >= 0) initialHands[seat].splice(idx, 1);
        }
        const pat = t.action?.pattern || '';
        if (pat === 'bomb' || pat === 'rocket') multiplier *= 2;
        if (t.stateAfter?.multiplier) multiplier = t.stateAfter.multiplier;
        const playObj = {
          turn: t.turn ?? i + 1,
          seat,
          cards: cards.slice().sort(sortCardDesc),
          pattern: pat,
          label: t.action?.label || '',
          speech: t.speech || '',
        };
        lastActionBySeat[seat] = { type: 'play', ...playObj };
        centerPlay = playObj;
        recentPlays.push(playObj);
      }
    }
    if (t.oracleEval) {
      winProbBefore = t.oracleEval.landlordWinProbBefore ?? winProb;
      winProb = t.oracleEval.landlordWinProbAfter ?? winProb;
      const pat = t.action?.pattern || '';
      winProbCurve.push({
        turn: t.turn ?? i + 1,
        wp: winProb,
        before: winProbBefore,
        isBomb: pat === 'bomb' || pat === 'rocket',
        blunderDelta: Number(t.oracleEval.blunderDelta || 0),
        actorSeat: seat,
        label: t.action?.chineseLabel || t.action?.label || '',
      });
    }
  }

  const activeTurn = turnIdx >= 0 && turnIdx < turns.length ? turns[turnIdx] : turns[0] || null;
  let previewDropPoint = null;
  if (beforeTurn && activeTurn?.oracleEval?.landlordWinProbBefore != null) {
    winProb = activeTurn.oracleEval.landlordWinProbBefore;
    winProbBefore = winProb;
    if (activeTurn.oracleEval.landlordWinProbAfter != null) {
      previewDropPoint = {
        turn: activeTurn.turn ?? turnIdx + 1,
        wp: activeTurn.oracleEval.landlordWinProbAfter,
        before: winProb,
        blunderDelta: Number(activeTurn.oracleEval.blunderDelta || 0),
        isBomb: activeTurn.action?.pattern === 'bomb' || activeTurn.action?.pattern === 'rocket',
        label: activeTurn.action?.chineseLabel || activeTurn.action?.label || '',
      };
    }
  }

  const displayLandlordSeat =
    landlordSeat !== null ? landlordSeat : replay.settlement?.landlordSeat ?? 0;
  const hands = initialHands.map((h) => h.slice().sort(sortCardDesc));

  const rankCounts = {
    BJ: 0, SJ: 0, '2': 0, A: 0, K: 0, Q: 0, J: 0, '10': 0,
    '9': 0, '8': 0, '7': 0, '6': 0, '5': 0, '4': 0, '3': 0,
  };
  const allUnplayed = [...hands[0], ...hands[1], ...hands[2], ...(bottomRevealed ? [] : bottomCards)];
  for (const c of allUnplayed) {
    if (c === 53) rankCounts.BJ++;
    else if (c === 52) rankCounts.SJ++;
    else {
      const r = Math.floor(c / 4) + 3;
      const key = { 15: '2', 14: 'A', 13: 'K', 12: 'Q', 11: 'J' }[r] || String(r);
      if (key in rankCounts) rankCounts[key]++;
    }
  }

  const bombRanksInPlay = new Set();
  for (const h of hands) {
    const cnt = new Map();
    for (const c of h) {
      if (c >= 52) continue;
      const r = Math.floor(c / 4) + 3;
      cnt.set(r, (cnt.get(r) || 0) + 1);
    }
    for (const [r, n] of cnt.entries()) {
      if (n === 4) bombRanksInPlay.add(r);
    }
    if (h.includes(52) && h.includes(53)) bombRanksInPlay.add(17);
  }

  return {
    hands,
    bottomCards,
    bottomRevealed,
    landlordSeat,
    displayLandlordSeat,
    baseBid,
    multiplier,
    bids,
    lastActionBySeat,
    centerPlay,
    recentPlays,
    activeTurn,
    winProb,
    winProbBefore,
    winProbCurve,
    previewDropPoint,
    totalTurns: turns.length || 40,
    rankCounts,
    bombRanksInPlay,
  };
}

function roundRectPathClip(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
  ctx.clip();
}

function drawPokerCard(ctx, assets, cardId, x, y, w, h, opts = {}) {
  const img = assets?.getPokerCard(cardId);
  ctx.save();
  if (opts.shadow) {
    ctx.shadowColor = opts.dark ? 'rgba(0,0,0,0.65)' : 'rgba(15,23,42,0.18)';
    ctx.shadowBlur = opts.shadowBlur ?? 10;
    ctx.shadowOffsetY = 3;
  }
  fillRoundRect(ctx, x, y, w, h, Math.max(4, w * 0.09), '#FFFFFF');
  ctx.shadowColor = 'transparent';

  if (img && img.complete && img.naturalWidth > 0) {
    ctx.save();
    roundRectPathClip(ctx, x, y, w, h, Math.max(4, w * 0.09));
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
  } else {
    const meta = cardIdToMeta(cardId);
    ctx.fillStyle = meta.isRed ? '#DC2626' : '#0F172A';
    ctx.font = `800 ${Math.round(w * 0.34)}px ${FONT_SANS}`;
    drawFitText(ctx, meta.label, x + w / 2, y + h / 2, w - 6, 'center', 'middle');
  }

  strokeRoundRect(
    ctx,
    x,
    y,
    w,
    h,
    Math.max(4, w * 0.09),
    opts.threatHalo ? '#EF4444' : opts.highlightGold ? '#F59E0B' : '#CBD5E1',
    opts.threatHalo || opts.highlightGold ? 2.6 : 1
  );
  ctx.restore();
}

function drawCardRow(ctx, assets, cards, centerX, y, cardW, cardH, maxWidth, opts = {}) {
  const list = cards || [];
  if (!list.length) return;
  const n = list.length;
  const idealStep = Math.round(cardW * (opts.tight ? 0.34 : 0.42));
  const minStep = opts.strictFit ? 6 : 14;
  const fitStep = n <= 1 ? 0 : Math.floor((maxWidth - cardW) / (n - 1));
  const step = n <= 1 ? 0 : Math.min(idealStep, Math.max(minStep, fitStep));
  const totalW = cardW + step * (n - 1);
  const startX = opts.align === 'left' ? centerX : opts.align === 'right' ? centerX - totalW : centerX - totalW / 2;

  for (let i = 0; i < n; i++) {
    const cid = list[i];
    const isThreat =
      opts.highlightThreats &&
      (cid >= 48 || (opts.bombRanks && opts.bombRanks.has(Math.floor(cid / 4) + 3)));
    const lift = isThreat ? -8 : 0;
    drawPokerCard(ctx, assets, cid, startX + i * step, y + lift, cardW, cardH, {
      shadow: true,
      dark: opts.dark,
      threatHalo: isThreat,
      highlightGold: opts.highlightGold,
    });
  }
}

function formatMmSs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function drawContinuityPill(ctx, cx, cy, maxW, h, seg, state, replay, rt = null) {
  const dealLbl = formatDealLabel(replay.meta?.duplicateGroupId);
  const turnNum = state.activeTurn?.turn ?? Math.max(1, (seg.sourceTurnIndex ?? 0) + 1);
  let text, bg, border, fg;

  if (seg.theme === 'dark_gold') {
    text = `🧠 同局读心慢放 · 第 ${turnNum} 手 · 真实对局暂停推演`;
    bg = '#1D170C';
    border = '#F5B82E';
    fg = '#FDE68A';
  } else if (rt?.isThinking) {
    text = `⏳ 1:1 完整实录 · 第 ${turnNum} 手 · 思考 ${rt.elapsedThinkSec.toFixed(1)}s / ${rt.totalThinkSec.toFixed(1)}s · 累计 ${formatMmSs(rt.wallClockSec)}`;
    bg = '#FFFBEB';
    border = '#F5B82E';
    fg = '#92400E';
  } else if (rt?.isFullRealtime) {
    text = `● 1:1 完整实录 · ${dealLbl} · 第 ${turnNum} 手 · 累计 ${formatMmSs(rt.wallClockSec)} · 零剪辑`;
    bg = '#F1F3F5';
    border = '#D1D5DB';
    fg = '#202123';
  } else if (seg.act === 'bomb_impact' || seg.act === 'spring') {
    text = `⚡ 同局高能 · ${dealLbl} · 第 ${turnNum} 手 · ${state.multiplier}倍`;
    bg = '#451215';
    border = '#FF4D4F';
    fg = '#FEF2F2';
  } else {
    text = `● 实机真跑 · ${dealLbl} · 第 ${turnNum} 手 · 同一连续牌局`;
    bg = '#F1F3F5';
    border = '#D1D5DB';
    fg = '#202123';
  }

  ctx.save();
  ctx.font = `800 ${h >= 30 ? 15 : 13.5}px ${FONT_SANS}`;
  const pw = Math.min(maxW, Math.max(290, ctx.measureText(text).width + 36));
  fillRoundRect(ctx, cx - pw / 2, cy - h / 2, pw, h, h / 2, bg);
  strokeRoundRect(ctx, cx - pw / 2, cy - h / 2, pw, h, h / 2, border, 1.4);
  ctx.fillStyle = fg;
  drawFitText(ctx, text, cx, cy + 0.5, pw - 22, 'center', 'middle');
  ctx.restore();
}

function drawWinRateTugBar(ctx, box, replay, state, displayWinProb, deltaPct, isDark) {
  const { x, y, w, h } = box;
  const llSeat = state.displayLandlordSeat;
  const ll = participantBySeat(replay, llSeat);
  const f1 = participantBySeat(replay, (llSeat + 1) % 3);
  const f2 = participantBySeat(replay, (llSeat + 2) % 3);

  const wp = clamp(displayWinProb, 0.04, 0.96);
  const llPct = (wp * 100).toFixed(1);
  const fmPct = ((1 - wp) * 100).toFixed(1);

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, isDark ? '#111315' : '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, isDark ? '#262B34' : '#E5E7EB', 1);

  const padX = 16;
  const labelY = y + 18;
  ctx.font = `800 ${w <= 1080 ? 17 : 15}px ${FONT_SANS}`;
  ctx.fillStyle = isDark ? '#FF6B6B' : '#B91C1C';
  drawFitText(ctx, `👑 地主 ${ll.displayName}  ${llPct}%`, x + padX, labelY, w * 0.44, 'left', 'middle');

  ctx.fillStyle = isDark ? '#60A5FA' : '#1D4ED8';
  drawFitText(ctx, `${fmPct}%  农民 ${f1.displayName} + ${f2.displayName}`, x + w - padX, labelY, w * 0.46, 'right', 'middle');

  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `700 ${w <= 1080 ? 13 : 12}px ${FONT_SANS}`;
  drawFitText(ctx, '实时胜率拔河', x + w / 2, labelY, 120, 'center', 'middle');

  const barX = x + padX;
  const barY = y + 32;
  const barW = w - padX * 2;
  const barH = Math.max(12, h - 42);
  const splitX = barX + barW * wp;

  fillRoundRect(ctx, barX, barY, barW, barH, barH / 2, '#2563EB');
  ctx.save();
  roundRectPathClip(ctx, barX, barY, barW, barH, barH / 2);
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(barX, barY, splitX - barX, barH);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(splitX - 2, barY, 4, barH);
  ctx.restore();

  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillRect(barX + barW / 2 - 1, barY + 2, 2, barH - 4);

  if (Math.abs(deltaPct) >= 5) {
    const sign = deltaPct > 0 ? '+' : '';
    const dText = `地主 ${sign}${deltaPct.toFixed(1)}%`;
    const dw = 114;
    const dx = clamp(splitX - dw / 2, barX, barX + barW - dw);
    fillRoundRect(ctx, dx, barY - 2, dw, barH + 4, 8, deltaPct > 0 ? '#991B1B' : '#1E3A8A');
    strokeRoundRect(ctx, dx, barY - 2, dw, barH + 4, 8, '#F5B82E', 1.4);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 12px ${FONT_MONO}`;
    drawFitText(ctx, dText, dx + dw / 2, barY + barH / 2, dw - 8, 'center', 'middle');
  }
  ctx.restore();
}

function drawSeatBox(ctx, box, participant, roleLabel, isLandlord, handCards, actionChip, isActing, isFocusedDark, assets, opts = {}) {
  const { x, y, w, h } = box;
  const isDark = opts.isDark;
  const dim = isDark && !isFocusedDark;

  ctx.save();
  if (dim) ctx.globalAlpha = 0.52;

  const bg = isDark ? (isFocusedDark ? '#171A1F' : '#111315') : '#FFFFFF';
  const border = isFocusedDark
    ? '#F5B82E'
    : isActing
      ? isLandlord
        ? '#DC2626'
        : '#2563EB'
      : isDark
        ? '#262B34'
        : '#E5E7EB';

  fillRoundRect(ctx, x, y, w, h, 10, bg);
  strokeRoundRect(ctx, x, y, w, h, 10, border, isFocusedDark || isActing ? 2.2 : 1);

  const pad = 12;
  const headY = y + 22;
  drawModelBadgeIcon(ctx, assets, participant, x + pad + 14, headY, 28, isDark);

  ctx.fillStyle = isDark ? '#F8FAFC' : '#0F172A';
  ctx.font = `800 16px ${FONT_SANS}`;
  drawFitText(ctx, participant.displayName || participant.id, x + pad + 34, headY, w * 0.42, 'left', 'middle');

  const roleW = 58;
  const roleX = x + w - pad - roleW - 56;
  fillRoundRect(ctx, roleX, headY - 11, roleW, 22, 6, isLandlord ? '#FEF2F2' : '#EFF6FF');
  strokeRoundRect(ctx, roleX, headY - 11, roleW, 22, 6, isLandlord ? '#DC2626' : '#2563EB', 1.1);
  ctx.fillStyle = isLandlord ? '#B91C1C' : '#1D4ED8';
  ctx.font = `800 12px ${FONT_SANS}`;
  drawFitText(ctx, roleLabel, roleX + roleW / 2, headY, roleW - 6, 'center', 'middle');

  const cntX = x + w - pad - 48;
  const lowWarn = handCards.length > 0 && handCards.length <= 2;
  fillRoundRect(ctx, cntX, headY - 11, 48, 22, 6, lowWarn ? '#DC2626' : isDark ? '#1E293B' : '#F1F5F9');
  ctx.fillStyle = lowWarn ? '#FFFFFF' : isDark ? '#E2E8F0' : '#0F172A';
  ctx.font = `800 12px ${FONT_MONO}`;
  drawFitText(ctx, `${handCards.length}张`, cntX + 24, headY, 44, 'center', 'middle');

  const cardH = Math.min(opts.maxCardH || 104, h - 54);
  const cardW = Math.round(cardH * 0.72);
  const cardY = y + h - cardH - 10;
  drawCardRow(ctx, assets, handCards, x + w / 2, cardY, cardW, cardH, w - pad * 2, {
    dark: isDark,
    tight: handCards.length >= 14,
    highlightThreats: isDark && !isFocusedDark,
    bombRanks: opts.bombRanks,
  });

  if (opts.thinkingLabel) {
    const chW = 180;
    const pulse = 0.55 + 0.45 * Math.sin((opts.frameIdx || 0) * 0.2);
    fillRoundRect(ctx, x + w - pad - chW, y + 40, chW, 24, 12, '#FFFBEB');
    strokeRoundRect(ctx, x + w - pad - chW, y + 40, chW, 24, 12, `rgba(245, 184, 46, ${pulse.toFixed(2)})`, 1.5);
    ctx.fillStyle = '#92400E';
    ctx.font = `800 12px ${FONT_MONO}`;
    drawFitText(ctx, opts.thinkingLabel, x + w - pad - chW / 2, y + 52, chW - 12, 'center', 'middle');
  } else if (actionChip && (actionChip.type === 'pass' || (actionChip.type === 'bid' && !opts.bottomRevealed))) {
    const chW = 84;
    fillRoundRect(ctx, x + w - pad - chW, y + 40, chW, 22, 11, isDark ? '#1E293B' : '#F1F5F9');
    ctx.fillStyle = isDark ? '#CBD5E1' : '#475569';
    ctx.font = `700 12px ${FONT_SANS}`;
    drawFitText(ctx, actionChip.label, x + w - pad - chW / 2, y + 51, chW - 10, 'center', 'middle');
  }
  ctx.restore();
}

/**
 * Real Visual Data Chart #1: Live Win-Rate Trajectory Curve (胜率走势图)
 * Plots actual `winProbCurve[0..currentTurn]` with 50% midline, Landlord/Farmer area fill,
 * bomb pins, and dramatic cliff-drop blunder callout (e.g. T2 50% ↘ 1% · -88.3%)!
 */
function drawWinProbTrajectoryBand(ctx, box, state, isDark, compact, subAct, progress, isThinking = false) {
  const { x, y, w, h } = box;
  const curve = state.winProbCurve || [{ turn: 1, wp: 0.5 }];
  const showPreview = Boolean(!isThinking && state.previewDropPoint && (subAct >= 2 || progress > 0.35));
  const points = showPreview ? [...curve, { ...state.previewDropPoint, isPreview: true }] : curve;

  const headH = compact ? 32 : 28;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${compact ? 20 : 15.5}px ${FONT_SANS}`;
  drawFitText(ctx, '地主胜率走势', x, y + headH / 2, 160, 'left', 'middle');

  const lastPt = points[points.length - 1] || { wp: 0.5 };
  const prevPt = points.length >= 2 ? points[points.length - 2] : lastPt;
  const wpStr = `${(lastPt.wp * 100).toFixed(1)}%`;
  const swingPct = (lastPt.wp - prevPt.wp) * 100;
  const summaryTxt = Math.abs(swingPct) >= 5
    ? `${(prevPt.wp * 100).toFixed(0)}% ${swingPct < 0 ? '↘' : '↗'} ${wpStr}`
    : `当前地主 ${wpStr}`;
  ctx.fillStyle = lastPt.wp < 0.25 ? '#FF4D4F' : lastPt.wp > 0.65 ? '#F5B82E' : isDark ? '#94A3B8' : '#4E5052';
  ctx.font = `800 ${compact ? 20 : 15}px ${FONT_MONO}`;
  drawFitText(ctx, summaryTxt, x + w, y + headH / 2, 240, 'right', 'middle');

  const plotX = x + (compact ? 48 : 38);
  const plotY = y + headH + 8;
  const plotW = w - (compact ? 58 : 44);
  const plotH = Math.max(66, h - headH - (compact ? 28 : 24));
  const midY = plotY + plotH / 2;

  // Flat chart plot canvas + 0% / 50% / 100% gridlines
  fillRoundRect(ctx, plotX, plotY, plotW, plotH, 6, isDark ? '#16191E' : '#F8F9FA');

  ctx.save();
  ctx.font = `600 ${compact ? 14 : 11}px ${FONT_MONO}`;
  ctx.fillStyle = isDark ? '#6B7280' : '#646669';
  drawFitText(ctx, '100%', plotX - 6, plotY + 6, 40, 'right', 'middle');
  drawFitText(ctx, '50%', plotX - 6, midY, 40, 'right', 'middle');
  drawFitText(ctx, '0%', plotX - 6, plotY + plotH - 4, 40, 'right', 'middle');

  ctx.strokeStyle = isDark ? '#2E3440' : '#D1D5DB';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(plotX, midY);
  ctx.lineTo(plotX + plotW, midY);
  ctx.stroke();
  ctx.setLineDash([]);

  const maxTurn = Math.max(12, Math.min(state.totalTurns || 49, Math.max(12, (lastPt.turn || 2) + 4)));
  const xForTurn = (t) => plotX + 10 + clamp((t - 1) / Math.max(1, maxTurn - 1), 0, 1) * (plotW - 20);
  const yForWp = (wp) => plotY + 8 + (1 - clamp(wp, 0, 1)) * (plotH - 16);

  const coords = points.map((pt) => ({ ...pt, px: xForTurn(pt.turn), py: yForWp(pt.wp) }));

  // Area fill relative to 50% midline
  if (coords.length >= 2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(coords[0].px, midY);
    coords.forEach((c) => ctx.lineTo(c.px, c.py));
    ctx.lineTo(coords[coords.length - 1].px, midY);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    grad.addColorStop(0, 'rgba(255, 77, 79, 0.28)');
    grad.addColorStop(0.5, 'rgba(255, 77, 79, 0.04)');
    grad.addColorStop(0.5, 'rgba(59, 130, 246, 0.04)');
    grad.addColorStop(1, 'rgba(59, 130, 246, 0.28)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Main curve stroke
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1];
      const b = coords[i];
      ctx.save();
      ctx.strokeStyle = b.isPreview || b.blunderDelta <= -0.25 ? '#FF4D4F' : b.wp >= 0.5 ? '#F5B82E' : '#3B82F6';
      ctx.lineWidth = compact ? 3.5 : 2.8;
      if (b.isPreview) ctx.setLineDash([7, 5]);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(a.px, a.py);
      ctx.lineTo(b.px, b.py);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Highlight biggest blunder cliff-drop + bombs + current active dot
  let worstBlunder = null;
  for (const c of coords) {
    if (c.blunderDelta <= -0.25 && (!worstBlunder || c.blunderDelta < worstBlunder.blunderDelta)) {
      worstBlunder = c;
    }
    if (c.isBomb) {
      ctx.beginPath();
      ctx.arc(c.px, c.py, compact ? 5.5 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#FF4D4F';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  const cur = coords[coords.length - 1];
  if (cur) {
    ctx.beginPath();
    ctx.arc(cur.px, cur.py, compact ? 7 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = cur.blunderDelta <= -0.25 ? '#FF4D4F' : '#F5B82E';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Callout annotation for dramatic cliff-drop (e.g. T2 -88.3%)
  if (worstBlunder) {
    const tagTxt = `T${worstBlunder.turn} 恶手 ${(worstBlunder.blunderDelta * 100).toFixed(1)}%`;
    ctx.font = `800 ${compact ? 16 : 12.5}px ${FONT_MONO}`;
    const tw = ctx.measureText(tagTxt).width + 18;
    const th = compact ? 26 : 22;
    const tx = clamp(worstBlunder.px + 12, plotX + 8, plotX + plotW - tw - 8);
    const ty = clamp(worstBlunder.py - th - 6, plotY + 6, plotY + plotH - th - 6);
    fillRoundRect(ctx, tx, ty, tw, th, 5, '#451215');
    strokeRoundRect(ctx, tx, ty, tw, th, 5, '#FF4D4F', 1.2);
    ctx.fillStyle = '#FECACA';
    drawFitText(ctx, tagTxt, tx + tw / 2, ty + th / 2 + 0.5, tw - 10, 'center', 'middle');
  }

  // Clean mathematically accurate x-axis markers (第1手 .. 第maxTurn手 + active turn tick!)
  ctx.fillStyle = isDark ? '#6B7280' : '#646669';
  ctx.font = `600 ${compact ? 13.5 : 11}px ${FONT_MONO}`;
  drawFitText(ctx, '第1手', plotX + 6, plotY + plotH + 11, 56, 'left', 'middle');
  if (cur && cur.turn > 1 && cur.turn < maxTurn) {
    ctx.fillStyle = isDark ? '#F5B82E' : '#B45309';
    ctx.font = `700 ${compact ? 13.5 : 11}px ${FONT_MONO}`;
    drawFitText(ctx, `T${cur.turn}`, clamp(cur.px, plotX + 54, plotX + plotW - 54), plotY + plotH + 11, 44, 'center', 'middle');
  }
  ctx.fillStyle = isDark ? '#6B7280' : '#646669';
  ctx.font = `600 ${compact ? 13.5 : 11}px ${FONT_MONO}`;
  drawFitText(ctx, `第${maxTurn}手`, plotX + plotW - 4, plotY + plotH + 11, 72, 'right', 'middle');
  ctx.restore();
}

/**
 * Big Readable AI CoT vs DouZero Verdict Contrast Band (ZERO hollow boxes, ZERO tiny 13px text!)
 */
function drawCotVsRealityBand(ctx, box, replay, state, assets, isDark, compact, rt = null) {
  const { x, y, w, h } = box;
  const turn = state.activeTurn;
  const actor = participantBySeat(replay, turn?.seat ?? state.displayLandlordSeat);
  const cot = extractDdzCot(turn);
  const isNative = cot.sourceKind === 'native_reasoning';
  const isThinking = Boolean(rt?.isThinking);
  const isForcedPass = Boolean(rt?.forcedPass);
  let cy = y;

  // Row 1: Actor badge + Title + Honest Source tag + Latency/Tokens (or live ticking think clock!)
  const rowH = compact ? 36 : 38;
  const iconSz = compact ? 28 : 26;
  drawModelBadgeIcon(ctx, assets, actor, x + iconSz / 2, cy + rowH / 2, iconSz, isDark);

  const metaBits = [];
  if (turn) metaBits.push(`第 ${turn.turn ?? 1} 手`);
  if (isThinking) {
    metaBits.push(`思考中 ${rt.elapsedThinkSec.toFixed(1)}s / ${rt.totalThinkSec.toFixed(1)}s`);
  } else {
    if (cot.latencyMs > 0) metaBits.push(`${(cot.latencyMs / 1000).toFixed(1)}s`);
    if (cot.tokens > 0) metaBits.push(`${cot.tokens}t`);
  }
  const metaTxt = metaBits.join(' · ');

  const srcLabel = isThinking ? '实时推演中' : isForcedPass ? '规则过牌' : cot.sourceLabel;
  const srcW = compact ? 112 : 84;
  const srcX = x + w - srcW;
  fillRoundRect(
    ctx,
    srcX,
    cy + (compact ? 5 : 4),
    srcW,
    compact ? 26 : 22,
    5,
    isThinking ? '#FFFBEB' : isNative ? (isDark ? '#2B1B3D' : '#F3E8FF') : isDark ? '#1B2333' : '#EFF6FF'
  );
  ctx.fillStyle = isThinking ? '#B45309' : isNative ? (isDark ? '#D8B4FE' : '#7E22CE') : isDark ? '#93C5FD' : '#1D4ED8';
  ctx.font = `800 ${compact ? 15 : 11.5}px ${FONT_SANS}`;
  drawFitText(ctx, srcLabel, srcX + srcW / 2, cy + (compact ? 18 : 15), srcW - 8, 'center', 'middle');

  if (compact) {
    ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
    ctx.font = `800 22px ${FONT_SANS}`;
    drawFitText(ctx, `${actor.displayName} · 思维链`, x + iconSz + 10, cy + rowH / 2, 420, 'left', 'middle');
    if (metaTxt) {
      ctx.fillStyle = isThinking ? '#B45309' : isDark ? '#8E95A2' : '#646669';
      ctx.font = `800 17px ${FONT_MONO}`;
      drawFitText(ctx, metaTxt, srcX - 12, cy + rowH / 2, 340, 'right', 'middle');
    }
  } else {
    ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
    ctx.font = `800 17px ${FONT_SANS}`;
    drawFitText(ctx, `${actor.displayName} · 实时思维链`, x + iconSz + 10, cy + 12, srcX - (x + iconSz + 18), 'left', 'middle');
    ctx.fillStyle = isThinking ? '#B45309' : isDark ? '#8E95A2' : '#646669';
    ctx.font = `700 12.5px ${FONT_MONO}`;
    drawFitText(ctx, metaTxt || '实时决策中', x + iconSz + 10, cy + 31, w - iconSz - 14, 'left', 'middle');
  }
  cy += rowH + (compact ? 8 : 8);

  const verdictH = compact ? 44 : 40;

  // Live Real-Time Character-Streaming CoT Mode (`turn_thinking` during 1:1 full-match!)
  if (isThinking) {
    const prog = clamp(rt.progress ?? 0, 0, 1);
    // Live thinking progress bar
    fillRoundRect(ctx, x, cy, w, 6, 3, isDark ? '#1F242C' : '#E5E7EB');
    fillRoundRect(ctx, x, cy, Math.max(8, w * prog), 6, 3, '#F5B82E');
    cy += 14;

    const rawSource = String(turn?.cot?.rawReasoning || turn?.rawReasoning || turn?.telemetry?.rawReasoning || '').replace(/\s+/g, ' ').trim();
    const steps = cot.steps.length ? cot.steps : ['分析手牌结构与记牌余量', '权衡控场节奏与压制策略'];
    const blink = Math.floor((rt.frameIdx || 0) / 10) % 2 === 0 ? '▌' : '';

    let streamText = '';
    let streamedCount = 0;
    if (rawSource.length > 0) {
      streamedCount = Math.max(12, Math.min(rawSource.length, Math.floor(rawSource.length * prog)));
      const revealed = rawSource.slice(0, streamedCount);
      const winChars = compact ? 150 : 120;
      const tail = revealed.length > winChars ? `…${revealed.slice(revealed.length - winChars)}` : revealed;
      streamText = `${tail}${blink}`;
    } else {
      const joined = steps.join('  ·  ');
      streamedCount = Math.max(6, Math.min(joined.length, Math.floor(joined.length * prog)));
      streamText = `${joined.slice(0, streamedCount)}${blink}`;
    }

    const bodyAvailH = y + h - verdictH - cy - 6;
    const lineH = compact ? 30 : 23;
    const maxLines = Math.max(2, Math.min(compact ? 3 : 4, Math.floor(bodyAvailH / lineH)));
    ctx.fillStyle = isDark ? '#E5E7EB' : '#202123';
    ctx.font = `600 ${compact ? 20 : 15}px ${rawSource.length > 0 ? FONT_MONO : FONT_SANS}`;
    drawWrappedLines(ctx, streamText, x, cy + lineH / 2 - 2, w, lineH, maxLines, 'left');

    // Bottom anchor: live real-time thinking telemetry (no spoilers before card slam!)
    const vy = y + h - verdictH;
    fillRoundRect(ctx, x, vy, w, verdictH, 6, '#FFFBEB');
    fillRoundRect(ctx, x, vy, 5, verdictH, 2.5, '#F5B82E');
    ctx.fillStyle = '#92400E';
    ctx.font = `800 ${compact ? 19 : 14}px ${FONT_SANS}`;
    const footMsg = rawSource.length > 0
      ? `⏳ 实机原生思考流实时生成中 · 已输出 ${streamedCount} / ${rawSource.length} 字`
      : `⏳ 实机推理决策中 · 耗时 ${rt.elapsedThinkSec.toFixed(1)}s / ${rt.totalThinkSec.toFixed(1)}s`;
    drawFitText(ctx, footMsg, x + 16, vy + verdictH / 2 + 0.5, w - 24, 'left', 'middle');
    return;
  }

  if (isForcedPass) {
    ctx.fillStyle = '#4E5052';
    ctx.font = `700 ${compact ? 22 : 16.5}px ${FONT_SANS}`;
    drawFitText(ctx, '无更大牌型 · 规则引擎自动过牌（无需调用模型思考）', x, cy + 28, w, 'left', 'middle');
    const vy = y + h - verdictH;
    fillRoundRect(ctx, x, vy, w, verdictH, 6, '#F1F3F5');
    fillRoundRect(ctx, x, vy, 5, verdictH, 2.5, '#94A3B8');
    ctx.fillStyle = '#4E5052';
    ctx.font = `800 ${compact ? 19 : 14}px ${FONT_SANS}`;
    drawFitText(ctx, '⏭ 唯一合法动作：不出 PASS（0.0s 规则直通）', x + 16, vy + verdictH / 2 + 0.5, w - 24, 'left', 'middle');
    return;
  }

  // Row 2: Big Readable Natural CoT Summary (23px portrait / 17px 16:9!)
  const steps = cot.steps.length ? cot.steps : ['评估手牌牌型结构与控制权', '权衡先手走牌与保留炸弹防线'];
  const joinedThought = steps.join('  ·  ');

  const quoteH = cot.speech ? (compact ? 32 : 28) : 0;
  const thoughtMaxY = y + h - verdictH - quoteH - 8;
  const lineH = compact ? 33 : 26;
  const maxLines = Math.max(2, Math.min(compact ? 3 : 4, Math.floor((thoughtMaxY - cy + 4) / lineH)));

  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `700 ${compact ? 23 : 17}px ${FONT_SANS}`;
  const used = drawWrappedLines(ctx, joinedThought, x, cy + lineH / 2 - 2, w, lineH, maxLines, 'left');
  cy += Math.max(1, used) * lineH + (compact ? 8 : 10);

  // Optional table-talk quote in clean light-blue
  if (cot.speech && cy + quoteH <= y + h - verdictH) {
    ctx.fillStyle = isDark ? '#93C5FD' : '#1D4ED8';
    ctx.font = `700 ${compact ? 19 : 15}px ${FONT_SANS}`;
    drawFitText(ctx, `💬 “${cot.speech}”`, x, cy + quoteH / 2 - 2, w, 'left', 'middle');
  }

  // Bottom Anchor: Crisp Left-Accent DouZero Reality Verdict Strip (ZERO hollow full-box border!)
  const vy = y + h - verdictH;
  const blunder = Number(turn?.oracleEval?.blunderDelta || 0);
  const wpBefore = turn?.oracleEval?.landlordWinProbBefore;
  const wpAfter = turn?.oracleEval?.landlordWinProbAfter;
  const isLandlordActor = turn?.role === 'landlord';
  const actorDeltaPct = wpBefore != null && wpAfter != null ? ((wpAfter - wpBefore) * (isLandlordActor ? 100 : -100)) : 0;

  let vAccent = '#3B82F6';
  let vBg = isDark ? '#171C24' : '#F1F3F5';
  let vFg = isDark ? '#CBD5E1' : '#202123';
  let vText = `✓ 裁判评估：${turn?.telemetry?.intentTag || turn?.action?.chineseLabel || '常规走牌'}`;

  if (blunder <= -0.2) {
    vAccent = '#FF4D4F';
    vBg = isDark ? '#241417' : '#FEF2F2';
    vFg = isDark ? '#FCA5A5' : '#B91C1C';
    vText = `⚠ 裁判诊断：偏离最优解 · 胜率直降 ${(blunder * 100).toFixed(1)}%`;
  } else if (actorDeltaPct >= 10) {
    vAccent = '#F5B82E';
    vBg = isDark ? '#211C10' : '#FFFBEB';
    vFg = isDark ? '#FDE68A' : '#92400E';
    vText = `★ 裁判诊断：强势控场 · 己方胜率 +${actorDeltaPct.toFixed(1)}%`;
  } else if (turn?.oracleEval?.exactMate != null) {
    vAccent = '#F5B82E';
    vBg = isDark ? '#211C10' : '#FFFBEB';
    vFg = isDark ? '#FDE68A' : '#92400E';
    vText = '★ 残局明牌清算 · 精确必胜路线';
  } else if (cot.rawLen > 0) {
    vText = `✓ 原生思考流实录 ${cot.rawLen.toLocaleString('en-US')} 字 · 合法合规出牌`;
  }

  fillRoundRect(ctx, x, vy, w, verdictH, 6, vBg);
  fillRoundRect(ctx, x, vy, 5, verdictH, 2.5, vAccent);
  ctx.fillStyle = vFg;
  ctx.font = `800 ${compact ? 20 : 14.5}px ${FONT_SANS}`;
  drawFitText(ctx, vText, x + 16, vy + verdictH / 2 + 0.5, w - 24, 'left', 'middle');
}

/**
 * Real Visual Data Chart #2: Zero-Centered Diverging Bar Chart for Same-Cards Mirror (同副牌 6 模型得分对照)
 */
function drawDivergingMirrorChart(ctx, box, replay, state, isDark, compact) {
  const { x, y, w, h } = box;
  const mirrors = replay.meta?.mirrorStandings || [];
  if (!mirrors.length) return;

  const llSeat = state.displayLandlordSeat;
  const curLl = participantBySeat(replay, llSeat);
  const normKey = (s) => String(s || '').toLowerCase().replace(/^.*\//, '');
  const curKey = normKey(curLl.id || curLl.modelId);

  const headH = compact ? 30 : 26;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${compact ? 20 : 15.5}px ${FONT_SANS}`;
  drawFitText(ctx, `同副牌 6 模型得分对照 · ${formatDealLabel(replay.meta?.duplicateGroupId).replace(/^复式\s*/, '')}`, x, y + headH / 2, w * 0.72, 'left', 'middle');

  ctx.fillStyle = isDark ? '#8E95A2' : '#646669';
  ctx.font = `600 ${compact ? 15 : 11.5}px ${FONT_SANS}`;
  drawFitText(ctx, '左负 · 0 轴 · 右正', x + w, y + headH / 2, w * 0.28, 'right', 'middle');

  const rows = mirrors.slice(0, 6).slice().sort((a, b) => Number(b.rawScore || 0) - Number(a.rawScore || 0));
  const maxAbs = Math.max(24, ...rows.map((r) => Math.abs(Number(r.rawScore || 0))));

  const rowsTop = y + headH + 6;
  const availH = h - headH - 8;
  const rowPitch = Math.floor(availH / Math.max(1, rows.length));
  const barH = Math.min(compact ? 18 : 16, Math.max(10, rowPitch - 9));

  const nameW = compact ? 204 : 158;
  const scoreW = compact ? 66 : 46;
  const chartX = x + nameW + 10;
  const chartW = Math.max(100, w - nameW - scoreW - 20);
  const zeroX = chartX + chartW / 2;

  // Vertical 0-axis hairline
  ctx.strokeStyle = isDark ? '#3F4654' : '#9CA3AF';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(zeroX, rowsTop);
  ctx.lineTo(zeroX, rowsTop + rows.length * rowPitch);
  ctx.stroke();

  rows.forEach((m, idx) => {
    const ry = rowsTop + idx * rowPitch;
    const midY = ry + rowPitch / 2;
    const val = Number(m.rawScore || 0);
    const isCurrent = normKey(m.modelId || m.displayName) === curKey;
    const isPos = val >= 0;
    const barW = Math.max(8, (Math.abs(val) / maxAbs) * (chartW / 2 - 6));

    if (isCurrent) {
      fillRoundRect(ctx, x - 6, ry + 1, w + 12, rowPitch - 2, 5, isDark ? '#1D1812' : '#FFFBEB');
    }

    // Model label
    ctx.fillStyle = isCurrent ? (isDark ? '#F5B82E' : '#B45309') : isDark ? '#D1D5DB' : '#202123';
    ctx.font = `${isCurrent ? 800 : 700} ${compact ? 19 : 14}px ${FONT_SANS}`;
    const rawName = String(m.displayName || m.modelId);
    const shortName = !compact && rawName.length > 12 ? rawName.replace(/-A3B$/i, '') : rawName;
    const disp = isCurrent ? `${shortName} ★` : shortName;
    drawFitText(ctx, disp, x, midY, nameW, 'left', 'middle');

    // Subtle track
    fillRoundRect(ctx, chartX, midY - barH / 2, chartW, barH, 3, isDark ? '#16191E' : '#F1F3F5');

    // Diverging bar extending left (<0) or right (>=0) from zeroX
    const fillColor = isPos ? '#F5B82E' : isCurrent ? '#FF4D4F' : '#64748B';
    if (isPos) {
      fillRoundRect(ctx, zeroX, midY - barH / 2, barW, barH, 3, fillColor);
    } else {
      fillRoundRect(ctx, zeroX - barW, midY - barH / 2, barW, barH, 3, fillColor);
    }

    // Score readout
    ctx.fillStyle = isPos ? (isDark ? '#F5B82E' : '#B45309') : isCurrent ? '#FF4D4F' : isDark ? '#94A3B8' : '#4E5052';
    ctx.font = `800 ${compact ? 19 : 14}px ${FONT_MONO}`;
    drawFitText(ctx, `${isPos ? '+' : ''}${val}`, x + w, midY, scoreW, 'right', 'middle');
  });
}

/**
 * Unified Flat Editorial Analytics Rail / Dock for Dou Di Zhu
 * Pure Carbon #111315 (Dark Mind-Read) / Pure White #FFFFFF (Light God-View) + 1px Hairline Dividers
 * Bands: (1) Compact Card Counter -> (2) Live Win-Rate Trajectory Chart -> (3) Big Readable CoT vs Reality -> (4) Diverging 6-Model Mirror Bar Chart
 */
function drawDdzAnalyticsPanel(ctx, box, replay, state, assets, isDark, compact, subAct, progress, rt = null) {
  const { x, y, w, h } = box;
  const ranksOrder = ['BJ', 'SJ', '2', 'A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3'];
  const labels = { BJ: '大王', SJ: '小王' };

  ctx.save();
  fillRoundRect(ctx, x, y, w, h, 10, isDark ? '#111315' : '#FFFFFF');
  strokeRoundRect(ctx, x, y, w, h, 10, isDark ? '#262B34' : '#E5E7EB', 1);

  const pad = compact ? 20 : 16;
  const innerW = w - pad * 2;
  let cy = y + (compact ? 12 : 14);

  const drawHairline = (ly) => {
    ctx.strokeStyle = isDark ? '#262B34' : '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + pad, ly);
    ctx.lineTo(x + w - pad, ly);
    ctx.stroke();
  };

  // ── Band 1: Ultra-Compact Remaining Card Counter Matrix ───────────────────
  const latentBombs = state.bombRanksInPlay.size;
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `800 ${compact ? 18 : 15}px ${FONT_SANS}`;
  drawFitText(ctx, '剩余牌追踪 · 记牌器', x + pad, cy + 10, innerW * 0.6, 'left', 'middle');

  if (latentBombs > 0) {
    const bw = compact ? 132 : 108;
    fillRoundRect(ctx, x + w - pad - bw, cy - 2, bw, compact ? 24 : 21, 5, isDark ? '#3B1418' : '#FEF2F2');
    ctx.fillStyle = isDark ? '#FCA5A5' : '#B91C1C';
    ctx.font = `800 ${compact ? 15 : 11.5}px ${FONT_SANS}`;
    drawFitText(ctx, `💣 潜伏炸弹 ×${latentBombs}`, x + w - pad - bw / 2, cy + 10, bw - 8, 'center', 'middle');
  }
  cy += compact ? 26 : 24;

  const cols = compact ? 15 : 5;
  const rows = Math.ceil(ranksOrder.length / cols);
  const gap = 4;
  const cellW = Math.floor((innerW - gap * (cols - 1)) / cols);
  const cellH = compact ? 44 : 36;

  ranksOrder.forEach((rk, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const cx = x + pad + c * (cellW + gap);
    const ry = cy + r * (cellH + gap);
    const count = state.rankCounts[rk] ?? 0;
    const isBig = rk === 'BJ' || rk === 'SJ' || rk === '2' || rk === 'A';
    const isZero = count === 0;

    fillRoundRect(
      ctx, cx, ry, cellW, cellH, 5,
      isZero
        ? (isDark ? '#14171C' : '#F8F9FA')
        : isBig
          ? (isDark ? '#211C10' : '#FFFBEB')
          : (isDark ? '#191C21' : '#F1F3F5')
    );
    ctx.fillStyle = isZero ? (isDark ? '#4B5563' : '#9CA3AF') : isBig ? (isDark ? '#F5B82E' : '#B45309') : isDark ? '#D1D5DB' : '#202123';
    ctx.font = `800 ${compact ? 14 : 12}px ${FONT_SANS}`;
    drawFitText(ctx, labels[rk] || rk, cx + cellW / 2, ry + (compact ? 13 : 11), cellW - 2, 'center', 'middle');

    ctx.fillStyle = isZero ? (isDark ? '#374151' : '#D1D5DB') : count === 4 ? '#FF4D4F' : isDark ? '#F4F5F7' : '#202123';
    ctx.font = `900 ${compact ? 17 : 14}px ${FONT_MONO}`;
    drawFitText(ctx, String(count), cx + cellW / 2, ry + (compact ? 31 : 26), cellW - 2, 'center', 'middle');
  });

  cy += rows * (cellH + gap) + (compact ? 8 : 10);
  drawHairline(cy);
  cy += compact ? 8 : 10;

  // ── Band 2: Real Live Win-Rate Trajectory Curve ───────────────────────────
  const curveH = compact ? 168 : 210;
  drawWinProbTrajectoryBand(ctx, { x: x + pad, y: cy, w: innerW, h: curveH }, state, isDark, compact, subAct, progress, Boolean(rt?.isThinking));
  cy += curveH + (compact ? 8 : 10);
  drawHairline(cy);
  cy += compact ? 10 : 12;

  // ── Band 3: Big Readable AI CoT vs DouZero Reality Contrast ───────────────
  const hasMirrors = (replay.meta?.mirrorStandings || []).length > 0;
  const mirrorH = hasMirrors ? (compact ? 204 : 254) : 0;
  const cotH = Math.max(compact ? 176 : 196, y + h - cy - mirrorH - (hasMirrors ? (compact ? 22 : 26) : pad));
  drawCotVsRealityBand(ctx, { x: x + pad, y: cy, w: innerW, h: cotH }, replay, state, assets, isDark, compact, rt);
  cy += cotH + (compact ? 10 : 12);

  // ── Band 4: Real Zero-Centered Diverging 6-Model Mirror Score Bar Chart ───
  if (hasMirrors && y + h - cy >= 120) {
    drawHairline(cy);
    cy += compact ? 8 : 10;
    drawDivergingMirrorChart(ctx, { x: x + pad, y: cy, w: innerW, h: y + h - cy - pad + 4 }, replay, state, isDark, compact);
  }
  ctx.restore();
}

function drawMindReadOverlay(ctx, stageBox, replay, turn, highlight, subAct, progress, assets) {
  const { x, y, w, h } = stageBox;
  const actor = participantBySeat(replay, turn?.seat ?? 0);
  const candidates = (turn?.telemetry?.candidates || []).slice(0, 3);
  const threats =
    Array.isArray(turn?.telemetry?.suspectThreats) && turn.telemetry.suspectThreats.length > 0
      ? turn.telemetry.suspectThreats
      : [];
  const oracleMode = String(turn?.oracleEval?.mode || replay.meta?.oracleSource || '');
  const oracleBadge =
    oracleMode.includes('exact') || turn?.oracleEval?.exactMate != null
      ? '残局精确必胜解'
      : oracleMode.includes('douzero') || turn?.telemetry?.telemetrySource === 'model_plus_oracle'
        ? 'DouZero WP 推演'
        : '策略胜率推演';

  ctx.save();
  fillRoundRect(ctx, x + 8, y + 8, w - 16, h - 16, 12, '#111315');
  strokeRoundRect(ctx, x + 8, y + 8, w - 16, h - 16, 12, '#F5B82E', 1.8);

  const pad = 20;
  const px = x + 8 + pad;
  const pw = w - 16 - pad * 2;
  let cy = y + 8 + pad;

  ctx.fillStyle = '#FBBF24';
  ctx.font = `900 ${w < 750 ? 18 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, `🧠  ${highlight?.badgeText || `AI 读心视角 · ${actor.displayName}`}`, px, cy + 13, pw * 0.72, 'left', 'middle');

  const srcW = 136;
  fillRoundRect(ctx, px + pw - srcW, cy + 1, srcW, 24, 6, '#1E2433');
  strokeRoundRect(ctx, px + pw - srcW, cy + 1, srcW, 24, 6, '#475569', 1);
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `700 12px ${FONT_SANS}`;
  drawFitText(ctx, oracleBadge, px + pw - srcW / 2, cy + 13, srcW - 10, 'center', 'middle');
  cy += 38;

  // Threat scan bar
  fillRoundRect(ctx, px, cy, pw, 34, 8, '#171219');
  strokeRoundRect(ctx, px, cy, pw, 34, 8, '#7F1D1D', 1.2);
  ctx.fillStyle = '#FCA5A5';
  ctx.font = `700 13.5px ${FONT_SANS}`;
  const baseWp = ((turn?.oracleEval?.landlordWinProbBefore ?? 0.5) * 100).toFixed(1);
  const actorBaseWp = turn?.role === 'landlord' ? baseWp : (100 - Number(baseWp)).toFixed(1);
  const threatPrefix = threats.length ? `⚠ 暗牌威胁扫描：${threats.join(' · ')}` : '⚡ 残局明牌清算';
  drawFitText(ctx, `${threatPrefix}   |   当前己方基准胜率 ${actorBaseWp}%`, px + 14, cy + 17, pw - 28, 'left', 'middle');
  cy += 44;

  const revealCount =
    subAct === 1 ? 0 : subAct === 2 ? Math.max(1, Math.ceil(progress * Math.max(1, candidates.length))) : candidates.length;
  const rowH = Math.min(78, Math.floor((y + h - 18 - cy - 50) / Math.max(1, candidates.length || 3)) - 8);

  if (subAct === 1) {
    fillRoundRect(ctx, px, cy + 14, pw, 92, 10, '#111624');
    strokeRoundRect(ctx, px, cy + 14, pw, 92, 10, '#334155', 1.2);
    ctx.fillStyle = '#FDE68A';
    ctx.font = `800 18px ${FONT_SANS}`;
    drawFitText(ctx, '正在推演 3 条核心出牌分支与对手反制线…', px + pw / 2, cy + 48, pw - 32, 'center', 'middle');
    ctx.fillStyle = '#94A3B8';
    ctx.font = `600 13.5px ${FONT_SANS}`;
    drawFitText(ctx, '同局暂停推演 · 右侧同步展示真实 AI 思维链', px + pw / 2, cy + 78, pw - 32, 'center', 'middle');
  } else {
    const candWinProb = (c) => (c.estWinProb != null ? Number(c.estWinProb) : c.wpPct != null ? Number(c.wpPct) / 100 : 0.5);
    let bestIdx = 0;
    for (let j = 1; j < candidates.length; j++) {
      if (candWinProb(candidates[j]) > candWinProb(candidates[bestIdx])) bestIdx = j;
    }

    candidates.forEach((c, idx) => {
      if (idx >= revealCount) return;
      const ry = cy + idx * (rowH + 9);
      const isChosen = Boolean(c.chosen);
      const isBestOne = idx === bestIdx;
      const deltaRef = c.deltaVsBest != null ? Number(c.deltaVsBest) : Number(c.deltaWinProb || 0);
      const isBlunder = !isBestOne && (c.verdict === 'blunder' || deltaRef <= -0.18);
      const locked = subAct === 3 && isChosen;

      fillRoundRect(ctx, px, ry, pw, rowH, 8, locked ? '#1F1A0F' : isBlunder ? '#201315' : '#171A1F');
      strokeRoundRect(
        ctx,
        px,
        ry,
        pw,
        rowH,
        8,
        locked ? '#F5B82E' : isBestOne ? '#F5B82E' : isBlunder ? '#FF4D4F' : '#262B34',
        locked ? 2.4 : isBestOne ? 1.6 : 1
      );

      const cardZoneW = Math.min(220, pw * 0.34);
      if (Array.isArray(c.cards) && c.cards.length > 0) {
        const mh = Math.min(54, rowH - 14);
        const mw = Math.round(mh * 0.72);
        drawCardRow(ctx, assets, c.cards.slice().sort(sortCardDesc), px + 14, ry + (rowH - mh) / 2, mw, mh, cardZoneW - 22, {
          align: 'left',
          dark: true,
          tight: true,
          strictFit: true,
          highlightGold: locked,
        });
      } else {
        fillRoundRect(ctx, px + 14, ry + rowH / 2 - 16, 104, 32, 8, '#1E293B');
        strokeRoundRect(ctx, px + 14, ry + rowH / 2 - 16, 104, 32, 8, '#475569', 1);
        ctx.fillStyle = '#CBD5E1';
        ctx.font = `800 14px ${FONT_SANS}`;
        drawFitText(ctx, c.label || '不出 PASS', px + 66, ry + rowH / 2, 94, 'center', 'middle');
      }

      const midX = px + cardZoneW + 16;
      const rightW = Math.min(212, pw * 0.31);
      const midW = pw - cardZoneW - rightW - 30;

      ctx.fillStyle = '#F8FAFC';
      ctx.font = `800 16px ${FONT_SANS}`;
      drawFitText(ctx, `${c.label || ''}${locked ? '  ◀ 实出' : ''}`, midX, ry + rowH * 0.34, midW, 'left', 'middle');

      const rawTag = String(c.tag || '');
      const displayTag = !isBestOne && !isBlunder && rawTag.includes('最优') ? '安全备选 · 次优走牌' : rawTag;
      ctx.fillStyle = isBlunder ? '#FCA5A5' : isBestOne ? '#FDE68A' : '#CBD5E1';
      ctx.font = `700 13.5px ${FONT_SANS}`;
      drawFitText(ctx, displayTag, midX, ry + rowH * 0.7, midW, 'left', 'middle');

      const rx = px + pw - rightW - 10;
      const wpVal = clamp(candWinProb(c), 0, 1);
      const dPct = Number(c.deltaWinProb ?? 0) * 100;
      const dSign = dPct >= 0 ? '+' : '';
      ctx.fillStyle = isBlunder ? '#F87171' : isBestOne ? '#FBBF24' : '#E2E8F0';
      ctx.font = `800 15px ${FONT_MONO}`;
      drawFitText(ctx, `${(wpVal * 100).toFixed(1)}%  (${dSign}${dPct.toFixed(1)}%)`, rx + rightW, ry + rowH * 0.34, rightW, 'right', 'middle');

      const barY = ry + rowH * 0.65;
      const barH = 9;
      fillRoundRect(ctx, rx, barY, rightW, barH, 5, '#1E293B');
      fillRoundRect(ctx, rx, barY, Math.max(8, rightW * wpVal), barH, 5, isBlunder ? '#EF4444' : isBestOne ? '#F59E0B' : '#38BDF8');
    });
  }

  if (subAct === 3 || (subAct === 2 && progress > 0.75)) {
    const vText = highlight?.verdictBadge || turn?.telemetry?.intentTag || '精准最优解';
    const isBlunderVerdict = vText.includes('恶手') || vText.includes('失误') || vText.includes('错失');
    const vw = Math.min(pw, Math.max(240, vText.length * 18 + 64));
    const vx = px + (pw - vw) / 2;
    const vy = y + h - 50;
    fillRoundRect(ctx, vx, vy, vw, 32, 16, isBlunderVerdict ? '#7F1D1D' : '#78350F');
    strokeRoundRect(ctx, vx, vy, vw, 32, 16, isBlunderVerdict ? '#F87171' : '#FBBF24', 1.8);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 15px ${FONT_SANS}`;
    drawFitText(ctx, vText, vx + vw / 2, vy + 16, vw - 24, 'center', 'middle');
  }
  ctx.restore();
}

function drawMirrorCompareScreen(ctx, W, H, replay, assets, progress) {
  ctx.save();
  ctx.fillStyle = '#07090F';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const padX = isPortrait ? 52 : 160;
  const contentW = W - padX * 2;
  const topY = isPortrait ? 200 : 88;

  ctx.fillStyle = '#FBBF24';
  ctx.font = `900 ${isPortrait ? 38 : 42}px ${FONT_SANS}`;
  drawFitText(
    ctx,
    `复式同牌对照 · ${formatDealLabel(replay.meta?.duplicateGroupId).replace(/^复式\s*/, '')}`,
    W / 2,
    topY,
    contentW,
    'center',
    'middle'
  );
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 20 : 21}px ${FONT_SANS}`;
  drawFitText(ctx, '完全相同的 54 张发牌与底牌 · 实机真跑同牌盲测成绩', W / 2, topY + 48, contentW, 'center', 'middle');

  const llSeat = replay.settlement?.landlordSeat ?? 0;
  const thisLl = participantBySeat(replay, llSeat);
  const thisScore = replay.settlement?.rawScores?.[thisLl.id] ?? 0;
  const normKey = (s) => String(s || '').toLowerCase().replace(/^.*\//, '');
  const thisKey = normKey(thisLl.id || thisLl.modelId);

  const seen = new Set();
  const rows = [];
  for (const m of replay.meta?.mirrorStandings || []) {
    const mk = normKey(m.modelId || m.displayName);
    if (seen.has(mk)) continue;
    seen.add(mk);
    const isCurrent = mk === thisKey || (m.matchId && m.matchId === replay.meta?.matchId);
    rows.push({
      displayName: `${m.displayName || m.modelId} (${isCurrent ? '本局地主' : m.role === 'landlord' ? '同牌地主' : '同牌农民'})`,
      modelId: m.modelId || m.displayName,
      logoKey: m.logoKey || '',
      colorHex: isCurrent ? thisLl.colorHex || '#F59E0B' : m.colorHex || '#38BDF8',
      rawScore: m.rawScore ?? 0,
      isCurrent,
    });
  }
  if (!seen.has(thisKey)) {
    rows.push({
      displayName: `${thisLl.displayName} (本局地主)`,
      modelId: thisLl.modelId || thisLl.id,
      logoKey: thisLl.logoKey || '',
      colorHex: thisLl.colorHex || '#F59E0B',
      rawScore: thisScore,
      isCurrent: true,
    });
  }
  rows.sort((a, b) => Number(b.rawScore) - Number(a.rawScore));

  const startY = topY + 96;
  const bottomMargin = isPortrait ? 260 : 56;
  const availH = Math.max(240, H - startY - bottomMargin);
  const gap = rows.length >= 6 ? 12 : 18;
  const cardH = Math.min(
    isPortrait ? 124 : 104,
    Math.floor((availH - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length))
  );

  rows.forEach((r, idx) => {
    const appear = easeOutCubic(clamp(progress * 1.8 - idx * 0.1, 0, 1));
    const cy = startY + idx * (cardH + gap) + (1 - appear) * 20;
    const pos = Number(r.rawScore) >= 0;
    ctx.save();
    ctx.globalAlpha = appear;
    fillRoundRect(ctx, padX, cy, contentW, cardH, 14, r.isCurrent ? '#23190B' : '#111624');
    strokeRoundRect(ctx, padX, cy, contentW, cardH, 14, r.isCurrent ? '#F59E0B' : '#273145', r.isCurrent ? 2.6 : 1.4);

    ctx.fillStyle = idx === 0 ? '#FBBF24' : '#94A3B8';
    ctx.font = `900 ${Math.min(28, Math.round(cardH * 0.34))}px ${FONT_MONO}`;
    drawFitText(ctx, `#${idx + 1}`, padX + 42, cy + cardH / 2, 54, 'center', 'middle');

    const iconSz = Math.min(44, Math.round(cardH * 0.56));
    drawModelBadgeIcon(ctx, assets, r, padX + 102, cy + cardH / 2, iconSz, true);

    ctx.fillStyle = '#F8FAFC';
    ctx.font = `800 ${Math.min(25, Math.round(cardH * 0.31))}px ${FONT_SANS}`;
    drawFitText(ctx, r.displayName, padX + 142, cy + cardH / 2, contentW - 310, 'left', 'middle');

    ctx.fillStyle = pos ? '#FBBF24' : '#60A5FA';
    ctx.font = `900 ${Math.min(34, Math.round(cardH * 0.4))}px ${FONT_MONO}`;
    drawFitText(ctx, `${pos ? '+' : ''}${r.rawScore}`, padX + contentW - 30, cy + cardH / 2, 150, 'right', 'middle');
    ctx.restore();
  });
  ctx.restore();
}

function drawDdzIntroTitleOverlay(ctx, W, H, replay, seg, assets, progress) {
  const isPortrait = H > W;
  const pop = easeOutBack(clamp(progress * 3.2, 0, 1));
  const fadeIn = easeOutCubic(clamp(progress * 4.5, 0, 1));
  const banner = seg.banner || {};
  const eyebrow = banner.eyebrow || 'BOT STUDIO · AI 斗地主复式赛 EP.01';
  const line1 = banner.headlineTop || '同一副王炸级手牌！千问35B硬刚5大旗舰，';
  const line2 = banner.headlineAccent || '谁把必胜牌打崩了？';
  const sub = banner.caption || '同牌复式实测 · 实时思维链全公开';

  const mirrors = replay.meta?.mirrorStandings || [];
  const logoModels = mirrors.length
    ? mirrors.slice(0, 6).map((m) => ({
        modelId: m.modelId || m.displayName,
        displayName: m.displayName || m.modelId,
        logoKey: m.logoKey || '',
        colorHex: m.colorHex || '#F59E0B',
      }))
    : (replay.participants || []).slice(0, 3);

  ctx.save();
  ctx.fillStyle = `rgba(5, 8, 15, ${0.72 * fadeIn})`;
  ctx.fillRect(0, 0, W, H);

  const cardW = isPortrait ? W - 64 : Math.min(1440, W - 160);
  const cardH = isPortrait ? 560 : 426;
  const cx = W / 2;
  const cy = isPortrait ? H * 0.44 : H * 0.5;

  ctx.translate(cx, cy);
  const scale = 0.94 + 0.06 * pop;
  ctx.scale(scale, scale);
  ctx.globalAlpha = fadeIn;

  const x = -cardW / 2;
  const y = -cardH / 2;

  fillRoundRect(ctx, x, y, cardW, cardH, 22, 'rgba(10, 14, 24, 0.96)');
  strokeRoundRect(ctx, x, y, cardW, cardH, 22, '#F59E0B', 2.8);
  // Crimson-to-gold editorial top accent rule
  fillRoundRect(ctx, x + 28, y, (cardW - 56) * 0.45, 4, 2, '#DC2626');
  fillRoundRect(ctx, x + 28 + (cardW - 56) * 0.45, y, (cardW - 56) * 0.55, 4, 2, '#FBBF24');

  // Eyebrow badge
  const ebW = isPortrait ? 390 : 410;
  const ebH = 34;
  fillRoundRect(ctx, -ebW / 2, y + 32, ebW, ebH, 17, '#2A1215');
  strokeRoundRect(ctx, -ebW / 2, y + 32, ebW, ebH, 17, '#F59E0B', 1.4);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 ${isPortrait ? 15 : 16}px ${FONT_MONO}`;
  drawFitText(ctx, eyebrow, 0, y + 32 + ebH / 2 + 0.5, ebW - 24, 'center', 'middle');

  if (isPortrait) {
    // 9:16 portrait: split top headline cleanly onto 2 lines so font stays massive & crisp!
    const topLines = banner.portraitTopLines || ['同一副王炸级手牌！', '千问35B硬刚5大旗舰，'];
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `900 46px ${FONT_SANS}`;
    drawFitText(ctx, topLines[0], 0, y + 126, cardW - 64, 'center', 'middle');
    drawFitText(ctx, topLines[1] || '', 0, y + 186, cardW - 64, 'center', 'middle');
    ctx.fillStyle = '#FBBF24';
    ctx.font = `900 56px ${FONT_SANS}`;
    drawFitText(ctx, line2, 0, y + 258, cardW - 64, 'center', 'middle');
  } else {
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `900 50px ${FONT_SANS}`;
    drawFitText(ctx, line1, 0, y + 132, cardW - 72, 'center', 'middle');
    ctx.fillStyle = '#FBBF24';
    ctx.font = `900 66px ${FONT_SANS}`;
    drawFitText(ctx, line2, 0, y + 216, cardW - 72, 'center', 'middle');
  }

  // Subtitle pill
  const subW = Math.min(cardW - 80, isPortrait ? 640 : 620);
  const subH = 44;
  const subY = y + (isPortrait ? 326 : 284);
  fillRoundRect(ctx, -subW / 2, subY, subW, subH, 22, '#131B2E');
  strokeRoundRect(ctx, -subW / 2, subY, subW, subH, 22, '#334155', 1.3);
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `700 ${isPortrait ? 22 : 22}px ${FONT_SANS}`;
  drawFitText(ctx, sub, 0, subY + subH / 2 + 0.5, subW - 36, 'center', 'middle');

  // 6-model logo strip proving same-cards tournament lineup
  if (logoModels.length > 0) {
    const iconSz = isPortrait ? 40 : 36;
    const gap = isPortrait ? 22 : 24;
    const rowW = logoModels.length * iconSz + (logoModels.length - 1) * gap;
    const stripY = y + cardH - (isPortrait ? 78 : 54);
    logoModels.forEach((m, idx) => {
      const ix = -rowW / 2 + idx * (iconSz + gap) + iconSz / 2;
      drawModelBadgeIcon(ctx, assets, m, ix, stripY, iconSz, true);
    });
  }
  ctx.restore();
}

function drawDdzOutroVerdictScreen(ctx, W, H, replay, seg, assets, progress) {
  ctx.save();
  ctx.fillStyle = '#07090F';
  ctx.fillRect(0, 0, W, H);

  const isPortrait = H > W;
  const padX = isPortrait ? 40 : 96;
  const contentW = W - padX * 2;
  const topY = isPortrait ? 160 : 68;
  const v = seg.verdict || {};

  const ap0 = easeOutCubic(clamp(progress * 4.5, 0, 1));
  ctx.save();
  ctx.globalAlpha = ap0;
  const ebW = 340;
  fillRoundRect(ctx, W / 2 - ebW / 2, topY - 22, ebW, 30, 15, '#2A1215');
  strokeRoundRect(ctx, W / 2 - ebW / 2, topY - 22, ebW, 30, 15, '#F59E0B', 1.2);
  ctx.fillStyle = '#FDE68A';
  ctx.font = `800 13px ${FONT_MONO}`;
  drawFitText(ctx, '终局复盘 · VERDICT & COT INSIGHT', W / 2, topY - 7, ebW - 20, 'center', 'middle');

  ctx.fillStyle = '#F8FAFC';
  ctx.font = `900 ${isPortrait ? 38 : 44}px ${FONT_SANS}`;
  drawFitText(ctx, v.title || '终局结论 · 胜负归因与双料擂主', W / 2, topY + 42, contentW, 'center', 'middle');
  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 19 : 20}px ${FONT_SANS}`;
  drawFitText(ctx, v.subtitle || '复式 #29 局同牌盲测实机真跑 · 真实原生思维链溯源', W / 2, topY + 82, contentW, 'center', 'middle');
  ctx.restore();

  const pillars = v.pillars || [
    {
      badge: '🏆 本局胜者 · 农民翻盘',
      name: 'DeepSeek Flash + GLM-5.4',
      logos: [{ logoKey: 'generic', colorHex: '#4F46E5' }, { logoKey: 'generic', colorHex: '#8B5CF6' }],
      headline: '农民联手翻盘胜出',
      sub: '地主 Qwen 4 35B-A3B 输 -24 分',
      accent: '#3B82F6',
      bg: '#0E172A',
      chipBg: '#172554',
      chipFg: '#93C5FD',
    },
    {
      badge: '🔥 同牌地主单局纪录',
      name: 'Gemini 4 Hy',
      logos: [{ logoKey: 'gemini', modelId: 'gemini-4-hydrogen', colorHex: '#F59E0B' }],
      headline: '+48 分 · 3 炸 8 倍完胜',
      sub: '完全相同 20 张地主牌打出最高分',
      accent: '#EF4444',
      bg: '#231115',
      chipBg: '#450A0A',
      chipFg: '#FCA5A5',
    },
    {
      badge: '👑 当前双料总榜擂主',
      name: 'GPT-6.3 Astra',
      logos: [{ logoKey: 'openai', modelId: 'gpt-6.3-astra', colorHex: '#FBBF24' }],
      headline: '斗地主 Elo 1620 排第一',
      sub: '坦克大乱斗 Elo 1730 同样第一',
      accent: '#F59E0B',
      bg: '#21180A',
      chipBg: '#3B280A',
      chipFg: '#FDE68A',
    },
  ];

  const cardsTop = topY + (isPortrait ? 124 : 122);
  const gap = isPortrait ? 18 : 22;
  const cardH = isPortrait ? 204 : 316;
  const cardW = isPortrait ? contentW : (contentW - gap * 2) / 3;

  pillars.forEach((p, idx) => {
    const ap = easeOutCubic(clamp(progress * 3.0 - idx * 0.12, 0, 1));
    const cx = isPortrait ? padX : padX + idx * (cardW + gap);
    const cy = (isPortrait ? cardsTop + idx * (cardH + gap) : cardsTop) + (1 - ap) * 18;

    ctx.save();
    ctx.globalAlpha = ap;
    fillRoundRect(ctx, cx, cy, cardW, cardH, 16, p.bg);
    strokeRoundRect(ctx, cx, cy, cardW, cardH, 16, p.accent, 2.2);
    fillRoundRect(ctx, cx + 20, cy, cardW - 40, 4, 2, p.accent);

    // Eyebrow badge
    const bw = Math.min(cardW - 44, isPortrait ? 240 : 236);
    fillRoundRect(ctx, cx + 22, cy + 20, bw, 32, 16, p.chipBg);
    strokeRoundRect(ctx, cx + 22, cy + 20, bw, 32, 16, p.accent, 1.2);
    ctx.fillStyle = p.chipFg;
    ctx.font = `800 14.5px ${FONT_SANS}`;
    drawFitText(ctx, p.badge, cx + 22 + bw / 2, cy + 36, bw - 14, 'center', 'middle');

    if (isPortrait) {
      // Portrait compact horizontal row inside stacked pillar card
      const logoSz = 50;
      const logos = p.logos || [{ logoKey: 'generic', colorHex: p.accent }];
      logos.forEach((lg, li) => {
        drawModelBadgeIcon(ctx, assets, lg, cx + 48 + li * 38, cy + 100, logoSz, true);
      });
      const textX = cx + 48 + (logos.length - 1) * 38 + 40;
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 30px ${FONT_SANS}`;
      drawFitText(ctx, p.name, textX, cy + 88, cx + cardW - textX - 22, 'left', 'middle');
      ctx.fillStyle = p.chipFg;
      ctx.font = `800 22px ${FONT_SANS}`;
      drawFitText(ctx, p.headline, textX, cy + 124, cx + cardW - textX - 22, 'left', 'middle');
      ctx.fillStyle = '#CBD5E1';
      ctx.font = `600 17px ${FONT_SANS}`;
      drawFitText(ctx, p.sub, cx + 22, cy + cardH - 28, cardW - 44, 'left', 'middle');
    } else {
      // 16:9 3-column vertical editorial card
      const logos = p.logos || [{ logoKey: 'generic', colorHex: p.accent }];
      const logoY = cy + 102;
      logos.forEach((lg, li) => {
        drawModelBadgeIcon(ctx, assets, lg, cx + 52 + li * 42, logoY, 56, true);
      });
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 28px ${FONT_SANS}`;
      drawFitText(ctx, p.name, cx + 22, cy + 162, cardW - 44, 'left', 'middle');

      ctx.fillStyle = p.chipFg;
      ctx.font = `800 23px ${FONT_SANS}`;
      drawFitText(ctx, p.headline, cx + 22, cy + 216, cardW - 44, 'left', 'middle');

      fillRoundRect(ctx, cx + 22, cy + cardH - 56, cardW - 44, 34, 8, 'rgba(15,23,42,0.72)');
      strokeRoundRect(ctx, cx + 22, cy + cardH - 56, cardW - 44, 34, 8, '#334155', 1);
      ctx.fillStyle = '#CBD5E1';
      ctx.font = `600 14.5px ${FONT_SANS}`;
      drawFitText(ctx, p.sub, cx + 34, cy + cardH - 39, cardW - 68, 'left', 'middle');
    }
    ctx.restore();
  });

  // Bottom Full-Width Natural CoT Summary Card (based on real Turn 2 native reasoning!)
  const cotY = isPortrait ? cardsTop + 3 * (cardH + gap) + 12 : cardsTop + cardH + 30;
  const cotH = isPortrait ? 310 : 232;
  const ap2 = easeOutCubic(clamp(progress * 2.5 - 0.22, 0, 1));
  ctx.save();
  ctx.globalAlpha = ap2;
  fillRoundRect(ctx, padX, cotY, contentW, cotH, 18, '#111626');
  strokeRoundRect(ctx, padX, cotY, contentW, cotH, 18, '#F59E0B', 2.2);

  const tagW = 286;
  fillRoundRect(ctx, padX + 24, cotY + 22, tagW, 32, 8, '#2C1B3D');
  strokeRoundRect(ctx, padX + 24, cotY + 22, tagW, 32, 8, '#A855F7', 1.3);
  ctx.fillStyle = '#E9D5FF';
  ctx.font = `800 14.5px ${FONT_SANS}`;
  drawFitText(ctx, '🧠 真实思维链复盘点题 · Turn 2 溯源', padX + 24 + tagW / 2, cotY + 38, tagW - 14, 'center', 'middle');

  const insight =
    v.insight ||
    '同一副牌，Gemini 4 和 GPT-6.3 都知道死守 K 炸先出三带一；千问 35B 开局拆 K 炸抢飞机，丢掉唯一炸弹防线导致崩盘';
  ctx.fillStyle = '#F8FAFC';
  ctx.font = `800 ${isPortrait ? 26 : 27}px ${FONT_SANS}`;
  drawWrappedLines(ctx, insight, padX + 26, cotY + (isPortrait ? 92 : 94), contentW - 52, isPortrait ? 44 : 44, 4, 'left');

  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${isPortrait ? 16 : 16.5}px ${FONT_SANS}`;
  drawFitText(
    ctx,
    v.footer || '9 场实机复式盲测 · 全程原生思考流实录 · 交互观战页可逐手核验',
    padX + 26,
    cotY + cotH - 26,
    contentW - 52,
    'left',
    'middle'
  );
  ctx.restore();
  ctx.restore();
}

export function renderDdzFrame(ctx, replay, edl, frameIdx, aspect, assets) {
  const W = aspect.width;
  const H = aspect.height;
  const tl = resolveTimelineFrame(edl, frameIdx);
  const seg = tl.segment;

  if (seg.act === 'mirror_compare') {
    drawMirrorCompareScreen(ctx, W, H, replay, assets, tl.progress);
    return;
  }
  if (seg.act === 'outro_verdict') {
    drawDdzOutroVerdictScreen(ctx, W, H, replay, seg, assets, tl.progress);
    return;
  }

  const isDark = seg.theme === 'dark_gold';
  const isBombAct = seg.act === 'bomb_impact' || seg.act === 'spring';
  const isThinking = seg.act === 'turn_thinking';
  const beforeTurn = seg.act === 'mindread_scan' || seg.act === 'mindread_tree' || isThinking;
  const state = reconstructDdzState(replay, seg.sourceTurnIndex ?? -1, beforeTurn);
  const highlight = seg.highlightRef ? (replay.highlights || []).find((h) => h.id === seg.highlightRef) || null : null;

  const wallClockSec = frameIdx / (edl.fps || 30);
  const totalThinkSec = Math.max(0.4, Number(seg.latencyMs || state.activeTurn?.compliance?.latencyMs || 0) / 1000);
  const elapsedThinkSec = isThinking ? totalThinkSec * tl.progress : totalThinkSec;
  const rt = {
    isFullRealtime: Boolean(edl.fullRealtime),
    isThinking,
    forcedPass: Boolean(seg.forcedPass),
    wallClockSec,
    totalThinkSec,
    elapsedThinkSec,
    progress: tl.progress,
    frameIdx,
  };

  const wpAnim =
    beforeTurn || seg.act === 'hook' || seg.act === 'bid'
      ? state.winProb
      : lerp(state.winProbBefore, state.winProb, easeOutCubic(Math.min(1, tl.progress * 2.2)));
  const deltaPct = beforeTurn ? 0 : (state.winProb - state.winProbBefore) * 100;

  const shakeAmt = isBombAct && tl.progress < 0.35 ? (1 - tl.progress / 0.35) * 7 : 0;
  const shakeX = shakeAmt ? Math.sin(frameIdx * 2.1) * shakeAmt : 0;
  const shakeY = shakeAmt ? Math.cos(frameIdx * 2.7) * shakeAmt : 0;

  ctx.save();
  ctx.translate(shakeX, shakeY);
  ctx.fillStyle = isDark ? '#0B0C0E' : '#F8F9FA';
  ctx.fillRect(-20, -20, W + 40, H + 40);

  const is16x9 = aspect.key === '16x9';
  const is9x16 = aspect.key === '9x16';

  let topBar, tugBar, tableBox, railBox;
  if (is16x9) {
    const pad = 16;
    topBar = { x: pad, y: 12, w: W - pad * 2, h: 50 };
    tugBar = { x: pad, y: 70, w: W - pad * 2, h: 56 };
    const mainY = 134;
    const mainH = H - mainY - pad;
    const railW = 488;
    tableBox = { x: pad, y: mainY, w: W - railW - pad * 3, h: mainH };
    railBox = { x: pad * 2 + tableBox.w, y: mainY, w: railW, h: mainH };
  } else if (is9x16) {
    // 1080x1920 vertical reflow: safe top (112px) + 836px table + unified 694px flat data-viz dock -> clean 110px social safe-zone!
    const pad = 20;
    topBar = { x: pad, y: 112, w: W - pad * 2, h: 84 };
    tugBar = { x: pad, y: 204, w: W - pad * 2, h: 56 };
    tableBox = { x: pad, y: 268, w: W - pad * 2, h: 836 };
    railBox = { x: pad, y: 1116, w: W - pad * 2, h: 694 };
  } else {
    // 3x4 (1080x1440) Xiaohongshu reflow with unified flat data-viz dock
    const pad = 20;
    topBar = { x: pad, y: 14, w: W - pad * 2, h: 76 };
    tugBar = { x: pad, y: 98, w: W - pad * 2, h: 52 };
    tableBox = { x: pad, y: 158, w: W - pad * 2, h: 688 };
    railBox = { x: pad, y: 856, w: W - pad * 2, h: 568 };
  }

  // 1. Top Broadcast Bar + Persistent Single-Match Continuity Pill
  fillRoundRect(ctx, topBar.x, topBar.y, topBar.w, topBar.h, 10, isDark ? '#111315' : '#FFFFFF');
  strokeRoundRect(ctx, topBar.x, topBar.y, topBar.w, topBar.h, 10, isDark ? '#262B34' : '#E5E7EB', 1);
  ctx.fillStyle = isDark ? '#F4F5F7' : '#202123';
  ctx.font = `900 ${is16x9 ? 20 : 25}px ${FONT_SANS}`;
  const titleY = is16x9 ? topBar.y + topBar.h / 2 : topBar.y + 24;
  drawFitText(ctx, 'AI 斗地主大乱斗', topBar.x + 18, titleY, is16x9 ? 240 : 400, 'left', 'middle');

  // Continuity pill (centered on 16:9; Row 2 on 9:16/3:4!)
  if (is16x9) {
    drawContinuityPill(ctx, topBar.x + topBar.w / 2, topBar.y + topBar.h / 2, 720, 30, seg, state, replay, rt);
  } else {
    drawContinuityPill(ctx, topBar.x + topBar.w / 2, topBar.y + topBar.h - 21, topBar.w - 32, 30, seg, state, replay, rt);
  }

  // Multiplier badge on right of Row 1
  const multW = 186;
  const multH = is16x9 ? topBar.h - 16 : 32;
  const multY = is16x9 ? topBar.y + 8 : topBar.y + 8;
  const multHot = state.multiplier >= 4;
  fillRoundRect(ctx, topBar.x + topBar.w - multW - 12, multY, multW, multH, 8, multHot ? '#991B1B' : isDark ? '#191C21' : '#F1F3F5');
  if (multHot) strokeRoundRect(ctx, topBar.x + topBar.w - multW - 12, multY, multW, multH, 8, '#F5B82E', 1.4);
  ctx.fillStyle = multHot ? '#FEF3C7' : isDark ? '#E5E7EB' : '#202123';
  ctx.font = `800 ${is16x9 ? 14 : 16}px ${FONT_MONO}`;
  drawFitText(ctx, `底分 ${state.baseBid} × ${state.multiplier}倍`, topBar.x + topBar.w - multW / 2 - 12, multY + multH / 2, multW - 14, 'center', 'middle');

  // 2. Live DouZero Win-Rate Tug-of-War Bar
  drawWinRateTugBar(ctx, tugBar, replay, state, wpAnim, deltaPct, isDark);

  // 3. God-View 3-Seat Main Table
  fillRoundRect(ctx, tableBox.x, tableBox.y, tableBox.w, tableBox.h, 12, isDark ? '#0E1013' : '#F1F3F5');
  strokeRoundRect(ctx, tableBox.x, tableBox.y, tableBox.w, tableBox.h, 12, isDark ? '#262B34' : '#E5E7EB', 1);

  const llSeat = state.displayLandlordSeat;
  const upFarmerSeat = (llSeat + 2) % 3;
  const downFarmerSeat = (llSeat + 1) % 3;
  const actingSeat = state.activeTurn?.seat ?? -1;

  const tPad = 14;
  const topRowH = is16x9 ? 186 : is9x16 ? 168 : 150;
  const botRowH = is16x9 ? 206 : is9x16 ? 178 : 158;
  const farmerW = Math.floor((tableBox.w - tPad * 3) / 2);

  const leftFarmerBox = { x: tableBox.x + tPad, y: tableBox.y + tPad, w: farmerW, h: topRowH };
  const rightFarmerBox = { x: tableBox.x + tPad * 2 + farmerW, y: tableBox.y + tPad, w: farmerW, h: topRowH };
  const landlordBox = { x: tableBox.x + tPad, y: tableBox.y + tableBox.h - botRowH - tPad, w: tableBox.w - tPad * 2, h: botRowH };
  const centerStageBox = {
    x: tableBox.x + tPad,
    y: tableBox.y + tPad + topRowH + 12,
    w: tableBox.w - tPad * 2,
    h: Math.max(210, tableBox.h - topRowH - botRowH - tPad * 2 - 24),
  };

  const thinkChipText = isThinking ? `⏳ 思考 ${elapsedThinkSec.toFixed(1)}s / ${totalThinkSec.toFixed(1)}s` : '';
  drawSeatBox(
    ctx, leftFarmerBox, participantBySeat(replay, upFarmerSeat), '上家农民', false,
    state.hands[upFarmerSeat], state.lastActionBySeat[upFarmerSeat],
    actingSeat === upFarmerSeat, isDark && actingSeat === upFarmerSeat, assets,
    { isDark, maxCardH: is16x9 ? 102 : 98, bombRanks: state.bombRanksInPlay, bottomRevealed: state.bottomRevealed, thinkingLabel: actingSeat === upFarmerSeat ? thinkChipText : '', frameIdx }
  );
  drawSeatBox(
    ctx, rightFarmerBox, participantBySeat(replay, downFarmerSeat), '下家农民', false,
    state.hands[downFarmerSeat], state.lastActionBySeat[downFarmerSeat],
    actingSeat === downFarmerSeat, isDark && actingSeat === downFarmerSeat, assets,
    { isDark, maxCardH: is16x9 ? 102 : 98, bombRanks: state.bombRanksInPlay, bottomRevealed: state.bottomRevealed, thinkingLabel: actingSeat === downFarmerSeat ? thinkChipText : '', frameIdx }
  );
  drawSeatBox(
    ctx, landlordBox, participantBySeat(replay, llSeat), '👑 地主', true,
    state.hands[llSeat], state.lastActionBySeat[llSeat],
    actingSeat === llSeat, isDark && actingSeat === llSeat, assets,
    { isDark, maxCardH: is16x9 ? 120 : 114, bombRanks: state.bombRanksInPlay, bottomRevealed: state.bottomRevealed, thinkingLabel: actingSeat === llSeat ? thinkChipText : '', frameIdx }
  );

  // Center Stage: Bottom Cards + Active Trick Slam OR Dark Mind-Read Tactical Panel
  if (isDark && state.activeTurn) {
    drawMindReadOverlay(ctx, centerStageBox, replay, state.activeTurn, highlight, seg.subAct || 2, tl.progress, assets);
  } else {
    fillRoundRect(ctx, centerStageBox.x, centerStageBox.y, centerStageBox.w, centerStageBox.h, 14, '#FFFFFF');
    strokeRoundRect(ctx, centerStageBox.x, centerStageBox.y, centerStageBox.w, centerStageBox.h, 14, isBombAct ? '#DC2626' : '#E2E8F0', isBombAct ? 3 : 1.2);

    const bCardH = is16x9 ? 70 : 62;
    const bCardW = Math.round(bCardH * 0.72);
    const bY = centerStageBox.y + 12;
    ctx.fillStyle = '#64748B';
    ctx.font = `700 13px ${FONT_SANS}`;
    drawFitText(ctx, '底牌', centerStageBox.x + 18, bY + bCardH / 2, 44, 'left', 'middle');
    const bottomToShow = state.bottomRevealed ? state.bottomCards : ['back', 'back', 'back'];
    drawCardRow(ctx, assets, bottomToShow, centerStageBox.x + 60, bY, bCardW, bCardH, 220, { align: 'left', dark: false });

    const gvW = 148;
    fillRoundRect(ctx, centerStageBox.x + centerStageBox.w - gvW - 14, bY + Math.floor((bCardH - 28) / 2), gvW, 28, 14, '#F1F5F9');
    ctx.fillStyle = '#475569';
    ctx.font = `700 12px ${FONT_SANS}`;
    drawFitText(ctx, '👁 上帝视角 · AI 互盲', centerStageBox.x + centerStageBox.w - gvW / 2 - 14, bY + bCardH / 2, gvW - 12, 'center', 'middle');

    const playAreaY = bY + bCardH + 18;
    const playAreaH = centerStageBox.y + centerStageBox.h - playAreaY - 14;

    if (state.centerPlay && state.centerPlay.cards.length > 0) {
      const actor = participantBySeat(replay, state.centerPlay.seat);
      const isLlPlay = state.centerPlay.seat === llSeat;
      const slamPop = isThinking || seg.forcedPass ? 1.0 : easeOutBack(Math.min(1, tl.progress * 3.5));
      const pCardH = Math.min(144, playAreaH - 52) * (0.9 + 0.1 * slamPop);
      const pCardW = Math.round(pCardH * 0.72);
      const patName = PATTERN_LABELS[state.centerPlay.pattern] || '出牌';
      const isHighPat = state.centerPlay.pattern === 'bomb' || state.centerPlay.pattern === 'rocket';

      const headW = Math.min(centerStageBox.w - 40, 360);
      const headX = centerStageBox.x + (centerStageBox.w - headW) / 2;
      fillRoundRect(ctx, headX, playAreaY, headW, 34, 17, isHighPat ? '#991B1B' : isLlPlay ? '#FEF2F2' : '#EFF6FF');
      strokeRoundRect(ctx, headX, playAreaY, headW, 34, 17, isHighPat ? '#F59E0B' : isLlPlay ? '#DC2626' : '#2563EB', 1.5);
      ctx.fillStyle = isHighPat ? '#FEF3C7' : isLlPlay ? '#B91C1C' : '#1D4ED8';
      ctx.font = `800 16px ${FONT_SANS}`;
      drawFitText(ctx, `${actor.displayName}  ·  ${patName}`, headX + headW / 2, playAreaY + 17, headW - 24, 'center', 'middle');

      drawCardRow(
        ctx, assets, state.centerPlay.cards, centerStageBox.x + centerStageBox.w / 2, playAreaY + 44,
        pCardW, pCardH, centerStageBox.w - 44, { dark: false, highlightGold: isHighPat }
      );
    } else if (seg.banner?.badge && seg.act !== 'intro_title') {
      const bw = Math.min(centerStageBox.w - 48, 580);
      const bh = 98;
      const bx = centerStageBox.x + (centerStageBox.w - bw) / 2;
      const by = playAreaY + Math.max(0, (playAreaH - bh) / 2);
      fillRoundRect(ctx, bx, by, bw, bh, 14, '#0F172A');
      strokeRoundRect(ctx, bx, by, bw, bh, 14, '#F59E0B', 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 24px ${FONT_SANS}`;
      drawFitText(ctx, seg.banner.badge, bx + bw / 2, by + 36, bw - 32, 'center', 'middle');
      if (seg.banner.caption) {
        ctx.fillStyle = '#FBBF24';
        ctx.font = `700 16px ${FONT_SANS}`;
        drawFitText(ctx, seg.banner.caption, bx + bw / 2, by + 70, bw - 32, 'center', 'middle');
      }
    }

    if ((isBombAct || seg.act === 'winner') && seg.banner?.badge) {
      const rw = Math.min(centerStageBox.w - 40, 480);
      const rx = centerStageBox.x + (centerStageBox.w - rw) / 2;
      const ry = centerStageBox.y + centerStageBox.h - 46;
      fillRoundRect(ctx, rx, ry, rw, 36, 18, isBombAct ? '#991B1B' : '#0F172A');
      strokeRoundRect(ctx, rx, ry, rw, 36, 18, '#F59E0B', 2);
      ctx.fillStyle = '#FEF3C7';
      ctx.font = `900 16px ${FONT_SANS}`;
      drawFitText(ctx, seg.banner.badge, rx + rw / 2, ry + 18, rw - 28, 'center', 'middle');
    } else if (isThinking && state.activeTurn) {
      const thinkActor = participantBySeat(replay, state.activeTurn.seat);
      const msg = `⏳ ${thinkActor.displayName} 正在实时推演第 ${state.activeTurn.turn ?? 1} 手 · ${elapsedThinkSec.toFixed(1)}s / ${totalThinkSec.toFixed(1)}s`;
      const rw = Math.min(centerStageBox.w - 40, 520);
      const rx = centerStageBox.x + (centerStageBox.w - rw) / 2;
      const ry = centerStageBox.y + centerStageBox.h - 44;
      fillRoundRect(ctx, rx, ry, rw, 34, 17, '#FFFBEB');
      strokeRoundRect(ctx, rx, ry, rw, 34, 17, '#F5B82E', 1.5);
      ctx.fillStyle = '#92400E';
      ctx.font = `800 15px ${FONT_SANS}`;
      drawFitText(ctx, msg, rx + rw / 2, ry + 17.5, rw - 24, 'center', 'middle');
    } else if (seg.forcedPass && state.activeTurn) {
      const passActor = participantBySeat(replay, state.activeTurn.seat);
      const msg = `⏭ ${passActor.displayName} · 无更大牌型 · 自动过牌`;
      const rw = Math.min(centerStageBox.w - 40, 400);
      const rx = centerStageBox.x + (centerStageBox.w - rw) / 2;
      const ry = centerStageBox.y + centerStageBox.h - 44;
      fillRoundRect(ctx, rx, ry, rw, 34, 17, '#F1F3F5');
      strokeRoundRect(ctx, rx, ry, rw, 34, 17, '#D1D5DB', 1.2);
      ctx.fillStyle = '#4E5052';
      ctx.font = `700 14.5px ${FONT_SANS}`;
      drawFitText(ctx, msg, rx + rw / 2, ry + 17.5, rw - 24, 'center', 'middle');
    }
  }

  // 4. Unified Flat Editorial Analytics Panel (Card Counter + Live Win-Rate Curve + CoT vs Reality + Diverging 6-Model Mirror Chart)
  drawDdzAnalyticsPanel(ctx, railBox, replay, state, assets, isDark, !is16x9, seg.subAct || 2, tl.progress, rt);

  // 5. Optional Viral Opening Title Card overlay (draws crisply over live God-View dealt table!)
  if (seg.act === 'intro_title') {
    drawDdzIntroTitleOverlay(ctx, W, H, replay, seg, assets, tl.progress);
  }

  ctx.restore();
}
