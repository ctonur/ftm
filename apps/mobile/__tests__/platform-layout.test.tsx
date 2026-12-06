/**
 * Layout checks under both iOS and Android platform settings.
 *
 * Scope note: this verifies the component tree renders and respects safe-area
 * insets / touch-target sizes per platform in the JS test environment. It is NOT
 * a substitute for running on a real simulator/emulator (see docs/testing/phase-1-test-report.md).
 */
import { Platform, StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';
import { HomeScreen } from '@/screens/HomeScreen';
import { MIN_TOUCH } from '@/theme';
import { renderWithProviders } from './test-utils';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

const originalOS = Platform.OS;
afterAll(() => {
  Object.defineProperty(Platform, 'OS', { value: originalOS });
});

describe.each(['ios', 'android'] as const)('Home layout on %s', (os) => {
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  });

  it('renders all home sections', async () => {
    expect(Platform.OS).toBe(os);
    await renderWithProviders(<HomeScreen />);
    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('report-violation-button')).toBeOnTheScreen();
    expect(screen.getByTestId('home-my-reports')).toBeOnTheScreen();
    expect(screen.getByTestId('home-info')).toBeOnTheScreen();
  });

  it('pads the top safe area (notch / status bar) and leaves bottom to the tab bar', async () => {
    // SafeAreaView applies insets natively, so we assert the configured edges.
    await renderWithProviders(<HomeScreen />);
    const { edges } = screen.getByTestId('home-screen').props;
    expect(edges).toMatchObject({ top: 'additive', left: 'additive', right: 'additive', bottom: 'off' });
  });

  it('primary CTA meets the minimum touch-target size', async () => {
    await renderWithProviders(<HomeScreen />);
    const style = StyleSheet.flatten(screen.getByTestId('report-violation-button').props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });
});
