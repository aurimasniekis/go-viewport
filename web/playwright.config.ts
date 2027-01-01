import { defineConfig, devices } from '@playwright/test'

// Every test file starts its own server from ../bin/viewport; see e2e/server.ts.
export default defineConfig({
  testDir: 'e2e',
  workers: process.env.CI ? 2 : 4,
  timeout: 40_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'line',
  use: { contextOptions: { reducedMotion: 'reduce' }, actionTimeout: 5_000, navigationTimeout: 10_000, trace: 'retain-on-failure', timezoneId: 'UTC', locale: 'en-GB', ignoreHTTPSErrors: !!process.env.VIEWPORT_TEST_URL },
  projects: [
    // The pictures of the documentation: "make screenshots".
    ...(process.env.SCREENSHOTS ? [{ name: 'screenshots', use: { ...devices['Desktop Chrome'] }, testMatch: /screenshots/ }] : []),
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } }, testIgnore: /touch|video|screenshots/ },
    { name: 'phone', use: { ...devices['iPhone 14'], browserName: 'chromium', defaultBrowserType: 'chromium' }, testMatch: /pages/ },
    // A real desktop in the other browsers, only when there is a machine for it.
    ...(process.env.VIEWPORT_TEST_CONTAINER
      ? [
          // Playwright's own Chromium has no H.264.
          { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1280, height: 860 } }, testMatch: /video/ },
          { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1280, height: 860 } }, testMatch: /desktop/ },
          { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 860 } }, testMatch: /desktop/ },
          { name: 'iphone', use: { ...devices['iPhone 14'] }, testMatch: /touch/ },
          { name: 'android', use: { ...devices['Pixel 7'] }, testMatch: /touch/ },
        ]
      : []),
  ],
})
