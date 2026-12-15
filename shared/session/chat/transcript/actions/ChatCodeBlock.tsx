import {
  createContext,
  useContext,
  type ComponentPropsWithoutRef,
} from 'react'
import type { Element, ElementContent } from 'hast'
import type { Components, ExtraProps } from 'react-markdown'

import { useT } from '@shared/i18n'
import { WrapText } from '@shared/ui/icons'

import { useChatDisclosure } from '../../chat-disclosure-store'
import { ChatCopyButton } from './ChatCopyButton'

const LANGUAGE_NAMES: Record<string, string> = {
  bash: 'Bash',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  css: 'CSS',
  diff: 'Diff',
  dockerfile: 'Dockerfile',
  go: 'Go',
  html: 'HTML',
  java: 'Java',
  js: 'JavaScript',
  javascript: 'JavaScript',
  json: 'JSON',
  jsx: 'JSX',
  kotlin: 'Kotlin',
  markdown: 'Markdown',
  md: 'Markdown',
  php: 'PHP',
  plaintext: 'Text',
  py: 'Python',
  python: 'Python',
  rb: 'Ruby',
  rs: 'Rust',
  rust: 'Rust',
  sh: 'Shell',
  shell: 'Shell',
  sql: 'SQL',
  swift: 'Swift',
  toml: 'TOML',
  ts: 'TypeScript',
  tsx: 'TSX',
  typescript: 'TypeScript',
  xml: 'XML',
  yaml: 'YAML',
  yml: 'YAML',
  zsh: 'Shell',
}

export const ChatMarkdownRowContext = createContext<string | undefined>(undefined)

function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value
  if (node.type !== 'element') return ''
  return node.children.map(textOf).join('')
}

function elementText(node: Element | undefined): string {
  if (node === undefined) return ''
  return node.children.map(textOf).join('')
}

function codeChild(node: Element | undefined): Element | null {
  const child = node?.children.find(
    (entry): entry is Element => entry.type === 'element' && entry.tagName === 'code',
  )
  return child ?? null
}

function languageOf(node: Element | null): string | null {
  if (node === null) return null
  const className = node.properties.className
  if (!Array.isArray(className)) return null
  for (const entry of className) {
    if (typeof entry !== 'string') continue
    for (const token of entry.split(/\s+/u)) {
      if (token.startsWith('language-')) {
        const language = token.slice('language-'.length).trim()
        if (language !== '') return language
      }
    }
  }
  return null
}

function languageLabel(language: string): string {
  const lower = language.toLowerCase()
  return LANGUAGE_NAMES[lower] ?? (language.charAt(0).toUpperCase() + language.slice(1))
}

function ChatCodeWrapButton({
  wrapped,
  onToggle,
}: {
  wrapped: boolean
  onToggle: () => void
}) {
  const translate = useT()
  const label = wrapped ? translate('Disable line wrap') : translate('Wrap lines')
  return (
    <button
      type="button"
      className={`chat-action-button chat-code-wrap-button${wrapped ? ' is-active' : ''}`}
      aria-label={label}
      aria-pressed={wrapped}
      title={label}
      onClick={onToggle}
    >
      <WrapText className="size-3.5" aria-hidden="true" />
    </button>
  )
}

function ChatMarkdownPre({
  node,
  children,
  ...props
}: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const translate = useT()
  const rowKey = useContext(ChatMarkdownRowContext)
  const codeNode = node === undefined ? null : codeChild(node)
  const code = codeNode === null
    ? (node === undefined ? '' : elementText(node))
    : elementText(codeNode)
  const language = languageOf(codeNode)
  const wrapKey = rowKey === undefined
    ? undefined
    : `chat-code-wrap:${rowKey}:${String(node?.position?.start.line ?? language ?? code.length)}`
  const [wrapped, setWrapped] = useChatDisclosure(wrapKey, false)

  if (code === '') {
    return <pre {...props}>{children}</pre>
  }
  const actions = (
    <>
      <ChatCodeWrapButton wrapped={wrapped} onToggle={() => setWrapped(!wrapped)} />
      <ChatCopyButton
        text={code}
        label={translate('Copy code')}
        platformLineEndings
      />
    </>
  )
  return (
    <div
      className={`chat-code-block${language === null ? ' chat-code-block-bare' : ''}${wrapped ? ' is-wrapped' : ''}`}
      data-chat-code-block=""
    >
      {language !== null ? (
        <div className="chat-code-head">
          <span className="chat-code-language">{languageLabel(language)}</span>
          <div className="chat-code-actions">{actions}</div>
        </div>
      ) : null}
      <pre {...props} className="chat-code-pre" data-chat-code-content="">
        {children}
      </pre>
      {language === null ? (
        <div className="chat-code-actions chat-code-actions-floating">{actions}</div>
      ) : null}
    </div>
  )
}

/** Chat markdown extensions: code block controls without the document-preview provider. */
export const chatMarkdownComponents: Components = {
  pre: ChatMarkdownPre,
}
