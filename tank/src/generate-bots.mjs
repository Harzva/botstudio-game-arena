// Generate 10 REAL Tank Trouble Code-as-Policy bots from 10 distinct live AI labs.
// Uses non-streaming Magpie (127.0.0.1:3425/v1) with max_tokens=12000 and reasoning_effort=low.
// Records exact provenance, promptHash, codeSha256, latency, and Z0 / Z1-SyntaxFix status
// in bots/manifest.json. Zero faked bots, zero logged credentials.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { TankMatchEngine } from './physics.mjs';
import { BotSandbox, staticCheckBotCode } from './sandbox.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOTS_DIR = path.resolve(__dirname, '../bots');
const LOGS_DIR = path.resolve(__dirname, '../logs');
const BOT_GEN_LOG_PATH = path.join(LOGS_DIR, 'bot_gen_calls.jsonl');
const MAGPIE_URL = 'http://127.0.0.1:3425/v1/chat/completions';

export const SYSTEM_PROMPT =
  'You are a world-class game AI engineer. Output ONLY clean, fast (<1ms/tick), compact (~100-160 lines) valid JavaScript inside one ```javascript code block.';

export const COMPETITOR_ROSTER = [
  {
    id: 'claude-opus-5.5',
    lab: 'Anthropic',
    displayName: 'Opus 5.5',
    fullName: 'Claude Opus 5.5',
    colorHex: '#D97706',
    logoKey: 'claude',
    routes: [
      { model: 'openrouter/anthropic/claude-opus-5.5', id: 'claude-opus-5.5', lab: 'Anthropic', displayName: 'Opus 5.5', fullName: 'Claude Opus 5.5', logoKey: 'claude' },
    ],
  },
  {
    id: 'gemini-4-hydrogen',
    lab: 'Google',
    displayName: 'Gemini 4 Hy',
    fullName: 'Gemini 4 Hydrogen',
    colorHex: '#2563EB',
    logoKey: 'gemini',
    routes: [
      { model: 'openrouter/~google/gemini-hydrogen-latest', id: 'gemini-4-hydrogen', lab: 'Google', displayName: 'Gemini 4 Hy', fullName: 'Gemini 4 Hydrogen', logoKey: 'gemini' },
    ],
  },
  {
    id: 'gpt-6.3-astra',
    lab: 'OpenAI',
    displayName: 'GPT-6.3',
    fullName: 'GPT-6.3 Astra',
    colorHex: '#10B981',
    logoKey: 'codex',
    routes: [
      { model: 'openrouter/openai/gpt-6.3-astra', id: 'gpt-6.3-astra', lab: 'OpenAI', displayName: 'GPT-6.3', fullName: 'GPT-6.3 Astra', logoKey: 'codex' },
    ],
  },
  {
    id: 'deepseek-flash',
    lab: 'DeepSeek',
    displayName: 'DS Flash',
    fullName: 'DeepSeek Flash',
    colorHex: '#6366F1',
    logoKey: 'deepseek',
    routes: [
      { model: 'deepseek/deepseek-v4-pro', id: 'deepseek-v4-pro', lab: 'DeepSeek', displayName: 'DS-V4 Pro', fullName: 'DeepSeek V4 Pro', logoKey: 'deepseek' },
      { model: 'deepseek/deepseek-flash', id: 'deepseek-flash', lab: 'DeepSeek', displayName: 'DS Flash', fullName: 'DeepSeek Flash', logoKey: 'deepseek' },
    ],
  },
  {
    id: 'qwen4-max',
    lab: 'Alibaba',
    displayName: 'Qwen4 Max',
    fullName: 'Qwen 4 Max',
    colorHex: '#EC4899',
    logoKey: 'qwen',
    routes: [
      { model: 'openrouter/qwen/qwen4-35b-a3b', id: 'qwen4-35b', lab: 'Alibaba', displayName: 'Qwen4 35B', fullName: 'Qwen 4 35B-A3B', logoKey: 'qwen' },
      { model: 'aliyun-token-plan/qwen4-max', id: 'qwen4-max', lab: 'Alibaba', displayName: 'Qwen4 Max', fullName: 'Qwen 4 Max', logoKey: 'qwen' },
    ],
  },
  {
    id: 'kimi-pro',
    lab: 'Moonshot',
    displayName: 'Kimi Pro',
    fullName: 'Kimi Pro (Moonshot)',
    colorHex: '#06B6D4',
    logoKey: 'kimi',
    routes: [
      { model: 'openrouter/~moonshotai/kimi-pro-latest', id: 'kimi-pro', lab: 'Moonshot', displayName: 'Kimi Pro', fullName: 'Kimi Pro (Moonshot)', logoKey: 'kimi' },
    ],
  },
  {
    id: 'glm-5.4',
    lab: 'Zhipu',
    displayName: 'GLM-5.4',
    fullName: 'GLM-5.4 (Zhipu)',
    colorHex: '#8B5CF6',
    logoKey: 'glm',
    routes: [
      { model: 'openrouter/z-ai/glm-5.4', id: 'glm-5.4', lab: 'Zhipu', displayName: 'GLM-5.4', fullName: 'GLM-5.4 (Zhipu)', logoKey: 'glm' },
      { model: 'aliyun-token-plan/glm-5.3', id: 'glm-5.3', lab: 'Zhipu', displayName: 'GLM-5.3', fullName: 'GLM-5.3 (Zhipu)', logoKey: 'glm' },
    ],
  },
  {
    id: 'step-5',
    lab: 'StepFun',
    displayName: 'Step-5',
    fullName: 'StepFun Step-5',
    colorHex: '#EF4444',
    logoKey: 'stepfun',
    routes: [
      { model: 'openrouter/stepfun/step-5', id: 'step-5', lab: 'StepFun', displayName: 'Step-5', fullName: 'StepFun Step-5', logoKey: 'stepfun' },
      { model: 'openrouter/amazon/ergo-1.0', id: 'amazon-ergo-1.0', lab: 'Amazon', displayName: 'Ergo 1.0', fullName: 'Amazon Ergo 1.0', logoKey: 'generic' },
      { model: 'openrouter/meta/muse-ember-1.1:free', id: 'muse-ember-1.1', lab: 'Meta', displayName: 'Muse 1.1', fullName: 'Meta Muse Ember 1.1', logoKey: 'meta' },
    ],
  },
  {
    id: 'mimo-v2.6',
    lab: 'Xiaomi',
    displayName: 'MiMo 2.6',
    fullName: 'Xiaomi MiMo v2.6 Flash',
    colorHex: '#F97316',
    logoKey: 'mimo',
    routes: [
      { model: 'openrouter/xiaomi/mimo-v2.6-flash-mopd', id: 'mimo-v2.6', lab: 'Xiaomi', displayName: 'MiMo 2.6', fullName: 'Xiaomi MiMo v2.6 Flash', logoKey: 'mimo' },
      { model: 'openrouter/inclusionai/ling-3.2-air', id: 'ling-3.2-air', lab: 'InclusionAI', displayName: 'Ling 3.2', fullName: 'InclusionAI Ling 3.2 Air', logoKey: 'generic' },
    ],
  },
  {
    id: 'solar-pro-4',
    lab: 'Upstage',
    displayName: 'Solar Pro 4',
    fullName: 'Upstage Solar Pro 4',
    colorHex: '#84CC16',
    logoKey: 'generic',
    routes: [
      { model: 'openrouter/upstage/solar-pro-4-contributor', id: 'solar-pro-4', lab: 'Upstage', displayName: 'Solar Pro 4', fullName: 'Upstage Solar Pro 4', logoKey: 'generic' },
    ],
  },
];

// Frozen identical prompt given to every competing lab (SHA-256 recorded in bots/manifest.json)
export const ARENA_PROMPT = `You are competing in a 10-player Tank Trouble Battle Royale ("AI 坦克大乱斗") running at 60 FPS in a deterministic Node 22 sandbox.
Write a single, self-contained, zero-dependency, compact (~100-180 lines) JavaScript ES module that exports \`decide(state)\` (and optional \`init(config)\`).

## Arena Physics & Rules
- Arena: 960 x 640 px, 12 x 8 maze grid (cellSize = 80, wallThickness = 8), dt = 1/60 s.
- Tank: circular radius = 14 px, barrelLength = 20 px, maxForwardSpeed = 150 px/s, maxReverseSpeed = 100 px/s, turnRate = 3.6 rad/s.
- Bullets: speed = 320 px/s, radius = 3.5 px, TTL = 7.0 s, bounce off walls up to 8 times!
- CRITICAL RULE: A bullet CAN kill its own shooter after bouncing (bounces >= 1) or after ageSec >= 0.18 s! NEVER shoot point-blank into a wall right in front of your barrel unless deliberately angling a safe ricochet shot.
- Normal ammo cap = 5 active bullets, fire cooldown = 0.25 s.
- Sudden Death Rampage (\`state.rampage.active === true\`, triggers when <= 2 tanks alive or timeSec >= 45 s): ammo cap lifted to 40, fire cooldown drops to 0.12 s, and internal maze walls collapse progressively!
- Pickups: \`rapid_fire\` (fast fire) and \`shield\` (absorbs 1 bullet hit).

## Exact Input State (\`state\`)
\`\`\`js
{
  tick: number, timeSec: number, rngSeed: number,
  rampage: { active: boolean, nextCollapseWallId: number | null, nextCollapseInSec: number | null },
  walls: Array<{ id: number, x1: number, y1: number, x2: number, y2: number, intact: boolean }>,
  self: { id: string, x: number, y: number, angle: number, ammoActive: number, fireCooldownSec: number, rapidFireSec: number, shieldCharges: number },
  enemies: Array<{ id: string, x: number, y: number, angle: number, alive: boolean }>,
  bullets: Array<{ id: string, ownerId: string, x: number, y: number, vx: number, vy: number, bounces: number, ageSec: number, ttlSec: number }>,
  pickups: Array<{ id: string, kind: 'rapid_fire' | 'shield', x: number, y: number }>
}
\`\`\`

## Required Output (\`decide(state)\`)
Return a plain object:
\`\`\`js
{
  move: -1 | 0 | 1,   // -1 reverse, 0 brake, 1 forward
  turn: -1 | 0 | 1,   // -1 CCW (left), 0 straight, 1 CW (right)
  shoot: boolean,
  // Optional lightweight telemetry when dodging bullets:
  telemetry?: {
    mode: 'evade' | 'hunt' | 'snipe' | 'roam' | 'pickup',
    intentLabel: string, // <= 16 chars
    horizonSec: 0.8,
    candidates?: Array<{
      action: { move: -1|0|1, turn: -1|0|1, shoot: boolean },
      label: string, points: Array<[number, number]>,
      lethal: boolean, minClearancePx: number, hitAt: [number, number] | null, chosen: boolean
    }>
  }
}
\`\`\`

## Strict Engineering & Performance Constraints
1. MUST execute in **< 1.0 ms per tick** (hard 10ms VM timeout, 3 strikes = TKO). Keep loops tight (O(walls + bullets), avoid nested O(walls^2) or heavy allocations per tick)!
2. Zero imports, zero \`require\`, zero \`process\`, zero \`eval\`, zero \`new Function\`, zero \`Date\`, zero \`Proxy\`, zero \`WebAssembly\`. Use only pure JS and \`Math\`.
3. Strategy goals:
   - Predict incoming bullets and dodge smoothly by scoring safe movement actions.
   - Navigate around maze walls cleanly (steer away from walls ahead so you never stall in corners).
   - Take clean line-of-sight shots AND angled 1-2 bounce bank shots off walls against enemies behind cover (always verifying your own shot won't immediately rebound into yourself!).
   - In Sudden Death (\`rampage.active\`), maintain aggressive evasive fire while dodging enemy bullet streams.

Keep the implementation crisp and compact (~100-180 lines). Output ONLY the complete JavaScript code inside a single \`\`\`javascript ... \`\`\` code block. No commentary outside the code block.`;

export const PROMPT_HASH = crypto.createHash('sha256').update(ARENA_PROMPT).digest('hex');

function extractJsCode(rawText) {
  const text = String(rawText || '').trim();
  const fenceRegex = /```(?:javascript|js|mjs)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  let best = '';
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    const candidate = match[1].trim();
    if (candidate.length > best.length) best = candidate;
  }
  if (best.length > 40) return best;

  const openFence = text.match(/```(?:javascript|js|mjs)?[ \t]*\r?\n?([\s\S]+)$/i);
  if (openFence && openFence[1].trim().length > 40) {
    return openFence[1].replace(/```\s*$/, '').trim();
  }
  if (/\b(?:export\s+)?function\s+decide\b|export\s+default\b/.test(text)) {
    return text.replace(/^```(?:javascript|js|mjs)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  }
  return '';
}

async function callMagpie(model, prompt, timeoutMs = 150000) {
  const t0 = performance.now();
  const isOpenRouter = model.startsWith('openrouter/');
  const isDeepSeek = model.startsWith('deepseek/');
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: prompt },
  ];
  const body = {
    model,
    stream: false,
    messages,
    temperature: 0.35,
    max_tokens: 6000,
    ...(isOpenRouter
      ? { reasoning: { enabled: false } }
      : isDeepSeek
        ? { thinking: { type: 'disabled' } }
        : { enable_thinking: false, thinking: { type: 'disabled' } }),
  };
  const res = await fetch(MAGPIE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const txt = await res.text();
  const latencyMs = Math.round(performance.now() - t0);
  if (!res.ok) {
    throw new Error(`Magpie HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const j = JSON.parse(txt);
  const msg = j.choices?.[0]?.message || {};
  const content = msg.content || '';
  const rawReasoning = msg.reasoning_content || msg.reasoning || null;
  if (!String(content).trim()) {
    throw new Error(`Empty content for ${model} (finish_reason=${j.choices?.[0]?.finish_reason})`);
  }
  return {
    messages,
    rawText: content,
    rawReasoning,
    resolvedModel: j.model || model,
    usage: j.usage || null,
    latencyMs,
    channel: 'magpie',
    route: model,
  };
}

async function smokeTestBot(botId, sourceCode) {
  if (!sourceCode || sourceCode.length < 40) {
    return { ok: false, error: 'Empty or too-short JavaScript output' };
  }
  const staticRes = staticCheckBotCode(sourceCode);
  if (!staticRes.ok) {
    return { ok: false, error: `Static policy violation: ${staticRes.violations.join(', ')}` };
  }

  const engine = new TankMatchEngine({
    seed: 123456,
    participants: [
      { id: botId, displayName: botId },
      { id: 'dummy1', displayName: 'Dummy1' },
      { id: 'dummy2', displayName: 'Dummy2' },
    ],
  });
  const sb = new BotSandbox({
    botId,
    sourceCode,
    config: engine.getStaticConfig(),
    vmTimeoutMs: 10,
    hardTimeoutMs: 50,
    maxStrikes: 3,
  });

  try {
    await sb.init();
    for (let i = 0; i < 120 && !engine.finished; i++) {
      const state = engine.buildWorldState(botId);
      const res = await sb.decide(state);
      if (res.tko) {
        return { ok: false, error: `TKO at tick ${i}: ${res.tkoReason} (${res.error || ''})` };
      }
      if (res.error && !res.strike) {
        return { ok: false, error: `Runtime error at tick ${i}: ${res.error}` };
      }
      engine.step({
        [botId]: res.decision,
        dummy1: { move: 1, turn: 0.3, shoot: i % 40 === 0 },
        dummy2: { move: 1, turn: -0.3, shoot: i % 50 === 0 },
      });
    }
    const stats = sb.getStats();
    if (stats.cpuStrikes >= 2) {
      return { ok: false, error: `Too slow (${stats.cpuStrikes} CPU strikes, avg ${stats.avgCpuMs}ms, p99 ${stats.p99CpuMs}ms)` };
    }
    if (stats.avgCpuMs > 3.0) {
      return { ok: false, error: `Avg CPU too high (${stats.avgCpuMs}ms/tick > 3.0ms)` };
    }
    return { ok: true, stats };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await sb.close();
  }
}

function scrubLocalPaths(val) {
  if (typeof val === 'string') {
    return val.replace(/\/(?:Users|Volumes)\/[^\s"'`<>)}\]]+/g, '<local_path>');
  }
  if (Array.isArray(val)) return val.map(scrubLocalPaths);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/authorization|api[_-]?key|token|cookie|secret|password/i.test(k) && !/tokens$/i.test(k)) continue;
      out[k] = scrubLocalPaths(v);
    }
    return out;
  }
  return val;
}

export function appendSanitizedBotGenLog(record) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const clean = scrubLocalPaths(record);
  fs.appendFileSync(BOT_GEN_LOG_PATH, JSON.stringify(clean) + '\n', 'utf8');
}

export function deriveUpstreamProvider(route, lab) {
  const r = String(route || '');
  if (r.startsWith('openrouter/')) return `Magpie → OpenRouter (${lab || 'Partner'})`;
  if (r.startsWith('deepseek/')) return 'Magpie → DeepSeek Direct';
  if (r.startsWith('aliyun-token-plan/')) return 'Magpie → Aliyun Token Plan';
  if (r.startsWith('teamroouter/')) return 'Magpie → TeamRouter';
  if (r.startsWith('agy-subagent:')) return 'Antigravity Ultra CLI (0-API)';
  if (r.startsWith('codex-cli')) return 'Codex CLI';
  return 'Magpie Gateway';
}

function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const promptTokens = Number(u.prompt_tokens ?? u.promptTokens ?? 0) || 0;
  const completionTokens = Number(u.completion_tokens ?? u.completionTokens ?? 0) || 0;
  const totalTokens = Number(u.total_tokens ?? u.totalTokens ?? (promptTokens + completionTokens)) || 0;
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) return null;
  return { promptTokens, completionTokens, totalTokens };
}

function mergeUsage(a, b) {
  const ua = normalizeUsage(a);
  const ub = normalizeUsage(b);
  if (!ua && !ub) return null;
  const promptTokens = (ua?.promptTokens || 0) + (ub?.promptTokens || 0);
  const completionTokens = (ua?.completionTokens || 0) + (ub?.completionTokens || 0);
  const totalTokens = (ua?.totalTokens || 0) + (ub?.totalTokens || 0);
  return { promptTokens, completionTokens, totalTokens };
}

async function tryRouteWithRepair(routeCfg) {
  const resp = await callMagpie(routeCfg.model, ARENA_PROMPT);
  const z0Usage = normalizeUsage(resp.usage);
  resp.usage = z0Usage;
  let code = extractJsCode(resp.rawText);
  let smoke = await smokeTestBot(routeCfg.id, code);
  appendSanitizedBotGenLog({
    timestamp: new Date().toISOString(),
    botId: routeCfg.id,
    lab: routeCfg.lab,
    pass: 'Z0',
    route: routeCfg.model,
    resolvedModel: resp.resolvedModel,
    upstreamProvider: deriveUpstreamProvider(routeCfg.model, routeCfg.lab),
    promptHash: PROMPT_HASH,
    messages: resp.messages,
    rawResponse: resp.rawText,
    rawReasoning: resp.rawReasoning,
    codeSha256: code ? crypto.createHash('sha256').update(code).digest('hex') : null,
    latencyMs: resp.latencyMs,
    usage: z0Usage,
    smokeOk: smoke.ok,
    ...(smoke.ok ? {} : { smokeError: smoke.error }),
  });
  let evalMode = 'Z0';
  let repairAttempts = 0;
  let z0FailureReason = null;

  if (!smoke.ok) {
    if (!code || code.length < 40) {
      throw new Error(`No JS extracted (${smoke.error})`);
    }
    repairAttempts = 1;
    z0FailureReason = smoke.error;
    console.warn(`[gen] ${routeCfg.id} (${routeCfg.model}) failed Z0 smoke (${smoke.error}) — running 1 repair pass...`);
    const repairPrompt = `Your previous Tank Trouble bot JavaScript failed our Node 22 sandbox smoke test with this exact error:
\`${smoke.error}\`

Here was your code:
\`\`\`javascript
${code}
\`\`\`

Fix the bug/performance issue (MUST run in < 1.0 ms/tick with zero imports/require/process/eval/Function/Date, export \`decide(state)\`) and return the complete fixed JavaScript inside one \`\`\`javascript ... \`\`\` code block.`;

    const repairResp = await callMagpie(routeCfg.model, repairPrompt);
    const z1Usage = normalizeUsage(repairResp.usage);
    const repairedCode = extractJsCode(repairResp.rawText);
    const repairSmoke = await smokeTestBot(routeCfg.id, repairedCode);
    appendSanitizedBotGenLog({
      timestamp: new Date().toISOString(),
      botId: routeCfg.id,
      lab: routeCfg.lab,
      pass: 'Z1-SyntaxFix',
      route: routeCfg.model,
      resolvedModel: repairResp.resolvedModel,
      upstreamProvider: deriveUpstreamProvider(routeCfg.model, routeCfg.lab),
      promptHash: PROMPT_HASH,
      messages: repairResp.messages,
      rawResponse: repairResp.rawText,
      rawReasoning: repairResp.rawReasoning,
      codeSha256: repairedCode ? crypto.createHash('sha256').update(repairedCode).digest('hex') : null,
      latencyMs: repairResp.latencyMs,
      usage: z1Usage,
      smokeOk: repairSmoke.ok,
      ...(repairSmoke.ok ? {} : { smokeError: repairSmoke.error }),
    });
    if (!repairSmoke.ok) {
      throw new Error(`Z1 repair also failed: ${repairSmoke.error}`);
    }
    code = repairedCode;
    smoke = repairSmoke;
    evalMode = 'Z1-SyntaxFix';
    resp.latencyMs += repairResp.latencyMs;
    resp.usage = mergeUsage(resp.usage, z1Usage);
  }

  return { resp, code, smoke, evalMode, repairAttempts, z0FailureReason };
}

async function generateOneBot(entry) {
  const errors = [];
  for (let i = 0; i < entry.routes.length; i++) {
    const routeCfg = entry.routes[i];
    console.log(`[gen] Trying ${routeCfg.id} (${routeCfg.lab}) route[${i}]=${routeCfg.model}...`);
    try {
      const out = await tryRouteWithRepair(routeCfg);
      const filePath = path.join(BOTS_DIR, `${routeCfg.id}.mjs`);
      fs.writeFileSync(filePath, out.code + '\n', 'utf8');
      const codeSha256 = crypto.createHash('sha256').update(out.code).digest('hex');

      console.log(
        `[gen] OK ${routeCfg.id} (${routeCfg.fullName}) | mode=${out.evalMode} | model=${out.resp.resolvedModel} | latency=${out.resp.latencyMs}ms | avgCpu=${out.smoke.stats.avgCpuMs}ms | nativeTel=${out.smoke.stats.telemetryNative} | bytes=${out.code.length}`
      );

      return {
        id: routeCfg.id,
        lab: routeCfg.lab,
        displayName: routeCfg.displayName,
        fullName: routeCfg.fullName,
        colorHex: entry.colorHex,
        logoKey: routeCfg.logoKey,
        file: `bots/${routeCfg.id}.mjs`,
        channel: out.resp.channel,
        route: out.resp.route,
        upstreamProvider: deriveUpstreamProvider(out.resp.route, routeCfg.lab),
        resolvedModel: out.resp.resolvedModel,
        swappedToFallback: i > 0,
        ...(errors.length > 0 ? { priorRouteErrors: errors } : {}),
        evalMode: out.evalMode,
        repairAttempts: out.repairAttempts,
        ...(out.z0FailureReason ? { z0FailureReason: out.z0FailureReason.slice(0, 200) } : {}),
        codeSha256,
        codeBytes: out.code.length,
        latencyMs: out.resp.latencyMs,
        usage: out.resp.usage || null,
        smokeStats: {
          avgCpuMs: out.smoke.stats.avgCpuMs,
          p99CpuMs: out.smoke.stats.p99CpuMs,
          cpuStrikes: out.smoke.stats.cpuStrikes,
          telemetryNative: out.smoke.stats.telemetryNative,
        },
        generatedAt: new Date().toISOString(),
      };
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 220);
      errors.push(`${routeCfg.model} -> ${msg}`);
      console.warn(`[gen] Route[${i}] failed for ${routeCfg.id}: ${msg}`);
    }
  }
  throw new Error(`All routes failed for ${entry.id}: ${errors.join(' | ')}`);
}

async function main() {
  fs.mkdirSync(BOTS_DIR, { recursive: true });
  const manifestPath = path.join(BOTS_DIR, 'manifest.json');
  const existingManifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : null;
  const existingById = new Map((existingManifest?.bots || []).map((b) => [b.id, b]));
  const forceAll = process.argv.includes('--force');

  const resultsMap = new Map(existingById);

  function saveManifest() {
    const orderIdx = new Map();
    COMPETITOR_ROSTER.forEach((slot, i) => {
      orderIdx.set(slot.id, i);
      for (const r of slot.routes) orderIdx.set(r.id, i);
    });
    const bots = [...resultsMap.values()].sort((a, b) => (orderIdx.get(a.id) ?? 99) - (orderIdx.get(b.id) ?? 99));
    const manifest = {
      schema: 'botstudio.arena-bots/1',
      game: 'tank-battle-royale',
      promptHash: PROMPT_HASH,
      generatedAt: new Date().toISOString(),
      count: bots.length,
      bots,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }

  const queue = [...COMPETITOR_ROSTER];
  const failures = [];
  const concurrency = 6;

  async function worker() {
    while (queue.length > 0) {
      const entry = queue.shift();
      // Check if any route ID of this slot is already verified on disk
      let reused = false;
      if (!forceAll) {
        for (const r of entry.routes) {
          const existing = existingById.get(r.id);
          const existingFile = path.join(BOTS_DIR, `${r.id}.mjs`);
          if (existing && fs.existsSync(existingFile)) {
            const check = await smokeTestBot(r.id, fs.readFileSync(existingFile, 'utf8'));
            if (check.ok) {
              console.log(`[gen] Reusing verified live bot ${r.id} (${existing.resolvedModel}, ${existing.evalMode})`);
              resultsMap.set(r.id, existing);
              reused = true;
              break;
            }
          }
        }
      }
      if (reused) continue;

      try {
        const record = await generateOneBot(entry);
        resultsMap.set(record.id, record);
        saveManifest();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[gen] FAILED ${entry.id}: ${msg}`);
        failures.push({ id: entry.id, error: msg });
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  saveManifest();

  console.log(`\n[gen] Completed ${resultsMap.size}/${COMPETITOR_ROSTER.length} real lab bots -> ${manifestPath}`);
  if (failures.length > 0) {
    console.error('[gen] Failures:', JSON.stringify(failures, null, 2));
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[gen] FATAL:', err);
    process.exit(1);
  });
}
