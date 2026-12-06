import { colors } from '@/theme';

export const stackScreenOptions = {
  headerStyle: { backgroundColor: colors.navy900 },
  headerTintColor: colors.white,
  headerTitleStyle: { fontWeight: '700' as const },
  contentStyle: { backgroundColor: colors.gray100 },
};

export const tabScreenOptions = {
  headerStyle: { backgroundColor: colors.navy900 },
  headerTintColor: colors.white,
  headerTitleStyle: { fontWeight: '700' as const },
  tabBarActiveTintColor: colors.red600,
  tabBarInactiveTintColor: colors.gray500,
  tabBarStyle: { backgroundColor: colors.white, borderTopColor: colors.gray300 },
  tabBarLabelStyle: { fontSize: 12, fontWeight: '600' as const },
};
