import { csrf, expect, goodPage, picture, signIn, test } from './fixtures'

// The library is an app of its own: a browser installs it from the manifest, and
// an iPhone's Home Screen takes the apple-touch-icon.
test('the library can be installed', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1)
  const touch = page.locator('link[rel="apple-touch-icon"]')
  await expect(touch).toHaveCount(1)
  const touchPath = (await touch.getAttribute('href'))!

  // Chromium's own reading of the manifest: what it fails to parse or fetch is an error here.
  const cdp = await page.context().newCDPSession(page)
  const { url, errors, parsed } = await cdp.send('Page.getAppManifest')
  expect(url).toMatch(/\/manifest\.webmanifest$/)
  expect(errors, 'manifest errors').toEqual([])
  expect(parsed?.scope).toBe(new URL('/', page.url()).href)
  expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, 'installability').toEqual([])

  const request = page.context().request
  const response = await request.get('/manifest.webmanifest')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/^application\/manifest\+json/)
  const manifest = (await response.json()) as { id: string; name: string; scope: string; start_url: string; display: string; icons: { src: string; sizes: string; type: string }[] }
  expect(manifest).toMatchObject({ id: '/', name: 'ViewPort', scope: '/', start_url: '/', display: 'standalone' })
  const icons = [...manifest.icons, { src: touchPath, sizes: '180x180', type: 'image/png' }]
  expect(icons.length).toBe(3)
  for (const icon of icons) {
    const served = await request.get(icon.src)
    expect(served.status(), icon.src).toBe(200)
    expect(served.headers()['content-type'], icon.src).toBe(icon.type)
    const png = await served.body()
    expect(png.subarray(1, 4).toString('latin1'), icon.src).toBe('PNG')
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.src).toBe(icon.sizes)
    // An iPhone shows transparent pixels as black. Colour type 2 has none.
    if (icon.src === touchPath) expect(png[25], icon.src).toBe(2)
  }

  // There is no service worker to install, so the app reloads from the network.
  expect((await request.get('/sw.js')).status()).toBe(404)
})

// A connection's app has a manifest of its own, with the scope of the connection.
test('the app of a connection can be installed', async ({ page }) => {
  await signIn(page)
  const made = await page.context().request.post('/api/v1/connections', { headers: await csrf(page), data: { name: 'Installable', host: 'machine.example.com' } })
  expect(made.ok(), await made.text()).toBe(true)
  const { id } = (await made.json()) as { id: string }
  await page.goto(`/connect/${id}`)
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', `/api/v1/connections/${id}/manifest`)

  const cdp = await page.context().newCDPSession(page)
  const { url, errors, parsed } = await cdp.send('Page.getAppManifest')
  expect(url).toMatch(new RegExp(`/api/v1/connections/${id}/manifest$`))
  expect(errors, 'manifest errors').toEqual([])
  expect(parsed?.scope).toBe(new URL(`/connect/${id}`, page.url()).href)
  expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, 'installability').toEqual([])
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
