import { defineConfig } from '@playwright/test'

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
      command: 'node e2e/fixture-server.mjs',
      port: 8891,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'pnpm exec vite --host 127.0.0.1 --port 4173 --strictPort',
      port: 4173,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ICODE_API_URL: fixtureURL },
    },
  ],
  projects: [
    {
      name: 'desktop',
      testMatch: /(chat|multiclient|a11y|visual)\.spec\.ts/,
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
