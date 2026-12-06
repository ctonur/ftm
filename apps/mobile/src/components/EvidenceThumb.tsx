import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { DraftEvidence } from '@/features/report/types';
import { colors, radius, spacing } from '@/theme';

interface Props {
  evidence: DraftEvidence;
  index: number;
  onRemove?: () => void;
}

const formatSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function EvidenceThumb({ evidence, index, onRemove }: Props) {
  const label = `${index + 1}. ${evidence.kind === 'video' ? 'Video' : 'Fotoğraf'}`;
  return (
    <View style={[styles.card, evidence.rejected && styles.cardRejected]} testID={`evidence-${index}`} accessibilityLabel={`${label}, ${formatSize(evidence.sizeBytes)}`}>
      {evidence.kind === 'photo' ? (
        <Image source={{ uri: evidence.uri }} style={styles.media} accessibilityIgnoresInvertColors />
      ) : (
        <View style={[styles.media, styles.video]}>
          <Ionicons name="videocam" size={28} color={colors.white} />
          {evidence.durationSeconds ? <Text style={styles.duration}>{Math.round(evidence.durationSeconds)} sn</Text> : null}
        </View>
      )}
      <Text style={styles.meta} numberOfLines={1}>
        {label} · {formatSize(evidence.sizeBytes)}
      </Text>
      {evidence.uploaded ? <Ionicons name="cloud-done" size={16} color={colors.success} accessibilityLabel="Yüklendi" /> : null}
      {evidence.rejected ? (
        <Text style={styles.rejected} testID={`evidence-rejected-${index}`} accessibilityRole="alert">
          Kabul edilmedi
        </Text>
      ) : null}
      {onRemove ? (
        <Pressable
          onPress={onRemove}
          style={styles.remove}
          accessibilityRole="button"
          accessibilityLabel={`${label} kaldır`}
          testID={`evidence-remove-${index}`}
          hitSlop={8}
        >
          <Ionicons name="close-circle" size={24} color={colors.red600} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: 104, gap: spacing.xs },
  cardRejected: { opacity: 0.85 },
  media: { width: 104, height: 104, borderRadius: radius.md, backgroundColor: colors.gray300 },
  video: { backgroundColor: colors.navy900, alignItems: 'center', justifyContent: 'center' },
  duration: { color: colors.white, fontSize: 12, marginTop: 4 },
  meta: { fontSize: 11, color: colors.gray700 },
  rejected: { fontSize: 11, fontWeight: '700', color: colors.red700 },
  remove: { position: 'absolute', top: -8, right: -8, backgroundColor: colors.white, borderRadius: 12 },
});
