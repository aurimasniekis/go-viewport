import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { csrf, expect, goodPage, picture, signIn, test } from './fixtures'

// Only the full Chromium says why a page cannot be installed: the headless
// shell of the projects answers with an empty list, and a normal context is
// incognito, which is an error of its own. So a browser with a profile.
const breaking = new WeakSet<Page>()

const installable = test.extend<{ app: Page }>({
  app: async ({ playwright, baseURL }, use, info) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'viewport-install-'))
    try {
      const context = await playwright.chromium.launchPersistentContext(profile, { channel: 'chromium', args: info.project.use.launchOptions?.args, baseURL, locale: 'en-GB' })
      const app = context.pages()[0]!
      const errors: string[] = []
      app.on('pageerror', (e) => errors.push(e.message))
      // As the shared fixture, but not the syntax error of the manifest that a test breaks on purpose.
      app.on('console', (m) => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && !(breaking.has(app) && /^Manifest: Line: \d+, column: \d+, Syntax error\.$/.test(m.text())) && errors.push(m.text()))
      await use(app)
      await context.close()
      expect(errors, 'errors in the browser').toEqual([])
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  },
})

async function installability(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  await cdp.detach()
  return installabilityErrors.map((e) => e.errorId)
}

interface Icon {
  src: string
  sizes: string
  type: string
}

/** Every icon is served, and is a picture of the type and size it is named with. */
async function goodIcons(page: Page, icons: Icon[], touch: string) {
  for (const icon of icons) {
    const served = await page.context().request.get(icon.src)
    expect(served.status(), icon.src).toBe(200)
    expect(served.headers()['content-type'], icon.src).toBe(icon.type)
    const png = await served.body()
    expect(png.subarray(1, 4).toString('latin1'), icon.src).toBe('PNG')
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.src).toBe(icon.sizes)
    // An iPhone shows transparent pixels as black. Colour type 2 has none.
    if (icon.src === touch) expect(png[25], icon.src).toBe(2)
  }
}

// The library is an app of its own: a browser installs it from the manifest, and
// an iPhone's Home Screen takes the apple-touch-icon.
installable('the library can be installed', async ({ app }) => {
  await app.goto('/')
  await expect(app.locator('link[rel="manifest"]')).toHaveCount(1)
  const touch = app.locator('link[rel="apple-touch-icon"]')
  await expect(touch).toHaveCount(1)
  const touchPath = (await touch.getAttribute('href'))!

  // Chromium's own reading of the manifest: what it fails to parse or fetch is an error here.
  const cdp = await app.context().newCDPSession(app)
  const { url, errors, parsed } = await cdp.send('Page.getAppManifest')
  expect(url).toMatch(/\/manifest\.webmanifest$/)
  expect(errors, 'manifest errors').toEqual([])
  expect(parsed?.scope).toBe(new URL('/', app.url()).href)
  expect(await installability(app), 'installability').toEqual([])

  const request = app.context().request
  const response = await request.get('/manifest.webmanifest')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/^application\/manifest\+json/)
  const manifest = (await response.json()) as { id: string; name: string; scope: string; start_url: string; display: string; icons: Icon[] }
  expect(manifest).toMatchObject({ id: '/', name: 'ViewPort', scope: '/', start_url: '/', display: 'standalone' })
  const icons = [...manifest.icons, { src: touchPath, sizes: '180x180', type: 'image/png' }]
  expect(icons.length).toBe(3)
  await goodIcons(app, icons, touchPath)

  // There is no service worker to install, so the app reloads from the network.
  expect((await request.get('/sw.js')).status()).toBe(404)

  // The check has to be able to fail.
  await app.route('**/manifest.webmanifest', (route) => route.fulfill({ contentType: 'application/manifest+json', body: '{' }))
  breaking.add(app)
  await app.reload()
  // A round trip first: the syntax error is logged as the page loads, and arrives before the answer.
  await app.evaluate(() => {})
  breaking.delete(app)
  await expect(app.locator('link[rel="manifest"]')).toHaveCount(1)
  expect(await installability(app), 'installability of a broken manifest').not.toEqual([])
})

// A connection's app has a manifest of its own, with the scope of the connection.
installable('the app of a connection can be installed', async ({ app }) => {
  await signIn(app)
  const made = await app.context().request.post('/api/v1/connections', { headers: await csrf(app), data: { name: 'Installable', host: 'machine.example.com' } })
  expect(made.ok(), await made.text()).toBe(true)
  const { id } = (await made.json()) as { id: string }
  await app.goto(`/connect/${id}`)
  const link = app.locator('link[rel="manifest"]')
  await expect(link).toHaveAttribute('href', `/api/v1/connections/${id}/manifest`)

  const cdp = await app.context().newCDPSession(app)
  const { url, errors, parsed } = await cdp.send('Page.getAppManifest')
  expect(url).toMatch(new RegExp(`/api/v1/connections/${id}/manifest$`))
  expect(errors, 'manifest errors').toEqual([])
  expect(parsed?.scope).toBe(new URL(`/connect/${id}`, app.url()).href)
  expect(await installability(app), 'installability').toEqual([])

  const touchPath = (await app.locator('link[rel="apple-touch-icon"]').getAttribute('href'))!
  const manifest = (await (await app.context().request.get(`/api/v1/connections/${id}/manifest`)).json()) as { icons: Icon[] }
  const icons = [...manifest.icons, { src: touchPath, sizes: '180x180', type: 'image/png' }]
  expect(icons.length).toBe(5)
  await goodIcons(app, icons, touchPath)

  // The check has to be able to fail.
  await app.route('**/api/v1/app-icons/**', (route) => route.fulfill({ status: 404 }))
  await app.reload()
  await expect(link).toHaveAttribute('href', `/api/v1/connections/${id}/manifest`)
  expect(await installability(app), 'installability without icons').not.toEqual([])
})

test('the pages that install an app', async ({ page }, info) => {
  // The phone project is Chromium behind an iPhone's name. An iPhone has no
  // navigator.install(), so it must be gone for its steps to show.
  const iphone = info.project.name === 'phone'
  if (iphone) await page.addInitScript(() => delete (Navigator.prototype as { install?: unknown }).install)
  const steps = async () => {
    if (!iphone) return
    await expect(page.getByText('Tap Share, then Add to Home Screen.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0)
  }
  await signIn(page)
  const made = await page.context().request.post('/api/v1/connections', { headers: await csrf(page), data: { name: 'Install me', host: 'machine.example.com' } })
  expect(made.ok(), await made.text()).toBe(true)
  const { id } = (await made.json()) as { id: string }
  const sessions: string[] = []
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/v1/sessions') && sessions.push(r.url()))

  // From the menu, so without loading a page: the tags have to follow.
  await page.reload()
  await page.getByRole('button', { name: 'Actions for Install me' }).first().click()
  await page.getByRole('menuitem', { name: 'Install as an app' }).click()
  await expect(page).toHaveURL(new RegExp(`/connect/${id}/install$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Install as an app' })).toBeVisible()
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', `/api/v1/connections/${id}/manifest`)
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Install me')
  await steps()
  await goodPage(page)
  await picture(page, `${info.project.name}-install-connection`)

  await page.goto('/settings/desktop')
  await expect(page.getByRole('heading', { name: 'Install ViewPort' })).toBeVisible()
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await steps()
  await goodPage(page)
  await page.getByRole('heading', { name: 'Install ViewPort' }).scrollIntoViewIfNeeded()
  await picture(page, `${info.project.name}-install-viewport`)
  expect(sessions).toEqual([])
})
