import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { csrf, expect, picture, startServer, test as base } from './fixtures'
import { closeDesktop, drawn, prepare, tool } from './rdp'

/** FreeRDP's shadow server, which encodes its desktop as H.264. */
const MACHINE = 'viewport-h264'
const run = (script: string) => execFileSync('docker', ['exec', '-e', 'DISPLAY=:1', MACHINE, 'sh', '-c', script], { encoding: 'utf8', timeout: 10_000 })

base.skip(!process.env.VIEWPORT_TEST_CONTAINER, 'run make test-rdp')
base.describe.configure({ mode: 'serial' })
const test = base.extend<object, { server: Awaited<ReturnType<typeof startServer>> }>({
  server: [
    async ({}, use) => {
      const s = await startServer('video')
      await use(s)
      await s.stop()
    },
    { scope: 'worker' },
  ],
})
test.afterEach(async ({ page }) => {
  run('pkill xterm || true')
  await closeDesktop(page)
})

/** Counts the messages of each kind that bring pictures. */
function count(page: Page) {
  const seen = { tiles: 0, video: 0 }
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    const b = payload as Buffer
    if (b[0] === 0x10) seen.tiles++
    if (b[0] === 0x12) seen.video++
  })) // prettier-ignore
  return seen
}

/** What the first test saw. */
let plain: number[][] | undefined

async function open(page: Page) {
  await prepare(page)
  const r = page.context().request
  const fresh = !plain
  if (fresh) {
    const made = await r.post('/api/v1/connections', { headers: await csrf(page), data: { name: 'Video machine', host: '127.0.0.1', port: 13391, options: { display_mode: 'fixed', width: 1280, height: 800 } } })
    expect(made.ok(), await made.text()).toBe(true)
  }
  await page.goto('/')
  await page.getByRole('link', { name: 'Video machine', exact: true }).first().click()
  await page.getByRole('textbox', { name: 'User name' }).fill('tester')
  await page.getByLabel('Password', { exact: true }).fill('Test-1234')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  if (fresh) await page.getByRole('alertdialog').getByRole('button', { name: /Trust/ }).click()
  await expect.poll(() => page.locator('canvas[role=img]').count()).toBeGreaterThan(0)
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(0)
}

const scroll = () => run('setsid xterm -geometry 120x40+20+20 -fa "DejaVu Sans Mono" -fs 11 -e sh -c "i=0; while [ \\$i -lt 400 ]; do i=\\$((i+1)); echo \\$i \\$(head -c 60 /dev/urandom | base64 -w0); sleep 0.02; done; clear; sleep 60" >/dev/null 2>&1 &')
/** The colours of some points, for comparing two ways to the same desktop. */
const points = (page: Page) =>
  page.locator('canvas[role=img]').filter({ visible: true }).evaluate((c: HTMLCanvasElement) => {
    const paint = c.getContext('2d')!
    return [[900, 700], [1200, 100], [640, 780], [400, 300], [30, 600]].map(([x, y]) => [...paint.getImageData(x!, y!, 1, 1).data.slice(0, 3)])
  }) // prettier-ignore

const same = async (page: Page) =>
  (await points(page)).forEach((p, i) => p.forEach((v, k) => expect(Math.abs(v - plain![i]![k]!), `point ${i}: ${p} and ${plain![i]}`).toBeLessThanOrEqual(4)))
/** Waits until the text stands still, and is drawn. */
async function done(page: Page) {
  await expect.poll(() => run('pgrep -x sleep -a || true'), { timeout: 25_000 }).toContain('sleep 60')
  await page.waitForTimeout(1_500)
}

test('without a decoder the desktop comes as before', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'VideoDecoder'))
  const seen = count(page)
  await open(page)
  scroll()
  await expect.poll(() => seen.tiles, { timeout: 15_000 }).toBeGreaterThan(50)
  await done(page)
  plain = await points(page)
  expect(seen.video).toBe(0)
})

test('H.264 of the machine reaches the browser as it is', async ({ page }) => {
  const seen = count(page)
  await open(page)
  scroll()
  await expect.poll(() => seen.video, { timeout: 15_000 }).toBeGreaterThan(50)
  await tool(page, 'Statistics').click()
  await expect(page.getByLabel('Statistics', { exact: true }).getByText('The machine (H.264)')).toBeVisible()
  await picture(page, 'session-h264')
  await done(page)
  // Nothing moves now, and the way stays the same.
  await page.waitForTimeout(2_000)
  await expect(page.getByLabel('Statistics', { exact: true }).getByText('The machine (H.264)')).toBeVisible()
  await same(page)
})

test('a browser that comes back gets the desktop, and a broken decoder the old way', async ({ page }) => {
  await page.addInitScript(() => {
    const real = VideoDecoder.prototype.decode
    VideoDecoder.prototype.decode = function (chunk) {
      if ((window as unknown as { broken?: boolean }).broken) throw new DOMException('no decoder', 'EncodingError')
      real.call(this, chunk)
    }
  })
  const seen = count(page)
  await open(page)
  scroll()
  await expect.poll(() => seen.video, { timeout: 15_000 }).toBeGreaterThan(20)
  await page.reload()
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toBeGreaterThan(3)
  await page.evaluate(() => ((window as unknown as { broken: boolean }).broken = true))
  const before = seen.tiles
  await expect.poll(() => seen.tiles, { timeout: 10_000 }).toBeGreaterThan(before + 20)
  await done(page)
  await same(page)
})
