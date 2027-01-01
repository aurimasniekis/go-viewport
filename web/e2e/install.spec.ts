import { expect, test } from './fixtures'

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
