import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/basic-languages/monaco.contribution'
import 'monaco-editor/features/bracketMatching/register'
import 'monaco-editor/features/clipboard/register'
import 'monaco-editor/features/contextmenu/register'
import 'monaco-editor/features/find/register'
import 'monaco-editor/features/folding/register'
import 'monaco-editor/features/gotoLine/register'
import 'monaco-editor/features/hover/register'
import 'monaco-editor/features/links/register'
import 'monaco-editor/features/wordHighlighter/register'
// Monaco's export map only exposes JS subpaths, so the codicon sheet that the
// find widget's buttons draw from is imported by path from the hoisted
// workspace node_modules (five levels above web/src/components/workbench/files).
import '../../../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'

/**
 * Monaco for the Web file viewer. It loads lazily with the file tab, uses the
 * inlined editor worker (the same setup as the Electron renderer), and defines
 * the Electron client's themes so a file looks identical in both clients.
 */
export type MonacoApi = typeof monaco

export type MonacoThemeName = 'icode-dark' | 'icode-light'

export function monacoThemeForDocument(): MonacoThemeName {
  const theme = document.documentElement.dataset.theme
  if (theme === 'light') return 'icode-light'
  if (theme === 'dark') return 'icode-dark'
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'icode-dark'
    : 'icode-light'
}

let configured = false

function defineWorkbenchThemes(api: MonacoApi): void {
  api.editor.defineTheme('icode-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '94949B' },
      { token: 'keyword', foreground: '7D8CFF' },
      { token: 'string', foreground: '98C379' },
      { token: 'number', foreground: 'D29922' },
      { token: 'type', foreground: '56B6C2' },
    ],
    colors: {
      'editor.background': '#212121',
      'editor.foreground': '#E6E6E8',
      'editorLineNumber.foreground': '#6F6F76',
      'editorLineNumber.activeForeground': '#A0A0A6',
      'editorCursor.foreground': '#7D8CFF',
      'editor.selectionBackground': '#34363F',
      'editor.inactiveSelectionBackground': '#2F2F31',
      'editor.lineHighlightBackground': '#2A2A2C',
      'editorIndentGuide.background1': '#3A3A3D',
      'editorIndentGuide.activeBackground1': '#4A4A4E',
      'editorWidget.background': '#2A2A2C',
      'editorWidget.border': '#4A4A4E',
      'editorSuggestWidget.background': '#2A2A2C',
      'editorSuggestWidget.selectedBackground': '#34363F',
    },
  })
  api.editor.defineTheme('icode-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '4A4F57' },
      { token: 'keyword', foreground: '2F62D8' },
      { token: 'string', foreground: '116329' },
      { token: 'number', foreground: '7A4F00' },
      { token: 'type', foreground: '0A6C74' },
    ],
    colors: {
      'editor.background': '#FAFAFA',
      'editor.foreground': '#1F2328',
      'editorLineNumber.foreground': '#6B7078',
      'editorLineNumber.activeForeground': '#1F2328',
      'editorCursor.foreground': '#2F62D8',
      'editor.selectionBackground': '#D9DEE7',
      'editor.inactiveSelectionBackground': '#EBEBED',
      'editor.lineHighlightBackground': '#F0F0F1',
      'editorIndentGuide.background1': '#D6D6D9',
      'editorIndentGuide.activeBackground1': '#BDBDC1',
      'editorWidget.background': '#F0F0F1',
      'editorWidget.border': '#ADADB4',
      'editorSuggestWidget.background': '#F0F0F1',
      'editorSuggestWidget.selectedBackground': '#D9DEE7',
    },
  })
}

export function getMonaco(): MonacoApi {
  if (!configured) {
    ;(globalThis as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
      getWorker: () => new EditorWorker(),
    }
    defineWorkbenchThemes(monaco)
    configured = true
  }
  return monaco
}
