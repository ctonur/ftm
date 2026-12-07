/** Web-Mercator (EPSG:3857) helpers for a 256 px XYZ tile pyramid. Pure functions, no I/O. */
export const TILE_SIZE = 256;
export const MAX_LATITUDE = 85.0511287798;

export interface LatLng {
  latitude: number;
  longitude: number;
}

const worldSize = (zoom: number) => TILE_SIZE * 2 ** zoom;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Position of a coordinate in world pixels at `zoom` (origin: top-left of the world map). */
export function project(point: LatLng, zoom: number): { x: number; y: number } {
  const size = worldSize(zoom);
  const lat = clamp(point.latitude, -MAX_LATITUDE, MAX_LATITUDE) * (Math.PI / 180);
  return {
    x: ((point.longitude + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * size,
  };
}

/** Inverse of {@link project}. Longitude is wrapped to -180..180, latitude clamped to the Mercator limit. */
export function unproject(px: { x: number; y: number }, zoom: number): LatLng {
  const size = worldSize(zoom);
  const lon = (px.x / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * clamp(px.y, 0, size)) / size;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return { latitude: clamp(lat, -MAX_LATITUDE, MAX_LATITUDE), longitude: ((((lon + 180) % 360) + 360) % 360) - 180 };
}

/** Moves a coordinate by a pixel offset at `zoom` (positive dx = east, positive dy = south). */
export function offsetByPixels(point: LatLng, dx: number, dy: number, zoom: number): LatLng {
  const c = project(point, zoom);
  return unproject({ x: c.x + dx, y: c.y + dy }, zoom);
}

export interface TilePlacement {
  key: string;
  z: number;
  x: number;
  y: number;
  /** Left / top offset in pixels inside a viewport of `width` x `height` centered on `center`. */
  left: number;
  top: number;
}

/**
 * Tiles needed to cover a viewport centered on `center`, plus `margin` extra tiles on every side (so dragging never
 * shows blank edges). Tile x wraps around the antimeridian, tile y outside the pyramid is skipped.
 */
export function visibleTiles(center: LatLng, zoom: number, width: number, height: number, margin = 1): TilePlacement[] {
  if (width <= 0 || height <= 0) return [];
  const c = project(center, zoom);
  const left = c.x - width / 2;
  const top = c.y - height / 2;
  const n = 2 ** zoom;
  const tiles: TilePlacement[] = [];
  for (let ty = Math.floor(top / TILE_SIZE) - margin; ty <= Math.floor((top + height) / TILE_SIZE) + margin; ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left / TILE_SIZE) - margin; tx <= Math.floor((left + width) / TILE_SIZE) + margin; tx++) {
      const x = ((tx % n) + n) % n;
      tiles.push({ key: `${zoom}/${tx}/${ty}`, z: zoom, x, y: ty, left: tx * TILE_SIZE - left, top: ty * TILE_SIZE - top });
    }
  }
  return tiles;
}

/** Rounds to 6 decimals (about 0.1 m): more digits are false precision and just more personal data. */
export const roundCoordinate = (v: number): number => Math.round(v * 1e6) / 1e6;
