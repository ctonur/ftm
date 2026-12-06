import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from '@/theme';

interface CardProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  testID?: string;
}

export function Card({ title, action, children, testID }: CardProps) {
  return (
    <View style={styles.card} testID={testID}>
      {title || action ? (
        <View style={styles.header}>
          {title ? (
            <Text style={typography.heading} accessibilityRole="header">
              {title}
            </Text>
          ) : null}
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.gray300,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
