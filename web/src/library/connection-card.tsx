import * as React from 'react'
import { Chip, cn, DropdownMenu, IconButton, RelativeTime, Text, tintFor } from '@aurimasniekis/ts-x-ui'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { inIosApp } from '@/install/browser'
import { SaveDialog } from '@/session/save'
import { Archive, ArchiveRestore, CopyPlus, Download, Ellipsis, ExternalLink, FolderInput, Link2, Monitor, MonitorDown, Pencil, Star, Trash2, UsersRound } from 'lucide-react'
import { useConnectionActions, type Removal } from './actions'
import { machine, type Connection, type Folder } from './queries'

/** One connection as a card or, compact, as a line. The whole of it connects. */
export function ConnectionCard({ connection: c, folder, folders, open, compact }: { connection: Connection; folder?: string; folders: { folder: Folder; path: string }[]; open: boolean; compact?: boolean }) {
  const act = useConnectionActions()
  return (
    <article className={cn('group relative flex rounded-lg border border-subtle bg-surface transition-colors focus-within:border-strong hover:border-strong hover:bg-surface-hover', compact ? 'items-center gap-3 px-3 py-2' : 'flex-col gap-3 p-4')}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={cn('flex shrink-0 items-center justify-center rounded-md', compact ? 'size-7' : 'size-9', open ? 'bg-success-soft text-success-fg' : 'bg-elevated text-secondary')}>
          <Monitor className="size-4" aria-hidden="true" />
        </span>
        <div className={cn('min-w-0 flex-1', compact && 'flex items-baseline gap-3')}>
          <h3 className="truncate text-[13px] font-semibold">
            {/* The link covers the card; the buttons lie above it. */}
            <NavLink to={`/connect/${c.id}`} className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-accent">
              {c.name}
            </NavLink>
          </h3>
          <Text size="meta" tone="muted" mono truncate>
            {machine(c)}
          </Text>
        </div>
      </div>
      {!compact && (
        <div className="flex min-h-5 flex-wrap items-center gap-1.5">
          {open && <Chip tone="success">Open</Chip>}
          {c.shared && <UsersRound className="size-3.5 text-muted" aria-label="Shared" />}
          {folder && (
            <Text as="span" size="meta" tone="muted" truncate>
              {folder}
            </Text>
          )}
          {c.tags?.map((t) => (
            <Chip key={t} tone={tintFor(t)}>
              {t}
            </Chip>
          ))}
        </div>
      )}
      <div className={cn('flex items-center gap-1', compact ? 'shrink-0' : 'justify-between')}>
        <Text as="span" size="meta" tone="muted" className={cn(compact && 'max-sm:hidden')}>
          {c.last_connected_at ? <RelativeTime value={c.last_connected_at} /> : 'Never used'}
        </Text>
        <span className="relative z-10 flex items-center">
          <IconButton size="icon-sm" label={c.favorite ? `Remove ${c.name} from the favorites` : `Add ${c.name} to the favorites`} aria-pressed={c.favorite} icon={<Star className={cn(c.favorite && 'fill-current text-warning-fg')} />} onClick={() => act.favorite(c)} />
          <ConnectionMenu connection={c} folders={folders} />
        </span>
      </div>
    </article>
  )
}

export function ConnectionMenu({ connection: c, folders, trigger, removal }: { connection: Connection; folders: { folder: Folder; path: string }[]; trigger?: React.ReactElement; removal?: Removal }) {
  const act = useConnectionActions()
  const targets = folders.filter((f) => f.folder.shared === c.shared && f.folder.id !== c.folder_id)
  const opener = React.useRef<HTMLButtonElement>(null)
  const [saving, setSaving] = React.useState<HTMLElement | null>()
  const rdp = `/api/v1/connections/${c.id}/rdp`
  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger ref={opener} asChild>{trigger ?? <IconButton size="icon-sm" label={`Actions for ${c.name}`} icon={<Ellipsis />} />}</DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item onSelect={() => act.connect(c)}>
            <Monitor /> Connect
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => act.openInTab(c)}>
            <ExternalLink /> Connect in a new tab
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => act.copyLink(c)}>
            <Link2 /> Copy the link
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => act.install(c)}>
            <MonitorDown /> Install as an app
          </DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item asChild>
            <NavLink to={`/connections/${c.id}`}>
              <Pencil /> {c.editable ? 'Edit' : 'Details'}
            </NavLink>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild>
            <NavLink to={`/connections/new?from=${c.id}`}>
              <CopyPlus /> Duplicate
            </NavLink>
          </DropdownMenu.Item>
          {c.editable && (targets.length > 0 || c.folder_id) && (
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger>
                <FolderInput /> Move to
              </DropdownMenu.SubTrigger>
              <DropdownMenu.SubContent>
                {c.folder_id && <DropdownMenu.Item onSelect={() => act.move(c, '')}>No folder</DropdownMenu.Item>}
                {targets.map((t) => (
                  <DropdownMenu.Item key={t.folder.id} onSelect={() => act.move(c, t.folder.id)}>
                    {t.path}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.SubContent>
            </DropdownMenu.Sub>
          )}
          {inIosApp() ? (
            <DropdownMenu.Item onSelect={() => setSaving(opener.current)}>
              <Download /> Save as an .rdp file
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item asChild>
              <a href={rdp} download>
                <Download /> Save as an .rdp file
              </a>
            </DropdownMenu.Item>
          )}
          {c.editable && (
            <>
              <DropdownMenu.Item onSelect={() => act.archive(c)}>{c.archived ? <><ArchiveRestore /> Take out of the archive</> : <><Archive /> Archive</>}</DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item destructive onSelect={() => void act.remove(c, removal)}>
                <Trash2 /> Delete
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
      {/* The name as the server gives it to a download. */}
      {saving !== undefined && <SaveDialog url={rdp} name={`${c.name.replace(/[^a-zA-Z0-9 _-]/gu, '-')}.rdp`} from={saving} onClose={() => setSaving(undefined)} />}
    </>
  )
}
