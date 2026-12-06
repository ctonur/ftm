import { StyleSheet, View } from 'react-native';
import { colors, radius } from '@/theme';

/** Accessible determinate progress bar (0..1). */
export function ProgressBar({ value, testID }: { value: number; testID?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <View
      style={styles.track}
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: pct, text: `%${pct}` }}
    >
      <View style={[styles.fill, { width: `${pct}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 10, borderRadius: radius.pill, backgroundColor: colors.gray300, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.navy700 },
});
