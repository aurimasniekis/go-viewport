import net from 'node:net'
import { expect, picture, test } from './fixtures'
import { arrives, closeDesktop, container, create, desktop, drawn, PORT, prepare, surface, type } from './rdp'

test.skip(!container, 'VIEWPORT_TEST_CONTAINER is not set; run make test-rdp')
test.describe.configure({ mode: 'serial', timeout: 60_000 })
test.use({ serverName: 'network' })
test.afterEach(({ page }) => closeDesktop(page))

/** A line to the machine that can be cut. */
const lines = new Set<net.Socket>()
let working = true
const line = net.createServer((from) => {
  if (!working) return void from.destroy()
  const to = net.connect(PORT, '127.0.0.1')
  for (const s of [from, to]) {
    lines.add(s)
    s.on('error', () => undefined)
    s.on('close', () => (lines.delete(s), from.destroy(), to.destroy()))
  }
  from.pipe(to)
  to.pipe(from)
})
test.beforeAll(() => new Promise<void>((done) => line.listen(0, '127.0.0.1', done)))
test.afterAll(() => {
  lines.forEach((s) => s.destroy())
  line.close()
})

test('the line to the machine breaks and comes back', async ({ page }) => {
  await create(page, (line.address() as net.AddressInfo).port)
  await closeDesktop(page)
  await desktop(page)
  await page.mouse.click(200, 150)
  await type(page, 'echo one > one.txt\n')
  await arrives('cat one.txt', /one/)
  working = false
  lines.forEach((s) => s.destroy())
  await expect(page.getByText(/broke\. Reconnecting/)).toBeVisible()
  await picture(page, 'network-reconnecting')
  // What is typed now goes nowhere, not even later.
  await page.keyboard.type('lost')
  working = true
  await expect(page.getByText(/broke\. Reconnecting/)).toHaveCount(0, { timeout: 20_000 })
  await expect.poll(() => drawn(page)).toBeGreaterThan(3)
  await page.mouse.click(200, 150)
  await type(page, 'echo two > two.txt\n')
  await arrives('cat two.txt', /^two\n$/)
})

test('the line to the browser breaks and comes back', async ({ page }) => {
  let cut = () => {}
  let opened = 0
  await page.routeWebSocket(/\/ws$/, (ws) => {
    opened++
    ws.connectToServer()
    cut = () => void ws.close({ code: 1001, reason: 'cut' })
  })
  await desktop(page)
  const before = opened
  cut()
  await expect.poll(() => opened).toBeGreaterThan(before)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  await page.waitForTimeout(500)
  await type(page, 'echo three > three.txt\n')
  await arrives('cat three.txt', /^three\n$/)
})

test('a second window takes the desktop over, and the first says so', async ({ page, context }) => {
  await desktop(page)
  const other = await context.newPage()
  await other.goto(page.url())
  await expect.poll(() => drawn(other), { timeout: 20_000 }).toBeGreaterThan(3)
  await expect(page.getByRole('alertdialog')).toContainText(/another window|elsewhere/i)
  await picture(page, 'network-replaced')
  await other.close()
})

test('signing out ends the picture at once', async ({ page, context, server }) => {
  await desktop(page)
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /account menu/ }).click()
  await other.getByRole('menuitem', { name: /Sign out/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('signed out')
  // Nothing of the desktop may stay behind the message.
  await expect.poll(() => drawn(page)).toBe(0)
  expect(server.log()).not.toContain('Test-1234')
})

test('a machine with network level authentication, first with a wrong password', async ({ page }) => {
  await prepare(page)
  await page.goto('/connections/new')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('NLA machine')
  await page.getByRole('textbox', { name: 'Machine', exact: true }).fill('127.0.0.1')
  await page.getByRole('textbox', { name: 'Port' }).fill('13390')
  await page.getByRole('tab', { name: 'Display' }).click()
  // A shadow server has one size.
  await page.getByLabel('Size of the desktop').selectOption('Fixed')
  await page.getByRole('textbox', { name: 'Width' }).fill('1280')
  await page.getByRole('textbox', { name: 'Height' }).fill('800')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('link', { name: 'NLA machine', exact: true }).first().click()
  await page.getByRole('textbox', { name: 'User name' }).fill('tester')
  await page.getByLabel('Password', { exact: true }).fill('wrong')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  const ask = page.getByRole('alertdialog')
  await ask.getByRole('button', { name: /Trust/ }).click()
  await expect(ask).toContainText(/password/i)
  await picture(page, 'network-wrong-password')
  await ask.getByLabel('Password', { exact: true }).fill('Test-1234')
  await ask.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(1)
  await expect(ask).toHaveCount(0)
  await picture(page, 'network-nla')
})
