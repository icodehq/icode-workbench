import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

// shared/markdown imports these packages; mirror web/vite.config.ts so tests
// resolve them from this package's node_modules.
const markdownPackages = [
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
]
const markdownAliases = Object.fromEntries(
  markdownPackages.map((name) => [
    name,
    fileURLToPath(new URL(`node_modules/${name}`, import.meta.url)),
  ]),
)

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
      ...markdownAliases,
    },
  },
  // Shared tests live outside the web package root; the dev server and Vitest
  // must be able to read it (Vite otherwise restricts /@fs to the package).
  server: {
    fs: {
      allow: [fileURLToPath(new URL('..', import.meta.url))],
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts', '../shared/**/*.test.{ts,tsx}'],
  },
})
