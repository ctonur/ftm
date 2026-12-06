import { useState } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { getOidcSession } from '@/features/auth/session';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { useDraftStore } from '@/features/report/draftStore';
import { createQueryClient } from '@/lib/queryClient';
import { stackScreenOptions } from '@/navigation/options';
import { useAuthStore } from '@/stores/authStore';


/** Deep links into a modal/stack screen (e.g. trafikgozu://login) get the tabs underneath, so "back" works. */
export const unstable_settings = { anchor: '(tabs)' };

export default function RootLayout() {
  const [queryClient] = useState(createQueryClient);
  // Bind the UI store to the OIDC session once (before the splash screen restores the session).
  useState(() => useAuthStore.getState().attach(getOidcSession()));
  // Drafts live on the device (expo-file-system); bound once, loaded by the splash screen.
  useState(() => useDraftStore.getState().attach(fileDraftStorage));

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <Stack screenOptions={stackScreenOptions}>
          <Stack.Screen name="index" options={{ headerShown: false, animation: 'fade' }} />
          <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: 'fade' }} />
          <Stack.Screen name="login" options={{ title: 'Giriş', presentation: 'modal' }} />
          <Stack.Screen name="report/categories" options={{ title: 'İhlal Bildir' }} />
          <Stack.Screen name="report/draft/[id]/index" options={{ title: 'Kanıt ve Bilgiler' }} />
          <Stack.Screen name="report/draft/[id]/camera" options={{ title: 'Kamera', headerShown: false }} />
          <Stack.Screen name="report/draft/[id]/review" options={{ title: 'Kontrol ve Onay' }} />
          <Stack.Screen name="report/submitted" options={{ title: 'Bildirim Alındı', headerBackVisible: false, gestureEnabled: false }} />
        </Stack>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
