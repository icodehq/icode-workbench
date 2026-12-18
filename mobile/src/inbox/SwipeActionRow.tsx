import { useRef, useState, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Swipeable from 'react-native-gesture-handler/ReanimatedSwipeable'
import { PressableScale } from '../components/ui'
import { impactHaptic } from '../haptics'
import { useTheme } from '../theme/ThemeProvider'

/**
 * Swipe-left to reveal a labeled Dismiss action, the iOS list pattern for a
 * secondary action that does not need a permanently visible button.
 */
export function SwipeActionRow({
  accessibilityLabel,
  onPress,
  onDismiss,
  busy,
  children,
}: {
  accessibilityLabel: string
  onPress?: () => void
  onDismiss: () => void
  busy: boolean
  children: ReactNode
}) {
  const theme = useTheme()
  const suppressPressRef = useRef(false)
  const rowOpenRef = useRef(false)
  const [open, setOpen] = useState(false)

  const content = onPress === undefined ? children : (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityActions={[{ name: 'dismiss', label: 'Dismiss' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'dismiss') onDismiss()
      }}
      scaleTo={0.99}
      onPress={() => {
        // A drag that opens or snaps the swipe row still emits a click on web.
        if (suppressPressRef.current || rowOpenRef.current) {
          suppressPressRef.current = false
          return
        }
        onPress()
      }}
    >
      {children}
    </PressableScale>
  )

  return (
    <Swipeable
      friction={1}
      rightThreshold={44}
      overshootRight={false}
      onSwipeableOpenStartDrag={() => {
        suppressPressRef.current = true
      }}
      onSwipeableCloseStartDrag={() => {
        suppressPressRef.current = true
      }}
      onSwipeableOpen={() => {
        rowOpenRef.current = true
        suppressPressRef.current = false
        setOpen(true)
        impactHaptic()
      }}
      onSwipeableClose={() => {
        rowOpenRef.current = false
        setOpen(false)
        setTimeout(() => {
          suppressPressRef.current = false
        }, 100)
      }}
      containerStyle={styles.container}
      childrenContainerStyle={{ backgroundColor: theme.panel }}
      renderRightActions={(_progress, _translation, methods) => (
        <View
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          style={[styles.action, { backgroundColor: theme.raised, borderLeftColor: theme.border }]}
        >
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={`Dismiss ${accessibilityLabel}`}
            disabled={busy || !open}
            scaleTo={0.95}
            onPress={() => {
              methods.close()
              onDismiss()
            }}
            containerStyle={styles.actionTouchable}
            style={[styles.actionButton, { opacity: busy ? 0.45 : 1 }]}
          >
            <Text style={[styles.actionLabel, { color: theme.text }]}>Dismiss</Text>
          </PressableScale>
        </View>
      )}
    >
      {content}
    </Swipeable>
  )
}

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
  },
  action: {
    width: 96,
    alignSelf: 'stretch',
    alignItems: 'stretch',
    justifyContent: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  actionTouchable: {
    flex: 1,
    alignSelf: 'stretch',
  },
  actionButton: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  actionLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
})
