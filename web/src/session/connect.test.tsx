import * as React from 'react'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page of a connection, with the server and the router put aside.
const server = vi.hoisted(() => ({ open: [] as { id: string; attached?: boolean; created_at?: string; state?: string; remote_user?: string }[], credential: '', gone: false, down: false, unasked: false, held: null as Promise<void> | null, askFails: 0, id: 'con_1' }))
const navigate = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn(async () => ({ id: 'ses_new' })))
const remove = vi.hoisted(() => vi.fn(async () => undefined))
const announce = vi.hoisted(() => vi.fn())

vi.mock('@/api', () => ({
  api: {
    post,
    delete: remove,
    getVersioned: async (_: string, args: { path: { id: string } }) => {
      // The module is loaded anew with each visit, and the page knows its own errors.
      const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
      if (server.gone) throw new ApiError(404, 'not_found', 'Not found')
      const { id } = args.path
      return { data: { id, name: id === 'con_1' ? 'Machine' : 'Other machine', host: 'machine.example.com', port: 3389, credential_id: server.credential } }
    },
    get: async (path: string, args?: { path?: { id: string } }) => {
      if (path === '/sessions/{id}') {
        if (server.held) await server.held
        if (server.askFails) {
          const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
          throw new ApiError(server.askFails, 'refused', 'Refused')
        }
        if (server.unasked) throw new Error('No answer')
        const id = args!.path!.id
        return { id, attached: !!server.open.find((s) => s.id === id)?.attached }
      }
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
vi.mock('@aurimasniekis/ts-x-ui/notifications', () => ({ announce }))
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (options: object) => ({ options, useParams: () => ({ id: server.id }) }) }))
vi.mock('@aurimasniekis/ts-x-ui/auth', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => children, safeNext: (next: string) => next }))
vi.mock('@aurimasniekis/ts-x-ui/navigation', () => ({
  useNavigation: () => ({ navigate }),
  NavLink: ({ to, children, onClick, ...props }: React.ComponentProps<'a'> & { to: string }) => (
    <a
      {...props}
      href={to}
      onClick={(e) => {
        e.preventDefault()
        history.pushState(null, '', to)
        onClick?.(e)
      }}
    >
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
  Object.assign(server, { open: [], credential: '', gone: false, down: false, unasked: false, held: null, askFails: 0, id: 'con_1' })
  sessionStorage.clear()
  sessionStorage.setItem('viewport.app', 'con_1')
  history.replaceState(null, '', '/connect/con_1')
  navigate.mockClear()
  post.mockClear()
  remove.mockClear()
  announce.mockClear()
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

  /** Somebody with a saved password opens the page, leaves while it connects, and the answer comes. */
  const leave = async (before?: () => void) => {
    server.credential = 'cred_1'
    const answer = slow()
    const view = await visit()
    await settle()
    history.pushState(null, '', '/')
    before?.()
    await answer()
    await settle()
    return view
  }

  /** What the remove of a session that fails is rejected with. */
  const refuse = (status: number) =>
    remove.mockImplementationOnce(async () => {
      // The page knows the errors of the modules it was loaded with.
      const { ApiError } = await import('@aurimasniekis/ts-x-ui/api')
      throw new ApiError(status, 'refused', 'Refused')
    })

  it('keeps a session that somebody went to before the answer of its start', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    const { news } = await visit()
    await settle()
    server.open = [{ id: 'ses_new' }]
    await news()
    await userEvent.click(await screen.findByRole('link', { name: 'Go back to it' }))
    await answer()
    await settle()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('keeps a session that somebody went to while the list of sessions still loaded', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    // Another session of this window has the list on screen, and it is slow to come again.
    let listed = () => {}
    let asked = 0
    await visit((client) => {
      new QueryObserver(client, { queryKey: ['sessions', 'list', false], queryFn: () => (asked++ ? new Promise<[]>((r) => (listed = () => r([]))) : []) }).subscribe(() => {})
    })
    await settle()
    server.open = [{ id: 'ses_new' }]
    await answer()
    await userEvent.click(await screen.findByRole('link', { name: 'Go back to it' }))
    await act(async () => listed())
    await settle()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('keeps a session that this window has shown, also when somebody left it again', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    await visit()
    await settle()
    // What the host of the sessions does with the one it is sent to.
    const { show } = await import('./open')
    show('ses_new')
    history.pushState(null, '', '/')
    await answer()
    await settle()
    expect(remove).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps a session that another window shows', async () => {
    await leave(() => (server.open = [{ id: 'ses_new', attached: true }]))
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('keeps a session that another window shows, also when the page is gone', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    const view = await visit()
    await settle()
    history.pushState(null, '', '/')
    // Nothing fetches the status of the connection any more.
    view.unmount()
    server.open = [{ id: 'ses_new', attached: true }]
    await answer()
    await settle()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('keeps a session that it cannot ask the server about', async () => {
    server.unasked = true
    await leave()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledWith('A session was started after you left and could not be ended. Open this app again to go back to it.', 'error')
  })

  // The check of a session that is not shown here is a question to the server. A
  // session that somebody goes to while the question is on its way is not ended.
  it('keeps a session that somebody goes to while the server is asked about it', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    await visit()
    await settle()
    history.pushState(null, '', '/')
    let release = () => {}
    server.held = new Promise<void>((r) => (release = r))
    await answer()
    await settle()
    history.pushState(null, '', '/connect/con_1/session/ses_new')
    release()
    server.held = null
    await settle()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  // When the check fails, the session is not ended.
  it('says nothing and keeps a session whose check answers 401', async () => {
    server.askFails = 401
    await leave()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('says the session was ended, and keeps it, when its check answers 404', async () => {
    server.askFails = 404
    await leave()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledExactlyOnceWith('You left before the session was open, so it was ended.', 'info')
  })

  it.each([403, 500])('says it could not be ended, and keeps it, when its check answers %i', async (status) => {
    server.askFails = status
    await leave()
    expect(remove).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledExactlyOnceWith('A session was started after you left and could not be ended. Open this app again to go back to it.', 'error')
  })

  /** A remove that is on its way until the test says so. */
  const slowRemove = () => {
    let done = () => {}
    remove.mockImplementationOnce(() => new Promise<undefined>((r) => (done = () => r(undefined))))
    return () => act(async () => done())
  }

  it('starts another one for a tap made while the first is being ended', async () => {
    const done = slowRemove()
    await leave(() => (server.open = [{ id: 'ses_new' }]))
    history.pushState(null, '', '/connect/con_1')
    await userEvent.click(await button('Open another one'))
    await done()
    await settle()
    expect(post).toHaveBeenCalledTimes(2)
  })

  /** Somebody signs in on the page; the password is saved while the session is started. */
  const signIn = async () => {
    const answer = slow()
    const { news } = await visit()
    await userEvent.type(screen.getByLabelText('Password'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
    server.credential = 'cred_1'
    await news()
    return answer
  }

  it('does not take back a start that is newer than the one it gives up', async () => {
    const first = await signIn()
    const second = slow()
    await userEvent.click(await button('Connect'))
    history.pushState(null, '', '/')
    await first()
    await settle()
    history.pushState(null, '', '/connect/con_1')
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
    await second()
    await settle()
    expect(post).toHaveBeenCalledTimes(2)
    expect(navigate).toHaveBeenCalledWith('/connect/con_1/session/ses_new', { replace: true })
  })

  it('does not take back a start made while an older one is being ended', async () => {
    const done = slowRemove()
    const first = await signIn()
    history.pushState(null, '', '/')
    await first()
    await settle()
    history.pushState(null, '', '/connect/con_1')
    slow()
    await userEvent.click(await button('Connect'))
    await done()
    await settle()
    expect(post).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
  })

  it('offers to connect when the session that somebody went to ends before the page is left', async () => {
    server.credential = 'cred_1'
    const answer = slow()
    const { news } = await visit()
    await settle()
    server.open = [{ id: 'ses_new' }]
    await news()
    await userEvent.click(await screen.findByRole('link', { name: 'Go back to it' }))
    await answer()
    await settle()
    // Back before the code of the session's page was there, and the session ends.
    history.pushState(null, '', '/connect/con_1')
    server.open = []
    await news()
    await button('Connect')
    expect(screen.queryByText('Connecting…')).toBeNull()
  })

  it('offers to connect again to somebody who comes back after the session was ended', async () => {
    await leave()
    expect(remove).toHaveBeenCalled()
    // The code of the next page had not arrived, so this page was never gone.
    history.pushState(null, '', '/connect/con_1')
    await userEvent.click(await button('Connect'))
    await settle()
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('takes a session that has ended by itself as ended', async () => {
    refuse(404)
    await leave()
    expect(announce).toHaveBeenCalledExactlyOnceWith('You left before the session was open, so it was ended.', 'info')
  })

  it('says nothing about the session after a sign-out', async () => {
    refuse(401)
    await leave()
    expect(remove).toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('does not send somebody in the app of a connection to the sessions page', async () => {
    remove.mockRejectedValueOnce(new Error('no line'))
    await leave()
    expect(announce).toHaveBeenCalledWith('A session was started after you left and could not be ended. Open this app again to go back to it.', 'error')
  })

  it('says so when the session of somebody who left could not be ended', async () => {
    sessionStorage.setItem('viewport.app', '')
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

describe('the open sessions that the page offers', () => {
  const two = [
    { id: 'ses_2', created_at: '2027-01-01T10:05:00Z', state: 'detached', remote_user: 'bob' },
    { id: 'ses_1', created_at: '2027-01-01T09:00:00Z', state: 'connected', remote_user: 'alice' },
  ]
  const app = () => sessionStorage.setItem('viewport.app', 'con_1')
  const tab = () => sessionStorage.setItem('viewport.app', '')

  it('are none: it offers no way back, and asks for the password', async () => {
    tab()
    await visit()
    await screen.findByLabelText('Password')
    expect(screen.queryByRole('link', { name: 'Go back to it' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Open sessions' })).toBeNull()
  })

  it('are one: it offers to go back to it, without a list', async () => {
    tab()
    server.open = [two[0]!]
    await visit()
    expect(await screen.findByRole('link', { name: 'Go back to it' })).toHaveAttribute('href', '/session/ses_2')
    expect(screen.getByText('You have an open session on this machine.')).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Open sessions' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open another one' })).toBeVisible()
  })

  it.each([
    ['a tab', tab, '/session/'],
    ['the app of the connection', app, '/connect/con_1/session/'],
  ])('are two: %s lists both, and each can be opened', async (_, where, base) => {
    where()
    server.credential = 'cred_1'
    server.open = two
    await visit()
    await settle()
    const { formatDateTime } = await import('@aurimasniekis/ts-x-ui')
    expect(screen.getByText('You have 2 open sessions on this machine. Choose one to go back to it.')).toBeVisible()
    const links = within(screen.getByRole('list', { name: 'Open sessions' })).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`${base}ses_2`, `${base}ses_1`])
    expect(links[0]).toHaveTextContent(`Opened ${formatDateTime(two[0]!.created_at)}as bobIn the background`)
    expect(links[1]).toHaveTextContent(`Opened ${formatDateTime(two[1]!.created_at)}as aliceConnected`)
    expect(screen.queryByRole('link', { name: 'Go back to it' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open another one' })).toBeVisible()
    // The choice is the person's, also in the app.
    expect(navigate).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it.each(['ses_1', 'ses_2'])('are two: choosing %s takes back what was closed by hand', async (id) => {
    app()
    sessionStorage.setItem('viewport.app.closed', '1')
    server.open = two
    await visit()
    const link = (await screen.findAllByRole('link')).find((a) => a.getAttribute('href')?.endsWith(id))!
    await userEvent.click(link)
    expect(location.pathname).toBe(`/connect/con_1/session/${id}`)
    expect(sessionStorage.getItem('viewport.app.closed')).toBeNull()
  })
})
