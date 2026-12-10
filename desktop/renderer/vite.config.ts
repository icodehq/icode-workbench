import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiURL = process.env.ICODE_API_URL ?? 'http://127.0.0.1:8787'

// shared/markdown imports these packages, and Vite resolves bare specifiers
// relative to the importing file; shared/ has no node_modules. Keep this list
// in sync with web/vite.config.ts and web/vitest.config.ts.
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
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': fileURLToPath(new URL('../../shared', import.meta.url)),
      // shared/terminal imports these, and Vite resolves bare specifiers
      // relative to the importing file; shared/ has no node_modules.
      '@xterm/xterm': fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)),
      '@xterm/addon-fit': fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)),
      ...markdownAliases,
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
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
