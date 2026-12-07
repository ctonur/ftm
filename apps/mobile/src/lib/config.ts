/**
 * Runtime configuration. Only EXPO_PUBLIC_* variables are available in the bundle,
 * and they are PUBLIC – never place secrets here.
 */
export const config = {
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:8080',
  /**
   * XYZ raster tile template of the LOCAL tile server, e.g. `http://localhost:8090/tiles/{z}/{x}/{y}.png`.
   * Unset or non-local (see features/location/mapProvider.ts) = no map. Never point this to a public tile server.
   */
  mapTileUrl: process.env.EXPO_PUBLIC_MAP_TILE_URL,
  /** Map data licence line shown on the map. */
  mapAttribution: process.env.EXPO_PUBLIC_MAP_ATTRIBUTION ?? '© OpenStreetMap katkıda bulunanları',
} as const;
