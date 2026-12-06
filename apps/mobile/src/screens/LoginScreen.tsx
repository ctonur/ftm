import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Logo } from '@/components/Logo';
import { Screen } from '@/components/Screen';
import { useLogin } from '@/features/auth/useLogin';
import { AUTH_ERROR_MESSAGES, useAuthStore } from '@/stores/authStore';
import { colors, radius, spacing, typography } from '@/theme';

/**
 * Login via Keycloak (OIDC Authorization Code + PKCE) in the system browser.
 * The app never sees the user's password: e-mail/password and Google sign-in happen on the
 * identity provider's page. Google appears only when the server has Google configured;
 * the button sends kc_idp_hint=google to go straight to Google.
 */
export function LoginScreen() {
  const router = useRouter();
  const { login, ready } = useLogin();
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const busy = status === 'authenticating';

  useEffect(() => {
    if (status === 'authenticated') router.back();
  }, [status, router]);

  useEffect(() => () => clearError(), [clearError]);

  return (
    <Screen testID="login-screen" edges={['left', 'right', 'bottom']}>
      <View style={styles.logo}>
        <Logo size="lg" />
      </View>

      <Card>
        <Text style={typography.heading} accessibilityRole="header">
          Giriş Yap
        </Text>
        <Text style={typography.body}>
          Güvenli giriş sayfası açılacaktır. Şifreniz uygulamaya değil, yalnızca kimlik doğrulama sunucusuna iletilir.
        </Text>

        {error ? (
          <View style={styles.error} testID="login-error" accessibilityLiveRegion="polite" accessibilityRole="alert">
            <Ionicons name="alert-circle" size={20} color={colors.red700} />
            <Text style={styles.errorText}>{AUTH_ERROR_MESSAGES[error]}</Text>
          </View>
        ) : null}

        <Button
          testID="login-password"
          label="E-posta ile giriş yap"
          icon="mail-outline"
          variant="secondary"
          loading={busy}
          disabled={!ready || busy}
          onPress={() => login('password')}
          accessibilityHint="Güvenli giriş sayfasını açar"
        />
        <Button
          testID="login-google"
          label="Google ile devam et"
          icon="logo-google"
          variant="ghost"
          disabled={!ready || busy}
          onPress={() => login('google')}
          accessibilityHint="Google hesabınızla giriş yapmak için Google sayfasını açar"
        />
        {!ready && !busy ? (
          <View style={styles.row} testID="login-connecting">
            <ActivityIndicator color={colors.navy700} />
            <Text style={typography.caption}>Kimlik doğrulama sunucusuna bağlanılıyor…</Text>
          </View>
        ) : null}
      </Card>

      <Card>
        <Text style={typography.body}>Hesabınız yok mu?</Text>
        <Button
          testID="login-register"
          label="Hesap oluştur"
          icon="person-add-outline"
          variant="ghost"
          disabled={!ready || busy}
          onPress={() => login('register')}
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  logo: { alignItems: 'center', paddingVertical: spacing.lg },
  error: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'flex-start',
    backgroundColor: colors.red50,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  errorText: { flex: 1, color: colors.red700, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
