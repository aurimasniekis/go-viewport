import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, RouterProvider } from '@tanstack/react-router'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => [] as unknown[])
const saved = vi.hoisted(() => ({ answer: () => {} }))

vi.mock('@/api', () => ({
  api: {
    get: async (path: string, o?: { query?: unknown }) => {
      if (path === '/connections') asked.push(o?.query)
      return { items: [] }
    },
    getVersioned: async () => ({ data: { id: 'con_1', name: 'Machine', host: 'machine.example.com', port: 3389, options: {} } }),
    post: () => new Promise((r) => (saved.answer = () => r({ id: 'con_2', name: 'Machine (copy)' }))),
  },
  queryClient: {},
}))
vi.mock('@aurimasniekis/ts-x-ui/permissions', () => ({ usePermissions: () => ({ meets: () => false }), useCan: () => false }))

describe('the search of the library', () => {
  it('applies after somebody went back while the next page was still loading', async () => {
    const { Route } = await import('@/routes/_app.index')
    const root = createRootRoute({ component: Outlet })
    const library = Route.update({ id: '/', path: '/', getParentRoute: () => root } as never)
    // A page whose code never arrives.
    const other = createRoute({ getParentRoute: () => root, path: '/other', component: lazyRouteComponent(() => new Promise<never>(() => {})) })
    const history = createMemoryHistory({ initialEntries: ['/'] })
    const router = createRouter({ routeTree: root.addChildren([library, other]), history })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    )
    await userEvent.type(await screen.findByRole('searchbox'), 'pc')
    // The tap comes before the words are in the address.
    act(() => history.push('/other'))
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(router.state.location.pathname).toBe('/other')
    act(() => history.back())
    await act(() => new Promise((r) => setTimeout(r, 100)))
    expect(router.state.location.search).toEqual({ q: 'pc' })
    expect(asked.at(-1)).toMatchObject({ q: 'pc' })
  })
})

describe('the page of a new connection', () => {
  it('does not lead to the library when somebody left it while the connection was saved', async () => {
    const { Route } = await import('@/routes/_app.connections.new')
    const root = createRootRoute({ component: Outlet })
    const create = Route.update({ id: '/connections/new', path: '/connections/new', getParentRoute: () => root } as never)
    const library = createRoute({ getParentRoute: () => root, path: '/', component: () => null })
    const other = createRoute({ getParentRoute: () => root, path: '/other', component: lazyRouteComponent(() => new Promise<never>(() => {})) })
    const history = createMemoryHistory({ initialEntries: ['/connections/new?from=con_1'] })
    const router = createRouter({ routeTree: root.addChildren([library, create, other]), history })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Create' }))
    act(() => history.push('/other'))
    await act(() => new Promise((r) => setTimeout(r, 50)))
    await act(async () => saved.answer())
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(router.state.location.pathname).toBe('/other')
  })
})
