import * as React from 'react'
import { Button, Chip, DropdownMenu, EmptyState, ErrorState, Heading, IconButton, SearchInput, Segmented, Skeleton, cn, tintFor } from '@aurimasniekis/ts-x-ui'
import { Page } from '@aurimasniekis/ts-x-ui/layouts'
import { useDebounced } from '@aurimasniekis/ts-x-ui/hooks'
import { useCan, usePermissions } from '@aurimasniekis/ts-x-ui/permissions'
import { createPreferences, usePreferences } from '@aurimasniekis/ts-x-ui/preferences'
import { asBoolean, asText, searchParams } from '@aurimasniekis/ts-x-ui/router'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useRouter, useRouterState } from '@tanstack/react-router'
import { Archive, ChevronLeft, ChevronRight, Download, Ellipsis, Folder as FolderIcon, FolderPen, FolderPlus, LayoutGrid, List, MonitorUp, Plus, Rows3, Upload, Zap } from 'lucide-react'
import { api, queryClient } from '@/api'
import { inIosApp } from '@/install/browser'
import { ConnectionCard } from '@/library/connection-card'
import { FolderDialog } from '@/library/folder-dialog'
import { ImportDialog } from '@/library/import-dialog'
import { useFavoriteOrder } from '@/library/favorite-order'
import { connectionsQuery, favoritesQuery, foldersQuery, folderTree, sessionsQuery, type Connection, type Folder } from '@/library/queries'
import { QuickConnect } from '@/library/quick-connect'
import { SaveDialog } from '@/session/save'

const exports = [
  { label: 'Export as JSON', url: '/api/v1/export', name: 'viewport-connections.json' },
  { label: 'Export as YAML', url: '/api/v1/export/yaml', name: 'viewport-connections.yaml' },
]

export const Route = createFileRoute('/_app/')({
  // What is shown is in the address, so it can be shared and the way back works.
  validateSearch: searchParams({ q: asText, folder: asText, tag: asText, archived: asBoolean }),
  component: Library,
})

const looks = createPreferences<{ view: 'grid' | 'list' | 'compact' }>({ key: 'viewport.library', version: 1, defaults: { view: 'grid' } })

function Library() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { meets } = usePermissions()
  const mayCreate = meets({ anyPermission: ['connections:personal', 'connections:write'] })
  const mayFolder = meets({ anyPermission: ['folders:manage', 'connections:personal'] })
  const mayQuick = useCan('connections:quick')
  const view = usePreferences(looks, (l) => l.view)
  const [text, setText] = React.useState(search.q ?? '')
  const q = useDebounced(text.trim())
  const [dialog, setDialog] = React.useState<{ kind: 'quick' | 'import' } | { kind: 'folder'; folder?: Folder; etag?: string } | { kind: 'save'; url: string; name: string }>()
  const more = React.useRef<HTMLButtonElement>(null)
  const ask = React.useCallback((patch: Partial<typeof search>, replace = false) => void navigate({ search: (old) => ({ ...old, ...patch }), replace }), [navigate])
  const router = useRouter()
  // Somebody who comes back before the next page has loaded changes neither the
  // words nor the address the page was rendered with, so the path is watched.
  const path = useRouterState({ select: (s) => s.location.pathname })
  React.useEffect(() => {
    // The words reach the address a moment after the typing. By then a tap may
    // have left the library while the next page still loads: writing now would
    // lead back here and the tap would be lost.
    if (router.state.location.pathname !== '/') return
    if ((search.q ?? '') !== q) ask({ q: q || undefined }, true)
  }, [q, search.q, path, ask, router])

  const all = useQuery(connectionsQuery({ q: search.q, archived: search.archived }))
  const folders = useQuery(foldersQuery)
  const favorites = useQuery(favoritesQuery)
  const sessions = useQuery(sessionsQuery())
  const tree = React.useMemo(() => folderTree(folders.data ?? []), [folders.data])
  const folder = tree.find((f) => f.folder.id === search.folder)
  const pathOf = (id?: string) => tree.find((f) => f.folder.id === id)?.path
  const openOn = new Set((sessions.data ?? []).map((s) => s.connection_id))

  const known = new Set(tree.map((f) => f.folder.id))
  const list = (all.data ?? []).filter((c) => !search.tag || c.tags?.includes(search.tag))
  const plain = !search.q && !search.tag && !search.archived
  // Without a question only what is in this folder; an answer comes from everywhere.
  const here = plain ? list.filter((c) => (known.has(c.folder_id ?? '') ? c.folder_id : '') === (search.folder ?? '')) : list
  const below = plain ? tree.filter((f) => (known.has(f.folder.parent_id ?? '') ? f.folder.parent_id : '') === (search.folder ?? '')) : []
  const top = plain && !search.folder
  const recent = [...list].filter((c) => c.last_connected_at).sort((a, b) => (b.last_connected_at ?? '').localeCompare(a.last_connected_at ?? '')).slice(0, 6) // prettier-ignore
  const tags = [...new Set((all.data ?? []).flatMap((c) => c.tags ?? []))].sort()
  const count = (id: string): number => list.filter((c) => c.folder_id === id).length + tree.filter((f) => f.folder.parent_id === id).reduce((n, f) => n + count(f.folder.id), 0)

  const cards = (items: Connection[], label: string) => (
    <ul aria-label={label} className={cn(view === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(min(17rem,100%),1fr))] gap-3' : 'flex flex-col', view === 'list' && 'gap-2', view === 'compact' && 'gap-1')}>
      {items.map((c) => (
        <li key={c.id}>
          <ConnectionCard connection={c} folder={plain ? undefined : pathOf(c.folder_id)} folders={tree} open={openOn.has(c.id)} compact={view !== 'grid'} />
        </li>
      ))}
    </ul>
  )
  const create = mayCreate && (
    <Button asChild variant="primary">
      <NavLink to={`/connections/new${search.folder ? `?folder=${search.folder}` : ''}`}>
        <Plus aria-hidden="true" /> New connection
      </NavLink>
    </Button>
  )
  const editFolder = async (f: Folder) => {
    const { data, etag } = await queryClient.fetchQuery({ queryKey: ['folders', f.id], queryFn: () => api.getVersioned('/folders/{id}', { path: { id: f.id } }), staleTime: 0 })
    setDialog({ kind: 'folder', folder: data, etag })
  }
  // The view of a folder that is gone leads to the one above it. Somebody who
  // went elsewhere meanwhile stays there.
  const leaveFolder = (f: Folder) => {
    const now = router.state.location
    if (now.pathname === '/' && (now.search as typeof search).folder === f.id) ask({ folder: f.parent_id || undefined }, true)
  }
  const mayEdit = (f: Folder) => (f.shared ? meets({ permission: 'folders:manage' }) : true)

  return (
    <Page wide>
      <Page.Header
        title="Library"
        heading={folder?.path}
        actions={
          <>
            {mayQuick && (
              <Button className="max-sm:hidden" onClick={() => setDialog({ kind: 'quick' })}>
                <Zap aria-hidden="true" /> Quick connect
              </Button>
            )}
            {create}
            <DropdownMenu>
              <DropdownMenu.Trigger ref={more} asChild>
                <IconButton label="More" icon={<Ellipsis />} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {mayQuick && (
                  <DropdownMenu.Item className="sm:hidden" onSelect={() => setDialog({ kind: 'quick' })}>
                    <Zap /> Quick connect
                  </DropdownMenu.Item>
                )}
                {mayFolder && (
                  <DropdownMenu.Item onSelect={() => setDialog({ kind: 'folder' })}>
                    <FolderPlus /> New folder
                  </DropdownMenu.Item>
                )}
                {mayCreate && (
                  <DropdownMenu.Item onSelect={() => setDialog({ kind: 'import' })}>
                    <Upload /> Import
                  </DropdownMenu.Item>
                )}
                {exports.map((e) =>
                  inIosApp() ? (
                    <DropdownMenu.Item key={e.url} onSelect={() => setDialog({ kind: 'save', url: e.url, name: e.name })}>
                      <Download /> {e.label}
                    </DropdownMenu.Item>
                  ) : (
                    <DropdownMenu.Item key={e.url} asChild>
                      <a href={e.url} download={e.name}>
                        <Download /> {e.label}
                      </a>
                    </DropdownMenu.Item>
                  ),
                )}
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => ask({ archived: search.archived ? undefined : true, folder: undefined })}>
                  <Archive /> {search.archived ? 'Leave the archive' : 'Show the archive'}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu>
          </>
        }
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <SearchInput aria-label="Search connections" placeholder="Search by name, machine, tag or folder" className="w-full sm:w-80" value={text} onValueChange={setText} />
        <Segmented
          label="View"
          value={view}
          onValueChange={(v) => looks.set({ view: v })}
          options={[
            { value: 'grid', label: 'Cards', icon: <LayoutGrid />, iconOnly: true },
            { value: 'list', label: 'List', icon: <Rows3 />, iconOnly: true },
            { value: 'compact', label: 'Compact list', icon: <List />, iconOnly: true },
          ]}
        />
        {tags.slice(0, 12).map((t) => (
          <button key={t} type="button" aria-pressed={search.tag === t} onClick={() => ask({ tag: search.tag === t ? undefined : t })} className="rounded-full aria-pressed:ring-2 aria-pressed:ring-accent">
            <Chip tone={tintFor(t)}>{t}</Chip>
          </button>
        ))}
      </div>

      {all.isError ? (
        <ErrorState title="The library could not be loaded" error={all.error} onRetry={() => void all.refetch()} />
      ) : !all.data || folders.isPending ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-32 rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-8">
          {search.folder && plain && (
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => ask({ folder: folder?.folder.parent_id || undefined })}>
                <ChevronLeft aria-hidden="true" /> {pathOf(folder?.folder.parent_id) ?? 'Library'}
              </Button>
              {folder && mayEdit(folder.folder) && (
                <Button size="sm" onClick={() => void editFolder(folder.folder)}>
                  <FolderPen aria-hidden="true" /> Edit the folder
                </Button>
              )}
            </div>
          )}
          {top && !!favorites.data?.length && (
            <section aria-label="Favorites" className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <Heading level={2} size="section">
                  Favorites
                </Heading>
              </div>
              <Favorites list={favorites.data}>{(items) => cards(items, 'Favorites')}</Favorites>
            </section>
          )}
          {top && recent.length > 0 && (
            <section aria-label="Recent" className="flex flex-col gap-3">
              <Heading level={2} size="section">
                Recent
              </Heading>
              {cards(recent, 'Recent')}
            </section>
          )}
          {below.length > 0 && (
            <section aria-label="Folders" className="flex flex-col gap-3">
              <Heading level={2} size="section">
                Folders
              </Heading>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(14rem,100%),1fr))] gap-3">
                {below.map(({ folder: f }) => (
                  <li key={f.id}>
                    <button type="button" onClick={() => ask({ folder: f.id })} className="flex w-full items-center gap-3 rounded-lg border border-subtle bg-surface px-4 py-3 text-left hover:border-strong hover:bg-surface-hover">
                      <FolderIcon className="size-4 shrink-0 text-muted" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{f.name}</span>
                      <span className="tabular text-meta text-muted">{count(f.id)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {here.length > 0 ? (
            <section aria-label={search.archived ? 'Archive' : 'Connections'} className="flex flex-col gap-3">
              <Heading level={2} size="section">
                {search.archived ? 'Archive' : plain ? 'Connections' : `${here.length} found`}
              </Heading>
              {cards(here, 'Connections')}
            </section>
          ) : !plain ? (
            <EmptyState icon={MonitorUp} title={search.archived ? 'The archive is empty' : 'Nothing found'} description={search.archived ? 'Archived connections are shown here.' : 'Try other words.'} action={<Button onClick={() => (setText(''), ask({ q: undefined, tag: undefined, archived: undefined }))}>Show everything</Button>} />
          ) : (
            !below.length && !(top && list.length > 0) && <EmptyState icon={MonitorUp} title={search.folder ? 'This folder is empty' : 'No connections yet'} description={mayCreate ? 'Add the first machine, or import .rdp files.' : 'Ask an administrator to share a connection with you.'} action={create} />
          )}
        </div>
      )}
      {dialog?.kind === 'quick' && <QuickConnect onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'import' && <ImportDialog onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'save' && <SaveDialog url={dialog.url} name={dialog.name} from={more.current} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'folder' && <FolderDialog folder={dialog.folder} etag={dialog.etag} onClose={() => setDialog(undefined)} onDeleted={leaveFolder} />}
    </Page>
  )
}

/** Favorites in the person's own order, with buttons to change it that work without a mouse. */
function Favorites({ list, children }: { list: Connection[]; children: (items: Connection[]) => React.ReactNode }) {
  const [sorting, setSorting] = React.useState(false)
  const { ordered, move } = useFavoriteOrder(list)
  return (
    <>
      {sorting ? (
        <ol className="flex flex-col gap-1">
          {ordered.map((c, i) => (
            <li key={c.id} className="flex items-center gap-1 rounded-md border border-subtle bg-surface py-1 pr-1 pl-3 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <IconButton size="icon-sm" label={`Move ${c.name} forward`} icon={<ChevronLeft className="rotate-90" />} disabled={i === 0} onClick={() => move(c.id, -1)} />
              <IconButton size="icon-sm" label={`Move ${c.name} back`} icon={<ChevronRight className="rotate-90" />} disabled={i === ordered.length - 1} onClick={() => move(c.id, 1)} />
            </li>
          ))}
        </ol>
      ) : (
        children(ordered)
      )}
      {list.length > 1 && (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setSorting(!sorting)}>
          {sorting ? 'Done' : 'Change the order'}
        </Button>
      )}
    </>
  )
}
