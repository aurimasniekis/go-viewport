import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route } from '@/routes/_app.index'
import { ConnectionMenu } from './connection-card'
import type { Connection } from './queries'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({ ...options, useSearch: () => ({}), useNavigate: () => () => {} }),
  useRouter: () => ({ state: { location: { pathname: '/' } } }),
  useRouterState: ({ select }: { select: (s: object) => unknown }) => select({ location: { pathname: '/' } }),
}))
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<object>()), useQuery: () => ({ data: [], isPending: false }) }))
vi.mock('@aurimasniekis/ts-x-ui/permissions', () => ({ useCan: () => false, usePermissions: () => ({ meets: () => false }) }))
vi.mock('@aurimasniekis/ts-x-ui/navigation', () => ({ NavLink: ({ to, children, ...props }: React.ComponentProps<'a'> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ) }))
vi.mock('@aurimasniekis/ts-x-ui/router', () => ({ asText: {}, asBoolean: {}, searchParams: () => () => ({}) }))
vi.mock('./actions', () => ({ useConnectionActions: () => ({}) }))

const Library = (Route as unknown as { component: React.ComponentType }).component
const connection = { id: 'con_1', name: 'Büro / PC', shared: false, editable: false } as Connection

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
}
const device = (properties: object) => {
  for (const [name, value] of Object.entries(properties)) Object.defineProperty(navigator, name, { value, configurable: true })
}

const fetched = vi.fn<(url: string) => Promise<Response>>()
const share = vi.fn<(data: { files: File[] }) => Promise<void>>()

beforeEach(() => {
  vi.stubGlobal('fetch', fetched)
  fetched.mockReset().mockImplementation(async () => new Response('the file', { headers: { 'Content-Disposition': 'attachment' } }))
  share.mockReset().mockResolvedValue(undefined)
  device({ share, canShare: () => true })
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of ['standalone', 'userAgent', 'share', 'canShare']) delete (navigator as unknown as Record<string, unknown>)[name]
})

const places = [
  { item: 'Save as an .rdp file', opener: 'Actions for Büro / PC', page: () => <ConnectionMenu connection={connection} folders={[]} />, url: '/api/v1/connections/con_1/rdp', name: 'B-ro - PC.rdp', download: '' },
  { item: 'Export as JSON', opener: 'More', page: () => <Library />, url: '/api/v1/export', name: 'viewport-connections.json', download: 'viewport-connections.json' },
  { item: 'Export as YAML', opener: 'More', page: () => <Library />, url: '/api/v1/export/yaml', name: 'viewport-connections.yaml', download: 'viewport-connections.yaml' },
]

describe.each(places)('$item', ({ item, opener, page, url, name, download }) => {
  const open = async () => {
    render(page())
    await userEvent.click(screen.getByRole('button', { name: opener }))
    return screen.getByRole('menuitem', { name: item })
  }

  it.each([
    ['a tab', undefined, UA.iphone],
    ['a web app in the Dock of a Mac', true, UA.mac],
  ])('is a plain download in %s', async (_, standalone, userAgent) => {
    device({ standalone, userAgent })
    const link = await open()
    expect(link).toHaveAttribute('href', url)
    expect(link).toHaveAttribute('download', download)
  })

  it('is saved through the dialog in an app on the iPhone', async () => {
    device({ standalone: true, userAgent: UA.iphone })
    const entry = await open()
    expect(entry).not.toHaveAttribute('href')
    expect(document.querySelector('a[href^="/api/"]')).toBeNull()
    await userEvent.click(entry)
    await userEvent.click(await screen.findByRole('button', { name: 'Share' }))
    expect(fetched).toHaveBeenCalledWith(url, expect.anything())
    expect(share.mock.calls[0]![0].files[0]!.name).toBe(name)
    expect(document.querySelector('a[href^="/api/"]')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getByRole('button', { name: opener })).toHaveFocus())
  })
})
