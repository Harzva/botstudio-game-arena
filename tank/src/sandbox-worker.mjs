// Hardened Sandbox Worker for Node 22 worker_threads
// Runs untrusted bot code inside vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
// and parses all incoming state JSON INSIDE the VM realm to block constructor.constructor RCE escapes.

import { parentPort, workerData } from 'node:worker_threads';
import vm from 'node:vm';

const VM_TIMEOUT_MS = Number(workerData?.vmTimeoutMs) || 10;

/**
 * Convert simple ESM export declarations into VM-compatible assignments so real LLM-authored
 * ESM bots (`export function init`, `export function decide`, `export default { init, decide }`)
 * execute cleanly inside a zero-import vm.Script without touching the host module loader.
 */
function transformBotSourceForVm(source) {
  let code = String(source || '');
  // Strip leading/trailing code fences if accidentally present
  code = code.replace(/^```(?:javascript|js|mjs)?\s*/i, '').replace(/\s*```\s*$/, '');
  // Convert `export default` -> `var __default_export__ =`
  code = code.replace(/\bexport\s+default\b/g, 'var __default_export__ =');
  // Convert `export async function` / `export function` -> `function`
  code = code.replace(/\bexport\s+(?:async\s+)?function\s+/g, 'function ');
  // Convert `export const/let/var` -> `const/let/var`
  code = code.replace(/\bexport\s+(const|let|var)\s+/g, '$1 ');
  // Convert `export { a, b }` -> comment out (functions are already in scope)
  code = code.replace(/\bexport\s*\{[^}]*\}\s*;?/g, '');

  return `
(function() {
"use strict";
const __exports__ = Object.create(null);
${code}
if (typeof __default_export__ !== 'undefined' && __default_export__ !== null) {
  if (typeof __default_export__ === 'function') {
    __exports__.decide = __default_export__;
  } else if (typeof __default_export__ === 'object') {
    if (typeof __default_export__.init === 'function') __exports__.init = __default_export__.init;
    if (typeof __default_export__.decide === 'function') __exports__.decide = __default_export__.decide;
  }
}
if (!__exports__.init && typeof init === 'function') __exports__.init = init;
if (!__exports__.decide && typeof decide === 'function') __exports__.decide = decide;
return __exports__;
})();
`;
}

/**
 * Sanitize optional telemetry emitted by a bot to prevent oversized replay JSON or invalid shapes.
 */
function sanitizeTelemetry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (typeof raw.mode === 'string') out.mode = raw.mode.slice(0, 16);
  if (typeof raw.intentLabel === 'string') out.intentLabel = raw.intentLabel.slice(0, 28);
  if (typeof raw.horizonSec === 'number' && Number.isFinite(raw.horizonSec)) {
    out.horizonSec = Math.max(0.2, Math.min(1.5, raw.horizonSec));
  }
  if (raw.defaultPathRisk && typeof raw.defaultPathRisk === 'object') {
    out.defaultPathRisk = {
      lethal: Boolean(raw.defaultPathRisk.lethal),
      hitInSec:
        typeof raw.defaultPathRisk.hitInSec === 'number' && Number.isFinite(raw.defaultPathRisk.hitInSec)
          ? Math.round(raw.defaultPathRisk.hitInSec * 100) / 100
          : null,
      ...(typeof raw.defaultPathRisk.hitBulletId === 'string'
        ? { hitBulletId: raw.defaultPathRisk.hitBulletId.slice(0, 24) }
        : {}),
    };
  }
  if (Array.isArray(raw.candidates) && raw.candidates.length > 0) {
    const cleanCands = [];
    for (let i = 0; i < Math.min(12, raw.candidates.length); i++) {
      const c = raw.candidates[i];
      if (!c || typeof c !== 'object' || !Array.isArray(c.points) || c.points.length < 2) continue;
      const pts = [];
      for (let j = 0; j < Math.min(16, c.points.length); j++) {
        const pt = c.points[j];
        if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          pts.push([Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10]);
        }
      }
      if (pts.length < 2) continue;
      cleanCands.push({
        action: {
          move: Math.max(-1, Math.min(1, Math.round(Number(c.action?.move) || 0))),
          turn: Math.max(-1, Math.min(1, Math.round(Number(c.action?.turn) || 0))),
          shoot: Boolean(c.action?.shoot),
        },
        label: typeof c.label === 'string' ? c.label.slice(0, 20) : `路线${i + 1}`,
        points: pts,
        lethal: Boolean(c.lethal),
        minClearancePx:
          typeof c.minClearancePx === 'number' && Number.isFinite(c.minClearancePx)
            ? Math.round(c.minClearancePx * 10) / 10
            : 0,
        hitAt:
          Array.isArray(c.hitAt) && Number.isFinite(c.hitAt[0]) && Number.isFinite(c.hitAt[1])
            ? [Math.round(c.hitAt[0] * 10) / 10, Math.round(c.hitAt[1] * 10) / 10]
            : null,
        chosen: Boolean(c.chosen),
      });
    }
    if (cleanCands.length > 0) out.candidates = cleanCands;
  }
  if (raw.aimRay && typeof raw.aimRay === 'object' && Array.isArray(raw.aimRay.points)) {
    const pts = [];
    for (let j = 0; j < Math.min(12, raw.aimRay.points.length); j++) {
      const pt = raw.aimRay.points[j];
      if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        pts.push([Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10]);
      }
    }
    if (pts.length >= 2) {
      out.aimRay = {
        targetId: typeof raw.aimRay.targetId === 'string' ? raw.aimRay.targetId.slice(0, 32) : '',
        bounces: Math.max(0, Math.min(8, Math.round(Number(raw.aimRay.bounces) || 0))),
        points: pts,
      };
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

// Create null-prototype VM context with code generation from strings and wasm disabled!
const sandboxGlobals = Object.create(null);
const context = vm.createContext(sandboxGlobals, {
  name: `tank-bot-${workerData?.botId || 'unknown'}`,
  codeGeneration: {
    strings: false,
    wasm: false,
  },
});

// Harden inside the VM realm itself: deterministic Math.random, remove Date, block eval/Function
vm.runInContext(
  `
(function() {
  let __rngState = 0x12345678;
  globalThis.__setRngSeed__ = function(s) {
    __rngState = (s >>> 0) || 0x9e3779b9;
  };
  Math.random = function() {
    let x = __rngState;
    x ^= (x << 13) >>> 0;
    x ^= (x >>> 17) >>> 0;
    x ^= (x << 5) >>> 0;
    __rngState = x >>> 0;
    return __rngState / 4294967296;
  };
  try { delete globalThis.Date; } catch {}
  try { delete globalThis.WebAssembly; } catch {}
  try { delete globalThis.SharedArrayBuffer; } catch {}
  try { delete globalThis.Atomics; } catch {}
  globalThis.__parseAndCallInit__ = function(configJson) {
    if (typeof globalThis.__botInit__ === 'function') {
      const cfg = JSON.parse(configJson);
      globalThis.__botInit__(cfg);
    }
  };
  globalThis.__parseAndCallDecide__ = function(stateJson) {
    const st = JSON.parse(stateJson);
    if (typeof st.rngSeed === 'number') globalThis.__setRngSeed__(st.rngSeed);
    const res = globalThis.__botDecide__(st);
    return JSON.stringify(res === undefined || res === null ? { move: 0, turn: 0, shoot: false } : res);
  };
})();
`,
  context,
  { timeout: 100 }
);

// Load and compile bot source inside VM
try {
  const transformed = transformBotSourceForVm(workerData.sourceCode);
  const script = new vm.Script(transformed, { filename: `${workerData.botId || 'bot'}.mjs` });
  const exportsObj = script.runInContext(context, { timeout: Math.max(50, VM_TIMEOUT_MS * 5) });

  // Bind functions inside the VM realm without copying host objects
  context.__loadedExports__ = exportsObj;
  const hasDecide = vm.runInContext(
    `
    globalThis.__botInit__ = (__loadedExports__ && typeof __loadedExports__.init === 'function') ? __loadedExports__.init : null;
    globalThis.__botDecide__ = (__loadedExports__ && typeof __loadedExports__.decide === 'function') ? __loadedExports__.decide : null;
    delete globalThis.__loadedExports__;
    typeof globalThis.__botDecide__ === 'function';
    `,
    context,
    { timeout: 50 }
  );

  if (!hasDecide) {
    throw new Error('Bot module did not export a decide(state) function');
  }

  // Run init(config) if provided
  if (workerData.configJson) {
    context.__pendingJson__ = workerData.configJson;
    vm.runInContext(
      `
      (function() {
        const __j = globalThis.__pendingJson__;
        delete globalThis.__pendingJson__;
        globalThis.__parseAndCallInit__(__j);
      })();
      `,
      context,
      { timeout: Math.max(50, VM_TIMEOUT_MS * 5) }
    );
  }

  parentPort.postMessage({ type: 'ready' });
} catch (err) {
  parentPort.postMessage({
    type: 'init_error',
    error: err instanceof Error ? err.message : String(err),
  });
}

// Reusable compiled script for per-tick decide invocation (zero re-compile overhead)
const decideScript = new vm.Script(
  `
  (function() {
    const __j = globalThis.__pendingJson__;
    delete globalThis.__pendingJson__;
    return globalThis.__parseAndCallDecide__(__j);
  })();
  `,
  { filename: 'vm-tick-dispatch.js' }
);

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'decide') return;
  const startNs = process.hrtime.bigint();
  try {
    // Only a pure primitive string crosses into the VM realm!
    context.__pendingJson__ = String(msg.stateJson);
    const outJson = decideScript.runInContext(context, { timeout: VM_TIMEOUT_MS });
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;

    let parsed = null;
    try {
      parsed = JSON.parse(String(outJson));
    } catch {
      parsed = { move: 0, turn: 0, shoot: false };
    }

    const move = Math.max(-1, Math.min(1, Number(parsed?.move) || 0));
    const turn = Math.max(-1, Math.min(1, Number(parsed?.turn) || 0));
    const shoot = Boolean(parsed?.shoot);
    const telemetry = sanitizeTelemetry(parsed?.telemetry);

    parentPort.postMessage({
      type: 'decision',
      reqId: msg.reqId,
      ok: true,
      elapsedMs,
      decision: {
        move,
        turn,
        shoot,
        ...(telemetry ? { telemetry } : {}),
      },
    });
  } catch (err) {
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    parentPort.postMessage({
      type: 'decision',
      reqId: msg.reqId,
      ok: false,
      elapsedMs,
      error: err instanceof Error ? err.message : String(err),
      decision: { move: 0, turn: 0, shoot: false },
    });
  }
});
