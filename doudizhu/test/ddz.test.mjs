import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

import {
  engine,
  createMatchSession,
  observe_v2,
  assertNoLeak,
  stepSession,
  exportCanonicalReplay,
  generateRotationSchedule,
  generateFixedLandlordMirrorSchedule,
} from '../src/engine-wrapper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VENV_PY = path.join(ROOT, '.venv', 'bin', 'python');
const ORACLE_PY = path.join(ROOT, 'src', 'douzero-oracle.py');

const DEMO_PLAYERS = [
  { id: 'alpha', botId: 'bot_alpha', modelId: 'alpha-1', displayName: 'Alpha', lab: 'LabA', colorHex: '#6366F1', logoKey: 'generic' },
  { id: 'beta', botId: 'bot_beta', modelId: 'beta-1', displayName: 'Beta', lab: 'LabB', colorHex: '#EC4899', logoKey: 'qwen' },
  { id: 'gamma', botId: 'bot_gamma', modelId: 'gamma-1', displayName: 'Gamma', lab: 'LabC', colorHex: '#D97706', logoKey: 'claude' },
];

test('(c) engine.cjs exact card ID mapping: [40..43]=K, [44..47]=A, [48..51]=2, 52=小王, 53=大王', () => {
  for (const id of [40, 41, 42, 43]) {
    assert.equal(engine.rank(id), 13);
    assert.match(engine.pokerLabel(id), /K$/);
  }
  for (const id of [44, 45, 46, 47]) {
    assert.equal(engine.rank(id), 14);
    assert.match(engine.pokerLabel(id), /A$/);
  }
  for (const id of [48, 49, 50, 51]) {
    assert.equal(engine.rank(id), 15);
    assert.match(engine.pokerLabel(id), /2$/);
  }
  assert.equal(engine.pokerLabel(52), '小王');
  assert.equal(engine.pokerLabel(53), '大王');
  assert.equal(engine.pokerPattern([40, 41, 42, 43]).type, 'bomb');
  assert.equal(engine.pokerPattern([52, 53]).type, 'rocket');
});

test('(a) 54-card conservation & deterministic replay via Bot Studio 1.0.39 engine.cjs', () => {
  const seed = 2026121401;
  const runFull = () => {
    const session = createMatchSession({
      matchId: 'test_det_1',
      duplicateGroupId: 'deal_det',
      seed,
      participants: DEMO_PLAYERS,
    });
    // Initial 54-card conservation
    const initAll = [...session.deal.initialHands.flat(), ...session.deal.bottomCards];
    assert.equal(initAll.length, 54);
    assert.equal(new Set(initAll).size, 54);

    let guard = 0;
    while (!session.state.result && guard++ < 400) {
      const seat = session.state.current;
      const obs = observe_v2(session, seat);
      assertNoLeak(obs, session.state, seat);

      // Conservation check at every single turn
      const allCards = [
        ...session.state.hands.flat(),
        ...session.state.played,
        ...(session.state.landlord === null ? session.state.bottom : []),
      ];
      assert.equal(allCards.length, 54, `Card conservation failed at turn ${session.state.turn}`);
      assert.equal(new Set(allCards).size, 54, `Duplicate card at turn ${session.state.turn}`);

      const actionId = engine.choose(session.state);
      stepSession(session, actionId);
    }
    assert.ok(session.state.result, 'Match must terminate');
    return exportCanonicalReplay(session);
  };

  const r1 = runFull();
  const r2 = runFull();
  assert.deepEqual(r1.deal, r2.deal);
  assert.equal(r1.turns.length, r2.turns.length);
  assert.deepEqual(r1.settlement, r2.settlement);
  assert.equal(r1.schema, 'botstudio.arena-replay/1');
  assert.equal(r1.game, 'doudizhu');
});

test('(b) observe_v2 anti-leak assertion & playHistory memory fix', () => {
  const session = createMatchSession({
    matchId: 'test_leak',
    seed: 987654321,
    participants: DEMO_PLAYERS,
  });

  // During bidding: bottom cards & opponent hands MUST NOT be leaked
  for (let seat = 0; seat < 3; seat++) {
    const obs = observe_v2(session, seat);
    assert.equal('seed' in obs, false);
    assert.equal(obs.bottomCards.length, 0);
    const jsonStr = JSON.stringify(obs);
    assert.equal(jsonStr.includes('987654321'), false, 'RNG seed leaked into observation JSON');

    // Verify no opponent hand ID array leaked
    for (const p of obs.players) {
      assert.equal('hand' in p, false);
      assert.equal('cards' in p, false);
    }
    const oppCards = new Set([...session.state.hands[(seat + 1) % 3], ...session.state.hands[(seat + 2) % 3]]);
    for (const cid of obs.ownHandIds) {
      assert.equal(oppCards.has(cid), false);
    }
  }

  // Advance through bidding + 5 plays and verify playHistory & remainingCardCounts update without leaking
  let steps = 0;
  while (!session.state.result && steps++ < 10) {
    const seat = session.state.current;
    const obs = observe_v2(session, seat);
    assertNoLeak(obs, session.state, seat);
    if (session.state.phase === 'play') {
      assert.equal(obs.bottomCards.length, 3, 'Bottom cards should be public after bidding');
    }
    stepSession(session, engine.choose(session.state));
  }
  const finalObs = observe_v2(session, session.state.current);
  assert.ok(finalObs.playHistory.length > 0, 'playHistory must capture played cards (fixes card-counting amnesia)');
  const unseenSum = Object.values(finalObs.remainingCardCounts).reduce((a, b) => a + b, 0);
  assert.equal(unseenSum, 54 - finalObs.ownHandIds.length - session.state.played.length);

  // Confirm assertNoLeak catches synthetic leaks
  const poisoned = { ...finalObs, seed: 987654321 };
  assert.throws(() => assertNoLeak(poisoned, session.state, session.state.current), /LEAK_DETECTED/);
});

test('(d) Duplicate Deals 3-rotation & Fixed-Landlord Mirror hand identity', () => {
  const seed = 7700192;
  const rotSched = generateRotationSchedule(DEMO_PLAYERS);
  assert.equal(rotSched.length, 3);

  const rotSessions = rotSched.map(item =>
    createMatchSession({
      matchId: `rot_${item.rotationIndex}`,
      duplicateGroupId: 'deal_7700192',
      seed,
      rotationIndex: item.rotationIndex,
      participants: item.participants,
    })
  );

  // All 3 rotations MUST deal the exact same 3 hands and bottom cards to seats 0, 1, 2
  assert.deepEqual(rotSessions[0].deal.initialHands, rotSessions[1].deal.initialHands);
  assert.deepEqual(rotSessions[1].deal.initialHands, rotSessions[2].deal.initialHands);
  assert.deepEqual(rotSessions[0].deal.bottomCards, rotSessions[2].deal.bottomCards);
  // Each player sits at seat 0 once
  assert.deepEqual(
    rotSessions.map(s => s.participants[0].id),
    ['alpha', 'beta', 'gamma']
  );

  // Fixed-Landlord Mirror: Alpha vs Beta both get the EXACT SAME 20-card landlord hand at seat 0
  const mirrorSched = generateFixedLandlordMirrorSchedule(
    [DEMO_PLAYERS[0], DEMO_PLAYERS[1]],
    [DEMO_PLAYERS[2], { id: 'delta', displayName: 'Delta' }]
  );
  const mirrorSessions = mirrorSched.map(item =>
    createMatchSession({
      matchId: `mirror_${item.rotationIndex}`,
      duplicateGroupId: 'deal_mirror',
      seed,
      rotationIndex: item.rotationIndex,
      duplicateMode: 'fixed_landlord',
      fixedLandlordSeat: 0,
      participants: item.participants,
    })
  );
  assert.equal(mirrorSessions[0].state.landlord, 0);
  assert.equal(mirrorSessions[1].state.landlord, 0);
  assert.equal(mirrorSessions[0].state.hands[0].length, 20);
  assert.deepEqual(mirrorSessions[0].state.hands[0], mirrorSessions[1].state.hands[0]);
  assert.deepEqual(mirrorSessions[0].state.hands[1], mirrorSessions[1].state.hands[1]);
  assert.deepEqual(mirrorSessions[0].state.hands[2], mirrorSessions[1].state.hands[2]);
});

test('(e) DouZero WP/ADP oracle sidecar smoke test & full replay scoring', () => {
  const pyBin = fs.existsSync(VENV_PY) ? VENV_PY : 'python3';
  const out = execFileSync(pyBin, [ORACLE_PY, '--smoke'], { encoding: 'utf-8', timeout: 30000 });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.oracleMode, 'douzero_wp_adp', `Expected real DouZero WP/ADP, got ${parsed.oracleMode}`);
  assert.ok(parsed.midgameEvaluations.length === 4);
  for (const ev of parsed.midgameEvaluations) {
    assert.ok(ev.wp >= 0 && ev.wp <= 1, `Invalid WP ${ev.wp}`);
    assert.equal(typeof ev.adp, 'number');
  }
  assert.equal(parsed.endgameExactCheck.playRocket.winner, 'landlord');
  assert.equal(parsed.endgameExactCheck.playRocket.verified, true);
});

test('(f) CoT fields persistence (native_reasoning & model_cot_steps) + zero-leak invariant', () => {
  const session = createMatchSession({
    matchId: 'test_cot_fields',
    seed: 2026121429,
    fixedLandlordSeat: 0,
    duplicateMode: 'fixed_landlord',
    participants: DEMO_PLAYERS,
  });

  const obs = observe_v2(session, 0);
  assertNoLeak(obs, session.state, 0);
  const firstActionId = obs.legalActions[0].id;

  stepSession(session, firstActionId, {
    speech: '先出一手试探',
    cot: {
      source: 'native_reasoning',
      steps: ['记牌:双王未现', '权衡:先走顺子控场', '决策:出牌抢先手'],
      rawReasoning: 'Evaluating hand strength and unseen high cards without opponent private info.',
    },
    telemetry: {
      telemetrySource: 'model',
      intentTag: '先手控场',
      briefReason: '走顺子减牌',
      cotSource: 'native_reasoning',
      cotSteps: ['记牌:双王未现', '权衡:先走顺子控场', '决策:出牌抢先手'],
      rawReasoning: 'Evaluating hand strength and unseen high cards without opponent private info.',
      suspectThreats: [],
      candidates: [],
    },
  });

  const replay = exportCanonicalReplay(session);
  const playTurn = replay.turns.find(t => t.phase === 'play');
  assert.ok(playTurn, 'Expected recorded play turn');
  assert.equal(playTurn.cot.source, 'native_reasoning');
  assert.equal(playTurn.cot.steps.length, 3);
  assert.ok(playTurn.cot.rawReasoning.includes('unseen high cards'));
  assert.equal(playTurn.telemetry.cotSource, 'native_reasoning');
  assert.deepEqual(playTurn.telemetry.cotSteps, playTurn.cot.steps);

  // Verify next seat observation still leaks zero opponent cards or seed
  const nextObs = observe_v2(session, session.state.current);
  assertNoLeak(nextObs, session.state, session.state.current);
  assert.equal(JSON.stringify(nextObs).includes('2026121429'), false);
});

test('(g) audit-logger strips secrets/headers/local paths & public_audit passes 0-leak firewall', async () => {
  const { appendApiCallLog, scanForPrivacyLeaks } = await import('../src/audit-logger.mjs');
  const tmpLog = path.join(ROOT, 'logs', '.test_audit_sanitize.jsonl');
  if (fs.existsSync(tmpLog)) fs.unlinkSync(tmpLog);

  const fakePrefix = 'B' + 'earer ';
  const fakeKey = 's' + 'k-supersecretvalue1234567890';
  const fakeProjKey = 's' + 'k-proj-1234567890abcdefghijklmnop';
  const fakeUserPath = '/' + 'Users/alice/secret.txt';
  const fakeVolPath = '/' + 'Volumes/External/key';
  const fakeEmail = 'dev' + '@' + 'example.com';
  const fakeInlineKey = 's' + 'k-1234567890abcdefghij';

  const dirty = {
    matchId: 'test_sanitize',
    Authorization: fakePrefix + fakeKey,
    headers: {
      Authorization: fakePrefix + 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
      'x-api-key': fakeProjKey,
      Cookie: 'session=secret_cookie_value',
      'Content-Type': 'application/json',
    },
    messages: [{ role: 'user', content: `Check ${fakeUserPath} and ${fakeVolPath} and contact ${fakeEmail} with ${fakeInlineKey}` }],
    rawResponse: '{"actionId":"a0"}',
  };

  const written = appendApiCallLog(dirty, tmpLog);
  const rawLine = fs.readFileSync(tmpLog, 'utf-8');
  fs.unlinkSync(tmpLog);

  assert.equal('Authorization' in written, false);
  assert.equal('Authorization' in written.headers, false);
  assert.equal('x-api-key' in written.headers, false);
  assert.equal('Cookie' in written.headers, false);
  assert.equal(written.headers['Content-Type'], 'application/json');

  const logScan = scanForPrivacyLeaks(rawLine);
  assert.equal(logScan.ok, true, `Audit logger leaked sensitive data: ${JSON.stringify(logScan)}`);

  // Verify exported public_audit/manifest.json + all_calls.jsonl + all 21 per-match files
  const auditDir = path.join(ROOT, 'replays', 'public_audit');
  const manifestPath = path.join(auditDir, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'public_audit/manifest.json must exist');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

  assert.equal(manifest.totals.totalMatches, 21);
  assert.equal(manifest.totals.totalCalls, 520);
  assert.equal(manifest.totals.totalTokens, 590009);
  assert.equal(manifest.totals.totalDoubleFaults, 0);
  assert.equal(manifest.privacyAudit.verifiedClean, true);

  const jsonlLines = fs.readFileSync(path.join(auditDir, 'all_calls.jsonl'), 'utf-8').trim().split('\n');
  assert.equal(jsonlLines.length, 520);

  for (const f of fs.readdirSync(auditDir)) {
    const txt = fs.readFileSync(path.join(auditDir, f), 'utf-8');
    const scan = scanForPrivacyLeaks(txt);
    assert.equal(scan.ok, true, `Privacy leak in public_audit/${f}: ${JSON.stringify(scan)}`);
  }
});


