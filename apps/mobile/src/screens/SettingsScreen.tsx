import { Switch, Text } from 'react-native';
import Constants from 'expo-constants';
import { Card } from '@/components/Card';
import { ListRow } from '@/components/ListRow';
import { Screen } from '@/components/Screen';
import { useSettingsStore } from '@/stores/settingsStore';
import { colors, typography } from '@/theme';

export function SettingsScreen() {
  const { notificationsEnabled, confirmLocationSharing, setNotificationsEnabled, setConfirmLocationSharing } =
    useSettingsStore();
  const version = Constants.expoConfig?.version ?? '—';

  return (
    <Screen testID="settings-screen">
      <Card title="Bildirimler">
        <ListRow
          icon="notifications-outline"
          title="Durum bildirimleri"
          subtitle="Bildiriminizin durumu değiştiğinde haber verilsin"
          right={
            <Switch
              testID="settings-notifications"
              value={notificationsEnabled}
              onValueChange={setNotificationsEnabled}
              trackColor={{ true: colors.navy500, false: colors.gray300 }}
              accessibilityLabel="Durum bildirimleri"
            />
          }
        />
      </Card>
      <Card title="Gizlilik">
        <ListRow
          icon="location-outline"
          title="Konum paylaşımından önce sor"
          subtitle="Her bildirimde konum eklemeden önce onay iste"
          right={
            <Switch
              testID="settings-location-confirm"
              value={confirmLocationSharing}
              onValueChange={setConfirmLocationSharing}
              trackColor={{ true: colors.navy500, false: colors.gray300 }}
              accessibilityLabel="Konum paylaşımından önce sor"
            />
          }
        />
      </Card>
      <Card title="Uygulama">
        <ListRow icon="information-circle-outline" title="Sürüm" right={<Text style={typography.caption}>{version}</Text>} />
      </Card>
    </Screen>
  );
}
