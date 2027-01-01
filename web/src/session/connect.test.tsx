import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The page of a connection, with the server and the router put aside.
const server = vi.hoisted(() => ({ open: [] as { id: string }[], credential: '', gone: false }))
const navigate = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn(async () => ({ id: 'ses_new' })))
const remove = vi.hoisted(() => vi.fn(async () => undefined))
const announce = vi.hoisted(() => vi.fn())

vi.mock('@/api', () => ({
  api: {
    post,
    delete: remove,
    getVersioned: async () => {
      // The module is loaded anew with each visit, and the page knows its own errors.
      const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
      if (server.gone) throw new ApiError(404, 'not_found', 'Not found')
      return { data: { id: 'con_1', name: 'Machine', host: 'machine.example.com', port: 3389, credential_id: server.credential } }
    },
    get: async (path: string) => {
      if (path.endsWith('/status')) return { open: server.open }
      if (path.endsWith('/effective')) return { options: {} }
      if (path.endsWith('/manifest')) return { short_name: 'Machine', icons: [] }
      return { items: [] }
    },
  },
}))
vi.mock('@aurimasniekis/ts-x-ui/notifications', () => ({ announce }))
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (options: object) => ({ options, useParams: () => ({ id: 'con_1' }) }) }))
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
async function visit() {
  vi.resetModules()
  const { Route } = await import('@/routes/connect.$id')
  const Page = Route.options.component as React.ComponentType
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  )
  // What an event of the server does.
  const news = () => act(() => client.invalidateQueries())
  await screen.findByRole('heading', { level: 1 })
  return { ...view, news }
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const button = (name: string) => screen.findByRole('button', { name })

beforeEach(() => {
  Object.assign(server, { open: [], credential: '', gone: false })
  sessionStorage.clear()
  sessionStorage.setItem('viewport.app', 'con_1')
  history.replaceState(null, '', '/connect/con_1')
  navigate.mockClear()
  post.mockClear()
  remove.mockClear()
  announce.mockClear()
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

  /** A session that is not there until the test says so. */
  const slow = () => {
    let answer = () => {}
    post.mockImplementationOnce(() => new Promise((r) => (answer = () => r({ id: 'ses_new' }))))
    return () => act(async () => answer())
  }

  // The page is still there while the code of the next one loads, and gone afterwards.
  it.each(['still there', 'gone'])('ends the session of somebody who left while it was started, the page %s', async (page) => {
    server.credential = 'cred_1'
    const answer = slow()
    const view = await visit()
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    history.pushState(null, '', '/')
    if (page === 'gone') view.unmount()
    await answer()
    await settle()
    expect(remove).toHaveBeenCalledWith('/sessions/{id}', { path: { id: 'ses_new' } })
    expect(navigate).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledWith('You left before the session was open, so it was ended.', 'info')
  })

  it('says so when the session of somebody who left could not be ended', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    remove.mockRejectedValueOnce(new Error('no line'))
    await visit()
    await settle()
    history.pushState(null, '', '/')
    await answer()
    await settle()
    expect(announce).toHaveBeenCalledWith('A session was started after you left and could not be ended. End it under Sessions.', 'error')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('goes to the session of somebody who waited for it', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    await visit()
    await settle()
    await answer()
    await settle()
    expect(navigate).toHaveBeenCalledWith('/connect/con_1/session/ses_new', { replace: true })
    expect(remove).not.toHaveBeenCalled()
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
})
