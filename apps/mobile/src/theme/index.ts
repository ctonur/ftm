/**
 * Trafik Gözü design tokens – public-service palette:
 * navy (trust/authority), white (clarity), red accent (alerts/primary action), neutral grays.
 * All text/background pairs below meet WCAG AA contrast (≥ 4.5:1 for body text).
 */
export const colors = {
  navy900: '#0A1F44',
  navy700: '#13336B',
  navy500: '#24508F',
  navy100: '#E6ECF5',
  white: '#FFFFFF',
  red600: '#C8102E',
  red700: '#A50D26',
  red50: '#FDECEF',
  gray900: '#1F2933',
  gray700: '#3E4C59',
  gray500: '#616E7C',
  gray300: '#CBD2D9',
  gray100: '#F2F4F7',
  success: '#1E7B46',
  warning: '#9A6200',
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = { sm: 6, md: 10, lg: 16, pill: 999 } as const;

export const typography = {
  title: { fontSize: 24, fontWeight: '700' as const, color: colors.navy900 },
  heading: { fontSize: 18, fontWeight: '700' as const, color: colors.navy900 },
  body: { fontSize: 15, fontWeight: '400' as const, color: colors.gray900 },
  caption: { fontSize: 13, fontWeight: '400' as const, color: colors.gray500 },
  button: { fontSize: 16, fontWeight: '700' as const },
} as const;

/** Minimum touch target (Apple HIG 44pt / Material 48dp). */
export const MIN_TOUCH = 48;
