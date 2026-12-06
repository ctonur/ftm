import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { colors, spacing } from '@/theme';

interface ScreenProps {
  children: ReactNode;
  scroll?: boolean;
  /**
   * Safe-area edges to pad. Default assumes a navigator header (handles top) and
   * a tab bar (handles bottom). Header-less screens should add 'top'; stack
   * screens without a tab bar should add 'bottom'.
   */
  edges?: Edge[];
  testID?: string;
}

export function Screen({ children, scroll = true, edges = ['left', 'right'], testID }: ScreenProps) {
  return (
    <SafeAreaView style={styles.safe} edges={edges} testID={testID}>
      {scroll ? (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.content, styles.fill]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.gray100 },
  content: { padding: spacing.lg, gap: spacing.lg },
  fill: { flex: 1 },
});
