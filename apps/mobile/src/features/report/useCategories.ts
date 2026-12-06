import { useQuery } from '@tanstack/react-query';
import type { ViolationCategory } from '@trafik-gozu/shared-types';
import { api } from '@/lib/api';

/** Active categories from the server catalogue (Phase 4: "Yanlış Park"). New categories need no app release. */
export function useCategories() {
  return useQuery<ViolationCategory[]>({
    queryKey: ['categories'],
    queryFn: () => api.listCategories(),
    staleTime: 10 * 60_000,
  });
}
