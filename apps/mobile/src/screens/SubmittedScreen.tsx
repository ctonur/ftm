import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { colors, spacing, typography } from '@/theme';

/** Step 10 – confirmation with the tracking ID. Deliberately makes no claim of official acceptance. */
export function SubmittedScreen() {
  const { code } = useLocalSearchParams<{ code: string; id: string }>();
  const router = useRouter();
  return (
    <Screen testID="submitted-screen" edges={['top', 'left', 'right', 'bottom']}>
      <Card>
        <View style={styles.center}>
          <Ionicons name="checkmark-circle" size={64} color={colors.success} />
          <Text style={[typography.title, styles.text]} accessibilityRole="header">
            Bildiriminiz alındı
          </Text>
          <Text style={typography.caption}>Takip numaranız</Text>
          <Text style={styles.code} testID="tracking-code" selectable accessibilityLabel={`Takip numarası ${code}`}>
            {code}
          </Text>
        </View>
        <Text style={typography.body}>
          Bildiriminiz incelemeye alınacaktır. Durumunu “Bildirimlerim” bölümünden takip edebilirsiniz.
        </Text>
        <Text style={typography.caption} testID="submitted-disclaimer">
          Bu kayıt, bildiriminizin Emniyet Genel Müdürlüğü veya başka bir resmî kurum tarafından kabul edildiği ya da işlem başlatıldığı anlamına
          gelmez.
        </Text>
      </Card>
      <Button testID="submitted-my-reports" label="Bildirimlerime git" variant="secondary" icon="document-text-outline" onPress={() => router.replace('/reports')} />
      <Button label="Ana sayfa" variant="ghost" icon="home-outline" onPress={() => router.replace('/home')} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: spacing.sm },
  text: { textAlign: 'center' },
  code: { fontSize: 28, fontWeight: '800', letterSpacing: 1, color: colors.navy900 },
});
