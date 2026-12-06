import { StyleSheet, Text, View } from 'react-native';
import type { ReportStatus } from '@trafik-gozu/shared-types';
import { colors, radius, spacing } from '@/theme';
import { REPORT_STATUS_LABELS } from '@/features/reports/labels';

const TONES: Record<ReportStatus, { bg: string; fg: string }> = {
  draft: { bg: colors.gray100, fg: colors.gray700 },
  submitted: { bg: colors.navy100, fg: colors.navy700 },
  processing: { bg: colors.navy100, fg: colors.navy700 },
  under_review: { bg: '#FFF4E0', fg: colors.warning },
  approved_for_review: { bg: '#E3F4EA', fg: colors.success },
  rejected: { bg: colors.red50, fg: colors.red700 },
  closed: { bg: colors.gray100, fg: colors.gray700 },
};

export function StatusBadge({ status }: { status: ReportStatus }) {
  const tone = TONES[status];
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg }]}>
      <Text style={[styles.text, { color: tone.fg }]}>{REPORT_STATUS_LABELS[status]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill },
  text: { fontSize: 12, fontWeight: '700' },
});
