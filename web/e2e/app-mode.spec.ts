import { devices, type Browser, type Page } from '@playwright/test'
import { ADMIN, csrf, expect, goto, picture, reload, signIn, test } from './fixtures'
import { container, drawn, prepare, tool } from './rdp'

// The app of a connection has the scope /connect/<id>. A browser is told here
// that it runs installed the way an iPhone tells it; that an iPhone keeps to the
// scope as read here is not something a test can show.
test.use({ serverName: 'apps' })

const asApp = (page: Page) => page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))

/** Where the manifest starts the app of a connection. */
const startOf = (id: string) => `/connect/${id}?app=1`

/** Does something as the administrator, in a browser of its own. */
async function aside<T>(browser: Browser, baseURL: string, run: (page: Page) => Promise<T>) {
  const context = await browser.newContext({ baseURL })
  try {
    return await run(await context.newPage())
  } finally {
    await context.close()
  }
}

async function make(page: Page, what: 'connections' | 'credentials', data: object) {
  const made = await page.context().request.post(`/api/v1/${what}`, { headers: await csrf(page), data })
  expect(made.ok(), await made.text()).toBe(true)
  return ((await made.json()) as { id: string }).id
}

const connection = (browser: Browser, baseURL: string, name: string) =>
  aside(browser, baseURL, async (page) => {
    await signIn(page)
    return make(page, 'connections', { name, host: 'machine.example.com' })
  })

const path = (page: Page) => new URL(page.url()).pathname

async function fillIn(page: Page) {
  await page.getByLabel('Username').fill(ADMIN.username)
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test('the page of a connection installs the connection', async ({ page, browser, baseURL }) => {
  const id = await connection(browser, baseURL!, 'Tagged')
  await signIn(page)
  const manifest = page.locator('link[rel="manifest"]')
  const icon = page.locator('link[rel="apple-touch-icon"]')
  const title = page.locator('meta[name="apple-mobile-web-app-title"]')
  // Without loading the page again, as from the library on a phone.
  await page.getByRole('link', { name: 'Tagged', exact: true }).first().click()
  await expect(page).toHaveURL(new RegExp(`/connect/${id}$`))
  await expect(manifest).toHaveAttribute('href', `/api/v1/connections/${id}/manifest`)
  await expect(manifest).toHaveAttribute('crossorigin', 'use-credentials')
  await expect(icon).toHaveAttribute('href', /\/api\/v1\/app-icons\/[a-z]+\/180\?initials=/)
  await expect(title).toHaveAttribute('content', 'Tagged')
  await expect(page).toHaveTitle('Tagged')
  for (const one of [manifest, icon, title, page.locator('meta[name="theme-color"]')]) await expect(one).toHaveCount(1)

  await page.getByRole('link', { name: 'Back to the library' }).click()
  await expect(manifest).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(icon).toHaveAttribute('href', '/icons/apple-touch-icon.png')
  await expect(title).toHaveAttribute('content', 'ViewPort')
  await expect(page).not.toHaveTitle('Tagged')
})

test('an app signs in inside its scope, and goes nowhere else from there', async ({ page, browser, baseURL }) => {
  const id = await connection(browser, baseURL!, 'Signed')
  await asApp(page)
  await page.goto(startOf(id))
  await expect(page).toHaveURL(new RegExp(`/connect/${id}/sign-in\\?next=`))
  await fillIn(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Signed' })).toBeVisible()
  // The mark is gone from the address, and the app is still known.
  expect(page.url()).toBe(new URL(`/connect/${id}`, baseURL).href)
  await expect(page.getByRole('link', { name: 'Open the library' })).toHaveAttribute('target', '_blank')

  // A failed single sign-on comes back to /sign-in, which is outside.
  await page.context().clearCookies()
  await page.goto('/sign-in?sso_error=denied&sso_flow=login')
  await expect(page.getByText('Single sign-on was cancelled.')).toBeVisible()
  expect(path(page)).toBe(`/connect/${id}/sign-in`)

  for (const next of ['https://example.com/', '//example.com/', '/settings', `/connect/${id}/../../settings`]) {
    await page.context().clearCookies()
    await page.goto(`/connect/${id}/sign-in?next=${encodeURIComponent(next)}`)
    await fillIn(page)
    await expect(page.getByRole('heading', { level: 1, name: 'Signed' }), next).toBeVisible()
    expect(page.url(), next).toBe(new URL(`/connect/${id}`, baseURL).href)
  }
})

test('in a tab, sign-in is where it was', async ({ page, browser, baseURL }) => {
  const id = await connection(browser, baseURL!, 'Tab')
  await page.goto(startOf(id))
  await expect(page).toHaveURL(new RegExp('^[^?]*//[^/]+/sign-in\\?next='))
  await fillIn(page)
  await expect(page).toHaveURL(new RegExp(`/connect/${id}$`))
  await expect(page.getByRole('link', { name: 'Back to the library' })).toBeVisible()
})

test('an app that was saved with the install address goes on to the connection', async ({ page, browser, baseURL }) => {
  const id = await connection(browser, baseURL!, 'Saved')
  await asApp(page)
  // Only an iPhone or iPad is taken to have saved this address.
  await page.addInitScript((value) => Object.defineProperty(navigator, 'userAgent', { value }), devices['iPhone 14'].userAgent)
  await page.goto(`/connect/${id}/install`)
  await fillIn(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Saved' })).toBeVisible()
  expect(path(page)).toBe(`/connect/${id}`)
})

test('a connection that is gone says what to do', async ({ page }) => {
  await signIn(page)
  await page.goto('/connect/con_gone')
  await expect(page.getByRole('heading', { name: 'This connection is not there' })).toBeVisible()
  await expect(page.getByText('Ask an administrator.')).toBeVisible()
  await expect(page.getByText('remove this app')).toHaveCount(0)

  const app = await page.context().newPage()
  await asApp(app)
  await app.goto(startOf('con_gone'))
  await expect(app.getByText('remove this app from your device')).toBeVisible()
  await expect(app.getByRole('link', { name: 'Open the library' })).toBeVisible()
  await app.close()
})

test('an app keeps a session within its scope', async ({ page, context, browser, baseURL }) => {
  test.skip(!container, 'needs a desktop; run make test-rdp')
  test.setTimeout(90_000)
  const id = await aside(browser, baseURL!, async (admin) => {
    await prepare(admin)
    const credential_id = await make(admin, 'credentials', { name: 'Shadow', kind: 'password', username: 'tester', password: 'Test-1234' })
    return make(admin, 'connections', { name: 'App machine', host: '127.0.0.1', port: 13390, credential_id, options: { display_mode: 'fixed', width: 1280, height: 800 } })
  })
  const app = `/connect/${id}`
  const inSession = new RegExp(`${app}/session/[^/]+$`)
  const paths: string[] = []
  page.on('framenavigated', (f) => f === page.mainFrame() && paths.push(new URL(f.url()).pathname))
  const shows = () => expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  const press = async (name: string) => {
    // The toolbar hides at its edge; the focus brings it back.
    await tool(page, name).focus()
    await tool(page, name).press('Enter')
  }

  await asApp(page)
  await page.goto(startOf(id))
  await fillIn(page)
  await page.getByRole('alertdialog').getByRole('button', { name: /Trust/ }).click()
  await expect(page).toHaveURL(inSession)
  await shows()
  const session = path(page)

  await reload(page)
  await shows()
  expect(path(page)).toBe(session)

  // Started again, the app goes straight back to the one session.
  await goto(page, startOf(id))
  await expect(page).toHaveURL(new RegExp(`${session}$`))
  await shows()

  // The same address without the mark, as a link opens it in the library's app,
  // asks instead of taking the session over.
  const linked = await context.newPage()
  await asApp(linked)
  // Not as an iPhone: there an app that starts here was saved with this address.
  await linked.addInitScript((value) => Object.defineProperty(navigator, 'userAgent', { value }), devices['Pixel 7'].userAgent)
  await linked.goto(app)
  await expect(linked.getByRole('button', { name: 'Open another one' })).toBeVisible()
  await expect(linked.getByRole('link', { name: 'Back to the library' })).toBeVisible()
  expect(path(linked)).toBe(app)
  await linked.close()

  // The library opens beside the app.
  const [library] = await Promise.all([context.waitForEvent('page'), press('Library')])
  // WebKit gives a new window its address a moment after it opens.
  await expect(library).toHaveURL(new URL('/', baseURL!).href)
  expect(path(library)).toBe('/')
  await library.close()
  expect(path(page)).toBe(session)

  // A tab has the same session at its usual address.
  await aside(browser, baseURL!, async (tab) => {
    await tab.context().addCookies(await context.cookies())
    await tab.goto(session.slice(app.length))
    await expect(tab.getByRole('toolbar', { name: 'Session' })).toBeAttached()
    expect(path(tab)).toBe(session.slice(app.length))
  })
  await page.getByRole('button', { name: 'Show it here' }).click()
  await shows()

  await press('Disconnect')
  const again = page.getByRole('button', { name: 'Connect', exact: true })
  // Not connected again at once, although the password is saved.
  await expect(again).toBeVisible()
  expect(path(page)).toBe(app)
  await picture(page, `app-closed-${test.info().project.name}`)
  await again.click()
  await expect(page).toHaveURL(inSession)
  expect(path(page)).not.toBe(session)
  await shows()
  await press('Disconnect')
  await expect(again).toBeVisible()

  expect(paths.filter((p) => p !== app && !p.startsWith(`${app}/`))).toEqual([])
})
