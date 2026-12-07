import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { reportDraftSchema } from '@trafik-gozu/validation';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { EvidenceThumb } from '@/components/EvidenceThumb';
import { ListRow } from '@/components/ListRow';
import { ProgressBar } from '@/components/ProgressBar';
import { Screen } from '@/components/Screen';
import { useDraftStore } from '@/features/report/draftStore';
import { isSubmitting, submitDraft, SubmissionError, type SubmissionProgress } from '@/features/report/submission';
import { submissionDeps } from '@/features/report/submissionTransport';
import { incidentAtOf } from '@/features/report/types';
import { colors, radius, spacing, typography } from '@/theme';

const PHASE_TEXT: Record<SubmissionProgress['phase'], string> = {
  creating: 'Bildirim hazırlanıyor…',
  uploading: 'Kanıtlar yükleniyor…',
  submitting: 'Bildirim gönderiliyor…',
};

/** Steps 7–10: review the evidence, confirm, upload with progress, receive the tracking number. */
export function ReviewSubmitScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const draft = useDraftStore((s) => s.drafts[id]);
  const [progress, setProgress] = useState<SubmissionProgress | null>(null);
  const [error, setError] = useState<SubmissionError | null>(null);
  const [running, setRunning] = useState(() => isSubmitting(id));
  // Synchronous guard: React state updates too late for rapid double taps.
  const busy = useRef(false);

  const issues = useMemo(() => {
    if (!draft) return [];
    const parsed = reportDraftSchema(draft.rules).safeParse({
      category: draft.category,
      description: draft.description,
      location: draft.location,
      evidence: draft.evidence,
    });
    return parsed.success ? [] : [...new Set(parsed.error.issues.map((i) => i.message))];
  }, [draft]);

  if (!draft) {
    return (
      <Screen testID="review-screen">
        <EmptyState icon="document-outline" title="Taslak bulunamadı" message="Bu taslak silinmiş veya gönderilmiş olabilir." />
      </Screen>
    );
  }

  const resumable = draft.submission && draft.submission.phase !== 'submitted';

  const confirm = async () => {
    // Duplicate taps are ignored here; the engine is single-flight and the API idempotent as well.
    if (busy.current || issues.length > 0) return;
    busy.current = true;
    setRunning(true);
    setError(null);
    try {
      const { trackingCode, reportId } = await submitDraft(draft, submissionDeps, setProgress);
      await queryClient.invalidateQueries({ queryKey: ['reports'] });
      // Server has the verified originals now; remove the local copies.
      await useDraftStore.getState().discard(draft.id);
      router.replace({ pathname: '/report/submitted', params: { code: trackingCode, id: reportId } });
    } catch (e) {
      setError(e instanceof SubmissionError ? e : new SubmissionError('server', 'Beklenmeyen bir hata oluştu.'));
    } finally {
      busy.current = false;
      setRunning(false);
    }
  };

  const pct = progress && progress.totalBytes > 0 ? progress.uploadedBytes / progress.totalBytes : 0;

  return (
    <Screen testID="review-screen" edges={['left', 'right', 'bottom']}>
      <Text style={typography.heading} accessibilityRole="header">
        Bildirimi kontrol edin
      </Text>

      <Card title="İhlal">
        <ListRow icon="alert-circle-outline" title={draft.categoryLabel} testID="review-category" />
        <ListRow icon="time-outline" title="Olay zamanı" subtitle={new Date(incidentAtOf(draft)).toLocaleString('tr-TR')} />
        <ListRow
          icon="location-outline"
          title="Konum"
          subtitle={
            draft.location
              ? `${draft.location.latitude.toFixed(5)}, ${draft.location.longitude.toFixed(5)}${draft.location.source === 'manual' ? ' (haritadan seçildi)' : ''}`
              : 'Konum yok'
          }
          testID="review-location"
        />
        {draft.description ? <Text style={typography.body} testID="review-description">“{draft.description}”</Text> : null}
      </Card>

      <Card title={`Kanıtlar (${draft.evidence.length})`}>
        <ScrollView horizontal contentContainerStyle={styles.thumbs}>
          {draft.evidence.map((e, i) => (
            <EvidenceThumb key={e.id} evidence={e} index={i} />
          ))}
        </ScrollView>
        <Text style={typography.caption}>Dosyalar orijinal hâliyle (konum ve zaman bilgileri dâhil) gönderilir.</Text>
      </Card>

      {issues.length > 0 ? (
        <View style={[styles.box, styles.errorBox]} testID="review-issues" accessibilityRole="alert">
          {issues.map((m) => (
            <Text key={m} style={styles.errorText}>
              • {m}
            </Text>
          ))}
          {!draft.submission ? <Button label="Düzenle" variant="ghost" icon="create-outline" onPress={() => router.back()} /> : null}
        </View>
      ) : null}

      {running && progress ? (
        <View style={styles.box} testID="submit-progress">
          <Text style={typography.body}>{PHASE_TEXT[progress.phase]}</Text>
          <ProgressBar value={progress.phase === 'submitting' ? 1 : pct} testID="upload-progress" />
          <Text style={typography.caption} testID="upload-progress-text">
            %{Math.round((progress.phase === 'submitting' ? 1 : pct) * 100)}
            {progress.currentFile ? ` · ${progress.currentFile}/${progress.fileCount}. dosya` : ''}
          </Text>
        </View>
      ) : null}

      {error ? (
        <View style={[styles.box, styles.errorBox]} testID="submit-error" accessibilityRole="alert">
          <Text style={styles.errorText}>{error.message}</Text>
          {error.details?.map((d) => (
            <Text key={`${d.field}-${d.message}`} style={styles.errorText}>
              • {d.message}
            </Text>
          ))}
          {error.code === 'auth' ? <Button label="Giriş yap" variant="ghost" icon="log-in-outline" onPress={() => router.push('/login')} /> : null}
          {error.code === 'rejected' || error.code === 'integrity' ? (
            <Button testID="edit-evidence" label="Kanıtları düzenle" variant="ghost" icon="create-outline" onPress={() => router.back()} />
          ) : null}
        </View>
      ) : resumable && !running ? (
        <View style={styles.box} testID="submit-resume">
          <Text style={typography.body}>Bu bildirimin gönderimi yarıda kaldı. Yüklenmiş dosyalar tekrar gönderilmez; kaldığı yerden devam edilir.</Text>
        </View>
      ) : null}

      <Button
        testID="submit-confirm"
        label={running ? 'Gönderiliyor…' : resumable || error ? 'Gönderime devam et' : 'Onayla ve gönder'}
        icon="send"
        large
        loading={running}
        disabled={running || issues.length > 0}
        onPress={() => void confirm()}
        accessibilityHint="Bildirimi ve kanıtları gönderir"
      />
      <Text style={[typography.caption, styles.center]}>
        Gönderdiğiniz bildirim incelenir. Bildirimin alınması, Emniyet Genel Müdürlüğü veya başka bir kurum tarafından kabul edildiği anlamına
        gelmez.
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  thumbs: { gap: spacing.md, paddingVertical: spacing.sm },
  box: { backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.gray300 },
  errorBox: { backgroundColor: colors.red50, borderColor: colors.red600 },
  errorText: { color: colors.red700, fontSize: 14 },
  center: { textAlign: 'center' },
});
