import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page of a connection, with the server and the router put aside.
const server = vi.hoisted(() => ({ open: [] as { id: string }[], credential: '', gone: false, down: false, id: 'con_1' }))
const navigate = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn(async () => ({ id: 'ses_new' })))

vi.mock('@/api', () => ({
  api: {
    post,
    getVersioned: async (_: string, args: { path: { id: string } }) => {
      // The module is loaded anew with each visit, and the page knows its own errors.
      const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
      if (server.gone) throw new ApiError(404, 'not_found', 'Not found')
      const { id } = args.path
      return { data: { id, name: id === 'con_1' ? 'Machine' : 'Other machine', host: 'machine.example.com', port: 3389, credential_id: server.credential } }
    },
    get: async (path: string) => {
      if (path.endsWith('/status')) {
        if (server.gone || server.down) throw new Error('No answer')
        return { open: server.open }
      }
      if (path.endsWith('/effective')) return { options: {} }
      if (path.endsWith('/manifest')) return { short_name: 'Machine', icons: [] }
      return { items: [] }
    },
  },
}))
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (options: object) => ({ options, useParams: () => ({ id: server.id }) }) }))
vi.mock('@aurimasniekis/ts-x-ui/auth', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => children, safeNext: (next: string) => next }))
vi.mock('@aurimasniekis/ts-x-ui/navigation', () => ({
  useNavigation: () => ({ navigate }),
  NavLink: ({ to, children, ...props }: React.ComponentProps<'a'> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

/** Opens the page as a browser does that has just loaded it. */
async function visit(prepare?: (client: QueryClient) => void, shows: () => Promise<unknown> = () => screen.findByRole('heading', { level: 1 })) {
  vi.resetModules()
  const { Route } = await import('@/routes/connect.$id')
  const Page = Route.options.component as React.ComponentType
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  prepare?.(client)
  const tree = () => (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  )
  const view = render(tree())
  // What a link to another connection does: the same page, other parameters.
  const goTo = (id: string) => {
    server.id = id
    view.rerender(tree())
  }
  // What an event of the server does.
  const news = () => act(() => client.invalidateQueries())
  await shows()
  return { ...view, news, goTo }
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const button = (name: string) => screen.findByRole('button', { name })

beforeEach(() => {
  Object.assign(server, { open: [], credential: '', gone: false, down: false, id: 'con_1' })
  sessionStorage.clear()
  sessionStorage.setItem('viewport.app', 'con_1')
  navigate.mockClear()
  post.mockClear()
})

// With one open session an app takes it over, and a tab asks.
describe('the app of a connection and a link to it', () => {
  beforeEach(() => {
    sessionStorage.clear()
    server.open = [{ id: 'ses_1' }]
  })
  afterEach(() => {
    delete (navigator as { standalone?: boolean }).standalone
    history.pushState(null, '', '/')
  })
  const asApp = () => Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  const open = async (path: string) => {
    history.pushState(null, '', path)
    await visit()
    await settle()
  }
  const asks = async () => {
    expect(screen.getByRole('link', { name: 'Go back to it' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Open another one' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Back to the library' })).toBeVisible()
    expect(navigate).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  }
  const goesBack = () => expect(navigate).toHaveBeenLastCalledWith('/connect/con_1/session/ses_1', { replace: true })

  it('asks in the library app', async () => {
    asApp()
    history.pushState(null, '', '/')
    vi.resetModules()
    await import('@/session/address')
    await open('/connect/con_1')
    await asks()
  })

  it('asks in an app window that a link opened', async () => {
    asApp()
    await open('/connect/con_1')
    await asks()
  })

  it('asks in a tab, also with the mark', async () => {
    await open('/connect/con_1?app=1')
    await asks()
    expect(location.search).toBe('')
  })

  it('goes straight to the session in the app of the connection, also after a reload', async () => {
    asApp()
    await open('/connect/con_1?app=1')
    goesBack()
    expect(location.search).toBe('')
    cleanup()
    navigate.mockClear()
    await open('/connect/con_1')
    goesBack()
  })

  it('goes straight to the session in the app after signing in', async () => {
    asApp()
    // Signed out, the app starts and is sent to the sign-in, which comes back.
    history.pushState(null, '', '/connect/con_1?app=1')
    vi.resetModules()
    await import('@/session/address')
    history.pushState(null, '', '/connect/con_1/sign-in?next=%2Fconnect%2Fcon_1')
    await open('/connect/con_1')
    goesBack()
  })
})

describe('the page of a connection', () => {
  it('stays when a session is started elsewhere while it waits', async () => {
    const { news } = await visit()
    server.open = [{ id: 'ses_other' }]
    await news()
    await screen.findByText('Go back to it')
    await settle()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('goes back to the one session there is when it is opened', async () => {
    server.open = [{ id: 'ses_1' }]
    await visit()
    await settle()
    expect(navigate).toHaveBeenCalledWith('/connect/con_1/session/ses_1', { replace: true })
    expect(post).not.toHaveBeenCalled()
  })

  it('does not connect after a reload to what was closed, until it is asked to', async () => {
    server.credential = 'cred_1'
    const first = await visit()
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    const { setClosedByHand } = await import('./address')
    setClosedByHand(true)
    first.unmount()
    post.mockClear()

    await visit()
    const connect = await button('Connect')
    await settle()
    expect(post).not.toHaveBeenCalled()
    await userEvent.click(connect)
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('viewport.app.closed')).toBeNull()
  })

  it.each(['an app', 'a tab'])('starts nothing in %s when the session it offers ends elsewhere', async (where) => {
    // Closed here by hand, so that the app shows the choice.
    if (where === 'a tab') sessionStorage.setItem('viewport.app', '')
    else sessionStorage.setItem('viewport.app.closed', '1')
    server.credential = 'cred_1'
    server.open = [{ id: 'ses_1' }]
    const { news } = await visit()
    await screen.findByText('Go back to it')
    server.open = []
    await news()
    const connect = await button('Connect')
    await settle()
    expect(post).not.toHaveBeenCalled()
    await userEvent.click(connect)
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('gives the tags back when the connection is deleted', async () => {
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">'
    const manifest = () => document.head.querySelector('link[rel="manifest"]')!.getAttribute('href')
    const { news } = await visit()
    await settle()
    expect(manifest()).toBe('/api/v1/connections/con_1/manifest')
    server.gone = true
    await news()
    await screen.findByText('This connection is not there')
    expect(manifest()).toBe('/manifest.webmanifest')
  })

  it('does not act on an old status that it still has', async () => {
    await visit((client) => client.setQueryData(['sessions', 'status', 'con_1'], { open: [{ id: 'ses_old' }] }))
    await settle()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('offers to try again when the first answer fails', async () => {
    server.down = true
    server.open = [{ id: 'ses_1' }]
    await visit(undefined, () => screen.findByText('The sessions could not be loaded'))
    server.down = false
    await userEvent.click(await button('Try again'))
    await settle()
    expect(navigate).toHaveBeenCalledWith('/connect/con_1/session/ses_1', { replace: true })
  })

  it('says nothing about sessions for a connection that was deleted', async () => {
    server.gone = true
    const seen: string[] = []
    const watch = new MutationObserver(() => seen.push(document.body.textContent ?? ''))
    watch.observe(document.body, { childList: true, subtree: true })
    await visit()
    watch.disconnect()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This connection is not there')
    expect(seen.join()).not.toContain('could not be loaded')
  })

  it('decides anew when it goes from one connection to another', async () => {
    sessionStorage.setItem('viewport.app', '')
    server.open = [{ id: 'ses_1' }]
    const { goTo } = await visit()
    await screen.findByText('Go back to it')
    await userEvent.click(await button('Open another one'))
    server.open = []
    server.credential = 'cred_1'
    post.mockClear()
    goTo('con_2')
    await screen.findByRole('heading', { level: 1, name: 'Other machine' })
    await settle()
    // Nothing of what was chosen for the first one is left.
    expect(screen.queryByText('Go back to it')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/sessions', { body: expect.objectContaining({ connection_id: 'con_2' }) })
  })
})
