/**
 * Shared deterministic Canvas 2D drawing, easing, typography, asset preloading,
 * and timeline resolution utilities for Bot Studio AI Game Arena broadcast players.
 *
 * UI/Color redline compliance (ui-web.md):
 * - Zero dark-green / army-green / olive hues anywhere.
 * - Clean high-contrast Codex-slate light studio + deep obsidian dark tactical mode.
 * - Deterministic pure function of `frameIdx` (zero Date.now() / rAF drift).
 */

export const ASPECT_PRESETS = Object.freeze({
  '16x9': { key: '16x9', width: 1920, height: 1080, label: '16:9 横屏旗舰' },
  '9x16': { key: '9x16', width: 1080, height: 1920, label: '9:16 竖屏全流' },
  '3x4':  { key: '3x4',  width: 1080, height: 1440, label: '3:4 小红书流' },
});

export const FONT_SANS = '"PingFang SC", "Hiragino Sans GB", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
export const FONT_MONO = '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Monaco, Consolas, monospace';

export function normalizeAspect(aspect) {
  if (!aspect) return ASPECT_PRESETS['16x9'];
  const k = String(aspect).toLowerCase().replace(':', 'x');
  return ASPECT_PRESETS[k] || ASPECT_PRESETS['16x9'];
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export function easeOutCubic(t) {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t) {
  const x = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

export function formatClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

export function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth = 1) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

/**
 * Draws text clipped cleanly with an ellipsis so text NEVER overflows boxes.
 */
export function drawFitText(ctx, text, x, y, maxWidth, align = 'left', baseline = 'middle') {
  const str = String(text ?? '');
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if (!maxWidth || maxWidth <= 0 || ctx.measureText(str).width <= maxWidth) {
    ctx.fillText(str, x, y);
    return;
  }
  const ellipsis = '…';
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  ctx.fillText(str.slice(0, lo) + ellipsis, x, y);
}

/**
 * Multi-line CJK/ASCII wrapper with exact maxLines & ellipsis guard (zero overflow!).
 * Returns the number of lines actually drawn.
 */
export function drawWrappedLines(ctx, text, x, y, maxWidth, lineHeight, maxLines = 2, align = 'left') {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw || maxLines <= 0) return 0;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const lines = [];
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = cur + ch;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      if (lines.length === maxLines - 1) {
        // Fit remaining with ellipsis on last allowed line
        let trimmed = cur;
        while (trimmed.length > 0 && ctx.measureText(trimmed + '…').width > maxWidth) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(trimmed + '…');
        cur = '';
        break;
      }
      if (cur) lines.push(cur);
      cur = ch === ' ' ? '' : ch;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x, y + i * lineHeight);
  }
  return lines.length;
}

export function shortSeedLabel(seed) {
  if (seed === null || seed === undefined || seed === '') return '#0001';
  const s = String(seed).replace(/[^0-9A-Za-z]/g, '');
  return `#${s.length > 4 ? s.slice(-4) : s}`;
}

/**
 * Extract 3-4 clean Chinese reasoning steps + honest source badge for any DDZ turn.
 */
export function extractDdzCot(turn) {
  if (!turn) {
    return { sourceLabel: '等待出牌', sourceKind: 'none', steps: [], rawLen: 0, latencyMs: 0, tokens: 0, speech: '' };
  }
  const rawSteps = (Array.isArray(turn.cot?.steps) && turn.cot.steps.length ? turn.cot.steps : null)
    || (Array.isArray(turn.cotSteps) && turn.cotSteps.length ? turn.cotSteps : null)
    || (Array.isArray(turn.telemetry?.cotSteps) && turn.telemetry.cotSteps.length ? turn.telemetry.cotSteps : null);
  const rawReasoning = turn.cot?.rawReasoning || turn.rawReasoning || turn.telemetry?.rawReasoning || null;
  const rawStr = typeof rawReasoning === 'string' ? rawReasoning.trim() : '';
  const forced = Boolean(turn.compliance?.protocolForced);
  const rawSource = forced
    ? 'protocol_forced'
    : (turn.cot?.source || turn.cotSource || turn.telemetry?.cotSource || (rawStr ? 'native_reasoning' : rawSteps?.length ? 'model_cot_steps' : ''));

  let steps = [];
  if (rawSteps) {
    steps = rawSteps.map((s) => String(s).trim()).filter(Boolean).slice(0, 4);
  } else if (rawStr) {
    const cleaned = rawStr
      .replace(/[*`#>-]/g, ' ')
      .split(/[\n。！？;；]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
    steps = cleaned.slice(0, 4);
  } else {
    const fallback = [];
    if (turn.telemetry?.intentTag) fallback.push(`意图：${turn.telemetry.intentTag}`);
    if (turn.telemetry?.briefReason && turn.telemetry.briefReason !== 'smoke test') {
      fallback.push(`理由：${turn.telemetry.briefReason}`);
    }
    if (Array.isArray(turn.telemetry?.suspectThreats) && turn.telemetry.suspectThreats.length) {
      fallback.push(`警戒暗牌：${turn.telemetry.suspectThreats.join('、')}`);
    }
    if (turn.action?.chineseLabel || turn.action?.label) {
      fallback.push(`执行：${turn.action.chineseLabel || turn.action.label}`);
    }
    steps = fallback.slice(0, 3);
  }

  const sourceLabel =
    rawSource === 'native_reasoning'
      ? '原生思维链'
      : rawSource === 'model_cot_steps'
        ? '推理步骤'
        : rawSource === 'protocol_forced'
          ? '复式定庄'
          : '策略摘要';

  const comp = turn.compliance || {};
  const tokens = Number(comp.completionTokens || 0) + Number(comp.reasoningTokens || 0);
  return {
    sourceLabel,
    sourceKind: rawSource || 'summary',
    steps,
    hasRawReasoning: Boolean(rawStr),
    rawLen: rawStr.length,
    latencyMs: Number(comp.latencyMs || 0),
    tokens,
    speech: String(turn.speech || turn.telemetry?.speech || '').trim(),
  };
}

/**
 * Resolve frameIdx into exact active EDL segment + normalized progress [0, 1] + interpolated sourceTick.
 */
export function resolveTimelineFrame(edl, frameIdx) {
  const segs = edl?.segments || [];
  if (!segs.length) {
    return {
      segment: {
        id: 'fallback',
        act: 'battle',
        theme: 'light',
        startFrame: 0,
        endFrame: 1,
        sourceStartTick: 0,
        sourceEndTick: 0,
        sourceTurnIndex: 0,
        camera: { mode: 'full', zoom: 1.0, focusId: null },
        banner: null,
        highlightRef: null,
        subAct: 0,
      },
      localFrame: 0,
      progress: 0,
      sourceTick: 0,
      frameIdx: 0,
    };
  }
  const f = clamp(Math.floor(Number(frameIdx) || 0), 0, Math.max(0, (edl.totalFrames || 1) - 1));
  let seg = segs[segs.length - 1];
  for (let i = 0; i < segs.length; i++) {
    if (f >= segs[i].startFrame && f < segs[i].endFrame) {
      seg = segs[i];
      break;
    }
  }
  const span = Math.max(1, seg.endFrame - seg.startFrame);
  const localFrame = clamp(f - seg.startFrame, 0, span - 1);
  const progress = span > 1 ? localFrame / (span - 1) : 1;
  const sourceTick = lerp(seg.sourceStartTick ?? 0, seg.sourceEndTick ?? seg.sourceStartTick ?? 0, progress);
  return { segment: seg, localFrame, progress, sourceTick, frameIdx: f };
}

/**
 * Exact engine.cjs (Bot Studio 1.0.39) card ID [0..53] -> SVG asset path & label.
 * Verified against openbot-game-art.js & engine.cjs L19-20:
 *   0..51: rank = Math.floor(id/4)+3 (3..15 where 11=J,12=Q,13=K,14=A,15=2), suit = id%4 (S,H,C,D)
 *   52 = 小王 -> 2J.svg
 *   53 = 大王 -> 1J.svg
 *   back -> 1B.svg
 */
export function cardIdToMeta(cardId) {
  if (cardId === 'back' || cardId === null || cardId === undefined) {
    return { file: '1B.svg', label: '背', rank: 0, suit: '', isRed: false };
  }
  const id = Number(cardId);
  if (id === 52) return { file: '2J.svg', label: '小王', rank: 16, suit: 'J', isRed: false };
  if (id === 53) return { file: '1J.svg', label: '大王', rank: 17, suit: 'J', isRed: true };
  const suitCodes = ['S', 'H', 'C', 'D'];
  const suitChars = ['♠', '♥', '♣', '♦'];
  const r = Math.floor(id / 4) + 3;
  const s = id % 4;
  const rankCode = { 10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' }[r] || String(r);
  const rankDisp = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' }[r] || String(r);
  return {
    file: `${rankCode}${suitCodes[s]}.svg`,
    label: `${suitChars[s]}${rankDisp}`,
    rank: r,
    suit: suitChars[s],
    isRed: s === 1 || s === 3,
  };
}

const KNOWN_LOGO_KEYS = new Set([
  'agy', 'amp', 'claude', 'cline', 'codebuddy', 'codex', 'copilot', 'cursor-agent',
  'deepseek', 'dsh', 'gemini', 'generic', 'glm', 'goose', 'grok', 'hermes', 'kimi',
  'legacy', 'mimo', 'muse', 'openai', 'openclaw', 'opencode', 'pi', 'qwen', 'solar',
  'workbuddy',
]);

export function resolveLogoFile(logoKey, modelId = '') {
  const k = String(logoKey || '').toLowerCase();
  const m = String(modelId).toLowerCase();
  if (k && k !== 'generic' && KNOWN_LOGO_KEYS.has(k)) return `${k}.svg`;
  if (m.includes('claude') || m.includes('opus') || m.includes('sonnet')) return 'claude.svg';
  if (m.includes('gemini') || m.includes('neon') || m.includes('hydrogen')) return 'gemini.svg';
  if (m.includes('gpt') || m.includes('openai') || m.includes('codex')) return 'openai.svg';
  if (m.includes('deepseek')) return 'deepseek.svg';
  if (m.includes('qwen')) return 'qwen.svg';
  if (m.includes('kimi')) return 'kimi.svg';
  if (m.includes('glm')) return 'glm.svg';
  if (m.includes('mimo')) return 'mimo.svg';
  if (m.includes('solar')) return 'solar.svg';
  if (m.includes('grok')) return 'grok.svg';
  if (m.includes('muse')) return 'muse.svg';
  if (KNOWN_LOGO_KEYS.has(k)) return `${k}.svg`;
  return 'generic.svg';
}

export function resolveTankEmblemFile(participant) {
  const m = String(participant?.modelId || participant?.id || participant?.displayName || '').toLowerCase();
  // Prefer iconic OpenAI blossom SVG for GPT-6.3 on the physical White/Black Logo-Chassis Tank
  if (m.includes('gpt') || m.includes('openai')) return 'openai.svg';
  return resolveLogoFile(participant?.logoKey, m);
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'sync';
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export class AssetStore {
  constructor(basePath = './assets') {
    this.basePath = basePath;
    this.poker = new Map();
    this.logos = new Map();
  }

  async preloadLogos(participants = []) {
    const files = new Set([
      'generic.svg', 'claude.svg', 'gemini.svg', 'openai.svg', 'codex.svg',
      'qwen.svg', 'kimi.svg', 'deepseek.svg', 'glm.svg', 'mimo.svg', 'solar.svg', 'muse.svg',
    ]);
    for (const p of participants) {
      if (!p) continue;
      files.add(resolveLogoFile(p.logoKey, p.modelId || p.id || p.displayName));
      files.add(resolveTankEmblemFile(p));
    }
    await Promise.all(
      [...files].map(async (f) => {
        if (this.logos.has(f)) return;
        const img = await loadImage(`${this.basePath}/logos/${f}`);
        this.logos.set(f, img);
      })
    );
  }

  async preloadAllPokerCards() {
    const files = ['1B.svg', '1J.svg', '2J.svg'];
    const suits = ['S', 'H', 'C', 'D'];
    const ranks = ['3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A', '2'];
    for (const r of ranks) for (const s of suits) files.push(`${r}${s}.svg`);
    await Promise.all(
      files.map(async (f) => {
        if (this.poker.has(f)) return;
        const img = await loadImage(`${this.basePath}/poker/${f}`);
        this.poker.set(f, img);
      })
    );
  }

  getLogo(participant) {
    const f = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
    return this.logos.get(f) || this.logos.get('generic.svg') || null;
  }

  getTankEmblemLogo(participant) {
    const f = resolveTankEmblemFile(participant);
    return this.logos.get(f) || this.getLogo(participant);
  }

  getPokerCard(cardId) {
    const meta = cardIdToMeta(cardId);
    return this.poker.get(meta.file) || null;
  }
}

/**
 * Draw a crisp brand emblem circle/rounded badge with official SVG logo or monogram fallback.
 */
export function drawModelBadgeIcon(ctx, assets, participant, cx, cy, size, dark = false) {
  const color = participant?.colorHex || '#3B82F6';
  const r = size / 2;
  const logoFile = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
  // kimi.svg uses light/white vector strokes; dark-stroke logos (grok/openai/codex/generic/etc.) read crisply on light badge backing
  const needsDarkBacking = logoFile === 'kimi.svg';
  const badgeFill = needsDarkBacking ? '#0F172A' : '#FFFFFF';
  ctx.save();
  fillRoundRect(ctx, cx - r, cy - r, size, size, Math.max(4, size * 0.24), badgeFill);
  strokeRoundRect(ctx, cx - r, cy - r, size, size, Math.max(4, size * 0.24), color, Math.max(1.5, size * 0.08));
  const img = assets?.getLogo(participant);
  if (img && img.complete && img.naturalWidth > 0) {
    const pad = size * 0.16;
    ctx.drawImage(img, cx - r + pad, cy - r + pad, size - pad * 2, size - pad * 2);
  } else {
    ctx.fillStyle = needsDarkBacking ? '#FFFFFF' : color;
    ctx.font = `700 ${Math.round(size * 0.48)}px ${FONT_SANS}`;
    const letter = String(participant?.displayName || participant?.id || 'A').slice(0, 1).toUpperCase();
    drawFitText(ctx, letter, cx, cy + 0.5, size * 0.8, 'center', 'middle');
  }
  ctx.restore();
}

function drawOctagonPath(ctx, r) {
  const c = r * 0.42;
  ctx.beginPath();
  ctx.moveTo(-r + c, -r);
  ctx.lineTo(r - c, -r);
  ctx.lineTo(r, -r + c);
  ctx.lineTo(r, r - c);
  ctx.lineTo(r - c, r);
  ctx.lineTo(-r + c, r);
  ctx.lineTo(-r, r - c);
  ctx.lineTo(-r, -r + c);
  ctx.closePath();
}

/**
 * Draw a signature Model-Logo-Emblem Tank ("直接把模型 Logo 做成坦克")!
 * - faction === 'white': Pure snow-white octagonal heavy shield chassis + gold/cyan rim + white/gold turret + upright oversized SVG brand logo + optional Boss 5-HP arc / King crown.
 * - faction === 'black': Matte obsidian-black chassis + high-contrast silver/crimson rim + matte-black turret + crisp high-contrast oversized SVG brand logo.
 */
export function drawLogoTank(ctx, opts) {
  const {
    tank,
    participant,
    assets,
    faction = 'white',
    isDark = false,
    frameIdx = 0,
    radius,
    hp = null,
    maxHp = 1,
    isKing = false,
    isBoss = false,
    isFocused = false,
    isVictimFocus = false,
    hitFlash = false,
    label = '',
    compactLabel = false,
  } = opts || {};
  if (!tank || !tank.alive) return;

  const isWhite = faction === 'white';
  const R = Number(radius || (isBoss ? 20 : isWhite ? 18 : 16));
  const emblemFile = resolveTankEmblemFile(participant);
  const img = assets?.getTankEmblemLogo ? assets.getTankEmblemLogo(participant) : assets?.getLogo(participant);
  const logoIsLightInk = emblemFile === 'kimi.svg' || emblemFile === 'muse.svg';

  ctx.save();
  ctx.translate(tank.x, tank.y);

  // 1. Tactical Focus / Boss Aura / Hit Flash Ring
  if (hitFlash) {
    ctx.beginPath();
    ctx.arc(0, 0, R + 12, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 77, 79, 0.34)';
    ctx.fill();
    ctx.strokeStyle = '#FF4D4F';
    ctx.lineWidth = 3;
    ctx.stroke();
  } else if (isFocused || isVictimFocus) {
    ctx.save();
    ctx.rotate(frameIdx * 0.036 * (isVictimFocus ? -1 : 1));
    ctx.strokeStyle = isVictimFocus ? '#FF4D4F' : '#F5B82E';
    ctx.lineWidth = 2.6;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, R + 11, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  } else if (isBoss || isKing) {
    const auraR = R + 6 + Math.sin(frameIdx * 0.12) * 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, auraR, 0, Math.PI * 2);
    ctx.strokeStyle = isDark ? 'rgba(245, 184, 46, 0.45)' : 'rgba(245, 184, 46, 0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 2. Crisp Ground Drop Shadow (ensures pure-white armor pops boldly on light arena!)
  ctx.save();
  ctx.beginPath();
  ctx.arc(1.5, 2.5, R + 2, 0, Math.PI * 2);
  ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.55)' : isWhite ? 'rgba(15, 23, 42, 0.22)' : 'rgba(15, 23, 42, 0.18)';
  ctx.fill();
  ctx.restore();

  // 3. Rotating Armored Treads & Heavy Cannon Barrel
  ctx.save();
  ctx.rotate(tank.a ?? 0);

  // Side armored tracks peeking out cleanly beneath the emblem shield
  const trackLen = R * 1.62;
  const trackW = R * 0.34;
  const trackY = R * 0.78;
  fillRoundRect(ctx, -trackLen / 2, -trackY - trackW / 2, trackLen, trackW, 2.5, isWhite ? '#1E242D' : '#262D38');
  strokeRoundRect(ctx, -trackLen / 2, -trackY - trackW / 2, trackLen, trackW, 2.5, isWhite ? '#F5B82E' : '#94A3B8', 1.0);
  fillRoundRect(ctx, -trackLen / 2, trackY - trackW / 2, trackLen, trackW, 2.5, isWhite ? '#1E242D' : '#262D38');
  strokeRoundRect(ctx, -trackLen / 2, trackY - trackW / 2, trackLen, trackW, 2.5, isWhite ? '#F5B82E' : '#94A3B8', 1.0);

  // Heavy cannon barrel extending out along +X
  const barLen = R * 1.38;
  const barH = isBoss ? 8.6 : isWhite ? 7.6 : 6.8;
  const barX = R * 0.32;
  fillRoundRect(ctx, barX, -barH / 2, barLen, barH, 2.4, isWhite ? '#FFFFFF' : '#14171D');
  strokeRoundRect(ctx, barX, -barH / 2, barLen, barH, 2.4, isWhite ? '#18181B' : '#E5E7EB', 1.8);
  // Muzzle tip accent
  fillRoundRect(ctx, barX + barLen - 5.5, -barH / 2 + 0.6, 5.5, barH - 1.2, 1.4, isWhite ? '#F5B82E' : '#FF4D4F');
  ctx.restore();

  // 4. Upright Heavy Octagonal Logo-Emblem Chassis (Logo NEVER rotates upside down!)
  if (isWhite) {
    // Pure snow-white heavy shield with obsidian ink border + gold chamfer rim
    drawOctagonPath(ctx, R);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = isDark ? '#F5B82E' : '#18181B';
    ctx.stroke();

    drawOctagonPath(ctx, R - 2.6);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = isBoss ? '#F5B82E' : '#06B6D4';
    ctx.stroke();

    // If logo is pure-white ink (e.g. Kimi becomes White King!), place a crisp dark inner jewel medallion
    if (logoIsLightInk) {
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = '#0F172A';
      ctx.fill();
    }
    const logoSz = R * (logoIsLightInk ? 1.08 : 1.36);
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -logoSz / 2, -logoSz / 2, logoSz, logoSz);
    } else {
      ctx.fillStyle = '#111315';
      ctx.font = `900 ${Math.round(R * 0.9)}px ${FONT_SANS}`;
      drawFitText(ctx, String(participant?.displayName || 'W').slice(0, 1), 0, 1, R * 1.2, 'center', 'middle');
    }
  } else {
    // Matte obsidian-black armored chassis with high-contrast silver-titanium outer rim (pops cleanly on BOTH light AND #0C0D10 Battle City terrain!)
    if (isDark) {
      ctx.beginPath();
      ctx.arc(0, 0, R + 3.2, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 46, 85, 0.34)';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }
    drawOctagonPath(ctx, R);
    ctx.fillStyle = '#14171D';
    ctx.fill();
    ctx.lineWidth = isDark ? 2.6 : 2.4;
    ctx.strokeStyle = isDark ? '#E5E7EB' : '#111315';
    ctx.stroke();

    // Inner metallic silver / crimson tactical bevel
    drawOctagonPath(ctx, R - 2.2);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = isDark ? '#FF2E55' : '#CBD5E1';
    ctx.stroke();

    // High-contrast emblem backing for colorful/dark logos so EVERY black tank model is instantly readable!
    if (!logoIsLightInk) {
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.69, 0, Math.PI * 2);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = '#334155';
      ctx.stroke();
    }
    const logoSz = R * (logoIsLightInk ? 1.12 : 1.16);
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -logoSz / 2, -logoSz / 2, logoSz, logoSz);
    } else {
      ctx.fillStyle = '#F8FAFC';
      ctx.font = `900 ${Math.round(R * 0.85)}px ${FONT_SANS}`;
      drawFitText(ctx, String(participant?.displayName || 'B').slice(0, 1), 0, 1, R * 1.1, 'center', 'middle');
    }
  }

  // 5. Boss 5-Segment Curved HP Arc OR King Crown Pip
  if (maxHp > 1 && hp !== null) {
    const segCount = Math.max(1, Math.round(maxHp));
    const curHp = clamp(Math.round(hp), 0, segCount);
    const arcR = R + 7.5;
    const totalSpan = Math.PI * 1.15;
    const startA = -Math.PI / 2 - totalSpan / 2;
    const gapA = 0.09;
    const segSpan = (totalSpan - gapA * (segCount - 1)) / segCount;
    ctx.lineCap = 'round';
    for (let i = 0; i < segCount; i++) {
      const a0 = startA + i * (segSpan + gapA);
      const a1 = a0 + segSpan;
      ctx.beginPath();
      ctx.arc(0, 0, arcR, a0, a1);
      ctx.strokeStyle = isDark ? '#1E222A' : '#CBD5E1';
      ctx.lineWidth = 4.6;
      ctx.stroke();
      if (i < curHp) {
        ctx.beginPath();
        ctx.arc(0, 0, arcR, a0, a1);
        ctx.strokeStyle = curHp <= 1 ? '#FF4D4F' : '#F5B82E';
        ctx.lineWidth = 3.8;
        ctx.stroke();
      }
    }
  } else if (isKing) {
    const cyCrown = -R - 8;
    ctx.fillStyle = '#F5B82E';
    ctx.strokeStyle = '#18181B';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-7, cyCrown + 4);
    ctx.lineTo(-8.5, cyCrown - 3.5);
    ctx.lineTo(-3.5, cyCrown + 0.5);
    ctx.lineTo(0, cyCrown - 5.5);
    ctx.lineTo(3.5, cyCrown + 0.5);
    ctx.lineTo(8.5, cyCrown - 3.5);
    ctx.lineTo(7, cyCrown + 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 6. Clean Compact Label Pill
  if (label) {
    ctx.font = compactLabel ? `800 10px ${FONT_SANS}` : `800 12px ${FONT_SANS}`;
    const maxPillW = compactLabel ? 84 : 108;
    const tw = Math.min(maxPillW, ctx.measureText(label).width + (compactLabel ? 12 : 16));
    const pillH = compactLabel ? 15 : 19;
    const pillY = maxHp > 1 ? R + 13 : isKing ? R + 12 : -(R + 13);
    const bg = isWhite
      ? isDark ? 'rgba(17,19,21,0.95)' : 'rgba(255,255,255,0.96)'
      : 'rgba(17,19,21,0.92)';
    const border = isVictimFocus
      ? '#FF4D4F'
      : isWhite
        ? isBoss || isKing ? '#F5B82E' : '#06B6D4'
        : '#475569';
    fillRoundRect(ctx, -tw / 2, pillY - pillH / 2, tw, pillH, 4.5, bg);
    strokeRoundRect(ctx, -tw / 2, pillY - pillH / 2, tw, pillH, 4.5, border, compactLabel ? 1.2 : 1.6);
    ctx.fillStyle = isWhite ? (isDark ? '#F8FAFC' : '#111315') : '#F8FAFC';
    drawFitText(ctx, label, 0, pillY + 0.5, tw - 6, 'center', 'middle');
  }

  ctx.restore();
}

/**
 * Team-colored bullets for White vs Black Tank modes:
 * - White Faction: glowing white-gold pearl shells with dark outline (pop cleanly on both light & dark arenas!).
 * - Black Faction: pitch obsidian shells with hot crimson ring & crimson-charcoal trail!
 */
export function drawTeamBullets(ctx, bullets, isDark, focusBulletId = null, whiteOwnerIds = new Set()) {
  for (const b of bullets || []) {
    const isFocus = focusBulletId && b.id === focusBulletId;
    const isWhite =
      b.team === 'white' ||
      b.team === 'white_boss' ||
      b.team === 'king' ||
      whiteOwnerIds.has(b.o || b.ownerId);

    ctx.save();
    const speed = Math.hypot(b.vx || 0, b.vy || 0) || 1;
    const trailLen = isFocus ? 28 : isWhite ? 16 : 12;
    const tx = b.x - ((b.vx || 0) / speed) * trailLen;
    const ty = b.y - ((b.vy || 0) / speed) * trailLen;

    ctx.lineCap = 'round';
    ctx.strokeStyle = isFocus
      ? '#F5B82E'
      : isWhite
        ? isDark ? 'rgba(253, 224, 71, 0.65)' : 'rgba(245, 158, 11, 0.58)'
        : isDark ? 'rgba(255, 77, 79, 0.52)' : 'rgba(220, 38, 38, 0.36)';
    ctx.lineWidth = isFocus ? 5.2 : isWhite ? 3.8 : 2.8;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    if (isWhite) {
      // Gold halo + pure snow-white core + obsidian outer edge
      ctx.beginPath();
      ctx.arc(b.x, b.y, isFocus ? 8.5 : 6.5, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? 'rgba(245, 184, 46, 0.36)' : 'rgba(245, 184, 46, 0.28)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(b.x, b.y, isFocus ? 5.5 : 4.7, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = isDark ? '#F5B82E' : '#18181B';
      ctx.lineWidth = 1.9;
      ctx.stroke();
    } else {
      // Pitch obsidian core + bright crimson outer ring
      ctx.beginPath();
      ctx.arc(b.x, b.y, isFocus ? 5.6 : 4.4, 0, Math.PI * 2);
      ctx.fillStyle = '#111315';
      ctx.fill();
      ctx.strokeStyle = isDark ? '#FF6B6B' : '#DC2626';
      ctx.lineWidth = 1.7;
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * Classic NES Battle City (经典《坦克大战》) Matte Arcade-Black Floor with crisp pixel-grid ticks.
 * Zero dark military green (strictly #0C0D10 obsidian arcade slate + subtle white-gray register ticks).
 */
export function drawBattleCityBackdrop(ctx, arenaW, arenaH, cellSize = 80, mangaInk = false) {
  ctx.save();
  ctx.fillStyle = mangaInk ? '#09090B' : '#0C0D10';
  ctx.fillRect(0, 0, arenaW, arenaH);

  // Subtle pixel-grid ticks at cell intersections (arcade precision feel)
  ctx.strokeStyle = mangaInk ? 'rgba(255, 255, 255, 0.08)' : 'rgba(226, 232, 240, 0.05)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = 0; gx <= arenaW; gx += cellSize) { ctx.moveTo(gx, 0); ctx.lineTo(gx, arenaH); }
  for (let gy = 0; gy <= arenaH; gy += cellSize) { ctx.moveTo(0, gy); ctx.lineTo(arenaW, gy); }
  ctx.stroke();

  // Crisp 6px crosshairs at every 80px cell intersection
  ctx.strokeStyle = mangaInk ? 'rgba(255, 46, 85, 0.22)' : 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let gx = cellSize; gx < arenaW; gx += cellSize) {
    for (let gy = cellSize; gy < arenaH; gy += cellSize) {
      ctx.moveTo(gx - 3.5, gy); ctx.lineTo(gx + 3.5, gy);
      ctx.moveTo(gx, gy - 3.5); ctx.lineTo(gx, gy + 3.5);
    }
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Classic NES Battle City Walls:
 * - Outer perimeter: Brushed Silver-Steel Armor Blocks (#8E96A4 base, #CBD5E1 bevel, #475569 shadow, #1E242D corner rivets).
 * - Interior walls: Iconic Terracotta Red-Orange Brick (#B84A27 base, #D9683A bevel, #3B1A12 staggered mortar lines)
 *   that visibly crack & flash crimson/amber during collapse warnings!
 * - mangaInk === true: Ultra-high-contrast Monochrome Manga Ink bricks (#F4F5F7 / #27272A) for Manga Crimson Impact Frame!
 */
export function drawBattleCityWalls(ctx, walls, arenaW, arenaH, frameIdx = 0, mangaInk = false) {
  ctx.save();
  const pulse = 0.5 + 0.5 * Math.sin(frameIdx * 0.34);

  for (const w of walls || []) {
    const horiz = Math.abs(w.y1 - w.y2) <= Math.abs(w.x1 - w.x2);
    const minX = Math.min(w.x1, w.x2);
    const maxX = Math.max(w.x1, w.x2);
    const minY = Math.min(w.y1, w.y2);
    const maxY = Math.max(w.y1, w.y2);
    const isOuter =
      (horiz && (minY <= 4 || maxY >= arenaH - 4)) ||
      (!horiz && (minX <= 4 || maxX >= arenaW - 4));

    const thick = isOuter ? 12 : 12;
    const rx = horiz ? minX - 4 : minX - thick / 2;
    const ry = horiz ? minY - thick / 2 : minY - 4;
    const rw = horiz ? (maxX - minX) + 8 : thick;
    const rh = horiz ? thick : (maxY - minY) + 8;

    if (isOuter) {
      // Brushed Silver-Steel Perimeter Armor Blocks
      const steelBase = mangaInk ? '#E4E4E7' : '#8E96A4';
      const steelHi = mangaInk ? '#FFFFFF' : '#CBD5E1';
      const steelLo = mangaInk ? '#52525B' : '#475569';
      const rivetCol = mangaInk ? '#09090B' : '#1E242D';

      ctx.fillStyle = steelBase;
      ctx.fillRect(rx, ry, rw, rh);
      // Bevel highlight & shadow
      ctx.fillStyle = steelHi;
      ctx.fillRect(rx, ry, rw, 2.2);
      ctx.fillRect(rx, ry, 2.2, rh);
      ctx.fillStyle = steelLo;
      ctx.fillRect(rx, ry + rh - 2.2, rw, 2.2);
      ctx.fillRect(rx + rw - 2.2, ry, 2.2, rh);

      // Segmented steel armor plates + rivets every 20px
      const step = 20;
      ctx.strokeStyle = rivetCol;
      ctx.lineWidth = 1.4;
      ctx.fillStyle = rivetCol;
      if (horiz) {
        for (let sx = rx + step; sx < rx + rw - 4; sx += step) {
          ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx, ry + rh); ctx.stroke();
        }
        for (let sx = rx + 5; sx < rx + rw - 4; sx += step) {
          ctx.fillRect(sx - 1, ry + 3, 2.2, 2.2);
          ctx.fillRect(sx - 1, ry + rh - 5.2, 2.2, 2.2);
        }
      } else {
        for (let sy = ry + step; sy < ry + rh - 4; sy += step) {
          ctx.beginPath(); ctx.moveTo(rx, sy); ctx.lineTo(rx + rw, sy); ctx.stroke();
        }
        for (let sy = ry + 5; sy < ry + rh - 4; sy += step) {
          ctx.fillRect(rx + 3, sy - 1, 2.2, 2.2);
          ctx.fillRect(rx + rw - 5.2, sy - 1, 2.2, 2.2);
        }
      }
      continue;
    }

    // Interior Terracotta Red-Orange Brick Wall (or Monochrome Ink Brick in Manga Impact mode)
    const brickBase = mangaInk ? '#27272A' : '#B84A27';
    const brickHi = mangaInk ? '#F4F5F7' : '#D9683A';
    const brickShadow = mangaInk ? '#18181B' : '#7A2E17';
    const mortar = mangaInk ? '#09090B' : '#3B1A12';

    ctx.fillStyle = brickBase;
    ctx.fillRect(rx, ry, rw, rh);

    // Top/Left terracotta lit bevel & Bottom/Right deep bevel
    ctx.fillStyle = brickHi;
    ctx.fillRect(rx, ry, rw, 2.2);
    ctx.fillRect(rx, ry, 2.2, rh);
    ctx.fillStyle = brickShadow;
    ctx.fillRect(rx, ry + rh - 2.2, rw, 2.2);
    ctx.fillRect(rx + rw - 2.2, ry, 2.2, rh);

    // Iconic Battle City staggered 2-course brick mortar lines
    ctx.strokeStyle = mortar;
    ctx.lineWidth = 1.6;
    if (horiz) {
      const midY = ry + rh / 2;
      ctx.beginPath();
      ctx.moveTo(rx, midY); ctx.lineTo(rx + rw, midY);
      const bW = 16;
      for (let bx = rx + bW; bx < rx + rw - 2; bx += bW) {
        ctx.moveTo(bx, ry); ctx.lineTo(bx, midY);
      }
      for (let bx = rx + bW / 2; bx < rx + rw - 2; bx += bW) {
        ctx.moveTo(bx, midY); ctx.lineTo(bx, ry + rh);
      }
      ctx.stroke();
    } else {
      const midX = rx + rw / 2;
      ctx.beginPath();
      ctx.moveTo(midX, ry); ctx.lineTo(midX, ry + rh);
      const bH = 16;
      for (let by = ry + bH; by < ry + rh - 2; by += bH) {
        ctx.moveTo(rx, by); ctx.lineTo(midX, by);
      }
      for (let by = ry + bH / 2; by < ry + rh - 2; by += bH) {
        ctx.moveTo(midX, by); ctx.lineTo(rx + rw, by);
      }
      ctx.stroke();
    }

    // Outer mortar frame
    ctx.strokeStyle = mortar;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(rx, ry, rw, rh);

    // Visible cracking & shattering fractures during wall-collapse warning!
    if (w.warning) {
      ctx.save();
      ctx.strokeStyle = pulse > 0.45 ? '#FF2E55' : '#FEF08A';
      ctx.lineWidth = 2.4;
      ctx.strokeRect(rx - 1, ry - 1, rw + 2, rh + 2);
      // Jagged lightning crack lines across the bricks
      ctx.beginPath();
      if (horiz) {
        const step = Math.max(18, (maxX - minX) / 4);
        for (let cx = minX + 10; cx < maxX - 8; cx += step) {
          ctx.moveTo(cx - 4, ry - 1);
          ctx.lineTo(cx + 2, ry + rh * 0.45);
          ctx.lineTo(cx - 3, ry + rh + 1);
        }
      } else {
        const step = Math.max(18, (maxY - minY) / 4);
        for (let cy = minY + 10; cy < maxY - 8; cy += step) {
          ctx.moveTo(rx - 1, cy - 4);
          ctx.lineTo(rx + rw * 0.55, cy + 2);
          ctx.lineTo(rx + rw + 1, cy - 3);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}

/**
 * High-contrast Manga Radial Speed-Lines overlay (for Boss 1v10 Manga Crimson Impact Frame!).
 */
export function drawMangaSpeedLines(ctx, box, focusX, focusY, color = '#FF2E55', frameIdx = 0) {
  const { x, y, w, h } = box;
  const cx = clamp(focusX, x + w * 0.2, x + w * 0.8);
  const cy = clamp(focusY, y + h * 0.2, y + h * 0.8);
  const maxR = Math.hypot(w, h);
  const innerR = Math.min(w, h) * 0.24;
  const rays = 44;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  for (let i = 0; i < rays; i++) {
    const jitter = ((i * 37 + frameIdx * 3) % 13) / 13;
    const ang = (i / rays) * Math.PI * 2 + jitter * 0.04;
    const r0 = innerR + ((i * 53 + frameIdx * 7) % 100) * 1.1;
    const isAccent = i % 3 === 0;
    ctx.strokeStyle = isAccent ? color : 'rgba(255, 255, 255, 0.22)';
    ctx.globalAlpha = isAccent ? 0.34 : 0.24;
    ctx.lineWidth = isAccent ? 2.6 : 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * maxR, cy + Math.sin(ang) * maxR);
    ctx.stroke();
  }
  ctx.restore();
}
