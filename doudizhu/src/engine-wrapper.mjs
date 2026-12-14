import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set BOTSTUDIO_ENGINE_PATH to your local Bot Studio doudizhu/1 engine.cjs path,
// or place engine.cjs under doudizhu/src/vendor/engine.cjs.
export const BOTSTUDIO_ENGINE_PATH =
  process.env.BOTSTUDIO_ENGINE_PATH || path.resolve(__dirname, 'vendor', 'engine.cjs');

// Read-only import of Bot Studio's pure CommonJS doudizhu/1 engine
export const engine = require(BOTSTUDIO_ENGINE_PATH);

export const RANK_KEYS = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'SJ', 'BJ'];

export const PATTERN_ZH = {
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
  'four-singles': '四带二单',
  'four-pairs': '四带二对',
  bomb: '炸弹',
  rocket: '王炸',
};

export function cardRankKey(card) {
  if (card === 52) return 'SJ';
  if (card === 53) return 'BJ';
  const r = engine.rank(card);
  return ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' }[r] || String(r));
}

export function cardRankZh(card) {
  if (card === 52) return '小王';
  if (card === 53) return '大王';
  return cardRankKey(card);
}

export function formatActionChinese(action) {
  if (!action) return '';
  if (action.type === 'bid') {
    return action.amount ? `叫 ${action.amount} 分` : '不叫';
  }
  if (action.type === 'pass') return '不出';
  const pType = action.pattern?.type || '';
  const zhType = PATTERN_ZH[pType] || pType;
  const ranks = (action.cards || []).map(cardRankZh).join('');
  if (pType === 'rocket') return '王炸 (小王+大王)';
  if (pType === 'bomb') return `炸弹 ${cardRankZh(action.cards[0])}×4`;
  if (pType === 'single') return `单张 ${cardRankZh(action.cards[0])}`;
  if (pType === 'pair') return `对子 ${cardRankZh(action.cards[0])}${cardRankZh(action.cards[0])}`;
  return `${zhType} ${ranks}`;
}

export function getRole(state, seat) {
  if (state.landlord === null || state.landlord === undefined) return 'bidding';
  return seat === state.landlord ? 'landlord' : 'farmer';
}

/**
 * DouZero position naming:
 * - 'landlord'
 * - 'landlord_down': seat acting immediately AFTER landlord: (landlord + 1) % 3
 * - 'landlord_up':   seat acting immediately BEFORE landlord: (landlord + 2) % 3
 */
export function getDouZeroPosition(state, seat) {
  if (state.landlord === null || state.landlord === undefined) return 'bidding';
  if (seat === state.landlord) return 'landlord';
  if (seat === (state.landlord + 1) % 3) return 'landlord_down';
  return 'landlord_up';
}

export function buildRankHistogram(cards) {
  const counts = Object.fromEntries(RANK_KEYS.map(k => [k, 0]));
  for (const c of cards) {
    counts[cardRankKey(c)]++;
  }
  return counts;
}

export function computeRemainingByRankFromDeck(excludedCards) {
  const counts = Object.fromEntries(RANK_KEYS.map(k => [k, k === 'SJ' || k === 'BJ' ? 1 : 4]));
  for (const c of excludedCards) {
    const k = cardRankKey(c);
    if (counts[k] > 0) counts[k]--;
  }
  return counts;
}

/**
 * Compute unseen remaining card counts strictly from public played cards + observer's own hand.
 * NEVER touches opponents' private hands.
 */
export function computeUnseenRankCounts(ownHand, playedCards) {
  return computeRemainingByRankFromDeck([...ownHand, ...playedCards]);
}

/**
 * Compute full-table remaining card counts (publicly visible in broadcast HUD: 54 - played).
 */
export function computeTableRemainingByRank(playedCards) {
  return computeRemainingByRankFromDeck(playedCards);
}

/**
 * Create a wrapped Dou Di Zhu match session backed strictly by Bot Studio 1.0.39 engine.cjs.
 */
export function createMatchSession({
  matchId,
  duplicateGroupId = 'deal_00',
  seed,
  dealer = 0,
  rotationIndex = 0,
  duplicateMode = 'free_bid_rotation',
  fixedLandlordSeat = null,
  fixedBidAmount = 3,
  participants,
  memoryAssist = true,
  mirrorStandings = [],
}) {
  if (!Array.isArray(participants) || participants.length !== 3) {
    throw new Error('Dou Di Zhu requires exactly 3 participants');
  }
  const botIds = participants.map(p => p.id);
  const effectiveDealer = fixedLandlordSeat !== null ? fixedLandlordSeat : dealer;
  const state = engine.start('doudizhu', botIds, seed, effectiveDealer);

  const initialHands = state.hands.map(h => [...h]);
  const bottomCards = [...state.bottom];

  const session = {
    matchId,
    duplicateGroupId,
    seed,
    dealer: effectiveDealer,
    rotationIndex,
    duplicateMode,
    fixedLandlordSeat,
    memoryAssist,
    mirrorStandings,
    participants: participants.map((p, idx) => ({ ...p, seat: idx })),
    deal: {
      dealer: effectiveDealer,
      initialHands,
      bottomCards,
    },
    state,
    playHistory: [],
    turns: [],
    bombCount: 0,
    rocketCount: 0,
    highlights: [],
  };

  // Fixed-Landlord Duplicate Deals: force the designated seat to take landlord with fixedBidAmount
  if (fixedLandlordSeat !== null) {
    const actions = engine.legalActions(session.state);
    const bidAction = actions.find(a => a.type === 'bid' && a.amount === fixedBidAmount);
    if (!bidAction) {
      throw new Error(`Fixed landlord bid ${fixedBidAmount} not legal on initial state`);
    }
    stepSession(session, bidAction.id, {
      speech: '',
      telemetry: {
        telemetrySource: 'fixed_landlord_protocol',
        intentTag: `定庄复式 ${fixedBidAmount}分`,
        briefReason: '定庄复式协议锁定地主位',
        suspectThreats: [],
        candidates: [],
      },
      compliance: {
        attempts: 0,
        firstTryLegal: true,
        fallbackUsed: false,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        protocolForced: true,
      },
    });
  }

  return session;
}

/**
 * observe_v2(session, seat):
 * Fixes Bot Studio's card-counting amnesia while strictly preventing ANY leak of
 * other seats' private hands or RNG seed.
 */
export function observe_v2(session, seat) {
  const s = session.state;
  if (seat < 0 || seat > 2) throw new Error(`Invalid seat ${seat}`);
  const ownHand = [...s.hands[seat]];
  const ownHandLabels = ownHand.map(engine.pokerLabel);
  const legal = seat === s.current && !s.result ? engine.legalActions(s) : [];

  const remainingCardCounts = computeUnseenRankCounts(ownHand, s.played);
  const seatCardCounts = s.hands.map(h => h.length);
  const baseBid = s.bids.length ? Math.max(1, ...s.bids.map(b => b.amount)) : 0;

  const obs = {
    game: 'doudizhu',
    turn: s.turn,
    phase: s.phase,
    seat,
    botId: s.botIds[seat],
    role: getRole(s, seat),
    position: getDouZeroPosition(s, seat),
    landlordSeat: s.landlord,
    ownHandIds: ownHand,
    ownHandLabels,
    ownHandByRank: buildRankHistogram(ownHand),
    bottomCards: s.landlord !== null ? [...s.bottom] : [],
    bottomCardLabels: s.landlord !== null ? s.bottom.map(engine.pokerLabel) : [],
    bids: s.bids.map(b => ({ seat: b.seat, botId: s.botIds[b.seat], amount: b.amount })),
    playHistory: session.playHistory.map(h => ({ ...h })),
    ...(session.memoryAssist ? { remainingCardCounts } : {}),
    seatCardCounts,
    players: s.botIds.map((id, i) => ({
      seat: i,
      botId: id,
      displayName: session.participants[i]?.displayName || id,
      role: getRole(s, i),
      position: getDouZeroPosition(s, i),
      cardCount: s.hands[i].length,
      isSelf: i === seat,
    })),
    lastPlay: s.last
      ? {
          seat: s.last.seat,
          botId: s.botIds[s.last.seat],
          role: getRole(s, s.last.seat),
          cards: [...s.last.cards],
          cardLabels: s.last.cards.map(engine.pokerLabel),
          patternType: s.last.pattern.type,
          high: s.last.pattern.high,
          size: s.last.pattern.size,
          label: formatActionChinese({ type: 'play', cards: s.last.cards, pattern: s.last.pattern }),
        }
      : null,
    multiplier: s.multiplier,
    baseBid,
    bombCount: session.bombCount,
    rocketCount: session.rocketCount,
    legalActions: legal.map(a => ({
      id: a.id,
      type: a.type,
      ...(a.amount !== undefined ? { amount: a.amount } : {}),
      ...(a.cards ? { cards: [...a.cards], cardLabels: a.cards.map(engine.pokerLabel) } : {}),
      ...(a.pattern ? { patternType: a.pattern.type, high: a.pattern.high, size: a.pattern.size } : {}),
      label: a.label,
      chineseLabel: formatActionChinese(a),
    })),
  };

  assertNoLeak(obs, s, seat);
  return obs;
}

/**
 * Strict anti-leak verification: ensures observation JSON contains NO opponent hand arrays,
 * NO private bottom cards during bidding, and NO RNG seed.
 */
export function assertNoLeak(obs, state, seat) {
  if ('seed' in obs) throw new Error('LEAK_DETECTED: seed present in observation');
  if ('hands' in obs) throw new Error('LEAK_DETECTED: raw hands array present in observation');

  for (const p of obs.players || []) {
    if ('hand' in p || 'handIds' in p || 'cards' in p) {
      throw new Error(`LEAK_DETECTED: player ${p.seat} hand leaked in observation.players`);
    }
  }

  // During bidding, bottom cards are strictly hidden
  if (state.landlord === null) {
    if ((obs.bottomCards && obs.bottomCards.length > 0) || (obs.bottomCardLabels && obs.bottomCardLabels.length > 0)) {
      throw new Error('LEAK_DETECTED: bottomCards exposed before bidding completed');
    }
  }

  // Verify no hidden opponent card IDs appear in ownHandIds or playHistory
  const opponentHiddenCards = new Set();
  for (let i = 0; i < 3; i++) {
    if (i === seat) continue;
    for (const c of state.hands[i]) opponentHiddenCards.add(c);
  }
  for (const c of obs.ownHandIds || []) {
    if (opponentHiddenCards.has(c)) {
      throw new Error(`LEAK_DETECTED: opponent card ${c} found in ownHandIds`);
    }
  }
  const playedSet = new Set(state.played);
  for (const h of obs.playHistory || []) {
    for (const c of h.cards || []) {
      if (!playedSet.has(c)) {
        throw new Error(`LEAK_DETECTED: unplayed card ${c} found in playHistory`);
      }
      if (opponentHiddenCards.has(c)) {
        throw new Error(`LEAK_DETECTED: opponent hidden card ${c} found in playHistory`);
      }
    }
  }

  // Verify remainingCardCounts sum equals 54 - ownHand.length - played.length
  if (obs.remainingCardCounts) {
    const sum = Object.values(obs.remainingCardCounts).reduce((a, b) => a + b, 0);
    const expected = 54 - state.hands[seat].length - state.played.length;
    if (sum !== expected) {
      throw new Error(`CONSERVATION_ERROR: remainingCardCounts sum ${sum} != expected ${expected}`);
    }
  }
}

/**
 * Step the session by applying a legal actionId via Bot Studio's engine.cjs.
 * Records full God-view snapshot for canonical botstudio.arena-replay/1 export.
 */
export function stepSession(session, actionId, meta = {}) {
  const sBefore = session.state;
  const seat = sBefore.current;
  const phase = sBefore.phase;
  const roleBefore = getRole(sBefore, seat);
  const posBefore = getDouZeroPosition(sBefore, seat);
  const legal = engine.legalActions(sBefore);
  const chosenAction = legal.find(a => a.id === actionId);
  if (!chosenAction) {
    throw new Error(`Illegal actionId "${actionId}" for seat ${seat} at turn ${sBefore.turn}`);
  }

  const godViewBefore = {
    hands: sBefore.hands.map(h => [...h]),
    bottomCards: [...sBefore.bottom],
    landlordSeat: sBefore.landlord,
    multiplier: sBefore.multiplier,
    lastPlay: sBefore.last
      ? {
          seat: sBefore.last.seat,
          cards: [...sBefore.last.cards],
          patternType: sBefore.last.pattern.type,
        }
      : null,
    playedCount: sBefore.played.length,
    bombCount: session.bombCount,
    rocketCount: session.rocketCount,
  };

  const { state: sAfter, event } = engine.apply(sBefore, actionId);
  session.state = sAfter;

  if (chosenAction.type === 'play') {
    if (chosenAction.pattern?.type === 'bomb') session.bombCount++;
    if (chosenAction.pattern?.type === 'rocket') session.rocketCount++;
    session.playHistory.push({
      turn: sAfter.turn,
      seat,
      botId: sBefore.botIds[seat],
      role: roleBefore,
      position: posBefore,
      type: 'play',
      cards: [...chosenAction.cards],
      cardLabels: chosenAction.cards.map(engine.pokerLabel),
      pattern: chosenAction.pattern.type,
      label: formatActionChinese(chosenAction),
      multiplierAfter: sAfter.multiplier,
    });
  } else if (chosenAction.type === 'pass') {
    session.playHistory.push({
      turn: sAfter.turn,
      seat,
      botId: sBefore.botIds[seat],
      role: roleBefore,
      position: posBefore,
      type: 'pass',
      cards: [],
      cardLabels: [],
      pattern: 'pass',
      label: '不出',
      multiplierAfter: sAfter.multiplier,
    });
  }

  const turnRecord = {
    turn: sAfter.turn,
    seat,
    botId: sBefore.botIds[seat],
    role: phase === 'bid' ? (sAfter.landlord !== null && seat === sAfter.landlord ? 'landlord' : 'bidding') : roleBefore,
    position: phase === 'bid' ? 'bidding' : posBefore,
    phase,
    legalActionCount: legal.length,
    action: {
      id: chosenAction.id,
      type: chosenAction.type,
      ...(chosenAction.amount !== undefined ? { amount: chosenAction.amount } : {}),
      cards: chosenAction.cards ? [...chosenAction.cards] : [],
      pattern: chosenAction.pattern?.type || chosenAction.type,
      label: chosenAction.label,
      chineseLabel: formatActionChinese(chosenAction),
    },
    legalActionsSnapshot: phase === 'play'
      ? legal.map(a => ({
          id: a.id,
          type: a.type,
          cards: a.cards ? [...a.cards] : [],
          pattern: a.pattern?.type || a.type,
          label: formatActionChinese(a),
        }))
      : undefined,
    speech: typeof meta.speech === 'string' ? meta.speech.slice(0, 80) : '',
    godViewBefore,
    stateAfter: {
      hands: sAfter.hands.map(h => [...h]),
      handCounts: sAfter.hands.map(h => h.length),
      landlordSeat: sAfter.landlord,
      multiplier: sAfter.multiplier,
      bombCount: session.bombCount,
      rocketCount: session.rocketCount,
      remainingByRank: computeTableRemainingByRank(sAfter.played),
    },
    oracleEval: meta.oracleEval || null,
    cot: meta.cot || {
      source: meta.telemetry?.cotSource || 'model_cot_steps',
      steps: Array.isArray(meta.telemetry?.cotSteps) ? [...meta.telemetry.cotSteps] : [],
      rawReasoning: meta.telemetry?.rawReasoning ?? null,
    },
    telemetry: meta.telemetry || {
      telemetrySource: 'model_only',
      intentTag: '',
      briefReason: '',
      cotSource: 'model_cot_steps',
      cotSteps: [],
      rawReasoning: null,
      suspectThreats: [],
      candidates: [],
    },
    compliance: meta.compliance || {
      attempts: 1,
      firstTryLegal: true,
      fallbackUsed: false,
      latencyMs: 0,
      promptTokens: 0,
      completionTokens: 0,
    },
  };

  session.turns.push(turnRecord);
  return { state: sAfter, event, turnRecord };
}

/**
 * Compute settlement metadata matching Bot Studio engine.cjs settle() exact rules.
 */
export function computeSettlement(session, duplicateDeltaScores = null) {
  const s = session.state;
  if (!s.result) return null;
  const landlordSeat = s.landlord;
  const landlordBotId = s.botIds[landlordSeat];
  const landlordWon = s.result.winnerBotIds.includes(landlordBotId);
  const isSpring = landlordWon && s.playCounts.every((n, i) => i === landlordSeat || n === 0);
  const isAntiSpring = !landlordWon && s.playCounts[landlordSeat] <= 1;
  const baseBid = Math.max(1, ...s.bids.map(b => b.amount));

  return {
    landlordSeat,
    landlordId: landlordBotId,
    landlordWon,
    winnerBotIds: [...s.result.winnerBotIds],
    baseBid,
    multiplier: s.multiplier,
    bombCount: session.bombCount,
    rocketCount: session.rocketCount,
    isSpring,
    isAntiSpring,
    rawScores: { ...s.result.scores },
    duplicateDeltaScores: duplicateDeltaScores ? { ...duplicateDeltaScores } : { ...s.result.scores },
  };
}

/**
 * Export canonical botstudio.arena-replay/1 JSON payload.
 */
export function exportCanonicalReplay(session, {
  oracleSource = 'unscored',
  mirrorStandings = null,
  duplicateDeltaScores = null,
  highlights = null,
  winProbCurve = null,
  stripLegalSnapshots = true,
} = {}) {
  const turns = session.turns.map(t => {
    const copy = { ...t };
    if (stripLegalSnapshots) delete copy.legalActionsSnapshot;
    return copy;
  });

  return {
    schema: 'botstudio.arena-replay/1',
    game: 'doudizhu',
    rulesVersion: 'doudizhu/1',
    meta: {
      matchId: session.matchId,
      duplicateGroupId: session.duplicateGroupId,
      seed: session.seed,
      rotationIndex: session.rotationIndex,
      duplicateMode: session.duplicateMode,
      fixedLandlordSeat: session.fixedLandlordSeat,
      memoryAssist: session.memoryAssist,
      oracleSource,
      mirrorStandings: mirrorStandings || session.mirrorStandings || [],
    },
    participants: session.participants.map(p => ({
      seat: p.seat,
      id: p.id,
      botId: p.botId || `bot_${p.id}`,
      modelId: p.modelId || p.id,
      displayName: p.displayName || p.id,
      lab: p.lab || '',
      colorHex: p.colorHex || '#6366F1',
      logoKey: p.logoKey || 'generic',
    })),
    deal: {
      dealer: session.deal.dealer,
      initialHands: session.deal.initialHands.map(h => [...h]),
      bottomCards: [...session.deal.bottomCards],
    },
    turns,
    winProbCurve: winProbCurve || [],
    highlights: highlights || session.highlights || [],
    settlement: computeSettlement(session, duplicateDeltaScores),
  };
}

/**
 * Generate Duplicate Deals seat schedules:
 * - '3-rotation': [A,B,C], [B,C,A], [C,A,B] on identical seed & dealer=0
 * - 'fixed-landlord-mirror': each contender plays seat 0 (fixed landlord) vs [anchor1, anchor2]
 */
export function generateRotationSchedule(threeParticipants) {
  if (threeParticipants.length !== 3) throw new Error('3-rotation requires 3 participants');
  const [a, b, c] = threeParticipants;
  return [
    { rotationIndex: 0, participants: [a, b, c] },
    { rotationIndex: 1, participants: [b, c, a] },
    { rotationIndex: 2, participants: [c, a, b] },
  ];
}

export function generateFixedLandlordMirrorSchedule(contenders, anchors) {
  if (!Array.isArray(anchors) || anchors.length !== 2) {
    throw new Error('Fixed-landlord mirror requires exactly 2 anchor participants');
  }
  return contenders.map((contender, idx) => ({
    rotationIndex: idx,
    fixedLandlordSeat: 0,
    participants: [contender, anchors[0], anchors[1]],
  }));
}
