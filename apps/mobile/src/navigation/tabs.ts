import type { Ionicons } from '@expo/vector-icons';

type IconName = keyof typeof Ionicons.glyphMap;

/** Bottom navigation definition – single source for the tab layout and tests. */
export const TABS: readonly { name: string; title: string; icon: IconName; iconActive: IconName; headerShown: boolean }[] = [
  { name: 'home', title: 'Ana Sayfa', icon: 'home-outline', iconActive: 'home', headerShown: false },
  { name: 'reports', title: 'Bildirimlerim', icon: 'document-text-outline', iconActive: 'document-text', headerShown: true },
  { name: 'profile', title: 'Profil', icon: 'person-outline', iconActive: 'person', headerShown: true },
  { name: 'settings', title: 'Ayarlar', icon: 'settings-outline', iconActive: 'settings', headerShown: true },
];
