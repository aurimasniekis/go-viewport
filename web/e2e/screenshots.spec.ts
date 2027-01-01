import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, signIn, test } from './fixtures'
import { closeDesktop, connect, create, drawn, inside, PORT, tool } from './rdp'
import { DEMO_PASSWORD, startDemo, type Server } from './server'

// The pictures of the README and the documentation: "make screenshots". The
// interface has the data of the demo, and the desktop is the one of test/xrdp.
test.skip(!process.env.SCREENSHOTS, 'only with "make screenshots"')
test.describe.configure({ mode: 'serial', timeout: 90_000 })
test.use({ serverName: 'screenshots', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 })

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }

let demo: Server
test.beforeAll(async () => {
  demo = await startDemo()
})
test.afterAll(() => demo?.stop())

// Everything is shown in both themes: the site has two as well.
for (const theme of ['light', 'dark'])
  test.describe(theme, () => {
    const themed = (page: Page) => page.addInitScript(([key, mode]) => localStorage.setItem(key!, JSON.stringify({ mode })), ['ts-x-ui.theme', theme])
    const shot = async (page: Page, name: string) => {
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
      await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => (a.effect?.getTiming().iterations === Infinity ? undefined : a.finished))))
      await page.screenshot({ path: path.join('../docs/public/screenshots', `${name}-${theme}.png`) })
    }

    test('the interface', async ({ browser }) => {
      for (const phone of [false, true]) {
        const context = await browser.newContext({ baseURL: demo.url, reducedMotion: 'reduce', locale: 'en-GB', timezoneId: 'UTC', ...(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 }) })
        const page = await context.newPage()
        await themed(page)
        await signIn(page, { username: 'admin', password: DEMO_PASSWORD })
        await expect(page.getByRole('link', { name: 'Reception', exact: true }).first()).toBeVisible()
        await shot(page, phone ? 'phone-library' : 'library')
        if (!phone) {
          for (const [name, at] of [['editor', '/connections/new'], ['policy', '/settings/policy']] as const) {
            await page.goto(at)
            await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
            if (name === 'editor') {
              await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Design studio')
              await page.getByRole('textbox', { name: 'Machine', exact: true }).fill('studio.office.example')
              await page.getByRole('textbox', { name: 'Description' }).fill('The machine with the large screen.')
            }
            await shot(page, name)
          }
          await page.goto('/')
          await page.getByRole('link', { name: 'Build server', exact: true }).first().click()
          await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
          await shot(page, 'connect')
        }
        await context.close()
      }
    })

    test('a desktop', async ({ page }) => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await themed(page)
      if (theme === 'light') await create(page, PORT, 'Studio')
      else {
        await signIn(page)
        await connect(page, 'Studio')
      }
      await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
      await furnish()
      await page.waitForTimeout(2_500)
      await page.mouse.move(1240, 760)
      await shot(page, 'desktop')
      for (const [name, button] of [['files', 'Files'], ['clipboard', 'Clipboard'], ['statistics', 'Statistics']] as const) {
        await tool(page, button).click()
        if (name === 'files') inside(`cd ~/work/reports; printf 'copy\\nfile://%s\\nfile://%s' "$PWD/summary.csv" "$PWD/october.csv" | setsid xclip -i -selection clipboard -t x-special/gnome-copied-files >/dev/null 2>&1`)
        if (name === 'clipboard') inside(`printf 'Release on Thursday' | timeout 20 xclip -selection clipboard >/dev/null 2>&1 &`)
        await page.waitForTimeout(1_500)
        await shot(page, name)
        await tool(page, button).click()
      }
      await closeDesktop(page)
    })

    test('a desktop on a phone', async ({ browser, server }) => {
      const context = await browser.newContext({ baseURL: server.url, reducedMotion: 'reduce', ...PHONE })
      const page = await context.newPage()
      await themed(page)
      await signIn(page)
      await connect(page, 'Studio')
      await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
      await furnish(true)
      await tool(page, 'Show the keyboard').tap()
      await expect(page.getByRole('toolbar', { name: 'Keys' })).toBeVisible()
      await page.waitForTimeout(2_000)
      await shot(page, 'phone-desktop')
      await closeDesktop(page)
      await context.close()
    })
  })

/** Opens what a working desktop has: a terminal, the files and a text. On a phone only the terminal. */
function furnish(phone = false) {
  const files = `env GDK_DPI_SCALE=1.5 setsid pcmanfm . >/dev/null 2>&1 & env GDK_DPI_SCALE=1.5 setsid mousepad notes.txt >/dev/null 2>&1 &
    sleep 3
    xdotool search --onlyvisible --class pcmanfm windowsize %@ 1040 560 windowmove %@ 90 90
    xdotool search --onlyvisible --class mousepad windowsize %@ 760 620 windowmove %@ 1230 200`
  inside(`cd; for p in xterm pcmanfm mousepad; do pkill -u $(id -u) -x $p; done
    convert -size ${phone ? '1280x2800' : '2160x1350'} gradient:'#16233f-#5b5ee6' .back.png; display -window root .back.png
    rm -rf work; mkdir -p work/reports work/photos work/invoices; cd work
    seq 2000 > reports/summary.csv; seq 900 > reports/october.csv
    printf 'Release on Thursday\\n\\n- Check the backups\\n- Move the build server\\n- Call Mara about the meeting room\\n' > notes.txt
    cat > ../.rc <<'RC'
PS1='\\[\\e[32m\\]studio\\[\\e[0m\\]:\\W\\$ '
${phone ? 'ls --color=auto; cat notes.txt' : 'ls -lh --color=auto reports'}
RC
    setsid xterm -geometry ${phone ? '42x26+20+190' : '74x14+90+760'} -fa 'DejaVu Sans Mono' -fs ${phone ? 15 : 17} -bg '#11151f' -fg '#dfe4f0' -T Terminal -e bash --rcfile ../.rc >/dev/null 2>&1 &
    ${phone ? 'sleep 2' : files}`)
}
