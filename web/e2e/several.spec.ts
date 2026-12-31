import { csrf, expect, picture, test } from './fixtures'
import { arrives, closeDesktop, container, create, desktop, drawn, surface, type } from './rdp'

test.skip(!container, 'VIEWPORT_TEST_CONTAINER is not set; run make test-rdp')
test.describe.configure({ mode: 'serial', timeout: 60_000 })
test.use({ serverName: 'several' })
test.afterEach(({ page }) => closeDesktop(page))

test('a desktop to work with', async ({ page }) => create(page))

test('a connection that is view only stays so, whatever the session asks', async ({ page }) => {
  await desktop(page)
  const id = page.url().split('/session/')[1]!.split(/[?#]/)[0]!
  const r = page.context().request
  const headers = await csrf(page)
  const session = (await (await r.get(`/api/v1/sessions/${id}`)).json()) as { connection_id: string }
  const at = `/api/v1/connections/${session.connection_id}`
  const change = async (options: object) => {
    const old = await r.get(at)
    const { name, host, port, options: own } = (await old.json()) as { name: string; host: string; port: number; options: object }
    expect((await r.put(at, { headers: { ...headers, 'If-Match': old.headers().etag! }, data: { name, host, port, options: { ...own, ...options } } })).ok()).toBe(true)
  }
  await expect(page.getByRole('toolbar', { name: 'Session' }).getByRole('button', { name: 'Send keys' })).toBeVisible()
  // The open session follows within seconds.
  await change({ view_only: true, clipboard: 'disabled' })
  await expect(page.getByRole('toolbar', { name: 'Session' }).getByRole('button', { name: 'Send keys' })).toHaveCount(0, { timeout: 15_000 })
  const res = await r.patch(`/api/v1/sessions/${id}/options`, { headers, data: { view_only: false, clipboard: 'bidirectional' } })
  expect(((await res.json()) as { changes: { result: string }[] }).changes.map((c) => c.result)).toEqual(['restricted', 'restricted'])
  await page.mouse.click(200, 150)
  await type(page, 'touch typed\n')
  await page.waitForTimeout(1500)
  await arrives('ls -a | wc -l', /^2\n$/)
  await change({ view_only: false, clipboard: 'bidirectional' })
})

test('two desktops in one window', async ({ page }) => {
  await desktop(page)
  const first = page.url()
  // The library is a page like any other: the desktop goes on behind it.
  const made = await page.context().request.post('/api/v1/connections', {
    headers: await csrf(page),
    data: { name: 'Second machine', host: '127.0.0.1', port: 13390, options: { display_mode: 'fixed', width: 1280, height: 800 } },
  })
  const { id } = (await made.json()) as { id: string }
  await page.getByRole('toolbar', { name: 'Session' }).getByRole('button', { name: 'Library' }).click()
  await page.getByRole('link', { name: 'Second machine', exact: true }).first().click()
  await page.getByRole('textbox', { name: 'User name' }).fill('tester')
  await page.getByLabel('Password', { exact: true }).fill('Test-1234')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Trust/ }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(1)
  expect(id).toMatch(/^con_/)
  const tabs = page.getByRole('navigation', { name: 'Sessions of this window' })
  await expect(tabs.getByRole('link')).toHaveCount(2)
  await picture(page, 'session-tabs')
  const second = page.url()
  await tabs.getByRole('link', { name: 'Test machine' }).click()
  await expect(page).toHaveURL(first)
  await surface(page).focus()
  await type(page, 'echo tab > tab.txt\n')
  await arrives('cat tab.txt', /^tab\n$/)
  await page.context().request.delete(`/api/v1/sessions/${second.split('/session/')[1]}`, { headers: await csrf(page) })
})

test('a remembered password is not asked again', async ({ page }) => {
  await desktop(page)
  await closeDesktop(page)
  const open = async () => {
    await page.goto('/')
    await page.getByRole('link', { name: 'Test machine', exact: true }).first().click()
  }
  await open()
  await page.getByRole('textbox', { name: 'User name' }).fill('tester6')
  await page.getByLabel('Password', { exact: true }).fill('Test-1234')
  await page.getByRole('switch', { name: 'Remember the password' }).click()
  await picture(page, 'connect-remember')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await closeDesktop(page)
  await open()
  await expect(page).toHaveURL(/\/session\//)
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0)
})
