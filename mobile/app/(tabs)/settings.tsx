import Constants from 'expo-constants'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { KeyRound } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Alert, AppState, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SegmentedControl, type SegmentOption } from '../../src/components/SegmentedControl'
import { AppBar, Button, Notice, Screen, SectionLabel, Surface } from '../../src/components/ui'
import { impactHaptic } from '../../src/haptics'
import { refreshNotificationPermission, requestNotificationPermission } from '../../src/notifications'
import { useHostCatalog } from '../../src/hosts/HostCatalogProvider'
import {
  useTheme,
  useThemeController,
  type MotionPreference,
  type ThemePreference,
} from '../../src/theme/ThemeProvider'
import { spacing } from '../../src/theme/tokens'

const THEME_OPTIONS: SegmentOption<ThemePreference>[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const MOTION_OPTIONS: SegmentOption<MotionPreference>[] = [
  { value: 'full', label: 'Full' },
  { value: 'reduced', label: 'Reduced' },
]

export default function SettingsScreen() {
  const theme = useTheme()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { preference, setPreference, motion, setMotion } = useThemeController()
  const { hosts, removeHost } = useHostCatalog()
  const version = Constants.expoConfig?.version ?? '0.108.1'

  function confirmForget(instanceId: string, name: string): void {
    Alert.alert(
      `Remove ${name}?`,
      'This removes the pairing from this phone. You can pair again with a new QR code from the desktop.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            impactHaptic()
            void removeHost(instanceId).then(() => {
              void queryClient.invalidateQueries({ queryKey: ['instance'] })
            })
          },
        },
      ],
    )
  }

  return (
    <Screen edges={['top', 'left', 'right']}>
      <AppBar title="Settings" />
      <ScrollView contentContainerStyle={styles.content}>
        <SectionLabel>Appearance</SectionLabel>
        <Surface>
          <Text style={[styles.controlLabel, { color: theme.muted }]}>Theme</Text>
          <SegmentedControl
            options={THEME_OPTIONS}
            value={preference}
            onChange={setPreference}
            style={{ marginTop: spacing.sm }}
          />
          <Text style={[styles.controlLabel, { color: theme.muted, marginTop: spacing.lg }]}>Motion</Text>
          <SegmentedControl
            options={MOTION_OPTIONS}
            value={motion}
            onChange={setMotion}
            style={{ marginTop: spacing.sm }}
          />
        </Surface>

        <SectionLabel>Notifications</SectionLabel>
        <Surface>
          <NotificationControl />
        </Surface>

        <SectionLabel>Paired desktops</SectionLabel>
        {hosts.length === 0 ? (
          <Surface>
            <Text style={[styles.empty, { color: theme.muted }]}>No desktops paired on this phone.</Text>
            <Button
              title="Add host"
              onPress={() => router.push('/add-host')}
              style={{ marginTop: spacing.sm }}
            />
          </Surface>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {hosts.map((host) => (
              <Surface key={host.instanceId}>
                <View style={styles.hostRow}>
                  <View style={[styles.hostIcon, { backgroundColor: theme.raised, borderColor: theme.border }]}>
                    <KeyRound size={15} color={theme.muted} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.hostName, { color: theme.text }]} numberOfLines={1}>{host.name}</Text>
                    <Text style={[styles.hostMeta, { color: theme.muted }]} numberOfLines={1}>
                      {host.endpoints[0]?.url ?? host.instanceId}
                    </Text>
                    <Text style={[styles.hostMeta, { color: theme.faint }]} numberOfLines={1}>
                      {host.fingerprint}
                    </Text>
                  </View>
                  <Button
                    title="Remove"
                    variant="danger"
                    onPress={() => confirmForget(host.instanceId, host.name)}
                    hitSlop={4}
                    style={{ minHeight: 36, paddingHorizontal: 10 }}
                  />
                </View>
              </Surface>
            ))}
            <Button title="Pair another desktop" variant="secondary" onPress={() => router.push('/add-host')} />
          </View>
        )}

        <SectionLabel>Connection</SectionLabel>
        <Surface>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: theme.muted }]}>Mobile app</Text>
            <Text style={[styles.infoValue, { color: theme.text }]}>{version}</Text>
          </View>
          <View style={[styles.infoRow, { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[styles.infoLabel, { color: theme.muted }]}>Pairing protocol</Text>
            <Text style={[styles.infoValue, { color: theme.text }]}>v1</Text>
          </View>
          <View style={[styles.infoRow, { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[styles.infoLabel, { color: theme.muted }]}>Transport</Text>
            <Text style={[styles.infoValue, { color: theme.text }]}>Pinned TLS · LAN direct</Text>
          </View>
        </Surface>

        <Notice
          tone="info"
          message="Phase 2 connects over your local network. Relay and push notifications arrive in later phases."
        />
      </ScrollView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  content: {
    padding: spacing.lg,
    paddingBottom: 40,
    gap: spacing.sm,
  },
  controlLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  empty: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  hostIcon: {
    width: 34,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostName: {
    fontSize: 14.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  hostMeta: {
    marginTop: 2,
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    gap: spacing.md,
  },
  infoLabel: {
    fontSize: 14,
  },
  infoValue: {
    fontSize: 14,
    fontWeight: '500',
  },
})

function NotificationControl() {
  const theme = useTheme()
  const [status, setStatus] = useState<'loading' | 'granted' | 'denied' | 'undetermined'>('loading')
  useEffect(() => {
    let alive = true
    const refresh = () => {
      void refreshNotificationPermission().then((next) => {
        if (alive) setStatus(next)
      })
    }
    refresh()
    // Users often grant/revoke notifications in system settings and come back.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh()
    })
    return () => {
      alive = false
      subscription.remove()
    }
  }, [])
  if (Platform.OS === 'web') {
    return (
      <Text style={[styles.empty, { color: theme.muted }]}>
        Local notifications are available in the native app.
      </Text>
    )
  }
  const title = status === 'granted'
    ? 'Notifications enabled'
    : status === 'denied'
      ? 'Open system settings'
      : 'Enable notifications'
  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={[styles.empty, { color: theme.muted }]}>
        Alerts for permissions, questions, and finished sessions while the app is open.
      </Text>
      <Button
        title={title}
        variant={status === 'granted' ? 'secondary' : 'primary'}
        disabled={status === 'granted' || status === 'loading'}
        onPress={() => {
          if (status === 'denied') {
            void Linking.openSettings()
            return
          }
          void requestNotificationPermission().then((ok) => setStatus(ok ? 'granted' : 'denied'))
        }}
      />
    </View>
  )
}
