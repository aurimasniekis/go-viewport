import { expect, picture, signIn, test } from './fixtures'

test.use({ serverName: 'library' })

test('folders, favorites, search and import', async ({ page }) => {
  await signIn(page)
  const more = async (what: string) => {
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: what }).click()
  }
  await more('New folder')
  const folder = page.getByRole('dialog', { name: 'New folder' })
  await folder.getByRole('textbox', { name: 'Name' }).fill('Office')
  await folder.getByRole('button', { name: 'Create' }).click()
  await expect(folder).toHaveCount(0)

  await more('Import')
  const dialog = page.getByRole('dialog', { name: 'Import connections' })
  const rdp = (host: string, rest = '') => Buffer.from(`full address:s:${host}\r\nusername:s:ona\r\n${rest}`)
  await dialog.locator('input[type=file]').setInputFiles([
    { name: 'Accounting.rdp', mimeType: 'application/x-rdp', buffer: rdp('accounting.example.com', 'enablecredsspsupport:i:0\r\npassword 51:b:0102\r\nredirectprinters:i:1\r\n') },
    { name: 'Reception.rdp', mimeType: 'application/x-rdp', buffer: rdp('reception.example.com:3390') },
  ])
  await expect(dialog.getByText('accounting.example.com')).toBeVisible()
  await picture(page, 'library-import')
  await dialog.getByRole('button', { name: /^Import 2/ }).click()
  await expect(dialog).toHaveCount(0)

  const all = page.getByRole('region', { name: 'Connections' })
  await expect(all.getByRole('link', { name: 'Accounting' })).toBeVisible()
  for (const n of ['Accounting', 'Reception']) await all.getByRole('button', { name: `Add ${n} to the favorites` }).click()
  const favorites = page.getByRole('region', { name: 'Favorites' })
  await expect(favorites.getByRole('link')).toHaveText([/Accounting/, /Reception/])
  await favorites.getByRole('button', { name: 'Change the order' }).click()
  await favorites.getByRole('button', { name: 'Move Reception forward' }).click()
  await favorites.getByRole('button', { name: 'Done' }).click()
  await page.reload()
  await expect(favorites.getByRole('link')).toHaveText([/Reception/, /Accounting/])

  await page.getByRole('searchbox', { name: 'Search connections' }).fill('account')
  await expect(page.getByRole('link', { name: 'Reception' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Accounting' }).first()).toBeVisible()
})

// An app on an iPhone, as far as a browser can be told that it is one. The share
// sheet is a stand-in.
test('an export in an app is loaded in the page and shared', async ({ page }) => {
  // Set before the app runs: the page reads whether it is an app once, when it is drawn.
  await page.addInitScript(() => {
    const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
    const share = async ({ files }: { files: File[] }) => void (document.body.dataset.shared = `${files[0]!.name} ${(await files[0]!.text()).slice(0, 30)}`)
    for (const [name, value] of Object.entries({ standalone: true, userAgent, canShare: () => true, share })) Object.defineProperty(navigator, name, { value, configurable: true })
  })
  await signIn(page)
  const more = page.getByRole('button', { name: 'More', exact: true })
  await more.click()
  await page.getByRole('menuitem', { name: 'Export as JSON' }).click()
  const save = page.getByRole('dialog', { name: 'Save a file' })
  await save.getByRole('button', { name: 'Share' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-shared', /^viewport-connections\.json \{/)
  await save.getByRole('button', { name: 'Close' }).click()
  await expect(more).toBeFocused()
})

test('deleting a folder leads to the one above it', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  const dialog = page.getByRole('dialog', { name: 'New folder' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Short-lived')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await page.getByRole('button', { name: /^Short-lived/ }).click()
  await expect(page).toHaveURL(/folder=/)
  await page.getByRole('button', { name: 'Edit the folder' }).click()
  await page.getByRole('dialog', { name: 'Folder Short-lived' }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('button', { name: /^Short-lived/ })).toHaveCount(0)
})

test('a machine the rules do not allow is refused with a reason', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Quick connect' }).click()
  const dialog = page.getByRole('dialog', { name: 'Quick connect' })
  await dialog.getByRole('textbox', { name: 'Machine' }).fill('169.254.169.254')
  await dialog.getByRole('button', { name: 'Connect' }).click()
  await page.getByRole('textbox', { name: 'User name' }).fill('ona')
  await page.getByLabel('Password', { exact: true }).fill('x')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText(/cannot be connected to/)).toBeVisible()
  await picture(page, 'library-refused')
})
