import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { useDraftStore } from '@/features/report/draftStore';
import { useCategories } from '@/features/report/useCategories';
import { useAuthStore } from '@/stores/authStore';
import { colors, spacing, typography } from '@/theme';

type IconName = keyof typeof Ionicons.glyphMap;

/**
 * Step 1 – choose the violation. Categories come from the server catalogue, so new categories
 * appear without an app update. Reporting requires a signed-in user (drafts belong to their owner).
 */
export function ReportCategoriesScreen() {
  const router = useRouter();
  const user = useAuthStore((s) => (s.status === 'authenticated' ? s.user : null));
  const createDraft = useDraftStore((s) => s.createDraft);
  const { data: categories, isLoading, isError, refetch } = useCategories();
  const [busy, setBusy] = useState<string | null>(null);

  if (!user) {
    return (
      <Screen testID="report-categories-screen" edges={['left', 'right', 'bottom']}>
        <Card>
          <EmptyState icon="lock-closed-outline" title="Giriş yapmanız gerekiyor" message="İhlal bildirebilmek için önce giriş yapın." testID="report-login-required" />
          <Button label="Giriş Yap" variant="secondary" icon="log-in-outline" onPress={() => router.push('/login')} testID="report-login" />
        </Card>
      </Screen>
    );
  }

  const start = async (code: string) => {
    const cat = categories?.find((c) => c.code === code);
    if (!cat || busy) return;
    setBusy(code);
    try {
      const draft = await createDraft({
        ownerSub: user.sub,
        category: cat.code,
        categoryLabel: cat.label,
        rules: { code: cat.code, minEvidence: cat.minEvidence, maxEvidence: cat.maxEvidence, allowedMediaKinds: cat.allowedMediaKinds, maxVideoSeconds: cat.maxVideoSeconds },
      });
      router.replace(`/report/draft/${draft.id}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen testID="report-categories-screen" edges={['left', 'right', 'bottom']}>
      <Text style={typography.body}>Bildirmek istediğiniz ihlal türünü seçin.</Text>
      <Card>
        {isLoading ? (
          <View style={styles.center} testID="categories-loading">
            <ActivityIndicator color={colors.navy700} />
          </View>
        ) : isError ? (
          <View style={styles.gap} testID="categories-error">
            <Text style={typography.body}>Kategoriler yüklenemedi. İnternet bağlantınızı kontrol edin.</Text>
            <Button label="Tekrar dene" variant="ghost" icon="refresh" onPress={() => void refetch()} />
          </View>
        ) : (
          categories?.map((c) => (
            <ListRow
              key={c.code}
              testID={`category-${c.code}`}
              icon={(c.icon as IconName | null) ?? 'alert-circle-outline'}
              title={c.label}
              subtitle={c.description ?? undefined}
              onPress={() => void start(c.code)}
              right={busy === c.code ? <ActivityIndicator color={colors.navy700} /> : undefined}
            />
          ))
        )}
      </Card>
      <Text style={typography.caption}>Diğer ihlal türleri ilerleyen sürümlerde eklenecektir.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: spacing.lg, alignItems: 'center' },
  gap: { gap: spacing.md },
});
