import { useMemo, useRef, useState } from 'react';
import { Image, PanResponder, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { MapProvider } from '@/features/location/mapProvider';
import { project, unproject, visibleTiles, type LatLng, TILE_SIZE } from '@/features/location/tileMath';
import { colors, radius, spacing } from '@/theme';

interface TileMapProps {
  /** Tiles come ONLY from this provider (a local tile server). */
  provider: MapProvider;
  center: LatLng;
  zoom: number;
  /** Called when a drag ends with the new map center. */
  onCenterChange(center: LatLng): void;
  testID?: string;
}

/**
 * Minimal slippy map: raster tiles from a {@link MapProvider}, drag to pan, fixed pin in the middle (the chosen point is the
 * map center). No network code of its own: the only requests are the `Image` loads of `provider.tileUrl(...)`.
 * Zoom and fine adjustment are driven by the parent (buttons), which keeps the map usable with a screen reader.
 */
export function TileMap({ provider, center, zoom, onCenterChange, testID }: TileMapProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  // The pan responder is created once; it reads the latest props through this ref.
  const live = useRef({ center, zoom, onCenterChange });
  live.current = { center, zoom, onCenterChange };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderMove: (_e, g) => setDrag({ x: g.dx, y: g.dy }),
        onPanResponderRelease: (_e, g) => {
          const { center: c, zoom: z, onCenterChange: change } = live.current;
          const px = project(c, z);
          change(unproject({ x: px.x - g.dx, y: px.y - g.dy }, z));
          setDrag({ x: 0, y: 0 });
        },
        onPanResponderTerminate: () => setDrag({ x: 0, y: 0 }),
      }),
    [],
  );

  const tiles = useMemo(() => visibleTiles(center, zoom, size.width, size.height), [center, zoom, size]);
  const onLayout = (e: LayoutChangeEvent) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });

  return (
    <View
      testID={testID}
      style={styles.map}
      onLayout={onLayout}
      accessible
      accessibilityLabel="Harita. Sürükleyerek veya ince ayar düğmeleriyle işaretçiyi hedef noktaya getirin."
      {...pan.panHandlers}
    >
      <View style={[StyleSheet.absoluteFill, { transform: [{ translateX: drag.x }, { translateY: drag.y }] }]} pointerEvents="none">
        {tiles.map((t) => (
          <Image
            key={t.key}
            testID="map-tile"
            source={{ uri: provider.tileUrl(t.z, t.x, t.y) }}
            style={{ position: 'absolute', left: t.left, top: t.top, width: TILE_SIZE, height: TILE_SIZE }}
            accessibilityIgnoresInvertColors
          />
        ))}
      </View>
      <View style={styles.pinWrap} pointerEvents="none">
        <Ionicons name="location" size={40} color={colors.red600} style={styles.pin} />
      </View>
      <Text style={styles.attribution} testID="map-attribution">
        {provider.attribution}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  map: { flex: 1, backgroundColor: colors.gray100, overflow: 'hidden' },
  pinWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  // The icon's tip is its bottom center: lift it by half its height so the tip marks the map center.
  pin: { marginBottom: 40, textShadowColor: colors.white, textShadowRadius: 3 },
  attribution: {
    position: 'absolute',
    right: spacing.xs,
    bottom: spacing.xs,
    fontSize: 11,
    color: colors.gray900,
    backgroundColor: 'rgba(255,255,255,0.8)',
    paddingHorizontal: spacing.xs,
    borderRadius: radius.sm,
  },
});
