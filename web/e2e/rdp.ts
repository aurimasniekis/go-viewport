import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { ADMIN, csrf, expect, picture, test } from './fixtures'

/**
 * A real desktop: the browser, the server, the worker and xrdp in the container
 * of test/xrdp. "make test-rdp" starts it. What arrived is asked inside the
 * container, because a picture alone proves little.
 */
export const container = process.env.VIEWPORT_TEST_CONTAINER ?? ''

/** xrdp has one desktop for one person, so every browser is somebody else. */
const people = ['desktop', 'firefox', 'webkit', 'iphone', 'android', 'network', 'several']
const me = () => process.env.VIEWPORT_TEST_USER ?? `tester${people.indexOf(/(network|several)\.spec/.exec(test.info().file)?.[1] ?? test.info().project.name) || ''}`
/** Where the terminal of the test starts. */
export const folder = () => `/home/${me()}/t`
export const PORT = Number(process.env.VIEWPORT_TEST_PORT ?? 13389)
/** How the server reaches the container. */
const MACHINE = process.env.VIEWPORT_TEST_MACHINE ?? '127.0.0.1'
export const inside = (script: string) =>
  execFileSync('docker', ['exec', '-u', me(), '-w', '/tmp', container, 'sh', '-c', `export HOME=/home/${me()} DISPLAY=$(cat /home/${me()}/.display); cd ${folder()} 2>/dev/null; ${script}`], { encoding: 'utf8', timeout: 10_000 })
export const arrives = (script: string, what: string | RegExp, timeout = 10_000) =>
  expect.poll(() => {
    try {
      return inside(`{ ${script}; } 2>&1`)
    } catch {
      return ''
    }
  }, { timeout }).toMatch(what) // prettier-ignore

/**
 * Signs in and lets the server reach the test machine, without loading the app.
 * An open page hears of a change and fetches again a moment later. A goto at
 * that moment cuts the fetch off, and WebKit reports that as an error.
 */
export async function prepare(page: Page) {
  const r = page.context().request
  const { origin } = new URL((await r.get('/api/v1/auth/me')).url())
  const signedIn = await r.post('/api/v1/auth/login', { headers: { Origin: origin }, data: ADMIN })
  expect(signedIn.ok(), await signedIn.text()).toBe(true)
  const headers = await csrf(page)
  const old = await r.get('/api/v1/settings/destinations')
  await r.put('/api/v1/settings/destinations', { headers: { ...headers, 'If-Match': old.headers().etag! }, data: { ...(await old.json()), allow_loopback: true, allowed_ports: [] } })
}

export async function connect(page: Page, name: string) {
  await page.goto('/')
  await open(page, name)
}

/** Connects from the library, which the page shows already. */
async function open(page: Page, name: string) {
  await page.getByRole('link', { name, exact: true }).first().click()
  await page.getByRole('textbox', { name: 'User name' }).fill(me())
  await page.getByLabel('Password', { exact: true }).fill('Test-1234')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page).toHaveURL(/\/session\//)
}

/** Whether something is on the canvas that is not one colour. */
export const drawn = (page: Page) =>
  page.locator('canvas[role=img]').filter({ visible: true }).evaluate((c: HTMLCanvasElement) => {
    if (!c.width) return 0
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    const seen = new Set<number>()
    for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!)
    return seen.size
  })

let state: Awaited<ReturnType<ReturnType<Page['context']>['storageState']>>
export const surface = (page: Page) => page.getByRole('textbox', { name: /^Keyboard of/ }).filter({ visible: true })
export const tool = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Session' }).getByRole('button', { name, exact: true })

/** Types as a person does: Playwright's type() does not press Shift. */
export async function type(page: Page, text: string) {
  for (const c of text) {
    if (c === '\n') await page.keyboard.press('Enter')
    else if (/[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(c)) await page.keyboard.press(`Shift+${c}`)
    else await page.keyboard.press(c)
  }
}

/** Opens a desktop, and a terminal in it that has the focus. */
export async function desktop(page: Page) {
  await page.context().addCookies(state.cookies)
  await connect(page, 'Test machine')
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  // The remote desktop outlives a test: a menu that is still open would take the keys.
  inside('xdotool key Escape key Escape')
  // A terminal of its own, in an empty folder.
  inside(`cd; rm -rf t; mkdir t; cd t; pkill -u ${me()} -x xterm; setsid xterm -geometry 80x24+20+20 -fa "DejaVu Sans Mono" -fs 11 >/dev/null 2>&1 &`)
  // The window exists seconds before it can take keys, when fonts are read for the first time.
  await arrives('xdotool search --onlyvisible --class xterm | wc -l', /[1-9]/, 20_000)
  await arrives('pgrep -u $(id -u) -P $(pgrep -u $(id -u) -x xterm) bash', /\d/, 20_000)
  await page.waitForTimeout(500)
}


/** The way of somebody new: a connection, the password, a certificate nobody knows, the desktop. */
export async function create(page: Page, port = PORT, name = 'Test machine') {
  await prepare(page)
  await page.goto('/connections/new')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('textbox', { name: 'Machine', exact: true }).fill(MACHINE)
  await page.getByRole('textbox', { name: 'Port' }).fill(String(port))
  await picture(page, 'connection-new')
  await page.getByRole('tab', { name: 'Security' }).click()
  await page.getByLabel('Require network level authentication').selectOption('Off')
  await picture(page, 'connection-security')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
  // No goto: the library is fetching because of the new connection.
  await open(page, name)
  const ask = page.getByRole('alertdialog')
  await expect(ask).toContainText('SHA-256')
  await picture(page, 'session-certificate')
  await ask.getByRole('button', { name: /Trust/ }).click()
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  state = await page.context().storageState()
}

export async function closeDesktop(page: Page) {
  if (!/\/session\//.test(page.url())) return
  const id = page.url().split('/session/')[1]!.split(/[?#]/)[0]!
  await page.context().request.delete(`/api/v1/sessions/${id}`, { headers: await csrf(page) })
}
