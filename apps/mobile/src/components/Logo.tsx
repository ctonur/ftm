import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '@/theme';

interface LogoProps {
  size?: 'md' | 'lg';
  inverted?: boolean;
}

/** Placeholder logo: eye glyph in a shield-like badge + wordmark. Replace with final brand asset. */
export function Logo({ size = 'md', inverted = false }: LogoProps) {
  const badge = size === 'lg' ? 96 : 48;
  const fg = inverted ? colors.navy900 : colors.white;
  const bg = inverted ? colors.white : colors.navy900;
  return (
    <View style={styles.row} accessibilityRole="image" accessibilityLabel="Trafik Gözü logosu" testID="logo">
      <View style={[styles.badge, { width: badge, height: badge, borderRadius: badge / 4, backgroundColor: bg }]}>
        <Ionicons name="eye" size={badge * 0.55} color={fg} />
        <View style={[styles.accent, { width: badge * 0.4 }]} />
      </View>
      <Text style={[styles.wordmark, size === 'lg' && styles.wordmarkLg, { color: inverted ? colors.white : colors.navy900 }]}>
        Trafik Gözü
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', gap: 8 },
  badge: { alignItems: 'center', justifyContent: 'center' },
  accent: { position: 'absolute', bottom: 6, height: 3, borderRadius: 2, backgroundColor: colors.red600 },
  wordmark: { fontSize: 18, fontWeight: '800', letterSpacing: 0.5 },
  wordmarkLg: { fontSize: 28 },
});
