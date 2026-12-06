import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { ListRow } from '@/components/ListRow';
import { Logo } from '@/components/Logo';
import { Screen } from '@/components/Screen';
import { StatusBadge } from '@/components/StatusBadge';
import { VIOLATION_CATEGORIES } from '@/features/reports/labels';
import { useMyReports } from '@/features/reports/useMyReports';
import { useAuthStore } from '@/stores/authStore';
import { colors, spacing, typography } from '@/theme';

const RECENT_LIMIT = 3;

export function HomeScreen() {
  const router = useRouter();
  const displayName = useAuthStore((s) => s.displayName);
  const { data: reports = [] } = useMyReports();
  const recent = reports.slice(0, RECENT_LIMIT);

  return (
    <Screen testID="home-screen" edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Logo />
      </View>

      <View style={styles.welcome}>
        <Text style={typography.title} accessibilityRole="header">
          {displayName ? `Hoş geldiniz, ${displayName}` : 'Hoş geldiniz'}
        </Text>
        <Text style={typography.body}>
          Karşılaştığınız trafik ihlallerini güvenli ve kolay bir şekilde bildirin. Bildirimleriniz yetkili
          birimlerce incelenir.
        </Text>
      </View>

      <Button
        testID="report-violation-button"
        label="İhlal Bildir"
        icon="camera"
        large
        onPress={() => router.push('/report/categories')}
        accessibilityHint="İhlal kategorisi seçme ekranını açar"
      />

      <Card
        title="Bildirimlerim"
        testID="home-my-reports"
        action={
          <Text style={styles.link} onPress={() => router.push('/reports')} accessibilityRole="link">
            Tümünü gör
          </Text>
        }
      >
        {recent.length === 0 ? (
          <EmptyState
            icon="document-text-outline"
            title="Henüz bildiriminiz yok"
            message="Gönderdiğiniz bildirimler ve durumları burada görünecek."
          />
        ) : (
          recent.map((r) => (
            <ListRow
              key={r.id}
              icon={VIOLATION_CATEGORIES.find((c) => c.code === r.category)?.icon ?? 'document-text'}
              title={r.trackingCode}
              subtitle={r.locationLabel ?? undefined}
              right={<StatusBadge status={r.status} />}
            />
          ))
        )}
      </Card>

      <Card title="Bilgilendirme" testID="home-info">
        <ListRow
          icon="shield-checkmark-outline"
          title="Kişisel verileriniz korunur"
          subtitle="Bildirimleriniz KVKK kapsamında işlenir."
        />
        <ListRow
          icon="people-outline"
          title="Son karar insan denetiminde"
          subtitle="Yapay zekâ yalnızca ön inceleme yapar; ceza kararı vermez."
        />
        <ListRow
          icon="alert-circle-outline"
          title="Acil durumlarda 112'yi arayın"
          subtitle="Bu uygulama acil yardım hattı değildir."
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'flex-start', paddingTop: spacing.sm },
  welcome: { gap: spacing.sm },
  link: { color: colors.navy500, fontWeight: '700', fontSize: 14, padding: spacing.xs },
});
