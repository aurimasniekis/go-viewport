import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type Page } from '@playwright/test'
import { ADMIN, masked, startServer as startOwnServer, type Server } from './server'

export { ADMIN, expect }

/** The servers a test starts for itself, by name: one started again keeps its log file. Their logs go in the report when it fails. */
const ownServers = new Map<string, Server>()

/** startServer runs the real server of server.ts, and keeps it for the report of the test. */
export async function startServer(name: string, options?: Parameters<typeof startOwnServer>[1]): Promise<Server> {
  const s = await startOwnServer(name, options)
  ownServers.set(name, s)
  return s
}

/** A blob of the page's own server that WebKit refuses, when leaving the page cuts off the picture it was decoding. */
const cutOff = /^ttps?:\/\/[^\s/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} due to access control checks\.$/
// Playwright splits WebKit's "Cannot load blob:http://…" at the first colon and drops two characters, so the "h" is gone.
const cutOffBy = (e: Error, origin?: string) => origin !== undefined && e.name === 'Cannot load blob' && cutOff.test(e.message) && `h${e.message}`.startsWith(`${origin}/`)
const leaving = new WeakMap<Page, string>()

/** Leaves the page on purpose, which may make WebKit report the pictures it cuts off; see noErrors. */
async function leave(page: Page, go: () => Promise<unknown>) {
  leaving.set(page, new URL(page.url()).origin)
  try {
    await go()
    // A round trip to the page: what it reported while it was cut off arrives before the answer.
    await page.evaluate(() => {})
  } finally {
    leaving.delete(page)
  }
}

/** page.reload() of a page that shows a session. */
export const reload = (page: Page) => leave(page, () => page.reload())

/** page.goto() from a page that shows a session. */
export const goto = (page: Page, url: string) => leave(page, () => page.goto(url))

/**
 * test gives every file a server of its own, and fails on any error in the
 * console. That includes what the Content-Security-Policy refuses.
 */
export const test = base.extend<{ noErrors: void; serverLog: void }, { server: Server; serverName: string }>({
  serverName: ['', { option: true, scope: 'worker' }],
  server: [
    async ({ serverName }, use, info) => {
      // An installation that runs already, such as one behind a proxy: "make test-proxy".
      const url = process.env.VIEWPORT_TEST_URL
      if (url) return use({ url, log: () => '', stop: async () => {} } as Server)
      const s = await startOwnServer(`${info.project.name}-${serverName || 'default'}-${info.workerIndex}`)
      await use(s)
      await s.stop()
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ server }, use) => use(server.url),
  // A test that fails leaves the log of its server in the report: a browser that
  // stalled and a server that did not answer look the same otherwise.
  serverLog: [
    async ({ server }, use, info) => {
      ownServers.clear()
      await use()
      for (const [i, s] of [server, ...ownServers.values()].entries()) {
        const body = masked(s.log())
        if (info.status !== info.expectedStatus && body) await info.attach(i ? `server-${i}.log` : 'server.log', { body, contentType: 'text/plain' })
      }
    },
    { auto: true },
  ],
  noErrors: [
    async ({ page, browserName }, use) => {
      const errors: string[] = []
      pictures = 0
      page.on('pageerror', (e) => !(browserName === 'webkit' && cutOffBy(e, leaving.get(page))) && errors.push(e.message))
      // The browser itself logs refused requests, such as a wrong password.
      page.on('console', (m) => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && errors.push(m.text()))
      await use()
      // In WebKit every picture adds a style of Playwright's own, which the policy refuses.
      for (let i = 0; i < pictures && browserName === 'webkit'; i++) {
        const at = errors.findIndex((e) => e.startsWith('Refused to apply a stylesheet'))
        if (at >= 0) errors.splice(at, 1)
      }
      expect(errors, 'errors in the browser').toEqual([])
    },
    { auto: true },
  ],
})

export async function signIn(page: Page, who = ADMIN) {
  await page.goto('/sign-in')
  await page.getByLabel('Username').fill(who.username)
  await page.getByLabel('Password', { exact: true }).fill(who.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
}

/** What a request of the page's session needs besides its cookie. */
export async function csrf(page: Page) {
  const res = await page.context().request.get('/api/v1/auth/me')
  const me = (await res.json()) as { csrf_token: string }
  // Where the server answered, not where the page is: it may not have loaded anything yet.
  return { 'X-CSRF-Token': me.csrf_token, Origin: new URL(res.url()).origin }
}

/** goodPage checks accessibility that nothing scrolls sideways, and that the page ends where its content does. */
export async function goodPage(page: Page) {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  // Colours in the middle of a transition are not the page's colours.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)))
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect.soft(violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)} ${n.failureSummary}`).join('\n  ')}`), page.url()).toEqual([])
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect.soft(over, `sideways overflow of ${page.url()}`).toBeLessThanOrEqual(0)
  const below = await page.evaluate(() => {
    const shell = document.querySelector('[data-shell]')
    return shell ? document.documentElement.scrollHeight - (shell.getBoundingClientRect().bottom + window.scrollY) : 0
  })
  expect.soft(below, `empty space below ${page.url()}`).toBeLessThanOrEqual(2)
}

let pictures = 0
export const picture = (page: Page, name: string) => {
  pictures++
  return page.screenshot({ path: path.join('test-results', 'pictures', `${name}.png`) })
}
