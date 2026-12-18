import { StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { StatusDot } from './ui'

export interface HomeHeaderStatus {
  label: string
  tone: 'green' | 'orange' | 'faint'
}

/** Brand row shared by the top-level Inbox and Hosts tabs. */
export function HomeHeader({ status }: { status: HomeHeaderStatus }) {
  const theme = useTheme()
  const dotColor = status.tone === 'green'
    ? theme.green
    : status.tone === 'orange'
      ? theme.orange
      : theme.faint
  return (
    <View style={styles.header}>
      <View style={styles.brand}>
        <View style={[styles.mark, { backgroundColor: theme.raised, borderColor: theme.border }]}>
          <Text style={[styles.markText, { color: theme.muted }]}>&gt;_</Text>
        </View>
        <Text style={[styles.brandName, { color: theme.text }]}>iCode</Text>
      </View>
      <View style={[styles.pill, { borderColor: theme.border, backgroundColor: theme.panel }]}>
        <StatusDot color={dotColor} size={6} />
        <Text style={[styles.pillText, { color: theme.muted }]} numberOfLines={1}>{status.label}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    height: 44,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  mark: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markText: {
    fontFamily: 'monospace',
    fontSize: 9,
    fontWeight: '700',
    lineHeight: 11,
  },
  brandName: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
  pill: {
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 210,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1,
  },
})
