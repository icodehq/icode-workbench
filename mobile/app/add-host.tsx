import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRouter } from 'expo-router'
import { Clipboard, QrCode } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated'
import { SegmentedControl, type SegmentOption } from '../src/components/SegmentedControl'
import { AppBar, Button, Field, Notice, Screen, Surface, TextField } from '../src/components/ui'
import { errorHaptic, successHaptic } from '../src/haptics'
import { useHostCatalog } from '../src/hosts/HostCatalogProvider'
import { completePairing } from '../src/hosts/pairing-flow'
import { createDemoPairingPayload } from '../src/preview/demo'
import { useReducedMotion, useTheme } from '../src/theme/ThemeProvider'
import { spacing } from '../src/theme/tokens'
import { errorMessage } from '../src/transport/errors'

type Mode = 'scan' | 'paste'

export default function AddHostScreen() {
  const theme = useTheme()
  const router = useRouter()
  const { addHost } = useHostCatalog()
  const isWeb = Platform.OS === 'web'
  const [permission, requestPermission] = useCameraPermissions()
  const [mode, setMode] = useState<Mode>('scan')
  const [manual, setManual] = useState('')
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [scanLocked, setScanLocked] = useState(false)

  async function pair(raw: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setStage('Validating pairing code…')
    try {
      const result = await completePairing(raw, { onStage: setStage })
      await addHost(result.host)
      successHaptic()
      router.replace('/hosts')
    } catch (cause) {
      errorHaptic()
      setError(errorMessage(cause, 'Could not pair with the desktop.'))
      setStage('')
    } finally {
      setBusy(false)
    }
  }

  function resetScan(): void {
    setError(null)
    setScanLocked(false)
  }

  const scanMode = mode === 'scan'
  const modeOptions: SegmentOption<Mode>[] = [
    {
      value: 'scan',
      label: 'Scan QR',
      icon: (active) => <QrCode size={16} color={active ? theme.text : theme.muted} />,
    },
    {
      value: 'paste',
      label: 'Paste code',
      icon: (active) => <Clipboard size={16} color={active ? theme.text : theme.muted} />,
    },
  ]

  return (
    <Screen>
      <AppBar title="Add host" subtitle="Pair with iCode on your computer" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <SegmentedControl
          options={modeOptions}
          value={mode}
          onChange={(next) => {
            setMode(next)
            setError(null)
            setScanLocked(false)
          }}
        />
        {isWeb ? (
          <Notice
            tone="info"
            message="Web preview uses the demo desktop. Camera scanning and pinned pairing run in the native app."
          />
        ) : null}

        {error !== null ? <Notice message={error} /> : null}

        {scanMode ? (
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
                            setScanLocked(true)
                            void pair(data)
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
                  <ActivityIndicator color={theme.muted} />
                </View>
              ) : (
                <View style={styles.permissionBox}>
                  <Text style={[styles.permissionTitle, { color: theme.text }]}>Camera access is needed</Text>
                  <Text style={[styles.permissionBody, { color: theme.muted }]}>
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
                <Button
                  title="Use demo desktop"
                  onPress={() => void pair(createDemoPairingPayload())}
                  loading={busy}
                />
                <Button
                  title={permission?.granted === true ? 'Camera ready' : 'Allow camera'}
                  variant="secondary"
                  disabled={permission?.granted === true || permission?.canAskAgain === false}
                  onPress={() => void requestPermission()}
                />
              </View>
            ) : null}
          </>
        ) : (
          <Surface>
            <Field label="Pairing payload or link">
              <TextField
                value={manual}
                onChangeText={setManual}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={'{"v":1,...}\n\nor icode://pair?p=...'}
                style={styles.manualInput}
              />
            </Field>
            <Button
              title="Pair host"
              onPress={() => void pair(manual)}
              loading={busy}
              disabled={manual.trim() === ''}
              style={{ marginTop: spacing.md }}
            />
            {isWeb ? (
              <Button
                title="Use demo desktop"
                variant="secondary"
                onPress={() => void pair(createDemoPairingPayload())}
                loading={busy}
                style={{ marginTop: spacing.sm }}
              />
            ) : null}
          </Surface>
        )}

        {busy ? (
          <Surface>
            <View style={styles.busyRow}>
              <ActivityIndicator color={theme.muted} />
              <Text style={[styles.stage, { color: theme.text }]}>{stage || 'Pairing…'}</Text>
            </View>
          </Surface>
        ) : null}

        {scanMode && scanLocked && !busy ? (
          <Button title="Scan again" variant="secondary" onPress={resetScan} />
        ) : null}

        <View style={styles.help}>
          <Text style={[styles.helpTitle, { color: theme.text }]}>How pairing works</Text>
          <Text style={[styles.helpLine, { color: theme.muted }]}>1. Open iCode on your computer.</Text>
          <Text style={[styles.helpLine, { color: theme.muted }]}>2. Go to Settings → Mobile and enable mobile access.</Text>
          <Text style={[styles.helpLine, { color: theme.muted }]}>3. Show the pairing code and scan it here before it expires.</Text>
          <Text style={[styles.helpSecurity, { color: theme.faint }]}>
            The desktop key is pinned from the QR code and verified before this phone sends anything.
          </Text>
        </View>
      </ScrollView>
    </Screen>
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

// The scanner viewport stays dark in both themes, so its contents use fixed light ink.
const SCAN_FG = 'rgba(255, 255, 255, 0.92)'
const SCAN_MUTED = 'rgba(255, 255, 255, 0.62)'

const styles = StyleSheet.create({
  content: {
    padding: spacing.lg,
    paddingBottom: 40,
    gap: spacing.md,
  },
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
  permissionTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  permissionBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  manualInput: {
    minHeight: 140,
    fontFamily: 'monospace',
    fontSize: 13,
    textAlignVertical: 'top',
  },
  busyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  stage: {
    fontSize: 13,
  },
  help: {
    paddingTop: spacing.sm,
    gap: 5,
  },
  helpTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  helpLine: {
    fontSize: 13,
    lineHeight: 19,
  },
  helpSecurity: {
    marginTop: 4,
    fontSize: 11.5,
    lineHeight: 16,
  },
})
