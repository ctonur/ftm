/**
 * Integration tests against the REAL route tree in src/app using expo-router's test renderer.
 */
import { b64urlJson } from './test-utils';
import { fireEvent, renderRouter, screen, testRouter } from 'expo-router/testing-library';
import { SPLASH_DURATION_MS } from '@/screens/SplashScreen';
import { TABS } from '@/navigation/tabs';

const APP_DIR = './src/app';

describe('App navigation (real routes)', () => {
  it('starts on the splash screen and redirects to home', async () => {
    await renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('splash-screen')).toBeOnTheScreen();
    expect(await screen.findByTestId('home-screen', {}, { timeout: SPLASH_DURATION_MS + 2000 })).toBeOnTheScreen();
    expect(screen).toHavePathname('/home');
  });

  it('renders the bottom navigation with all tabs', async () => {
    await renderRouter(APP_DIR, { initialUrl: '/home' });
    for (const tab of TABS) {
      expect(screen.getByTestId(`tab-${tab.name}`)).toBeOnTheScreen();
    }
  });

  it('switches screens via the bottom navigation', async () => {
    await renderRouter(APP_DIR, { initialUrl: '/home' });

    await fireEvent.press(screen.getByTestId('tab-reports'));
    expect(screen).toHavePathname('/reports');
    expect(screen.getByTestId('my-reports-screen')).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('tab-profile'));
    expect(screen).toHavePathname('/profile');
    expect(screen.getByTestId('profile-screen')).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('tab-settings'));
    expect(screen).toHavePathname('/settings');
    expect(screen.getByTestId('settings-screen')).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('tab-home'));
    expect(screen).toHavePathname('/home');
  });

  it('"İhlal Bildir" pushes the categories screen and back returns home', async () => {
    await renderRouter(APP_DIR, { initialUrl: '/home' });
    await fireEvent.press(screen.getByTestId('report-violation-button'));
    expect(screen).toHavePathname('/report/categories');
    expect(screen.getByTestId('report-categories-screen')).toBeOnTheScreen();
    await testRouter.back();
    expect(screen).toHavePathname('/home');
  });

  it('opens login from profile', async () => {
    await renderRouter(APP_DIR, { initialUrl: '/profile' });
    await fireEvent.press(screen.getByTestId('profile-login-button'));
    expect(screen).toHavePathname('/login');
    expect(screen.getByTestId('login-screen')).toBeOnTheScreen();
  });

  it.each(['/home', '/reports', '/profile', '/settings', '/login', '/report/categories'])(
    'deep link %s resolves to a screen',
    async (url) => {
      await renderRouter(APP_DIR, { initialUrl: url });
      expect(screen).toHavePathname(url);
    },
  );
});

describe('Session restoration on app start (real routes)', () => {
  const AuthSession = jest.requireMock('expo-auth-session') as { refreshAsync: jest.Mock };
  const SecureStore = jest.requireMock('expo-secure-store') as { __store: Map<string, string> };
  const b64 = (o: unknown) => b64urlJson(o);

  it('restores a stored session during the splash and shows the signed-in profile', async () => {
    SecureStore.__store.set('tg.auth.refresh_token', 'stored-refresh-token');
    AuthSession.refreshAsync.mockResolvedValueOnce({
      accessToken: `${b64({ alg: 'RS256' })}.${b64({ sub: 'kc-1', name: 'Demo Vatandaş', email: 'vatandas@trafikgozu.local', realm_access: { roles: ['CITIZEN'] } })}.s`,
      refreshToken: 'rotated-refresh-token',
      expiresIn: 300,
    });

    await renderRouter(APP_DIR, { initialUrl: '/' });
    expect(await screen.findByTestId('home-screen', {}, { timeout: SPLASH_DURATION_MS + 3000 })).toBeOnTheScreen();
    expect(screen.getByText('Hoş geldiniz, Demo Vatandaş')).toBeOnTheScreen();

    expect(AuthSession.refreshAsync).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'stored-refresh-token', clientId: 'trafik-gozu-mobile' }),
      expect.anything(),
    );
    expect(SecureStore.__store.get('tg.auth.refresh_token')).toBe('rotated-refresh-token');

    await fireEvent.press(screen.getByTestId('tab-profile'));
    expect(screen.getByTestId('profile-subtitle')).toHaveTextContent('vatandas@trafikgozu.local · Vatandaş');
  });

  it('clears an expired stored session and continues as a guest', async () => {
    SecureStore.__store.set('tg.auth.refresh_token', 'expired-refresh-token');
    AuthSession.refreshAsync.mockRejectedValueOnce(Object.assign(new Error('Token is not active'), { code: 'invalid_grant' }));

    await renderRouter(APP_DIR, { initialUrl: '/' });
    expect(await screen.findByTestId('home-screen', {}, { timeout: SPLASH_DURATION_MS + 3000 })).toBeOnTheScreen();
    expect(screen.getByText('Hoş geldiniz')).toBeOnTheScreen();
    expect(SecureStore.__store.has('tg.auth.refresh_token')).toBe(false);
  });
});
