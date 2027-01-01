import { registerAsyncPaletteEntries, registerPaletteEntries, type Navigation } from '@aurimasniekis/ts-x-ui/navigation'
import { History, LibraryBig, Monitor, MonitorPlay, Plus, Settings } from 'lucide-react'
import { queryClient } from './api'
import { connectionsQuery, machine } from './library/queries'

/**
 * The pages of the sidebar, the phone's tab bar, the command palette and the
 * "g" shortcuts. Entries whose permission or module (feature) is missing are
 * hidden; the server checks again.
 */
export const navigation: Navigation = [
  { id: 'library', label: 'Library', to: '/', icon: LibraryBig, shortcut: 'g l' },
  { id: 'sessions', label: 'Sessions', to: '/sessions', icon: MonitorPlay, shortcut: 'g o' },
  { id: 'history', label: 'History', to: '/history', icon: History, shortcut: 'g h' },
  { id: 'settings', label: 'Settings', to: '/settings', icon: Settings, shortcut: 'g s' },
]

registerPaletteEntries('connections', [{ id: 'connections.new', group: 'Actions', label: 'New connection', icon: Plus, anyPermission: ['connections:personal', 'connections:write'], perform: (c) => c.navigate('/connections/new') }])

// Type the name of a machine in the palette and press Enter to connect.
registerAsyncPaletteEntries(
  'connections',
  async (q) =>
    (await queryClient.fetchQuery(connectionsQuery({ q }))).slice(0, 8).map((c) => ({
      id: `connect.${c.id}`,
      group: 'Connect',
      label: c.name,
      description: machine(c),
      keywords: [q],
      icon: Monitor,
      permission: 'connections:connect',
      perform: (ctx) => ctx.navigate(`/connect/${c.id}`),
    })),
  { minChars: 1 },
)
