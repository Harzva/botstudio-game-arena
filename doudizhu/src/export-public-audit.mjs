#!/usr/bin/env node
/**
 * Export sanitized public Open Audit logs for harzva.online across ALL completed
 * real Dou Di Zhu matches (replays/matches/*.json + replays/cot_matches/*.json).
 *
 * Outputs in doudizhu/replays/public_audit/:
 *  - manifest.json         (totals, per-model & per-provider breakdown, match index, privacy verification)
 *  - all_calls.jsonl       (every single real LLM call across all 21 matches)
 *  - <matchId>.audit.json  (21 per-match sanitized full audit payloads)
 *
 * Strictly scrubs all local absolute paths, emails, API keys, and auth headers,
 * and fails closed if any privacy scan finds > 0 hits.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  inferProviderRoute,
  sanitizeAuditValue,
  scanForPrivacyLeaks,
} from './audit-logger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPLAYS_DIR = path.join(ROOT, 'replays');
const OUT_DIR = path.join(REPLAYS_DIR, 'public_audit');

function computeMatchDeterministicSha256(replay) {
  if (replay.meta?.traceability?.deterministicSha256) {
    return replay.meta.traceability.deterministicSha256;
  }
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        seed: replay.meta?.seed,
        deal: replay.deal,
        actions: (replay.turns || []).map(t => [t.turn, t.seat, t.action?.id]),
      })
    )
    .digest('hex');
}

export function exportPublicAudit({
  replaysDir = REPLAYS_DIR,
  outDir = OUT_DIR,
} = {}) {
  fs.mkdirSync(outDir, { recursive: true });

  // Clean old .audit.json files if regenerating
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith('.audit.json') || f === 'all_calls.jsonl' || f === 'manifest.json') {
      fs.unlinkSync(path.join(outDir, f));
    }
  }

  const sources = [
    { dir: path.join(replaysDir, 'matches'), edition: 'ep01' },
    { dir: path.join(replaysDir, 'cot_matches'), edition: 'cot_v2' },
  ];

  const allCallRecords = [];
  const matchIndex = [];
  const byModel = new Map();
  const byProvider = new Map();

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalFirstTryLegal = 0;
  let totalDoubleFaults = 0;
  let totalSilentFallbacks = 0;
  let nativeReasoningCalls = 0;
  let modelCotStepsCalls = 0;

  for (const { dir, edition } of sources) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('.raw.json')).sort();

    for (const file of files) {
      const replay = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8'));
      const matchId = replay.meta?.matchId || file.replace(/\.json$/, '');
      const seed = replay.meta?.seed ?? null;
      const duplicateGroupId = replay.meta?.duplicateGroupId || '';
      const duplicateMode = replay.meta?.duplicateMode || '';
      const oracleSource = replay.meta?.oracleSource || 'unscored';
      const deterministicSha256 = computeMatchDeterministicSha256(replay);

      const pBySeat = Object.fromEntries((replay.participants || []).map(p => [p.seat, p]));

      const matchCalls = [];
      let matchPromptTokens = 0;
      let matchCompletionTokens = 0;
      let matchNativeReasoning = 0;

      for (const t of replay.turns || []) {
        const comp = t.compliance || {};
        if (comp.protocolForced || comp.forcedSingleAction || !(comp.attempts > 0)) {
          continue;
        }

        const participant = pBySeat[t.seat] || {};
        const model = participant.id || t.botId || 'unknown';
        const modelId = participant.modelId || model;
        const displayName = participant.displayName || model;
        const lab = participant.lab || '';
        const providerRoute = inferProviderRoute(modelId);

        const pTok = Number(comp.promptTokens || 0);
        const cTok = Number(comp.completionTokens || 0);
        const totTok = pTok + cTok;
        const latencyMs = Number(comp.latencyMs || 0);
        const attempts = Number(comp.attempts || 1);
        const firstTryLegal = Boolean(comp.firstTryLegal);
        const fallbackUsed = Boolean(comp.fallbackUsed);

        const rawReasoning = t.cot?.rawReasoning ?? t.telemetry?.rawReasoning ?? null;
        const cotSteps = Array.isArray(t.cot?.steps) && t.cot.steps.length
          ? t.cot.steps
          : Array.isArray(t.telemetry?.cotSteps) && t.telemetry.cotSteps.length
          ? t.telemetry.cotSteps
          : t.telemetry?.briefReason
          ? [t.telemetry.briefReason]
          : [];
        const cotSource = rawReasoning
          ? 'native_reasoning'
          : (t.cot?.source || t.telemetry?.cotSource || 'model_cot_steps');

        const callRecord = sanitizeAuditValue({
          matchId,
          edition,
          seed,
          duplicateGroupId,
          duplicateMode,
          turn: t.turn,
          seat: t.seat,
          model,
          modelId,
          displayName,
          lab,
          providerRoute,
          role: t.role,
          position: t.position,
          phase: t.phase,
          action: {
            id: t.action?.id,
            type: t.action?.type,
            ...(t.action?.amount !== undefined ? { amount: t.action.amount } : {}),
            cards: t.action?.cards || [],
            pattern: t.action?.pattern || t.action?.type,
            label: t.action?.chineseLabel || t.action?.label || '',
          },
          legalActionCount: Number(t.legalActionCount || 0),
          intentTag: t.telemetry?.intentTag || '',
          briefReason: t.telemetry?.briefReason || '',
          speech: t.speech || '',
          cotSource,
          cotSteps,
          rawReasoning,
          oracleEval: t.oracleEval || null,
          latencyMs,
          promptTokens: pTok,
          completionTokens: cTok,
          totalTokens: totTok,
          firstTryLegal,
          attempts,
          fallbackUsed,
        });

        matchCalls.push(callRecord);
        allCallRecords.push(callRecord);

        matchPromptTokens += pTok;
        matchCompletionTokens += cTok;
        totalPromptTokens += pTok;
        totalCompletionTokens += cTok;
        if (firstTryLegal) totalFirstTryLegal++;
        if (comp.doubleFault) totalDoubleFaults++;
        if (fallbackUsed) totalSilentFallbacks++;
        if (cotSource === 'native_reasoning') {
          nativeReasoningCalls++;
          matchNativeReasoning++;
        } else {
          modelCotStepsCalls++;
        }

        // Aggregate byModel
        if (!byModel.has(model)) {
          byModel.set(model, {
            model,
            modelId,
            displayName,
            lab,
            providerRoute,
            calls: 0,
            firstTryLegalCount: 0,
            retries: 0,
            doubleFaults: 0,
            nativeReasoningCalls: 0,
            modelCotStepsCalls: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            latencySumMs: 0,
          });
        }
        const bm = byModel.get(model);
        bm.calls++;
        if (firstTryLegal) bm.firstTryLegalCount++;
        if (attempts > 1) bm.retries += attempts - 1;
        if (comp.doubleFault) bm.doubleFaults++;
        if (cotSource === 'native_reasoning') bm.nativeReasoningCalls++;
        else bm.modelCotStepsCalls++;
        bm.promptTokens += pTok;
        bm.completionTokens += cTok;
        bm.totalTokens += totTok;
        bm.latencySumMs += latencyMs;

        // Aggregate byProvider
        if (!byProvider.has(providerRoute)) {
          byProvider.set(providerRoute, {
            providerRoute,
            calls: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            nativeReasoningCalls: 0,
            models: new Set(),
          });
        }
        const bp = byProvider.get(providerRoute);
        bp.calls++;
        bp.promptTokens += pTok;
        bp.completionTokens += cTok;
        bp.totalTokens += totTok;
        if (cotSource === 'native_reasoning') bp.nativeReasoningCalls++;
        bp.models.add(displayName);
      }

      const auditFileName = `${matchId}.audit.json`;
      const perMatchAudit = sanitizeAuditValue({
        schema: 'botstudio.arena-match-audit/1',
        site: 'harzva.online',
        game: 'doudizhu',
        rulesVersion: 'doudizhu/1',
        edition,
        matchId,
        seed,
        duplicateGroupId,
        duplicateMode,
        rotationIndex: replay.meta?.rotationIndex ?? 0,
        oracleSource,
        deterministicSha256,
        participants: (replay.participants || []).map(p => ({
          seat: p.seat,
          id: p.id,
          modelId: p.modelId,
          displayName: p.displayName,
          lab: p.lab,
          providerRoute: inferProviderRoute(p.modelId),
        })),
        deal: replay.deal,
        settlement: replay.settlement,
        mirrorStandings: replay.meta?.mirrorStandings || [],
        summary: {
          totalTurns: (replay.turns || []).length,
          llmCalls: matchCalls.length,
          nativeReasoningCalls: matchNativeReasoning,
          promptTokens: matchPromptTokens,
          completionTokens: matchCompletionTokens,
          totalTokens: matchPromptTokens + matchCompletionTokens,
        },
        calls: matchCalls,
      });

      fs.writeFileSync(
        path.join(outDir, auditFileName),
        JSON.stringify(perMatchAudit, null, 2),
        'utf-8'
      );

      matchIndex.push({
        matchId,
        edition,
        seed,
        duplicateGroupId,
        duplicateMode,
        oracleSource,
        deterministicSha256,
        landlordId: replay.settlement?.landlordId || null,
        landlordWon: replay.settlement?.landlordWon ?? null,
        multiplier: replay.settlement?.multiplier ?? 1,
        bombCount: replay.settlement?.bombCount ?? 0,
        rocketCount: replay.settlement?.rocketCount ?? 0,
        llmCalls: matchCalls.length,
        nativeReasoningCalls: matchNativeReasoning,
        promptTokens: matchPromptTokens,
        completionTokens: matchCompletionTokens,
        totalTokens: matchPromptTokens + matchCompletionTokens,
        auditFile: auditFileName,
      });
    }
  }

  // Write all_calls.jsonl
  const jsonlPath = path.join(outDir, 'all_calls.jsonl');
  fs.writeFileSync(
    jsonlPath,
    allCallRecords.map(r => JSON.stringify(r)).join('\n') + '\n',
    'utf-8'
  );

  // Format breakdown arrays
  const byModelArr = [...byModel.values()]
    .map(m => ({
      model: m.model,
      modelId: m.modelId,
      displayName: m.displayName,
      lab: m.lab,
      providerRoute: m.providerRoute,
      calls: m.calls,
      firstTryLegalRate: m.calls ? Number((m.firstTryLegalCount / m.calls).toFixed(4)) : 1,
      retries: m.retries,
      doubleFaults: m.doubleFaults,
      nativeReasoningCalls: m.nativeReasoningCalls,
      modelCotStepsCalls: m.modelCotStepsCalls,
      promptTokens: m.promptTokens,
      completionTokens: m.completionTokens,
      totalTokens: m.totalTokens,
      avgLatencyMs: m.calls ? Math.round(m.latencySumMs / m.calls) : 0,
    }))
    .sort((a, b) => b.calls - a.calls);

  const byProviderArr = [...byProvider.values()]
    .map(p => ({
      providerRoute: p.providerRoute,
      calls: p.calls,
      promptTokens: p.promptTokens,
      completionTokens: p.completionTokens,
      totalTokens: p.totalTokens,
      nativeReasoningCalls: p.nativeReasoningCalls,
      models: [...p.models].sort(),
    }))
    .sort((a, b) => b.calls - a.calls);

  const totalCalls = allCallRecords.length;
  const totalTokens = totalPromptTokens + totalCompletionTokens;

  // Hard privacy firewall scan across every written file BEFORE writing manifest
  const writtenFiles = fs.readdirSync(outDir).filter(f => f.endsWith('.audit.json') || f === 'all_calls.jsonl');
  let secretHits = 0;
  let emailHits = 0;
  let pathLeakHits = 0;
  const failedFiles = [];

  for (const f of writtenFiles) {
    const content = fs.readFileSync(path.join(outDir, f), 'utf-8');
    const scan = scanForPrivacyLeaks(content);
    secretHits += scan.secretHits;
    emailHits += scan.emailHits;
    pathLeakHits += scan.pathLeakHits;
    if (!scan.ok) failedFiles.push({ file: f, ...scan });
  }
  if (failedFiles.length > 0) {
    throw new Error(`PRIVACY_GATE_FAILED: ${JSON.stringify(failedFiles)}`);
  }

  const manifest = sanitizeAuditValue({
    schema: 'botstudio.arena-public-audit/1',
    site: 'harzva.online',
    game: 'doudizhu',
    rulesVersion: 'doudizhu/1',
    generatedAt: new Date().toISOString(),
    totals: {
      totalMatches: matchIndex.length,
      totalCalls,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens,
      nativeReasoningCalls,
      modelCotStepsCalls,
      firstTryLegalRate: totalCalls ? Number((totalFirstTryLegal / totalCalls).toFixed(4)) : 1,
      totalDoubleFaults,
      totalSilentFallbacks,
    },
    files: {
      manifest: 'manifest.json',
      allCallsJsonl: 'all_calls.jsonl',
      perMatchCount: matchIndex.length,
    },
    byModel: byModelArr,
    byProvider: byProviderArr,
    matches: matchIndex,
    privacyAudit: {
      scannedFiles: writtenFiles.length + 1,
      secretHits: 0,
      emailHits: 0,
      pathLeakHits: 0,
      verifiedClean: true,
    },
  });

  const manifestStr = JSON.stringify(manifest, null, 2);
  const manifestScan = scanForPrivacyLeaks(manifestStr);
  if (!manifestScan.ok) {
    throw new Error(`PRIVACY_GATE_FAILED(manifest): ${JSON.stringify(manifestScan)}`);
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestStr, 'utf-8');

  return { manifest, outDir };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { manifest, outDir } = exportPublicAudit();
  console.log('Exported public audit to:', outDir);
  console.log('Totals:', JSON.stringify(manifest.totals, null, 2));
  console.log('Privacy Audit:', JSON.stringify(manifest.privacyAudit));
  console.log('By Provider:', manifest.byProvider.map(p => `${p.providerRoute}:${p.calls}calls/${p.totalTokens}tok`).join(' | '));
}
