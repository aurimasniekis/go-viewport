import { defineConfig, devices } from '@playwright/test'

// A machine without a sandbox for Chromium says which flags it needs.
const flags = process.env.E2E_CHROMIUM_ARGS?.split(' ').filter(Boolean)
const chromium = flags ? { launchOptions: { args: flags } } : {}

// Every test file starts its own server from ../bin/viewport; see e2e/server.ts.
export default defineConfig({
  testDir: 'e2e',
  workers: process.env.CI ? 2 : 4,
  timeout: 40_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'line',
  use: { contextOptions: { reducedMotion: 'reduce' }, actionTimeout: 5_000, navigationTimeout: 10_000, trace: 'retain-on-failure', timezoneId: 'UTC', locale: 'en-GB', ignoreHTTPSErrors: !!process.env.VIEWPORT_TEST_URL },
  projects: [
    // The pictures of the documentation: "make screenshots".
    ...(process.env.SCREENSHOTS ? [{ name: 'screenshots', use: { ...chromium, ...devices['Desktop Chrome'] }, testMatch: /screenshots/ }] : []),
    { name: 'desktop', use: { ...chromium, ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } }, testIgnore: /touch|video|screenshots/ },
    { name: 'phone', use: { ...chromium, ...devices['iPhone 14'], browserName: 'chromium', defaultBrowserType: 'chromium' }, testMatch: /(pages|addresses|app-mode|install|editor)\.spec/ },
    // A real desktop in the other browsers, only when there is a machine for it.
    ...(process.env.VIEWPORT_TEST_CONTAINER
      ? [
          // Playwright's own Chromium has no H.264.
          { name: 'chrome', use: { ...chromium, ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1280, height: 860 } }, testMatch: /video/ },
          { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1280, height: 860 } }, testMatch: /desktop/ },
          { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 860 } }, testMatch: /desktop/ },
          { name: 'iphone', use: { ...devices['iPhone 14'] }, testMatch: /touch|app-mode|editor\.spec/ },
          { name: 'android', use: { ...chromium, ...devices['Pixel 7'] }, testMatch: /touch/ },
        ]
      : []),
  ],
})
