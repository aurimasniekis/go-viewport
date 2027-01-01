import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page that installs a connection, with the server and the router put aside.
const get = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn())
const navigate = vi.hoisted(() => vi.fn())

vi.mock('@/api', () => ({ api: { get, post } }))
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (options: object) => ({ options, useParams: () => ({ id: 'con_1' }) }) }))
vi.mock('@aurimasniekis/ts-x-ui/auth', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => children, safeNext: (next: string) => next }))
vi.mock('@aurimasniekis/ts-x-ui/navigation', () => ({
  useNavigation: () => ({ navigate }),
  NavLink: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}))

const PAGE = '/connect/con_1/install'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

/** Opens the page as a browser does that has just loaded `path`. */
async function visit(path = PAGE) {
  history.pushState(null, '', path)
  vi.resetModules()
  // As main.tsx does before anything navigates.
  const { signInPath } = await import('@/session/address')
  signInPath()
  history.pushState(null, '', PAGE)
  const { Route } = await import('@/routes/connect.$id_.install')
  const Page = Route.options.component as React.ComponentType
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Page />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-title" content="ViewPort">'
  get.mockReset().mockResolvedValue({ short_name: 'Machine', icons: [{ src: '/icon-180.png', sizes: '180x180' }] })
  post.mockClear()
  navigate.mockClear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of ['standalone', 'userAgent']) delete (navigator as unknown as Record<string, unknown>)[name]
})
/** An app that the device with this user agent opened. */
const asApp = (userAgent = IPHONE) => {
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent })
}

describe('the page that installs a connection', () => {
  it('shows the app, sets its tags and starts nothing', async () => {
    await visit()
    await screen.findByText('Machine')
    expect(document.head.querySelector('link[rel="manifest"]')).toHaveAttribute('href', '/api/v1/connections/con_1/manifest')
    expect(document.head.querySelector('meta')).toHaveAttribute('content', 'Machine')
    // Only the manifest is asked for: nothing about sessions.
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/connections/{id}/manifest'])
    expect(post).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('goes on to the connection in an app that was saved with this address', async () => {
    asApp()
    await visit()
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/connect/con_1', { replace: true }))
  })

  it.each(['/', '/connect/con_1', '/connect/con_2/install'])('stays in an app that started at %s', async (start) => {
    asApp()
    await visit(start)
    await screen.findByText('Open this page in your browser to install it.')
    expect(navigate).not.toHaveBeenCalled()
  })

  // A desktop or Android app starts where its manifest says. At this address it
  // was opened by a link, and going on would start a session.
  it('stays when an app that is not on an iPhone is opened here by a link', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }))
    await visit()
    await screen.findByText('Open this page in your browser to install it.')
    expect(navigate).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  // A web app in the Dock of a Mac says standalone too, and opens at a link from
  // Mail. /connect/con_1 would start a session, or take over the open one.
  it.each([
    ['a saved password', []],
    ['one open session', [{ id: 'ses_1' }]],
  ])('stays when the app in the Dock of a Mac is opened here, with %s', async (_, open) => {
    get.mockImplementation(async (path: string) =>
      path === '/connections/{id}/manifest' ? { short_name: 'Machine', icons: [] } : { data: { id: 'con_1', credential_id: 'cre_1' }, open },
    )
    asApp(MAC)
    await visit()
    await screen.findByText('Open this page in your browser to install it.')
    expect(navigate).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('says when the connection is not there', async () => {
    get.mockImplementation(async () => {
      // The module is loaded anew with each visit, and the page knows its own errors.
      const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
      throw new ApiError(404, 'not_found', 'Not found')
    })
    await visit()
    await screen.findByRole('heading', { name: 'This connection is not there' })
  })
})
