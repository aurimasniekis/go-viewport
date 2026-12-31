import type { Server } from './server'
import { ADMIN, expect, goodPage, picture, signIn, startServer, test as base } from './fixtures'

// Each test makes what it needs, so they run side by side.
const test = base
test.describe.configure({ mode: 'parallel' })
test.use({ serverName: 'flow' })

test('signing in takes the right password and leads back to the page asked for', async ({ page }) => {
  await page.goto('/settings/appearance')
  await expect(page).toHaveURL(/\/sign-in/)
  await page.getByLabel('Username').fill(ADMIN.username)
  await page.getByLabel('Password', { exact: true }).fill('wrong')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/appearance/)
})

test('the theme is kept, and applies before the page is drawn', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings/appearance')
  await page.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await goodPage(page)
  await picture(page, 'dark-appearance')
  await page.goto('/')
  await goodPage(page)
  await picture(page, 'dark-home')

  await page.goto('/settings/appearance')
  await page.getByRole('radio', { name: 'Solarized Light' }).check({ force: true })
  await page.getByRole('radio', { name: 'Teal' }).check({ force: true })
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Solarized Light' })).toBeChecked()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim().toLowerCase())).toBe('#fdf6e3')
  await goodPage(page)
  await picture(page, 'preset-appearance')
})

test('storage is cleaned up after a preview', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings/storage')
  await page.getByRole('button', { name: 'Clean up Audit log' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Check what would go' }).click()
  await expect(dialog.getByText(/Nothing/).first()).toBeVisible()
  await goodPage(page)
  await picture(page, 'cleanup')
})

test('an API token is shown once and works', async ({ page, playwright, server }) => {
  await signIn(page)
  await page.goto('/settings/tokens')
  await page.getByRole('button', { name: 'New token' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill('script')
  await goodPage(page)
  await picture(page, 'token-dialog')
  await dialog.getByRole('button', { name: /^Create/ }).click()
  await expect(page.getByRole('dialog', { name: 'Copy your token now' })).toBeVisible()
  const token = await page.getByRole('dialog').locator('code').first().innerText()
  const script = await playwright.request.newContext({ baseURL: server.url, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
  expect((await script.get('/api/v1/settings/general')).status()).toBe(200)
  await script.dispose()
})

test('a viewer sees only what a viewer may', async ({ page, browser, server }) => {
  await signIn(page)
  await page.goto('/settings/users')
  await page.getByRole('button', { name: 'New user' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Username').fill('vera')
  await dialog.getByLabel('Password', { exact: true }).fill('a-viewer-password')
  await dialog.getByRole('radio', { name: /Viewer/ }).click()
  await goodPage(page)
  await picture(page, 'user-dialog')
  await dialog.getByRole('button', { name: /^(Create|Add)/ }).click()
  await expect(page.getByRole('row', { name: /vera/ })).toBeVisible()

  const context = await browser.newContext({ baseURL: server.url })
  const vera = await context.newPage()
  await signIn(vera, { username: 'vera', password: 'a-viewer-password' })
  await vera.goto('/settings/account')
  await expect(vera.getByRole('link', { name: 'API tokens' })).toBeVisible()
  await expect(vera.getByRole('link', { name: 'Users' })).toHaveCount(0)
  await vera.goto('/settings/users')
  await expect(vera.getByRole('button', { name: 'New user' })).toHaveCount(0)
  await picture(vera, 'viewer-users')
  expect((await context.request.get('/api/v1/users')).status()).toBe(403)
  await context.close()
})

test('what happened is in the audit log, and signing out ends the session', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings/audit')
  await expect(page.getByRole('row', { name: /user\.create/ }).first()).toBeVisible()
  await picture(page, 'audit')
  await page.getByRole('button', { name: /admin/ }).last().click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/sign-in/)
  expect((await page.context().request.get('/api/v1/settings/general')).status()).toBe(401)
})

base('the first administrator is made with the token from the log, and settings survive a restart', async ({ page }, info) => {
  const name = `setup-${info.workerIndex}`
  let s: Server = await startServer(name, { admin: false })
  try {
    const token = /setup_token\W+([A-Z2-7]{20,})/.exec(s.log())?.[1]
    expect(token, s.log()).toBeTruthy()
    await page.goto(`${s.url}/setup`)
    await page.getByLabel(/token/i).fill(token!)
    await page.getByLabel('Username').fill('owner')
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill('the-owner-password')
    await page.getByLabel('Repeat the password').fill('the-owner-password')
    await goodPage(page)
    await picture(page, 'setup')
    await page.getByRole('button', { name: /Create/ }).click()
    await expect(page.getByRole('heading', { name: /Library|Sign in/ })).toBeVisible()
    if (page.url().includes('sign-in')) {
      await page.getByLabel('Username').fill('owner')
      await page.getByLabel('Password', { exact: true }).fill('the-owner-password')
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
    await page.goto(`${s.url}/settings/retention`)
    await page.getByRole('main').getByRole('textbox').first().fill('400')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('button', { name: 'Save' })).toBeHidden()
    await page.goto('about:blank') // its open stream would complain
    await s.stop()
    s = await startServer(name, { admin: false, keep: true })
    await page.goto(`${s.url}/settings/retention`)
    await expect(page.getByRole('main').getByRole('textbox').first()).toHaveValue('400')
  } finally {
    await page.goto('about:blank') // its open stream would complain
    await s.stop()
  }
})
