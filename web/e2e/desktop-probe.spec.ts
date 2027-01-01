import { expect, test, type Page } from '@playwright/test'
import { csrf, signIn } from './fixtures'
import { startServer } from './server'

// Temporary: what cuts off the fetches that follow a change.
test('probe', async ({ browser }) => {
  test.setTimeout(600_000)
  const server = await startServer('probe')
  const context = await browser.newContext({ baseURL: server.url })
  const page = await context.newPage()
  let t0 = Date.now()
  let seen: string[] = []
  const note = (what: string) => seen.push(`${Date.now() - t0}:${what}`)
  const watched = (url: string) => /api\/v1\/(connections|favorites)(\?|$)/.test(url) || new URL(url).pathname === '/'
  const short = (url: string) => new URL(url).pathname.replace('/api/v1/', '')
  page.on('request', (r) => r.method() === 'GET' && watched(r.url()) && note(`send ${short(r.url())}`))
  page.on('requestfinished', (r) => r.method() === 'GET' && watched(r.url()) && note(`done ${short(r.url())}`))
  page.on('requestfailed', (r) => watched(r.url()) && note(`failed ${short(r.url())} ${r.failure()?.errorText}`))
  page.on('pageerror', (e) => note(`ERROR ${e.message.replace(/^.*api.v1./, '')}`))
  await signIn(page)
  let n = 0
  const change = async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
    await page.waitForTimeout(700)
    const headers = await csrf(page)
    seen = []
    t0 = Date.now()
    const made = await context.request.post('/api/v1/connections', { headers, data: { name: `probe ${n++}`, host: 'example.com', port: 3389 } })
    expect(made.ok(), await made.text()).toBe(true)
    note('made')
  }
  const leave = async (how: string) => {
    note(how)
    if (how === 'load') await page.goto('/')
    else await page.getByRole('link', { name: 'New connection' }).first().click()
    note('left')
    await page.waitForTimeout(800)
  }
  const cut = () => seen.some((s) => s.includes('access control'))

  // 1. When does the page fetch again after a change?
  for (let i = 0; i < 5; i++) {
    await change()
    await page.waitForTimeout(1500)
    console.log(`PROBE alone: ${seen.join(' | ')}`)
  }
  for (const how of ['load', 'click']) {
    // 2. Leave around that moment, in steps of 1 ms.
    let hits = 0
    let runs = 0
    for (let round = 0; round < 3; round++)
      for (let wait = 85; wait <= 135; wait++) {
        await change()
        await page.waitForTimeout(wait)
        await leave(how)
        runs++
        if (cut() && hits++ < 3) console.log(`PROBE ${how} at ${wait}ms: ${seen.join(' | ')}`)
      }
    console.log(`PROBE timed ${how}: cut off in ${hits} of ${runs} runs`)
    // 3. The server is slow to answer the fetches, so that they are still running.
    await change()
    const slow = /api\/v1\/(connections|favorites)$/
    await page.route(slow, async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue().catch(() => {})
    })
    await page.waitForTimeout(500)
    await leave(how)
    await page.waitForTimeout(1500)
    console.log(`PROBE running ${how}: ${seen.join(' | ')}`)
    await page.unroute(slow)
    // 4. The new page is slow to arrive, and the old one fetches meanwhile.
    await change()
    const root = (url: URL) => url.pathname === '/'
    await page.route(root, async (route) => {
      await new Promise((r) => setTimeout(r, 600))
      await route.continue()
    })
    await page.waitForTimeout(20)
    await leave(how)
    console.log(`PROBE slow page ${how}: ${seen.join(' | ')}`)
    await page.unroute(root)
  }
  await context.close()
  await server.stop()
})
