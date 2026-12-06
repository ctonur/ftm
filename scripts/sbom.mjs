#!/usr/bin/env node
/**
 * Software bill of materials for the npm workspace (CycloneDX 1.x JSON), written to artifacts/ (git-ignored):
 *   node scripts/sbom.mjs            → artifacts/sbom-npm.cdx.json + a short summary
 * Container-image SBOMs are produced in CI by Trivy (docs/devops/ci-cd.md).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync(new URL('../artifacts/', import.meta.url), { recursive: true });
const json = execFileSync('npm', ['sbom', '--sbom-format', 'cyclonedx', '--sbom-type', 'application', '--package-lock-only'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const sbom = JSON.parse(json);
writeFileSync(new URL('../artifacts/sbom-npm.cdx.json', import.meta.url), JSON.stringify(sbom, null, 2));
const comps = sbom.components ?? [];
const licenses = new Map();
for (const c of comps) for (const l of c.licenses ?? []) licenses.set(l.license?.id ?? l.license?.name ?? l.expression ?? 'unknown', (licenses.get(l.license?.id ?? l.license?.name ?? l.expression ?? 'unknown') ?? 0) + 1);
console.log(`SBOM: ${sbom.bomFormat} ${sbom.specVersion}, ${comps.length} components → artifacts/sbom-npm.cdx.json`);
console.log('  licenses:', [...licenses.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}=${v}`).join(', '));
const copyleft = [...licenses.keys()].filter((k) => /GPL|AGPL|SSPL|BUSL/i.test(k));
console.log(copyleft.length ? `  ⚠ review copyleft/source-available licenses: ${copyleft.join(', ')}` : '  no GPL/AGPL/SSPL/BUSL licenses among direct metadata');
