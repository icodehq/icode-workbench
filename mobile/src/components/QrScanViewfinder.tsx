import { CameraView, useCameraPermissions } from 'expo-camera'
import { QrCode } from 'lucide-react-native'
import { useEffect } from 'react'
import { Linking, Platform, StyleSheet, Text, View } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated'
import { useReducedMotion, useTheme } from '../theme/ThemeProvider'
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

export function QrScanViewfinder({
  busy,
  scanLocked,
  onScanned,
  onUseDemo,
}: QrScanViewfinderProps) {
  const isWeb = Platform.OS === 'web'
  const [permission, requestPermission] = useCameraPermissions()

  return (
    <>
      <Surface padded={false}>
        <View style={styles.scanner}>
          {permission?.granted === true ? (
            <>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={
                  busy || scanLocked
                    ? undefined
                    : ({ data }) => {
                        if (data === '') return
                        onScanned(data)
                      }
                }
              />
              <View pointerEvents="none" style={styles.overlay}>
                <ScanLine top={48} left={52} right={52} distance={204} />
                <View style={[styles.corner, styles.cornerTL, { borderColor: SCAN_FG }]} />
                <View style={[styles.corner, styles.cornerTR, { borderColor: SCAN_FG }]} />
                <View style={[styles.corner, styles.cornerBL, { borderColor: SCAN_FG }]} />
                <View style={[styles.corner, styles.cornerBR, { borderColor: SCAN_FG }]} />
              </View>
            </>
          ) : isWeb ? (
            <View style={styles.webScannerPlaceholder}>
              <View style={styles.webScanFrame}>
                <QrCode size={104} color={SCAN_FG} />
                <View pointerEvents="none" style={styles.frameOverlay}>
                  <ScanLine top={6} left={6} right={6} distance={164} />
                  <View style={[styles.frameCorner, styles.frameCornerTL, { borderColor: SCAN_FG }]} />
                  <View style={[styles.frameCorner, styles.frameCornerTR, { borderColor: SCAN_FG }]} />
                  <View style={[styles.frameCorner, styles.frameCornerBL, { borderColor: SCAN_FG }]} />
                  <View style={[styles.frameCorner, styles.frameCornerBR, { borderColor: SCAN_FG }]} />
                </View>
              </View>
              <Text style={[styles.webScannerTitle, { color: SCAN_FG }]}>Scan the desktop QR code</Text>
              <Text style={[styles.webScannerBody, { color: SCAN_MUTED }]}>
                Web preview · use the demo desktop, or allow camera to scan.
              </Text>
            </View>
          ) : permission === null ? (
            <View style={styles.permissionBox}>
              <Text style={[styles.permissionBody, { color: SCAN_MUTED }]}>Checking camera access…</Text>
            </View>
          ) : (
            <View style={styles.permissionBox}>
              <Text style={[styles.permissionTitle, { color: SCAN_FG }]}>Camera access is needed</Text>
              <Text style={[styles.permissionBody, { color: SCAN_MUTED }]}>
                Scan the pairing QR code shown in iCode → Settings → Mobile on your computer.
              </Text>
              <Button
                title={permission.canAskAgain ? 'Allow camera' : 'Open settings'}
                onPress={() => {
                  if (permission.canAskAgain) void requestPermission()
                  else void Linking.openSettings()
                }}
              />
            </View>
          )}
        </View>
      </Surface>
      {isWeb ? (
        <View style={{ gap: spacing.sm }}>
          <Button title="Use demo desktop" onPress={onUseDemo} loading={busy} />
          <Button
            title={permission?.granted === true ? 'Camera ready' : 'Allow camera'}
            variant="secondary"
            disabled={permission?.granted === true || permission?.canAskAgain === false}
            onPress={() => void requestPermission()}
          />
        </View>
      ) : null}
    </>
  )
}

function ScanLine({
  top,
  left,
  right,
  distance,
}: {
  top: number
  left: number
  right: number
  distance: number
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const progress = useSharedValue(reduced ? 0.5 : 0)

  useEffect(() => {
    if (reduced) {
      progress.set(0.5)
      return
    }
    progress.set(withRepeat(
      withTiming(1, { duration: 2200, easing: Easing.bezier(0.77, 0, 0.175, 1) }),
      -1,
      true,
    ))
    return () => {
      cancelAnimation(progress)
    }
  }, [progress, reduced])

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: progress.get() * distance }],
  }))

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.scanLine,
        { top, left, right, backgroundColor: theme.green },
        animatedStyle,
      ]}
    />
  )
}

const styles = StyleSheet.create({
  scanner: {
    height: 300,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#0a0a0a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  corner: {
    position: 'absolute',
    width: 34,
    height: 34,
    borderWidth: 2,
  },
  cornerTL: { top: 48, left: 52, borderRightWidth: 0, borderBottomWidth: 0, borderTopLeftRadius: 7 },
  cornerTR: { top: 48, right: 52, borderLeftWidth: 0, borderBottomWidth: 0, borderTopRightRadius: 7 },
  cornerBL: { bottom: 48, left: 52, borderRightWidth: 0, borderTopWidth: 0, borderBottomLeftRadius: 7 },
  cornerBR: { bottom: 48, right: 52, borderLeftWidth: 0, borderTopWidth: 0, borderBottomRightRadius: 7 },
  permissionBox: {
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: spacing.sm,
  },
  permissionTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  permissionBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  webScannerPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 8,
  },
  webScanFrame: {
    width: 176,
    height: 176,
    alignItems: 'center',
    justifyContent: 'center',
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
  webScannerTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  webScannerBody: {
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
  },
  scanLine: {
    position: 'absolute',
    height: 1,
    opacity: 0.85,
  },
})
