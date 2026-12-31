import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { csrf, expect, picture, signIn, test } from './fixtures'

/**
 * A real desktop: the browser, the server, the worker and xrdp in the container
 * of test/xrdp. "make test-rdp" starts it. What arrived is asked inside the
 * container, because a picture alone proves little.
 */
const container = process.env.VIEWPORT_TEST_CONTAINER ?? ''
test.skip(!container, 'VIEWPORT_TEST_CONTAINER is not set; run make test-rdp')
test.describe.configure({ mode: 'serial', timeout: 60_000 })
test.use({ serverName: 'rdp' })

const PORT = 13389
const inside = (script: string) => execFileSync('docker', ['exec', '-u', 'tester', container, 'sh', '-c', `export DISPLAY=:10 HOME=/home/tester; ${script}`], { encoding: 'utf8', timeout: 10_000 })
const arrives = (script: string, what: string | RegExp, timeout = 10_000) => expect.poll(() => { try { return inside(script + ' 2>&1') } catch { return '' } }, { timeout }).toMatch(what) // prettier-ignore

async function prepare(page: Page) {
  await signIn(page)
  const r = page.context().request
  const headers = await csrf(page)
  const old = await r.get('/api/v1/settings/destinations')
  await r.put('/api/v1/settings/destinations', { headers: { ...headers, 'If-Match': old.headers().etag! }, data: { ...(await old.json()), allow_loopback: true, allowed_ports: [PORT] } })
}

async function connect(page: Page, name: string) {
  await page.goto('/')
  await page.getByRole('link', { name, exact: true }).first().click()
  await page.getByRole('textbox', { name: 'User name' }).fill('tester')
  await page.getByLabel('Password', { exact: true }).fill('Test-1234')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page).toHaveURL(/\/session\//)
}

/** Whether something is on the canvas that is not one colour. */
const drawn = (page: Page) =>
  page.locator('canvas[role=img]').evaluate((c: HTMLCanvasElement) => {
    if (!c.width) return 0
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    const seen = new Set<number>()
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!)
    return seen.size
  })

let state: Awaited<ReturnType<ReturnType<Page['context']>['storageState']>>
const surface = (page: Page) => page.getByRole('textbox', { name: /^Keyboard of/ })
const tool = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Session' }).getByRole('button', { name, exact: true })

/** Types as a person does: Playwright's type() does not press Shift. */
async function type(page: Page, text: string) {
  for (const c of text) {
    if (c === '\n') await page.keyboard.press('Enter')
    else if (/[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(c)) await page.keyboard.press(`Shift+${c}`)
    else await page.keyboard.press(c)
  }
}

/** Opens a desktop, and a terminal in it that has the focus. */
async function desktop(page: Page) {
  await page.context().addCookies(state.cookies)
  await connect(page, 'Test machine')
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  inside('rm -rf /tmp/t; mkdir -p /tmp/t; pkill xterm; (cd /tmp/t && setsid xterm -geometry 80x24+20+20 -fa "DejaVu Sans Mono" -fs 11 >/dev/null 2>&1 &)')
  await arrives('xdotool search --class xterm | wc -l', /[1-9]/)
  await page.waitForTimeout(500)
  await page.mouse.click(400, 300)
  await expect(surface(page)).toBeFocused()
}

test.afterEach(async ({ page }) => {
  // xrdp has one desktop for one person, so the next test needs this one closed.
  if (!/\/session\//.test(page.url())) return
  const id = page.url().split('/session/')[1]!.split(/[?#]/)[0]!
  await page.context().request.delete(`/api/v1/sessions/${id}`, { headers: await csrf(page) })
})

test('a new connection leads to a desktop that can be used', async ({ page }) => {
  await prepare(page)
  await page.goto('/connections/new')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Test machine')
  await page.getByRole('textbox', { name: 'Machine', exact: true }).fill('127.0.0.1')
  await page.getByRole('textbox', { name: 'Port' }).fill(String(PORT))
  await picture(page, 'connection-new')
  await page.getByRole('tab', { name: 'Security' }).click()
  await page.getByLabel('Require network level authentication').selectOption('Off')
  await picture(page, 'connection-security')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await connect(page, 'Test machine')
  const ask = page.getByRole('alertdialog')
  await expect(ask).toContainText('SHA-256')
  await picture(page, 'session-certificate')
  await ask.getByRole('button', { name: /Trust/ }).click()
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await picture(page, 'session')
  state = await page.context().storageState()
})

test('keys and the mouse arrive', async ({ page }) => {
  await desktop(page)
  await type(page, 'echo "Hello, {World} ~ #42" > keys.txt\n')
  await arrives('cat /tmp/t/keys.txt', /^Hello, \{World\} ~ #42\n$/)
  // A screen keyboard or an input method gives characters without a key.
  await page.keyboard.insertText('echo "Mixed Case_1!" > letters.txt')
  await page.keyboard.press('Enter')
  await arrives('cat /tmp/t/letters.txt', /^Mixed Case_1!\n$/)
  // Ctrl+C reaches the program, not the browser.
  await type(page, 'sleep 100; echo $? > stopped.txt\n')
  await page.keyboard.press('Control+c')
  await type(page, 'echo $? > after.txt\n')
  await arrives('cat /tmp/t/after.txt', /130/)
  await page.mouse.move(500, 700)
  await arrives('xdotool getmouselocation', /x:500 y:(700|[67]\d\d)/)
})

test('the desktop follows the window', async ({ page }) => {
  await desktop(page)
  const size = () => { const m = /(\d+)x(\d+)/.exec(inside('xdpyinfo | grep dimensions')); return `${m?.[1]}x${m?.[2]}` } // prettier-ignore
  await expect.poll(size).toBe('1280x860')
  await page.setViewportSize({ width: 1100, height: 700 })
  await expect.poll(size, { timeout: 15_000 }).toBe('1100x700')
  await expect.poll(() => page.locator('canvas[role=img]').evaluate((c: HTMLCanvasElement) => `${c.width}x${c.height}`)).toBe('1100x700')
  await picture(page, 'session-resized')
})

test('text goes through the clipboard both ways', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await desktop(page)
  const text = 'Ąžuolas 🌳\nsecond line'
  await tool(page, 'Clipboard').click()
  const panel = page.getByRole('complementary', { name: 'Session panel' })
  await panel.getByRole('textbox', { name: 'Text for the machine' }).fill(text)
  await panel.getByRole('button', { name: 'Put on its clipboard' }).click()
  await arrives('timeout 2 xclip -o -selection clipboard', /^Ąžuolas 🌳\r?\nsecond line$/)
  inside('printf "from there ė 🚀" | setsid xclip -i -selection clipboard >/dev/null 2>&1')
  await expect(panel.getByRole('textbox', { name: 'Text from the machine' })).toHaveValue('from there ė 🚀')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('from there ė 🚀')
  await picture(page, 'session-clipboard')
})

test('files go both ways', async ({ page }) => {
  await desktop(page)
  await tool(page, 'Files').click()
  const panel = page.getByRole('complementary', { name: 'Session panel' })
  const big = Buffer.alloc(3 << 20, 'ViewPort file ')
  await panel.locator('input[type=file]').setInputFiles([{ name: 'ataskaita ė.txt', mimeType: 'text/plain', buffer: Buffer.from('report') }, { name: 'big.bin', mimeType: 'application/octet-stream', buffer: big }]) // prettier-ignore
  await expect(panel.getByText('Ready to paste')).toHaveCount(2)
  await arrives('timeout 2 xclip -o -selection clipboard -t text/uri-list', /big\.bin/)
  inside('timeout 2 xclip -o -selection clipboard -t text/uri-list | tr -d "\\r" | sed "s,file://,," > /tmp/t/list; echo >> /tmp/t/list; while read -r f; do [ -n "$f" ] || continue; cp "$(printf %b "$(echo "$f" | sed "s/%/\\\\x/g")")" /tmp/t/ || exit 1; done < /tmp/t/list')
  expect(inside('cat "/tmp/t/ataskaita ė.txt"')).toBe('report')
  expect(inside('stat -c %s /tmp/t/big.bin').trim()).toBe(String(big.length))
  await picture(page, 'session-files')
  inside('head -c 2000000 /dev/urandom > /tmp/t/back.bin; echo "copy\nfile:///tmp/t/back.bin" | tr -d "\\r" | setsid xclip -i -selection clipboard -t x-special/gnome-copied-files >/dev/null 2>&1')
  const [d] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: 'Save back.bin' }).click()])
  const sum = execFileSync('shasum', ['-a', '256', (await d.path())!], { encoding: 'utf8' }).split(' ')[0]!
  expect(inside('sha256sum /tmp/t/back.bin')).toContain(sum)
})

test('a page that was reloaded comes back to the same desktop', async ({ page }) => {
  await desktop(page)
  await type(page, 'echo before > a.txt\n')
  await arrives('cat /tmp/t/a.txt', /before/)
  await page.reload()
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await page.mouse.click(400, 300)
  await type(page, 'echo after > b.txt\n')
  await arrives('cat /tmp/t/b.txt', /after/)
  await tool(page, 'Statistics').click()
  await page.waitForTimeout(1500)
  await picture(page, 'session-statistics')
  await tool(page, 'Disconnect').click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0)
})
