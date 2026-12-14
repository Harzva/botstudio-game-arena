/**
 * Bot Studio AI Game Arena — Interactive Netizen Spectator App (`app.mjs`)
 *
 * Reuses the exact deterministic Canvas 2D broadcast renderers (`tank-canvas.mjs`, `ddz-canvas.mjs`)
 * plus 55 Bot Studio poker SVGs & 23 brand logos so netizens can verify 100% authenticity:
 * - Scrub any frame/turn, change playback speed, jump straight to highlights
 * - Switch live between Director Slow-Mo View and Raw 1:1 Real-Time View of the exact same match
 * - Inspect synchronized Dou Di Zhu Chain-of-Thought (`rawReasoning` + `cotSteps` + DouZero WP%)
 * - Inspect synchronized Tank decision chains + full real `bot.js` source code & SHA-256 receipts
 */
import {
  AssetStore,
  normalizeAspect,
  clamp,
  formatClock,
  resolveTimelineFrame,
  resolveLogoFile,
} from './player/shared-utils.mjs';
import { renderTankFrame } from './player/tank-canvas.mjs';
import { renderDdzFrame } from './player/ddz-canvas.mjs';
import { renderDuel1v1Frame } from './player/duel-1v1-canvas.mjs';
import { renderBoss1v10Frame } from './player/boss-1v10-canvas.mjs';
import { renderGauntletKothFrame } from './player/gauntlet-koth-canvas.mjs';

const ASPECT_16X9 = normalizeAspect('16x9');
const assets = new AssetStore('./player/assets');

const dom = {
  metaSeed: document.getElementById('meta-seed'),
  metaEngine: document.getElementById('meta-engine'),
  metaSha: document.getElementById('meta-sha'),
  btnCopyHash: document.getElementById('btn-copy-hash'),
  btnWhyColor: document.getElementById('btn-why-color'),
  dialogWhy: document.getElementById('dialog-why-color'),
  btnCloseWhy: document.getElementById('btn-close-why'),

  tabTank: document.getElementById('tab-game-tank'),
  tabDdz: document.getElementById('tab-game-ddz'),
  tabLedger: document.getElementById('tab-token-ledger'),
  tabAudit: document.getElementById('tab-audit-logs'),
  matchPickerGroup: document.getElementById('match-picker-group'),
  matchSelect: document.getElementById('match-select'),
  btnOpenSource: document.getElementById('btn-open-source'),
  btnJumpStandings: document.getElementById('btn-jump-standings'),

  arenaWorkspace: document.getElementById('arena-workspace'),
  ledgerView: document.getElementById('ledger-view'),
  ledgerContent: document.getElementById('ledger-content'),
  auditView: document.getElementById('audit-view'),
  auditTitle: document.getElementById('audit-title'),
  auditSubBtns: [...document.querySelectorAll('[data-audit-sub]')],
  auditDdzPanel: document.getElementById('audit-ddz-panel'),
  auditTankPanel: document.getElementById('audit-tank-panel'),
  auditFilterModel: document.getElementById('audit-filter-model'),
  auditFilterProvider: document.getElementById('audit-filter-provider'),
  auditToggleNative: document.getElementById('audit-toggle-native'),
  auditToggleBlunder: document.getElementById('audit-toggle-blunder'),
  auditResetFilters: document.getElementById('audit-reset-filters'),
  auditCountNote: document.getElementById('audit-count-note'),
  auditCallList: document.getElementById('audit-call-list'),
  auditMoreWrap: document.getElementById('audit-more-wrap'),
  btnAuditLoadMore: document.getElementById('btn-audit-load-more'),

  stageFrame: document.getElementById('stage-frame'),
  canvas: document.getElementById('arena-canvas'),
  stageLoading: document.getElementById('stage-loading'),

  btnPlay: document.getElementById('btn-play'),
  scrubber: document.getElementById('timeline-scrubber'),
  timeReadout: document.getElementById('time-readout'),
  speedButtons: [...document.querySelectorAll('[data-speed]')],
  btnModeDirector: document.getElementById('btn-mode-director'),
  btnModeRaw: document.getElementById('btn-mode-raw'),
  skinControlGroup: document.getElementById('skin-control-group'),
  skinButtons: [...document.querySelectorAll('[data-skin]')],
  liveViewNote: document.getElementById('live-view-note'),

  highlightsStrip: document.getElementById('highlights-strip'),
  highlightButtons: document.getElementById('highlight-buttons'),

  standingsSection: document.getElementById('standings-section'),
  standingsTitle: document.getElementById('standings-title'),
  standingsDesc: document.getElementById('standings-desc'),
  standingsTabs: document.getElementById('standings-tabs'),
  standingsTabBtns: [...document.querySelectorAll('[data-standings-tab]')],
  standingsBody: document.getElementById('standings-body'),

  railTabPrimary: document.getElementById('rail-tab-primary'),
  railTabSecondary: document.getElementById('rail-tab-secondary'),
  railPrimary: document.getElementById('rail-primary-panel'),
  railSecondary: document.getElementById('rail-secondary-panel'),
  toast: document.getElementById('toast-live'),
};

const ctx = dom.canvas.getContext('2d', { alpha: false });

const state = {
  catalog: null,
  tokenLedger: null,
  auditData: null,
  auditSubTab: 'ddz',
  auditFilters: { model: 'all', provider: 'all', onlyNative: false, onlyBlunder: false },
  auditVisibleLimit: 30,
  leaderboards: new Map(),
  codeCards: null,
  codeCardsById: new Map(),
  matchCache: new Map(),

  activeView: 'arena', // 'arena' | 'ledger'
  game: 'tank-battle-royale',
  matchMeta: null,
  replay: null,
  directorEdl: null,
  rawEdl: null,
  viewMode: 'director', // 'director' | 'raw'
  skin: 'clean_light', // 'clean_light' | 'classic_battle_city'
  frameIdx: 0,
  speed: 1,
  playing: false,
  rafId: 0,
  lastTs: 0,
  frameCarry: 0,

  railTab: 'primary', // 'primary' | 'secondary'
  ddzStandingsTab: 'mirror', // 'mirror' | 'leaderboard'
  selectedTankId: null,
  selectedCodeBotId: null,
  lastInspectorKey: '',
  lastRenderedTurnIdx: -999,
  toastTimer: 0,
  dpr: 1,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2200);
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(`已复制 ${label}`);
  } catch {
    showToast(`复制失败，请手动选中复制`);
  }
}

function activeEdl() {
  const base = state.viewMode === 'raw' ? state.rawEdl : state.directorEdl;
  if (!base) return null;
  if (state.game === 'tank-battle-royale') {
    return { ...base, skin: state.skin };
  }
  return base;
}

function getTankParticipants(replay) {
  if (!replay) return [];
  if (Array.isArray(replay.participants) && replay.participants.length) return replay.participants;
  if (Array.isArray(replay.fighters) && replay.fighters.length) return replay.fighters;
  if (replay.boss || Array.isArray(replay.swarm)) {
    return [...(replay.boss ? [replay.boss] : []), ...(replay.swarm || [])];
  }
  if (Array.isArray(replay.roster) && replay.roster.length) return replay.roster;
  return [];
}

function getTankFramesForSegment(replay, segment) {
  if (!replay) return [];
  if (Array.isArray(replay.rounds) && replay.rounds.length) {
    const idx = clamp(Number(segment?.roundIndex ?? segment?.boutIndex ?? 0), 0, replay.rounds.length - 1);
    return replay.rounds[idx]?.frames || [];
  }
  if (Array.isArray(replay.bouts) && replay.bouts.length) {
    const idx = clamp(Number(segment?.boutIndex ?? segment?.roundIndex ?? 0), 0, replay.bouts.length - 1);
    return replay.bouts[idx]?.frames || [];
  }
  return replay.frames || [];
}

/**
 * Synthesize a 1:1 linear real-time EDL from the exact same replay JSON (zero slow-mo, zero dark overlays).
 * Lets netizens verify instantaneously that Director Slow-Mo and Raw Real-Time show the identical match.
 */
function buildRawRealtimeEdl(replay, rendererKind = '') {
  const fps = 60;
  if (replay.schema === 'botstudio.arena-duel-bo5/1' || rendererKind === 'tank-duel-bo5') {
    const rounds = replay.rounds || [];
    const segments = [];
    let cursor = 0;
    for (let i = 0; i < rounds.length; i++) {
      const fr = rounds[i]?.frames || [];
      const firstTick = fr[0]?.tick ?? 0;
      const lastTick = fr[fr.length - 1]?.tick ?? 1;
      const span = Math.max(2, lastTick - firstTick + 1);
      segments.push({
        id: `raw_round_${i}`,
        act: 'round_battle',
        theme: 'light',
        roundIndex: i,
        startFrame: cursor,
        endFrame: cursor + span,
        sourceStartTick: firstTick,
        sourceEndTick: lastTick,
      });
      cursor += span;
    }
    return {
      schema: 'botstudio.arena-edl/1',
      game: 'tank-duel-bo5',
      matchId: replay.meta?.matchId || 'duel_raw',
      fps,
      totalFrames: Math.max(2, cursor),
      durationSec: Number((Math.max(2, cursor) / fps).toFixed(3)),
      segments,
    };
  }
  if (replay.schema === 'botstudio.arena-gauntlet-koth/1' || rendererKind === 'tank-gauntlet-koth') {
    const bouts = replay.bouts || replay.rounds || [];
    const segments = [];
    let cursor = 0;
    for (let i = 0; i < bouts.length; i++) {
      const fr = bouts[i]?.frames || [];
      const firstTick = fr[0]?.tick ?? 0;
      const lastTick = fr[fr.length - 1]?.tick ?? 1;
      const span = Math.max(2, lastTick - firstTick + 1);
      segments.push({
        id: `raw_bout_${i}`,
        act: 'bout_battle',
        theme: 'light',
        boutIndex: i,
        roundIndex: i,
        startFrame: cursor,
        endFrame: cursor + span,
        sourceStartTick: firstTick,
        sourceEndTick: lastTick,
      });
      cursor += span;
    }
    return {
      schema: 'botstudio.arena-edl/1',
      game: 'tank-gauntlet-koth',
      matchId: replay.meta?.matchId || 'koth_raw',
      fps,
      totalFrames: Math.max(2, cursor),
      durationSec: Number((Math.max(2, cursor) / fps).toFixed(3)),
      segments,
    };
  }
  if (replay.game === 'tank-battle-royale' || replay.game === 'tank-boss-1v10' || replay.schema === 'botstudio.arena-boss-1v10/1') {
    const frames = replay.frames || [];
    const firstTick = frames[0]?.tick ?? 0;
    const lastTick = frames[frames.length - 1]?.tick ?? 1;
    const tickSpan = Math.max(1, lastTick - firstTick);
    const totalFrames = Math.max(2, tickSpan + 1);
    return {
      schema: 'botstudio.arena-edl/1',
      game: replay.game || 'tank-battle-royale',
      matchId: replay.meta?.matchId || 'tank_raw',
      fps,
      totalFrames,
      durationSec: Number((totalFrames / fps).toFixed(3)),
      segments: [
        {
          id: 'raw_linear_00',
          act: 'battle',
          theme: 'light',
          startFrame: 0,
          endFrame: totalFrames,
          sourceStartTick: firstTick,
          sourceEndTick: lastTick,
          camera: { mode: 'full', zoom: 1.0, focusId: null },
        },
      ],
    };
  }

  // Dou Di Zhu linear real-time EDL (constant cadence per turn, light God-view only)
  const turns = replay.turns || [];
  const segments = [];
  let cursor = 0;
  const pushSeg = (act, durationFrames, sourceTurnIndex) => {
    const startFrame = cursor;
    cursor += durationFrames;
    segments.push({
      id: `raw_ddz_${segments.length}`,
      act,
      theme: 'light',
      startFrame,
      endFrame: cursor,
      sourceStartTick: sourceTurnIndex,
      sourceEndTick: sourceTurnIndex,
      sourceTurnIndex,
    });
  };
  let bottomDone = false;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.phase === 'bid' || t.action?.type === 'bid') {
      pushSeg('bid', 45, i);
    } else {
      if (!bottomDone) {
        pushSeg('bottom_reveal', 60, Math.max(0, i - 1));
        bottomDone = true;
      }
      pushSeg('play', 54, i);
    }
  }
  pushSeg('winner', 120, Math.max(0, turns.length - 1));
  return {
    schema: 'botstudio.arena-edl/1',
    game: 'doudizhu',
    matchId: replay.meta?.matchId || 'ddz_raw',
    fps,
    totalFrames: Math.max(1, cursor),
    durationSec: Number((cursor / fps).toFixed(3)),
    segments,
  };
}

/**
 * Find the closest frameIdx in `targetEdl` matching a sourceTick (Tank) or sourceTurnIndex (DDZ).
 */
function mapPositionBetweenEdls(fromEdl, fromFrameIdx, toEdl, game) {
  if (!fromEdl || !toEdl) return 0;
  const resolved = resolveTimelineFrame(fromEdl, fromFrameIdx);
  const segs = toEdl.segments || [];
  if (!segs.length) return 0;

  if (game === 'tank-battle-royale') {
    const targetTick = resolved.sourceTick ?? 0;
    let bestFrame = 0;
    let bestDist = Infinity;
    for (const s of segs) {
      const lo = Math.min(s.sourceStartTick ?? 0, s.sourceEndTick ?? 0);
      const hi = Math.max(s.sourceStartTick ?? 0, s.sourceEndTick ?? 0);
      if (targetTick >= lo && targetTick <= hi) {
        const span = Math.max(1e-6, (s.sourceEndTick ?? 0) - (s.sourceStartTick ?? 0));
        const frac = Math.abs(span) < 1e-4 ? 0 : clamp((targetTick - (s.sourceStartTick ?? 0)) / span, 0, 1);
        return Math.round(s.startFrame + frac * Math.max(0, s.endFrame - s.startFrame - 1));
      }
      const dist = Math.min(Math.abs(targetTick - lo), Math.abs(targetTick - hi));
      if (dist < bestDist) {
        bestDist = dist;
        bestFrame = s.startFrame;
      }
    }
    return bestFrame;
  }

  // Dou Di Zhu: match by sourceTurnIndex
  const targetTurn = resolved.segment?.sourceTurnIndex ?? 0;
  let matchSeg = segs.find((s) => s.sourceTurnIndex === targetTurn && (s.act === 'play' || s.act === 'bid'));
  if (!matchSeg) matchSeg = segs.find((s) => s.sourceTurnIndex === targetTurn);
  if (!matchSeg) {
    let best = segs[0];
    let bestD = Infinity;
    for (const s of segs) {
      const d = Math.abs((s.sourceTurnIndex ?? 0) - targetTurn);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    matchSeg = best;
  }
  return matchSeg ? matchSeg.startFrame : 0;
}

function sizeCanvasToStage() {
  const rect = dom.stageFrame.getBoundingClientRect();
  const cssW = Math.max(320, Math.round(rect.width || 960));
  const cssH = Math.max(180, Math.round(rect.height || 540));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // Render internally at logical 1920x1080 scaled cleanly to fit stage pixel density
  const scaleX = (cssW * dpr) / ASPECT_16X9.width;
  const scaleY = (cssH * dpr) / ASPECT_16X9.height;
  const renderScale = clamp(Math.max(scaleX, scaleY), 0.5, 1.5);
  const targetW = Math.round(ASPECT_16X9.width * renderScale);
  const targetH = Math.round(ASPECT_16X9.height * renderScale);
  state.dpr = renderScale;
  if (dom.canvas.width !== targetW || dom.canvas.height !== targetH) {
    dom.canvas.width = targetW;
    dom.canvas.height = targetH;
  }
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
}

function describeSegmentView(segment, game) {
  if (!segment) return { text: '实机主视角', slowmo: false };
  if (state.viewMode === 'raw') {
    return { text: '原始 1:1 实时视角（无慢放无变色）', slowmo: false };
  }
  if (segment.act === 'intro_title') {
    return { text: '开场标题卡 · 实机对局导览', slowmo: false };
  }
  if (segment.act === 'outro_verdict') {
    return { text: '终局冠军与总榜复盘', slowmo: false };
  }
  if (game === 'tank-battle-royale') {
    if (segment.theme === 'dark_cyan' || segment.act === 'sniper_replay') {
      return { text: '同局折射慢放视角 · 0.35×（非切换游戏）', slowmo: true };
    }
    if (segment.theme === 'dark_gold' && String(segment.act || '').startsWith('xray')) {
      return { text: '同局通透慢放视角 · 0.25×（非切换游戏）', slowmo: true };
    }
    if (segment.theme === 'crimson_rampage') {
      return { text: '同局 1v1 墙体坍塌阶段', slowmo: false };
    }
    if (segment.act === 'hook') {
      return { text: '同局高光预览开场', slowmo: true };
    }
    if (segment.act === 'winner') {
      return { text: '同局决胜结算', slowmo: false };
    }
    return { text: '实机主视角 · 60fps', slowmo: false };
  }

  // DDZ
  if (segment.theme === 'dark_gold' && segment.act === 'mirror_compare') {
    return { text: '复式同牌镜像对照榜', slowmo: false };
  }
  if (segment.act === 'bomb_impact' || segment.theme === 'crimson_rampage') {
    return { text: '同局炸弹轰鸣时刻 · 倍率翻倍', slowmo: true };
  }
  if (segment.theme === 'dark_gold' || String(segment.act || '').includes('mindread') || String(segment.act || '').includes('xray') || segment.act === 'mind_read') {
    return { text: '同局读心慢放视角 · DouZero 候选推演（非切换游戏）', slowmo: true };
  }
  return { text: '实机上帝视角 · 三家明牌复盘', slowmo: false };
}

function paintCurrentFrame() {
  if (state.activeView !== 'arena') return;
  const edl = activeEdl();
  if (!state.replay || !edl) return;

  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  const skinOpts = { skin: state.skin };
  const renderer = state.matchMeta?.renderer || state.replay.game;
  if (state.replay.schema === 'botstudio.arena-boss-1v10/1' || renderer === 'tank-boss-1v10') {
    renderBoss1v10Frame(ctx, state.replay, edl, state.frameIdx, ASPECT_16X9, assets, skinOpts);
  } else if (state.replay.schema === 'botstudio.arena-gauntlet-koth/1' || renderer === 'tank-gauntlet-koth') {
    renderGauntletKothFrame(ctx, state.replay, edl, state.frameIdx, ASPECT_16X9, assets, skinOpts);
  } else if (state.replay.schema === 'botstudio.arena-duel-bo5/1' || renderer === 'tank-duel-bo5') {
    renderDuel1v1Frame(ctx, state.replay, edl, state.frameIdx, ASPECT_16X9, assets, skinOpts);
  } else if (state.replay.game === 'tank-battle-royale') {
    renderTankFrame(ctx, state.replay, edl, state.frameIdx, ASPECT_16X9, assets, skinOpts);
  } else if (state.replay.game === 'doudizhu') {
    renderDdzFrame(ctx, state.replay, edl, state.frameIdx, ASPECT_16X9, assets);
  }

  const fps = edl.fps || 60;
  const maxF = Math.max(1, (edl.totalFrames || 1) - 1);
  dom.scrubber.max = String(maxF);
  dom.scrubber.value = String(state.frameIdx);

  const resolved = resolveTimelineFrame(edl, state.frameIdx);
  const curSec = state.frameIdx / fps;
  const totSec = (edl.totalFrames || 0) / fps;

  if (state.game === 'tank-battle-royale') {
    const tickNum = Math.round(resolved.sourceTick ?? 0);
    const roundPrefix =
      resolved.segment?.roundIndex !== undefined
        ? `R${resolved.segment.roundIndex + 1} · `
        : resolved.segment?.boutIndex !== undefined
        ? `第${resolved.segment.boutIndex + 1}战 · `
        : '';
    dom.timeReadout.textContent = `${formatClock(curSec)} / ${formatClock(totSec)} · ${roundPrefix}TICK #${tickNum}`;
  } else {
    const turnIdx = resolved.segment?.sourceTurnIndex ?? 0;
    const totalTurns = (state.replay.turns || []).length;
    const dispTurn = turnIdx >= 0 ? `第 ${Math.min(totalTurns, turnIdx + 1)} / ${totalTurns} 手` : '开局预览';
    dom.timeReadout.textContent = `${formatClock(curSec)} / ${formatClock(totSec)} · ${dispTurn}`;
  }

  const viewInfo = describeSegmentView(resolved.segment, state.game);
  dom.liveViewNote.textContent = viewInfo.text;
  dom.liveViewNote.classList.toggle('is-slowmo', viewInfo.slowmo);

  syncInspector(resolved);
  highlightActiveJumpButton();
}

function highlightActiveJumpButton() {
  const btns = dom.highlightButtons.querySelectorAll('.hl-btn');
  if (!btns.length) return;
  let activeBtn = null;
  for (const b of btns) {
    const f = Number(b.dataset.frameIdx);
    if (Math.abs(state.frameIdx - f) <= 90) {
      activeBtn = b;
    }
  }
  for (const b of btns) {
    b.classList.toggle('is-current', b === activeBtn);
  }
}

/* ===========================
 * Tank Decision Chain Helpers
 * =========================== */
function findNearestTankFrame(frames, targetTick) {
  if (!frames?.length) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((frames[mid].tick ?? 0) < targetTick) lo = mid + 1;
    else hi = mid;
  }
  return frames[lo] || frames[frames.length - 1];
}

function findNearestDecisionChainFrame(frames, targetTick, tankId) {
  if (!frames?.length) return null;
  const idx = frames.findIndex((f) => (f.tick ?? 0) >= targetTick);
  const center = idx >= 0 ? idx : frames.length - 1;
  // Look within +/- 15 ticks for an explicit decisionChain / decisionChainsById entry
  for (let delta = 0; delta <= 20; delta++) {
    for (const dir of delta === 0 ? [0] : [-1, 1]) {
      const i = center + dir * delta;
      if (i < 0 || i >= frames.length) continue;
      const fr = frames[i];
      if (tankId && fr.decisionChainsById?.[tankId]) {
        return { frame: fr, chain: fr.decisionChainsById[tankId] };
      }
      if (!tankId && fr.decisionChain) {
        return { frame: fr, chain: fr.decisionChain };
      }
    }
  }
  return null;
}

function deriveTankDecisionFallback(replay, frame, tankId) {
  const tanks = frame?.tanks || [];
  const me = tanks.find((t) => t.id === tankId) || tanks.find((t) => t.alive) || tanks[0];
  if (!me) return null;
  const p = (replay.participants || []).find((x) => x.id === me.id) || { id: me.id, displayName: me.id };
  const bullets = frame?.bullets || [];
  const aliveOthers = tanks.filter((t) => t.alive && t.id !== me.id);

  let nearestEnemy = null;
  let nearestEnemyDist = Infinity;
  for (const o of aliveOthers) {
    const d = Math.hypot((o.x ?? 0) - (me.x ?? 0), (o.y ?? 0) - (me.y ?? 0));
    if (d < nearestEnemyDist) {
      nearestEnemyDist = d;
      nearestEnemy = o;
    }
  }

  let nearestBulletDist = Infinity;
  for (const b of bullets) {
    const d = Math.hypot((b.x ?? 0) - (me.x ?? 0), (b.y ?? 0) - (me.y ?? 0));
    if (d < nearestBulletDist) nearestBulletDist = d;
  }

  const mvTxt = me.mv > 0 ? '前进' : me.mv < 0 ? '倒车' : '制动';
  const tnTxt = me.tn > 0 ? '右转' : me.tn < 0 ? '左转' : '稳向';
  const shTxt = me.sh ? ' + 开火' : '';
  const actionLabel = me.alive ? `${mvTxt}${tnTxt}${shTxt}` : '已淘汰（观战中）';
  const enemyName = nearestEnemy
    ? (replay.participants || []).find((x) => x.id === nearestEnemy.id)?.displayName || nearestEnemy.id
    : '无对手';

  return {
    actorId: me.id,
    actorName: p.displayName || me.id,
    telemetrySource: p.telemetryNative ? 'bot' : 'engine_fallback',
    tacticTag: me.alive ? (nearestBulletDist < 95 ? '贴弹规避' : me.sh ? '火力压制' : '迷宫机动占位') : '已阵亡',
    actionLabel,
    activeBullets: bullets.length,
    minClearancePx: Number.isFinite(nearestBulletDist) ? Number(nearestBulletDist.toFixed(1)) : null,
    steps: me.alive
      ? [
          `感知: 在场 ${bullets.length} 枚子弹 · 最近对手 ${enemyName} (${Number.isFinite(nearestEnemyDist) ? Math.round(nearestEnemyDist) + 'px' : '—'})`,
          `评估: ${Number.isFinite(nearestBulletDist) && nearestBulletDist < 110 ? `最近来弹 ${Math.round(nearestBulletDist)}px · 高危闪避` : '弹道净空安全 · 寻找折射线'}`,
          `执行: ${actionLabel}`,
        ]
      : [
          `状态: 该 AI 坦克已于本局早些时刻被击毁`,
          `评估: 仍可切换查看其完整 bot.js 源码或点选其他存活坦克`,
          `执行: 观战模式`,
        ],
  };
}

function renderAvatarHtml(participant) {
  const logoFile = resolveLogoFile(participant?.logoKey, participant?.modelId || participant?.id || participant?.displayName);
  const darkClass = logoFile === 'kimi.svg' ? ' is-dark-logo' : '';
  return `<span class="actor-avatar${darkClass}">
    <img src="./player/assets/logos/${escapeHtml(logoFile)}" alt="" loading="eager">
  </span>`;
}

function renderTankPrimaryInspector(resolved) {
  const replay = state.replay;
  const tick = Math.round(resolved.sourceTick ?? 0);
  const frames = getTankFramesForSegment(replay, resolved.segment);
  const participants = getTankParticipants(replay);
  const frame = findNearestTankFrame(frames, tick);
  if (!frame) return;

  // Auto-select highlight focus actor if user hasn't pinned a specific tank
  const hl = resolved.segment?.highlightRef
    ? (replay.highlights || []).find((h) => h.id === resolved.segment.highlightRef)
    : null;
  const tanks = frame.tanks || [];
  const aliveTanks = tanks.filter((t) => t.alive);
  let focusId = state.selectedTankId;
  if (!focusId || !participants.some((p) => p.id === focusId)) {
    focusId = hl?.actorId || frame.decisionChain?.actorId || aliveTanks[0]?.id || participants[0]?.id;
  }

  const key = `tank:${state.matchMeta?.id}:${resolved.segment?.roundIndex ?? resolved.segment?.boutIndex ?? 0}:${Math.floor(tick / 4)}:${focusId}:${resolved.segment?.id || ''}`;
  if (state.lastInspectorKey === key) return;
  state.lastInspectorKey = key;

  const participant = participants.find((p) => p.id === focusId) || participants[0];
  const baseBotId = participant?.botId || participant?.sourceBotId || focusId;
  const card =
    state.codeCardsById.get(focusId) ||
    state.codeCardsById.get(baseBotId) ||
    (replay.botsCodeCards || []).find((c) => c.id === focusId);

  // Pull real decisionChain from enriched replay if available, else derive cleanly from frame
  let dc = frame.decisionChainsById?.[focusId] || (frame.decisionChain?.actorId === focusId ? frame.decisionChain : null);
  if (!dc) {
    const near = findNearestDecisionChainFrame(frames, tick, focusId);
    if (near) dc = near.chain;
  }
  if (!dc) {
    dc = deriveTankDecisionFallback({ ...replay, participants }, frame, focusId);
  }

  const isNative = dc?.telemetrySource === 'bot' || Boolean(participant?.telemetryNative);
  const sourceLabel = isNative ? '原生遥测 (bot)' : '引擎物理推导 (fallback)';
  const tankState = tanks.find((t) => t.id === focusId);

  const chipHtml = participants
    .map((p) => {
      const ts = tanks.find((t) => t.id === p.id);
      const isDead = ts && !ts.alive;
      const isAct = p.id === focusId;
      return `<button type="button" class="tank-chip${isAct ? ' is-active' : ''}${isDead ? ' is-dead' : ''}" data-pick-tank="${escapeHtml(p.id)}" title="${escapeHtml(p.fullName || p.displayName)}">
        <span class="color-dot" style="background:${escapeHtml(p.colorHex || '#2563EB')}"></span>
        <span>${escapeHtml(p.displayName)}</span>
      </button>`;
    })
    .join('');

  const stepsHtml = (dc?.steps || [])
    .map(
      (step, idx) => `<li class="cot-step-item">
        <span class="step-idx">${idx + 1}</span>
        <span>${escapeHtml(step)}</span>
      </li>`
    )
    .join('');

  const tagsHtml = (card?.tacticTags || [])
    .map((t) => `<span class="tactic-tag">${escapeHtml(t)}</span>`)
    .join('');

  const snippetHtml = card?.keySnippet
    ? `<div>
        <div class="block-heading">
          <span>核心策略代码摘录${card.keySnippetLines ? ` (L${card.keySnippetLines[0]}–L${card.keySnippetLines[1]})` : ''}</span>
          <button type="button" class="inline-link-btn" data-open-bot-code="${escapeHtml(focusId)}">查看完整 bot.js</button>
        </div>
        <pre class="snippet-pre"><code>${escapeHtml(card.keySnippet)}</code></pre>
      </div>`
    : `<button type="button" class="inline-link-btn" data-open-bot-code="${escapeHtml(focusId)}">查看完整 bot.js 源码</button>`;

  dom.railPrimary.innerHTML = `
    <div class="actor-header">
      <div class="actor-identity">
        ${renderAvatarHtml(participant)}
        <div>
          <h3 class="actor-name">${escapeHtml(participant?.fullName || participant?.displayName || focusId)}</h3>
          <div class="actor-sub">TICK #${tick} · ${tankState?.alive ? '存活对抗中' : '已淘汰'} · ${escapeHtml(dc?.tacticTag || '战术机动')}</div>
        </div>
      </div>
      <span class="source-tag${isNative ? '' : ' is-fallback'}">${escapeHtml(sourceLabel)}</span>
    </div>

    <div class="metrics-grid">
      <div class="metric-cell">
        <span class="metric-label">场上存活 / 活跃子弹</span>
        <span class="metric-value">${aliveTanks.length} / ${(frame.bullets || []).length} 弹</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">当前控制输出</span>
        <span class="metric-value">${escapeHtml(dc?.actionLabel || '—')}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">生成模式 / 平均帧耗</span>
        <span class="metric-value">${escapeHtml(card?.evalMode || participant?.evalMode || 'Z0')} · ${card?.smokeStats?.avgCpuMs ? card.smokeStats.avgCpuMs + 'ms' : '—'}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">代码校验 (SHA-256)</span>
        <span class="metric-value">${escapeHtml((card?.codeSha256 || participant?.codeSha256 || '').slice(0, 10) || '—')}</span>
      </div>
    </div>

    <div>
      <h4 class="block-heading"><span>当前帧实时决策链（感知 → 评估 → 执行）</span></h4>
      <ol class="cot-step-list">${stepsHtml}</ol>
    </div>

    ${tagsHtml ? `<div><h4 class="block-heading"><span>AST 静态提取策略标签</span></h4><div class="tactic-tags">${tagsHtml}</div></div>` : ''}

    ${snippetHtml}

    <div>
      <h4 class="block-heading">
        <span>点选任意 AI 坦克实时追踪</span>
        ${state.selectedTankId ? '<button type="button" class="ghost-btn" id="btn-unpin-tank">恢复自动跟随</button>' : ''}
      </h4>
      <div class="tank-chip-list">${chipHtml}</div>
    </div>
  `;
}

function renderTankCodeDrawer(botId) {
  const cards = state.codeCards?.cards || [...state.codeCardsById.values()];
  if (!cards.length) {
    dom.railSecondary.innerHTML = `<p class="empty-note">暂无 bot.js 源码数据。</p>`;
    return;
  }
  const activeId = botId || state.selectedCodeBotId || state.selectedTankId || cards[0].id;
  state.selectedCodeBotId = activeId;
  const card = state.codeCardsById.get(activeId) || cards[0];

  const modelButtons = cards
    .map((c) => {
      const isAct = c.id === card.id;
      return `<button type="button" class="tank-chip${isAct ? ' is-active' : ''}" data-select-code="${escapeHtml(c.id)}">
        <span class="color-dot" style="background:${escapeHtml(c.colorHex || '#2563EB')}"></span>
        <span>${escapeHtml(c.displayName)}</span>
      </button>`;
    })
    .join('');

  const lines = String(card.sourceCode || '// 源码未找到').split(/\r?\n/);
  const numbered = lines
    .map((line, i) => `${String(i + 1).padStart(3, ' ')} | ${line}`)
    .join('\n');

  const isZ1 = String(card.evalMode || '').startsWith('Z1');

  dom.railSecondary.innerHTML = `
    <div>
      <h4 class="block-heading"><span>全部 10 模型真实 bot.js 源码抽屉</span></h4>
      <div class="code-model-list">${modelButtons}</div>
    </div>

    <div class="code-meta-box">
      <div class="code-meta-row">
        <strong>${escapeHtml(card.fullName || card.displayName)}</strong>
        <span class="mode-tag${isZ1 ? ' is-z1' : ''}">${escapeHtml(card.evalMode || 'Z0')}</span>
      </div>
      <div class="code-meta-row">
        <span>路由模型：<code>${escapeHtml(card.resolvedModel || card.id)}</code></span>
      </div>
      <div class="code-meta-row">
        <span>代码体积：<strong>${card.codeBytes || 0} B</strong> (${card.codeLines || lines.length} 行)</span>
        <span>生成耗时：<strong>${card.latencyMs ? (card.latencyMs / 1000).toFixed(1) + 's' : '—'}</strong></span>
      </div>
      <div class="code-meta-row">
        <span>单帧 CPU：<strong>${card.smokeStats?.avgCpuMs ?? '—'}ms</strong> (P99 ${card.smokeStats?.p99CpuMs ?? '—'}ms)</span>
        <span>遥测：<strong>${card.smokeStats?.telemetryNative ? '原生' : '引擎推导'}</strong></span>
      </div>
      <div class="code-sha">SHA-256: ${escapeHtml(card.codeSha256 || '—')}</div>
      ${card.strategySummary ? `<div class="actor-sub">${escapeHtml(card.strategySummary)}</div>` : ''}
    </div>

    <div class="code-pre-wrap">
      <div class="code-toolbar">
        <span>${escapeHtml(card.file || `${card.id}.mjs`)}</span>
        <button type="button" class="inline-link-btn" id="btn-copy-bot-code">复制完整源码</button>
      </div>
      <pre class="code-block" id="bot-source-code"><code>${escapeHtml(numbered)}</code></pre>
    </div>
  `;
}

/* ===========================
 * Dou Di Zhu CoT Inspector
 * =========================== */
function extractTurnCotInfo(turn) {
  if (!turn) return null;
  const rawReasoning =
    turn.cot?.rawReasoning ||
    turn.telemetry?.rawReasoning ||
    turn.rawReasoning ||
    turn.reasoning_content ||
    turn.thinking ||
    null;
  const rawSteps = turn.cot?.steps || turn.telemetry?.cotSteps || turn.cotSteps;
  const explicitSteps = Array.isArray(rawSteps) && rawSteps.length ? rawSteps : null;
  const cotSource = turn.cot?.source || turn.telemetry?.cotSource || turn.cotSource || null;

  let steps = [];
  if (explicitSteps) {
    steps = explicitSteps;
  } else {
    if (turn.telemetry?.intentTag || turn.telemetry?.briefReason) {
      const prefix = turn.telemetry.intentTag ? `[${turn.telemetry.intentTag}] ` : '';
      steps.push(`${prefix}${turn.telemetry.briefReason || ''}`.trim());
    }
    if (Array.isArray(turn.telemetry?.suspectThreats) && turn.telemetry.suspectThreats.length) {
      steps.push(`记牌警戒：重点防范 ${turn.telemetry.suspectThreats.join('、')}`);
    }
    if (turn.oracleEval?.bestActionLabel && turn.action?.chineseLabel) {
      const same = turn.oracleEval.bestActionLabel === turn.action.chineseLabel;
      steps.push(
        same
          ? `DouZero 核验：实际出牌与最优推荐（${turn.oracleEval.bestActionLabel}）一致`
          : `DouZero 核验：实出「${turn.action.chineseLabel}」，理论最优「${turn.oracleEval.bestActionLabel}」`
      );
    }
    if (!steps.length && turn.speech) {
      steps.push(turn.speech);
    }
  }

  let sourceLabel = '结构化推理步骤';
  let isFallback = false;
  if (rawReasoning || cotSource === 'native_reasoning') {
    sourceLabel = '原生 reasoning_content';
  } else if (explicitSteps || cotSource === 'model_cot_steps') {
    sourceLabel = '模型实采推理步骤';
  } else {
    sourceLabel = '模型遥测 + DouZero';
    isFallback = true;
  }

  const latencyMs =
    turn.compliance?.latencyMs ??
    turn.latencyMs ??
    turn.llmMeta?.latencyMs ??
    turn.meta?.latencyMs ??
    null;
  const promptTokens = turn.compliance?.promptTokens ?? turn.usage?.prompt_tokens ?? null;
  const completionTokens = turn.compliance?.completionTokens ?? turn.usage?.completion_tokens ?? null;
  const tokens =
    completionTokens !== null
      ? promptTokens !== null
        ? `${completionTokens} 出 / ${promptTokens} 入`
        : `${completionTokens} tok`
      : turn.totalTokens ?? turn.usage?.total_tokens ?? null;

  return { rawReasoning, steps, sourceLabel, isFallback, latencyMs, tokens };
}

function formatDouZeroWp(oracleEval) {
  const wpBefore = oracleEval?.actorWinProbBefore;
  const wpAfter = oracleEval?.actorWinProbAfter;
  const blunder = oracleEval?.blunderDelta;
  const bestLabel = oracleEval?.bestActionLabel || '';
  if (!Number.isFinite(wpBefore) || !Number.isFinite(wpAfter)) {
    return { text: '—', cls: '' };
  }
  const base = `${Math.round(wpBefore * 100)}% → ${Math.round(wpAfter * 100)}%`;
  if (Number.isFinite(blunder)) {
    const bPct = Math.round(blunder * 100);
    if (bPct === 0) {
      return { text: `${base}（最优解）`, cls: wpAfter - wpBefore >= 0.05 ? 'delta-pos' : '' };
    }
    const sign = bPct > 0 ? '+' : '';
    const ref = bestLabel ? `相对最优「${bestLabel}」 ${sign}${bPct}%` : `相对最优 ${sign}${bPct}%`;
    return { text: `${base}（${ref}）`, cls: bPct <= -15 ? 'delta-neg' : bPct >= 5 ? 'delta-pos' : '' };
  }
  const shiftPct = Math.round((wpAfter - wpBefore) * 100);
  const sign = shiftPct > 0 ? '+' : '';
  return { text: `${base} (${sign}${shiftPct}%)`, cls: shiftPct <= -15 ? 'delta-neg' : shiftPct >= 5 ? 'delta-pos' : '' };
}

function renderDdzPrimaryInspector(resolved) {
  const replay = state.replay;
  const turns = replay.turns || [];
  let turnIdx = resolved.segment?.sourceTurnIndex ?? 0;
  if (turnIdx < 0) turnIdx = 0;
  turnIdx = clamp(turnIdx, 0, Math.max(0, turns.length - 1));

  const key = `ddz:${replay.meta?.matchId}:${turnIdx}`;
  if (state.lastInspectorKey === key) return;
  state.lastInspectorKey = key;
  state.lastRenderedTurnIdx = turnIdx;

  const turn = turns[turnIdx];
  if (!turn) {
    dom.railPrimary.innerHTML = `<p class="empty-note">当前帧为开局发牌阶段，尚未轮到出牌。</p>`;
    return;
  }

  const participant =
    (replay.participants || []).find((p) => Number(p.seat) === Number(turn.seat)) ||
    (replay.participants || []).find((p) => p.id === turn.botId) || {
      displayName: turn.botId || `Seat ${turn.seat}`,
      colorHex: '#2563EB',
    };

  const cot = extractTurnCotInfo(turn);
  const roleLabel = turn.role === 'landlord' ? '地主' : '农民';
  const actionLabel = turn.action?.chineseLabel || turn.action?.label || (turn.action?.type === 'pass' ? '不出' : '叫分');

  const wpFmt = formatDouZeroWp(turn.oracleEval);
  const wpDisplay = wpFmt.text;
  const wpClass = wpFmt.cls;

  const stepsHtml = (cot.steps || [])
    .map(
      (s, i) => `<li class="cot-step-item">
        <span class="step-idx">${i + 1}</span>
        <span>${escapeHtml(s)}</span>
      </li>`
    )
    .join('');

  const cands = (turn.telemetry?.candidates || []).slice(0, 3);
  const candsHtml = cands.length
    ? `<div>
        <h4 class="block-heading"><span>DouZero 候选出牌胜率对照</span></h4>
        <ol class="cot-step-list">
          ${cands
            .map(
              (c, i) => `<li class="cot-step-item">
                <span class="step-idx">${i + 1}</span>
                <span><strong>${escapeHtml(c.label || c.actionId)}</strong> · 胜率 ${Number.isFinite(c.estWinProb) ? (c.estWinProb * 100).toFixed(1) + '%' : '—'}${c.chosen ? '（实选）' : ''}</span>
              </li>`
            )
            .join('')}
        </ol>
      </div>`
    : '';

  const rawDetailsHtml = cot.rawReasoning
    ? `<details class="raw-cot-details" open>
        <summary>完整原始思维链（reasoning_content · ${cot.rawReasoning.length} 字符）</summary>
        <div style="margin-top:6px;display:flex;justify-content:flex-end;">
          <button type="button" class="inline-link-btn" id="btn-copy-raw-cot">复制思维链原文</button>
        </div>
        <pre class="raw-cot-pre" id="raw-cot-text">${escapeHtml(cot.rawReasoning)}</pre>
      </details>`
    : `<details class="raw-cot-details">
        <summary>原始 reasoning_content 状态</summary>
        <pre class="raw-cot-pre">该模型在本手 API 返回中未单独输出 native reasoning_content 字段，上方展示的为模型当手真实返回的结构化推理步骤（cotSteps / telemetry）与 DouZero 胜率评估。</pre>
      </details>`;

  dom.railPrimary.innerHTML = `
    <div class="actor-header">
      <div class="actor-identity">
        ${renderAvatarHtml(participant)}
        <div>
          <h3 class="actor-name">${escapeHtml(participant.fullName || participant.displayName)}</h3>
          <div class="actor-sub">第 ${turnIdx + 1} / ${turns.length} 手 · ${roleLabel} · 出牌：<strong>${escapeHtml(actionLabel)}</strong></div>
        </div>
      </div>
      <span class="source-tag${cot.isFallback ? ' is-fallback' : ''}">${escapeHtml(cot.sourceLabel)}</span>
    </div>

    <div class="metrics-grid">
      <div class="metric-cell">
        <span class="metric-label">DouZero 胜率变化</span>
        <span class="metric-value ${wpClass}">${escapeHtml(wpDisplay)}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">合法出牌候选数</span>
        <span class="metric-value">${turn.legalActionCount ?? '—'} 步</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">API 响应耗时</span>
        <span class="metric-value">${cot.latencyMs ? `${Math.round(cot.latencyMs)} ms` : '—'}</span>
      </div>
      <div class="metric-cell">
        <span class="metric-label">Token 用量</span>
        <span class="metric-value">${cot.tokens ? escapeHtml(typeof cot.tokens === 'number' ? `${cot.tokens} tok` : cot.tokens) : '—'}</span>
      </div>
    </div>

    <div>
      <h4 class="block-heading"><span>AI 实时推理步骤</span></h4>
      <ol class="cot-step-list">${stepsHtml}</ol>
    </div>

    ${turn.speech ? `<blockquote class="speech-quote">“${escapeHtml(turn.speech)}”</blockquote>` : ''}

    ${rawDetailsHtml}

    ${candsHtml}
  `;

  // Highlight corresponding row in Turn Log tab
  const logItems = dom.railSecondary.querySelectorAll('.turn-log-item');
  for (const el of logItems) {
    el.classList.toggle('is-active', Number(el.dataset.turnIdx) === turnIdx);
  }
}

function renderDdzTurnLog() {
  const replay = state.replay;
  const turns = replay?.turns || [];
  if (!turns.length) {
    dom.railSecondary.innerHTML = `<p class="empty-note">当前对局暂无手顺记录。</p>`;
    return;
  }

  const itemsHtml = turns
    .map((t, idx) => {
      const p = (replay.participants || []).find((x) => Number(x.seat) === Number(t.seat));
      const role = t.role === 'landlord' ? '地主' : '农民';
      const action = t.action?.chineseLabel || t.action?.label || (t.action?.type === 'pass' ? '不出' : '叫分');
      const cot = extractTurnCotInfo(t);
      const preview = cot?.steps?.[0] || t.speech || '—';
      const delta = t.oracleEval?.blunderDelta;
      const deltaStr = Number.isFinite(delta) && delta <= -0.15 ? ` · ⚠ ${Math.round(delta * 100)}%` : '';
      const isAct = idx === state.lastRenderedTurnIdx;

      return `<button type="button" class="turn-log-item${isAct ? ' is-active' : ''}" data-turn-idx="${idx}">
        <div class="turn-log-top">
          <span class="turn-log-actor">#${idx + 1} ${escapeHtml(p?.displayName || t.botId || '')} (${role})</span>
          <span class="turn-log-action">${escapeHtml(action)}${escapeHtml(deltaStr)}</span>
        </div>
        <div class="turn-log-preview">${escapeHtml(preview)}</div>
      </button>`;
    })
    .join('');

  dom.railSecondary.innerHTML = `<div class="turn-log-list">${itemsHtml}</div>`;
}

function syncInspector(resolved) {
  if (!state.replay) return;
  if (state.replay.game === 'tank-battle-royale') {
    renderTankPrimaryInspector(resolved);
  } else {
    renderDdzPrimaryInspector(resolved);
  }
}

/* ===========================
 * Standings & Mirror Tables
 * =========================== */
function renderStandingsSection() {
  const game = state.game;
  const lb = state.leaderboards.get(game);

  if (game === 'tank-battle-royale') {
    dom.standingsTabs.hidden = true;
    dom.standingsTitle.textContent = 'AI 坦克大乱斗 · Plackett-Luce 赛事总榜';
    dom.standingsDesc.textContent = '基于 5 局独立确定性种子实机结算 · 点击任意模型直接打开其完整 bot.js 源码';

    const rows = lb?.standings || [];
    if (!rows.length) {
      dom.standingsBody.innerHTML = `<p class="empty-note">暂无坦克总榜数据。</p>`;
      return;
    }

    dom.standingsBody.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>模型</th>
            <th>厂商</th>
            <th>生成模式</th>
            <th>Elo</th>
            <th>胜场 / 场次</th>
            <th>前三率</th>
            <th>总击杀</th>
            <th>折射击杀</th>
            <th>源码核验</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r) => {
              const isZ1 = String(r.evalMode || '').startsWith('Z1');
              return `<tr>
                <td><strong>${r.rank ?? '—'}</strong></td>
                <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(r.colorHex || '#2563EB')}"></span>${escapeHtml(r.fullName || r.displayName)}</span></td>
                <td>${escapeHtml(r.lab || '—')}</td>
                <td><span class="mode-tag${isZ1 ? ' is-z1' : ''}">${escapeHtml(r.evalMode || 'Z0')}</span></td>
                <td><strong>${Math.round(r.elo ?? 1500)}</strong></td>
                <td>${r.wins ?? 0} / ${r.matches ?? 5}</td>
                <td>${r.top3RatePct ?? 0}%</td>
                <td>${r.totalKills ?? 0}</td>
                <td>${r.ricochetKills ?? 0}</td>
                <td><button type="button" class="table-action-btn" data-open-bot-code="${escapeHtml(r.id)}">查看 bot.js</button></td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    `;
    return;
  }

  // Dou Di Zhu: Mirror Comparison + Bradley-Terry Leaderboard
  const mirrorEntries = state.replay?.meta?.mirrorStandings || [];
  const hasMirror = mirrorEntries.length > 0;
  dom.standingsTabs.hidden = !hasMirror;

  if (!hasMirror && state.ddzStandingsTab === 'mirror') {
    state.ddzStandingsTab = 'leaderboard';
  }
  for (const btn of dom.standingsTabBtns) {
    btn.classList.toggle('is-active', btn.dataset.standingsTab === state.ddzStandingsTab);
  }

  if (state.ddzStandingsTab === 'mirror' && hasMirror) {
    dom.standingsTitle.textContent = '复式同牌镜像对照（同一手 20 张地主牌）';
    dom.standingsDesc.textContent = '不同旗舰模型执完全相同的 20 张地主牌对战固定双农民 · 点击「看此局」即刻切换实机回放';

    const matchIds = new Set((state.catalog?.games?.doudizhu?.matches || []).map((m) => m.id));
    dom.standingsBody.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>地主模型</th>
            <th>厂商</th>
            <th>胜负</th>
            <th>倍率</th>
            <th>净分</th>
            <th>复式 IMP</th>
            <th>对局回放</th>
          </tr>
        </thead>
        <tbody>
          ${mirrorEntries
            .map((m, idx) => {
              const isCur = m.matchId === state.matchMeta?.id;
              const canJump = m.matchId && matchIds.has(m.matchId);
              const imp = Number(m.duplicateImp ?? 0);
              const impClass = imp > 0 ? 'delta-pos' : imp < 0 ? 'delta-neg' : '';
              return `<tr class="${isCur ? 'is-highlighted' : ''}">
                <td><strong>${idx + 1}</strong></td>
                <td><span class="model-cell">${escapeHtml(m.displayName || m.modelId)}</span></td>
                <td>${escapeHtml(m.lab || '—')}</td>
                <td>${m.landlordWon ? '<span class="delta-pos">地主胜</span>' : '<span class="delta-neg">地主败</span>'}</td>
                <td>${m.multiplier ?? 1}×</td>
                <td>${m.rawScore > 0 ? '+' : ''}${m.rawScore ?? 0}</td>
                <td class="${impClass}">${imp > 0 ? '+' : ''}${imp}</td>
                <td>${
                  isCur
                    ? '<span class="mode-tag">当前播放</span>'
                    : canJump
                    ? `<button type="button" class="table-action-btn" data-jump-match="${escapeHtml(m.matchId)}">看此局</button>`
                    : '—'
                }</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    `;
    return;
  }

  // Bradley-Terry Leaderboard
  dom.standingsTitle.textContent = 'AI 斗地主复式赛 · Bradley-Terry 总榜';
  dom.standingsDesc.textContent = '基于复式轮转与同牌镜像实机结算 · 含 DouZero WP/ADP 与残局精确求解核验';
  const rows = lb?.rankings || lb?.standings || [];
  if (!rows.length) {
    dom.standingsBody.innerHTML = `<p class="empty-note">暂无斗地主总榜数据。</p>`;
    return;
  }

  dom.standingsBody.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>#</th>
          <th>模型</th>
          <th>厂商</th>
          <th>BT 评分</th>
          <th>场次</th>
          <th>胜率</th>
          <th>复式 IMP</th>
          <th>均步失误</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((r, idx) => {
            const elo = r.btElo ?? r.elo ?? r.rating ?? 1500;
            const winRate =
              r.winRatePct !== undefined
                ? `${Number(r.winRatePct).toFixed(0)}%`
                : r.winRate !== undefined
                ? `${Math.round(Number(r.winRate) * 100)}%`
                : '—';
            const imp = r.totalDuplicateImp ?? r.duplicateImp ?? r.avgDuplicateImp ?? null;
            const blunder = r.avgBlunderDelta ?? r.avgBlunder ?? null;
            return `<tr>
              <td><strong>${r.rank ?? idx + 1}</strong></td>
              <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(r.colorHex || '#2563EB')}"></span>${escapeHtml(r.fullName || r.displayName || r.id)}</span></td>
              <td>${escapeHtml(r.lab || '—')}</td>
              <td><strong>${Math.round(elo)}</strong></td>
              <td>${r.matches ?? r.games ?? '—'}</td>
              <td>${winRate}</td>
              <td>${imp !== null ? `${imp > 0 ? '+' : ''}${Number(imp).toFixed(1)}` : '—'}</td>
              <td>${blunder !== null ? `${(Number(blunder) * 100).toFixed(1)}%` : '—'}</td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

/* ===========================
 * Real Token & Provider Ledger
 * =========================== */
function fmtNum(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-US');
}

function renderTokenLedger() {
  const ledger = state.tokenLedger;
  if (!ledger) {
    dom.ledgerContent.innerHTML = `<p class="empty-note">暂无算力与供应商账单数据。</p>`;
    return;
  }
  const s = ledger.summary || {};
  const providers = ledger.providerBreakdown || [];
  const ddzModels = ledger.ddzModels || [];
  const tankBots = ledger.tankBots || [];
  const maxProvTokens = Math.max(1, ...providers.map((p) => p.totalTokens || 0));
  const maxDdzTokens = Math.max(1, ...ddzModels.map((m) => m.totalTokens || 0));

  const providerBarsHtml = providers
    .map((p) => {
      const pPct = ((p.promptTokens || 0) / maxProvTokens) * 100;
      const cPct = ((p.completionTokens || 0) / maxProvTokens) * 100;
      return `<div class="bar-row">
        <div class="bar-label" title="${escapeHtml(p.models.join(' · '))}">${escapeHtml(p.provider)}</div>
        <div class="bar-track" aria-label="${escapeHtml(p.provider)} Token 分布">
          <span class="bar-fill-prompt" style="width:${pPct.toFixed(1)}%"></span>
          <span class="bar-fill-completion" style="width:${cPct.toFixed(1)}%"></span>
        </div>
        <div class="bar-num">${fmtNum(p.totalTokens)} tok (${p.ddzApiCalls} 调)</div>
      </div>`;
    })
    .join('');

  const ddzRowsHtml = ddzModels
    .map((m) => {
      const pPct = ((m.promptTokens || 0) / maxDdzTokens) * 100;
      const cPct = ((m.completionTokens || 0) / maxDdzTokens) * 100;
      return `<tr>
        <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(m.colorHex || '#2563EB')}"></span>${escapeHtml(m.fullName || m.displayName)}</span></td>
        <td>${escapeHtml(m.provider)}</td>
        <td>${m.matches} 局 / ${m.apiCalls} 步</td>
        <td>${fmtNum(m.promptTokens)}</td>
        <td>${fmtNum(m.completionTokens)}</td>
        <td>
          <span class="inline-bar-wrap">
            <span class="inline-bar-track"><span class="bar-fill-prompt" style="width:${pPct.toFixed(1)}%"></span><span class="bar-fill-completion" style="width:${cPct.toFixed(1)}%"></span></span>
            <strong>${fmtNum(m.totalTokens)}</strong>
          </span>
        </td>
        <td>${fmtNum(m.avgLatencyMs)} ms</td>
        <td>${m.firstTryLegalRatePct}%</td>
        <td>${m.nativeCotTurns} 手</td>
      </tr>`;
    })
    .join('');

  const tankRowsHtml = tankBots
    .map((b) => {
      const isZ1 = String(b.evalMode || '').startsWith('Z1');
      const tokenCell =
        b.tokenStatus === 'logged'
          ? `<strong>${fmtNum(b.totalTokens)}</strong> (${fmtNum(b.promptTokens)}入/${fmtNum(b.completionTokens)}出)`
          : `<span class="actor-sub">${escapeHtml(b.tokenNote)}</span>`;
      return `<tr>
        <td><span class="model-cell"><span class="color-dot" style="background:${escapeHtml(b.colorHex || '#2563EB')}"></span>${escapeHtml(b.fullName || b.displayName)}</span></td>
        <td>${escapeHtml(b.provider)}</td>
        <td><code>${escapeHtml(b.resolvedModel)}</code></td>
        <td><span class="mode-tag${isZ1 ? ' is-z1' : ''}">${escapeHtml(b.evalMode)}</span></td>
        <td>${(b.latencyMs / 1000).toFixed(1)} s</td>
        <td>${fmtNum(b.codeBytes)} B</td>
        <td>${b.avgCpuMs !== null ? `${b.avgCpuMs} ms` : '—'}</td>
        <td>${tokenCell}</td>
      </tr>`;
    })
    .join('');

  dom.ledgerContent.innerHTML = `
    <div class="ledger-kpi-strip">
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">斗地主总消耗 Token（${s.ddzMatches || 0} 局）</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzTotalTokens)}</span>
        <span class="ledger-kpi-sub">输入 ${fmtNum(s.ddzPromptTokens)} · 输出 ${fmtNum(s.ddzCompletionTokens)}</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">实机 LLM API 调用次数</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzApiCalls)} 次</span>
        <span class="ledger-kpi-sub">零密钥泄露 · 全程经本机 Magpie 网关路由</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">斗地主单手平均延迟</span>
        <span class="ledger-kpi-val">${fmtNum(s.ddzAvgLatencyMs)} ms</span>
        <span class="ledger-kpi-sub">含原生 reasoning_content 思维链耗时</span>
      </div>
      <div class="ledger-kpi">
        <span class="ledger-kpi-label">坦克 bot.js 生成总耗时（${s.tankBots || 10} 模型）</span>
        <span class="ledger-kpi-val">${((s.tankTotalLatencyMs || 0) / 1000).toFixed(1)} s</span>
        <span class="ledger-kpi-sub">${escapeHtml(s.tankTokenNote || '')}</span>
      </div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">上游网关与模型供应商 Token 分布</h3>
        <p class="ledger-block-desc">所有调用均通过本机 Magpie 网关转发至公开模型路由，不暴露任何密钥或私人账号</p>
      </div>
      <div class="bar-legend">
        <span><span class="legend-dot" style="background:var(--accent)"></span>输入 Prompt Tokens</span>
        <span><span class="legend-dot" style="background:#D97706"></span>输出 Completion / Reasoning Tokens</span>
      </div>
      <div class="bar-chart-list">${providerBarsHtml}</div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">AI 斗地主复式赛 · 逐模型真实 Token 与延迟账单</h3>
        <p class="ledger-block-desc">按 21 局真实对局（12 局 Ep.01 基准 + 9 局 CoT v2 实采思维链）逐手 API 回执精确累加</p>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>模型</th>
              <th>网关与供应商</th>
              <th>场次 / 调用</th>
              <th>Prompt Tokens</th>
              <th>Completion Tokens</th>
              <th>总 Token（含分布条）</th>
              <th>平均延迟</th>
              <th>首试合法率</th>
              <th>原生 CoT 手数</th>
            </tr>
          </thead>
          <tbody>${ddzRowsHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="ledger-block">
      <div>
        <h3 class="ledger-block-title">AI 坦克大乱斗 · 10 模型 bot.js 生成供应商与延迟账单</h3>
        <p class="ledger-block-desc">坦克对局运行 60fps 纯本地确定性 JS 物理引擎（对局阶段 0 API 消耗）；下方为生成 bot.js 阶段的真实记录</p>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>模型</th>
              <th>网关与供应商</th>
              <th>真实路由 ID</th>
              <th>生成模式</th>
              <th>生成耗时</th>
              <th>代码体积</th>
              <th>单帧 CPU</th>
              <th>Token 采集状态</th>
            </tr>
          </thead>
          <tbody>${tankRowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

async function switchToLedger() {
  stopPlayback();
  state.activeView = 'ledger';
  dom.tabTank.classList.remove('is-active');
  dom.tabTank.setAttribute('aria-selected', 'false');
  dom.tabDdz.classList.remove('is-active');
  dom.tabDdz.setAttribute('aria-selected', 'false');
  dom.tabAudit.classList.remove('is-active');
  dom.tabAudit.setAttribute('aria-selected', 'false');
  dom.tabLedger.classList.add('is-active');
  dom.tabLedger.setAttribute('aria-selected', 'true');

  dom.matchPickerGroup.hidden = true;
  dom.arenaWorkspace.hidden = true;
  dom.standingsSection.hidden = true;
  dom.auditView.hidden = true;
  dom.ledgerView.hidden = false;

  if (!state.tokenLedger && state.catalog?.tokenLedgerUrl) {
    state.tokenLedger = await fetchJson(state.catalog.tokenLedgerUrl);
  }
  renderTokenLedger();
}

function getFilteredAuditCalls() {
  const calls = state.auditData?.ddzCalls || [];
  const f = state.auditFilters;
  return calls.filter((c) => {
    if (f.model !== 'all' && (c.model || c.modelId) !== f.model) return false;
    if (f.provider !== 'all' && (c.providerBucket || c.provider) !== f.provider) return false;
    if (f.onlyNative && !c.rawReasoning) return false;
    if (f.onlyBlunder && !(Number(c.oracleEval?.blunderDelta ?? 0) <= -0.15)) return false;
    return true;
  });
}

function renderAuditDdzList() {
  const filtered = getFilteredAuditCalls();
  const shown = filtered.slice(0, state.auditVisibleLimit);
  dom.auditCountNote.textContent = `显示 ${shown.length} / ${filtered.length} 条实机调用`;
  dom.auditMoreWrap.hidden = shown.length >= filtered.length;

  if (!shown.length) {
    dom.auditCallList.innerHTML = `<p class="empty-note">当前筛选条件下无匹配调用记录。</p>`;
    return;
  }

  dom.auditCallList.innerHTML = shown
    .map((c) => {
      const roleLabel = c.role === 'landlord' ? '地主' : c.role === 'farmer' ? '农民' : c.role || '';
      const actText =
        c.actionLabel ||
        (typeof c.action === 'object' && c.action !== null
          ? c.action.chineseLabel || c.action.label || c.action.type || '—'
          : c.action || '—');
      const delta = c.oracleEval?.blunderDelta;
      const deltaStr = Number.isFinite(delta) ? `${delta > 0 ? '+' : ''}${Math.round(delta * 100)}%` : '—';
      const deltaCls = Number.isFinite(delta) && delta <= -0.15 ? 'delta-neg' : '';
      const hasNative = Boolean(c.rawReasoning);
      const stepsHtml = (c.cotSteps || [])
        .map((s, i) => `<li class="cot-step-item"><span class="step-idx">${i + 1}</span><span>${escapeHtml(s)}</span></li>`)
        .join('');
      const wpFmt = formatDouZeroWp(c.oracleEval);
      const wpStr = wpFmt.text;
      const deltaBadge = Number.isFinite(delta) && delta <= -0.15 ? `⚠ 相对最优 ${Math.round(delta * 100)}%` : '';
      return `<details class="audit-call-item">
        <summary>
          <span class="audit-summary-main">
            <strong>${escapeHtml(c.displayName || c.model || c.modelId)}</strong>
            <span class="mode-tag">${escapeHtml(roleLabel)} · T${c.turn}</span>
            <span>出牌：<strong>${escapeHtml(actText)}</strong></span>
            ${hasNative ? '<span class="source-tag">原生 CoT</span>' : ''}
            ${deltaBadge ? `<span class="delta-neg">${escapeHtml(deltaBadge)}</span>` : ''}
          </span>
          <span class="audit-summary-meta">
            <span>${escapeHtml(c.matchId)}</span>
            <span>${c.latencyMs ? `${Math.round(c.latencyMs)}ms` : '—'}</span>
            <span>${fmtNum(c.totalTokens)} tok</span>
          </span>
        </summary>
        <div class="audit-call-body">
          <div class="metrics-grid">
            <div class="metric-cell"><span class="metric-label">路由 / 供应商</span><span class="metric-value">${escapeHtml(c.providerRoute || c.provider || '—')}</span></div>
            <div class="metric-cell"><span class="metric-label">DouZero 胜率变化</span><span class="metric-value ${deltaCls}">${escapeHtml(wpStr)}</span></div>
            <div class="metric-cell"><span class="metric-label">Token 消耗（入 / 出）</span><span class="metric-value">${fmtNum(c.promptTokens)} / ${fmtNum(c.completionTokens)}</span></div>
            <div class="metric-cell"><span class="metric-label">合法候选 / 首试合法</span><span class="metric-value">${c.legalActionCount ?? '—'} 步 · ${c.firstTryLegal ? '一次合法' : `重试(${c.attempts || 2})`}</span></div>
          </div>
          ${stepsHtml ? `<div><h4 class="block-heading"><span>结构化推理步骤 (cotSteps)</span></h4><ol class="cot-step-list">${stepsHtml}</ol></div>` : ''}
          ${c.speech ? `<blockquote class="speech-quote">“${escapeHtml(c.speech)}”</blockquote>` : ''}
          ${
            hasNative
              ? `<div><h4 class="block-heading"><span>完整原始思维链 (rawReasoning · ${c.rawReasoning.length} 字符)</span></h4><pre class="raw-cot-pre">${escapeHtml(c.rawReasoning)}</pre></div>`
              : `<p class="empty-note">该次 API 调用未返回独立 native reasoning_content 字段。</p>`
          }
        </div>
      </details>`;
    })
    .join('');
}

function renderAuditTankPanel() {
  const promptObj = state.auditData?.tankPrompt || {};
  const botsObj = state.auditData?.tankBotsAudit || {};
  const matchesObj = state.auditData?.tankMatchesAudit || {};
  const bots = botsObj.bots || [];

  // Support both flat `matches[]` and structured `modes: { ffa10Player, duel1v1Bo5, boss1v10, gauntletKoth10Models }`
  let matches = Array.isArray(matchesObj.matches) ? matchesObj.matches.slice() : [];
  if (!matches.length && matchesObj.modes) {
    const m = matchesObj.modes;
    if (m.ffa10Player?.seeds) {
      for (const s of m.ffa10Player.seeds) {
        matches.push({
          matchId: s.matchId,
          mode: '10机大乱斗 FFA',
          seed: s.seed,
          deterministicSha256:
            s.deterministicSha256 ||
            (s.matchId === m.ffa10Player.highlightMatchId ? m.ffa10Player.cotHighlightDeterministicSha256 : null),
          durationSec: s.durationSec,
        });
      }
    }
    if (m.duel1v1Bo5) {
      matches.push({
        matchId: m.duel1v1Bo5.matchId,
        mode: '双神 1v1 Bo5',
        seed: m.duel1v1Bo5.rounds?.[0]?.seed ?? null,
        deterministicSha256: m.duel1v1Bo5.deterministicSha256,
        durationSec: m.duel1v1Bo5.totalCombatSec,
      });
    }
    if (m.boss1v10) {
      matches.push({
        matchId: m.boss1v10.matchId,
        mode: '1打10宗师无双',
        seed: m.boss1v10.seed,
        deterministicSha256: m.boss1v10.deterministicSha256,
        durationSec: m.boss1v10.durationSec,
      });
    }
    if (m.gauntletKoth10Models) {
      matches.push({
        matchId: m.gauntletKoth10Models.matchId,
        mode: '10模型车轮擂台',
        seed: m.gauntletKoth10Models.bouts?.[0]?.seed ?? null,
        deterministicSha256: m.gauntletKoth10Models.deterministicSha256,
        durationSec: m.gauntletKoth10Models.totalCombatSec,
      });
    }
  }

  const matchRows = matches
    .map(
      (m) => `<tr>
        <td><strong>${escapeHtml(m.matchId)}</strong></td>
        <td><span class="mode-tag">${escapeHtml(m.mode || m.game || 'tank')}</span></td>
        <td>${m.seed ?? '—'}</td>
        <td><code>${escapeHtml(String(m.deterministicSha256 || '—').slice(0, 16))}</code></td>
        <td>${m.durationSec ? `${Number(m.durationSec).toFixed(1)}s` : '—'}</td>
      </tr>`
    )
    .join('');

  const botRows = bots
    .map(
      (b) => `<tr>
        <td><strong>${escapeHtml(b.fullName || b.id)}</strong></td>
        <td>${escapeHtml(b.upstreamProvider || '—')}</td>
        <td><code>${escapeHtml(b.route || '—')}</code></td>
        <td><span class="mode-tag${String(b.evalMode || '').startsWith('Z1') ? ' is-z1' : ''}">${escapeHtml(b.evalMode || 'Z0')}</span></td>
        <td>${fmtNum(b.codeBytes)} B / ${b.codeLines || '—'} 行</td>
        <td><code>${escapeHtml(String(b.codeSha256 || '').slice(0, 14))}</code></td>
      </tr>`
    )
    .join('');

  const sysPrompt = promptObj.systemPrompt || promptObj.system || '';
  const usrPrompt = promptObj.userPrompt || promptObj.user || '';

  dom.auditTankPanel.innerHTML = `
    <div class="ledger-block" style="border-top:0;padding-top:0">
      <div>
        <h3 class="ledger-block-title">坦克 bot.js 生成公开提示词（Prompt Hash: <code>${escapeHtml(String(promptObj.promptHash || '').slice(0, 16) || '—')}</code>）</h3>
        <p class="ledger-block-desc">10 个大模型均接收完全相同的系统与用户提示词，零偏置生成纯 JS 坦克控制代码</p>
      </div>
      ${
        sysPrompt || usrPrompt
          ? `<details class="raw-cot-details" open>
              <summary>System Prompt（${sysPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(sysPrompt)}</pre>
            </details>
            <details class="raw-cot-details">
              <summary>User Prompt（${usrPrompt.length} 字符）</summary>
              <pre class="prompt-pre">${escapeHtml(usrPrompt)}</pre>
            </details>`
          : `<p class="empty-note">${escapeHtml(promptObj.note || '完整提示词正在同步中。')}</p>`
      }
    </div>

    <div class="ledger-block">
      <h3 class="ledger-block-title">确定性对局种子与 SHA-256 哈希清单（FFA + Bo5 + 1v10 + KOTH）</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>对局 ID</th><th>模式</th><th>起始 Seed</th><th>确定性 SHA-256</th><th>实机时长</th></tr>
          </thead>
          <tbody>${matchRows}</tbody>
        </table>
      </div>
    </div>

    <div class="ledger-block">
      <h3 class="ledger-block-title">10 模型真实 bot.js 审计清单</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>模型</th><th>上游供应商</th><th>真实路由</th><th>生成模式</th><th>代码规模</th><th>SHA-256</th></tr>
          </thead>
          <tbody>${botRows}</tbody>
        </table>
      </div>
    </div>
  `;
}

async function switchToAudit() {
  stopPlayback();
  state.activeView = 'audit';
  dom.tabTank.classList.remove('is-active');
  dom.tabTank.setAttribute('aria-selected', 'false');
  dom.tabDdz.classList.remove('is-active');
  dom.tabDdz.setAttribute('aria-selected', 'false');
  dom.tabLedger.classList.remove('is-active');
  dom.tabLedger.setAttribute('aria-selected', 'false');
  dom.tabAudit.classList.add('is-active');
  dom.tabAudit.setAttribute('aria-selected', 'true');

  dom.matchPickerGroup.hidden = true;
  dom.arenaWorkspace.hidden = true;
  dom.standingsSection.hidden = true;
  dom.ledgerView.hidden = true;
  dom.auditView.hidden = false;

  if (!state.auditData && state.catalog?.audit) {
    const a = state.catalog.audit;
    const [ddzCalls, tankPrompt, tankBotsAudit, tankMatchesAudit] = await Promise.all([
      fetchJson(a.ddzCallsUrl),
      fetchJson(a.tankPromptUrl),
      fetchJson(a.tankBotsAuditUrl),
      fetchJson(a.tankMatchesAuditUrl),
    ]);
    state.auditData = { ddzCalls, tankPrompt, tankBotsAudit, tankMatchesAudit };

    const models = [...new Set(ddzCalls.map((c) => c.model || c.modelId).filter(Boolean))].sort();
    dom.auditFilterModel.innerHTML =
      `<option value="all">全部模型 (${models.length})</option>` +
      models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');

    const providers = [...new Set(ddzCalls.map((c) => c.providerBucket || c.provider).filter(Boolean))].sort();
    dom.auditFilterProvider.innerHTML =
      `<option value="all">全部供应商 (${providers.length})</option>` +
      providers.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');

    dom.auditTitle.textContent = `公开调用与推理日志（${ddzCalls.length} 条斗地主实录 + 10 份坦克源码审计）`;
  }

  renderAuditDdzList();
  renderAuditTankPanel();
}

function showArenaView() {
  state.activeView = 'arena';
  dom.tabLedger.classList.remove('is-active');
  dom.tabLedger.setAttribute('aria-selected', 'false');
  dom.tabAudit.classList.remove('is-active');
  dom.tabAudit.setAttribute('aria-selected', 'false');
  dom.matchPickerGroup.hidden = false;
  dom.arenaWorkspace.hidden = false;
  dom.standingsSection.hidden = false;
  dom.ledgerView.hidden = true;
  dom.auditView.hidden = true;
}

function setSkin(nextSkin) {
  state.skin = nextSkin === 'classic_battle_city' ? 'classic_battle_city' : 'clean_light';
  for (const btn of dom.skinButtons) {
    btn.classList.toggle('is-active', btn.dataset.skin === state.skin);
  }
  paintCurrentFrame();
}

/* ===========================
 * Match Loading & Playback
 * =========================== */
function stopPlayback() {
  state.playing = false;
  dom.btnPlay.textContent = '播放';
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
}

function startPlayback() {
  const edl = activeEdl();
  if (!edl || !state.replay) return;
  if (state.frameIdx >= (edl.totalFrames || 1) - 1) {
    state.frameIdx = 0;
  }
  state.playing = true;
  dom.btnPlay.textContent = '暂停';
  state.lastTs = performance.now();
  state.frameCarry = 0;

  const step = (ts) => {
    if (!state.playing) return;
    const curEdl = activeEdl();
    const fps = curEdl?.fps || 60;
    const dt = Math.min(0.1, (ts - state.lastTs) / 1000);
    state.lastTs = ts;
    state.frameCarry += dt * fps * state.speed;
    if (state.frameCarry >= 1) {
      const advance = Math.floor(state.frameCarry);
      state.frameCarry -= advance;
      const next = state.frameIdx + advance;
      if (next >= (curEdl?.totalFrames || 1) - 1) {
        state.frameIdx = Math.max(0, (curEdl?.totalFrames || 1) - 1);
        paintCurrentFrame();
        stopPlayback();
        return;
      }
      state.frameIdx = next;
      paintCurrentFrame();
    }
    state.rafId = requestAnimationFrame(step);
  };
  state.rafId = requestAnimationFrame(step);
}

function setRailTab(tab) {
  state.railTab = tab;
  const isPrim = tab === 'primary';
  dom.railTabPrimary.classList.toggle('is-active', isPrim);
  dom.railTabPrimary.setAttribute('aria-selected', String(isPrim));
  dom.railTabSecondary.classList.toggle('is-active', !isPrim);
  dom.railTabSecondary.setAttribute('aria-selected', String(!isPrim));
  dom.railPrimary.hidden = !isPrim;
  dom.railSecondary.hidden = isPrim;
}

function renderHighlightButtons() {
  const hls = state.matchMeta?.highlights || [];
  if (!hls.length) {
    dom.highlightsStrip.hidden = true;
    return;
  }
  dom.highlightsStrip.hidden = false;
  dom.highlightButtons.innerHTML = hls
    .map(
      (h, idx) => `<button type="button" class="hl-btn" data-hl-idx="${idx}" data-frame-idx="${h.frameIdx}" data-source-tick="${h.sourceTick ?? ''}" data-source-turn="${h.sourceTurnIndex ?? ''}">
        ${escapeHtml(h.label || h.shortLabel)}
      </button>`
    )
    .join('');
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return res.json();
}

async function loadMatch(game, matchId, initialFrame = null) {
  stopPlayback();
  showArenaView();
  const gameEntry = state.catalog?.games?.[game];
  if (!gameEntry) return;
  const matchMeta = gameEntry.matches.find((m) => m.id === matchId) || gameEntry.matches[0];
  if (!matchMeta) return;

  dom.stageLoading.textContent = `正在加载 ${matchMeta.title}…`;
  dom.stageLoading.hidden = false;

  state.game = game;
  state.matchMeta = matchMeta;
  state.selectedTankId = null;
  state.lastInspectorKey = '';
  state.lastRenderedTurnIdx = -999;

  // Sync top tabs & selector UI
  const isTank = game === 'tank-battle-royale';
  dom.tabTank.classList.toggle('is-active', isTank);
  dom.tabTank.setAttribute('aria-selected', String(isTank));
  dom.tabDdz.classList.toggle('is-active', !isTank);
  dom.tabDdz.setAttribute('aria-selected', String(!isTank));
  dom.btnOpenSource.hidden = !isTank;
  dom.skinControlGroup.hidden = !isTank;
  if (isTank) {
    state.skin = matchMeta.defaultSkin || 'clean_light';
    for (const btn of dom.skinButtons) {
      btn.classList.toggle('is-active', btn.dataset.skin === state.skin);
    }
  }

  // Update Rail Tab labels
  dom.railTabPrimary.textContent = isTank ? '实时决策链' : 'AI 实时思维链';
  dom.railTabSecondary.textContent = isTank ? `bot.js 源码 (${state.codeCards?.count || 10})` : '全程手顺日志';
  setRailTab('primary');

  // Populate match selector options for current game
  dom.matchSelect.innerHTML = gameEntry.matches
    .map(
      (m) => `<option value="${escapeHtml(m.id)}"${m.id === matchMeta.id ? ' selected' : ''}>
        ${escapeHtml(m.title)} — ${escapeHtml(m.subtitle)}
      </option>`
    )
    .join('');

  // Update Provenance Header
  dom.metaSeed.textContent = matchMeta.seed ? `Seed #${matchMeta.seed}` : '实机对局';
  dom.metaEngine.textContent = matchMeta.engineLabel || gameEntry.engineLabel;
  dom.metaSha.textContent = `SHA-256 ${String(matchMeta.replaySha256 || '').slice(0, 10)}`;
  dom.btnCopyHash.dataset.fullHash = matchMeta.replaySha256 || '';

  // Load replay + EDL (cached)
  let bundle = state.matchCache.get(matchMeta.id);
  if (!bundle) {
    const [replay, directorEdl] = await Promise.all([
      fetchJson(matchMeta.replayUrl),
      fetchJson(matchMeta.edlUrl),
    ]);
    bundle = { replay, directorEdl, rawEdl: buildRawRealtimeEdl(replay, matchMeta.renderer) };
    state.matchCache.set(matchMeta.id, bundle);
  }

  // Ensure leaderboard loaded
  if (!state.leaderboards.has(game) && gameEntry.leaderboardUrl) {
    const lb = await fetchJson(gameEntry.leaderboardUrl);
    state.leaderboards.set(game, lb);
  }

  // Ensure Tank code cards loaded
  if (isTank && !state.codeCards && gameEntry.codeCardsUrl) {
    const cc = await fetchJson(gameEntry.codeCardsUrl);
    state.codeCards = cc;
    state.codeCardsById.clear();
    for (const c of cc.cards || []) state.codeCardsById.set(c.id, c);
    dom.railTabSecondary.textContent = `bot.js 源码 (${state.codeCardsById.size})`;
  }

  state.replay = bundle.replay;
  state.directorEdl = bundle.directorEdl;
  state.rawEdl = bundle.rawEdl;

  // Preload logos + poker cards for Canvas renderer
  await assets.preloadLogos([
    ...(state.replay.boss ? [state.replay.boss] : []),
    ...(state.replay.swarm || []),
    ...(state.replay.roster || []),
    ...(state.replay.fighters || []),
    ...(state.replay.participants || []),
    ...(state.replay.meta?.mirrorStandings || []),
  ]);
  if (!isTank) {
    await assets.preloadAllPokerCards();
  }

  // Choose sensible initial landing frame
  const edl = activeEdl();
  const maxF = Math.max(0, (edl.totalFrames || 1) - 1);
  if (initialFrame !== null && Number.isFinite(initialFrame)) {
    state.frameIdx = clamp(Math.floor(initialFrame), 0, maxF);
  } else {
    const firstActionSeg = (edl.segments || []).find(
      (s) =>
        s.act === 'battle' ||
        s.act === 'boss_battle' ||
        s.act === 'round_battle' ||
        s.act === 'bout_battle' ||
        s.act === 'play' ||
        s.act === 'bid'
    );
    state.frameIdx = firstActionSeg ? clamp(firstActionSeg.startFrame + 30, 0, maxF) : 0;
  }

  renderHighlightButtons();
  if (isTank) {
    renderTankCodeDrawer(state.selectedCodeBotId || 'qwen4-35b');
  } else {
    state.ddzStandingsTab = state.replay?.meta?.mirrorStandings?.length ? 'mirror' : 'leaderboard';
    renderDdzTurnLog();
  }
  renderStandingsSection();

  sizeCanvasToStage();
  dom.stageLoading.hidden = true;
  paintCurrentFrame();

  // Sync URL query params cleanly without reloading
  const url = new URL(window.location.href);
  url.searchParams.set('game', game);
  url.searchParams.set('match', matchMeta.id);
  window.history.replaceState(null, '', url.toString());
}

function setViewMode(nextMode) {
  if (state.viewMode === nextMode) return;
  const oldEdl = activeEdl();
  state.viewMode = nextMode;
  const newEdl = activeEdl();
  state.frameIdx = mapPositionBetweenEdls(oldEdl, state.frameIdx, newEdl, state.game);
  dom.btnModeDirector.classList.toggle('is-active', nextMode === 'director');
  dom.btnModeRaw.classList.toggle('is-active', nextMode === 'raw');
  state.lastInspectorKey = '';
  paintCurrentFrame();
}

function openBotCode(botId) {
  if (state.game !== 'tank-battle-royale') return;
  state.selectedCodeBotId = botId;
  renderTankCodeDrawer(botId);
  setRailTab('secondary');
  if (window.innerWidth <= 1120) {
    dom.railSecondary.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/* ===========================
 * Event Bindings
 * =========================== */
function bindEvents() {
  // Game & Ledger switch tabs
  for (const tab of [dom.tabTank, dom.tabDdz]) {
    tab.addEventListener('click', () => {
      const targetGame = tab.dataset.game;
      if (state.activeView === 'arena' && targetGame === state.game) return;
      const featured = state.catalog?.games?.[targetGame]?.featuredMatchId;
      loadMatch(targetGame, featured).catch(handleError);
    });
  }

  dom.tabLedger.addEventListener('click', () => {
    switchToLedger().catch(handleError);
  });

  dom.tabAudit.addEventListener('click', () => {
    switchToAudit().catch(handleError);
  });

  for (const btn of dom.auditSubBtns) {
    btn.addEventListener('click', () => {
      state.auditSubTab = btn.dataset.auditSub;
      for (const b of dom.auditSubBtns) b.classList.toggle('is-active', b === btn);
      dom.auditDdzPanel.hidden = state.auditSubTab !== 'ddz';
      dom.auditTankPanel.hidden = state.auditSubTab !== 'tank';
    });
  }

  dom.auditFilterModel.addEventListener('change', () => {
    state.auditFilters.model = dom.auditFilterModel.value;
    state.auditVisibleLimit = 30;
    renderAuditDdzList();
  });

  dom.auditFilterProvider.addEventListener('change', () => {
    state.auditFilters.provider = dom.auditFilterProvider.value;
    state.auditVisibleLimit = 30;
    renderAuditDdzList();
  });

  dom.auditToggleNative.addEventListener('click', () => {
    state.auditFilters.onlyNative = !state.auditFilters.onlyNative;
    dom.auditToggleNative.classList.toggle('is-active', state.auditFilters.onlyNative);
    dom.auditToggleNative.setAttribute('aria-pressed', String(state.auditFilters.onlyNative));
    state.auditVisibleLimit = 30;
    renderAuditDdzList();
  });

  dom.auditToggleBlunder.addEventListener('click', () => {
    state.auditFilters.onlyBlunder = !state.auditFilters.onlyBlunder;
    dom.auditToggleBlunder.classList.toggle('is-active', state.auditFilters.onlyBlunder);
    dom.auditToggleBlunder.setAttribute('aria-pressed', String(state.auditFilters.onlyBlunder));
    state.auditVisibleLimit = 30;
    renderAuditDdzList();
  });

  dom.auditResetFilters.addEventListener('click', () => {
    state.auditFilters = { model: 'all', provider: 'all', onlyNative: false, onlyBlunder: false };
    dom.auditFilterModel.value = 'all';
    dom.auditFilterProvider.value = 'all';
    dom.auditToggleNative.classList.remove('is-active');
    dom.auditToggleNative.setAttribute('aria-pressed', 'false');
    dom.auditToggleBlunder.classList.remove('is-active');
    dom.auditToggleBlunder.setAttribute('aria-pressed', 'false');
    state.auditVisibleLimit = 30;
    renderAuditDdzList();
  });

  dom.btnAuditLoadMore.addEventListener('click', () => {
    state.auditVisibleLimit += 50;
    renderAuditDdzList();
  });

  for (const btn of dom.skinButtons) {
    btn.addEventListener('click', () => setSkin(btn.dataset.skin));
  }

  // Match selector dropdown
  dom.matchSelect.addEventListener('change', () => {
    if (dom.matchSelect.value) {
      loadMatch(state.game, dom.matchSelect.value).catch(handleError);
    }
  });

  // Top quick buttons
  dom.btnOpenSource.addEventListener('click', () => {
    openBotCode(state.selectedCodeBotId || state.selectedTankId || 'qwen4-35b');
  });

  dom.btnJumpStandings.addEventListener('click', () => {
    dom.standingsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Copy SHA-256 hash
  dom.btnCopyHash.addEventListener('click', () => {
    const h = dom.btnCopyHash.dataset.fullHash;
    if (h) copyText(h, '回放 SHA-256 校验码');
  });

  // Why does screen change color? Dialog
  dom.btnWhyColor.addEventListener('click', () => {
    if (typeof dom.dialogWhy.showModal === 'function') {
      dom.dialogWhy.showModal();
    } else {
      dom.dialogWhy.setAttribute('open', '');
    }
  });
  dom.btnCloseWhy.addEventListener('click', () => {
    if (typeof dom.dialogWhy.close === 'function') dom.dialogWhy.close();
    else dom.dialogWhy.removeAttribute('open');
  });
  dom.dialogWhy.addEventListener('click', (e) => {
    if (e.target === dom.dialogWhy && typeof dom.dialogWhy.close === 'function') {
      dom.dialogWhy.close();
    }
  });

  // Playback controls
  dom.btnPlay.addEventListener('click', () => {
    if (state.playing) stopPlayback();
    else startPlayback();
  });

  dom.scrubber.addEventListener('input', () => {
    stopPlayback();
    state.frameIdx = Number(dom.scrubber.value) || 0;
    paintCurrentFrame();
  });

  for (const btn of dom.speedButtons) {
    btn.addEventListener('click', () => {
      state.speed = Number(btn.dataset.speed) || 1;
      for (const b of dom.speedButtons) b.classList.toggle('is-active', b === btn);
    });
  }

  dom.btnModeDirector.addEventListener('click', () => setViewMode('director'));
  dom.btnModeRaw.addEventListener('click', () => setViewMode('raw'));

  // Highlight jumps
  dom.highlightButtons.addEventListener('click', (e) => {
    const btn = e.target.closest('.hl-btn');
    if (!btn) return;
    stopPlayback();
    const dirFrame = Number(btn.dataset.frameIdx) || 0;
    if (state.viewMode === 'director') {
      state.frameIdx = dirFrame;
    } else {
      state.frameIdx = mapPositionBetweenEdls(state.directorEdl, dirFrame, state.rawEdl, state.game);
    }
    state.lastInspectorKey = '';
    paintCurrentFrame();
  });

  // Right Rail Tabs
  dom.railTabPrimary.addEventListener('click', () => setRailTab('primary'));
  dom.railTabSecondary.addEventListener('click', () => setRailTab('secondary'));

  // Right Rail Delegated Actions (Tank chips, Code selector, Copy buttons, DDZ turn log)
  dom.railPrimary.addEventListener('click', (e) => {
    const pickTank = e.target.closest('[data-pick-tank]');
    if (pickTank) {
      state.selectedTankId = pickTank.dataset.pickTank;
      state.lastInspectorKey = '';
      paintCurrentFrame();
      return;
    }
    if (e.target.closest('#btn-unpin-tank')) {
      state.selectedTankId = null;
      state.lastInspectorKey = '';
      paintCurrentFrame();
      return;
    }
    const openCode = e.target.closest('[data-open-bot-code]');
    if (openCode) {
      openBotCode(openCode.dataset.openBotCode);
      return;
    }
    if (e.target.closest('#btn-copy-raw-cot')) {
      const txt = document.getElementById('raw-cot-text')?.textContent || '';
      if (txt) copyText(txt, 'AI 原始思维链');
    }
  });

  dom.railSecondary.addEventListener('click', (e) => {
    const selCode = e.target.closest('[data-select-code]');
    if (selCode) {
      renderTankCodeDrawer(selCode.dataset.selectCode);
      return;
    }
    if (e.target.closest('#btn-copy-bot-code')) {
      const card = state.codeCardsById.get(state.selectedCodeBotId);
      if (card?.sourceCode) copyText(card.sourceCode, `${card.displayName} bot.js 源码`);
      return;
    }
    const turnItem = e.target.closest('[data-turn-idx]');
    if (turnItem) {
      stopPlayback();
      const targetTurn = Number(turnItem.dataset.turnIdx);
      const edl = activeEdl();
      const seg =
        (edl?.segments || []).find((s) => s.sourceTurnIndex === targetTurn && (s.act === 'play' || s.act === 'bid')) ||
        (edl?.segments || []).find((s) => s.sourceTurnIndex === targetTurn);
      if (seg) {
        state.frameIdx = seg.startFrame + 2;
        state.lastInspectorKey = '';
        paintCurrentFrame();
        setRailTab('primary');
      }
    }
  });

  // Standings Tabs & Delegated Table Buttons
  for (const btn of dom.standingsTabBtns) {
    btn.addEventListener('click', () => {
      state.ddzStandingsTab = btn.dataset.standingsTab;
      renderStandingsSection();
    });
  }

  dom.standingsBody.addEventListener('click', (e) => {
    const codeBtn = e.target.closest('[data-open-bot-code]');
    if (codeBtn) {
      openBotCode(codeBtn.dataset.openBotCode);
      return;
    }
    const jumpMatch = e.target.closest('[data-jump-match]');
    if (jumpMatch) {
      loadMatch('doudizhu', jumpMatch.dataset.jumpMatch).catch(handleError);
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (dom.dialogWhy.open) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.playing) stopPlayback();
      else startPlayback();
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      stopPlayback();
      const maxF = Math.max(0, (activeEdl()?.totalFrames || 1) - 1);
      state.frameIdx = clamp(state.frameIdx + 15, 0, maxF);
      paintCurrentFrame();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      stopPlayback();
      state.frameIdx = Math.max(0, state.frameIdx - 15);
      paintCurrentFrame();
    }
  });

  // Mandatory synchronous canvas redraw on ResizeObserver (ui-web.md §4)
  const ro = new ResizeObserver(() => {
    sizeCanvasToStage();
    paintCurrentFrame();
  });
  ro.observe(dom.stageFrame);
}

function handleError(err) {
  console.error('[web-viewer]', err);
  dom.stageLoading.textContent = `加载失败：${err?.message || String(err)}`;
  dom.stageLoading.hidden = false;
}

async function init() {
  bindEvents();
  try {
    state.catalog = await fetchJson('./data/catalog.json');
    const params = new URLSearchParams(window.location.search);
    const reqGame = params.get('game');
    const game = reqGame === 'doudizhu' ? 'doudizhu' : 'tank-battle-royale';
    const reqMatch = params.get('match') || state.catalog?.games?.[game]?.featuredMatchId;
    const reqFrame = params.has('frame') ? Number(params.get('frame')) : null;
    await loadMatch(game, reqMatch, reqFrame);
  } catch (err) {
    handleError(err);
  }
}

// Expose read-only inspection API for automated Playwright QA
window.__spectatorApp = {
  getState: () => ({
    activeView: state.activeView,
    game: state.game,
    matchId: state.matchMeta?.id || null,
    renderer: state.matchMeta?.renderer || null,
    viewMode: state.viewMode,
    skin: state.skin,
    frameIdx: state.frameIdx,
    totalFrames: activeEdl()?.totalFrames || 0,
    speed: state.speed,
    playing: state.playing,
    railTab: state.railTab,
    selectedCodeBotId: state.selectedCodeBotId,
    catalogGames: state.catalog ? Object.keys(state.catalog.games) : [],
    tankMatchCount: state.catalog?.games?.['tank-battle-royale']?.matches?.length || 0,
    ddzMatchCount: state.catalog?.games?.doudizhu?.matches?.length || 0,
    tokenLedgerLoaded: Boolean(state.tokenLedger),
  }),
  seekFrame: (f) => {
    stopPlayback();
    const maxF = Math.max(0, (activeEdl()?.totalFrames || 1) - 1);
    state.frameIdx = clamp(Math.floor(Number(f) || 0), 0, maxF);
    state.lastInspectorKey = '';
    paintCurrentFrame();
    return state.frameIdx;
  },
  setSkin,
  switchToLedger,
  openBotCode,
  loadMatch,
};

init();
