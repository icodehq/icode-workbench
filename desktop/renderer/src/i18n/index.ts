import { useSyncExternalStore } from 'react'
import { configureI18n } from '@shared/i18n'
import { zhCN } from './catalog'
import { de, es, fr, ja, ko, ptBR, zhCNLegacy } from './legacy-catalog'

export type Locale = 'en' | 'zh-CN' | 'de' | 'es' | 'fr' | 'ja' | 'ko' | 'pt-BR'

const STORAGE_KEY = 'icode.desktop.locale'
const LOCALES: readonly Locale[] = ['en', 'zh-CN', 'de', 'es', 'fr', 'ja', 'ko', 'pt-BR']
const CATALOGS: Record<Exclude<Locale, 'en'>, Record<string, string>> = {
  'zh-CN': { ...zhCNLegacy, ...zhCN },
  de,
  es,
  fr,
  ja,
  ko,
  'pt-BR': ptBR,
}

function isLocale(value: string | null): value is Locale {
  return value !== null && (LOCALES as readonly string[]).includes(value)
}

function prefersChinese(): boolean {
  if (typeof navigator === 'undefined') return false
  const languages = navigator.languages?.length > 0 ? navigator.languages : [navigator.language]
  return languages.some((tag) => {
    const lower = tag.toLowerCase()
    if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.includes('hant')) {
      return false
    }
    return lower === 'zh' || lower.startsWith('zh-')
  })
}

function readStoredLocale(): Locale | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return isLocale(stored) ? stored : null
  } catch {
    return null
  }
}

let locale: Locale = readStoredLocale() ?? (prefersChinese() ? 'zh-CN' : 'en')
const listeners = new Set<() => void>()

function applyDocumentLocale(): void {
  if (typeof document === 'undefined') return
  document.documentElement.lang = locale
  document.documentElement.dataset.locale = locale
  document.title = locale === 'zh-CN' ? 'iCode 工作台' : 'iCode Workbench'
}

applyDocumentLocale()

export function getLocale(): Locale {
  return locale
}

export function setLocale(next: Locale): void {
  if (next === locale) return
  locale = next
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // Per-browser preference only.
  }
  applyDocumentLocale()
  for (const listener of listeners) listener()
}

export function toggleLocale(): void {
  setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN')
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Translate an English source string; unknown strings stay in English. */
export function translate(key: string, params?: Record<string, string | number>): string {
  const catalog = locale === 'en' ? null : CATALOGS[locale]
  const template = catalog?.[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] === undefined ? match : String(params[name]))
}

export type Translator = (key: string, params?: Record<string, string | number>) => string

/** Re-render the calling component when the language changes. */
export function useT(): Translator {
  useSyncExternalStore(subscribe, getLocale, getLocale)
  return translate
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale)
}

// Shared UI components translate through this app's catalog and locale store.
configureI18n({ translate, subscribe, getSnapshot: getLocale })
