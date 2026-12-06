import { useCallback, useEffect, useState } from 'react';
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
import { canEditEvidence } from '@/features/report/submission';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { useDraftStore } from '@/features/report/draftStore';
import { captureLocation } from '@/features/report/location';
import { pickFromGallery } from '@/features/report/media';
import { incidentAtOf } from '@/features/report/types';
import { colors, MIN_TOUCH, radius, spacing, typography } from '@/theme';

const formSchema = z.object({ description: descriptionSchema });
type Form = z.infer<typeof formSchema>;

type Notice = { tone: 'error' | 'info'; text: string; settings?: boolean } | null;

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Steps 2–6: evidence (camera / gallery), optional description, location, date/time metadata.
 * Everything is saved to the device immediately; "Taslağı kaydet" just leaves the screen.
 */
export function DraftEditorScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const draft = useDraftStore((s) => s.drafts[id]);
  const { addEvidence, removeEvidence, setDescription, setLocation, discard } = useDraftStore.getState();
  const [notice, setNotice] = useState<Notice>(null);
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState<Notice>(null);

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
    if (res.status === 'ok') await setLocation(draft.id, res.location);
    else if (res.status === 'denied') {
      setLocationNotice({
        tone: 'error',
        text: res.canAskAgain
          ? 'Konum izni verilmedi. Bildirimin yerini eklemek için izin vermeniz gerekiyor.'
          : 'Konum izni kapalı. Ayarlar’dan Trafik Gözü için konum iznini açın.',
        settings: !res.canAskAgain,
      });
    } else setLocationNotice({ tone: 'error', text: 'Konum alınamadı. Açık alanda tekrar deneyin.' });
  }, [draft, setLocation]);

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
  const rejectedCount = draft.evidence.filter((e) => e.rejected).length;

  const openGallery = async () => {
    setNotice(null);
    const res = await pickFromGallery(remaining);
    if (res.status === 'denied') {
      setNotice({
        tone: 'error',
        text: res.canAskAgain ? 'Galeriye erişim izni verilmedi.' : 'Galeri erişimi kapalı. Ayarlar’dan izin verebilirsiniz.',
        settings: !res.canAskAgain,
      });
      return;
    }
    if (res.status === 'cancelled') return;
    const { added, skipped } = await addEvidence(draft.id, res.items);
    const rejected = res.rejected + skipped;
    if (rejected > 0) setNotice({ tone: 'info', text: `${added} kanıt eklendi. ${rejected} dosya eklenemedi (desteklenmeyen tür, tekrar veya sınır aşımı).` });
  };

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
        {notice ? (
          <View style={[styles.notice, notice.tone === 'error' ? styles.error : styles.info]} testID="evidence-notice" accessibilityRole="alert">
            <Text style={styles.noticeText}>{notice.text}</Text>
            {notice.settings ? <Button label="Ayarları aç" variant="ghost" icon="settings-outline" onPress={() => void Linking.openSettings()} /> : null}
          </View>
        ) : null}
        {evidenceEditable ? (
          <View style={styles.row}>
            <View style={styles.flex}>
              <Button
                testID="add-camera"
                label="Çek"
                icon="camera"
                variant="secondary"
                disabled={remaining <= 0}
                onPress={() => router.push(`/report/draft/${draft.id}/camera`)}
              />
            </View>
            <View style={styles.flex}>
              <Button testID="add-gallery" label="Galeriden seç" icon="images" variant="ghost" disabled={remaining <= 0} onPress={() => void openGallery()} />
            </View>
          </View>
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
            subtitle={draft.location.accuracyM !== undefined ? `Doğruluk ±${Math.round(draft.location.accuracyM)} m` : undefined}
            testID="location-value"
          />
        ) : (
          <Text style={typography.caption}>{locating ? 'Konum alınıyor…' : 'Konum henüz alınmadı.'}</Text>
        )}
        {draft.location?.mocked ? <Text style={styles.errorText}>Uyarı: Cihaz sahte konum sağlayıcısı kullanıyor.</Text> : null}
        {locationNotice ? (
          <View style={[styles.notice, styles.error]} testID="location-notice" accessibilityRole="alert">
            <Text style={styles.noticeText}>{locationNotice.text}</Text>
            {locationNotice.settings ? <Button label="Ayarları aç" variant="ghost" icon="settings-outline" onPress={() => void Linking.openSettings()} /> : null}
          </View>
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
    </Screen>
  );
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
