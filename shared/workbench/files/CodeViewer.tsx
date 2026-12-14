import { useEffect, useRef, useState } from 'react'
import type * as MonacoTypes from 'monaco-editor'
import type { MonacoApi } from './monaco'
import { languageForPath } from '@shared/workbench/files/languages'
import type { LineChange } from '@shared/workbench/files/line-diff'
import { quickChangeForLine } from '@shared/workbench/files/quick-diff-actions'
import { useWorkbenchPreferences } from '../preferences'

interface CodeViewerProps {
  path: string
  value: string
  editable?: boolean
  onChange?: (value: string) => void
  onSave?: () => void
  onCaret?: (line: number, column: number) => void
  gotoLine?: number | null
  quickChanges?: readonly LineChange[]
  onQuickChange?: (index: number) => void
  blameLine?: number | null
  blameText?: string | null
  blameHover?: string | null
  /** Relayout when a hidden viewer becomes visible. */
  visible?: boolean
}

type Handle = {
  editor: MonacoTypes.editor.IStandaloneCodeEditor
  model: MonacoTypes.editor.ITextModel
  monaco: MonacoApi
}

/**
 * The Monaco surface behind one file tab. It lazily loads the same standalone
 * editor, worker and themes as the Electron client. Until the chunk arrives
 * (or if it fails) an editable plain-text surface keeps the file usable.
 */
export function CodeViewer({
  path,
  value,
  editable = false,
  onChange,
  onSave,
  onCaret,
  gotoLine = null,
  quickChanges = [],
  onQuickChange,
  blameLine = null,
  blameText = null,
  blameHover = null,
  visible = true,
}: CodeViewerProps) {
  const preferences = useWorkbenchPreferences()
  const container = useRef<HTMLDivElement | null>(null)
  const handle = useRef<Handle | null>(null)
  const suppressChange = useRef(false)
  const valueRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const onCaretRef = useRef(onCaret)
  const onQuickChangeRef = useRef(onQuickChange)
  const quickChangesRef = useRef<readonly LineChange[]>(quickChanges)
  const decorationIds = useRef<string[]>([])
  const blameIds = useRef<string[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  valueRef.current = value
  onChangeRef.current = onChange
  onSaveRef.current = onSave
  onCaretRef.current = onCaret
  onQuickChangeRef.current = onQuickChange
  quickChangesRef.current = quickChanges

  useEffect(() => {
    let cancelled = false
    let media: MediaQueryList | null = null
    let onSchemeChange: (() => void) | null = null
    let observer: MutationObserver | null = null
    let contentListener: MonacoTypes.IDisposable | null = null
    setState('loading')
    const readOnly = !editable

    void import('./monaco')
      .then(({ getMonaco, monacoThemeForDocument }) => {
        if (cancelled || container.current === null) return
        try {
          const monaco = getMonaco()
          const model = monaco.editor.createModel(
            valueRef.current,
            languageForPath(path),
            monaco.Uri.parse(`inmemory://icode-web/${encodeURIComponent(path)}`),
          )
          const editor = monaco.editor.create(container.current, {
            model,
            theme: monacoThemeForDocument(),
            readOnly,
            domReadOnly: readOnly,
            automaticLayout: true,
            fontFamily: "'JetBrains Mono', ui-monospace, 'SFMono-Regular', Consolas, monospace",
            fontSize: preferences.editorFontSize,
            lineHeight: Math.round(preferences.editorFontSize * 1.5),
            tabSize: 2,
            insertSpaces: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            smoothScrolling: true,
            renderWhitespace: 'selection',
            wordWrap: preferences.wordWrap ? 'on' : 'off',
            fixedOverflowWidgets: true,
            padding: { top: 10, bottom: 10 },
            overviewRulerLanes: 2,
            glyphMargin: true,
            folding: true,
            ariaLabel: `Contents of ${path}`,
            scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
          })
          contentListener = model.onDidChangeContent(() => {
            if (!suppressChange.current) onChangeRef.current?.(model.getValue())
          })
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            onSaveRef.current?.()
          })
          handle.current = { editor, model, monaco }
          ;(container.current as HTMLElement & { __icodeEditor?: unknown }).__icodeEditor = editor
          editor.onDidChangeCursorPosition((event) => {
            onCaretRef.current?.(event.position.lineNumber, event.position.column)
          })
          editor.onMouseDown((event) => {
            const type = event.target.type
            if (
              type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
              type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS
            ) {
              return
            }
            const line = event.target.position?.lineNumber
            if (line === undefined) return
            const index = quickChangeForLine(quickChangesRef.current, line)
            if (index !== null) onQuickChangeRef.current?.(index)
          })
          onCaretRef.current?.(1, 1)

          const syncTheme = (): void => {
            monaco.editor.setTheme(monacoThemeForDocument())
          }
          onSchemeChange = syncTheme
          media = window.matchMedia('(prefers-color-scheme: dark)')
          media.addEventListener('change', syncTheme)
          observer = new MutationObserver(syncTheme)
          observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
          })
          setState('ready')
        } catch {
          setState('failed')
        }
      })
      .catch(() => {
        if (!cancelled) setState('failed')
      })

    return () => {
      cancelled = true
      observer?.disconnect()
      if (media !== null && onSchemeChange !== null) {
        media.removeEventListener('change', onSchemeChange)
      }
      contentListener?.dispose()
      const current = handle.current
      handle.current = null
      if (container.current !== null) {
        delete (container.current as HTMLElement & { __icodeEditor?: unknown }).__icodeEditor
      }
      current?.editor.dispose()
      current?.model.dispose()
    }
  }, [editable, path])

  // External text changes (reload, discard) replace the model without
  // re-running the editor lifecycle. Typing already matches the prop.
  useEffect(() => {
    if (!visible || state !== 'ready') return
    handle.current?.editor.layout()
  }, [state, visible])

  useEffect(() => {
    const current = handle.current
    if (current === null || current.model.getValue() === value) return
    const position = current.editor.getPosition()
    suppressChange.current = true
    current.model.setValue(value)
    if (position !== null) current.editor.setPosition(position)
    suppressChange.current = false
  }, [value])

  useEffect(() => {
    const current = handle.current
    if (current === null || state !== 'ready') return
    current.editor.updateOptions({
      fontSize: preferences.editorFontSize,
      lineHeight: Math.round(preferences.editorFontSize * 1.5),
      wordWrap: preferences.wordWrap ? 'on' : 'off',
    })
  }, [preferences.editorFontSize, preferences.wordWrap, state])

  useEffect(() => {
    if (state !== 'ready' || gotoLine === null || gotoLine === undefined) return
    const current = handle.current
    if (current === null) return
    const target = Math.max(1, Math.min(gotoLine, current.model.getLineCount()))
    current.editor.revealLineInCenter(target)
    current.editor.setPosition({ lineNumber: target, column: 1 })
    current.editor.focus()
  }, [gotoLine, state])

  // Quick-diff decorations: a tinted line and gutter mark for each local
  // change, plus overview-ruler marks. Deletions anchor to the line where the
  // removed text used to start.
  useEffect(() => {
    const current = handle.current
    if (current === null || state !== 'ready') return
    const { editor, model, monaco } = current
    const decorations: MonacoTypes.editor.IModelDeltaDecoration[] = []
    const lastLine = model.getLineCount()
    for (const change of quickChanges) {
      if (change.newCount > 0) {
        const start = Math.max(1, Math.min(change.newStart, lastLine))
        const end = Math.max(start, Math.min(change.newStart + change.newCount - 1, lastLine))
        const modified = change.oldCount > 0
        decorations.push({
          range: new monaco.Range(start, 1, end, 1),
          options: {
            isWholeLine: true,
            className: modified ? 'quick-diff-line-modified' : 'quick-diff-line-added',
            linesDecorationsClassName: modified
              ? 'quick-diff-gutter quick-diff-gutter-modified'
              : 'quick-diff-gutter quick-diff-gutter-added',
            glyphMarginClassName: 'quick-diff-glyph',
            overviewRuler: {
              color: modified ? 'rgba(210, 153, 34, 0.9)' : 'rgba(63, 185, 80, 0.9)',
              position: monaco.editor.OverviewRulerLane.Left,
            },
          },
        })
        continue
      }
      const line = Math.max(1, Math.min(change.newAnchor, lastLine))
      decorations.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: 'quick-diff-gutter quick-diff-gutter-deleted',
          glyphMarginClassName: 'quick-diff-glyph quick-diff-glyph-deleted',
          overviewRuler: {
            color: 'rgba(248, 81, 73, 0.9)',
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      })
    }
    decorationIds.current = editor.deltaDecorations(decorationIds.current, decorations)
  }, [quickChanges, state, value])

  // Inline blame rides at the end of the caret line without touching the text.
  useEffect(() => {
    const current = handle.current
    if (current === null || state !== 'ready') return
    const { editor, model, monaco } = current
    if (blameLine === null || blameText === null || blameText.length === 0) {
      blameIds.current = editor.deltaDecorations(blameIds.current, [])
      return
    }
    const line = Math.max(1, Math.min(blameLine, model.getLineCount()))
    const column = model.getLineMaxColumn(line)
    blameIds.current = editor.deltaDecorations(blameIds.current, [
      {
        range: new monaco.Range(line, column, line, column),
        options: {
          // Injected text uses an empty range; Monaco only keeps empty-range
          // decorations when this is set.
          showIfCollapsed: true,
          after: {
            content: `  ${blameText}`,
            inlineClassName: 'icode-blame-inline',
          },
          ...(blameHover === null ? {} : { hoverMessage: { value: blameHover } }),
          overviewRuler: {
            color: 'rgba(160, 160, 166, 0.5)',
            position: monaco.editor.OverviewRulerLane.Right,
          },
        },
      },
    ])
  }, [blameHover, blameLine, blameText, state, value])

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={container}
        className={state === 'failed' ? 'hidden' : 'absolute inset-0'}
      />
      {state !== 'ready' ? (
        <PlainTextEditor
          path={path}
          value={value}
          editable={editable}
          onChange={onChange}
          onSave={onSave}
          onCaret={onCaret}
        />
      ) : null}
    </div>
  )
}

/**
 * The plain fallback is a real editor: it keeps typing and Cmd/Ctrl+S working
 * while Monaco loads or if it cannot load at all.
 */
function PlainTextEditor({
  path,
  value,
  editable,
  onChange,
  onSave,
  onCaret,
}: {
  path: string
  value: string
  editable: boolean
  onChange?: (value: string) => void
  onSave?: () => void
  onCaret?: (line: number, column: number) => void
}) {
  const preferences = useWorkbenchPreferences()
  const textarea = useRef<HTMLTextAreaElement | null>(null)
  const gutter = useRef<HTMLDivElement | null>(null)
  const lineCount = value.split('\n').length

  function updateCaret(): void {
    const element = textarea.current
    if (element === null) return
    const before = element.value.slice(0, element.selectionStart)
    const lines = before.split('\n')
    onCaret?.(lines.length, (lines[lines.length - 1]?.length ?? 0) + 1)
  }

  return (
    <div className="file-content-enter absolute inset-0 flex bg-canvas">
      <div
        ref={gutter}
        aria-hidden="true"
        className="shrink-0 select-none overflow-hidden border-r border-line bg-panel/30 px-2 py-2 text-right font-mono text-[11px] text-muted"
        style={{ lineHeight: `${Math.round(preferences.editorFontSize * 1.5)}px` }}
      >
        {Array.from({ length: lineCount }, (_unused, index) => (
          <div key={index}>{index + 1}</div>
        ))}
      </div>
      {/* A code-editor fallback: it owns its font metrics, wrapping and
          line-height, so it stays a content surface rather than a form field. */}
      <textarea
        ref={textarea}
        value={value}
        readOnly={!editable}
        spellCheck={false}
        wrap={preferences.wordWrap ? 'soft' : 'off'}
        aria-label={`Contents of ${path}`}
        style={{ tabSize: 2, fontSize: preferences.editorFontSize, lineHeight: `${Math.round(preferences.editorFontSize * 1.5)}px` }}
        className="min-w-0 flex-1 resize-none bg-transparent px-3 py-2 font-mono text-[12px] leading-[18px] text-ink outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
        onChange={(event) => {
          onChange?.(event.target.value)
          updateCaret()
        }}
        onScroll={(event) => {
          if (gutter.current !== null) gutter.current.scrollTop = event.currentTarget.scrollTop
        }}
        onKeyUp={updateCaret}
        onClick={updateCaret}
        onKeyDown={(event) => {
          const meta = event.metaKey || event.ctrlKey
          if (meta && event.key.toLowerCase() === 's') {
            event.preventDefault()
            onSave?.()
            return
          }
          if (!editable) return
          if (event.key === 'Tab') {
            event.preventDefault()
            const element = event.currentTarget
            const start = element.selectionStart
            const end = element.selectionEnd
            const next = `${value.slice(0, start)}  ${value.slice(end)}`
            onChange?.(next)
            window.requestAnimationFrame(() => {
              element.setSelectionRange(start + 2, start + 2)
            })
          }
        }}
      />
    </div>
  )
}
