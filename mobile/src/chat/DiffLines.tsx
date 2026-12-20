import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { parseDiffText } from '@shared/chat/diff'
import { PressableScale } from '../components/ui'
import { useTheme } from '../theme/ThemeProvider'

const DEFAULT_LIMIT = 120

/** Scroll-friendly unified diff rows with green additions and red removals. */
export function DiffLines({ value, limit = DEFAULT_LIMIT }: { value: string; limit?: number }) {
  const theme = useTheme()
  const [showAll, setShowAll] = useState(false)
  const lines = parseDiffText(value)
  if (lines.length === 0) return null
  const visible = showAll ? lines : lines.slice(0, limit)
  return (
    <View style={[styles.diff, { backgroundColor: theme.raised, borderColor: theme.border }]}>
      {visible.map((line, index) => (
        <View
          key={`${String(index)}:${line.kind}`}
          style={[
            styles.row,
            line.kind === 'add' && { backgroundColor: theme.greenSoft },
            line.kind === 'del' && { backgroundColor: theme.redSoft },
          ]}
        >
          <Text
            aria-hidden
            style={[
              styles.mark,
              {
                color: line.kind === 'add'
                  ? theme.green
                  : line.kind === 'del' ? theme.red : theme.faint,
              },
            ]}
          >
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
          </Text>
          <Text
            selectable
            style={[
              styles.text,
              {
                color: line.kind === 'add'
                  ? theme.green
                  : line.kind === 'del'
                    ? theme.red
                    : line.kind === 'meta' ? theme.faint : theme.text,
              },
            ]}
          >
            {line.text === '' ? ' ' : line.text}
          </Text>
        </View>
      ))}
      {lines.length > limit ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={showAll ? 'Show fewer diff lines' : `Show ${String(lines.length - limit)} more diff lines`}
          scaleTo={0.99}
          onPress={() => setShowAll((current) => !current)}
        >
          <Text style={[styles.more, { color: theme.muted, borderColor: theme.border }]}>
            {showAll ? 'Show less' : `Show ${String(lines.length - limit)} more lines`}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  diff: {
    borderWidth: 1,
    borderRadius: 6,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  mark: {
    width: 10,
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: 'monospace',
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: 'monospace',
  },
  more: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    fontSize: 11.5,
  },
})
