import { config } from '@/lib/config';

/**
 * Map provider abstraction (Phase 6, rule 8). The UI only knows this interface; a MapLibre / PMTiles adapter can
 * implement it later. NOTHING here talks to the internet: tile URLs are accepted only when they point to a local or
 * private-network host (or the same host as the API), because every tile request leaks the viewed area (KVKK, rule 0).
 */
export interface MapProvider {
  readonly id: string;
  /** Attribution line for the map data licence (shown on the map). */
  readonly attribution: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  /** Absolute URL of one raster tile. */
  tileUrl(z: number, x: number, y: number): string;
}

const HOST_RE = /^https?:\/\/([^/?#@]+@)?(\[[0-9a-f:]+\]|[^/:?#]+)(:\d+)?(?:[/?#]|$)/i;

/** True for loopback, the Android emulator alias, RFC 1918 ranges, link-local and `.local` / `.internal` / `.lan` names. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '[::1]' || h === '10.0.2.2') return true;
  if (/\.(local|internal|lan|localhost)$/.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * Whether tiles may be requested from `template`: http(s), no credentials, `{z}` `{x}` `{y}` present, and the host is
 * local/private or equals the host of the API (`apiBaseUrl`).
 */
export function isLocalTileTemplate(template: string, apiBaseUrl: string): boolean {
  if (!/\{z\}/.test(template) || !/\{x\}/.test(template) || !/\{y\}/.test(template)) return false;
  const m = HOST_RE.exec(template);
  if (!m || m[1]) return false; // not http(s), or credentials in the URL
  const host = m[2]!.toLowerCase();
  if (isPrivateHost(host)) return true;
  const api = HOST_RE.exec(apiBaseUrl);
  return !!api && api[2]!.toLowerCase() === host;
}

/** Raster XYZ provider over a LOCAL tile server. Returns `null` (no map) when the template is not local. */
export function createTileProvider(
  template: string | undefined,
  options: { apiBaseUrl?: string; attribution?: string; minZoom?: number; maxZoom?: number } = {},
): MapProvider | null {
  if (!template || !isLocalTileTemplate(template, options.apiBaseUrl ?? config.apiBaseUrl)) return null;
  return {
    id: 'local-xyz',
    attribution: options.attribution ?? config.mapAttribution,
    minZoom: options.minZoom ?? 3,
    maxZoom: options.maxZoom ?? 18,
    tileUrl: (z, x, y) => template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)),
  };
}

/** Provider from `EXPO_PUBLIC_MAP_TILE_URL`, or `null` when unset / not local (the UI then offers no map). */
export const getMapProvider = (): MapProvider | null => createTileProvider(config.mapTileUrl);
