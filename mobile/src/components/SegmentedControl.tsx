import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { selectionHaptic } from '../haptics'
import { useReducedMotion, useTheme } from '../theme/ThemeProvider'

export interface SegmentOption<T extends string> {
  value: T
  label: string
  icon?: (active: boolean) => ReactNode
}

const INSET = 3
const GAP = 3
const BORDER = 1

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  style,
}: {
  options: SegmentOption<T>[]
  value: T
  onChange: (next: T) => void
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const [width, setWidth] = useState(0)
  const positioned = useRef(false)
  const index = Math.max(0, options.findIndex((option) => option.value === value))
  const thumbWidth = width > 0
    ? (width - BORDER * 2 - INSET * 2 - GAP * (options.length - 1)) / options.length
    : 0
  const translateX = useSharedValue(0)

  useEffect(() => {
    if (thumbWidth <= 0) return
    const target = index * (thumbWidth + GAP)
    if (!positioned.current || reduced) {
      translateX.set(target)
      positioned.current = true
    } else {
      translateX.set(withTiming(target, {
        duration: 180,
        easing: Easing.bezier(0.77, 0, 0.175, 1),
      }))
    }
  }, [index, reduced, thumbWidth, translateX])

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.get() }],
  }))

  function onLayout(event: LayoutChangeEvent): void {
    setWidth(event.nativeEvent.layout.width)
  }

  return (
    <View
      onLayout={onLayout}
      style={[
        styles.container,
        { borderColor: theme.border, backgroundColor: theme.raised },
        style,
      ]}
    >
      {thumbWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            { width: thumbWidth, backgroundColor: theme.panel },
            thumbStyle,
          ]}
        />
      ) : null}
      {options.map((option) => {
        const active = option.value === value
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            hitSlop={{ top: 3, bottom: 3 }}
            onPress={() => {
              if (active) return
              selectionHaptic()
              onChange(option.value)
            }}
            style={styles.segment}
          >
            {option.icon?.(active)}
            <Text style={[styles.label, { color: active ? theme.text : theme.muted }]}>
              {option.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    borderWidth: BORDER,
    borderRadius: 10,
    padding: INSET,
    gap: GAP,
  },
  thumb: {
    position: 'absolute',
    top: INSET,
    bottom: INSET,
    left: INSET,
    borderRadius: 7,
  },
  segment: {
    flex: 1,
    height: 38,
    borderRadius: 7,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  label: {
    fontSize: 14.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
})
