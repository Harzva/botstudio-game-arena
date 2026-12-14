import { formatActionChinese } from './engine-wrapper.mjs';
import { appendApiCallLog, inferProviderRoute } from './audit-logger.mjs';

export const MAGPIE_BASE_URL = process.env.MAGPIE_BASE_URL || 'http://127.0.0.1:3425/v1';

/**
 * 1-token preflight check against local Magpie gateway.
 * Verifies live upstream reachability & credit before launching tournament games.
 */
export async function preflightModel(modelId, { timeoutMs = 15000 } = {}) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${MAGPIE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 16,
        temperature: 0,
      }),
    });
    const latencyMs = Date.now() - t0;
    const raw = await res.text();
    if (!res.ok) {
      return { ok: false, modelId, status: res.status, latencyMs, error: raw.slice(0, 240) };
    }
    const json = JSON.parse(raw);
    const content = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.message?.reasoning_content ?? '';
    return {
      ok: true,
      modelId,
      resolvedModel: json.model || modelId,
      latencyMs,
      sample: String(content).trim().slice(0, 40),
    };
  } catch (err) {
    return {
      ok: false,
      modelId,
      latencyMs: Date.now() - t0,
      error: err?.name === 'AbortError' ? `timeout ${timeoutMs}ms` : String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildSystemPrompt() {
  return [
    '你是顶级竞技斗地主（Dou Di Zhu）AI选手，正在参加复式锦标赛。',
    '你只能看到自己的手牌、已公开的底牌（叫分结束后）、完整公开出牌历史、各座位剩余张数和当前合法动作列表。',
    '绝对不要臆造未在合法动作列表中的牌型或 actionId。',
    '必须只输出单个合法 JSON 对象，禁止输出 markdown 代码块外的多余文字，格式严格为：',
    '{"actionId":"a0","tag":"4到12字战术标签","cotSteps":["记牌:≤18字判断","权衡:≤18字牌型对比","决策:≤18字最终选择"],"briefReason":"不超过24字中文理由","speech":"可选0到18字牌桌短评"}',
  ].join('\n');
}

function summarizeHistory(playHistory, maxItems = 18) {
  if (!playHistory || !playHistory.length) return '尚无出牌记录';
  const tail = playHistory.slice(-maxItems);
  const prefix = playHistory.length > maxItems ? `(已省略前${playHistory.length - maxItems}手，完整已出牌已计入记牌器)\n` : '';
  return (
    prefix +
    tail
      .map(h => `#${h.turn} 座位${h.seat}(${h.role === 'landlord' ? '地主' : '农民'}): ${h.label}`)
      .join('\n')
  );
}

function formatRemainingCounts(counts) {
  if (!counts) return '';
  const order = ['BJ', 'SJ', '2', 'A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3'];
  const nameMap = { BJ: '大王', SJ: '小王' };
  return order
    .filter(k => (counts[k] || 0) > 0)
    .map(k => `${nameMap[k] || k}:${counts[k]}`)
    .join(' ');
}

function buildUserPrompt(obs) {
  const roleZh =
    obs.phase === 'bid'
      ? '叫分阶段'
      : obs.position === 'landlord'
      ? '地主(1v2单核攻坚)'
      : obs.position === 'landlord_down'
      ? '地主下家农民(走牌位，与上家配合)'
      : '地主上家农民(顶牌位，阻止地主过小牌并护送下家)';

  const seatSummary = obs.players
    .map(
      p =>
        `座位${p.seat}[${p.role === 'landlord' ? '地主' : p.role === 'farmer' ? (p.position === 'landlord_down' ? '下家农' : '上家农') : '待定'}]${p.isSelf ? '(你)' : ''}: 剩${p.cardCount}张`
    )
    .join(' | ');

  // Cap legal action display cleanly if huge (rarely > 80, keep all <= 120)
  const actionsList = obs.legalActions
    .map(a => `${a.id}: ${a.chineseLabel || formatActionChinese(a)}`)
    .join('\n');

  const lines = [
    `【第 ${obs.turn + 1} 回合 · ${obs.phase === 'bid' ? '叫分' : '出牌'}】`,
    `你的座位: ${obs.seat} | 角色: ${roleZh} | 当前底分: ${obs.baseBid || '未定'} | 当前倍数: ${obs.multiplier}x`,
    `三家余牌: ${seatSummary}`,
    `你的手牌(${obs.ownHandLabels.length}张): ${obs.ownHandLabels.join(' ')}`,
  ];

  if (obs.bottomCardLabels && obs.bottomCardLabels.length) {
    lines.push(`已公开底牌: ${obs.bottomCardLabels.join(' ')}`);
  }
  if (obs.bids && obs.bids.length) {
    lines.push(`叫分记录: ${obs.bids.map(b => `座位${b.seat}:${b.amount ? b.amount + '分' : '不叫'}`).join(', ')}`);
  }
  if (obs.lastPlay) {
    lines.push(
      `上家有效出牌(需管上或不出): 座位${obs.lastPlay.seat}(${obs.lastPlay.role === 'landlord' ? '地主' : '农民'}) 打出 ${obs.lastPlay.label} [${obs.lastPlay.cardLabels.join(' ')}]`
    );
  } else if (obs.phase === 'play') {
    lines.push('当前你拥有自由出牌权（首出，必须出牌不可不出）。');
  }
  if (obs.remainingCardCounts) {
    lines.push(`外面未知剩余牌(不含你手牌): ${formatRemainingCounts(obs.remainingCardCounts)}`);
  }
  if (obs.phase === 'play') {
    lines.push(`近期出牌历史:\n${summarizeHistory(obs.playHistory)}`);
  }
  lines.push(`可选合法动作(必须从中选一个 actionId):\n${actionsList}`);
  lines.push('请直接返回纯 JSON（cotSteps 为 3 条简短中文推理步骤，每条 ≤18 字）：{"actionId":"...","tag":"...","cotSteps":["...","...","..."],"briefReason":"...","speech":"..."}');
  return lines.join('\n');
}

function extractJsonObject(text) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  // Try direct parse
  try {
    return JSON.parse(trimmed);
  } catch {}
  // Strip markdown fence
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {}
  }
  // Find balanced JSON object containing actionId
  const idx = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (idx >= 0 && last > idx) {
    const slice = trimmed.slice(idx, last + 1);
    try {
      return JSON.parse(slice);
    } catch {}
  }
  // Fallback regex extraction if model emitted key-value text with valid actionId
  const idMatch = trimmed.match(/"actionId"\s*:\s*"(a\d+)"/i);
  if (idMatch) {
    const tagMatch = trimmed.match(/"tag"\s*:\s*"([^"]{1,24})"/);
    const reasonMatch = trimmed.match(/"briefReason"\s*:\s*"([^"]{1,60})"/);
    const speechMatch = trimmed.match(/"speech"\s*:\s*"([^"]{0,40})"/);
    return {
      actionId: idMatch[1],
      tag: tagMatch ? tagMatch[1] : '',
      briefReason: reasonMatch ? reasonMatch[1] : '',
      speech: speechMatch ? speechMatch[1] : '',
    };
  }
  return null;
}

function extractNativeReasoning(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim()) {
    return msg.reasoning_content.trim();
  }
  if (typeof msg.reasoning === 'string' && msg.reasoning.trim()) {
    return msg.reasoning.trim();
  }
  if (Array.isArray(msg.reasoning_details)) {
    const parts = msg.reasoning_details
      .map(d => (typeof d?.text === 'string' ? d.text : typeof d?.summary === 'string' ? d.summary : ''))
      .filter(Boolean);
    if (parts.length) return parts.join('\n').trim();
  }
  return null;
}

function normalizeCotSteps(rawSteps, tag, briefReason) {
  const cleaned = [];
  if (Array.isArray(rawSteps)) {
    for (const s of rawSteps) {
      const t = String(s || '').replace(/\s+/g, ' ').trim();
      if (t) cleaned.push(t.slice(0, 24));
      if (cleaned.length >= 4) break;
    }
  }
  if (cleaned.length >= 2) return cleaned;
  // Derive strictly from model's own returned briefReason/tag (never invent new claims)
  if (briefReason) {
    const segs = briefReason
      .split(/[，,。；;、]/)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 3);
    for (const seg of segs) {
      if (cleaned.length < 3) cleaned.push(seg.slice(0, 24));
    }
  }
  if (!cleaned.length && tag) cleaned.push(tag.slice(0, 24));
  return cleaned;
}

async function callMagpieChat(modelId, messages, {
  timeoutMs = 45000,
  maxTokens = 2048,
  temperature = 0.2,
  reasoningEffort = null,
} = {}) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = {
      model: modelId,
      messages,
      max_tokens: maxTokens,
      temperature,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };
    const res = await fetch(`${MAGPIE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    const latencyMs = Date.now() - t0;
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${raw.slice(0, 200)}`);
    }
    const json = JSON.parse(raw);
    const msg = json.choices?.[0]?.message || {};
    const rawReasoning = extractNativeReasoning(msg);
    const content = typeof msg.content === 'string' && msg.content.trim()
      ? msg.content
      : '';
    return {
      ok: true,
      content,
      rawReasoning,
      resolvedModel: json.model || modelId,
      latencyMs,
      promptTokens: json.usage?.prompt_tokens || 0,
      completionTokens: json.usage?.completion_tokens || 0,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? `timeout ${timeoutMs}ms` : String(err?.message || err),
      latencyMs: Date.now() - t0,
      promptTokens: 0,
      completionTokens: 0,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Request a legal Dou Di Zhu decision from a real LLM via local Magpie.
 * - Strictly 0 hidden-card leakage (uses observe_v2 output only).
 * - Strict bounded 1-retry on malformed JSON or illegal actionId.
 * - ZERO silent fallback: if both attempts fail, throws LLMDecisionError (or marks compliance failure explicitly).
 */
export async function requestLLMDecision(modelId, obs, {
  timeoutMs = 55000,
  maxTokens = 4096,
  temperature = 0.2,
  reasoningEffort = null,
  allowDeterministicFallbackOnDoubleFault = false,
  matchId = null,
  enableAuditLog = true,
  auditLogPath = undefined,
} = {}) {
  const legalIds = new Set(obs.legalActions.map(a => a.id));
  if (legalIds.size === 0) {
    throw new Error('No legal actions available');
  }

  if (obs.legalActions.length === 1) {
    const only = obs.legalActions[0];
    return {
      actionId: only.id,
      tag: only.type === 'pass' ? '要不起被迫过牌' : '唯一合法动作',
      briefReason: '场上仅有一项合法动作',
      speech: '',
      rawReasoning: null,
      cotSteps: [only.type === 'pass' ? '无更大牌型可管，被动过牌' : '仅剩唯一合法动作'],
      cotSource: 'forced_single_action',
      telemetrySource: 'forced_single_action',
      compliance: {
        attempts: 0,
        firstTryLegal: true,
        fallbackUsed: false,
        forcedSingleAction: true,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
      },
    };
  }

  const sysPrompt = buildSystemPrompt();
  const userPrompt = buildUserPrompt(obs);

  let totalLatencyMs = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let lastError = '';
  let lastRaw = '';

  const messages = [
    { role: 'system', content: sysPrompt },
    { role: 'user', content: userPrompt },
  ];

  for (let attempt = 1; attempt <= 2; attempt++) {
    const attemptEffort =
      attempt === 2 && /reasoning|cut at its length|empty reply/i.test(lastError)
        ? 'none'
        : reasoningEffort;
    const attemptMaxTokens = attempt === 2 ? Math.max(maxTokens, 6144) : maxTokens;
    const resp = await callMagpieChat(modelId, messages, {
      timeoutMs,
      maxTokens: attemptMaxTokens,
      temperature,
      reasoningEffort: attemptEffort,
    });
    totalLatencyMs += resp.latencyMs;
    totalPromptTokens += resp.promptTokens;
    totalCompletionTokens += resp.completionTokens;

    if (!resp.ok) {
      lastError = resp.error;
    } else {
      lastRaw = resp.content;
      const parsed = extractJsonObject(resp.content);
      const actionId = parsed?.actionId ? String(parsed.actionId).trim() : '';
      if (actionId && legalIds.has(actionId)) {
        const tag = String(parsed.tag || '').trim().slice(0, 16) || '战术出牌';
        const briefReason = String(parsed.briefReason || '').trim().slice(0, 48);
        const speech = String(parsed.speech || '').trim().slice(0, 36);
        const rawReasoning = resp.rawReasoning || null;
        const cotSteps = normalizeCotSteps(parsed.cotSteps, tag, briefReason);
        const cotSource = rawReasoning ? 'native_reasoning' : 'model_cot_steps';
        const chosenObj = obs.legalActions.find(a => a.id === actionId);
        if (enableAuditLog) {
          try {
            appendApiCallLog(
              {
                matchId,
                turn: obs.turn + 1,
                seat: obs.seat,
                role: obs.role,
                phase: obs.phase,
                modelId,
                resolvedModel: resp.resolvedModel,
                providerRoute: inferProviderRoute(modelId),
                attempt,
                messages,
                rawResponse: resp.content,
                rawReasoning,
                cotSource,
                cotSteps,
                speech,
                action: chosenObj
                  ? { id: chosenObj.id, type: chosenObj.type, cards: chosenObj.cards || [], label: chosenObj.chineseLabel || chosenObj.label }
                  : { id: actionId },
                legalActionCount: obs.legalActions.length,
                latencyMs: resp.latencyMs,
                promptTokens: resp.promptTokens,
                completionTokens: resp.completionTokens,
                totalTokens: (resp.promptTokens || 0) + (resp.completionTokens || 0),
                ok: true,
              },
              auditLogPath
            );
          } catch {}
        }
        return {
          actionId,
          tag,
          briefReason,
          speech,
          rawReasoning,
          cotSteps,
          cotSource,
          resolvedModel: resp.resolvedModel,
          telemetrySource: 'model',
          compliance: {
            attempts: attempt,
            firstTryLegal: attempt === 1,
            fallbackUsed: false,
            latencyMs: totalLatencyMs,
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
          },
        };
      }
      lastError = parsed
        ? `非法 actionId "${actionId}"，必须严格属于 [${[...legalIds].slice(0, 12).join(', ')}${legalIds.size > 12 ? ', ...' : ''}]`
        : `未解析到合法 JSON 对象，原始输出片段: ${String(resp.content).slice(0, 100)}`;
    }

    if (enableAuditLog) {
      try {
        appendApiCallLog(
          {
            matchId,
            turn: obs.turn + 1,
            seat: obs.seat,
            role: obs.role,
            phase: obs.phase,
            modelId,
            resolvedModel: resp.resolvedModel || modelId,
            providerRoute: inferProviderRoute(modelId),
            attempt,
            messages,
            rawResponse: resp.ok ? resp.content : '',
            rawReasoning: resp.rawReasoning || null,
            cotSource: resp.rawReasoning ? 'native_reasoning' : 'error',
            cotSteps: [],
            speech: '',
            action: null,
            legalActionCount: obs.legalActions.length,
            latencyMs: resp.latencyMs,
            promptTokens: resp.promptTokens,
            completionTokens: resp.completionTokens,
            totalTokens: (resp.promptTokens || 0) + (resp.completionTokens || 0),
            ok: false,
            error: lastError,
          },
          auditLogPath
        );
      } catch {}
    }

    if (attempt === 1) {
      messages.push({ role: 'assistant', content: lastRaw || '{}' });
      messages.push({
        role: 'user',
        content: `上次回复无效（原因: ${lastError}）。这是唯一一次重试机会，请严格只输出纯 JSON，actionId 必须是合法列表之一（如 "${obs.legalActions[0].id}"）：{"actionId":"a0","tag":"修正出牌","cotSteps":["记牌判断","牌型权衡","锁定合法动作"],"briefReason":"..."}`,
      });
    }
  }

  // Strict zero silent fallback by default
  if (!allowDeterministicFallbackOnDoubleFault) {
    const err = new Error(`MODEL_DOUBLE_FAULT(${modelId}): ${lastError}`);
    err.code = 'MODEL_DOUBLE_FAULT';
    err.compliance = {
      attempts: 2,
      firstTryLegal: false,
      fallbackUsed: false,
      doubleFault: true,
      latencyMs: totalLatencyMs,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      error: lastError,
    };
    throw err;
  }

  // Explicit, transparently recorded compliance-fault fallback (ONLY if caller opts in; never silent!)
  const passAction = obs.legalActions.find(a => a.type === 'pass') || obs.legalActions[0];
  return {
    actionId: passAction.id,
    tag: '双次违规判罚保底',
    briefReason: `合规判罚: ${lastError.slice(0, 28)}`,
    speech: '',
    telemetrySource: 'compliance_fault_fallback',
    compliance: {
      attempts: 2,
      firstTryLegal: false,
      fallbackUsed: true,
      doubleFault: true,
      error: lastError,
      latencyMs: totalLatencyMs,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
    },
  };
}
