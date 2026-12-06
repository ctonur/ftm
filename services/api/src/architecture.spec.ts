/**
 * Architecture guard for the modular monolith (docs/architecture/backend-module-design.md): modules talk through
 * exported providers only, the dependency graph is acyclic, and leaf modules stay leaves. Reads the source – no Nest, no DB.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('./modules/', import.meta.url).pathname;
const modules = readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory());

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}

const graph = new Map<string, Set<string>>();
for (const m of modules) {
  const deps = new Set<string>();
  for (const file of sources(join(root, m))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/from '(?:\.\.\/)+([a-z]+)\//g)) {
      const other = match[1]!;
      if (other !== m && modules.includes(other)) deps.add(other);
    }
  }
  graph.set(m, deps);
}

/** Allowed direct dependencies (everything else is a design violation). Update this table AND the design document together. */
const ALLOWED: Record<string, string[]> = {
  prisma: [],
  metrics: [],
  common: ['metrics'],
  audit: ['common', 'prisma'],
  locations: ['prisma'],
  notifications: ['common'],
  users: ['common', 'prisma'],
  auth: ['common', 'users'],
  evidence: ['audit', 'common', 'metrics', 'prisma'],
  health: ['auth', 'common', 'evidence', 'prisma'],
  reports: ['audit', 'auth', 'common', 'evidence', 'locations', 'metrics', 'notifications', 'prisma'],
};

describe('backend module boundaries', () => {
  it('every module is covered by the allowed-dependency table', () => {
    expect([...modules].sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it.each(Object.entries(ALLOWED))('%s depends only on %j', (mod, allowed) => {
    expect([...(graph.get(mod) ?? [])].filter((d) => !allowed.includes(d))).toEqual([]);
  });

  it('the module dependency graph has no cycles', () => {
    const cycles: string[] = [];
    const visit = (node: string, path: string[]) => {
      for (const next of graph.get(node) ?? []) {
        if (path.includes(next)) cycles.push([...path.slice(path.indexOf(next)), next].join(' → '));
        else visit(next, [...path, next]);
      }
    };
    for (const m of modules) visit(m, [m]);
    expect(cycles).toEqual([]);
  });

  it('leaf modules (prisma, metrics) stay leaves; nothing below reports depends on reports', () => {
    expect(graph.get('prisma')?.size).toBe(0);
    expect(graph.get('metrics')?.size).toBe(0);
    for (const [m, deps] of graph) if (m !== 'reports') expect(deps.has('reports')).toBe(false);
  });
});
