import type { Page } from '@playwright/test'
import { csrf, expect, goodPage, picture, signIn, test } from './fixtures'

test.use({ serverName: 'editor' })

const colleague = { username: 'colleague', password: 'e2e-colleague-password' }

async function create(page: Page, name: string) {
  const res = await page.context().request.post('/api/v1/connections?shared=true', { headers: await csrf(page), data: { name, host: 'pc.example.com' } })
  expect(res.status()).toBe(201)
  return ((await res.json()) as { id: string }).id
}

const stored = async (page: Page, id: string) => (await (await page.context().request.get(`/api/v1/connections/${id}`)).json()) as { name: string; host: string; description?: string }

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

test('two people change the same connection', async ({ page, browser, baseURL }) => {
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
  await expect(field(page, 'Description')).toHaveValue('typed by the first')
  expect((await stored(page, id)).description ?? '').toBe('')
  await picture(page, 'editor-changed')
  await goodPage(page)
  await changed(page).getByRole('button', { name: 'Keep my changes' }).click()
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
  await changed(other).getByRole('button', { name: 'Use the new version' }).click()
  await expect(field(other, 'Name')).toHaveValue('named by the first')
  await expect(changed(other)).toHaveCount(0)
  expect((await stored(other, id)).name).toBe('named by the first')
  await context.close()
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
