#!/usr/bin/env node
/**
 * Deterministic Auto-Director for Bot Studio AI Game Arena.
 * Consumes canonical `botstudio.arena-replay/1` (tank-battle-royale | doudizhu)
 * and emits a frame-exact `botstudio.arena-edl/1` Edit Decision List (`edl.json`).
 */
import fs from 'node:fs';
import path from 'node:path';

export const EDL_SCHEMA = 'botstudio.arena-edl/1';
export const DEFAULT_FPS = 60;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function participantMap(replay) {
  const map = new Map();
  for (const p of replay.participants || []) {
    if (p.id !== undefined) map.set(String(p.id), p);
    if (p.seat !== undefined) map.set(`seat:${p.seat}`, p);
  }
  return map;
}

function displayNameOf(replay, idOrSeat) {
  const map = participantMap(replay);
  const p =
    map.get(String(idOrSeat)) ||
    map.get(`seat:${idOrSeat}`) ||
    (replay.participants || []).find((x) => x.botId === idOrSeat || x.modelId === idOrSeat);
  return p ? p.displayName || p.fullName || p.modelId || String(idOrSeat) : String(idOrSeat ?? 'AI');
}

function sortUniqueTicks(frames) {
  if (!Array.isArray(frames) || !frames.length) return [];
  return frames.slice().sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));
}

function pickBestTankSnipes(replay) {
  const rawHighlights = (replay.highlights || []).filter(
    (h) => h.kind === 'ricochet_snipe' || h.kind === 'sniper_replay'
  );
  if (rawHighlights.length) {
    return rawHighlights
      .slice()
      .sort((a, b) => (b.bounces ?? 0) - (a.bounces ?? 0))
      .slice(0, 2)
      .sort((a, b) => (a.peakTick ?? a.startTick ?? 0) - (b.peakTick ?? b.startTick ?? 0));
  }
  const killEvents = (replay.events || [])
    .filter((e) => e.type === 'kill' && Number(e.bounces || 0) >= 2 && !e.selfKill)
    .sort((a, b) => (b.bounces || 0) - (a.bounces || 0));

  const chosen = [];
  for (const ev of killEvents) {
    if (chosen.length >= 2) break;
    const peakTick = ev.tick ?? 0;
    if (chosen.some((c) => Math.abs(c.peakTick - peakTick) < 420)) continue;
    const killerName = displayNameOf(replay, ev.killerId);
    chosen.push({
      id: `hl_snipe_${chosen.length + 1}`,
      kind: 'ricochet_snipe',
      focusEntityId: ev.bulletId || null,
      actorId: ev.killerId,
      victimId: ev.victimId,
      bounces: ev.bounces || 2,
      startTick: Math.max(0, peakTick - 120),
      peakTick,
      endTick: peakTick + 18,
      playbackSpeed: 0.38,
      badgeText: `几何狙击视角 · ${killerName} · ${ev.bounces} 次折射追踪`,
    });
  }
  return chosen.sort((a, b) => a.peakTick - b.peakTick);
}

function pickBestTankXrays(replay, frames) {
  const existing = (replay.highlights || []).filter(
    (h) => h.kind === 'xray_transparent_world' || h.kind === 'xray'
  );
  if (existing.length) {
    return existing.slice(0, 2).sort((a, b) => (a.triggerTick ?? 0) - (b.triggerTick ?? 0));
  }
  if (!frames.length) return [];
  // Fallback auto-detection: find highest bullet density frame with <= 3 alive tanks
  let best = null;
  let bestScore = -1;
  for (const fr of frames) {
    const alive = (fr.tanks || []).filter((t) => t.alive);
    const bCount = (fr.bullets || []).length;
    if (alive.length >= 1 && alive.length <= 3 && bCount >= 10) {
      const score = bCount + (alive.length === 2 ? 12 : 0) + (fr.rampage ? 8 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { fr, actor: alive[0] };
      }
    }
  }
  if (!best) return [];
  const triggerTick = best.fr.tick ?? 0;
  const lastTick = frames[frames.length - 1].tick ?? triggerTick;
  const endTick = Math.min(lastTick, triggerTick + 54);
  return [
    {
      id: 'hl_xray_auto_1',
      kind: 'xray_transparent_world',
      actorId: best.actor.id,
      triggerTick,
      endTick,
      telemetrySource: 'engine_fallback',
      acts: [
        { act: 1, name: '扫描', holdSec: 1.5, tick: triggerTick, activeBulletCount: (best.fr.bullets || []).length, horizonSec: 0.8 },
        { act: 2, name: '推演', holdSec: 2.5, tick: Math.min(endTick, triggerTick + 10) },
        { act: 3, name: '慢动作兑现', speed: 0.3, fromTick: Math.min(endTick, triggerTick + 12), toTick: endTick, caption: '慢动作实景兑现 · 极限擦弹脱险', minClearancePx: 3.2 },
      ],
    },
  ];
}

function buildBgmCuesFromSegments(segments, fps) {
  if (!Array.isArray(segments) || !segments.length) return [];
  const raw = [];
  for (const s of segments) {
    const mood = s.audio?.mood || 'hype_esports';
    const startSec = round3((s.startFrame || 0) / fps);
    const endSec = round3((s.endFrame || 0) / fps);
    if (raw.length && raw[raw.length - 1].mood === mood) {
      raw[raw.length - 1].endSec = endSec;
    } else {
      raw.push({ startSec, endSec, mood, crossfadeSec: 0.45 });
    }
  }
  return raw;
}

function buildTankEdl(replay, options = {}) {
  const fps = Number(options.fps || DEFAULT_FPS);
  const isV3 = options.edition === 'v3';
  const srcTickRate = Number(replay.meta?.tickRate || 60);
  const frames = sortUniqueTicks(replay.frames || []);
  const firstTick = frames.length ? frames[0].tick ?? 0 : 0;
  const lastTick = frames.length ? frames[frames.length - 1].tick ?? 0 : 0;
  const events = (replay.events || []).slice().sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));

  const snipes = pickBestTankSnipes(replay);
  const xrays = pickBestTankXrays(replay, frames);

  // Detect 1v1 rampage start tick
  let rampageTick = null;
  for (const ev of events) {
    if (ev.type === 'rampage_start' || ev.type === 'rampage') {
      rampageTick = ev.tick;
      break;
    }
  }
  if (rampageTick === null) {
    const rFrame = frames.find((f) => f.rampage || (f.tanks || []).filter((t) => t.alive).length === 2);
    if (rFrame && rFrame.tick > firstTick + 60) rampageTick = rFrame.tick;
  }

  const segments = [];
  const sfxCues = [];
  let cursor = 0;

  function addSegment(spec) {
    const durFrames = Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(2, '0')}`,
      act: spec.act,
      theme: spec.theme || 'light',
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: spec.speed ?? 1.0,
      sourceStartTick: spec.sourceStartTick ?? firstTick,
      sourceEndTick: spec.sourceEndTick ?? spec.sourceStartTick ?? firstTick,
      camera: spec.camera || { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: spec.highlightRef || null,
      subAct: spec.subAct ?? 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    };
    if (spec.verdict) seg.verdict = spec.verdict;
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.8, pitchStep = 0) {
    sfxCues.push({
      frame: Math.max(0, Math.round(frame)),
      timeSec: round3(Math.max(0, frame) / fps),
      kind,
      intensity: round3(intensity),
      pitchStep,
    });
  }

  // Helper to emit real-time or lightly compressed battle chunk between two source ticks
  function emitBattleRange(fromTick, toTick, isRampage) {
    if (toTick <= fromTick) return;
    const spanSec = (toTick - fromTick) / srcTickRate;
    // Compress only long quiet pre-rampage stretches
    const chunkEvents = events.filter((e) => e.tick >= fromTick && e.tick <= toTick);
    const hasAction = chunkEvents.some((e) => e.type === 'kill' || e.type === 'wall_collapse');
    const speed = !isRampage && !hasAction && spanSec > 4.0 ? 1.45 : 1.0;
    const durSec = Math.max(0.25, spanSec / speed);
    const seg = addSegment({
      act: isRampage ? 'rampage_1v1' : 'battle',
      theme: isRampage ? 'crimson_rampage' : 'light',
      durationSec: durSec,
      speed,
      sourceStartTick: fromTick,
      sourceEndTick: toTick,
      camera: { mode: 'full', zoom: 1.0, focusId: null },
      banner: isRampage
        ? { badge: '决战狂暴 · 无限连发 · 自动崩墙', caption: '', verdict: '' }
        : null,
      audio: { bgmFilter: isRampage ? 'drop' : 'normal', duckDb: 0 },
    });

    // Map source events in [fromTick, toTick] to exact timeline SFX cues
    for (const ev of chunkEvents) {
      const frac = clamp((ev.tick - fromTick) / Math.max(1, toTick - fromTick), 0, 1);
      const evFrame = seg.startFrame + Math.round(frac * (seg.endFrame - seg.startFrame));
      if (ev.type === 'kill') {
        addSfx(evFrame, 'kill', 0.95, Math.min(6, ev.bounces || 0));
      } else if (ev.type === 'wall_collapse') {
        addSfx(evFrame, 'wall_collapse', 0.72, 0);
      } else if (ev.type === 'pickup') {
        addSfx(evFrame, 'pickup', 0.65, 0);
      }
    }
  }

  // Act 0: Punchy 1.8s Golden Hook (flash-forward to best X-Ray or best snipe)
  const bestSnipe = snipes[0] || null;
  const bestXray = xrays[0] || null;
  const hookPeakTick = bestXray
    ? bestXray.acts?.[1]?.tick ?? bestXray.triggerTick
    : bestSnipe
      ? bestSnipe.peakTick
      : Math.min(lastTick, firstTick + 120);
  const participantCount = (replay.participants || []).length || 10;
  const maxBounce = Math.max(
    0,
    ...events.filter((e) => e.type === 'kill').map((e) => Number(e.bounces || 0)),
    ...snipes.map((s) => Number(s.bounces || 0))
  );
  const hookTitle = isV3 ? '10大模型坦克大乱斗：谁写出了最狠反弹外挂？' : `${participantCount}大AI坦克大乱斗`;
  const hookSub = isV3
    ? '实机60fps代码对决 · 同一局全追踪'
    : maxBounce >= 2
      ? `${maxBounce}次折射盲杀 · 1v1弹幕通透世界`
      : '1v1决战崩墙 · 弹幕通透世界';

  addSegment({
    act: isV3 ? 'intro_title' : 'hook',
    theme: bestXray ? 'dark_gold' : 'dark_cyan',
    durationSec: isV3 ? 2.4 : 1.8,
    speed: 0.15,
    sourceStartTick: Math.max(firstTick, hookPeakTick - 6),
    sourceEndTick: Math.min(lastTick, hookPeakTick + 4),
    camera: {
      mode: bestXray ? 'zoom_actor' : 'track_bullet',
      zoom: 1.75,
      focusId: bestXray ? bestXray.actorId : bestSnipe?.focusEntityId || null,
    },
    banner: isV3
      ? {
          eyebrow: 'BOT STUDIO · AI 竞技场 EP.01',
          headlineTop: '10大模型坦克大乱斗：',
          headlineAccent: '谁写出了最狠反弹外挂？',
          badge: hookTitle,
          caption: hookSub,
          verdict: '',
        }
      : { badge: hookTitle, caption: hookSub, verdict: '' },
    highlightRef: bestXray?.id || bestSnipe?.id || null,
    subAct: 2,
    audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(4, 'xray_enter', 0.85, 0);

  // Build ordered timeline milestones (snipe interrupts, 1v1 splash, xray 3-act interrupts)
  const interrupts = [];
  for (const s of snipes) {
    interrupts.push({ kind: 'snipe', triggerTick: Math.min(lastTick, (s.peakTick ?? 0) + 12), data: s });
  }
  if (rampageTick !== null) {
    interrupts.push({ kind: 'rampage_splash', triggerTick: rampageTick, data: { tick: rampageTick } });
  }
  for (const x of xrays) {
    interrupts.push({ kind: 'xray', triggerTick: x.triggerTick ?? 0, data: x });
  }
  interrupts.sort((a, b) => a.triggerTick - b.triggerTick);

  let simTick = firstTick;
  let inRampage = false;
  let coverFrameIndex = null;

  for (const item of interrupts) {
    const tTick = clamp(item.triggerTick, simTick, lastTick);
    if (tTick > simTick) {
      emitBattleRange(simTick, tTick, inRampage);
      simTick = tTick;
    }

    if (item.kind === 'snipe') {
      const s = item.data;
      const startT = clamp(s.startTick ?? Math.max(firstTick, (s.peakTick ?? tTick) - 110), firstTick, lastTick);
      const peakT = clamp(s.peakTick ?? tTick, startT + 1, lastTick);
      const spd = clamp(Number(s.playbackSpeed || 0.38), 0.25, 0.55);
      const replayDur = clamp(((peakT - startT) / srcTickRate) / spd, 2.8, 5.2);
      const snipeSeg = addSegment({
        act: 'sniper_replay',
        theme: 'dark_cyan',
        durationSec: replayDur,
        speed: spd,
        sourceStartTick: startT,
        sourceEndTick: peakT,
        camera: { mode: 'track_bullet', zoom: 2.15, focusId: s.focusEntityId || null },
        banner: {
          badge: s.badgeText || `几何狙击视角 · ${displayNameOf(replay, s.actorId)} · ${s.bounces || 2} 次折射追踪`,
          caption: '',
          verdict: '',
        },
        highlightRef: s.id,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -3 },
      });

      // Emit ascending bounce SFX along sniper segment
      const bounces = Math.max(1, Number(s.bounces || 2));
      for (let b = 1; b <= bounces; b++) {
        const bf = snipeSeg.startFrame + Math.round((b / (bounces + 0.6)) * (snipeSeg.endFrame - snipeSeg.startFrame));
        addSfx(bf, 'bounce', 0.82, b);
      }
      // Hitstop frame on lethal impact
      const impactSeg = addSegment({
        act: 'sniper_replay',
        theme: 'dark_cyan',
        durationSec: 0.35,
        speed: 0.0,
        sourceStartTick: peakT,
        sourceEndTick: peakT,
        camera: { mode: 'track_bullet', zoom: 2.35, focusId: s.focusEntityId || null },
        banner: {
          badge: s.badgeText || `几何狙击视角 · ${displayNameOf(replay, s.actorId)} · ${bounces} 次折射追踪`,
          caption: `${displayNameOf(replay, s.actorId)} 折射狙杀 ${displayNameOf(replay, s.victimId || '')}`.trim(),
          verdict: `${bounces} 次反弹命中`,
        },
        highlightRef: s.id,
        audio: { bgmFilter: 'normal', duckDb: 0 },
      });
      addSfx(impactSeg.startFrame, 'explosion', 1.0, bounces);
      if (coverFrameIndex === null) coverFrameIndex = impactSeg.startFrame;
    } else if (item.kind === 'rampage_splash') {
      inRampage = true;
      const aliveAtSplash = (() => {
        const fr = frames.find((f) => (f.tick ?? 0) >= tTick) || frames[frames.length - 1];
        return (fr?.tanks || []).filter((t) => t.alive).map((t) => t.id);
      })();
      const vsText =
        aliveAtSplash.length >= 2
          ? `${displayNameOf(replay, aliveAtSplash[0])}  VS  ${displayNameOf(replay, aliveAtSplash[1])}`
          : '双雄最终决战';
      const splashSeg = addSegment({
        act: 'rampage_splash',
        theme: 'crimson_rampage',
        durationSec: 1.1,
        speed: 0.0,
        sourceStartTick: tTick,
        sourceEndTick: tTick,
        camera: { mode: 'full', zoom: 1.06, focusId: null },
        banner: {
          badge: '1v1 决战时刻',
          caption: vsText,
          verdict: '无限连发 · 自动崩墙启动',
        },
        audio: { bgmFilter: 'drop', duckDb: 0 },
      });
      addSfx(splashSeg.startFrame, 'rampage_alarm', 0.95, 0);
    } else if (item.kind === 'xray') {
      const x = item.data;
      const act1 = (x.acts || []).find((a) => a.act === 1) || { holdSec: 1.5, tick: x.triggerTick ?? tTick };
      const act2 = (x.acts || []).find((a) => a.act === 2) || { holdSec: 2.5, tick: Math.min(lastTick, (x.triggerTick ?? tTick) + 12) };
      const act3 = (x.acts || []).find((a) => a.act === 3) || {
        speed: 0.3,
        fromTick: act2.tick,
        toTick: x.endTick ?? Math.min(lastTick, act2.tick + 40),
        caption: '慢动作实景兑现 · 极限擦弹脱险',
      };
      const actorName = displayNameOf(replay, x.actorId);
      const t1 = clamp(act1.tick ?? tTick, firstTick, lastTick);
      const t2 = clamp(act2.tick ?? t1, firstTick, lastTick);
      const t3From = clamp(act3.fromTick ?? t2, firstTick, lastTick);
      const t3To = clamp(act3.toTick ?? x.endTick ?? Math.min(lastTick, t3From + 36), t3From, lastTick);

      // Act 1: Scan freeze
      const scanSeg = addSegment({
        act: 'xray_scan',
        theme: 'dark_gold',
        durationSec: clamp(Number(act1.holdSec || 1.5), 1.0, 2.2),
        speed: 0.0,
        sourceStartTick: t1,
        sourceEndTick: t1,
        camera: { mode: 'zoom_actor', zoom: 2.05, focusId: x.actorId },
        banner: {
          badge: `AI 视角 · ${actorName.toUpperCase()}`,
          caption: '第 1 幕 · 扫描来袭弹道与墙面反弹',
          verdict: '第 1 幕 · 扫描',
        },
        highlightRef: x.id,
        subAct: 1,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -6 },
      });
      addSfx(scanSeg.startFrame, 'xray_enter', 0.9, 0);

      const candCount = (act2.candidates || []).length || act2.totalCandidates || 8;
      const fatalCount = act2.fatalCount ?? (act2.candidates || []).filter((c) => c.lethal).length;
      const sweepCaption =
        act2.caption ||
        (fatalCount > 0
          ? `第 2 幕 · 逐条推演逃生路线 (${fatalCount}/${candCount} 条致命)`
          : `第 2 幕 · 逐条推演 ${candCount} 条逃生路线`);
      // Act 2: Candidate escape path sweep
      const sweepSeg = addSegment({
        act: 'xray_sweep',
        theme: 'dark_gold',
        durationSec: clamp(Number(act2.holdSec || 2.5), 1.8, 3.4),
        speed: 0.0,
        sourceStartTick: t2,
        sourceEndTick: t2,
        camera: { mode: 'zoom_actor', zoom: 2.15, focusId: x.actorId },
        banner: {
          badge: `AI 视角 · ${actorName.toUpperCase()}`,
          caption: sweepCaption,
          verdict: '第 2 幕 · 推演',
        },
        highlightRef: x.id,
        subAct: 2,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -6 },
      });
      // Cover frame on the richest X-Ray sweep moment (80% through Act 2)
      coverFrameIndex = sweepSeg.startFrame + Math.round((sweepSeg.endFrame - sweepSeg.startFrame) * 0.82);
      addSfx(sweepSeg.endFrame - 12, 'xray_lock', 0.85, 0);

      // Act 3: 0.3x Slow-mo real execution with lit virtual gamepad
      const spd3 = clamp(Number(act3.speed || 0.3), 0.2, 0.45);
      const execDur = clamp(((t3To - t3From) / srcTickRate) / spd3, 1.8, 3.8);
      addSegment({
        act: 'xray_execute',
        theme: 'dark_gold',
        durationSec: execDur,
        speed: spd3,
        sourceStartTick: t3From,
        sourceEndTick: t3To,
        camera: { mode: 'zoom_actor', zoom: 2.1, focusId: x.actorId },
        banner: {
          badge: `AI 视角 · ${actorName.toUpperCase()}`,
          caption: act3.caption || '慢动作实景兑现 · 极限擦弹脱险',
          verdict: `慢动作 ${spd3.toFixed(1)}x`,
        },
        highlightRef: x.id,
        subAct: 3,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -4 },
      });

      simTick = Math.max(simTick, t3To);
    }
  }

  // Remaining battle through match finish
  if (simTick < lastTick) {
    emitBattleRange(simTick, lastTick, inRampage);
  }

  // Act 5: Winner Freeze + Compact Leaderboard
  const winnerId = replay.summary?.winnerId;
  const winnerName = winnerId ? displayNameOf(replay, winnerId) : '冠军';
  const matchSec = Number(replay.meta?.durationSec || (lastTick - firstTick) / srcTickRate).toFixed(1);
  const winSeg = addSegment({
    act: 'winner',
    theme: 'light',
    durationSec: 2.4,
    speed: 0.0,
    sourceStartTick: lastTick,
    sourceEndTick: lastTick,
    camera: { mode: 'full', zoom: 1.0, focusId: winnerId || null },
    banner: {
      badge: `本局冠军：${winnerName} · 用时 ${matchSec} 秒`,
      caption: '',
      verdict: 'VICTORY',
    },
    audio: { bgmFilter: 'normal', duckDb: 0 },
  });
  addSfx(winSeg.startFrame, 'win_fanfare', 0.9, 0);

  addSegment({
    act: 'leaderboard',
    theme: 'dark_gold',
    durationSec: isV3 ? 2.4 : 2.8,
    speed: 0.0,
    sourceStartTick: lastTick,
    sourceEndTick: lastTick,
    camera: { mode: 'full', zoom: 1.0, focusId: null },
    banner: {
      badge: '本场战绩与总积分榜',
      caption: '下一局谁能掀翻榜首？',
      verdict: '',
    },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });

  if (isV3) {
    const winPlacement = (replay.summary?.placements || []).find((p) => p.id === winnerId) || {};
    const runnerPlacement = (replay.summary?.placements || []).find((p) => p.rank === 2) || {};
    const runnerName = runnerPlacement.id ? displayNameOf(replay, runnerPlacement.id) : 'GPT-6.3';
    const survSec = Number(winPlacement.survivalSec || matchSec || 24.5).toFixed(1);
    const outSeg = addSegment({
      act: 'outro_verdict',
      theme: 'dark_gold',
      durationSec: 6.8,
      speed: 0.0,
      sourceStartTick: lastTick,
      sourceEndTick: lastTick,
      camera: { mode: 'full', zoom: 1.0, focusId: null },
      banner: { badge: '终局战报 · 本局冠军与 5 图总榜擂主', caption: '', verdict: '' },
      verdict: {
        title: '本局冠军与 5 图总榜擂主',
        subtitle: '10 大模型真实 bot.js 实机盲测 · 同一局全追踪结论',
        matchWinner: {
          badge: '🏆 本局吃鸡冠军',
          name: winnerName === 'Opus 5.5' ? 'Claude Opus 5.5' : winnerName,
          logoKey: 'claude',
          colorHex: '#D97706',
          headline: `${survSec} 秒决战反杀 ${runnerName}`,
          chips: [`本局 ${winPlacement.kills ?? 2} 杀 · 1 折射`, '5 局拿下 3/5 局吃鸡'],
        },
        seriesLeader: {
          badge: '👑 5 图总榜暂居擂主',
          name: 'GPT-6.3 Astra',
          logoKey: 'codex',
          colorHex: '#38BDF8',
          headline: 'Elo 1730 · 曾打出 8 次反弹神枪',
          chips: ['100% 前三', '单帧仅 0.33ms'],
        },
        insight: 'GPT-6.3 胜在单帧仅 0.33ms 极速避弹+折射，Opus 5.5 靠高攻击性拿下 3/5 局吃鸡',
        footer: '10 份实机 bot.js 源码与逐帧回放已全部公开 · 零脚本摆拍',
      },
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    });
    addSfx(outSeg.startFrame + 4, 'chime_success_bright', 0.72, 0);
  }

  if (coverFrameIndex === null) {
    coverFrameIndex = Math.floor(cursor * 0.55);
  }

  return {
    schema: EDL_SCHEMA,
    edition: isV3 ? 'v3' : 'v2',
    game: 'tank-battle-royale',
    matchId: replay.meta?.matchId || 'tank_match',
    fps,
    totalFrames: cursor,
    durationSec: round3(cursor / fps),
    coverFrameIndex: clamp(coverFrameIndex, 0, Math.max(0, cursor - 1)),
    title: hookTitle,
    subtitle: hookSub,
    audioMode: 'mode_a_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

function pickBestDdzMindReads(replay) {
  const existing = (replay.highlights || []).filter(
    (h) => h.kind === 'tactical_xray' || h.kind === 'mindread'
  );
  if (existing.length) {
    const prio = { endgame_mate: 3, bomb_decision: 2, blunder_audit: 1 };
    return existing
      .slice()
      .sort((a, b) => (prio[b.subKind] || 0) - (prio[a.subKind] || 0) || (b.turn ?? 0) - (a.turn ?? 0))
      .slice(0, 3)
      .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0));
  }
  const turns = replay.turns || [];
  const scored = [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.phase !== 'play') continue;
    const cands = t.telemetry?.candidates || [];
    const wpBefore = t.oracleEval?.landlordWinProbBefore ?? 0.5;
    const wpAfter = t.oracleEval?.landlordWinProbAfter ?? 0.5;
    const swing = Math.abs(wpAfter - wpBefore);
    const isBomb = t.action?.pattern === 'bomb' || t.action?.pattern === 'rocket';
    const hasMate = t.oracleEval?.forcedMatePlies != null;
    const candSpread =
      cands.length >= 2
        ? Math.max(...cands.map((c) => c.estWinProb ?? 0.5)) - Math.min(...cands.map((c) => c.estWinProb ?? 0.5))
        : 0;
    const score = (isBomb ? 0.35 : 0) + swing * 1.4 + candSpread * 0.9 + (hasMate ? 0.3 : 0);
    if (cands.length >= 2 && score >= 0.32) {
      scored.push({ turn: t.turn ?? i + 1, idx: i, t, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const s of scored) {
    if (picked.length >= 2) break;
    if (picked.some((p) => Math.abs(p.idx - s.idx) < 4)) continue;
    const actor = displayNameOf(replay, s.t.seat);
    const subKind =
      s.t.action?.pattern === 'bomb' || s.t.action?.pattern === 'rocket'
        ? '生死炸弹博弈'
        : s.t.oracleEval?.forcedMatePlies != null
          ? '残局明牌必胜线'
          : s.t.role === 'farmer'
            ? '农民顶牌配合'
            : '关键控场抉择';
    const delta = Math.round(((s.t.oracleEval?.landlordWinProbAfter ?? 0.5) - (s.t.oracleEval?.landlordWinProbBefore ?? 0.5)) * 100);
    const signedForActor = s.t.role === 'landlord' ? delta : -delta;
    const verdict =
      (s.t.oracleEval?.blunderDelta ?? 0) <= -0.2
        ? `致命恶手 (${Math.round((s.t.oracleEval?.blunderDelta ?? 0) * 100)}%)`
        : signedForActor >= 15
          ? `神之一手 (+${signedForActor}%)`
          : '精准最优解';
    picked.push({
      id: `hl_ddz_auto_${picked.length + 1}`,
      kind: 'tactical_xray',
      subKind,
      turn: s.turn,
      turnIndex: s.idx,
      actorSeat: s.t.seat,
      badgeText: `AI 读心视角 · ${actor} · ${subKind}`,
      verdictBadge: verdict,
      actDurationsSec: [0.95, 2.35, 1.15],
    });
  }
  return picked.sort((a, b) => a.turn - b.turn);
}

function buildDdzEdl(replay, options = {}) {
  const fps = Number(options.fps || DEFAULT_FPS);
  const isV3 = options.edition === 'v3';
  const turns = replay.turns || [];
  const mindReads = pickBestDdzMindReads(replay);
  const mindReadByTurn = new Map();
  for (const mr of mindReads) {
    mindReadByTurn.set(mr.turn, mr);
  }

  const segments = [];
  const sfxCues = [];
  const commentaryCues = [];
  let cursor = 0;
  let coverFrameIndex = null;

  function addSegment(spec) {
    const durFrames = Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(2, '0')}`,
      act: spec.act,
      theme: spec.theme || 'light',
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: spec.speed ?? 1.0,
      sourceStartTick: spec.sourceTurnIndex ?? 0,
      sourceEndTick: spec.sourceTurnIndex ?? 0,
      sourceTurnIndex: spec.sourceTurnIndex ?? -1,
      camera: spec.camera || { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: spec.highlightRef || null,
      subAct: spec.subAct ?? 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'joyful_card_table' },
    };
    if (spec.verdict) seg.verdict = spec.verdict;
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.8, pitchStep = 0) {
    sfxCues.push({
      frame: Math.max(0, Math.round(frame)),
      timeSec: round3(Math.max(0, frame) / fps),
      kind,
      intensity: round3(intensity),
      pitchStep,
    });
  }

  // Strictly enforce natural 1.0x Doubao 3.0 TTS pacing (02-vivi ~3.5 units/sec), >= 0.45s inter-cue gap, and end-of-video margin
  function spokenUnits(str) {
    let s = String(str);
    let units = 0;
    const tokenWeights = [
      [/GPT-?6\.3/gi, 5.5],
      [/Gemini\s*4/gi, 4.0],
      [/35B/gi, 3.0],
      [/K/g, 1.0],
    ];
    for (const [rx, w] of tokenWeights) {
      const m = s.match(rx);
      if (m) {
        units += m.length * w;
        s = s.replace(rx, '');
      }
    }
    for (const ch of s) {
      if (/[\u4e00-\u9fff]/.test(ch)) units += 1.0;
      else if (/[A-Za-z0-9]/.test(ch)) units += 0.6;
      else if (/[，,、]/.test(ch)) units += 0.35;
      else if (/[。！？!?]/.test(ch)) units += 0.25;
    }
    return Math.ceil(units);
  }

  const pace = isV3 ? 3.5 : 3.6;
  const minGap = isV3 ? 0.45 : 0.4;

  function addVo(startFrame, maxSec, text, priority = 'body') {
    const startSec = startFrame / fps;
    const cleanText = String(text).trim();
    const charUnits = spokenUnits(cleanText);
    const estDurSec = round3(Math.ceil((charUnits / pace + 0.25) * 10) / 10);
    const maxChars = Math.max(6, Math.floor((maxSec - 0.25) * pace));
    if (estDurSec > maxSec) {
      return; // Refuse to emit any cue that would force atempo > 1.0x!
    }
    const prev = commentaryCues[commentaryCues.length - 1];
    if (prev && startSec < prev.startSec + prev.estDurSec + minGap) {
      return; // Enforce clean breathing gap!
    }
    commentaryCues.push({
      id: `vo_${String(commentaryCues.length + 1).padStart(2, '0')}`,
      startFrame,
      endFrame: startFrame + Math.round(maxSec * fps),
      startSec: round3(startSec),
      maxSec: round3(maxSec),
      estDurSec,
      maxChars,
      text: cleanText,
      priority,
    });
  }

  const landlordSeat = replay.settlement?.landlordSeat ?? 0;
  const landlordName = displayNameOf(replay, landlordSeat);
  const bombsTotal = Number(replay.settlement?.bombCount || 0) + Number(replay.settlement?.rocketCount || 0);
  const mirrorEntries = replay.meta?.mirrorStandings || [];

  const hasQwen35 = (replay.participants || []).some((p) => /35b/i.test(String(p.modelId || p.displayName || p.id || '')));
  const hasCot = (replay.turns || []).some((t) => Boolean(t.cot?.rawReasoning || t.cot?.steps?.length || t.rawReasoning || t.cotSteps?.length || t.telemetry?.cotSteps?.length));
  const title = isV3
    ? '同一副王炸级手牌！千问35B硬刚5大旗舰，谁把必胜牌打崩了？'
    : mirrorEntries.length > 0
      ? hasQwen35
        ? '同一副地主牌，千问35B硬刚众旗舰！'
        : '同一副地主牌，谁能打赢？'
      : `AI斗地主巅峰局：${bombsTotal >= 2 ? '连环炸弹大翻盘！' : '残局精准算牌！'}`;
  const subtitle = isV3
    ? '同牌复式实测 · 实时思维链全公开'
    : replay.settlement?.isSpring
      ? '直接打出春天！'
      : replay.settlement?.isAntiSpring
        ? '极限反春逆转！'
        : hasCot
          ? `实机真跑 · 实时思维链 · ${replay.settlement?.multiplier || 1}倍`
          : `倍数拉满 ${replay.settlement?.multiplier || 1}倍`;

  // Act 0: Opening Viral Title Card (v3) OR Opening God-View Hook (v2)
  const hookSeg = addSegment({
    act: isV3 ? 'intro_title' : 'hook',
    theme: 'light',
    durationSec: isV3 ? 2.5 : 3.3,
    sourceTurnIndex: -1,
    banner: isV3
      ? {
          eyebrow: 'BOT STUDIO · AI 斗地主复式赛 EP.01',
          headlineTop: '同一副王炸级手牌！千问35B硬刚5大旗舰，',
          portraitTopLines: ['同一副王炸级手牌！', '千问35B硬刚5大旗舰，'],
          headlineAccent: '谁把必胜牌打崩了？',
          badge: title,
          caption: subtitle,
          verdict: '',
        }
      : { badge: title, caption: subtitle, verdict: '' },
    audio: { bgmFilter: 'normal', duckDb: -28, mood: 'joyful_card_table' },
  });
  addVo(
    hookSeg.startFrame + 6,
    isV3 ? 3.2 : 3.1,
    isV3
      ? '同一副神牌，谁会打崩？'
      : hasQwen35
        ? '千问35B同牌硬刚旗舰！'
        : mirrorEntries.length
          ? '同牌盲测，谁能赢？'
          : '三家明牌，好戏开场！',
    'hook'
  );

  let bidDoneSeen = false;
  let mindReadVoIdx = 0;
  let bombVoIdx = 0;
  let hypeLockActive = false;
  for (let idx = 0; idx < turns.length; idx++) {
    const t = turns[idx];
    const turnNum = t.turn ?? idx + 1;
    const isBid = t.phase === 'bid';
    const isPass = t.action?.type === 'pass';
    const isBomb = t.action?.pattern === 'bomb' || t.action?.pattern === 'rocket';
    const mr = mindReadByTurn.get(turnNum);

    if (isBid) {
      const seg = addSegment({
        act: 'bid',
        theme: 'light',
        durationSec: isV3 ? 1.15 : 0.75,
        sourceTurnIndex: idx,
        banner: { badge: `${displayNameOf(replay, t.seat)}：${t.action?.label || '叫分'}`, caption: '', verdict: '' },
        audio: { bgmFilter: 'normal', duckDb: -28, mood: 'joyful_card_table' },
      });
      addSfx(seg.startFrame + 6, 'card_play', 0.55, 0);
      continue;
    }

    // First play turn: bottom-card reveal beat (joyful card-table groove!)
    if (!bidDoneSeen) {
      bidDoneSeen = true;
      const revSeg = addSegment({
        act: 'bottom_reveal',
        theme: 'light',
        durationSec: isV3 ? 2.85 : 2.3,
        sourceTurnIndex: Math.max(0, idx - 1),
        banner: {
          badge: `${landlordName} 抢下地主 · 亮出三张底牌`,
          caption: '',
          verdict: '',
        },
        audio: { bgmFilter: 'normal', duckDb: -28, mood: 'joyful_card_table' },
      });
      addSfx(revSeg.startFrame + 10, 'card_play', 0.78, 2);
      addVo(revSeg.startFrame + 14, isV3 ? 2.4 : 2.1, isV3 ? '底牌一亮，开打！' : '底牌亮出，开打！', 'bid');
    }

    // Mind-Read X-Ray clutch turn: drops cleanly into hype_esports!
    if (mr) {
      const isQwenTurn2Split = isV3 && hasQwen35 && turnNum === 2 && t.action?.pattern === 'airplane-single';
      const durs = isQwenTurn2Split
        ? [1.4, 3.6, 1.9]
        : isV3
          ? [1.05, 2.55, 1.25]
          : mr.actDurationsSec || [0.95, 2.35, 1.15];
      const totalMrSec = (durs[0] || 0.95) + (durs[1] || 2.35) + (durs[2] || 1.15);
      const actorName = displayNameOf(replay, t.seat);
      if (turnNum >= 25) hypeLockActive = true;

      const scanSeg = addSegment({
        act: 'mindread_scan',
        theme: 'dark_gold',
        durationSec: durs[0] || 0.95,
        sourceTurnIndex: idx,
        camera: { mode: 'focus_seat', zoom: 1.0, focusId: String(t.seat) },
        banner: {
          badge: mr.badgeText || `AI 读心视角 · ${actorName} · 关键抉择`,
          caption: '第 1 幕 · 扫描暗牌威胁与余牌分布',
          verdict: '',
        },
        highlightRef: mr.id,
        subAct: 1,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -30, mood: 'hype_esports' },
      });
      addSfx(scanSeg.startFrame, 'xray_enter', 0.85, 0);

      const treeSeg = addSegment({
        act: 'mindread_tree',
        theme: 'dark_gold',
        durationSec: durs[1] || 2.35,
        sourceTurnIndex: idx,
        camera: { mode: 'focus_seat', zoom: 1.0, focusId: String(t.seat) },
        banner: {
          badge: mr.badgeText || `AI 读心视角 · ${actorName} · 关键抉择`,
          caption: '第 2 幕 · 候选出牌与胜率差推演',
          verdict: mr.verdictBadge || '',
        },
        highlightRef: mr.id,
        subAct: 2,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -30, mood: 'hype_esports' },
      });
      if (coverFrameIndex === null || mr.subKind === 'endgame_mate' || mr.subKind === 'bomb_decision') {
        coverFrameIndex = treeSeg.startFrame + Math.round((treeSeg.endFrame - treeSeg.startFrame) * 0.85);
      }

      let mrVo;
      if (isQwenTurn2Split) {
        mrVo = '开局直接拆掉四张K去飞飞机，把防线给拆没了！';
      } else if (isV3) {
        const v3MrLines = ['这一手，胜率瞬间分水岭！', '大王刚落，农民控场准备收官！', '三条出路，选错直接崩盘！'];
        mrVo =
          mr.subKind === 'endgame_mate'
            ? '残局生死手，一步定胜负！'
            : isBomb || mr.subKind === 'bomb_decision'
              ? '生死一瞬，敢不敢甩炸？'
              : v3MrLines[Math.max(0, mindReadVoIdx - (hasQwen35 ? 1 : 0)) % v3MrLines.length];
      } else {
        const genericMrLines = ['关键回合，看它怎么破局！', '这一手，胜率瞬间分水岭！', '三条出路，选错直接崩盘！'];
        mrVo =
          mr.subKind === 'endgame_mate'
            ? '残局生死手，一步定胜负！'
            : isBomb || mr.subKind === 'bomb_decision'
              ? '生死一瞬，敢不敢甩炸？'
              : genericMrLines[mindReadVoIdx % genericMrLines.length];
      }
      mindReadVoIdx++;
      addVo(scanSeg.startFrame + 12, Math.max(3.2, totalMrSec - 0.35), mrVo, 'mindread');

      const lockSeg = addSegment({
        act: 'mindread_lock',
        theme: 'dark_gold',
        durationSec: durs[2] || 1.15,
        sourceTurnIndex: idx,
        camera: { mode: 'focus_seat', zoom: 1.0, focusId: String(t.seat) },
        banner: {
          badge: mr.badgeText || `AI 读心视角 · ${actorName}`,
          caption: t.telemetry?.intentTag || t.action?.label || '',
          verdict: mr.verdictBadge || '',
        },
        highlightRef: mr.id,
        subAct: 3,
        audio: { bgmFilter: 'normal', duckDb: -24, mood: 'hype_esports' },
      });
      addSfx(lockSeg.startFrame + 4, isBomb ? (t.action?.pattern === 'rocket' ? 'rocket' : 'bomb') : 'xray_lock', 0.95, 0);
      continue;
    }

    if (isBomb) {
      const bombSeg = addSegment({
        act: 'bomb_impact',
        theme: 'crimson_rampage',
        durationSec: isV3 ? 2.6 : 2.3,
        sourceTurnIndex: idx,
        banner: {
          badge: t.action?.pattern === 'rocket' ? '王炸降临！倍数再翻番' : `炸弹轰鸣！${displayNameOf(replay, t.seat)} 强硬炸断`,
          caption: `${t.action?.label || ''} · 当前 ${t.stateAfter?.multiplier || 2}倍`,
          verdict: t.action?.pattern === 'rocket' ? 'ROCKET ×2' : 'BOMB ×2',
        },
        audio: { bgmFilter: 'drop', duckDb: -28, mood: 'hype_esports' },
      });
      addSfx(bombSeg.startFrame + 6, t.action?.pattern === 'rocket' ? 'rocket' : 'bomb', 1.0, 0);
      const bombLines = isV3
        ? ['农民反手四个八，直接炸断！', '四个三再炸，直接翻四倍！', '连环开炸，太燃了！']
        : ['炸弹落地，翻番！', '又见炸弹，拉满！', '连环开炸，太燃了！'];
      addVo(
        bombSeg.startFrame + 18,
        isV3 ? 3.8 : 2.2,
        t.action?.pattern === 'rocket' ? '王炸降临，封神！' : bombLines[bombVoIdx % bombLines.length],
        'bomb'
      );
      bombVoIdx++;
      if (coverFrameIndex === null) coverFrameIndex = bombSeg.startFrame + 24;
    } else {
      const nextTurn = turns[idx + 1]?.turn ?? 999;
      const nextNextTurn = turns[idx + 2]?.turn ?? 999;
      const bridgingToMindRead = mindReadByTurn.has(nextTurn) || mindReadByTurn.has(nextNextTurn);
      const playMood = hypeLockActive || bridgingToMindRead ? 'hype_esports' : 'joyful_card_table';
      const seg = addSegment({
        act: 'play',
        theme: 'light',
        durationSec: isPass ? 0.45 : 0.82,
        sourceTurnIndex: idx,
        banner: null,
        audio: { bgmFilter: 'normal', duckDb: -26, mood: playMood },
      });
      if (!isPass) {
        addSfx(seg.startFrame + 5, 'card_play', 0.65, 0);
      }
    }
  }

  // Spring / Anti-spring celebration if triggered
  if (replay.settlement?.isSpring || replay.settlement?.isAntiSpring) {
    const spSeg = addSegment({
      act: 'spring',
      theme: 'crimson_rampage',
      durationSec: 2.4,
      sourceTurnIndex: Math.max(0, turns.length - 1),
      banner: {
        badge: replay.settlement.isSpring ? '春天！农民一牌未出' : '反春！地主惨遭绝杀',
        caption: `最终倍数 ${replay.settlement.multiplier || 2}倍`,
        verdict: '×2',
      },
      audio: { bgmFilter: 'drop', duckDb: -28, mood: 'hype_esports' },
    });
    addSfx(spSeg.startFrame + 4, 'spring', 1.0, 0);
    addVo(spSeg.startFrame + 6, 2.2, replay.settlement.isSpring ? '打出春天，横扫！' : '绝境反春，逆转！', 'spring');
  }

  // Winner settlement
  const landlordWon = Boolean(replay.settlement?.landlordWon);
  const winSeg = addSegment({
    act: 'winner',
    theme: 'light',
    durationSec: isV3 ? 3.5 : 2.2,
    sourceTurnIndex: Math.max(0, turns.length - 1),
    banner: {
      badge: landlordWon ? `地主 ${landlordName} 获胜！` : '农民联手翻盘获胜！',
      caption: `最终倍率 ${replay.settlement?.multiplier || 1}倍`,
      verdict: landlordWon ? '地主胜' : '农民胜',
    },
    audio: { bgmFilter: 'normal', duckDb: -28, mood: 'hype_esports' },
  });
  addSfx(winSeg.startFrame + 4, 'win_fanfare', 0.9, 0);
  if (isV3) {
    addVo(winSeg.startFrame + 8, 3.0, landlordWon ? '这局地主稳稳拿下！' : '这局农民反杀赢下！', 'winner');
  }

  // Duplicate Mirror Standings comparison screen
  if (mirrorEntries.length > 0) {
    const mirSeg = addSegment({
      act: 'mirror_compare',
      theme: 'dark_gold',
      durationSec: isV3 ? 6.8 : 3.8,
      sourceTurnIndex: Math.max(0, turns.length - 1),
      banner: {
        badge: '复式同牌对照榜',
        caption: '相同手牌不同高手，高低立判',
        verdict: '',
      },
      audio: { bgmFilter: 'normal', duckDb: -28, mood: 'hype_esports' },
    });
    if (isV3) {
      addVo(mirSeg.startFrame + 12, 6.4, '同一副牌 Gemini 4 守住 K 炸狂赢四十八分！', 'mirror');
    } else {
      addVo(mirSeg.startFrame + 8, 3.2, hasCot ? '同牌真打对照，高下立判！' : '同牌对照，高下立判！', 'outro');
    }
  }

  // Closing Verdict & CoT Summary Outro (v3)
  if (isV3) {
    const outSeg = addSegment({
      act: 'outro_verdict',
      theme: 'dark_gold',
      durationSec: 8.4,
      sourceTurnIndex: Math.max(0, turns.length - 1),
      banner: { badge: '终局结论 · 胜负归因与双料擂主', caption: '', verdict: '' },
      verdict: {
        title: '终局结论 · 胜负归因与双料擂主',
        subtitle: '复式 #29 局同牌盲测实机真跑 · 真实原生思维链溯源',
        pillars: [
          {
            badge: '🏆 本局胜者 · 农民翻盘',
            name: 'DeepSeek Flash + GLM-5.4',
            logos: [{ logoKey: 'generic', colorHex: '#4F46E5' }, { logoKey: 'generic', colorHex: '#8B5CF6' }],
            headline: '农民联手翻盘胜出',
            sub: `地主 ${landlordName} 输 -24 分`,
            accent: '#3B82F6',
            bg: '#0E172A',
            chipBg: '#172554',
            chipFg: '#93C5FD',
          },
          {
            badge: '🔥 同牌地主单局纪录',
            name: 'Gemini 4 Hy',
            logos: [{ logoKey: 'gemini', modelId: 'gemini-4-hydrogen', colorHex: '#EF4444' }],
            headline: '+48 分 · 3 炸 8 倍完胜',
            sub: '完全相同 20 张地主牌最高分',
            accent: '#EF4444',
            bg: '#231115',
            chipBg: '#450A0A',
            chipFg: '#FCA5A5',
          },
          {
            badge: '👑 当前双料总榜擂主',
            name: 'GPT-6.3 Astra',
            logos: [{ logoKey: 'openai', modelId: 'gpt-6.3-astra', colorHex: '#F59E0B' }],
            headline: '斗地主 Elo 1620 排第一',
            sub: '坦克 Elo 1730 同样第一',
            accent: '#F59E0B',
            bg: '#21180A',
            chipBg: '#3B280A',
            chipFg: '#FDE68A',
          },
        ],
        insight:
          '同一副牌，Gemini 4 和 GPT-6.3 都知道死守 K 炸先出三带一；千问 35B 开局拆 K 炸抢飞机，丢掉唯一炸弹防线导致崩盘',
        footer: '9 场实机复式盲测 · 全程原生思考流实录 · 交互观战页可逐手核验',
      },
      audio: { bgmFilter: 'normal', duckDb: -28, mood: 'hype_esports' },
    });
    addVo(outSeg.startFrame + 16, 7.6, '千问35B拆炸失控，目前总榜擂主依然是 GPT-6.3！', 'outro');
  }

  // Final hard guard: drop any trailing cue that could approach end-of-video (< 0.45s safety tail in v3)
  const totalSec = cursor / fps;
  const tailGuard = isV3 ? 0.45 : 0.35;
  const safeCommentaryCues = commentaryCues.filter((c) => c.startSec + c.estDurSec <= totalSec - tailGuard);

  if (coverFrameIndex === null) {
    coverFrameIndex = Math.floor(cursor * 0.6);
  }

  return {
    schema: EDL_SCHEMA,
    edition: isV3 ? 'v3' : 'v2',
    game: 'doudizhu',
    matchId: replay.meta?.matchId || 'ddz_match',
    fps,
    totalFrames: cursor,
    durationSec: round3(totalSec),
    coverFrameIndex: clamp(coverFrameIndex, 0, Math.max(0, cursor - 1)),
    title,
    subtitle,
    audioMode: 'mode_b_tts_commentary',
    recommendedVoice: '02-vivi',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: safeCommentaryCues,
  };
}

function buildTankFullRealtimeEdl(replay, options = {}) {
  const fps = Number(options.fps || replay.meta?.tickRate || DEFAULT_FPS);
  const frames = sortUniqueTicks(replay.frames || []);
  const firstTick = frames.length ? frames[0].tick ?? 1 : 1;
  const lastTick = frames.length ? frames[frames.length - 1].tick ?? firstTick : firstTick;
  const events = (replay.events || []).slice().sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));
  const gameplayFrames = Math.max(1, frames.length);
  const holdFrames = Math.round(2.5 * fps); // clean 2.5s finish hold on final tick
  const winnerId = replay.summary?.winnerId || null;
  const winnerName = winnerId ? displayNameOf(replay, winnerId) : '冠军';
  const matchSec = Number(replay.meta?.durationSec || gameplayFrames / fps).toFixed(2);

  const segments = [
    {
      id: 'seg_00',
      act: 'full_realtime',
      theme: 'light',
      startFrame: 0,
      endFrame: gameplayFrames,
      durationSec: round3(gameplayFrames / fps),
      speed: 1.0,
      sourceStartTick: firstTick,
      sourceEndTick: lastTick,
      camera: { mode: 'full', zoom: 1.0, focusId: null },
      banner: null,
      highlightRef: null,
      subAct: 0,
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    },
    {
      id: 'seg_01',
      act: 'winner',
      theme: 'light',
      startFrame: gameplayFrames,
      endFrame: gameplayFrames + holdFrames,
      durationSec: round3(holdFrames / fps),
      speed: 0.0,
      sourceStartTick: lastTick,
      sourceEndTick: lastTick,
      camera: { mode: 'full', zoom: 1.0, focusId: winnerId },
      banner: {
        badge: `本局冠军：${winnerName} · 实机总耗时 ${matchSec} 秒`,
        caption: '',
        verdict: 'VICTORY',
      },
      highlightRef: null,
      subAct: 0,
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    },
  ];

  const sfxCues = [];
  function addSfx(frame, kind, intensity = 0.8, pitchStep = 0) {
    const f = clamp(Math.round(frame), 0, gameplayFrames + holdFrames - 1);
    sfxCues.push({ frame: f, timeSec: round3(f / fps), kind, intensity: round3(intensity), pitchStep });
  }

  let bestKillFrame = Math.floor(gameplayFrames * 0.65);
  let bestBounce = -1;
  for (const ev of events) {
    const f = Math.round(((ev.tick ?? firstTick) - firstTick) * (gameplayFrames / Math.max(1, lastTick - firstTick + 1)));
    if (ev.type === 'kill') {
      const b = Number(ev.bounces || 0);
      addSfx(f, 'kill', 0.95, Math.min(6, b));
      if (b > bestBounce || (b === bestBounce && f > bestKillFrame)) {
        bestBounce = b;
        bestKillFrame = Math.max(0, f - 4);
      }
    } else if (ev.type === 'rampage_start' || ev.type === 'rampage') {
      addSfx(f, 'rampage_alarm', 0.9, 0);
    } else if (ev.type === 'wall_collapse') {
      addSfx(f, 'wall_collapse', 0.72, 0);
    } else if (ev.type === 'pickup') {
      addSfx(f, 'pickup', 0.65, 0);
    }
  }
  addSfx(gameplayFrames + 2, 'win_fanfare', 0.92, 0);

  const totalFrames = gameplayFrames + holdFrames;
  return {
    schema: EDL_SCHEMA,
    edition: 'full_realtime',
    fullRealtime: true,
    game: 'tank-battle-royale',
    matchId: replay.meta?.matchId || 'tank_match',
    fps,
    totalFrames,
    gameplayFrames,
    gameplayDurationSec: round3(gameplayFrames / fps),
    durationSec: round3(totalFrames / fps),
    coverFrameIndex: clamp(bestKillFrame, 0, Math.max(0, gameplayFrames - 1)),
    title: `AI 坦克大乱斗 · 1:1 完整实录（${matchSec}s）`,
    subtitle: `零剪辑 · 零慢放 · 实机 ${fps}fps 全程原速`,
    audioMode: 'mode_a_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

function buildDdzFullRealtimeEdl(replay, options = {}) {
  const fps = Number(options.fps || 30);
  const turns = replay.turns || [];
  const segments = [];
  const sfxCues = [];
  let cursor = 0;

  function addSegment(spec) {
    const durFrames = Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(3, '0')}`,
      act: spec.act,
      theme: 'light', // strictly pure continuous light_godview — ZERO theme jumps!
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: 1.0,
      sourceStartTick: spec.sourceTurnIndex ?? 0,
      sourceEndTick: spec.sourceTurnIndex ?? 0,
      sourceTurnIndex: spec.sourceTurnIndex ?? -1,
      camera: { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: null,
      subAct: 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'joyful_card_table' },
    };
    if (spec.phase) seg.phase = spec.phase;
    if (spec.latencyMs != null) seg.latencyMs = spec.latencyMs;
    if (spec.forcedPass) seg.forcedPass = true;
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.78, pitchStep = 0) {
    sfxCues.push({
      frame: Math.max(0, Math.round(frame)),
      timeSec: round3(Math.max(0, frame) / fps),
      kind,
      intensity: round3(intensity),
      pitchStep,
    });
  }

  const landlordSeat = replay.settlement?.landlordSeat ?? 0;
  const landlordName = displayNameOf(replay, landlordSeat);
  const landlordWon = Boolean(replay.settlement?.landlordWon);
  let bidDoneSeen = false;
  let coverFrameIndex = null;
  let totalLatencyMs = 0;
  let llmThinkingTurns = 0;
  let forcedPassTurns = 0;

  // Dynamic Dual-BGM mood state: calm card-table groove vs hype on bombs/big swings/endgame
  let hypeRemainingTurns = 0;

  for (let idx = 0; idx < turns.length; idx++) {
    const t = turns[idx];
    const turnNum = t.turn ?? idx + 1;
    const isBid = t.phase === 'bid';
    const isPass = t.action?.type === 'pass';
    const isBomb = t.action?.pattern === 'bomb' || t.action?.pattern === 'rocket';
    const latMs = Number(t.compliance?.latencyMs || 0);
    const isForcedSingle = Boolean(t.compliance?.protocolForced) || (t.legalActionCount != null && t.legalActionCount <= 1) || latMs <= 0;
    const blunder = Math.abs(Number(t.oracleEval?.blunderDelta || 0));
    const wpSwing = Math.abs((t.oracleEval?.landlordWinProbAfter ?? 0.5) - (t.oracleEval?.landlordWinProbBefore ?? 0.5));

    if (isBid) {
      const seg = addSegment({
        act: 'bid',
        durationSec: 0.8,
        sourceTurnIndex: idx,
        banner: { badge: `${displayNameOf(replay, t.seat)}：${t.action?.label || '叫 3 分'}`, caption: '', verdict: '' },
        audio: { bgmFilter: 'normal', duckDb: 0, mood: 'joyful_card_table' },
      });
      addSfx(seg.startFrame + 3, 'card_play', 0.55, 0);
      continue;
    }

    if (!bidDoneSeen) {
      bidDoneSeen = true;
      const revSeg = addSegment({
        act: 'bottom_reveal',
        durationSec: 1.2,
        sourceTurnIndex: Math.max(0, idx - 1),
        banner: { badge: `${landlordName} 亮出三张底牌 · 1:1 实时开局`, caption: '', verdict: '' },
        audio: { bgmFilter: 'normal', duckDb: 0, mood: 'joyful_card_table' },
      });
      addSfx(revSeg.startFrame + 4, 'card_play', 0.72, 2);
    }

    // Trigger hype mood strictly on bombs, major blunders (>= 35% blunderDelta), or final endgame (turn >= 36)
    if (isBomb || blunder >= 0.35) {
      hypeRemainingTurns = Math.max(hypeRemainingTurns, 2);
    }
    const isEndgame = turnNum >= 36;
    const mood = isEndgame || hypeRemainingTurns > 0 ? 'hype_esports' : 'joyful_card_table';

    if (!isForcedSingle) {
      // Exact wall-clock AI thinking segment (1:1 real API latency!)
      const thinkSec = Math.max(0.4, latMs / 1000);
      totalLatencyMs += latMs;
      llmThinkingTurns++;
      const thinkSeg = addSegment({
        act: 'turn_thinking',
        phase: 'thinking',
        latencyMs: latMs,
        durationSec: thinkSec,
        sourceTurnIndex: idx,
        audio: { bgmFilter: 'normal', duckDb: 0, mood },
      });
      // Soft tactile cue when a model begins thinking on a critical turn
      if (turnNum === 2) {
        coverFrameIndex = thinkSeg.startFrame + Math.round((thinkSeg.endFrame - thinkSeg.startFrame) * 0.52);
      }

      // Crisp card-slam play beat right as API returns
      const playSeg = addSegment({
        act: 'turn_play',
        phase: 'play',
        latencyMs: latMs,
        durationSec: isBomb ? 1.6 : 0.95,
        sourceTurnIndex: idx,
        audio: { bgmFilter: 'normal', duckDb: 0, mood: isBomb ? 'hype_esports' : mood },
      });
      if (isBomb) {
        addSfx(playSeg.startFrame + 3, t.action?.pattern === 'rocket' ? 'rocket' : 'bomb', 1.0, 0);
      } else if (isPass) {
        addSfx(playSeg.startFrame + 2, 'pass', 0.45, 0);
      } else {
        addSfx(playSeg.startFrame + 3, 'card_play', 0.72, 0);
      }
    } else {
      // Forced single-action pass (0ms API wait): crisp 0.65s automatic pass beat
      forcedPassTurns++;
      const passSeg = addSegment({
        act: 'turn_play',
        phase: 'forced_pass',
        forcedPass: true,
        latencyMs: 0,
        durationSec: 0.65,
        sourceTurnIndex: idx,
        audio: { bgmFilter: 'normal', duckDb: 0, mood },
      });
      addSfx(passSeg.startFrame + 2, 'pass', 0.35, 0);
    }

    if (hypeRemainingTurns > 0) hypeRemainingTurns--;
  }

  // Clean 4.0s final match settlement hold on the continuous God-view table
  const winSeg = addSegment({
    act: 'winner',
    durationSec: 4.0,
    sourceTurnIndex: Math.max(0, turns.length - 1),
    banner: {
      badge: landlordWon ? `完整实录终局 · 地主 ${landlordName} 获胜！` : '完整实录终局 · 农民联手翻盘获胜！',
      caption: `全 49 手零剪辑 · 最终倍率 ${replay.settlement?.multiplier || 1}倍`,
      verdict: landlordWon ? '地主胜' : '农民胜',
    },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(winSeg.startFrame + 3, 'win_fanfare', 0.92, 0);

  const totalSec = cursor / fps;
  if (coverFrameIndex === null) coverFrameIndex = Math.floor(cursor * 0.12);

  return {
    schema: EDL_SCHEMA,
    edition: 'full_realtime',
    fullRealtime: true,
    game: 'doudizhu',
    matchId: replay.meta?.matchId || 'ddz_match',
    fps,
    totalFrames: cursor,
    durationSec: round3(totalSec),
    realApiLatencySec: round3(totalLatencyMs / 1000),
    llmThinkingTurns,
    forcedPassTurns,
    totalTurns: turns.length,
    coverFrameIndex: clamp(coverFrameIndex, 0, Math.max(0, cursor - 1)),
    title: 'AI 斗地主大乱斗 · 1:1 真实全局未删减实录',
    subtitle: `全 ${turns.length} 手完整思考耗时 (${Math.round(totalLatencyMs / 1000)}s 真实推演) · 零跳切`,
    audioMode: 'mode_a_pure_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

function buildDuelBo5Edl(replay, options = {}) {
  const fps = Number(options.fps || replay.meta?.tickRate || DEFAULT_FPS);
  const fighters = replay.fighters || [];
  const fA = fighters[0] || { id: 'gpt-6.3-astra', displayName: 'GPT-6.3', fullName: 'GPT-6.3 Astra' };
  const fB = fighters[1] || { id: 'claude-opus-5.5', displayName: 'Opus 5.5', fullName: 'Claude Opus 5.5' };
  const nameOf = (id) => {
    const f = fighters.find((x) => x.id === id);
    return f ? f.displayName || f.fullName || id : String(id || 'AI');
  };
  const rounds = replay.rounds || [];
  const segments = [];
  const sfxCues = [];
  let cursor = 0;

  function addSegment(spec) {
    const durFrames = spec.exactFrames != null ? Math.max(1, Math.round(spec.exactFrames)) : Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(2, '0')}`,
      act: spec.act,
      theme: spec.theme || 'light',
      roundIndex: spec.roundIndex ?? 0,
      completedRounds: spec.completedRounds ?? 0,
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: spec.speed ?? 1.0,
      sourceStartTick: spec.sourceStartTick ?? 1,
      sourceEndTick: spec.sourceEndTick ?? spec.sourceStartTick ?? 1,
      camera: spec.camera || { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: spec.highlightRef || null,
      subAct: spec.subAct ?? 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    };
    if (spec.verdict) seg.verdict = spec.verdict;
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.85, pitchStep = 0) {
    const f = Math.max(0, Math.round(frame));
    sfxCues.push({
      frame: f,
      timeSec: round3(f / fps),
      kind,
      intensity: round3(intensity),
      pitchStep,
    });
  }

  // 1. Opening Viral Bo5 Championship Title Card (2.8s over dimmed Round 1 mid-action preview)
  const r0Frames = rounds[0]?.frames || [];
  const introTick = r0Frames.length ? r0Frames[Math.min(r0Frames.length - 1, Math.floor(r0Frames.length * 0.55))].tick : 1;
  const introEndTick = r0Frames.length ? r0Frames[Math.min(r0Frames.length - 1, Math.floor(r0Frames.length * 0.55) + 12)].tick : introTick;
  addSegment({
    act: 'intro_title',
    theme: 'dark_gold',
    roundIndex: 0,
    completedRounds: 0,
    durationSec: 2.8,
    speed: 0.15,
    sourceStartTick: introTick,
    sourceEndTick: introEndTick,
    camera: { mode: 'full', zoom: 1.0, focusId: null },
    banner: {
      eyebrow: 'BOT STUDIO · 1v1 巅峰 Bo5',
      headlineTop: `${fA.fullName || fA.displayName} VS ${fB.fullName || fB.displayName}`,
      headlineAccent: '真实代码硬碰硬，谁才是终极枪王？',
      caption: '未修改原版 bot.js · 5 局 1:1 完整实录 + 慢放击杀拆解',
      badge: replay.meta?.seriesTitle || '双神 1v1 巅峰 Bo5',
      verdict: '',
    },
    audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(4, 'xray_enter', 0.85, 0);

  // 2. All 5 Rounds — 100% Uncut 1:1 Real-Time Combat + Round Winner Hold + Slow-Mo Kill-Cam
  let bestKillCamCover = null;
  let bestKillBounces = -1;
  let totalCombatFrames = 0;

  for (let r = 0; r < rounds.length; r++) {
    const rd = rounds[r];
    const frames = sortUniqueTicks(rd.frames || []);
    const firstTick = frames.length ? frames[0].tick ?? 1 : 1;
    const lastTick = frames.length ? frames[frames.length - 1].tick ?? firstTick : firstTick;
    const exactCombatFrames = Math.max(1, frames.length);
    totalCombatFrames += exactCombatFrames;

    // 2a. 100% Uncut 1:1 Real-Time Battle Segment
    const battleSeg = addSegment({
      act: 'round_battle',
      theme: 'light',
      roundIndex: r,
      completedRounds: r,
      exactFrames: exactCombatFrames,
      speed: 1.0,
      sourceStartTick: firstTick,
      sourceEndTick: lastTick,
      camera: { mode: 'full', zoom: 1.0, focusId: null },
      banner: null,
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    });

    for (const ev of rd.events || []) {
      const frac = clamp(((ev.tick ?? firstTick) - firstTick) / Math.max(1, lastTick - firstTick), 0, 1);
      const evFrame = battleSeg.startFrame + Math.round(frac * (exactCombatFrames - 1));
      if (ev.type === 'kill') {
        addSfx(evFrame, 'kill', 0.96, Math.min(7, Number(ev.bounces || 0)));
      } else if (ev.type === 'rampage_start' || ev.type === 'rampage') {
        addSfx(evFrame, 'rampage_alarm', 0.9, 0);
      } else if (ev.type === 'wall_collapse') {
        addSfx(evFrame, 'wall_collapse', 0.72, 0);
      } else if (ev.type === 'pickup') {
        addSfx(evFrame, 'pickup', 0.65, 0);
      }
    }

    // 2b. Crisp 1.4s Round Winner Beat (scoreboard increments immediately!)
    const scoreA = rd.scoreAfter?.[fA.id] ?? 0;
    const scoreB = rd.scoreAfter?.[fB.id] ?? 0;
    const winName = nameOf(rd.winnerId);
    const bounces = Number(rd.killCam?.bounces || 0);
    const winSeg = addSegment({
      act: 'round_winner',
      theme: 'light',
      roundIndex: r,
      completedRounds: r + 1,
      durationSec: 1.4,
      speed: 0.0,
      sourceStartTick: lastTick,
      sourceEndTick: lastTick,
      camera: { mode: 'full', zoom: 1.0, focusId: rd.winnerId || null },
      banner: {
        badge: `第 ${rd.roundNumber || r + 1} 局胜者：${winName}（${bounces > 0 ? `${bounces}次折射绝杀` : '正面高速击杀'}）· 总比分 ${scoreA} : ${scoreB}`,
        caption: '',
        verdict: `${scoreA} : ${scoreB}`,
      },
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    });
    addSfx(winSeg.startFrame + 2, 'win_fanfare', 0.88, 0);

    // 2c. Slow-Mo 0.25x Kill-Cam Breakdown (5.2s rewind + 0.8s hitstop impact = 6.0s)
    if (rd.killCam) {
      const kc = rd.killCam;
      const rewStart = clamp(kc.rewindStartTick ?? Math.max(firstTick, lastTick - 108), firstTick, lastTick);
      const killT = clamp(kc.killTick ?? lastTick, rewStart, lastTick);
      const preKillT = Math.max(rewStart, killT - 1);
      const kcZoom = bounces >= 4 ? 1.45 : bounces >= 2 ? 1.72 : 1.9;

      const kcSeg = addSegment({
        act: 'kill_cam',
        theme: 'dark_gold',
        roundIndex: r,
        completedRounds: r + 1,
        durationSec: 5.2,
        speed: 0.25,
        sourceStartTick: rewStart,
        sourceEndTick: preKillT,
        camera: { mode: 'zoom_killcam', zoom: kcZoom, focusId: kc.victimId || null },
        banner: {
          badge: kc.badgeText || `同局击杀回放 · 第 ${rd.roundNumber || r + 1} 局 · ${winName} ${bounces > 0 ? `${bounces}次反弹绝杀` : '直瞄击杀'}`,
          caption: kc.safeCount === 0
            ? `${nameOf(kc.victimId)} 8/8 逃生通道全被封死 · 无处可逃`
            : `${nameOf(kc.victimId)} ${kc.fatalCount || 5}/${kc.totalCandidates || 8} 条通道致命 · 毫秒级绝杀`,
          verdict: '0.25× KILL-CAM',
        },
        highlightRef: `killcam_r${r + 1}`,
        subAct: 2,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -5, mood: 'hype_esports' },
      });
      addSfx(kcSeg.startFrame + 2, 'sniper_enter', 0.88, 0);
      for (let b = 1; b <= bounces; b++) {
        const bf = kcSeg.startFrame + Math.round((b / (bounces + 0.65)) * (kcSeg.endFrame - kcSeg.startFrame));
        addSfx(bf, 'bounce', 0.82, Math.min(7, b));
      }

      const impSeg = addSegment({
        act: 'kill_cam_impact',
        theme: 'dark_gold',
        roundIndex: r,
        completedRounds: r + 1,
        durationSec: 0.8,
        speed: 0.0,
        sourceStartTick: killT,
        sourceEndTick: killT,
        camera: { mode: 'zoom_killcam', zoom: Math.min(2.05, kcZoom + 0.12), focusId: kc.victimId || null },
        banner: {
          badge: kc.badgeText || `同局击杀回放 · 第 ${rd.roundNumber || r + 1} 局`,
          caption: `${winName} 拿下第 ${rd.roundNumber || r + 1} 局 · 比分 ${scoreA} : ${scoreB}`,
          verdict: 'IMPACT',
        },
        highlightRef: `killcam_r${r + 1}`,
        subAct: 3,
        audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
      });
      addSfx(impSeg.startFrame + 1, 'explosion', 1.0, Math.min(7, bounces));

      if (bounces > bestKillBounces || (bounces === bestKillBounces && r === rounds.length - 1)) {
        bestKillBounces = bounces;
        bestKillCamCover = kcSeg.startFrame + Math.round((kcSeg.endFrame - kcSeg.startFrame) * 0.84);
      }
    }
  }

  // 3. Final Detailed Bo5 Technical Verdict (8.4s)
  const sA = replay.seriesStats?.[fA.id] || {};
  const sB = replay.seriesStats?.[fB.id] || {};
  const scA = replay.seriesScore?.[fA.id] ?? 0;
  const scB = replay.seriesScore?.[fB.id] ?? 0;
  const insight =
    `${fA.displayName} 凭 ${Number(sA.avgCpuMs || 0.37).toFixed(2)}ms 极速算力与 ${Math.round(sA.nearMissDodges || 0)} 次绝境避弹 ${scA}:${scB} 险胜；` +
    `${fB.displayName} 跑出 ${Math.round(sB.totalDistancePx || 0)}px（${(Number(sB.totalDistancePx || 1) / Math.max(1, Number(sA.totalDistancePx || 1))).toFixed(2)}×）高频穿插，打出 ${Number(sB.ricochetRatePct || 97).toFixed(1)}% 反弹占比与 R5 ${sB.maxBounceKill || 7} 次折射神枪！`;

  const outSeg = addSegment({
    act: 'outro_verdict',
    theme: 'dark_gold',
    roundIndex: Math.max(0, rounds.length - 1),
    completedRounds: rounds.length,
    durationSec: 8.4,
    speed: 0.0,
    sourceStartTick: 1,
    sourceEndTick: 1,
    camera: { mode: 'full', zoom: 1.0, focusId: replay.seriesScore?.winnerId || null },
    banner: {
      badge: `Bo5 终局战报 · ${fA.displayName} ${scA} : ${scB} ${fB.displayName}`,
      caption: '',
      verdict: `${scA} : ${scB}`,
    },
    verdict: { insight },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(outSeg.startFrame + 4, 'chime_success_bright', 0.78, 0);

  return {
    schema: EDL_SCHEMA,
    edition: 'duel_bo5',
    duelBo5: true,
    game: 'tank-duel-bo5',
    matchId: replay.meta?.matchId || 'duel_gpt63_vs_opus55_bo5',
    fps,
    totalFrames: cursor,
    combatFrames: totalCombatFrames,
    combatDurationSec: round3(totalCombatFrames / fps),
    durationSec: round3(cursor / fps),
    roundCount: rounds.length,
    seriesScore: replay.seriesScore || null,
    coverFrameIndex: clamp(bestKillCamCover ?? Math.floor(cursor * 0.75), 0, Math.max(0, cursor - 1)),
    title: replay.meta?.seriesTitle || `双神 1v1 巅峰 Bo5：${fA.fullName} VS ${fB.fullName}`,
    subtitle: `5 局 ${round3(totalCombatFrames / fps)}s 完整 1:1 对决 + 5 段 0.25× 慢放击杀拆解`,
    audioMode: 'mode_a_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

function buildBoss1v10Edl(replay, options = {}) {
  const fps = Number(options.fps || replay.meta?.tickRate || DEFAULT_FPS);
  const frames = sortUniqueTicks(replay.frames || []);
  const firstTick = frames.length ? frames[0].tick ?? 1 : 1;
  const lastTick = frames.length ? frames[frames.length - 1].tick ?? firstTick : firstTick;
  const exactCombatFrames = Math.max(1, frames.length);
  const boss = replay.boss || { id: 'gpt-6.3-astra', displayName: 'GPT-6.3', fullName: 'GPT-6.3 Astra' };
  const swarm = replay.swarm || [];
  const sum = replay.summary || {};
  const kills = Number(sum.swarmEliminated ?? sum.bossStats?.kills ?? sum.bossKills ?? 0);
  const totalSwarm = Number(sum.totalSwarm ?? swarm.length ?? 10);
  const bossWon = Boolean(sum.winnerTeam === 'white_boss' || sum.bossSurvived || sum.bossWon || kills >= totalSwarm);

  const segments = [];
  const sfxCues = [];
  let cursor = 0;

  function addSegment(spec) {
    const durFrames = spec.exactFrames != null ? Math.max(1, Math.round(spec.exactFrames)) : Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(2, '0')}`,
      act: spec.act,
      theme: spec.theme || 'light',
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: spec.speed ?? 1.0,
      sourceStartTick: spec.sourceStartTick ?? firstTick,
      sourceEndTick: spec.sourceEndTick ?? spec.sourceStartTick ?? firstTick,
      camera: spec.camera || { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: spec.highlightRef || null,
      subAct: spec.subAct ?? 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    };
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.85, pitchStep = 0) {
    const f = Math.max(0, Math.round(frame));
    sfxCues.push({ frame: f, timeSec: round3(f / fps), kind, intensity: round3(intensity), pitchStep });
  }

  // 1. Opening Viral Title Card (2.6s over dimmed action preview)
  const midIdx = Math.min(frames.length - 1, Math.floor(frames.length * 0.35));
  const introTick = frames[midIdx]?.tick ?? firstTick;
  addSegment({
    act: 'intro_title',
    theme: 'dark_gold',
    durationSec: 2.6,
    speed: 0.15,
    sourceStartTick: introTick,
    sourceEndTick: Math.min(lastTick, introTick + 10),
    banner: {
      eyebrow: 'BOT STUDIO · 1 打 10 宗师无双',
      headlineTop: '1打10宗师无双：',
      headlineAccent: `白甲 ${boss.displayName || 'GPT-6.3'} 单挑 10 辆黑甲模型军团！`,
      caption: '纯白 Logo 战甲 5 血 vs 10 黑甲零误伤围剿 · 实机代码真打',
      badge: `1打10宗师无双：白甲 ${boss.displayName || 'GPT-6.3'} 单挑 10 黑甲`,
    },
    audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(4, 'xray_enter', 0.88, 0);

  // 2. 100% Uncut 1:1 Real-Time 1v10 Boss Battle!
  const battleSeg = addSegment({
    act: 'boss_battle',
    theme: 'light',
    exactFrames: exactCombatFrames,
    speed: 1.0,
    sourceStartTick: firstTick,
    sourceEndTick: lastTick,
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });

  let bestKillEv = null;
  let coverBattleFrame = battleSeg.startFrame + Math.floor(exactCombatFrames * 0.45);
  for (const ev of replay.events || []) {
    const frac = clamp(((ev.tick ?? firstTick) - firstTick) / Math.max(1, lastTick - firstTick), 0, 1);
    const evFrame = battleSeg.startFrame + Math.round(frac * (exactCombatFrames - 1));
    if (ev.type === 'kill') {
      const b = Number(ev.bounces || 0);
      addSfx(evFrame, 'kill', 0.94, Math.min(7, b));
      if (!bestKillEv || b > Number(bestKillEv.bounces || 0) || (b === Number(bestKillEv.bounces || 0) && (ev.tick ?? 0) > (bestKillEv.tick ?? 0))) {
        bestKillEv = ev;
      }
      if (ev.victimId !== boss.id && frac >= 0.25 && frac <= 0.72) {
        coverBattleFrame = evFrame;
      }
    } else if (ev.type === 'boss_hit') {
      addSfx(evFrame, 'explosion', 0.82, 0);
    } else if (ev.type === 'rampage_start' || ev.type === 'rampage') {
      addSfx(evFrame, 'rampage_alarm', 0.9, 0);
    } else if (ev.type === 'wall_collapse') {
      addSfx(evFrame, 'wall_collapse', 0.72, 0);
    } else if (ev.type === 'pickup') {
      addSfx(evFrame, 'pickup', 0.65, 0);
    }
  }

  // 3. Finish Freeze Hold (1.4s)
  const holdSeg = addSegment({
    act: 'finish_hold',
    theme: 'light',
    durationSec: 1.4,
    speed: 0.0,
    sourceStartTick: lastTick,
    sourceEndTick: lastTick,
    banner: {
      badge: bossWon
        ? `🏆 宗师清场！白甲 ${boss.displayName || 'GPT-6.3'} 1 打 ${totalSwarm} 完胜！`
        : `⚔ 终局战报：白甲宗师独斩 ${kills} / ${totalSwarm} 黑甲！`,
    },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(holdSeg.startFrame + 2, 'win_fanfare', 0.9, 0);

  // 4. Manga Crimson 0.3x Slow-Mo Highlights (all recorded boss highlights: e.g. 8-bounce Opus snipe + 10/10 wipe!)
  const hlList = Array.isArray(replay.highlights) && replay.highlights.length
    ? replay.highlights.slice(0, 2)
    : bestKillEv
      ? [{
          id: 'hl_climax_1',
          killTick: bestKillEv.tick,
          rewindStartTick: Math.max(firstTick, (bestKillEv.tick ?? lastTick) - 72),
          bounces: bestKillEv.bounces || 0,
          victimId: bestKillEv.victimId,
          bulletId: bestKillEv.bulletId,
          hitPos: bestKillEv.hitPos,
          ricochetTrail: bestKillEv.ricochetTrail || [],
        }]
      : [];

  // Showcase Classic Battle City Red-Brick + White Boss vs 10 Black Logo Tanks on cover (t ~ 3.5s, all 10 black tanks in combat!)
  const coverFrameIndex = battleSeg.startFrame + Math.min(exactCombatFrames - 1, Math.round(3.4 * fps));
  for (let hi = 0; hi < hlList.length; hi++) {
    const hl = hlList[hi];
    const rewStart = clamp(hl.rewindStartTick ?? hl.startTick ?? Math.max(firstTick, lastTick - 72), firstTick, lastTick);
    const killT = clamp(hl.killTick ?? hl.peakTick ?? lastTick, rewStart, lastTick);
    const bounces = Number(hl.bounces || 0);
    const zoom = bounces >= 5 ? 1.38 : 1.56;
    const clSeg = addSegment({
      act: 'climax_slowmo',
      theme: 'manga_crimson',
      durationSec: hi === 0 ? 3.5 : 3.6,
      speed: 0.3,
      sourceStartTick: rewStart,
      sourceEndTick: Math.max(rewStart, killT - 1),
      camera: { mode: 'zoom_climax', zoom, focusId: hl.victimId || boss.id },
      banner: {
        badge: hl.badgeText || `绯红绝杀特写 · 0.3× · ${bounces > 0 ? `${bounces} 次折射斩杀` : '贴脸反杀高光'}`,
        caption: hi === 0 && bounces >= 4
          ? `白甲 ${boss.displayName || 'GPT-6.3'} ${bounces} 次超远几何折射精准斩杀`
          : `白甲 ${boss.displayName || 'GPT-6.3'} 弹雨突围清场瞬间`,
      },
      highlightRef: hl.id || null,
      audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -5, mood: 'hype_esports' },
    });
    addSfx(clSeg.startFrame + 2, 'sniper_enter', 0.88, 0);
    for (let b = 1; b <= Math.min(7, bounces); b++) {
      addSfx(clSeg.startFrame + Math.round((b / (bounces + 0.7)) * (clSeg.endFrame - clSeg.startFrame)), 'bounce', 0.84, b);
    }

    const impSeg = addSegment({
      act: 'climax_impact',
      theme: 'manga_crimson',
      durationSec: 0.65,
      speed: 0.0,
      sourceStartTick: killT,
      sourceEndTick: killT,
      camera: { mode: 'zoom_climax', zoom: Math.min(1.85, zoom + 0.1), focusId: hl.victimId || boss.id },
      banner: {
        badge: hl.badgeText || '绯红绝杀瞬间',
        caption: hi === hlList.length - 1 && bossWon ? '1 打 10 宗师清场瞬间！' : `${bounces} 次折射瞬间击毁！`,
      },
      highlightRef: hl.id || null,
      audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
    });
    addSfx(impSeg.startFrame + 1, 'explosion', 1.0, Math.min(7, bounces));
  }

  // 5. Detailed Final Boss Verdict (7.5s)
  const outSeg = addSegment({
    act: 'outro_verdict',
    theme: 'dark_gold',
    durationSec: 7.5,
    speed: 0.0,
    sourceStartTick: lastTick,
    sourceEndTick: lastTick,
    banner: { badge: bossWon ? `宗师清场 10/10 完胜` : `虽败犹荣 · 独斩 ${kills}/10 黑甲` },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(outSeg.startFrame + 4, 'chime_success_bright', 0.78, 0);

  return {
    schema: EDL_SCHEMA,
    edition: 'boss_1v10',
    game: 'tank-boss-1v10',
    skin: 'classic_battle_city',
    matchId: replay.meta?.matchId || 'boss_1v10_white_vs_black',
    fps,
    totalFrames: cursor,
    combatFrames: exactCombatFrames,
    combatDurationSec: round3(exactCombatFrames / fps),
    durationSec: round3(cursor / fps),
    coverFrameIndex: clamp(coverFrameIndex, 0, Math.max(0, cursor - 1)),
    title: `1打10宗师无双：白甲 ${boss.displayName || 'GPT-6.3'} 单挑 10 辆黑甲模型军团！`,
    subtitle: `纯白 Logo 战甲 5 血 vs 10 黑甲零误伤围剿 · 实机 ${round3(exactCombatFrames / fps)}s 完整真打`,
    audioMode: 'mode_a_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

function buildGauntletKothEdl(replay, options = {}) {
  const fps = Number(options.fps || replay.meta?.tickRate || DEFAULT_FPS);
  const bouts = replay.bouts || [];
  const roster = replay.roster || [];
  const byId = new Map(roster.map((m) => [m.id, m]));
  const nameOf = (id) => byId.get(id)?.displayName || byId.get(id)?.shortName || String(id || 'AI');

  // Pick top 2–3 best non-self-kill multi-bounce kills (>= 2b) + crown-change upsets across the 9 bouts!
  const rankedKc = bouts
    .map((b, idx) => ({
      idx,
      bounces: Number(b.killCam?.bounces || 0),
      crown: Boolean(b.crownChanged),
      selfKill: Boolean(b.killCam?.selfKill),
      hasKc: Boolean(b.killCam),
    }))
    .filter((x) => x.hasKc && !x.selfKill && (x.bounces >= 2 || x.crown))
    .sort((a, b) => (b.crown ? 1 : 0) - (a.crown ? 1 : 0) || b.bounces - a.bounces || b.idx - a.idx)
    .slice(0, 3);
  const killCamBoutSet = new Set(rankedKc.map((x) => x.idx));
  if (killCamBoutSet.size < 2) {
    const fb = bouts
      .map((b, idx) => ({ idx, bounces: Number(b.killCam?.bounces || 0), crown: Boolean(b.crownChanged), selfKill: Boolean(b.killCam?.selfKill), hasKc: Boolean(b.killCam) }))
      .filter((x) => x.hasKc && !x.selfKill)
      .sort((a, b) => (b.crown ? 1 : 0) - (a.crown ? 1 : 0) || b.bounces - a.bounces || b.idx - a.idx);
    for (const item of fb) {
      if (killCamBoutSet.size >= 2) break;
      killCamBoutSet.add(item.idx);
    }
  }

  const segments = [];
  const sfxCues = [];
  let cursor = 0;

  function addSegment(spec) {
    const durFrames = spec.exactFrames != null ? Math.max(1, Math.round(spec.exactFrames)) : Math.max(1, Math.round(spec.durationSec * fps));
    const seg = {
      id: `seg_${String(segments.length).padStart(2, '0')}`,
      act: spec.act,
      theme: spec.theme || 'light',
      boutIndex: spec.boutIndex ?? 0,
      completedBouts: spec.completedBouts ?? 0,
      startFrame: cursor,
      endFrame: cursor + durFrames,
      durationSec: round3(durFrames / fps),
      speed: spec.speed ?? 1.0,
      sourceStartTick: spec.sourceStartTick ?? 1,
      sourceEndTick: spec.sourceEndTick ?? spec.sourceStartTick ?? 1,
      camera: spec.camera || { mode: 'full', zoom: 1.0, focusId: null },
      banner: spec.banner || null,
      highlightRef: spec.highlightRef || null,
      subAct: spec.subAct ?? 0,
      audio: spec.audio || { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    };
    segments.push(seg);
    cursor += durFrames;
    return seg;
  }

  function addSfx(frame, kind, intensity = 0.85, pitchStep = 0) {
    const f = Math.max(0, Math.round(frame));
    sfxCues.push({ frame: f, timeSec: round3(f / fps), kind, intensity: round3(intensity), pitchStep });
  }

  // 1. Opening Viral Gauntlet Title Card (2.6s)
  const b0Frames = bouts[0]?.frames || [];
  const introTick = b0Frames.length ? b0Frames[Math.min(b0Frames.length - 1, Math.floor(b0Frames.length * 0.5))].tick : 1;
  addSegment({
    act: 'intro_title',
    theme: 'dark_gold',
    boutIndex: 0,
    completedBouts: 0,
    durationSec: 2.6,
    speed: 0.15,
    sourceStartTick: introTick,
    sourceEndTick: introTick + 8,
    banner: {
      eyebrow: 'BOT STUDIO · 10 大模型 1v1 车轮擂台赛',
      headlineTop: '10大模型 1v1 车轮擂台赛：',
      headlineAccent: '谁能一穿到底守住王座？',
      caption: '白方守擂 vs 黑方攻擂 · 赢家留台连战 9 场实录',
      badge: '10大模型 1v1 车轮擂台赛',
    },
    audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(4, 'xray_enter', 0.88, 0);

  // 2. All 9 Bouts — 100% Uncut 1:1 Combat + 1.6s Walkout/Crown-Change + Top 2–3 Slow-Mo Kill-Cams
  let totalCombatFrames = 0;
  let bestCoverFrame = null;
  let bestCoverBounces = -1;

  for (let i = 0; i < bouts.length; i++) {
    const bt = bouts[i];
    const frames = sortUniqueTicks(bt.frames || []);
    const firstTick = frames.length ? frames[0].tick ?? 1 : 1;
    const lastTick = frames.length ? frames[frames.length - 1].tick ?? firstTick : firstTick;
    const exactCombatFrames = Math.max(1, frames.length);
    totalCombatFrames += exactCombatFrames;

    const battleSeg = addSegment({
      act: 'bout_battle',
      theme: 'light',
      boutIndex: i,
      completedBouts: i,
      exactFrames: exactCombatFrames,
      speed: 1.0,
      sourceStartTick: firstTick,
      sourceEndTick: lastTick,
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    });

    for (const ev of bt.events || []) {
      const frac = clamp(((ev.tick ?? firstTick) - firstTick) / Math.max(1, lastTick - firstTick), 0, 1);
      const evFrame = battleSeg.startFrame + Math.round(frac * (exactCombatFrames - 1));
      if (ev.type === 'kill') addSfx(evFrame, 'kill', 0.95, Math.min(7, Number(ev.bounces || 0)));
      else if (ev.type === 'rampage_start' || ev.type === 'rampage') addSfx(evFrame, 'rampage_alarm', 0.88, 0);
      else if (ev.type === 'wall_collapse') addSfx(evFrame, 'wall_collapse', 0.7, 0);
      else if (ev.type === 'pickup') addSfx(evFrame, 'pickup', 0.62, 0);
    }

    // Crisp 1.6s Bout Result / Crown-Change Transition
    const trSeg = addSegment({
      act: 'bout_transition',
      theme: 'light',
      boutIndex: i,
      completedBouts: i + 1,
      durationSec: 1.6,
      speed: 0.0,
      sourceStartTick: lastTick,
      sourceEndTick: lastTick,
      banner: {
        badge: bt.crownChanged
          ? `👑 新王登基！${nameOf(bt.winnerId)} 接管白甲擂主`
          : `🛡 守擂成功！${nameOf(bt.winnerId)} 达成 ${bt.kingStreakAfter || 1} 连胜`,
      },
      audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
    });
    addSfx(trSeg.startFrame + 2, bt.crownChanged ? 'rampage_alarm' : 'win_fanfare', 0.88, 0);

    // Concise 3.2s Slow-Mo Kill-Cam + 0.5s impact on top 2–3 multi-bounce bouts
    if (killCamBoutSet.has(i) && bt.killCam) {
      const kc = bt.killCam;
      const bounces = Number(kc.bounces || 0);
      const rewStart = clamp(kc.rewindStartTick ?? Math.max(firstTick, lastTick - 96), firstTick, lastTick);
      const killT = clamp(kc.killTick ?? lastTick, rewStart, lastTick);
      const kcZoom = bounces >= 4 ? 1.48 : bounces >= 2 ? 1.72 : 1.85;

      const kcSeg = addSegment({
        act: 'kill_cam',
        theme: 'dark_gold',
        boutIndex: i,
        completedBouts: i + 1,
        durationSec: 3.2,
        speed: 0.28,
        sourceStartTick: rewStart,
        sourceEndTick: Math.max(rewStart, killT - 1),
        camera: { mode: 'zoom_killcam', zoom: kcZoom, focusId: kc.victimId || null },
        banner: {
          badge: kc.badgeText || `擂台高光慢放 · 第 ${i + 1} 场 · ${nameOf(kc.killerId)} ${bounces > 0 ? `${bounces}次反弹绝杀` : '直瞄绝杀'}`,
        },
        highlightRef: `koth_kc_${i + 1}`,
        audio: { bgmFilter: 'lowpass_bullet_time', duckDb: -5, mood: 'hype_esports' },
      });
      addSfx(kcSeg.startFrame + 2, 'sniper_enter', 0.88, 0);
      for (let b = 1; b <= Math.min(7, bounces); b++) {
        addSfx(kcSeg.startFrame + Math.round((b / (bounces + 0.65)) * (kcSeg.endFrame - kcSeg.startFrame)), 'bounce', 0.82, b);
      }

      const impSeg = addSegment({
        act: 'kill_cam_impact',
        theme: 'dark_gold',
        boutIndex: i,
        completedBouts: i + 1,
        durationSec: 0.5,
        speed: 0.0,
        sourceStartTick: killT,
        sourceEndTick: killT,
        camera: { mode: 'zoom_killcam', zoom: Math.min(2.0, kcZoom + 0.1), focusId: kc.victimId || null },
        banner: { badge: kc.badgeText || `第 ${i + 1} 场绝杀瞬间` },
        highlightRef: `koth_kc_${i + 1}`,
        audio: { bgmFilter: 'drop', duckDb: 0, mood: 'hype_esports' },
      });
      addSfx(impSeg.startFrame + 1, 'explosion', 1.0, Math.min(7, bounces));

      if (bounces > bestCoverBounces) {
        bestCoverBounces = bounces;
        bestCoverFrame = kcSeg.startFrame + Math.round((kcSeg.endFrame - kcSeg.startFrame) * 0.82);
      }
    }
  }

  // 3. Final Gauntlet Verdict (8.5s)
  const outSeg = addSegment({
    act: 'outro_verdict',
    theme: 'dark_gold',
    boutIndex: Math.max(0, bouts.length - 1),
    completedBouts: bouts.length,
    durationSec: 8.5,
    speed: 0.0,
    sourceStartTick: 1,
    sourceEndTick: 1,
    banner: { badge: '10大模型 1v1 车轮擂台赛终局王座榜' },
    audio: { bgmFilter: 'normal', duckDb: 0, mood: 'hype_esports' },
  });
  addSfx(outSeg.startFrame + 4, 'chime_success_bright', 0.78, 0);

  return {
    schema: EDL_SCHEMA,
    edition: 'gauntlet_koth',
    game: 'tank-gauntlet-koth',
    matchId: replay.meta?.matchId || 'gauntlet_koth_10models',
    fps,
    totalFrames: cursor,
    combatFrames: totalCombatFrames,
    combatDurationSec: round3(totalCombatFrames / fps),
    durationSec: round3(cursor / fps),
    boutCount: bouts.length,
    killCamBouts: [...killCamBoutSet].map((x) => x + 1),
    coverFrameIndex: clamp(bestCoverFrame ?? Math.floor(cursor * 0.65), 0, Math.max(0, cursor - 1)),
    title: '10大模型 1v1 车轮擂台赛：谁能一穿到底守住王座？',
    subtitle: `白方守擂 vs 黑方攻擂 · 9 场 ${round3(totalCombatFrames / fps)}s 完整实录 + 绝杀慢放`,
    audioMode: 'mode_a_music_sfx',
    bgmCues: buildBgmCuesFromSegments(segments, fps),
    segments,
    sfxCues,
    commentaryCues: [],
  };
}

export function buildEdl(replay, options = {}) {
  if (!replay || typeof replay !== 'object') {
    throw new Error('director.mjs: invalid replay payload');
  }
  if (options.boss1v10 || replay.schema === 'botstudio.arena-boss-1v10/1') {
    return buildBoss1v10Edl(replay, options);
  }
  if (options.gauntletKoth || replay.schema === 'botstudio.arena-gauntlet-koth/1') {
    return buildGauntletKothEdl(replay, options);
  }
  if (options.duelBo5 || replay.schema === 'botstudio.arena-duel-bo5/1') {
    return buildDuelBo5Edl(replay, options);
  }
  const game = replay.game;
  if (options.fullRealtime) {
    if (game === 'tank-battle-royale') return buildTankFullRealtimeEdl(replay, options);
    if (game === 'doudizhu') return buildDdzFullRealtimeEdl(replay, options);
  }
  if (game === 'tank-battle-royale') return buildTankEdl(replay, options);
  if (game === 'doudizhu') return buildDdzEdl(replay, options);
  throw new Error(`director.mjs: unsupported game "${game}"`);
}

// CLI entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let edition = 'v2';
  let fullRealtime = false;
  let duelBo5 = false;
  let boss1v10 = false;
  let gauntletKoth = false;
  let fpsOpt = undefined;
  const positional = [];
  for (const a of args) {
    if (a === '--v3') edition = 'v3';
    else if (a === '--boss-1v10') {
      boss1v10 = true;
      edition = 'boss_1v10';
    } else if (a === '--gauntlet-koth') {
      gauntletKoth = true;
      edition = 'gauntlet_koth';
    } else if (a === '--duel-bo5') {
      duelBo5 = true;
      edition = 'duel_bo5';
    } else if (a === '--full-realtime') {
      fullRealtime = true;
      edition = 'full_realtime';
    } else if (a.startsWith('--edition=')) edition = a.split('=')[1];
    else if (a.startsWith('--fps=')) fpsOpt = Number(a.split('=')[1]);
    else positional.push(a);
  }
  const [inPath, outPath] = positional;
  if (!inPath) {
    console.error('Usage: node director.mjs [--v3|--full-realtime|--duel-bo5|--boss-1v10|--gauntlet-koth] [--fps=30|60] <match_replay.json> [out_edl.json]');
    process.exit(1);
  }
  const replay = JSON.parse(fs.readFileSync(path.resolve(inPath), 'utf8'));
  const edl = buildEdl(replay, { edition, fullRealtime, duelBo5, boss1v10, gauntletKoth, ...(fpsOpt ? { fps: fpsOpt } : {}) });
  const json = JSON.stringify(edl, null, 2);
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), json, 'utf8');
    console.log(
      `[director:${edition}] ${edl.game} -> ${outPath} (${edl.totalFrames} frames / ${edl.durationSec}s @ ${edl.fps}fps, ${edl.segments.length} segments, ${edl.sfxCues.length} sfx, ${edl.commentaryCues.length} vo, ${(edl.bgmCues || []).length} bgmCues, cover=${edl.coverFrameIndex})`
    );
  } else {
    process.stdout.write(json + '\n');
  }
}
