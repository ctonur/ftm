/**
 * Every initial screen renders with its key content.
 * expo-router's `useRouter` is mocked here; real navigation is covered in navigation.test.tsx.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { HomeScreen } from '@/screens/HomeScreen';
import { LoginScreen } from '@/screens/LoginScreen';
import { MyReportsScreen } from '@/screens/MyReportsScreen';
import { ProfileScreen } from '@/screens/ProfileScreen';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { SplashScreen, SPLASH_DURATION_MS } from '@/screens/SplashScreen';
import { getOidcSession } from '@/features/auth/session';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { renderWithProviders, b64urlJson } from './test-utils';

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
}));

const initialAuthState = useAuthStore.getState();

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  // Full reset (incl. actions a test may have replaced), then a signed-out user.
  useAuthStore.setState(initialAuthState, true);
  useAuthStore.setState({ status: 'anonymous' });
});

describe('SplashScreen', () => {
  // Real timers on purpose: Jest fake timers deadlock RNTL 14's async render.
  it('renders logo and tagline, then redirects to home', async () => {
    await renderWithProviders(<SplashScreen />);
    expect(screen.getByTestId('splash-screen')).toBeOnTheScreen();
    expect(screen.getByLabelText('Trafik Gözü logosu')).toBeOnTheScreen();
    expect(screen.getByText('Güvenli trafik için vatandaş gözü')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/home'), { timeout: SPLASH_DURATION_MS + 2000 });
  });
});

describe('HomeScreen', () => {
  it('renders logo, welcome, primary CTA, my reports and information sections', async () => {
    await renderWithProviders(<HomeScreen />);
    expect(screen.getByLabelText('Trafik Gözü logosu')).toBeOnTheScreen();
    expect(screen.getByText('Hoş geldiniz')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'İhlal Bildir' })).toBeOnTheScreen();
    expect(screen.getByTestId('home-my-reports')).toBeOnTheScreen();
    expect(screen.getByText('Bildirimlerim')).toBeOnTheScreen();
    expect(screen.getByText('Henüz bildiriminiz yok')).toBeOnTheScreen();
    expect(screen.getByTestId('home-info')).toBeOnTheScreen();
    expect(screen.getByText('Bilgilendirme')).toBeOnTheScreen();
  });

  it('states that AI never makes the final decision', async () => {
    await renderWithProviders(<HomeScreen />);
    expect(screen.getByText(/ceza kararı vermez/)).toBeOnTheScreen();
  });

  it('"İhlal Bildir" opens the report categories screen', async () => {
    await renderWithProviders(<HomeScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'İhlal Bildir' }));
    expect(mockPush).toHaveBeenCalledWith('/report/categories');
  });
});

describe('LoginScreen (Keycloak, Authorization Code + PKCE)', () => {
  const AuthSession = jest.requireMock('expo-auth-session') as {
    AuthRequest: { last: { config: Record<string, any>; promptAsync: jest.Mock } | null; nextResult: unknown };
    exchangeCodeAsync: jest.Mock;
  };

  beforeEach(() => {
    useAuthStore.setState({ status: 'anonymous', user: null, displayName: null, error: null });
    useAuthStore.getState().attach(getOidcSession());
    AuthSession.AuthRequest.last = null;
  });

  it('offers e-mail, Google and registration – no password field in the app', async () => {
    await renderWithProviders(<LoginScreen />);
    expect(screen.getByRole('button', { name: 'E-posta ile giriş yap' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Google ile devam et' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Hesap oluştur' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Şifre')).toBeNull();
  });

  it('starts a PKCE (S256) code flow with the public client and no secret', async () => {
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-password')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-password'));
    const cfg = AuthSession.AuthRequest.last!.config;
    expect(cfg).toMatchObject({ clientId: 'trafik-gozu-mobile', redirectUri: 'trafikgozu://auth/callback', usePKCE: true, codeChallengeMethod: 'S256', responseType: 'code' });
    expect(cfg).not.toHaveProperty('clientSecret');
    expect(cfg.extraParams).not.toHaveProperty('kc_idp_hint');
  });

  it('Google button uses Keycloak identity brokering (kc_idp_hint=google)', async () => {
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-google')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-google'));
    expect(AuthSession.AuthRequest.last!.config.extraParams).toMatchObject({ kc_idp_hint: 'google' });
  });

  it('"Hesap oluştur" opens Keycloak registration (prompt=create)', async () => {
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-register')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-register'));
    expect(AuthSession.AuthRequest.last!.config.extraParams).toMatchObject({ prompt: 'create' });
  });

  it('exchanges the returned code (with the PKCE verifier) and signs the user in', async () => {
    const b64 = (o: unknown) => b64urlJson(o);
    AuthSession.AuthRequest.nextResult = { type: 'success', params: { code: 'auth-code-1' } };
    AuthSession.exchangeCodeAsync.mockResolvedValueOnce({
      accessToken: `${b64({ alg: 'RS256' })}.${b64({ sub: 'kc-1', name: 'Demo Vatandaş', email: 'vatandas@trafikgozu.local', realm_access: { roles: ['CITIZEN'] } })}.s`,
      refreshToken: 'rt-1',
      expiresIn: 300,
    });
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-password')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-password'));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    expect(AuthSession.exchangeCodeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'auth-code-1', clientId: 'trafik-gozu-mobile', extraParams: { code_verifier: 'test-code-verifier' } }),
      expect.anything(),
    );
    expect(useAuthStore.getState().user?.email).toBe('vatandas@trafikgozu.local');
  });

  it.each([
    ['user cancels the browser', { type: 'cancel' }, 'Giriş iptal edildi.'],
    ['provider returns an error', { type: 'error', params: { error: 'server_error' } }, 'Giriş sırasında bir hata oluştu. Lütfen tekrar deneyin.'],
  ])('shows a Turkish error when the %s', async (_n, result, message) => {
    AuthSession.AuthRequest.nextResult = result;
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-password')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-password'));
    expect(await screen.findByTestId('login-error')).toBeOnTheScreen();
    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(useAuthStore.getState().status).toBe('anonymous');
  });

  it('shows a network error when the token exchange fails', async () => {
    AuthSession.AuthRequest.nextResult = { type: 'success', params: { code: 'c' } };
    AuthSession.exchangeCodeAsync.mockRejectedValueOnce(new Error('Network request failed'));
    await renderWithProviders(<LoginScreen />);
    await waitFor(() => expect(screen.getByTestId('login-password')).toBeEnabled());
    await fireEvent.press(screen.getByTestId('login-password'));
    expect(await screen.findByTestId('login-error')).toHaveTextContent(/İnternet bağlantınızı/);
  });
});

// ReportCategoriesScreen: see report-flow.test.tsx (Phase 4).

describe('MyReportsScreen', () => {
  it('shows empty state and a login prompt for anonymous users', async () => {
    await renderWithProviders(<MyReportsScreen />);
    expect(screen.getByTestId('my-reports-empty')).toBeOnTheScreen();
    expect(screen.getByText('Bildirimlerinizi takip etmek için giriş yapın.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Giriş Yap' }));
    expect(mockPush).toHaveBeenCalledWith('/login');
  });
});

describe('ProfileScreen', () => {
  it('renders guest identity and navigates to login and settings', async () => {
    await renderWithProviders(<ProfileScreen />);
    expect(screen.getByText('Misafir kullanıcı')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('profile-login-button'));
    expect(mockPush).toHaveBeenCalledWith('/login');
    await fireEvent.press(screen.getByTestId('profile-settings'));
    expect(mockPush).toHaveBeenCalledWith('/settings');
  });
});

describe('ProfileScreen (signed in)', () => {
  it('shows the user from the token and logs out', async () => {
    const signOut = jest.fn(async () => useAuthStore.setState({ status: 'anonymous', user: null, displayName: null }));
    useAuthStore.setState({
      status: 'authenticated',
      displayName: 'Demo İnceleme',
      user: { sub: 'kc-2', email: 'inceleme@trafikgozu.local', name: 'Demo İnceleme', roles: ['CITIZEN', 'REVIEWER'], identityProvider: null },
      signOut,
    });
    await renderWithProviders(<ProfileScreen />);
    expect(screen.getByText('Demo İnceleme')).toBeOnTheScreen();
    expect(screen.getByTestId('profile-subtitle')).toHaveTextContent('inceleme@trafikgozu.local · İnceleme görevlisi');
    await fireEvent.press(screen.getByTestId('profile-logout-button'));
    expect(signOut).toHaveBeenCalled();
  });
});

describe('SettingsScreen', () => {
  beforeEach(() => useSettingsStore.setState({ notificationsEnabled: true, confirmLocationSharing: true }));

  it('renders sections and toggles update the store', async () => {
    await renderWithProviders(<SettingsScreen />);
    expect(screen.getByText('Bildirimler')).toBeOnTheScreen();
    expect(screen.getByText('Gizlilik')).toBeOnTheScreen();
    expect(screen.getByText('Sürüm')).toBeOnTheScreen();
    await fireEvent(screen.getByTestId('settings-notifications'), 'valueChange', false);
    expect(useSettingsStore.getState().notificationsEnabled).toBe(false);
    await fireEvent(screen.getByTestId('settings-location-confirm'), 'valueChange', false);
    expect(useSettingsStore.getState().confirmLocationSharing).toBe(false);
  });
});
