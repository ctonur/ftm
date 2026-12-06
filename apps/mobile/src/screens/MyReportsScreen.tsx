import { useRouter } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { StatusBadge } from '@/components/StatusBadge';
import { selectDraftsOf, useDraftStore } from '@/features/report/draftStore';
import { VIOLATION_CATEGORIES } from '@/features/reports/labels';
import { useMyReports } from '@/features/reports/useMyReports';
import { useAuthStore } from '@/stores/authStore';

export function MyReportsScreen() {
  const router = useRouter();
  const sub = useAuthStore((s) => (s.status === 'authenticated' ? s.user?.sub : undefined));
  const isAuthenticated = Boolean(sub);
  const { data: reports = [] } = useMyReports();
  const drafts = useDraftStore(useShallow((s) => selectDraftsOf(s.drafts, sub)));

  return (
    <Screen testID="my-reports-screen">
      {drafts.length > 0 ? (
        <Card title="Taslaklar (bu cihazda)" testID="my-drafts">
          {drafts.map((d) => {
            const pending = d.submission && d.submission.phase !== 'submitted';
            return (
              <ListRow
                key={d.id}
                testID={`draft-${d.id}`}
                icon={pending ? 'cloud-upload-outline' : 'create-outline'}
                title={d.categoryLabel}
                subtitle={
                  pending
                    ? 'Gönderim yarım kaldı – devam etmek için dokunun'
                    : `${d.evidence.length} kanıt · ${new Date(d.updatedAt).toLocaleString('tr-TR')}`
                }
                onPress={() => router.push(pending ? `/report/draft/${d.id}/review` : `/report/draft/${d.id}`)}
              />
            );
          })}
        </Card>
      ) : null}

      <Card title="Bildirimlerim">
        {reports.length === 0 ? (
          <EmptyState
            icon="document-text-outline"
            title="Henüz bildiriminiz yok"
            message={
              isAuthenticated
                ? 'İlk bildiriminizi oluşturduğunuzda burada takip edebilirsiniz.'
                : 'Bildirimlerinizi takip etmek için giriş yapın.'
            }
            testID="my-reports-empty"
          />
        ) : (
          reports.map((r) => (
            <ListRow
              key={r.id}
              testID={`report-${r.trackingCode}`}
              icon={VIOLATION_CATEGORIES.find((c) => c.code === r.category)?.icon ?? 'document-text'}
              title={r.trackingCode}
              subtitle={[r.categoryLabel, r.locationLabel].filter(Boolean).join(' · ') || undefined}
              right={<StatusBadge status={r.status} />}
            />
          ))
        )}
      </Card>
      {!isAuthenticated ? (
        <Button label="Giriş Yap" variant="secondary" icon="log-in-outline" onPress={() => router.push('/login')} />
      ) : null}
    </Screen>
  );
}
