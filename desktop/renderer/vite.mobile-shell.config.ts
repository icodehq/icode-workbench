import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type PluginOption } from 'vite'

// shared/ has no node_modules of its own; keep this list in sync with
// vite.config.ts for the packages shared code imports.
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
const sharedAliases = Object.fromEntries(
  sharedPackages.map((name) => [
    name,
    fileURLToPath(new URL(`node_modules/${name}`, import.meta.url)),
  ]),
)

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Inline every emitted script/style into the HTML document. The host serves
 * the shell as one self-contained string; the WebView loads it from memory
 * with no network origin of its own.
 */
function inlineSingleFile(): PluginOption {
  return {
    name: 'icode-inline-mobile-shell',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = Object.values(bundle).find(
        (item) => item.type === 'asset' && item.fileName.endsWith('.html'),
      )
      if (htmlAsset === undefined || htmlAsset.type !== 'asset') return
      let html = String(htmlAsset.source)
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'chunk' && item.isEntry) {
          const code = item.code.replace(/<\/script/gi, '<\\/script')
          const scriptTag = new RegExp(`<script[^>]*src="[^"]*${escapeRegExp(fileName)}"[^>]*></script>`)
          if (scriptTag.test(html)) {
            html = html.replace(scriptTag, () => `<script type="module">${code}</script>`)
          } else {
            html = html.replace('</body>', () => `<script type="module">${code}</script></body>`)
          }
          delete bundle[fileName]
          continue
        }
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const css = String(item.source).replace(/<\/style/gi, '<\\/style')
          const linkTag = new RegExp(`<link[^>]*href="[^"]*${escapeRegExp(fileName)}"[^>]*>`)
          if (linkTag.test(html)) {
            html = html.replace(linkTag, () => `<style>${css}</style>`)
          } else {
            html = html.replace('</head>', () => `<style>${css}</style></head>`)
          }
          delete bundle[fileName]
          continue
        }
        if (item.type === 'asset' && fileName !== htmlAsset.fileName) {
          // Any remaining asset (for example a font) is inlined as a data URL
          // so the shell remains a single file with zero external requests.
          const source = typeof item.source === 'string'
            ? item.source
            : Buffer.from(item.source).toString('base64')
          html = html.replaceAll(fileName, `data:application/octet-stream;base64,${source}`)
          delete bundle[fileName]
        }
      }
      htmlAsset.source = html
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), inlineSingleFile()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: [
      { find: '@shared', replacement: fileURLToPath(new URL('../../shared', import.meta.url)) },
      { find: '@xterm/xterm', replacement: fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)) },
      { find: '@xterm/addon-fit', replacement: fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)) },
      ...Object.entries(sharedAliases).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  build: {
    target: 'es2022',
    outDir: 'dist-mobile-shell',
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: fileURLToPath(new URL('./mobile-shell.html', import.meta.url)),
      output: { inlineDynamicImports: true },
    },
  },
})
