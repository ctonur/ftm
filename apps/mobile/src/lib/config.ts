/**
 * Runtime configuration. Only EXPO_PUBLIC_* variables are available in the bundle,
 * and they are PUBLIC – never place secrets here.
 */
export const config = {
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:8080',
} as const;
