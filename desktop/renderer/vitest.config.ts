import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

// shared/markdown, shared/pdf, and shared/office import these packages; mirror
// vite.config.ts so tests resolve them from this package's node_modules.
const sharedPackages = [
  'react-markdown',
  'remark-gfm',
  'remark-frontmatter',
  'remark-math',
  'rehype-raw',
  'rehype-sanitize',
  'rehype-slug',
  'rehype-highlight',
  'rehype-katex',
  'mermaid',
  'dompurify',
  'pdfjs-dist',
  'docx-preview',
  'fflate',
  'xlsx',
  '@aiden0z/pptx-renderer',
  'radix-ui',
  'lucide-react',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
]
const monacoAliases = [
  {
    find: '@monaco-codicon',
    replacement: fileURLToPath(new URL('node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css', import.meta.url)),
  },
  {
    find: /^monaco-editor$/,
    replacement: fileURLToPath(new URL('node_modules/monaco-editor/esm/vs/index.js', import.meta.url)),
  },
  {
    find: /^monaco-editor\/(.*)$/,
    replacement: `${fileURLToPath(new URL('node_modules/monaco-editor/esm/vs/', import.meta.url))}$1`,
  },
]

const sharedAliases = Object.fromEntries(
  sharedPackages.map((name) => [
    name,
    fileURLToPath(new URL(`node_modules/${name}`, import.meta.url)),
  ]),
)

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: [
      ...monacoAliases,
      { find: '@shared', replacement: fileURLToPath(new URL('../../shared', import.meta.url)) },
      { find: '@xterm/xterm', replacement: fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)) },
      { find: '@xterm/addon-fit', replacement: fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)) },
      ...Object.entries(sharedAliases).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  // Shared tests live outside this package root; the dev server and Vitest
  // must be able to read them (Vite otherwise restricts /@fs to the package).
  server: {
    fs: {
      allow: [fileURLToPath(new URL('../..', import.meta.url))],
    },
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', '../../shared/**/*.test.{ts,tsx}'],
  },
})
