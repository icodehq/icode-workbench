import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type PluginOption } from 'vite'

import { createPdfjsAssetsPlugin } from '../../shared/build/pdfjs-assets.mjs'
import { createOfficeAssetsPlugin } from '../../shared/build/office-assets.mjs'
import { createVoiceAssetsPlugin, resolveOrtExternEntry } from '../../shared/build/voice-assets.mjs'

const apiURL = process.env.ICODE_API_URL ?? 'http://127.0.0.1:8787'

// shared/markdown, shared/pdf, and shared/office import these packages, and
// Vite resolves bare specifiers relative to the importing file; shared/ has no
// node_modules. Keep this list in sync with vitest.config.ts.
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

// Use ONNX Runtime's external-WASM entry so the worker chunk does not emit a
// second 28 MB copy of ort-wasm; the voice plugin serves vendor/ort/.
const ortExternEntry = resolveOrtExternEntry(fileURLToPath(new URL('.', import.meta.url)))

const plugins: PluginOption[] = [
  react(),
  tailwindcss(),
  createPdfjsAssetsPlugin(),
  createOfficeAssetsPlugin(),
  createVoiceAssetsPlugin(),
]

export default defineConfig({
  base: './',
  plugins,
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: [
      ...monacoAliases,
      ...(ortExternEntry === null ? [] : [{ find: 'onnxruntime-web/webgpu', replacement: ortExternEntry }]),
      { find: '@shared', replacement: fileURLToPath(new URL('../../shared', import.meta.url)) },
      // shared/terminal imports these, and Vite resolves bare specifiers
      // relative to the importing file; shared/ has no node_modules.
      { find: '@xterm/xterm', replacement: fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)) },
      { find: '@xterm/addon-fit', replacement: fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)) },
      ...Object.entries(sharedAliases).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
  },
  // The voice worker is a module worker so it can lazy-import transformers.js.
  worker: {
    format: 'es',
  },
  server: {
    port: 5175,
    strictPort: true,
    fs: {
      allow: [fileURLToPath(new URL('../..', import.meta.url))],
    },
    proxy: {
      '/v1': {
        target: apiURL,
        changeOrigin: false,
        secure: false,
        ws: true,
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq) => {
            const token = process.env.ICODE_ADMIN_TOKEN
            if (token) proxyReq.setHeader('Authorization', `Bearer ${token}`)
          })
        },
      },
    },
  },
})
