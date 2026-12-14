import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_AUDIT_LOG_PATH = path.resolve(__dirname, '..', 'logs', 'api_calls.jsonl');

const SENSITIVE_KEY_RE =
  /^(authorization|proxy-authorization|x-api-key|api[-_]?key|cookie|set-cookie|secret|access[-_]?token|refresh[-_]?token|private[-_]?key|password|passwd|credential|session[-_]?id)$/i;

const SECRET_PATTERNS = [
  { name: 'bearer_token', re: new RegExp('B' + 'earer\\s+[A-Za-z0-9._\\-]{12,}', 'gi'), replacement: 'Token [REDACTED]' },
  { name: 'openai_like_key', re: new RegExp('\\b' + 's' + 'k-(?:proj-|or-v1-)?[A-Za-z0-9_\\-]{16,}\\b', 'g'), replacement: '[REDACTED_KEY]' },
  { name: 'google_api_key', re: new RegExp('\\b' + 'A' + 'Iza[0-9A-Za-z_\\-]{25,}\\b', 'g'), replacement: '[REDACTED_KEY]' },
  { name: 'github_token', re: new RegExp('\\b' + 'g' + 'h[pousr]_[A-Za-z0-9]{20,}\\b', 'g'), replacement: '[REDACTED_KEY]' },
  { name: 'anthropic_key', re: new RegExp('\\b' + 's' + 'k-ant-[A-Za-z0-9_\\-]{16,}\\b', 'g'), replacement: '[REDACTED_KEY]' },
];

const EMAIL_RE = new RegExp('\\b[A-Za-z0-9._%+\\-]+' + '@' + '[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}\\b', 'g');
const LOCAL_PATH_RE = new RegExp('(?:\\/' + 'Users' + '\\/[^\\s"\'`<>)}\\]\\r\\n]+|\\/' + 'Volumes' + '\\/[^\\s"\'`<>)}\\]\\r\\n]+)', 'g');

export function inferProviderRoute(modelId) {
  if (!modelId || typeof modelId !== 'string') return 'unknown';
  const parts = modelId.split('/');
  if (parts[0] === 'openrouter' && parts.length >= 2) {
    return `openrouter/${parts[1].replace(/^~/, '')}`;
  }
  return parts[0] || 'unknown';
}

export function sanitizeText(input) {
  if (typeof input !== 'string') return input;
  let out = input;
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]');
  out = out.replace(LOCAL_PATH_RE, '[LOCAL_PATH]');
  return out;
}

export function sanitizeAuditValue(value, depth = 0) {
  if (depth > 16 || value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeAuditValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      if (k === 'headers' && v && typeof v === 'object') {
        const cleanHeaders = {};
        for (const [hk, hv] of Object.entries(v)) {
          if (SENSITIVE_KEY_RE.test(hk)) continue;
          cleanHeaders[hk] = sanitizeAuditValue(hv, depth + 1);
        }
        clean[k] = cleanHeaders;
        continue;
      }
      clean[k] = sanitizeAuditValue(v, depth + 1);
    }
    return clean;
  }
  return String(value);
}

/**
 * Scan serialized text for secrets, emails, or private local absolute paths.
 * Returns { ok, secretHits, emailHits, pathLeakHits, findings }.
 */
export function scanForPrivacyLeaks(text) {
  const findings = [];
  let secretHits = 0;
  let emailHits = 0;
  let pathLeakHits = 0;

  if (typeof text !== 'string') {
    return { ok: true, secretHits: 0, emailHits: 0, pathLeakHits: 0, findings: [] };
  }

  for (const { name, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    const matches = text.match(re);
    if (matches?.length) {
      secretHits += matches.length;
      findings.push({ kind: name, count: matches.length });
    }
  }

  // Raw auth header value check
  const authHeaderRe = /"(?:authorization|x-api-key|cookie|set-cookie)"\s*:/gi;
  const authMatches = text.match(authHeaderRe);
  if (authMatches?.length) {
    secretHits += authMatches.length;
    findings.push({ kind: 'sensitive_header_key', count: authMatches.length });
  }

  EMAIL_RE.lastIndex = 0;
  const emailMatches = text.match(EMAIL_RE);
  if (emailMatches?.length) {
    emailHits += emailMatches.length;
    findings.push({ kind: 'email', count: emailMatches.length });
  }

  LOCAL_PATH_RE.lastIndex = 0;
  const pathMatches = text.match(LOCAL_PATH_RE);
  if (pathMatches?.length) {
    pathLeakHits += pathMatches.length;
    findings.push({ kind: 'local_path', count: pathMatches.length });
  }

  return {
    ok: secretHits === 0 && emailHits === 0 && pathLeakHits === 0,
    secretHits,
    emailHits,
    pathLeakHits,
    findings,
  };
}

/**
 * Append a sanitized API call record to doudizhu/logs/api_calls.jsonl (or custom path).
 */
export function appendApiCallLog(record, logPath = process.env.DDZ_AUDIT_LOG_PATH || DEFAULT_AUDIT_LOG_PATH) {
  const sanitized = sanitizeAuditValue({
    timestamp: new Date().toISOString(),
    ...record,
  });
  const dir = path.dirname(logPath);
  fs.mkdirSync(dir, { recursive: true });
  const line = JSON.stringify(sanitized);
  fs.appendFileSync(logPath, `${line}\n`, 'utf-8');
  return sanitized;
}
