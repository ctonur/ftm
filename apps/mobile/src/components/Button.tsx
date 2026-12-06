import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, MIN_TOUCH, radius, spacing, typography } from '@/theme';

type Variant = 'primary' | 'secondary' | 'ghost';

interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: Variant;
  icon?: keyof typeof Ionicons.glyphMap;
  disabled?: boolean;
  loading?: boolean;
  large?: boolean;
  testID?: string;
  accessibilityHint?: string;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled,
  loading,
  large,
  testID,
  accessibilityHint,
}: ButtonProps) {
  const palette = PALETTES[variant];
  const inactive = disabled || loading;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      style={({ pressed }) => [
        styles.base,
        large && styles.large,
        { backgroundColor: pressed ? palette.pressed : palette.bg, borderColor: palette.border },
        inactive && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={palette.fg} />
      ) : (
        <View style={styles.content}>
          {icon ? <Ionicons name={icon} size={large ? 26 : 20} color={palette.fg} /> : null}
          <Text style={[typography.button, large && styles.largeText, { color: palette.fg }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const PALETTES: Record<Variant, { bg: string; pressed: string; fg: string; border: string }> = {
  primary: { bg: colors.red600, pressed: colors.red700, fg: colors.white, border: colors.red600 },
  secondary: { bg: colors.navy900, pressed: colors.navy700, fg: colors.white, border: colors.navy900 },
  ghost: { bg: colors.white, pressed: colors.navy100, fg: colors.navy900, border: colors.gray300 },
};

const styles = StyleSheet.create({
  base: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  large: { minHeight: 64, borderRadius: radius.lg },
  largeText: { fontSize: 20 },
  content: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  disabled: { opacity: 0.5 },
});
