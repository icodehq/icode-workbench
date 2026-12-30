import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'

const fixtureServer = fileURLToPath(new URL('./e2e/fixture-server.mjs', import.meta.url))
const viteBin = fileURLToPath(new URL('./node_modules/vite/bin/vite.js', import.meta.url))
const fixtureURL = 'http://127.0.0.1:8891'
const appURL = 'http://127.0.0.1:4173'

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: './test-results',
  expect: {
    timeout: 8_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.005, animations: 'disabled' },
  },
  use: {
    baseURL: appURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: `"${process.execPath}" "${fixtureServer}"`,
      port: 8891,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `"${process.execPath}" "${viteBin}" --host 127.0.0.1 --port 4173 --strictPort`,
      port: 4173,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ICODE_API_URL: fixtureURL },
    },
  ],
  projects: [
    {
      name: 'desktop',
      testMatch: /(chat|chat-ui-concepts|chat-file-paths|bot(?:-[a-z]+)?|group|multiclient|a11y|visual|review|terminal-links)\.spec\.ts/,
      use: { viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'mobile',
      testMatch: /mobile\.spec\.ts/,
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
    {
      name: 'wide',
      testMatch: /wide\.spec\.ts/,
      use: { viewport: { width: 2560, height: 1440 } },
    },
  ],
})
