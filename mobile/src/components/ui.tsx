import { useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native'
import Animated, { cubicBezier } from 'react-native-reanimated'
import { SafeAreaView, type Edge } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { useReducedMotion, useTheme } from '../theme/ThemeProvider'
import { spacing, type ThemeColors } from '../theme/tokens'

export const monoFont = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

// Press feedback is a CSS transition on transform — 120ms, 3% scale.
// Reanimated's Animated.View reads these CSS props at runtime; its style
// types don't expose them yet, so cast through ViewStyle. Use Reanimated's
// cubicBezier() helper because native CSS transitions reject raw CSS strings.
const pressTransition = {
  transitionProperty: 'transform',
  transitionDuration: '120ms',
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
} as unknown as ViewStyle

export function PressableScale({
  children,
  onPress,
  style,
  containerStyle,
  scaleTo = 0.97,
  disabled = false,
  accessibilityRole,
  accessibilityLabel,
  accessibilityState,
  accessibilityActions,
  onAccessibilityAction,
  hitSlop,
}: {
  children: ReactNode
  onPress?: () => void
  style?: StyleProp<ViewStyle> | ((pressed: boolean) => StyleProp<ViewStyle>)
  /** Layout styles that must sit on the touchable wrapper (for example flex: 1 in a row). */
  containerStyle?: StyleProp<ViewStyle>
  scaleTo?: number
  disabled?: boolean
  accessibilityRole?: 'button'
  accessibilityLabel?: string
  accessibilityState?: { selected?: boolean; disabled?: boolean }
  accessibilityActions?: AccessibilityActionInfo[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
  hitSlop?: number
}) {
  const reduced = useReducedMotion()
  const [pressed, setPressed] = useState(false)
  const resolved = typeof style === 'function' ? style(pressed) : style
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      disabled={disabled}
      hitSlop={hitSlop}
      style={containerStyle}
      pressRetentionOffset={16}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
    >
      <Animated.View
        style={[
          pressTransition,
          { transform: [{ scale: pressed && !reduced ? scaleTo : 1 }] },
          resolved,
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  )
}

export function Screen({
  children,
  edges = ['top', 'left', 'right', 'bottom'],
  style,
}: {
  children: ReactNode
  edges?: Edge[]
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  return (
    <SafeAreaView edges={edges} style={[{ flex: 1, backgroundColor: theme.canvas }, style]}>
      {children}
    </SafeAreaView>
  )
}

export function AppBar({
  title,
  subtitle,
  titleDotColor,
  onBack,
  right,
}: {
  title: string
  subtitle?: string
  /** Small status dot rendered after the title, as on the session screen. */
  titleDotColor?: string
  onBack?: () => void
  right?: ReactNode
}) {
  const theme = useTheme()
  return (
    <View style={[styles.appBar, { borderBottomColor: theme.border }]}>
      {onBack !== undefined ? (
        <IconButton label="Back" onPress={onBack} scaleTo={0.94}>
          <ChevronLeft size={22} color={theme.muted} />
        </IconButton>
      ) : null}
      <View style={styles.appBarTitle}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>{title}</Text>
          {titleDotColor !== undefined ? <StatusDot color={titleDotColor} size={7} /> : null}
        </View>
        {subtitle !== undefined && subtitle !== '' ? (
          <Text style={[styles.subtitle, { color: theme.muted }]} numberOfLines={1}>{subtitle}</Text>
        ) : null}
      </View>
      {right ?? null}
    </View>
  )
}

export function IconButton({
  label,
  onPress,
  children,
  disabled = false,
  scaleTo = 0.94,
}: {
  label: string
  onPress: () => void
  children: ReactNode
  disabled?: boolean
  scaleTo?: number
}) {
  const theme = useTheme()
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      scaleTo={scaleTo}
      hitSlop={4}
      style={(pressed) => [
        styles.iconButton,
        { backgroundColor: pressed ? theme.raised : 'transparent', opacity: disabled ? 0.45 : 1 },
      ]}
    >
      {children}
    </PressableScale>
  )
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  compact = false,
  style,
  hitSlop,
}: {
  title: string
  onPress: () => void
  variant?: ButtonVariant
  loading?: boolean
  disabled?: boolean
  /** Smaller inline action used inside cards and toolbars. */
  compact?: boolean
  style?: StyleProp<ViewStyle>
  hitSlop?: number
}) {
  const theme = useTheme()
  const inactive = disabled || loading
  const palette = buttonPalette(theme, variant)
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={inactive}
      onPress={onPress}
      hitSlop={hitSlop}
      style={(pressed) => [
        styles.button,
        compact ? styles.buttonCompact : null,
        {
          backgroundColor: palette.background,
          borderColor: palette.border,
          opacity: inactive ? 0.5 : pressed ? 0.8 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.text} />
      ) : (
        <Text style={[styles.buttonText, compact ? styles.buttonTextCompact : null, { color: palette.text }]}>
          {title}
        </Text>
      )}
    </PressableScale>
  )
}

function buttonPalette(theme: ThemeColors, variant: ButtonVariant): {
  background: string
  border: string
  text: string
} {
  switch (variant) {
    case 'primary':
      return { background: theme.accent, border: theme.accent, text: theme.onAccent }
    case 'secondary':
      return { background: theme.panel, border: theme.borderStrong, text: theme.text }
    case 'ghost':
      return { background: 'transparent', border: 'transparent', text: theme.muted }
    case 'danger':
      return { background: 'transparent', border: 'transparent', text: theme.red }
  }
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={styles.sectionLabel}>
      <Text style={[styles.sectionText, { color: theme.muted }]}>{children}</Text>
      {right ?? null}
    </View>
  )
}

export function Surface({
  children,
  style,
  padded = true,
}: {
  children: ReactNode
  style?: StyleProp<ViewStyle>
  padded?: boolean
}) {
  const theme = useTheme()
  return (
    <View
      style={[
        styles.surface,
        {
          backgroundColor: theme.panel,
          borderColor: theme.border,
          padding: padded ? spacing.md : 0,
        },
        style,
      ]}
    >
      {children}
    </View>
  )
}

export function StatusDot({ color, size = 8 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
}

export function Notice({
  message,
  tone = 'error',
}: {
  message: string
  tone?: 'error' | 'warning' | 'info' | 'success'
}) {
  const theme = useTheme()
  const palette = tone === 'error'
    ? { border: theme.red, background: theme.redSoft, text: theme.red }
    : tone === 'warning'
      ? { border: theme.orange, background: theme.orangeSoft, text: theme.orange }
      : tone === 'success'
        ? { border: theme.green, background: theme.greenSoft, text: theme.green }
        : { border: theme.border, background: theme.raised, text: theme.muted }
  return (
    <View style={[styles.notice, { borderColor: palette.border, backgroundColor: palette.background }]}>
      <Text style={[styles.noticeText, { color: palette.text }]}>{message}</Text>
    </View>
  )
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string
  body: string
  action?: ReactNode
}) {
  const theme = useTheme()
  return (
    <View style={[styles.empty, { borderColor: theme.border, backgroundColor: theme.panel }]}>
      <Text style={[styles.emptyTitle, { color: theme.text }]}>{title}</Text>
      <Text style={[styles.emptyBody, { color: theme.muted }]}>{body}</Text>
      {action !== undefined ? <View style={{ marginTop: spacing.md }}>{action}</View> : null}
    </View>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.fieldLabel, { color: theme.muted }]}>{label}</Text>
      {children}
    </View>
  )
}

export function TextField(props: TextInputProps) {
  const theme = useTheme()
  const [focused, setFocused] = useState(false)
  const { style, onFocus, onBlur, ...rest } = props
  return (
    <TextInput
      placeholderTextColor={theme.faint}
      selectionColor={theme.text}
      {...rest}
      onFocus={(event) => {
        setFocused(true)
        onFocus?.(event)
      }}
      onBlur={(event) => {
        setFocused(false)
        onBlur?.(event)
      }}
      style={[
        styles.input,
        {
          color: theme.text,
          backgroundColor: theme.panel,
          borderColor: focused ? theme.borderStrong : theme.border,
        },
        style,
      ]}
    />
  )
}

export function Pill({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'green' | 'orange' | 'red' }) {
  const theme = useTheme()
  const palette = tone === 'green'
    ? { bg: theme.greenSoft, fg: theme.green }
    : tone === 'orange'
      ? { bg: theme.orangeSoft, fg: theme.orange }
      : tone === 'red'
        ? { bg: theme.redSoft, fg: theme.red }
        : { bg: theme.raised, fg: theme.muted }
  return (
    <View style={[styles.pill, { backgroundColor: palette.bg }]}>
      <Text style={[styles.pillText, { color: palette.fg }]}>{label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  appBar: {
    minHeight: 52,
    paddingHorizontal: 8,
    paddingBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  appBarTitle: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 4,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
  subtitle: {
    marginTop: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonCompact: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 7,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  buttonTextCompact: {
    fontSize: 13.5,
  },
  sectionLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  sectionText: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  surface: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  notice: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeText: {
    fontSize: 13,
    lineHeight: 18,
  },
  empty: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  emptyBody: {
    marginTop: 6,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
  },
  fieldLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  pill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
})
