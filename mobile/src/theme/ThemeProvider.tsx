import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useColorScheme } from 'react-native'
import { darkTheme, lightTheme, type ThemeColors } from './tokens'

export type ThemePreference = 'system' | 'light' | 'dark'
export type MotionPreference = 'full' | 'reduced'

const PREFERENCE_KEY = 'icode.mobile.theme'
const MOTION_KEY = 'icode.mobile.motion'

interface ThemeContextValue {
  theme: ThemeColors
  preference: ThemePreference
  setPreference: (next: ThemePreference) => void
  motion: MotionPreference
  setMotion: (next: MotionPreference) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function isPreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

function isMotion(value: string | null): value is MotionPreference {
  return value === 'full' || value === 'reduced'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const scheme = useColorScheme()
  const [preference, setPreferenceState] = useState<ThemePreference>('system')
  const [motion, setMotionState] = useState<MotionPreference>('full')

  useEffect(() => {
    let alive = true
    Promise.all([
      AsyncStorage.getItem(PREFERENCE_KEY),
      AsyncStorage.getItem(MOTION_KEY),
    ])
      .then(([storedTheme, storedMotion]) => {
        if (!alive) return
        if (isPreference(storedTheme)) setPreferenceState(storedTheme)
        if (isMotion(storedMotion)) setMotionState(storedMotion)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next)
    AsyncStorage.setItem(PREFERENCE_KEY, next).catch(() => undefined)
  }, [])

  const setMotion = useCallback((next: MotionPreference) => {
    setMotionState(next)
    AsyncStorage.setItem(MOTION_KEY, next).catch(() => undefined)
  }, [])

  const theme = useMemo(() => {
    if (preference === 'light') return lightTheme
    if (preference === 'dark') return darkTheme
    return scheme === 'dark' ? darkTheme : lightTheme
  }, [preference, scheme])

  const value = useMemo(
    () => ({ theme, preference, setPreference, motion, setMotion }),
    [theme, preference, setPreference, motion, setMotion],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

// iCode owns its motion preference: full by default, with an in-app Reduce
// option in Settings. The OS reduced-motion flag is intentionally not used.
export function useReducedMotion(): boolean {
  const context = useContext(ThemeContext)
  if (context === null) throw new Error('useReducedMotion must be used inside ThemeProvider')
  return context.motion === 'reduced'
}

export function useTheme(): ThemeColors {
  const context = useContext(ThemeContext)
  if (context === null) throw new Error('useTheme must be used inside ThemeProvider')
  return context.theme
}

export function useThemeController(): Pick<
  ThemeContextValue,
  'preference' | 'setPreference' | 'motion' | 'setMotion'
> {
  const context = useContext(ThemeContext)
  if (context === null) throw new Error('useThemeController must be used inside ThemeProvider')
  return {
    preference: context.preference,
    setPreference: context.setPreference,
    motion: context.motion,
    setMotion: context.setMotion,
  }
}
