// Writes the app icons in public/icons from public/favicon.svg: pnpm run icons.
// Chromium from Playwright draws them, so run "pnpm exec playwright install chromium" once.
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'public', 'icons')

// The favicon has rounded corners, and those corners are transparent. An iPhone
// shows transparent pixels of its Home Screen icon as black, so the app icons
// are full squares.
const favicon = readFileSync(path.join(root, 'public', 'favicon.svg'), 'utf8')
const square = favicon.replace(/\srx="[^"]*"/, '')
if (square === favicon) throw new Error('favicon.svg has no rounded corners to remove: change scripts/icons.mjs')

const icons = [
  ['apple-touch-icon.png', 180],
  ['icon-192.png', 192],
  ['icon-512.png', 512],
]

const flags = process.env.E2E_CHROMIUM_ARGS?.split(' ').filter(Boolean) ?? ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-zygote']
const browser = await chromium.launch({ args: flags })
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  mkdirSync(out, { recursive: true })
  for (const [name, size] of icons) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;padding:0;overflow:hidden;background:#fff}svg{display:block;width:${size}px;height:${size}px}</style></head><body>${square}</body></html>`)
    await page.screenshot({ path: path.join(out, name), type: 'png', omitBackground: false, clip: { x: 0, y: 0, width: size, height: size } })
  }
} finally {
  await browser.close()
}
