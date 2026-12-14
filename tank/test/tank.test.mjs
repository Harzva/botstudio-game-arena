import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARENA_CONFIG,
  TankMatchEngine,
  generateMaze,
  stepBulletCCD,
} from '../src/physics.mjs';
import { BotSandbox, staticCheckBotCode } from '../src/sandbox.mjs';
import { EngineFallbackIntrospector } from '../src/introspector.mjs';
import { runSandboxMatch } from '../src/match-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPLAYS_DIR = path.resolve(__dirname, '../replays');

const SIMPLE_FIGHTER_BOT = `
function segClear(x1, y1, x2, y2, walls) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const d1x = x2 - x1, d1y = y2 - y1;
    const d2x = w.x2 - w.x1, d2y = w.y2 - w.y1;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-6) continue;
    const t = ((w.x1 - x1) * d2y - (w.y1 - y1) * d2x) / den;
    const u = ((w.x1 - x1) * d1y - (w.y1 - y1) * d1x) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return false;
  }
  return true;
}
export function decide(state) {
  const me = state.self;
  const alive = state.enemies.filter(e => e.alive);
  if (alive.length === 0) return { move: 0, turn: 0, shoot: false };

  // Dodge closest incoming bullet
  for (const b of state.bullets) {
    const dx = me.x - b.x, dy = me.y - b.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 110 && (b.vx * dx + b.vy * dy) > 0) {
      const bAng = Math.atan2(b.vy, b.vx);
      let d = (bAng + Math.PI / 2) - me.angle;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return { move: 1, turn: d > 0 ? 1 : -1, shoot: false };
    }
  }

  let target = alive[0];
  let bestD = Infinity;
  let hasLosTarget = null;
  for (const e of alive) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (segClear(me.x, me.y, e.x, e.y, state.walls) && d < bestD) {
      bestD = d;
      hasLosTarget = e;
    }
  }
  if (hasLosTarget) target = hasLosTarget;
  else {
    bestD = Infinity;
    for (const e of alive) {
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      if (d < bestD) { bestD = d; target = e; }
    }
  }

  // Check forward wall clearance (55px ahead)
  const fx = me.x + Math.cos(me.angle) * 55;
  const fy = me.y + Math.sin(me.angle) * 55;
  const frontClear = segClear(me.x, me.y, fx, fy, state.walls);

  const desired = Math.atan2(target.y - me.y, target.x - me.x);
  let diff = desired - me.angle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;

  if (!frontClear) {
    return { move: -1, turn: (state.rngSeed & 1) ? 1 : -1, shoot: false };
  }
  const turn = diff > 0.08 ? 1 : diff < -0.08 ? -1 : 0;
  const move = bestD > 110 ? 1 : 0;
  const muzzleClear = segClear(me.x, me.y, me.x + Math.cos(me.angle) * 85, me.y + Math.sin(me.angle) * 85, state.walls);
  const shoot = muzzleClear && hasLosTarget !== null && Math.abs(diff) < 0.22 && me.fireCooldownSec <= 0;
  return { move, turn, shoot };
}
`;

const NATIVE_TELEMETRY_BOT = `
function segClear(x1, y1, x2, y2, walls) {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.intact) continue;
    const d1x = x2 - x1, d1y = y2 - y1;
    const d2x = w.x2 - w.x1, d2y = w.y2 - w.y1;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-6) continue;
    const t = ((w.x1 - x1) * d2y - (w.y1 - y1) * d2x) / den;
    const u = ((w.x1 - x1) * d1y - (w.y1 - y1) * d1x) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return false;
  }
  return true;
}
export function decide(state) {
  const me = state.self;
  const alive = state.enemies.filter(e => e.alive);
  let target = alive[0] || { x: 480, y: 320 };
  let bestD = Infinity;
  for (const e of alive) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bestD) { bestD = d; target = e; }
  }
  const fx = me.x + Math.cos(me.angle) * 58;
  const fy = me.y + Math.sin(me.angle) * 58;
  const frontClear = segClear(me.x, me.y, fx, fy, state.walls);
  const desired = Math.atan2(target.y - me.y, target.x - me.x);
  let diff = desired - me.angle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const turn = !frontClear ? 1 : (diff > 0.1 ? 1 : diff < -0.1 ? -1 : 0);
  const move = !frontClear ? -1 : 1;
  const muzzleClear = segClear(me.x, me.y, me.x + Math.cos(me.angle) * 90, me.y + Math.sin(me.angle) * 90, state.walls);
  const shoot = muzzleClear && Math.abs(diff) < 0.3 && me.fireCooldownSec <= 0;
  return {
    move,
    turn,
    shoot,
    telemetry: {
      mode: frontClear ? 'hunt' : 'evade',
      intentLabel: frontClear ? '沿迷宫接敌' : '绕墙避弹',
      horizonSec: 0.8,
      candidates: [
        { action: { move: 1, turn: 0, shoot: false }, label: '前进', points: [[me.x, me.y], [me.x + Math.cos(me.angle) * 45, me.y + Math.sin(me.angle) * 45]], lethal: !frontClear, minClearancePx: frontClear ? 12.0 : 0, hitAt: frontClear ? null : [fx, fy], chosen: move === 1 },
        { action: { move: -1, turn: 1, shoot: false }, label: '倒车右转', points: [[me.x, me.y], [me.x - Math.cos(me.angle) * 35, me.y - Math.sin(me.angle) * 35]], lethal: false, minClearancePx: 6.4, hitAt: null, chosen: move === -1 },
        { action: { move: 0, turn: 0, shoot: false }, label: '停车', points: [[me.x, me.y], [me.x, me.y]], lethal: true, minClearancePx: 0, hitAt: [me.x, me.y], chosen: false }
      ]
    }
  };
}
`;

test('(a) Maze connectivity, 10 fair spawns, and deterministic replay identical SHA-256 hash', async () => {
  const maze = generateMaze(2026121401);
  assert.equal(maze.isConnected, true, 'Maze must be 100% connected');
  assert.equal(maze.spawns.length, 10, 'Maze must provide 10 fair spawns');

  const participants = Array.from({ length: 4 }, (_, i) => ({
    id: `bot_${i}`,
    displayName: `Bot${i}`,
    fullName: `Test Bot ${i}`,
    modelId: `test-model-${i}`,
    colorHex: ['#EF4444', '#3B82F6', '#10B981', '#F59E0B'][i],
    logoKey: 'generic',
    sourceCode: i === 0 ? NATIVE_TELEMETRY_BOT : SIMPLE_FIGHTER_BOT,
  }));

  const detOpts = { vmTimeoutMs: 35, hardTimeoutMs: 120 };
  const run1 = await runSandboxMatch({ seed: 424242, participants, maxTicks: 180, sandboxOptions: detOpts });
  const run2 = await runSandboxMatch({ seed: 424242, participants, maxTicks: 180, sandboxOptions: detOpts });

  assert.equal(Object.keys(run1.initErrors).length, 0, `Unexpected initErrors: ${JSON.stringify(run1.initErrors)}`);
  assert.ok(run1.replay.frames.length >= 60, `Expected active match frames >= 60, got ${run1.replay.frames.length}`);
  for (const [id, st] of Object.entries(run1.cpuStatsById)) {
    assert.equal(st.runtimeErrors, 0, `Bot ${id} had runtime error: ${st.lastError}`);
  }
  const totalShots = run1.replay.summary.placements.reduce((s, p) => s + (p.shotsFired || 0), 0);
  assert.ok(totalShots > 0, 'Bots must actively fire bullets during match');

  const hash1 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ frames: run1.replay.frames, events: run1.replay.events, maze: run1.replay.maze }))
    .digest('hex');
  const hash2 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ frames: run2.replay.frames, events: run2.replay.events, maze: run2.replay.maze }))
    .digest('hex');

  assert.equal(hash1, hash2, 'Identical seed and bots must produce bit-identical replay hash');
  assert.equal(run1.replay.schema, 'botstudio.arena-replay/1');
  assert.equal(run1.replay.game, 'tank-battle-royale');
});

test('(b) Ray-swept CCD multi-bounce ricochet wall bounce + multi-bounce kill attribution + Sudden Death wall collapse', () => {
  // Deterministic 2-tank open corridor test: fire angled shot that bounces >= 2 times off perimeter walls and kills victim
  const engine = new TankMatchEngine({
    seed: 1001,
    participants: [
      { id: 'sniper', displayName: 'Sniper', colorHex: '#06B6D4' },
      { id: 'target', displayName: 'Target', colorHex: '#EF4444' },
      { id: 'third', displayName: 'Third', colorHex: '#22C55E' },
    ],
  });

  // Remove internal walls so we can craft an exact 2-bounce bank shot off top and right walls
  for (const w of engine.walls) {
    if (!w.perimeter) w.intact = false;
  }

  // Place sniper near top-right-ish facing up-right so bullet hits top wall (y=4) then right wall (x=956) then hits target
  const sniper = engine.tanks[0];
  const target = engine.tanks[1];
  const third = engine.tanks[2];

  sniper.x = 760;
  sniper.y = 120;
  sniper.angle = -Math.PI / 4; // +x, -y (45 deg toward top-right)

  // After hitting top wall (~y=7.5) at x≈872.5, reflects to (+x, +y), hits right wall (~x=952.5) at y≈87.5,
  // reflects to (-x, +y) heading straight through (840, 200)!
  target.x = 840;
  target.y = 200;
  target.angle = Math.PI;

  // Keep third tank far away so match starts with 3 alive (no rampage yet)
  third.x = 120;
  third.y = 520;

  // Step 1: sniper fires
  engine.step({ sniper: { move: 0, turn: 0, shoot: true } });
  assert.equal(engine.bullets.length, 1, 'Sniper should have fired 1 bullet');

  // Step forward until target is killed
  for (let i = 0; i < 120 && target.alive; i++) {
    engine.step({});
  }

  const killEv = engine.events.find((e) => e.type === 'kill' && e.victimId === 'target');
  assert.ok(killEv, 'Bank shot should kill target');
  assert.equal(killEv.killerId, 'sniper');
  assert.ok(killEv.bounces >= 2, `Expected multi-bounce kill >= 2, got ${killEv.bounces}`);
  assert.ok(Array.isArray(killEv.ricochetTrail) && killEv.ricochetTrail.length >= 4, 'Must record exact bounce trail points');
  assert.equal(sniper.ricochetKills, 1, 'Must attribute ricochet kill to sniper');
  assert.ok(sniper.maxBounceKill >= 2);

  // Now alive === 2 -> Sudden Death rampage must activate automatically!
  // Re-enable internal walls to verify progressive wall collapse triggers in 1v1
  for (const w of engine.walls) {
    if (!w.perimeter) w.intact = true;
  }
  const intactBefore = engine.walls.filter((w) => !w.perimeter && w.intact).length;
  assert.ok(intactBefore > 10, 'Should have internal walls before collapse');

  for (let i = 0; i < 260; i++) {
    engine.step({});
  }
  assert.equal(engine.rampage.active, true, 'Sudden Death rampage must trigger when alive === 2');
  assert.ok(engine.events.some((e) => e.type === 'rampage_start'), 'Must emit rampage_start event');
  assert.ok(engine.events.some((e) => e.type === 'wall_collapse_warn'), 'Must emit wall_collapse_warn event');
  assert.ok(engine.events.some((e) => e.type === 'wall_collapse'), 'Must emit wall_collapse event');
  const intactAfter = engine.walls.filter((w) => !w.perimeter && w.intact).length;
  assert.ok(intactAfter < intactBefore, 'Internal walls must dissolve progressively during Sudden Death');
});

test('(c) Hardened Node 22 sandbox blocks constructor.constructor RCE escape (static + runtime VM isolation)', async () => {
  const maliciousRceBot = `
export function decide(state) {
  const p = state.constructor.constructor('return process')();
  return { move: p ? 1 : 0, turn: 0, shoot: true };
}
`;
  // Layer 1: Static pre-check blocks it immediately
  const staticRes = staticCheckBotCode(maliciousRceBot);
  assert.equal(staticRes.ok, false, 'Static check must reject constructor.constructor / process');

  // Layer 2: Even bypassing static check, runtime Worker + vm.Context + in-VM JSON.parse MUST block RCE!
  const sb = new BotSandbox({
    botId: 'evil_rce',
    sourceCode: maliciousRceBot,
    config: ARENA_CONFIG,
    skipStaticCheck: true,
  });
  await sb.init();
  try {
    const res = await sb.decide({ tick: 1, rngSeed: 123, self: { x: 100, y: 100, angle: 0 } });
    assert.ok(res.error, 'Runtime VM must throw EvalError blocking code generation from strings');
    assert.match(res.error, /code generation from strings disallowed|EvalError/i);
    assert.equal(res.decision.shoot, false, 'Blocked RCE must degrade to neutral decision');
  } finally {
    await sb.close();
  }

  // Also test indirect Function escape via Array/Object constructor without literal "process"
  const indirectEscape = `
export function decide(state) {
  const fn = [].filter['con' + 'structor']('return this');
  const g = fn();
  return { move: g && g.process ? 1 : 0, turn: 0, shoot: true };
}
`;
  const sb2 = new BotSandbox({
    botId: 'evil_indirect',
    sourceCode: indirectEscape,
    config: ARENA_CONFIG,
    skipStaticCheck: true,
  });
  await sb2.init();
  try {
    const res = await sb2.decide({ tick: 1, rngSeed: 456, self: { x: 100, y: 100, angle: 0 } });
    assert.ok(res.error, 'Indirect constructor escape must also be blocked by VM codeGeneration: { strings: false }');
    assert.match(res.error, /code generation from strings disallowed|EvalError/i);
  } finally {
    await sb2.close();
  }
});

test('(d) Infinite loop while(true){} killed within budget (3-strike TKO) without hanging match', async () => {
  const infiniteLoopBot = `
export function decide(state) {
  while (true) {}
}
`;
  const startWall = performance.now();
  const { replay, cpuStatsById } = await runSandboxMatch({
    seed: 9999,
    maxTicks: 20,
    sandboxOptions: { vmTimeoutMs: 10, hardTimeoutMs: 50, maxStrikes: 3 },
    participants: [
      { id: 'looper', displayName: 'Looper', colorHex: '#EF4444', sourceCode: infiniteLoopBot },
      { id: 'good1', displayName: 'Good1', colorHex: '#22C55E', sourceCode: SIMPLE_FIGHTER_BOT },
      { id: 'good2', displayName: 'Good2', colorHex: '#3B82F6', sourceCode: SIMPLE_FIGHTER_BOT },
    ],
  });
  const totalElapsedMs = performance.now() - startWall;

  assert.ok(totalElapsedMs < 5000, `Match must not hang (finished in ${totalElapsedMs.toFixed(0)}ms)`);
  assert.equal(cpuStatsById.looper.tko, true, 'Infinite loop bot must be TKO-ed after 3 strikes');
  assert.equal(cpuStatsById.looper.cpuStrikes, 3);
  assert.ok(replay.events.some((e) => e.type === 'tko' && e.victimId === 'looper'), 'Must emit TKO event for looper');
  assert.equal(cpuStatsById.good1.tko, false, 'Healthy bots must keep running unaffected');
  assert.equal(cpuStatsById.good2.tko, false);
});

test('(e) EngineFallbackIntrospector computes 0.8s raycast trajectories + 8 escape paths and distinguishes bot vs engine_fallback', () => {
  const maze = generateMaze(777);
  const introspector = new EngineFallbackIntrospector();
  const frame = {
    tick: 120,
    t: 2.0,
    rampage: false,
    tanks: [{ id: 't1', x: 200, y: 200, a: 0, alive: 1, ammo: 0, mv: -1, tn: 1, sh: 0 }],
    bullets: [
      { id: 'b1', o: 't2', x: 300, y: 200, vx: -320, vy: 0, b: 0 }, // heading straight at t1!
      { id: 'b2', o: 't2', x: 200, y: 310, vx: 0, vy: -320, b: 1 },
    ],
    pickups: [],
  };

  // Fallback path (no native telemetry)
  const fallback = introspector.introspectFrame({ frame, maze, actorId: 't1', nativeTelemetry: null });
  assert.equal(fallback.telemetrySource, 'engine_fallback');
  assert.equal(fallback.predictedBullets.length, 2);
  assert.equal(fallback.candidates.length, 8);
  assert.ok(fallback.candidates.some((c) => c.lethal), 'Incoming bullets should make some paths lethal');
  assert.equal(fallback.defaultPathRisk.lethal, true, 'Going straight into incoming bullet must be flagged lethal');
  assert.ok(fallback.defaultPathRisk.hitInSec > 0 && fallback.defaultPathRisk.hitInSec < 0.8);

  // Native bot telemetry path
  const native = introspector.introspectFrame({
    frame,
    maze,
    actorId: 't1',
    nativeTelemetry: {
      intentLabel: '原生推演躲弹',
      horizonSec: 0.8,
      candidates: [
        { action: { move: 1, turn: 0, shoot: false }, label: '直走', points: [[200, 200], [250, 200]], lethal: true, minClearancePx: 0, hitAt: [240, 200], chosen: false },
        { action: { move: -1, turn: 1, shoot: false }, label: '倒车右转', points: [[200, 200], [160, 220]], lethal: false, minClearancePx: 5.2, hitAt: null, chosen: true },
        { action: { move: 0, turn: 0, shoot: false }, label: '停车', points: [[200, 200], [200, 200]], lethal: true, minClearancePx: 0, hitAt: [200, 200], chosen: false },
      ],
    },
  });
  assert.equal(native.telemetrySource, 'bot');
  assert.equal(native.chosenLabel, '原生推演躲弹');
});

test('(f) Generate schema-valid 10-bot sample_smoke.json for early arena-architect schema compatibility check', async () => {
  const palette = [
    '#D97706', '#2563EB', '#10B981', '#6366F1', '#EC4899',
    '#8B5CF6', '#06B6D4', '#EF4444', '#F97316', '#84CC16',
  ];
  const participants = Array.from({ length: 10 }, (_, i) => ({
    id: `smoke-bot-${i + 1}`,
    botId: `bot_smoke_${i + 1}`,
    modelId: `smoke-model-${i + 1}`,
    displayName: `Smoke${i + 1}`,
    fullName: `Smoke Test Bot ${i + 1}`,
    colorHex: palette[i],
    logoKey: 'generic',
    evalMode: 'SmokeTest',
    codeSha256: crypto.createHash('sha256').update(i % 2 === 0 ? SIMPLE_FIGHTER_BOT : NATIVE_TELEMETRY_BOT).digest('hex').slice(0, 16),
    sourceCode: i % 2 === 0 ? SIMPLE_FIGHTER_BOT : NATIVE_TELEMETRY_BOT,
  }));

  const { replay } = await runSandboxMatch({
    seed: 2026121400,
    matchId: 'tank_smoke_test',
    tournamentId: 'smoke',
    participants,
    maxTicks: 1800, // up to 30s smoke match
  });

  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  const outPath = path.join(REPLAYS_DIR, 'sample_smoke.json');
  fs.writeFileSync(outPath, JSON.stringify(replay));

  assert.equal(replay.schema, 'botstudio.arena-replay/1');
  assert.equal(replay.participants.length, 10);
  assert.ok(replay.frames.length > 60);
  assert.ok(replay.summary.winnerId);
  assert.equal(replay.summary.placements.length, 10);
});
