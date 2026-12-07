import { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/Button';
import { TileMap } from '@/components/TileMap';
import type { MapProvider } from '@/features/location/mapProvider';
import { offsetByPixels, roundCoordinate, type LatLng } from '@/features/location/tileMath';
import { colors, spacing, typography } from '@/theme';

/** Below this zoom the pin is too coarse to be a useful place (about a few hundred metres per screen). */
export const MIN_PICK_ZOOM = 15;
/** No real position is known: the map opens on Türkiye as a VIEWPORT only. It is never stored as a location. */
const OVERVIEW: { center: LatLng; zoom: number } = { center: { latitude: 39, longitude: 35 }, zoom: 5 };
const NUDGE_PX = 40;

interface Props {
  visible: boolean;
  /** `null` = no local tile server configured: the dialog explains it instead of reaching out to any map service. */
  provider: MapProvider | null;
  /** Device point to start from. Without one the map opens on an overview and nothing is pre-selected. */
  initial?: LatLng | null;
  onConfirm(point: LatLng): void;
  onClose(): void;
}

/**
 * Manual location correction (Phase 6). The chosen point is the map center under a fixed pin; confirming is only possible
 * zoomed in (`MIN_PICK_ZOOM`), so a coordinate is never invented from the overview. All map requests go to the local tile
 * server (see mapProvider.ts).
 */
export function LocationPickerModal({ visible, provider, initial, onConfirm, onClose }: Props) {
  const [center, setCenter] = useState<LatLng>(initial ?? OVERVIEW.center);
  const [zoom, setZoom] = useState(initial ? 17 : OVERVIEW.zoom);

  // Re-open from the current point each time.
  useEffect(() => {
    if (!visible) return;
    setCenter(initial ?? OVERVIEW.center);
    setZoom(initial ? 17 : OVERVIEW.zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const minZoom = provider?.minZoom ?? 3;
  const maxZoom = provider?.maxZoom ?? 18;
  const ready = zoom >= MIN_PICK_ZOOM;
  const nudge = (dx: number, dy: number) => setCenter((c) => offsetByPixels(c, dx * NUDGE_PX, dy * NUDGE_PX, zoom));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} testID="location-picker">
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <Text style={typography.heading} accessibilityRole="header">
            Konumu haritadan seçin
          </Text>
          <Button testID="picker-close" label="Kapat" variant="ghost" onPress={onClose} />
        </View>

        {provider ? (
          <>
            <TileMap testID="picker-map" provider={provider} center={center} zoom={zoom} onCenterChange={setCenter} />
            <View style={styles.tools}>
              <View style={styles.row}>
                <Button testID="zoom-out" label="Uzaklaş" icon="remove" variant="secondary" disabled={zoom <= minZoom} onPress={() => setZoom((z) => Math.max(minZoom, z - 1))} />
                <Button testID="zoom-in" label="Yaklaş" icon="add" variant="secondary" disabled={zoom >= maxZoom} onPress={() => setZoom((z) => Math.min(maxZoom, z + 1))} />
              </View>
              <View style={styles.row}>
                <Button testID="nudge-n" label="Kuzey" icon="arrow-up" variant="ghost" onPress={() => nudge(0, -1)} />
                <Button testID="nudge-s" label="Güney" icon="arrow-down" variant="ghost" onPress={() => nudge(0, 1)} />
                <Button testID="nudge-w" label="Batı" icon="arrow-back" variant="ghost" onPress={() => nudge(-1, 0)} />
                <Button testID="nudge-e" label="Doğu" icon="arrow-forward" variant="ghost" onPress={() => nudge(1, 0)} />
              </View>
              <Text style={typography.caption} testID="picker-hint" accessibilityLiveRegion="polite">
                {ready ? 'İşaretçinin ucu seçeceğiniz noktayı gösterir. Haritayı sürükleyerek konumu ayarlayın.' : 'Konumu seçebilmek için haritayı yaklaştırın ve işaretçiyi doğru noktaya getirin.'}
              </Text>
              <Button
                testID="picker-confirm"
                label="Bu konumu seç"
                icon="checkmark"
                large
                disabled={!ready}
                onPress={() => onConfirm({ latitude: roundCoordinate(center.latitude), longitude: roundCoordinate(center.longitude) })}
              />
            </View>
          </>
        ) : (
          <View style={styles.empty} testID="picker-no-map">
            <Text style={typography.body}>Bu cihazda harita yapılandırılmamış, bu yüzden konum seçilemiyor.</Text>
            <Text style={typography.caption}>
              Konum iznini verip “Konumu al” ile otomatik konum kullanabilirsiniz. Harita verisi yalnızca kurumun kendi sunucusundan yüklenir; dış harita servislerine bağlanılmaz.
            </Text>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg },
  tools: { padding: spacing.lg, gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'center' },
  empty: { padding: spacing.xl, gap: spacing.md },
});
