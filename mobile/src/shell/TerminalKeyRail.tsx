import { ScrollView, StyleSheet, Text } from 'react-native'
import { PressableScale } from '../components/ui'
import { impactHaptic } from '../haptics'

interface RailKey {
  label: string
  data: string
  active?: boolean
}

const KEYS: RailKey[] = [
  { label: 'esc', data: '\u001b' },
  { label: 'tab', data: '\t' },
  { label: '^C', data: '\u0003' },
  { label: '/', data: '/' },
  { label: '|', data: '|' },
  { label: '−', data: '-' },
  { label: '←', data: '\u001b[D' },
  { label: '↑', data: '\u001b[A' },
  { label: '↓', data: '\u001b[B' },
  { label: '→', data: '\u001b[C' },
  { label: '⏎', data: '\r', active: true },
]

/**
 * Native terminal key rail. Buttons send bytes through the shell bridge into
 * the shared TerminalPane; text input still comes from the soft keyboard.
 */
export function TerminalKeyRail({ onKey }: { onKey: (data: string) => void }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={styles.rail}
      contentContainerStyle={styles.content}
    >
      {KEYS.map((key) => (
        <PressableScale
          key={key.label}
          accessibilityRole="button"
          accessibilityLabel={`Terminal key ${key.label}`}
          hitSlop={4}
          scaleTo={0.92}
          onPress={() => {
            impactHaptic()
            onKey(key.data)
          }}
          style={[styles.key, key.active === true ? styles.keyActive : null]}
        >
          <Text style={[styles.label, key.active === true ? styles.labelActive : null]}>{key.label}</Text>
        </PressableScale>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  rail: {
    flexGrow: 0,
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#1f1f1f',
    backgroundColor: '#0a0a0a',
  },
  content: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 5,
    alignItems: 'center',
  },
  key: {
    height: 32,
    minWidth: 34,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderColor: '#2a2a2a',
    borderRadius: 5,
    backgroundColor: '#141414',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyActive: {
    borderColor: '#444444',
  },
  label: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: '#8b949e',
  },
  labelActive: {
    color: '#e6edf3',
  },
})
