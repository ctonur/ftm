import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { useAuthStore } from '@/stores/authStore';
import { colors, spacing, typography } from '@/theme';

export function ProfileScreen() {
  const router = useRouter();
  const { status, displayName, user, signOut } = useAuthStore();
  const isAuthenticated = status === 'authenticated';
  const roleLabel = user?.roles.includes('ADMIN') ? 'Yönetici' : user?.roles.includes('REVIEWER') ? 'İnceleme görevlisi' : 'Vatandaş';

  return (
    <Screen testID="profile-screen">
      <Card>
        <View style={styles.identity}>
          <View style={styles.avatar}>
            <Ionicons name="person" size={32} color={colors.white} />
          </View>
          <View style={styles.flex}>
            <Text style={typography.heading}>{isAuthenticated ? displayName : 'Misafir kullanıcı'}</Text>
            <Text style={typography.caption} testID="profile-subtitle">
              {isAuthenticated
                ? [user?.email, roleLabel, user?.identityProvider === 'google' ? 'Google' : null].filter(Boolean).join(' · ')
                : 'Bildirim göndermek için giriş yapmanız gerekir.'}
            </Text>
          </View>
        </View>
        {isAuthenticated ? (
          <Button testID="profile-logout-button" label="Çıkış Yap" variant="ghost" icon="log-out-outline" onPress={() => void signOut()} />
        ) : (
          <Button
            testID="profile-login-button"
            label="Giriş Yap"
            variant="secondary"
            icon="log-in-outline"
            onPress={() => router.push('/login')}
          />
        )}
      </Card>

      <Card title="Hesap">
        <ListRow icon="settings-outline" title="Ayarlar" onPress={() => router.push('/settings')} testID="profile-settings" />
        <ListRow icon="document-lock-outline" title="KVKK Aydınlatma Metni" subtitle="Yakında" />
        <ListRow icon="help-circle-outline" title="Yardım ve SSS" subtitle="Yakında" />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.navy700,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: { flex: 1, gap: 2 },
});
