import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiURL = process.env.ICODE_API_URL ?? 'http://127.0.0.1:8787'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
      // shared/terminal imports these, and Vite resolves bare specifiers
      // relative to the importing file; shared/ has no node_modules.
      '@xterm/xterm': fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)),
      '@xterm/addon-fit': fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)),
    },
  },
  build: {
    target: 'es2022',
    outDir: fileURLToPath(new URL('../server/internal/webui/dist', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
  },
  server: {
    port: 5174,
    strictPort: true,
    fs: {
      allow: [fileURLToPath(new URL('..', import.meta.url))],
    },
    proxy: {
      '/v1': {
        target: apiURL,
        changeOrigin: false,
        secure: false,
        ws: true,
      },
    },
  },
})
