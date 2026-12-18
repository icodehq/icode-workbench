import { StyleSheet, Text, View } from 'react-native'
import { harnessLetter } from '../fleet/display'
import { useTheme } from '../theme/ThemeProvider'

/** Small letter mark for a harness (Claude Code → C, Codex → X). */
export function HarnessBadge({ harness, size = 26 }: { harness: string; size?: number }) {
  const theme = useTheme()
  const value = harness.trim().toLowerCase()
  const color = value === 'claude' ? theme.orange : value === 'codex' ? theme.green : theme.text
  return (
    <View
      style={[
        styles.badge,
        {
          width: size,
          height: size,
          borderRadius: Math.max(5, Math.round(size * 0.25)),
          borderColor: theme.border,
          backgroundColor: theme.raised,
        },
      ]}
    >
      <Text style={[styles.letter, { color, fontSize: Math.round(size * 0.42) }]}>
        {harnessLetter(harness)}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    flexShrink: 0,
  },
  letter: {
    fontFamily: 'monospace',
    fontWeight: '700',
  },
})
