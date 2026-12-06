import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, typography } from '@/theme';

interface EmptyStateProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  message: string;
  testID?: string;
}

export function EmptyState({ icon, title, message, testID }: EmptyStateProps) {
  return (
    <View style={styles.wrap} testID={testID}>
      <Ionicons name={icon} size={40} color={colors.gray500} />
      <Text style={[typography.heading, styles.center]}>{title}</Text>
      <Text style={[typography.caption, styles.center]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  center: { textAlign: 'center' },
});
