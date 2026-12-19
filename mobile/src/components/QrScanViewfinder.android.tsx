import { QrCode } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Linking, PermissionsAndroid, StyleSheet, Text, View } from 'react-native'
import { deviceNative } from '../device-native'
import { spacing } from '../theme/tokens'
import { Button, Surface } from './ui'

export interface QrScanViewfinderProps {
  busy: boolean
  scanLocked: boolean
  onScanned: (data: string) => void
  onUseDemo: () => void
}

// The scanner viewport stays dark in both themes, so its contents use fixed light ink.
const SCAN_FG = 'rgba(255, 255, 255, 0.92)'
const SCAN_MUTED = 'rgba(255, 255, 255, 0.62)'

type CameraState = 'checking' | 'granted' | 'denied'

/**
 * Android pairing scanner backed by ZXing (modules/icode-device) instead of
 * expo-camera/ML Kit. Keeps the Android APK free of Google Play Services.
 */
export function QrScanViewfinder(props: QrScanViewfinderProps) {
  const { busy, scanLocked, onScanned } = props
  const [camera, setCamera] = useState<CameraState>('checking')
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA)
      .then((granted) => {
        if (alive) setCamera(granted ? 'granted' : 'denied')
      })
      .catch(() => {
        if (alive) setCamera('denied')
      })
    return () => {
      alive = false
    }
  }, [])

  async function requestCamera(): Promise<boolean> {
    try {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)
      const granted = result === PermissionsAndroid.RESULTS.GRANTED
      setCamera(granted ? 'granted' : 'denied')
      return granted
    } catch {
      setCamera('denied')
      return false
    }
  }

  async function startScan(): Promise<void> {
    if (busy || scanLocked || scanning) return
    setError(null)
    if (camera !== 'granted') {
      const granted = await requestCamera()
      if (!granted) return
    }
    setScanning(true)
    try {
      const data = await deviceNative().scanQr()
      if (data !== null && data !== '') onScanned(data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the QR scanner.')
    } finally {
      setScanning(false)
    }
  }

  return (
    <Surface padded={false}>
      <View style={styles.scanner}>
        <View style={styles.scanFrame}>
          <QrCode size={92} color={SCAN_FG} />
          <View pointerEvents="none" style={styles.frameOverlay}>
            <View style={[styles.frameCorner, styles.frameCornerTL, { borderColor: SCAN_FG }]} />
            <View style={[styles.frameCorner, styles.frameCornerTR, { borderColor: SCAN_FG }]} />
            <View style={[styles.frameCorner, styles.frameCornerBL, { borderColor: SCAN_FG }]} />
            <View style={[styles.frameCorner, styles.frameCornerBR, { borderColor: SCAN_FG }]} />
          </View>
        </View>
        <Text style={[styles.title, { color: SCAN_FG }]}>Scan the desktop QR code</Text>
        <Text style={[styles.body, { color: SCAN_MUTED }]}>
          {camera === 'denied'
            ? 'Camera access is needed to scan. You can also paste the pairing code instead.'
            : 'Uses the on-device ZXing scanner — no Google services required.'}
        </Text>
        {error !== null ? <Text style={[styles.error, { color: '#fca5a5' }]}>{error}</Text> : null}
        {camera === 'denied' ? (
          <View style={styles.actions}>
            <Button title="Allow camera" onPress={() => void requestCamera()} />
            <Button title="Open settings" variant="secondary" compact onPress={() => void Linking.openSettings()} />
          </View>
        ) : (
          <Button
            title="Open scanner"
            onPress={() => void startScan()}
            loading={scanning}
            disabled={busy || scanLocked || camera !== 'granted'}
          />
        )}
      </View>
    </Surface>
  )
}

const styles = StyleSheet.create({
  scanner: {
    minHeight: 300,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#0a0a0a',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 28,
    gap: spacing.sm,
  },
  scanFrame: {
    width: 176,
    height: 176,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  frameOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  frameCorner: {
    position: 'absolute',
    width: 26,
    height: 26,
    borderWidth: 2,
  },
  frameCornerTL: { top: 0, left: 0, borderRightWidth: 0, borderBottomWidth: 0, borderTopLeftRadius: 7 },
  frameCornerTR: { top: 0, right: 0, borderLeftWidth: 0, borderBottomWidth: 0, borderTopRightRadius: 7 },
  frameCornerBL: { bottom: 0, left: 0, borderRightWidth: 0, borderTopWidth: 0, borderBottomLeftRadius: 7 },
  frameCornerBR: { bottom: 0, right: 0, borderLeftWidth: 0, borderTopWidth: 0, borderBottomRightRadius: 7 },
  title: {
    fontSize: 14.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  body: {
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
  },
  error: {
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
})
