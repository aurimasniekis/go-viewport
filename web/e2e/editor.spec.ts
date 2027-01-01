import type { Locator, Page } from '@playwright/test'
import { csrf, expect, goodPage, picture, signIn, test } from './fixtures'

test.use({ serverName: 'editor' })

const colleague = { username: 'colleague', password: 'e2e-colleague-password' }

async function create(page: Page, name: string) {
  const res = await page.context().request.post('/api/v1/connections?shared=true', { headers: await csrf(page), data: { name, host: 'pc.example.com' } })
  expect(res.status()).toBe(201)
  return ((await res.json()) as { id: string }).id
}

const stored = async (page: Page, id: string) => (await (await page.context().request.get(`/api/v1/connections/${id}`)).json()) as { name: string; host: string; description?: string }

/** A change that somebody makes elsewhere. */
async function change(page: Page, id: string, patch: object) {
  const url = `/api/v1/connections/${id}`
  const res = await page.context().request.get(url)
  const { name, host, port, options } = (await res.json()) as { name: string; host: string; port: number; options: object }
  const data = { name, host, port, options, ...patch }
  const put = await page.context().request.put(url, { headers: { ...(await csrf(page)), 'If-Match': res.headers().etag! }, data })
  expect(put.status()).toBe(200)
}

/** Nothing lies over the middle of it, as a tab bar would: a finger or a click gets there. */
const uncovered = (what: Locator) =>
  expect
    .poll(() =>
      what.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
    )
    .toBe(true)

/** The answers to the saves of this page. */
function saves(page: Page) {
  const statuses: number[] = []
  page.on('response', (r) => r.request().method() === 'PUT' && /\/connections\/con_[^/]+$/.test(r.url()) && statuses.push(r.status()))
  return statuses
}

test('one person saves again at once, also when reading the connection again fails', async ({ page }) => {
  await signIn(page)
  const id = await create(page, 'again')
  const statuses = saves(page)
  await page.goto(`/connections/${id}`)
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue('again')
  await page.route(`**/api/v1/connections/${id}`, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 404 }) : route.continue()))
  for (const [i, next] of ['first', 'second', 'third'].entries()) {
    await name.fill(next)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => statuses.length).toBe(i + 1)
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  }
  expect(statuses).toEqual([200, 200, 200])
  await page.unroute(`**/api/v1/connections/${id}`)
  expect((await stored(page, id)).name).toBe('third')
})

test('two people change the same connection', async ({ page, browser, baseURL }, info) => {
  await signIn(page)
  const res = await page.context().request.post('/api/v1/users', { headers: await csrf(page), data: { ...colleague, roles: ['editor'] } })
  expect(res.status()).toBe(201)
  const id = await create(page, 'shared')
  const context = await browser.newContext({ baseURL })
  const other = await context.newPage()
  await signIn(other, colleague)
  const field = (p: Page, label: string) => p.getByRole('textbox', { name: label })
  const save = (p: Page) => p.getByRole('button', { name: 'Save', exact: true })
  const changed = (p: Page) => p.getByRole('alert').filter({ hasText: 'was changed while you were editing' })
  const saved = async (p: Page) => {
    const answer = p.waitForResponse((r) => r.request().method() === 'PUT')
    await save(p).click()
    return (await answer).status()
  }
  // The first page is not told of changes, and learns of them from the refusal.
  await page.route('**/api/v1/changes*', (route) => route.fulfill({ status: 404 }))
  await page.goto(`/connections/${id}`)
  await other.goto(`/connections/${id}`)
  await field(page, 'Description').fill('typed by the first')
  await field(other, 'Machine').fill('other.example.com')
  expect(await saved(other)).toBe(200)

  expect(await saved(page)).toBe(412)
  await expect(changed(page)).toBeVisible()
  await expect(save(page)).toBeDisabled()
  await expect(save(page)).toHaveAccessibleDescription(/Choose one of them to save again/)
  await expect(changed(page)).not.toContainText('Changed both here')
  await expect(field(page, 'Description')).toHaveValue('typed by the first')
  expect((await stored(page, id)).description ?? '').toBe('')
  await picture(page, `${info.project.name}-editor-changed`)
  await goodPage(page)
  await changed(page).getByRole('button', { name: 'Keep my changes' }).click()
  await expect(save(page)).toBeFocused()
  await expect(field(page, 'Machine')).toHaveValue('other.example.com')
  await expect(field(page, 'Description')).toHaveValue('typed by the first')
  expect(await saved(page)).toBe(200)
  expect(await stored(page, id)).toMatchObject({ host: 'other.example.com', description: 'typed by the first' })

  // The second page is told. Nothing was typed there, so it simply shows what is stored now.
  await expect(field(other, 'Description')).toHaveValue('typed by the first')
  await expect(changed(other)).toHaveCount(0)

  // Typed there, and changed here: asked before a save, and may drop it.
  await field(other, 'Name').fill('named by the other')
  await field(page, 'Name').fill('named by the first')
  expect(await saved(page)).toBe(200)
  await expect(changed(other)).toBeVisible()
  await expect(field(other, 'Name')).toHaveValue('named by the other')
  await expect(changed(other)).toContainText('Changed both here and in the new version: Name.')
  await changed(other).getByRole('button', { name: 'Use the new version' }).click()
  await expect(field(other, 'Name')).toHaveValue('named by the first')
  await expect(changed(other)).toHaveCount(0)
  await expect(other.getByRole('form', { name: 'Connection' })).toBeFocused()
  expect((await stored(other, id)).name).toBe('named by the first')
  await context.close()
})

test('Cancel and Save are never under anything, also with the notice', async ({ page }, info) => {
  await signIn(page)
  const id = await create(page, 'bar')
  await page.goto(`/connections/${id}`)
  const save = page.getByRole('button', { name: 'Save', exact: true })
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  await page.getByRole('textbox', { name: 'Name' }).fill('mine')
  // At the top of a long form, where the bar sticks to the window.
  await page.evaluate(() => window.scrollTo(0, 0))
  await uncovered(save)
  await uncovered(cancel)
  await change(page, id, { name: 'theirs' })
  const notice = page.getByRole('alert').filter({ hasText: 'was changed while you were editing' })
  await expect(notice).toBeVisible()
  await uncovered(notice.getByRole('button', { name: 'Keep my changes' }))
  await uncovered(notice.getByRole('button', { name: 'Use the new version' }))
  await uncovered(cancel)
  await picture(page, `${info.project.name}-editor-changed-top`)
  await goodPage(page)
  await notice.getByRole('button', { name: 'Keep my changes' }).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await uncovered(save)
  await save.click()
  await expect.poll(async () => (await stored(page, id)).name).toBe('mine')
})

test('a refused save says how the reading of the new version goes', async ({ page }) => {
  await signIn(page)
  const id = await create(page, 'slow')
  await page.route('**/api/v1/changes*', (route) => route.fulfill({ status: 404 }))
  await page.goto(`/connections/${id}`)
  await page.getByRole('textbox', { name: 'Name' }).fill('mine')
  await change(page, id, { host: 'theirs.example.com' })
  let fail = () => {}
  const held = new Promise<void>((resolve) => (fail = resolve))
  await page.route(`**/api/v1/connections/${id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    await held
    await route.fulfill({ status: 404 })
  })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const refused = page.getByRole('alert').filter({ hasText: 'nothing was saved' })
  await expect(refused).toContainText('The new version is being loaded.')
  fail()
  await expect(refused).toContainText('could not be loaded')
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('mine')
  await page.unroute(`**/api/v1/connections/${id}`)
  await refused.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('button', { name: 'Keep my changes' })).toBeVisible()
  await expect(refused).toHaveCount(0)
})

test('a refused save without a network waits for it', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit logs every request that the missing network cuts off')
  await signIn(page)
  const id = await create(page, 'offline')
  await page.route('**/api/v1/changes*', (route) => route.fulfill({ status: 404 }))
  await page.goto(`/connections/${id}`)
  await page.getByRole('textbox', { name: 'Name' }).fill('mine')
  await change(page, id, { host: 'theirs.example.com' })
  // The network goes away with the refusal.
  await page.route(`**/api/v1/connections/${id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    const response = await route.fetch()
    await context.setOffline(true)
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const refused = page.getByRole('alert').filter({ hasText: 'nothing was saved' })
  await expect(refused).toContainText('loaded when the network is back')
  await expect(refused.getByRole('button')).toHaveCount(0)
  await context.setOffline(false)
  await expect(page.getByRole('button', { name: 'Keep my changes' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('mine')
})

// With a keyboard the browser scrolls to the field, and the bar must not cover it.
test('Tab goes through the form without a field behind the bar', async ({ page }, info) => {
  test.skip(info.project.name === 'desktop', 'phone size')
  await signIn(page)
  const id = await create(page, 'tab')
  await page.goto(`/connections/${id}`)
  const form = page.getByRole('form', { name: 'Connection' })
  const save = page.getByRole('button', { name: 'Save', exact: true })
  const through = async () => {
    await page.evaluate(() => window.scrollTo(0, 0))
    await form.getByRole('textbox', { name: 'Name' }).focus()
    let fields = 0
    // Safari leaves buttons and switches out of the order of Tab unless Option is held.
    const tab = info.project.name === 'iphone' ? 'Alt+Tab' : 'Tab'
    for (; fields < 40; fields++) {
      await page.keyboard.press(tab)
      const at = await page.evaluate(() => {
        const el = document.activeElement!
        const bar = document.querySelector('form button[type=submit]')!.parentElement!.parentElement!
        const { bottom, top, height } = el.getBoundingClientRect()
        // Only what comes before the bar in the form can be behind it.
        const before = el.closest('form') && !bar.contains(el)
        return before ? { what: el.outerHTML.slice(0, 80), hidden: Math.round(bottom - bar.getBoundingClientRect().top), top, height } : null
      })
      if (!at) break
      expect(at.hidden, at.what).toBeLessThanOrEqual(1)
    }
    expect(fields).toBeGreaterThan(5)
  }
  await through()
  // The bar is higher with the notice.
  await form.getByRole('textbox', { name: 'Name' }).fill('mine')
  await change(page, id, { name: 'theirs' })
  await expect(page.getByRole('alert').filter({ hasText: 'was changed while you were editing' })).toBeVisible()
  await through()
  await expect(save).toBeDisabled()
  // Other pages keep their own.
  await page.getByRole('button', { name: 'Keep my changes' }).click()
  await save.click()
  await expect.poll(async () => (await stored(page, id)).name).toBe('mine')
  await page.getByRole('navigation').getByRole('link', { name: 'Library' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.style.scrollPaddingBottom)).toBe('')
})

test('an error about what was replaced goes away', async ({ page }) => {
  await signIn(page)
  const id = await create(page, 'stale')
  await page.goto(`/connections/${id}`)
  const machine = page.getByRole('textbox', { name: 'Machine', exact: true })
  await machine.fill('not a name')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(machine).toHaveAttribute('aria-invalid', 'true')
  await change(page, id, { host: 'theirs.example.com' })
  await page.getByRole('button', { name: 'Use the new version' }).click()
  await expect(machine).toHaveValue('theirs.example.com')
  await expect(machine).not.toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('form', { name: 'Connection' }).getByRole('alert')).toHaveCount(0)
})

// The menu of the page changes the connection too.
test('a change from the menu keeps what was typed', async ({ page }) => {
  await signIn(page)
  const id = await create(page, 'menu')
  await page.goto(`/connections/${id}`)
  await page.getByRole('textbox', { name: 'Description' }).fill('not saved yet')
  await page.getByRole('button', { name: 'Actions for menu' }).click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await page.getByRole('button', { name: 'Keep my changes' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await stored(page, id)).description).toBe('not saved yet')
  expect(await stored(page, id)).toMatchObject({ archived: true })
})

/** Deletes through the menu of the page, up to the question. */
async function askToDelete(page: Page, name: string) {
  await page.getByRole('button', { name: `Actions for ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  return page.getByRole('alertdialog', { name: `Delete ${name}?` })
}

test('deleting a connection on its page leads to the library', async ({ page }) => {
  await signIn(page)
  const name = page.getByRole('textbox', { name: 'Name' })
  for (const [what, typed, slash] of [['delete-clean', '', false], ['delete-typed', 'not saved', false], ['delete-slash', '', true]] as const) {
    const id = await create(page, what)
    if (slash) {
      // The address may end in a slash; the page is left all the same.
      await page.goto(`/connections/${id}/`)
    } else {
      // Through the application, so that Back has somewhere to go without loading.
      await page.getByRole('button', { name: `Actions for ${what}` }).first().click()
      await page.getByRole('menuitem', { name: 'Edit' }).click()
    }
    await expect(name).toHaveValue(what)
    if (typed) await name.fill(typed)

    await (await askToDelete(page, what)).getByRole('button', { name: 'Cancel' }).click()
    await expect(page).toHaveURL(new RegExp(`/connections/${id}/?$`))
    await expect(name).toHaveValue(typed || what)

    const dialog = await askToDelete(page, what)
    const asked: string[] = []
    page.on('request', (r) => r.method() === 'GET' && r.url().includes(id) && asked.push(r.url()))
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
    await expect(page.getByText(`${what} was deleted.`).first()).toBeVisible()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(page.getByRole('link', { name: what })).toHaveCount(0)
    expect(asked).toEqual([])
    // The entry of the page was replaced: Back goes to the one before it.
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
    await expect(page.getByRole('link', { name: what })).toHaveCount(0)
  }
})

test('a delete that fails keeps the page, and one that is left behind moves nobody', async ({ page }) => {
  await signIn(page)
  const id = await create(page, 'delete-slow')
  const url = `**/api/v1/connections/${id}`
  await page.goto(`/connections/${id}`)
  const name = page.getByRole('textbox', { name: 'Name' })
  await page.route(url, (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 409, json: { title: 'Conflict', status: 409, detail: 'it is in use' } }) : route.continue()))
  await name.fill('kept')
  await (await askToDelete(page, 'delete-slow')).getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('it is in use').first()).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/connections/${id}$`))
  await expect(name).toHaveValue('kept')

  await page.unroute(url)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route(url, async (route) => {
    if (route.request().method() === 'DELETE') await held
    await route.continue()
  })
  await name.fill('delete-slow')
  await (await askToDelete(page, 'delete-slow')).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('link', { name: 'All sessions of it' }).click()
  await expect(page).toHaveURL(/\/history/)
  release()
  await expect(page.getByText('delete-slow was deleted.').first()).toBeVisible()
  await expect(page).toHaveURL(/\/history/)
})
