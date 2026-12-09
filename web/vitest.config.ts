import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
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
    include: ['src/**/*.test.ts', '../shared/**/*.test.ts'],
  },
})
