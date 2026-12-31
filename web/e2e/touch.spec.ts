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
