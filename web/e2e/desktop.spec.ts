import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { expect, picture, reload, test } from './fixtures'
import { arrives, closeDesktop, container, create, desktop, drawn, folder, inside, surface, tool, type } from './rdp'

test.skip(!container, 'VIEWPORT_TEST_CONTAINER is not set; run make test-rdp')
test.describe.configure({ mode: 'serial', timeout: 60_000 })
test.use({ serverName: 'rdp' })
test.afterEach(({ page }) => closeDesktop(page))

/** Screens with more pixels get a desktop with more. */
const density = (page: Page) => page.evaluate(() => window.devicePixelRatio)

test('a new connection leads to a desktop that can be used', async ({ page }) => {
  await create(page)
  await picture(page, `session-${test.info().project.name}`)
})

test('keys and the mouse arrive', async ({ page }) => {
  await desktop(page)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  await type(page, 'echo "Hello, {World} ~ #42" > keys.txt\n')
  await arrives('cat keys.txt', /^Hello, \{World\} ~ #42\n$/)
  // A screen keyboard or an input method gives characters without a key.
  await page.keyboard.insertText('echo "Mixed Case_1!" > letters.txt')
  await page.keyboard.press('Enter')
  await arrives('cat letters.txt', /^Mixed Case_1!\n$/)
  // Ctrl+C reaches the program, not the browser.
  await type(page, 'sleep 100; echo $? > stopped.txt\n')
  // A terminal throws away what nobody has read yet when Ctrl+C comes.
  await arrives(`pgrep -u $(id -u) -x sleep`, /\d/)
  await page.keyboard.press('Control+c')
  await type(page, 'echo $? > after.txt\n')
  await arrives('cat after.txt', /130/)
  await arrives('ps -u $(id -u) -o stat,comm | grep bash', /S.\+? +bash/)
  // Not one key is lost, however fast they come.
  await type(page, 'cat > long.txt\n')
  await arrives('pgrep -u $(id -u) -x cat', /\d/)
  const line = 'the quick brown Fox jumps over 13 lazy Dogs; '.repeat(4)
  for (let i = 0; i < 5; i++) await type(page, `${i} ${line}\n`)
  await page.keyboard.press('Control+d')
  await arrives('! pgrep -u $(id -u) -x cat && cat long.txt', new RegExp(`^${[0, 1, 2, 3, 4].map((i) => `${i} ${line}\n`).join('')}$`))
  await page.mouse.move(500, 700)
  const dense = await density(page)
  await arrives('xdotool getmouselocation', new RegExp(`x:${500 * dense} y:${700 * dense} `))
})

test('the desktop follows the window', async ({ page }) => {
  await desktop(page)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  const size = () => { const m = /(\d+)x(\d+)/.exec(inside('xdpyinfo | grep dimensions')); return `${m?.[1]}x${m?.[2]}` } // prettier-ignore
  const dense = await density(page)
  await expect.poll(size).toBe(`${1280 * dense}x${860 * dense}`)
  await page.setViewportSize({ width: 1100, height: 700 })
  await expect.poll(size, { timeout: 15_000 }).toBe(`${1100 * dense}x${700 * dense}`)
  await expect.poll(() => page.locator('canvas[role=img]').evaluate((c: HTMLCanvasElement) => `${c.width}x${c.height}`)).toBe(`${1100 * dense}x${700 * dense}`)
  await picture(page, 'session-resized')
})

test('text goes through the clipboard both ways', async ({ page, context, browserName }) => {
  // Only Chromium lets a page read the clipboard; elsewhere the panel is the way.
  const reads = browserName === 'chromium'
  if (reads) await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await desktop(page)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  const text = 'Ąžuolas 🌳\nsecond line'
  await tool(page, 'Clipboard').click()
  const panel = page.getByRole('complementary', { name: 'Session panel' })
  await panel.getByRole('textbox', { name: 'Text for the machine' }).fill(text)
  await panel.getByRole('button', { name: 'Put on its clipboard' }).click()
  await arrives('timeout 2 xclip -o -selection clipboard', /^Ąžuolas 🌳\r?\nsecond line$/)
  inside('printf "from there ė 🚀" | setsid xclip -i -selection clipboard >/dev/null 2>&1')
  await expect(panel.getByRole('textbox', { name: 'Text from the machine' })).toHaveValue('from there ė 🚀')
  if (reads) await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('from there ė 🚀')
  await picture(page, 'session-clipboard')
})

test('files go both ways', async ({ page }) => {
  await desktop(page)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  await tool(page, 'Files').click()
  const panel = page.getByRole('complementary', { name: 'Session panel' })
  const big = Buffer.alloc(3 << 20, 'ViewPort file ')
  await panel.locator('input[type=file]').setInputFiles([{ name: 'ataskaita ė.txt', mimeType: 'text/plain', buffer: Buffer.from('report') }, { name: 'big.bin', mimeType: 'application/octet-stream', buffer: big }]) // prettier-ignore
  await expect(panel.getByText('Ready to paste')).toHaveCount(2)
  await arrives('timeout 2 xclip -o -selection clipboard -t text/uri-list', /big\.bin/)
  inside('timeout 2 xclip -o -selection clipboard -t text/uri-list | tr -d "\\r" | sed "s,file://,," > list; echo >> list; while read -r f; do [ -n "$f" ] || continue; cp "$(printf %b "$(echo "$f" | sed "s/%/\\\\x/g")")" . || exit 1; done < list')
  expect(inside('cat "ataskaita ė.txt"')).toBe('report')
  expect(inside('stat -c %s big.bin').trim()).toBe(String(big.length))
  await picture(page, 'session-files')
  inside(`head -c 2000000 /dev/urandom > back.bin; printf 'copy\\nfile://${folder()}/back.bin' | setsid xclip -i -selection clipboard -t x-special/gnome-copied-files >/dev/null 2>&1`)
  const [d] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: 'Save back.bin' }).click()])
  const sum = execFileSync('shasum', ['-a', '256', (await d.path())!], { encoding: 'utf8' }).split(' ')[0]!
  expect(inside('sha256sum back.bin')).toContain(sum)

  // The same file in an app on the Home Screen, as far as a browser can be told
  // that it is one. The share sheet is a stand-in that keeps what it is given.
  await page.evaluate(() => {
    const share = async ({ files }: { files: File[] }) => {
      const hash = await crypto.subtle.digest('SHA-256', await files[0]!.arrayBuffer())
      document.body.dataset.shared = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
    }
    const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
    for (const [name, value] of Object.entries({ standalone: true, userAgent, canShare: () => true, share })) Object.defineProperty(navigator, name, { value, configurable: true })
  })
  await panel.getByRole('button', { name: 'Close the panel' }).click()
  await tool(page, 'Files').click()
  await expect(panel.getByRole('link', { name: 'Save back.bin' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Save back.bin' }).click()
  const save = page.getByRole('dialog', { name: 'Save a file' })
  await save.getByRole('button', { name: 'Share' }).click()
  await expect(save.getByText('Handed to the share sheet.')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-shared', sum)
  await picture(page, 'session-save-in-app')
})

test('a page that was reloaded comes back to the same desktop', async ({ page }) => {
  await desktop(page)
  await page.mouse.click(200, 150)
  await expect(surface(page)).toBeFocused()
  await type(page, 'echo before > a.txt\n')
  await arrives('cat a.txt', /before/)
  await reload(page)
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toBeGreaterThan(3)
  await page.mouse.click(200, 150)
  await type(page, 'echo after > b.txt\n')
  await arrives('cat b.txt', /after/)
  await tool(page, 'Statistics').click()
  await page.waitForTimeout(1500)
  await picture(page, 'session-statistics')
  await tool(page, 'Disconnect').click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0)
})

test('sound is heard', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit plays nothing in a test without a sound device')
  // Listen to what goes to the speakers.
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
      if (to === this.context.destination) connect.call(this, ((window as unknown as { heard: AnalyserNode }).heard = new AnalyserNode(this.context)))
      return connect.call(this, to)
    } as typeof AudioNode.prototype.connect
  })
  await desktop(page)
  await page.mouse.click(200, 150)
  await arrives('XDG_RUNTIME_DIR=$HOME/.run pw-cli ls Node', /xrdp-sink/)
  inside(`perl -e '$d = pack("s<*", map { (12000 * sin($_ * 0.0627)) x 2 } 0 .. 44100 * 6); print "RIFF" . pack("V", 36 + length $d) . "WAVEfmt " . pack("VvvVVvv", 16, 1, 2, 44100, 176400, 4, 16) . "data" . pack("V", length $d) . $d' > tone.wav; XDG_RUNTIME_DIR=$HOME/.run setsid pw-cat -p --target xrdp-sink tone.wav > play.log 2>&1 &`)
  const loud = () =>
    page.evaluate(() => {
      const node = (window as unknown as { heard?: AnalyserNode }).heard
      if (!node) return 0
      const samples = new Float32Array(node.fftSize)
      node.getFloatTimeDomainData(samples)
      return Math.max(...samples)
    })
  await expect.poll(loud, { timeout: 8000, intervals: [200] }).toBeGreaterThan(0.2)
  await tool(page, 'Statistics').click()
  await expect(page.getByText(/^Playing: PCM [\d.]+ kHz stereo, \d+ blocks$/)).toBeVisible()
  await tool(page, 'Mute').click()
  await expect.poll(loud).toBeLessThan(0.01)
})
