import type { Page } from '@playwright/test'
import { expect, goodPage, picture, signIn, test } from './fixtures'

test.use({ serverName: 'addresses' })

const box = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** The addresses of the editor, from the top. */
async function listed(page: Page, ...hosts: string[]) {
  await expect(box(page, 'Machine')).toHaveValue(hosts[0]!)
  for (const [i, h] of hosts.entries()) if (i) await expect(box(page, `Address ${i + 1}`)).toHaveValue(h)
  await expect(box(page, `Address ${hosts.length + 1}`)).toHaveCount(0)
}

test('several addresses of one connection', async ({ page }, info) => {
  await signIn(page)
  await page.goto('/connections/new')
  await box(page, 'Name').fill(`Laptop ${info.project.name}`)
  await box(page, 'Machine').fill('dock.invalid')
  await button(page, 'Add an address').click()
  await expect(box(page, 'Address 2')).toBeFocused()
  await box(page, 'Address 2').fill('wifi.invalid')
  await button(page, 'Add an address').click()
  await box(page, 'Address 3').fill('not a name')

  // The server says what is wrong, at the address it is about.
  await button(page, 'Create').click()
  await expect(box(page, 'Address 3')).toHaveAccessibleDescription(/must be a name or an address/)
  await expect(box(page, 'Address 2')).not.toHaveAttribute('aria-invalid', 'true')
  await box(page, 'Address 3').fill('dock.invalid')
  await button(page, 'Create').click()
  await expect(box(page, 'Address 3')).toHaveAccessibleDescription('dock.invalid is there twice')
  await goodPage(page)
  await box(page, 'Address 3').scrollIntoViewIfNeeded()
  await picture(page, `${info.project.name}-addresses-error`)
  await box(page, 'Address 3').fill('vpn.invalid')
  await button(page, 'Create').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
  await button(page, `Actions for Laptop ${info.project.name}`).first().click()
  await page.getByRole('menuitem', { name: 'Edit' }).click()
  await expect(page).toHaveURL(/\/connections\/con_/)
  await page.reload()
  await listed(page, 'dock.invalid', 'wifi.invalid', 'vpn.invalid')

  // With the keyboard: focus goes along with the address.
  await button(page, 'Move address 3 up').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Move address 2 up')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(box(page, 'Machine')).toBeFocused()
  await listed(page, 'vpn.invalid', 'dock.invalid', 'wifi.invalid')
  await button(page, 'Save').click()
  await expect(page.getByText(/was saved/)).toBeVisible()
  await page.reload()
  await listed(page, 'vpn.invalid', 'dock.invalid', 'wifi.invalid')

  await button(page, 'Move address 2 down').click()
  await button(page, 'Remove address 2').click()
  await listed(page, 'vpn.invalid', 'dock.invalid')
  await goodPage(page)
  await box(page, 'Address 2').scrollIntoViewIfNeeded()
  await picture(page, `${info.project.name}-addresses-editor`)
  await button(page, 'Save').click()
  await expect(page.getByText(/was saved/).first()).toBeVisible()
  await page.reload()
  await listed(page, 'vpn.invalid', 'dock.invalid')

  // The library shows the first, and finds the connection by any of them.
  await page.goto('/')
  await page.getByRole('searchbox', { name: 'Search connections' }).fill('dock.inv')
  await expect(page.getByRole('heading', { level: 2, name: '1 found' })).toBeVisible()
  await expect(page.getByText('vpn.invalid +1')).toBeVisible()
  await picture(page, `${info.project.name}-addresses-library`)

  // No address answers.
  await page.getByRole('link', { name: `Laptop ${info.project.name}` }).first().click()
  await box(page, 'User name').fill('ona')
  await page.getByLabel('Password', { exact: true }).fill('x')
  await button(page, 'Connect').click()
  await expect(page.getByRole('alertdialog', { name: 'No address of the machine could be used' })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(/None of the 2 addresses/)).toBeVisible()
  await picture(page, `${info.project.name}-addresses-none`)
  await button(page, 'Back to the library').click()
})

test('a tap right after a search is not lost', async ({ page }, info) => {
  const name = `Tap ${info.project.name}`
  await signIn(page)
  await page.goto('/connections/new')
  await box(page, 'Name').fill(name)
  await box(page, 'Machine').fill('tap.invalid')
  await button(page, 'Create').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()

  // A slow network: the code of the next page has not arrived yet.
  let arrive = () => {}
  const arrived = new Promise<void>((done) => (arrive = done))
  await page.route('**/assets/connect._id-*.js', async (route) => {
    await arrived
    await route.continue()
  })

  // The test moves the clock, so that the tap surely comes before the search
  // is written into the address.
  await page.clock.install()
  await page.goto('/')
  const link = page.getByRole('link', { name })
  await expect(link).toBeVisible()
  await page.clock.pauseAt(Date.now() + 60_000)
  await page.getByRole('searchbox', { name: 'Search connections' }).fill('tap.inv')
  await link.click()
  await expect(page).toHaveURL(/\/connect\//)
  await page.clock.runFor(1_000)
  arrive()
  await page.clock.resume()
  await expect(box(page, 'User name')).toBeVisible()
  await expect(page).toHaveURL(/\/connect\//)
})
