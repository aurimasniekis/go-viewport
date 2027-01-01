import { expect, picture, test } from './fixtures'
import { arrives, closeDesktop, container, create, desktop, inside, surface, tool } from './rdp'

test.skip(!container, 'VIEWPORT_TEST_CONTAINER is not set; run make test-rdp')
test.describe.configure({ mode: 'serial', timeout: 60_000 })
test.use({ serverName: 'touch' })
test.afterEach(({ page }) => closeDesktop(page))

const pointer = () => inside('xdotool getmouselocation').match(/x:(\d+) y:(\d+)/)!.slice(1).map(Number) as [number, number]

test('a phone reaches a desktop', async ({ page }, info) => {
  await create(page)
  await picture(page, `touch-${info.project.name}`)
})

test('the screen keyboard and the key bar write', async ({ page }, info) => {
  await desktop(page)
  await inside('xdotool search --class xterm windowfocus')
  await tool(page, 'Show the keyboard').tap()
  await expect(surface(page)).toBeFocused()
  await page.keyboard.insertText('echo Phone > p.txt')
  await page.keyboard.press('Enter')
  await arrives('cat p.txt', /^Phone\n$/)
  await picture(page, `touch-${info.project.name}-keyboard`)
  // Ctrl of the bar counts for the next letter of the screen keyboard only.
  await page.keyboard.insertText('sleep 100')
  await page.keyboard.press('Enter')
  const bar = page.getByRole('toolbar', { name: 'Keys' })
  await bar.getByRole('button', { name: 'Ctrl', exact: true }).tap()
  await expect(bar.getByRole('button', { name: 'Ctrl', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.insertText('c')
  await expect(bar.getByRole('button', { name: 'Ctrl', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.insertText('echo $? > c.txt')
  await page.keyboard.press('Enter')
  await arrives('cat c.txt', /^130\n$/)
})

test('a phone has twice the room, and a finger still hits', async ({ page }, info) => {
  interface Size { width: number; height: number; scale: number }
  let started: Size | undefined
  const resizes: Size[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/v1/sessions')) started = r.postDataJSON() as Size
  })
  page.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' && payload[0] === 0x83) resizes.push({ width: payload.readUInt16LE(1), height: payload.readUInt16LE(3), scale: payload.readUInt32LE(5) })
    }),
  )
  await desktop(page)
  const density = await page.evaluate(() => window.devicePixelRatio)
  const asked = (room: number) => {
    const { width, height } = page.viewportSize()!
    const pixels = Math.max(density, room)
    return { width: Math.round(width * pixels), height: Math.round(height * pixels), scale: Math.round((100 * pixels) / room) }
  }
  const canvas = page.locator('canvas[role=img]')
  // The desktop itself, which has an even width.
  const isNow = (room: number) => expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height]), { timeout: 15_000 }).toEqual([asked(room).width & ~1, asked(room).height])
  expect(started).toMatchObject(asked(2))
  expect(resizes[0]).toEqual(asked(2))
  await isNow(2)

  // Turned, it keeps the room.
  const upright = page.viewportSize()!
  await page.setViewportSize({ width: upright.height, height: upright.width })
  await expect.poll(() => resizes.at(-1)).toEqual(asked(2))
  await isNow(2)
  await page.setViewportSize(upright)
  await isNow(2)

  // The panel changes the size of the running session.
  await tool(page, 'Options of this session').tap()
  const panel = page.getByRole('complementary', { name: 'Session panel' })
  await panel.getByLabel('Room on a phone').selectOption('3x')
  await expect.poll(() => resizes.at(-1)).toEqual(asked(3))
  await isNow(3)
  await panel.getByLabel('A finger is').selectOption('The pointer itself')
  await panel.getByRole('button', { name: 'Close the panel' }).tap()
  await picture(page, `touch-${info.project.name}-room`)

  // The pointer goes to the pixel below the finger.
  const box = (await canvas.boundingBox())!
  const finger = { x: 130, y: 300 }
  await page.touchscreen.tap(finger.x, finger.y)
  const scale = box.width / (asked(3).width & ~1)
  await expect.poll(() => Math.abs(pointer()[0] - (finger.x - box.x) / scale)).toBeLessThanOrEqual(1)
  expect(Math.abs(pointer()[1] - (finger.y - box.y) / scale)).toBeLessThanOrEqual(1)
})

test('fingers move, click and zoom', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium takes more than taps from a test')
  await desktop(page)
  const cdp = await page.context().newCDPSession(page)
  type Finger = [x: number, y: number]
  const touch = (kind: 'touchStart' | 'touchMove' | 'touchEnd', ...at: Finger[]) => cdp.send('Input.dispatchTouchEvent', { type: kind, touchPoints: at.map(([x, y], id) => ({ x, y, id })) })
  const swipe = async (from: Finger[], to: Finger[]) => {
    await touch('touchStart', ...from)
    for (let i = 1; i <= 10; i++) await touch('touchMove', ...from.map(([x, y], n): Finger => [x + ((to[n]![0] - x) * i) / 10, y + ((to[n]![1] - y) * i) / 10]))
    await touch('touchEnd')
  }
  // Like a touchpad: the pointer moves on from where it was.
  await swipe([[100, 400]], [[180, 460]])
  await page.waitForTimeout(300)
  const [x, y] = pointer()
  await swipe([[200, 500]], [[240, 540]])
  await expect.poll(() => pointer()[0]).toBeGreaterThan(x + 10)
  expect(pointer()[1]).toBeGreaterThan(y + 10)
  // Two fingers apart zoom the picture, not the desktop.
  const width = () => page.locator('canvas[role=img]').evaluate((c) => c.getBoundingClientRect().width)
  const before = await width()
  await swipe([[180, 400], [220, 400]], [[80, 400], [320, 400]]) // prettier-ignore
  await expect.poll(width).toBeGreaterThan(before * 1.5)
  // A tap with two fingers is the right button: the desktop of openbox has a menu there.
  inside('xdotool search --class xterm windowminimize || true; (setsid xev -root -event button > ev.txt 2>&1 &)')
  await page.waitForTimeout(300)
  await touch('touchStart', [150, 600], [200, 600])
  await touch('touchEnd')
  await picture(page, 'touch-zoom')
})
