import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Logo } from '@/components/Logo';
import { useDraftStore } from '@/features/report/draftStore';
import { useAuthStore } from '@/stores/authStore';
import { colors, spacing } from '@/theme';

/** Minimum splash time so the brand is visible; session restoration runs in parallel. */
export const SPLASH_DURATION_MS = 1200;

/**
 * In-app splash shown after the native splash. Restores the secure session (refresh token from
 * the OS keystore → new access token) while it is visible, then goes to Home either way.
 */
export function SplashScreen() {
  const router = useRouter();
  const restore = useAuthStore((s) => s.restore);

  useEffect(() => {
    let cancelled = false;
    const minDelay = new Promise((r) => setTimeout(r, SPLASH_DURATION_MS));
    // Drafts (incl. half-finished submissions) are reloaded from the device on every start.
    const drafts = useDraftStore.getState().hydrate().catch(() => undefined);
    Promise.all([restore(), drafts, minDelay]).finally(() => {
      if (!cancelled) router.replace('/home');
    });
    return () => {
      cancelled = true;
    };
  }, [router, restore]);

  return (
    <View style={styles.container} testID="splash-screen">
      <StatusBar style="light" />
      <Logo size="lg" inverted />
      <Text style={styles.tagline}>Güvenli trafik için vatandaş gözü</Text>
      <ActivityIndicator color={colors.white} style={styles.spinner} accessibilityLabel="Yükleniyor" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.navy900, alignItems: 'center', justifyContent: 'center', gap: spacing.lg },
  tagline: { color: colors.navy100, fontSize: 15 },
  spinner: { marginTop: spacing.xl },
});
