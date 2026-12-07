import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { descriptionSchema, MAX_DESCRIPTION_LENGTH } from '@trafik-gozu/validation';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { EvidenceThumb } from '@/components/EvidenceThumb';
import { LocationPickerModal } from '@/components/LocationPickerModal';
import { canEditEvidence } from '@/features/report/submission';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { useDraftStore } from '@/features/report/draftStore';
import { getMapProvider } from '@/features/location/mapProvider';
import type { PermissionInfo } from '@/features/location/permission';
import { captureLocation, manualLocation } from '@/features/report/location';
import { incidentAtOf, type DraftLocation } from '@/features/report/types';
import { colors, MIN_TOUCH, radius, spacing, typography } from '@/theme';

const formSchema = z.object({ description: descriptionSchema });
type Form = z.infer<typeof formSchema>;

type Notice = { tone: 'error' | 'info'; text: string; settings?: boolean } | null;

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Steps 2–6: evidence (in-app camera only), optional description, location, date/time metadata.
 * Everything is saved to the device immediately; "Taslağı kaydet" just leaves the screen.
 */
export function DraftEditorScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const draft = useDraftStore((s) => s.drafts[id]);
  const { removeEvidence, setDescription, setLocation, discard } = useDraftStore.getState();
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState<Notice>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Permission state of THIS session, reported together with a manually chosen point (also when it was denied).
  const [permission, setPermission] = useState<PermissionInfo | undefined>(undefined);
  // Local tile server only; null = no map configured (the manual picker is then not offered).
  const mapProvider = useMemo(() => getMapProvider(), []);

  const { control, handleSubmit, formState } = useForm<Form>({
    resolver: zodResolver(formSchema),
    mode: 'onChange',
    defaultValues: { description: draft?.description ?? '' },
  });

  const locate = useCallback(async () => {
    if (!draft) return;
    setLocating(true);
    setLocationNotice(null);
    const res = await captureLocation();
    setLocating(false);
    if (res.status === 'ok') {
      setPermission({ status: res.location.permissionStatus ?? 'granted', accuracy: res.location.permissionAccuracy ?? 'unknown' });
      await setLocation(draft.id, res.location);
      return;
    }
    setPermission(res.permission);
    // No coordinate is ever made up: without a fix the location stays empty and the user chooses on the map.
    const choose = mapProvider ? ' Ya da konumu haritadan seçin.' : '';
    if (res.status === 'denied') {
      setLocationNotice({
        tone: 'error',
        text:
          (res.canAskAgain
            ? 'Konum izni verilmedi. Bildirimin yerini otomatik eklemek için izin verebilirsiniz.'
            : 'Konum izni kapalı. Ayarlar’dan Trafik Gözü için konum iznini açabilirsiniz.') + choose,
        settings: !res.canAskAgain,
      });
    } else setLocationNotice({ tone: 'error', text: `Konum alınamadı. Açık alanda tekrar deneyin.${choose}` });
  }, [draft, setLocation, mapProvider]);

  // Capture location once when the editor opens (if not yet captured).
  useEffect(() => {
    if (draft && !draft.location && !draft.submission) void locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id]);

  if (!draft) {
    return (
      <Screen testID="draft-editor-screen">
        <EmptyState icon="document-outline" title="Taslak bulunamadı" message="Bu taslak silinmiş olabilir." />
      </Screen>
    );
  }

  const remaining = draft.rules.maxEvidence - draft.evidence.length;
  // Description and location are locked once a server draft exists; evidence stays editable until
  // the report is submitted (and nothing is uploading) so a refused file can be replaced.
  const locked = Boolean(draft.submission);
  const evidenceEditable = canEditEvidence(draft);
  const hint = locationHint(draft.location, Boolean(mapProvider));
  const rejectedCount = draft.evidence.filter((e) => e.rejected).length;

  const confirmDiscard = () =>
    Alert.alert('Bildirimi iptal et', 'Bu taslak ve eklediğiniz kanıtların cihazdaki kopyaları silinecek.', [
      { text: 'Vazgeç', style: 'cancel' },
      {
        text: 'Taslağı sil',
        style: 'destructive',
        onPress: () => {
          void discard(draft.id).then(() => router.replace('/home'));
        },
      },
    ]);

  const goToReview = handleSubmit(async (values) => {
    await setDescription(draft.id, values.description ?? '');
    router.push(`/report/draft/${draft.id}/review`);
  });

  const saveAndExit = handleSubmit(async (values) => {
    await setDescription(draft.id, values.description ?? '');
    router.replace('/reports');
  });

  return (
    <Screen testID="draft-editor-screen" edges={['left', 'right', 'bottom']}>
      <Text style={typography.heading} accessibilityRole="header">
        {draft.categoryLabel}
      </Text>

      {locked ? (
        <View style={[styles.notice, styles.info]} testID="draft-locked">
          <Text style={styles.noticeText}>
            {evidenceEditable
              ? 'Bu bildirimin gönderimi başlatıldı. Açıklama ve konum değiştirilemez; kanıtları ekleyip çıkarabilirsiniz.'
              : 'Bu bildirimin gönderimi sürüyor veya tamamlandı; içerik artık değiştirilemez.'}
          </Text>
          {rejectedCount > 0 ? (
            <Text style={styles.noticeText} testID="rejected-evidence-hint">
              {rejectedCount} kanıt sunucu tarafından kabul edilmedi. Kırmızı işaretli dosyayı kaldırıp yerine başkasını ekleyin.
            </Text>
          ) : null}
          <Button label="Gönderime devam et" variant="secondary" onPress={() => router.push(`/report/draft/${draft.id}/review`)} />
        </View>
      ) : null}

      <Card title={`Kanıtlar (${draft.evidence.length}/${draft.rules.maxEvidence})`} testID="draft-evidence">
        {draft.evidence.length === 0 ? (
          <Text style={typography.caption}>Fotoğraf veya video ekleyin (en az {draft.rules.minEvidence}). Orijinal dosya değiştirilmeden saklanır.</Text>
        ) : (
          <ScrollView horizontal contentContainerStyle={styles.thumbs} testID="evidence-list">
            {draft.evidence.map((e, i) => (
              <EvidenceThumb key={e.id} evidence={e} index={i} onRemove={evidenceEditable ? () => void removeEvidence(draft.id, e.id) : undefined} />
            ))}
          </ScrollView>
        )}
        {evidenceEditable ? (
          <Button
            testID="add-camera"
            label="Çek"
            icon="camera"
            variant="secondary"
            disabled={remaining <= 0}
            onPress={() => router.push(`/report/draft/${draft.id}/camera`)}
          />
        ) : null}
      </Card>

      <Card title="Açıklama (isteğe bağlı)">
        <Controller
          control={control}
          name="description"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextInput
              testID="draft-description"
              value={value}
              onChangeText={onChange}
              onBlur={() => {
                onBlur();
                if (!formState.errors.description) void setDescription(draft.id, value ?? '');
              }}
              editable={!locked}
              multiline
              maxLength={MAX_DESCRIPTION_LENGTH + 100}
              placeholder="Örn. Araç kaldırıma ve yaya geçidine park etmiş."
              placeholderTextColor={colors.gray500}
              style={[styles.input, formState.errors.description && styles.inputError]}
              accessibilityLabel="Açıklama"
            />
          )}
        />
        {formState.errors.description ? (
          <Text style={styles.errorText} testID="description-error" accessibilityLiveRegion="polite">
            {formState.errors.description.message}
          </Text>
        ) : null}
        <Text style={typography.caption}>Kişisel bilgi (ad, telefon vb.) yazmayın.</Text>
      </Card>

      <Card title="Konum ve zaman" testID="draft-location">
        {draft.location ? (
          <ListRow
            icon="location"
            title={`${draft.location.latitude.toFixed(5)}, ${draft.location.longitude.toFixed(5)}`}
            subtitle={
              draft.location.source === 'manual'
                ? 'Haritadan seçildi'
                : draft.location.accuracyM !== undefined
                  ? `Doğruluk ±${Math.round(draft.location.accuracyM)} m`
                  : undefined
            }
            testID="location-value"
          />
        ) : (
          <Text style={typography.caption}>{locating ? 'Konum alınıyor…' : 'Konum henüz alınmadı.'}</Text>
        )}
        {draft.location?.mocked ? <Text style={styles.errorText}>Uyarı: Cihaz sahte konum sağlayıcısı kullanıyor.</Text> : null}
        {hint ? (
          <View style={[styles.notice, styles.info]} testID="location-hint">
            <Text style={styles.noticeText}>{hint}</Text>
          </View>
        ) : null}
        {locationNotice ? (
          <View style={[styles.notice, styles.error]} testID="location-notice" accessibilityRole="alert">
            <Text style={styles.noticeText}>{locationNotice.text}</Text>
            {locationNotice.settings ? <Button label="Ayarları aç" variant="ghost" icon="settings-outline" onPress={() => void Linking.openSettings()} /> : null}
          </View>
        ) : null}
        {!locked && mapProvider ? (
          <Button
            testID="pick-on-map"
            label={draft.location ? 'Konumu haritada düzelt' : 'Haritadan seç'}
            icon="map-outline"
            variant="secondary"
            onPress={() => setPickerOpen(true)}
          />
        ) : null}
        {!locked ? <Button testID="refresh-location" label={draft.location ? 'Konumu güncelle' : 'Konumu al'} icon="locate" variant="ghost" loading={locating} onPress={() => void locate()} /> : null}
        <ListRow icon="time-outline" title="Olay zamanı" subtitle={formatDateTime(incidentAtOf(draft))} testID="incident-time" />
      </Card>

      {!locked ? (
        <>
          <Button testID="draft-continue" label="Devam: Kontrol et" icon="arrow-forward" large onPress={() => void goToReview()} />
          <View style={styles.row}>
            <View style={styles.flex}>
              <Button testID="draft-save" label="Taslağı kaydet" icon="save-outline" variant="ghost" onPress={() => void saveAndExit()} />
            </View>
            <View style={styles.flex}>
              <Button testID="draft-cancel" label="İptal et" icon="trash-outline" variant="ghost" onPress={confirmDiscard} />
            </View>
          </View>
        </>
      ) : null}
      <LocationPickerModal
        visible={pickerOpen}
        provider={mapProvider}
        initial={draft.location ? { latitude: draft.location.latitude, longitude: draft.location.longitude } : null}
        onClose={() => setPickerOpen(false)}
        onConfirm={(point) => {
          setPickerOpen(false);
          setLocationNotice(null);
          void setLocation(draft.id, manualLocation(point, draft.location, permission));
        }}
      />
    </Screen>
  );
}

/** Plain-language note about how trustworthy the current location is (null when it is an ordinary fresh fix). */
function locationHint(location: DraftLocation | null, canPick: boolean): string | null {
  if (!location) return null;
  if (location.source === 'manual') return 'Konumu haritadan siz seçtiniz. İnceleme sırasında bu bir beyan olarak gösterilir.';
  if (location.permissionAccuracy === 'approximate')
    return `Yaklaşık konum izni verdiniz; konum gerçek yerden uzak olabilir.${canPick ? ' Haritada işaretçiyi doğru noktaya getirin.' : ' Ayarlar’dan “Tam konum” iznini açabilirsiniz.'}`;
  if (location.fixKind === 'last_known') return 'Konum, telefonun son bilinen konumundan alındı ve eski olabilir. “Konumu güncelle” ile yenileyebilirsiniz.';
  return null;
}

const styles = StyleSheet.create({
  thumbs: { gap: spacing.md, paddingVertical: spacing.sm, paddingRight: spacing.md },
  row: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  input: {
    minHeight: MIN_TOUCH * 2,
    borderWidth: 1,
    borderColor: colors.gray300,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: 16,
    color: colors.gray900,
    textAlignVertical: 'top',
    backgroundColor: colors.white,
  },
  inputError: { borderColor: colors.red600 },
  errorText: { color: colors.red700, fontSize: 13 },
  notice: { borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  error: { backgroundColor: colors.red50 },
  info: { backgroundColor: colors.navy100 },
  noticeText: { fontSize: 14, color: colors.gray900 },
});
