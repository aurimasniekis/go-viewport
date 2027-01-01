import { expect, test } from '@playwright/test'
import { csrf, signIn } from './fixtures'
import { startServer } from './server'

// Temporary: provokes the cut-off on purpose, by leaving the library around the
// moment when the app fetches again after a change.
test('probe', async ({ browser }) => {
  test.setTimeout(600_000)
  const server = await startServer('probe')
  const context = await browser.newContext({ baseURL: server.url })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await signIn(page)
  let n = 0
  for (const how of ['load', 'click']) {
    const hits: string[] = []
    let runs = 0
    for (let wait = 60; wait <= 200; wait += 2) {
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
      await page.waitForTimeout(700)
      const headers = await csrf(page)
      const made = await context.request.post('/api/v1/connections', { headers, data: { name: `probe ${n++}`, host: 'example.com', port: 3389 } })
      expect(made.ok(), await made.text()).toBe(true)
      const before = errors.length
      await page.waitForTimeout(wait)
      if (how === 'load') await page.goto('/')
      else await page.getByRole('link', { name: 'New connection' }).first().click()
      await page.waitForTimeout(500)
      runs++
      const cut = errors.slice(before).filter((e) => e.includes('access control checks'))
      if (cut.length) hits.push(`${wait}ms:${cut.map((e) => e.replace(/^.*api.v1.(\w+).*$/, '$1')).join('+')}`)
    }
    console.log(`PROBE ${how}: cut off in ${hits.length} of ${runs} runs: ${hits.join(' ')}`)
  }
  console.log(`PROBE other errors: ${errors.filter((e) => !e.includes('access control checks')).length}`)
  await context.close()
  await server.stop()
})
