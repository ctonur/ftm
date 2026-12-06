import { useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CameraView, useCameraPermissions, useMicrophonePermissions, type CameraMode } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { localNowIso } from '@/features/report/time';
import { Screen } from '@/components/Screen';
import { useDraftStore } from '@/features/report/draftStore';
import { mimeTypeFor } from '@/features/report/media';
import { colors, spacing, typography } from '@/theme';

/**
 * In-app camera for photo or video evidence. The captured file is the original: it is copied into
 * the draft byte-for-byte (no re-encoding; EXIF kept). Video length is capped by the category rule.
 */
export function CameraCaptureScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const draft = useDraftStore((s) => s.drafts[id]);
  const addEvidence = useDraftStore((s) => s.addEvidence);
  const camera = useRef<CameraView>(null);
  const [camPerm, requestCam] = useCameraPermissions();
  const [micPerm, requestMic] = useMicrophonePermissions();
  const [mode, setMode] = useState<CameraMode>('picture');
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allowsVideo = draft?.rules.allowedMediaKinds.includes('video') ?? false;
  const maxSeconds = draft?.rules.maxVideoSeconds ?? 60;

  if (!camPerm) return <Screen testID="camera-screen">{null}</Screen>; // permission status loading

  if (!camPerm.granted) {
    return (
      <Screen testID="camera-screen" edges={['left', 'right', 'bottom']}>
        <Card>
          <View style={styles.center} testID="camera-permission">
            <Ionicons name="camera-outline" size={40} color={colors.gray500} />
            <Text style={[typography.heading, styles.text]}>Kamera izni gerekiyor</Text>
            <Text style={[typography.body, styles.text]}>
              {camPerm.canAskAgain
                ? 'İhlali fotoğraf veya video ile kanıtlamak için kameraya erişim izni verin.'
                : 'Kamera izni kapalı. Kanıt yalnızca uygulama içi kamerayla eklenebilir; Ayarlar’dan Trafik Gözü için kamera iznini açın.'}
            </Text>
          </View>
          {camPerm.canAskAgain ? (
            <Button testID="camera-grant" label="İzin ver" variant="secondary" onPress={() => void requestCam()} />
          ) : (
            <Button testID="camera-settings" label="Ayarları aç" variant="secondary" icon="settings-outline" onPress={() => void Linking.openSettings()} />
          )}
          <Button label="Geri dön" variant="ghost" onPress={() => router.back()} />
        </Card>
      </Screen>
    );
  }

  const store = async (uri: string, kind: 'photo' | 'video', extra: { durationSeconds?: number; width?: number; height?: number } = {}) => {
    const mimeType = mimeTypeFor(uri, kind === 'photo' ? 'image/jpeg' : null) ?? (kind === 'photo' ? 'image/jpeg' : 'video/mp4');
    await addEvidence(id, [{ uri, kind, mimeType, source: 'camera', capturedAt: localNowIso(), ...extra }]);
    router.back();
  };

  const takePhoto = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // quality 1 + exif: the device writes its normal EXIF; the file is not processed further by us.
      const pic = await camera.current?.takePictureAsync({ quality: 1, exif: true });
      if (pic) await store(pic.uri, 'photo', { width: pic.width, height: pic.height });
    } catch {
      setError('Fotoğraf çekilemedi. Lütfen tekrar deneyin.');
    } finally {
      setBusy(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      camera.current?.stopRecording();
      return;
    }
    if (!micPerm?.granted && micPerm?.canAskAgain) await requestMic(); // optional: video works muted
    setError(null);
    setRecording(true);
    const started = Date.now();
    try {
      const video = await camera.current?.recordAsync({ maxDuration: maxSeconds });
      const seconds = Math.min(maxSeconds, Math.round(((Date.now() - started) / 1000) * 10) / 10);
      if (video) await store(video.uri, 'video', { durationSeconds: seconds });
    } catch {
      setError('Video kaydedilemedi. Lütfen tekrar deneyin.');
    } finally {
      setRecording(false);
    }
  };

  return (
    <View style={styles.full} testID="camera-screen">
      <CameraView ref={camera} style={styles.full} mode={mode} facing="back" mute={!micPerm?.granted} testID="camera-view" />
      <View style={styles.controls}>
        {error ? (
          <Text style={styles.error} testID="camera-error">
            {error}
          </Text>
        ) : null}
        {mode === 'video' && !micPerm?.granted ? <Text style={styles.hint}>Mikrofon izni yok: video sessiz kaydedilecek.</Text> : null}
        {allowsVideo ? (
          <View style={styles.modes}>
            {(['picture', 'video'] as const).map((m) => (
              <Pressable
                key={m}
                testID={`camera-mode-${m}`}
                onPress={() => !recording && setMode(m)}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === m }}
                style={[styles.mode, mode === m && styles.modeActive]}
              >
                <Text style={styles.modeText}>{m === 'picture' ? 'Fotoğraf' : `Video (en fazla ${maxSeconds} sn)`}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Pressable
          testID={mode === 'picture' ? 'camera-shutter' : 'camera-record'}
          onPress={() => void (mode === 'picture' ? takePhoto() : toggleRecording())}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={mode === 'picture' ? 'Fotoğraf çek' : recording ? 'Kaydı durdur' : 'Video kaydını başlat'}
          style={[styles.shutter, recording && styles.recording]}
        >
          <Ionicons name={mode === 'picture' ? 'camera' : recording ? 'stop' : 'videocam'} size={32} color={colors.white} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  full: { flex: 1, backgroundColor: colors.gray900 },
  center: { alignItems: 'center', gap: spacing.sm },
  text: { textAlign: 'center' },
  controls: { position: 'absolute', bottom: spacing.xxl, left: 0, right: 0, alignItems: 'center', gap: spacing.md },
  modes: { flexDirection: 'row', gap: spacing.sm },
  mode: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.5)' },
  modeActive: { backgroundColor: colors.navy700 },
  modeText: { color: colors.white, fontWeight: '600' },
  shutter: { width: 76, height: 76, borderRadius: 38, backgroundColor: colors.red600, alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: colors.white },
  recording: { backgroundColor: colors.red700 },
  error: { color: colors.white, backgroundColor: colors.red700, padding: spacing.sm, borderRadius: 8 },
  hint: { color: colors.white, backgroundColor: 'rgba(0,0,0,0.6)', padding: spacing.sm, borderRadius: 8 },
});
