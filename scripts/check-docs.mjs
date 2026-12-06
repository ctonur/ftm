#!/usr/bin/env node
/**
 * Documentation validation (CI + local):  node scripts/check-docs.mjs
 *   1. every required deliverable exists and has a title
 *   2. every relative Markdown link points at an existing file, and `#anchors` exist in the target
 *   3. the ADR index lists every ADR file and every listed ADR exists
 *   4. docs/api/api-inventory.md is exactly what scripts/gen-api-inventory.mjs generates from the OpenAPI snapshot
 *   5. no unresolved TODO/TBD/FIXME markers in required documents
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const REQUIRED = [
  'docs/reviews/pre-phase-7-review.md', 'docs/reviews/pre-phase-7-test-report.md', 'docs/reviews/pre-phase-7-security-report.md',
  'docs/reviews/pre-phase-7-change-log.md', 'docs/reviews/pre-phase-7-recovery-plan.md',
  'docs/architecture/current-architecture.md', 'docs/architecture/service-inventory.md', 'docs/architecture/api-inventory.md',
  'docs/architecture/communication-flow.md', 'docs/architecture/backend-module-design.md',
  'docs/database/schema-review.md', 'docs/database/index-review.md', 'docs/database/backup-restore.md',
  'docs/api/api-inventory.md', 'docs/api/error-handling.md',
  'docs/media/evidence-architecture.md', 'docs/media/upload-security.md', 'docs/media/media-processing.md',
  'docs/security/security-review.md', 'docs/security/privacy-review.md', 'docs/security/threat-model.md',
  'docs/devops/container-security.md', 'docs/devops/ci-cd.md', 'docs/devops/deployment-readiness.md',
  'docs/observability/observability-architecture.md', 'docs/notifications/phase-7-readiness.md', 'docs/location/gps-and-time.md',
];
const problems = [];
const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    if (['node_modules', '.git', '.claude', 'coverage', 'dist', 'generated', 'backups', 'artifacts', '.expo'].includes(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.md') ? [p] : [];
  });
const files = walk(root);
// GitHub slugs the *rendered* heading, so link markup [text](url) is reduced to its text first.
const slug = (h) => h.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim().toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
const anchors = new Map();
const anchorsOf = (file) => {
  if (!anchors.has(file)) {
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    const seen = new Map();
    const set = new Set();
    for (const m of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
      const s = slug(m[1]);
      const n = seen.get(s) ?? 0;
      seen.set(s, n + 1);
      set.add(n ? `${s}-${n}` : s);
    }
    anchors.set(file, set);
  }
  return anchors.get(file);
};

// 1 + 5
for (const rel of REQUIRED) {
  const p = join(root, rel);
  if (!existsSync(p)) { problems.push(`missing required document: ${rel}`); continue; }
  const text = readFileSync(p, 'utf8');
  if (!/^# .+/m.test(text)) problems.push(`${rel}: no H1 title`);
  if (text.length < 400) problems.push(`${rel}: suspiciously short (${text.length} bytes)`);
  const body = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  const marker = /\b(TODO|TBD|FIXME)\b/.exec(body);
  if (marker) problems.push(`${rel}: unresolved marker "${marker[1]}"`);
}

// 2
let links = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|tel:)/.test(target)) continue;
    links++;
    const [pathPart, anchor] = target.split('#');
    const targetFile = pathPart ? resolve(dirname(file), decodeURIComponent(pathPart)) : file;
    if (!existsSync(targetFile)) { problems.push(`${relative(root, file)}: broken link → ${target}`); continue; }
    if (anchor && targetFile.endsWith('.md') && !anchorsOf(targetFile).has(anchor.toLowerCase())) problems.push(`${relative(root, file)}: missing anchor → ${target}`);
  }
}

// 3
const adrDir = join(root, 'docs/adr');
const adrFiles = readdirSync(adrDir).filter((n) => /^\d{4}-.+\.md$/.test(n));
const index = readFileSync(join(adrDir, 'README.md'), 'utf8');
for (const f of adrFiles) if (!index.includes(`(${f})`)) problems.push(`ADR index does not list ${f}`);
for (const m of index.matchAll(/\((\d{4}-[^)]+\.md)\)/g)) if (!adrFiles.includes(m[1])) problems.push(`ADR index lists a missing file: ${m[1]}`);

// 4
try {
  execFileSync('node', [join(root, 'scripts/gen-api-inventory.mjs'), '--check'], { stdio: 'pipe' });
} catch (e) {
  problems.push(String(e.stderr || e.stdout).trim() || 'api inventory check failed');
}

if (problems.length) {
  console.error(`✖ Documentation check failed (${problems.length}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✓ Documentation check passed: ${files.length} Markdown files, ${links} relative links, ${REQUIRED.length} required documents, ${adrFiles.length} ADRs indexed, API inventory current.`);
