#!/usr/bin/env node
/**
 * Trafik Gözü – lightweight secret scanner (no external dependencies).
 *
 * Scans files that git would commit (tracked + untracked, minus .gitignore) for:
 *   1. Forbidden files (.env, private keys, keystores)
 *   2. High-signal secret patterns (private keys, cloud keys, JWTs, tokens)
 *   3. Non-placeholder values for sensitive keys in *.example / config files
 *
 * Exit code 1 on any finding. Intended for local use and CI (Phase 1: run manually
 * via `npm run check:secrets`). For deeper scanning, run gitleaks in CI later.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);

const FORBIDDEN_FILES = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$)[^/]+$/,
  /\.(pem|key|p12|pfx|jks|keystore|mobileprovision)$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa)$/,
  /google-services\.json$/,
  /GoogleService-Info\.plist$/,
];

const PATTERNS = [
  ['private key block', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['OpenAI/Anthropic-style key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['connection string with password', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:(?!\$\{|CHANGE_ME|<)[^@\s]{4,}@/i],
];

// KEY=value lines where KEY looks sensitive and value is not an obvious placeholder.
const SENSITIVE_ASSIGNMENT = /^\s*([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*=\s*(.+?)\s*$/;
const PLACEHOLDER = /^(?:CHANGE_ME|changeme|<.*>|\$\{.*\}|""|''|)$/;

const SKIP = [/^package-lock\.json$/, /(^|\/)node_modules\//, /\.(png|jpe?g|gif|webp|ttf|otf|woff2?|ico|hbc)$/i];
const MAX_BYTES = 1024 * 1024;

const findings = [];

for (const rel of files) {
  if (SKIP.some((re) => re.test(rel))) continue;
  if (FORBIDDEN_FILES.some((re) => re.test(rel))) {
    findings.push(`${rel}: forbidden file type must not be committed`);
    continue;
  }
  const abs = path.join(root, rel);
  let text;
  try {
    if (statSync(abs).size > MAX_BYTES) continue;
    text = readFileSync(abs, 'utf8');
  } catch {
    continue;
  }
  if (rel === 'scripts/check-secrets.mjs') continue; // contains the patterns themselves

  text.split(/\r?\n/).forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      if (re.test(line)) findings.push(`${rel}:${i + 1}: possible ${name}`);
    }
    const m = SENSITIVE_ASSIGNMENT.exec(line);
    if (m && !PLACEHOLDER.test(m[2]) && /(^|\/)(\.env\.example|[^/]*\.env[^/]*|[^/]*\.(ya?ml|properties|ini|conf))$/.test(rel)) {
      findings.push(`${rel}:${i + 1}: ${m[1]} has a non-placeholder value`);
    }
  });
}

if (findings.length) {
  console.error(`✖ Secret scan failed (${findings.length} finding(s)):`);
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`✓ Secret scan passed (${files.length} files checked).`);
