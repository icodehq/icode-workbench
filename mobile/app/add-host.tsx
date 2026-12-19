import { useRouter } from 'expo-router'
import { Clipboard, QrCode } from 'lucide-react-native'
import { useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { QrScanViewfinder } from '../src/components/QrScanViewfinder'
import { SegmentedControl, type SegmentOption } from '../src/components/SegmentedControl'
import { AppBar, Button, Field, Notice, Screen, Surface, TextField } from '../src/components/ui'
import { errorHaptic, successHaptic } from '../src/haptics'
import { useHostCatalog } from '../src/hosts/HostCatalogProvider'
import { completePairing } from '../src/hosts/pairing-flow'
import { createDemoPairingPayload } from '../src/preview/demo'
import { useTheme } from '../src/theme/ThemeProvider'
import { spacing } from '../src/theme/tokens'
import { errorMessage } from '../src/transport/errors'

type Mode = 'scan' | 'paste'

export default function AddHostScreen() {
  const theme = useTheme()
  const router = useRouter()
  const { addHost } = useHostCatalog()
  const isWeb = Platform.OS === 'web'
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
          <QrScanViewfinder
            busy={busy}
            scanLocked={scanLocked}
            onScanned={(data) => {
              if (data === '') return
              setScanLocked(true)
              void pair(data)
            }}
            onUseDemo={() => void pair(createDemoPairingPayload())}
          />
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

const styles = StyleSheet.create({
  content: {
    padding: spacing.lg,
    paddingBottom: 40,
    gap: spacing.md,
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
