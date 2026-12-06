import { useQuery } from '@tanstack/react-query';
import type { ReportSummary } from '@trafik-gozu/shared-types';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

export const myReportsQueryKey = (sub: string | undefined) => ['reports', 'mine', sub] as const;

/**
 * The signed-in citizen's reports from GET /api/v1/reports (the API returns only the caller's
 * own reports for citizens). Disabled while signed out. No fake/demo data is ever shown.
 */
export function useMyReports() {
  const sub = useAuthStore((s) => (s.status === 'authenticated' ? s.user?.sub : undefined));
  return useQuery<ReportSummary[]>({
    queryKey: myReportsQueryKey(sub),
    queryFn: async () => (await api.listReports({ pageSize: 20 })).items,
    enabled: Boolean(sub),
    placeholderData: [],
  });
}
