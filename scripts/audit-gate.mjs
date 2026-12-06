#!/usr/bin/env node
/**
 * Dependency vulnerability gate (CI + local):  node scripts/audit-gate.mjs
 *   - runs `npm audit --json` for the whole workspace (production AND development dependencies)
 *   - FAILS on any high/critical advisory that is not listed in docs/security/audit-exceptions.json
 *   - FAILS on a listed exception whose `reviewBy` date has passed (exceptions must be re-assessed, not forgotten)
 *   - reports moderate/low advisories as warnings (they are fixed in routine updates, not blocking)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const exceptions = JSON.parse(readFileSync(new URL('../docs/security/audit-exceptions.json', import.meta.url), 'utf8')).exceptions;
let raw;
try {
  raw = execFileSync('npm', ['audit', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
} catch (e) {
  raw = e.stdout; // npm audit exits non-zero when it finds something
}
const report = JSON.parse(raw);
if (report.error) {
  console.error(`✖ npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
  process.exit(2);
}
const today = new Date().toISOString().slice(0, 10);
const byName = new Map(exceptions.map((x) => [x.package, x]));
const blocking = [];
const warnings = [];
for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
  const level = v.severity;
  if (level === 'high' || level === 'critical') {
    const ex = byName.get(name);
    if (!ex) blocking.push(`${level.toUpperCase()} ${name} – not in the exception list (fix: ${typeof v.fixAvailable === 'object' ? `${v.fixAvailable.name}@${v.fixAvailable.version}` : v.fixAvailable})`);
    else if (ex.reviewBy < today) blocking.push(`${level.toUpperCase()} ${name} – exception expired on ${ex.reviewBy}, re-assess it`);
    else warnings.push(`${level} ${name} – accepted until ${ex.reviewBy} (${ex.reachable} reachability): ${ex.reason.slice(0, 90)}…`);
  } else {
    warnings.push(`${level} ${name}`);
  }
}
const stale = exceptions.filter((x) => !(x.package in (report.vulnerabilities ?? {})));
for (const x of stale) warnings.push(`exception for ${x.package} is no longer needed – remove it from audit-exceptions.json`);

const m = report.metadata?.vulnerabilities ?? {};
console.log(`npm audit: ${m.critical ?? 0} critical, ${m.high ?? 0} high, ${m.moderate ?? 0} moderate, ${m.low ?? 0} low`);
for (const w of warnings.filter((w) => !/^moderate|^low/.test(w))) console.log(`  ⚠ ${w}`);
console.log(`  (${warnings.filter((w) => /^moderate|^low/.test(w)).length} moderate/low advisories in dev tooling and transitive packages – see npm audit)`);
if (blocking.length) {
  console.error('\n✖ Audit gate FAILED:');
  for (const b of blocking) console.error(`  - ${b}`);
  process.exit(1);
}
console.log('✓ Audit gate passed: no unaccepted high/critical advisories.');
