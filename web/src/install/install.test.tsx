import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstallApp } from './install-app'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/150.0 Mobile/15E148 Safari/605.1.15',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
  androidFirefox: 'Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
}
const MANIFEST = '/api/v1/connections/con_1/manifest'

/** Puts a property on the navigator until the test ends. */
function browser(properties: Record<string, unknown>) {
  for (const [name, value] of Object.entries(properties)) Object.defineProperty(navigator, name, { configurable: true, value })
  added.push(...Object.keys(properties))
}
const added: string[] = []
afterEach(() => {
  for (const name of added.splice(0)) delete (navigator as unknown as Record<string, unknown>)[name]
})

const show = (library = false) => render(<InstallApp name="Machine" icon="/icon.png" manifest={MANIFEST} library={library} />)
const button = () => screen.queryByRole('button', { name: 'Install' })
const tap = async () => {
  fireEvent.click(button()!)
  await act(async () => {})
}

/** What Chromium sends when it would install what the document names. */
function offer(outcome: 'accepted' | 'dismissed') {
  document.head.innerHTML = `<link rel="manifest" href="${MANIFEST}">`
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: vi.fn(async () => ({ outcome })) })
  act(() => void window.dispatchEvent(event))
  return event
}
afterEach(() => act(() => void window.dispatchEvent(new Event('appinstalled'))))

describe('a browser that cannot be asked', () => {
  it.each([
    ['Safari on a Mac', UA.mac, 'In the menu bar choose File, then Add to Dock. This needs macOS 14 or later.'],
    ['an iPhone', UA.iphone, 'Tap Share, then Add to Home Screen.'],
    ['Chrome on an iPhone', UA.iphoneChrome, 'Tap Share, then Add to Home Screen.'],
    ['Firefox on an iPhone', UA.iphoneFirefox, 'Tap Share, then Add to Home Screen.'],
    ['Firefox on Android', UA.androidFirefox, 'Open the Firefox menu, tap More, then Add app to Home screen. If it is not there, tap Add to Home screen.'],
    ['Edge', UA.edge, 'Open the browser menu and choose to install this page as an app.'],
    ['Firefox', UA.firefox, 'This browser cannot install it from here. Open this page in Chrome, Edge or Safari.'],
  ])('says what to do in %s', (_, userAgent, text) => {
    browser({ userAgent })
    show()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(button()).toBeNull()
    expect(screen.queryByText(/Google/)).toBeNull()
  })

  it('tells an iPad in Safari that the View More step is needed', () => {
    browser({ userAgent: UA.mac, maxTouchPoints: 5 })
    const { container } = show()
    expect(container.textContent).toContain('If you see View More, tap it. On an iPad you need this.')
  })

  it.each([UA.iphoneChrome, UA.iphoneFirefox])('does not say it to the other browsers on an iPhone', (userAgent) => {
    browser({ userAgent })
    const { container } = show()
    expect(container.textContent).toContain('If you see View More, tap it.')
    expect(container.textContent).not.toContain('On an iPad')
  })

  it('knows an iPad, which says that it is a Mac', () => {
    browser({ userAgent: UA.mac, maxTouchPoints: 5 })
    show()
    expect(screen.getByText('Tap Share, then Add to Home Screen.')).toBeInTheDocument()
  })

  it.each([
    [UA.iphone, ['Page Menu', 'bottom of the screen, left of the address', 'View More', 'Edit Actions', 'Open as Web App']],
    [UA.iphoneChrome, ['right of the address bar', 'View More', 'open this page in Safari']],
    [UA.iphoneFirefox, ['share menu of this browser', 'View More', 'open this page in Safari']],
  ])('gives the steps of the browser on the iPhone', (userAgent, says) => {
    browser({ userAgent })
    const { container } = show()
    for (const one of says) expect(container.textContent).toContain(one)
  })

  it('says what Chrome on Android does with the name, and how to get past the library app', () => {
    browser({ userAgent: UA.android })
    const { container } = show()
    expect(container.textContent).toContain('In Chrome: tap More at the right of the address bar, then Install and create shortcut, then Install. If it offers to open ViewPort instead, remove the ViewPort app, install this connection first, then ViewPort again.')
    expect(screen.getByText('On Android, Chrome sends the name “Machine” to Google to make the app.')).toBeInTheDocument()
  })

  it('has no such advice for the app of ViewPort itself', () => {
    browser({ userAgent: UA.android })
    const { container } = show(true)
    expect(container.textContent).toContain('Install and create shortcut, then Install.')
    expect(container.textContent).not.toContain('instead')
  })

  it('sends somebody in an installed app to the browser, whatever it could do', async () => {
    const install = vi.fn()
    const writeText = vi.fn(async () => {})
    browser({ userAgent: UA.iphone, standalone: true, install, clipboard: { writeText } })
    show()
    expect(screen.getByText('Open this page in your browser to install it.')).toBeInTheDocument()
    expect(button()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy the link' }))
    await act(async () => {})
    expect(writeText).toHaveBeenCalledWith(location.href)
  })
})

describe('navigator.install()', () => {
  it('is called by the tap itself', async () => {
    const install = vi.fn(async () => ({}))
    browser({ userAgent: UA.edge, install })
    const prompt = offer('accepted').prompt
    show()
    fireEvent.click(button()!)
    // With nothing awaited in between.
    expect(install).toHaveBeenCalledWith()
    expect(prompt).not.toHaveBeenCalled()
    await screen.findByText('It was installed. Open it from your apps.')
  })

  it('shows no error to somebody who cancels', async () => {
    browser({ userAgent: UA.edge, install: async () => Promise.reject(new DOMException('no', 'AbortError')) })
    show()
    await tap()
    expect(screen.queryByText(/could not/)).toBeNull()
    expect(button()).toBeInTheDocument()
  })

  it('says what to do by hand when it fails', async () => {
    browser({ userAgent: UA.edge, install: async () => Promise.reject(new DOMException('no', 'DataError')) })
    show()
    await tap()
    expect(screen.getByText('The browser could not install it.')).toBeInTheDocument()
    expect(screen.getByText('Open the browser menu and choose to install this page as an app.')).toBeInTheDocument()
  })
})

describe('the saved prompt', () => {
  it('is kept from the browser and shown by the tap itself, once', async () => {
    browser({ userAgent: UA.android })
    show()
    expect(button()).toBeNull()
    const event = offer('accepted')
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getByText(/to Google/)).toBeInTheDocument()
    fireEvent.click(button()!)
    expect(event.prompt).toHaveBeenCalled()
    await screen.findByText('It was installed. Open it from your apps.')
  })

  it('shows no error when it is dismissed', async () => {
    browser({ userAgent: UA.edge })
    show()
    offer('dismissed')
    await tap()
    expect(screen.queryByText(/could not|was installed/)).toBeNull()
    expect(screen.getByText('Open the browser menu and choose to install this page as an app.')).toBeInTheDocument()
  })

  it('is not used for another app', () => {
    browser({ userAgent: UA.edge })
    offer('accepted')
    render(<InstallApp library name="ViewPort" manifest="/manifest.webmanifest" />)
    expect(button()).toBeNull()
  })
})
