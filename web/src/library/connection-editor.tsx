import * as React from 'react'
import { Button, Field, Input, NativeSelect, Notice, SwitchRow, Tabs, Textarea, Badge } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { TagsInput } from '@aurimasniekis/ts-x-ui/inputs'
import { UnsavedChangesGuard } from '@aurimasniekis/ts-x-ui/navigation'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { AccessField } from './access-field'
import { AddressesField } from './addresses-field'
import { clashes, merge, same } from './draft'
import { OptionFields } from './option-fields'
import { groupsOf, optionGroups } from './options'
import { connectionQuery, credentialsQuery, foldersQuery, folderTree, inheritedQuery, profilesQuery, type Connection, type ConnectionInput } from './queries'

const tabs: [id: string, label: string][] = [
  ['general', 'General'], ['credentials', 'Credentials'], ['display', 'Display'], ['quality', 'Quality'], ['input', 'Keyboard & mouse'], ['touch', 'Touch'], ['clipboard', 'Clipboard'], ['files', 'Files'], ['audio', 'Audio'], ['security', 'Security'], ['advanced', 'Advanced'],
] // prettier-ignore
const general = ['name', 'description', 'host', 'fallback_hosts', 'port', 'folder_id', 'profile_id', 'tags', 'access', 'archived']
const signIn = ['credential_id', 'username', 'domain']

/** The fields by the words the form uses for them, in its order. */
const labels: Record<string, string> = {
  name: 'Name', host: 'Machine and addresses', port: 'Port', folder_id: 'Folder', profile_id: 'Profile', tags: 'Tags', access: 'Who sees it', description: 'Description', archived: 'Archived',
  credential_id: 'Sign in with', username: 'User name to offer', domain: 'Domain',
  ...Object.fromEntries(optionGroups.flatMap((g) => g.fields.map((f) => [`options.${f.name}`, f.label]))),
} // prettier-ignore
const inWords = (names: string[]) => Object.keys(labels).filter((k) => names.includes(k)).map((k) => labels[k]).join(', ') // prettier-ignore

export const emptyConnection: ConnectionInput = { name: '', host: '', port: 3389, tags: [], access: [], options: {} }

export const inputOf = ({ name, description, host, fallback_hosts, port, folder_id, profile_id, credential_id, username, domain, tags, access, options, archived }: Connection): ConnectionInput => ({ name, description, host, fallback_hosts: fallback_hosts ?? [], port, folder_id, profile_id, credential_id, username, domain, tags: tags ?? [], access: access ?? [], options, archived })

/**
 * Creates a connection, or changes one. Every tab belongs to one form. A version
 * newer than the one being edited is taken over as long as nothing was typed;
 * after that the person chooses. onSaved is told of a new connection only; a
 * changed one stays in the form.
 */
export function ConnectionEditor({ connection, etag, initial = emptyConnection, shared: startShared, onSaved, onCancel }: { connection?: Connection; etag?: string; initial?: ConnectionInput; shared?: boolean; onSaved?: (c: Connection) => void; onCancel: () => void }) {
  const mayShare = useCan('connections:write')
  const mayOwn = useCan('connections:personal')
  const qc = useQueryClient()
  // What the form started from: a save names this version.
  const versionOf = (c: Connection, etag = '') => ({ input: inputOf(c), etag, version: c.version })
  const [base, setBase] = React.useState(() => (connection ? versionOf(connection, etag) : { input: initial, etag: '', version: 0 }))
  const [draft, setDraft] = React.useState(base.input)
  const [shared, setShared] = React.useState(connection?.shared ?? (mayShare && (startShared ?? !mayOwn)))
  const [tab, setTab] = React.useState('general')
  const [done, setDone] = React.useState<Connection>()
  const set = (patch: Partial<ConnectionInput>) => setDraft((d) => ({ ...d, ...patch }))
  const folders = useQuery(foldersQuery)
  const profiles = useQuery(profilesQuery)
  const credentials = useQuery(credentialsQuery)
  const inherited = useQuery(inheritedQuery(draft.profile_id, draft.folder_id))
  // How the reading of the connection goes: the page does that.
  const reading = useQuery({ ...connectionQuery(connection?.id ?? ''), enabled: false })
  // A row that was left empty is not an address.
  const body = (d: ConnectionInput) => ({ ...d, fallback_hosts: (d.fallback_hosts ?? []).filter((h) => h.trim()) })
  const save = useAppMutation({
    mutationFn: async ({ sent, from }: { sent: ConnectionInput; from: typeof base }) => {
      if (!connection) return api.post('/connections', { query: { shared }, body: body(sent) })
      const saved = await api.putVersioned('/connections/{id}', { path: { id: connection.id }, body: body(sent), ifMatch: from.etag })
      // The next save starts from this answer, also when reading it again is slow or fails.
      const { queryKey } = connectionQuery(connection.id)
      await qc.cancelQueries({ queryKey })
      qc.setQueryData(queryKey, saved)
      setBase(versionOf(saved.data, saved.etag))
      setDraft((now) => merge(sent, now, inputOf(saved.data)))
      return saved.data
    },
    success: (c: Connection) => `${c.name} was saved.`,
    invalidate: [['connections']],
    silentErrors: true,
    onSuccess: connection ? undefined : setDone,
    onError: (e) => {
      // Fetch what the others saved, for the choice.
      if (connection && e instanceof ApiError && e.status === 412) void qc.invalidateQueries({ queryKey: connectionQuery(connection.id).queryKey })
      // Lead to the tab with the first problem, or nobody finds it.
      const names = e instanceof ApiError ? Object.keys(e.fieldErrors()) : []
      const at = names.map(tabOf).find(Boolean)
      if (at) setTab(at)
    },
  })
  // The save whose error is about a form that was replaced meanwhile.
  const [answered, setAnswered] = React.useState(0)
  const error = save.submittedAt === answered ? null : save.error
  const errors = error instanceof ApiError ? error.fieldErrors() : {}
  const optionErrors = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k.replace(/^options\./, ''), v]))
  // A list can have more than one problem; errors has only the first.
  const listErrors = (name: string) => (error instanceof ApiError ? error.fields.filter((f) => f.field.replace(/^body\./, '').startsWith(name)).map((f) => f.message) : [])
  const dirty = !done && !same(draft, base.input)
  // While saving, the newer version is our own.
  const newer = connection && !save.isPending && connection.version > base.version ? versionOf(connection, etag) : undefined
  const take = (next: typeof base, input = next.input) => {
    setBase(next)
    setDraft(input)
  }
  if (newer && (!dirty || same(newer.input, draft))) {
    take(newer)
    setAnswered(save.submittedAt)
  }
  const choosing = !!newer && dirty
  const both = choosing ? inWords(clashes(base.input, draft, newer.input)) : ''
  const refused = error instanceof ApiError && error.status === 412
  // A refusal is answered once the form has moved on from the version it named.
  const failed = !!error && !newer && (!refused || save.variables?.from.version === base.version)
  const form = React.useRef<HTMLFormElement>(null)
  const submit = React.useRef<HTMLButtonElement>(null)
  const noticeId = React.useId()
  const bar = React.useRef<HTMLDivElement>(null)
  // The bar lies over the end of the window. A field that gets the focus has to
  // stop above it, and the bar grows with the notice.
  React.useEffect(() => {
    const el = bar.current!
    const page = document.documentElement
    // Its distance from the end of the window is the tab bar of phones.
    const keep = () => (page.style.scrollPaddingBottom = `${el.offsetHeight + (parseFloat(getComputedStyle(el).bottom) || 0)}px`)
    const observer = new ResizeObserver(keep)
    observer.observe(el, { box: 'border-box' })
    window.addEventListener('resize', keep)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', keep)
      page.style.scrollPaddingBottom = ''
    }
  }, [])
  // The button that was pressed goes away; without this the focus is lost.
  const focus = (to: React.RefObject<HTMLElement | null>) => requestAnimationFrame(() => to.current?.focus({ preventScroll: true }))
  const saved = React.useEffectEvent((c: Connection) => onSaved?.(c))
  // Leaving the page has to wait until nothing guards it any more.
  React.useEffect(() => {
    if (done) saved(done)
  }, [done])
  const bad = new Set(Object.keys(errors).map(tabOf))
  const own = (credentials.data ?? []).filter((c) => c.shared || !shared)
  const chosen = own.find((c) => c.id === draft.credential_id)

  return (
    <form
      ref={form}
      tabIndex={-1}
      aria-label="Connection"
      className="flex flex-col gap-(--space-section) outline-none"
      // Safari does not heed the padding of the page when Tab moves the focus.
      onFocus={({ target: el, currentTarget }) => {
        const over = bar.current!
        if (el !== currentTarget && !over.contains(el) && el.getBoundingClientRect().bottom > over.getBoundingClientRect().top) el.scrollIntoView({ block: 'nearest' })
      }}
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({ sent: draft, from: base })
      }}
    >
      <UnsavedChangesGuard when={dirty} />
      {failed && (
        <Notice
          tone="danger"
          icon
          actions={
            refused && reading.isError && reading.fetchStatus === 'idle' ? (
              <Button
                size="sm"
                onClick={() => {
                  void reading.refetch()
                  focus(form)
                }}
              >
                Try again
              </Button>
            ) : undefined
          }
        >
          {!refused
            ? errorMessage(error)
            : `The connection was changed while you were editing, so nothing was saved. ${reading.fetchStatus === 'paused' ? 'The new version is loaded when the network is back. What you typed is still here.' : reading.isFetching ? 'The new version is being loaded.' : reading.isError ? 'The new version could not be loaded. What you typed is still here.' : 'Save again.'}`}
        </Notice>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <Tabs.List aria-label="Parts of the connection">
          {tabs.map(([id, label]) => (
            <Tabs.Trigger key={id} value={id}>
              {label}
              {bad.has(id) && <Badge tone="danger">!</Badge>}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="general" className="pt-5">
          <div className="grid gap-(--space-form) sm:grid-cols-2">
            <Field label="Name" required error={errors.name}>
              {(p) => <Input {...p} maxLength={100} autoComplete="off" value={draft.name} onChange={(e) => set({ name: e.target.value })} />}
            </Field>
            <AddressesField host={draft.host} others={draft.fallback_hosts ?? []} port={draft.port} onChange={set} errors={{ host: errors.host, port: errors.port, others: listErrors('fallback_hosts'), credential: errors.credential_id }} />
            <Field label="Folder" error={errors.folder_id}>
              {(p) => (
                <NativeSelect {...p} value={draft.folder_id ?? ''} onChange={(e) => set({ folder_id: e.target.value })}>
                  <option value="">None</option>
                  {folderTree((folders.data ?? []).filter((f) => f.shared === shared)).map(({ folder, path }) => (
                    <option key={folder.id} value={folder.id}>
                      {path}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label="Profile" hint="Options that several connections share." error={errors.profile_id}>
              {(p) => (
                <NativeSelect {...p} value={draft.profile_id ?? ''} onChange={(e) => set({ profile_id: e.target.value })}>
                  <option value="">None</option>
                  {profiles.data?.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label="Tags" hint="Lower-case letters, digits and dashes." error={errors.tags}>
              {(p) => <TagsInput {...p} value={draft.tags ?? []} onValueChange={(tags) => set({ tags })} normalize={(t) => t.trim().toLowerCase().replace(/\s+/g, '-') || undefined} />}
            </Field>
            {shared && <AccessField value={draft.access ?? []} onChange={(access) => set({ access })} error={errors.access} empty="Empty: who sees the folder. Without a folder: everybody." />}
            <div className="sm:col-span-2">
              <Field label="Description" error={errors.description}>
                {(p) => <Textarea {...p} maxLength={2000} value={draft.description ?? ''} onChange={(e) => set({ description: e.target.value })} />}
              </Field>
            </div>
            {!connection && mayShare && mayOwn && (
              <SwitchRow label="Share it with others" checked={shared} onCheckedChange={(on) => (setShared(on), set({ folder_id: '', credential_id: '', access: [] }))} />
            )}
            {connection && (
              <SwitchRow label="Archived: kept, but not shown in the library" checked={draft.archived ?? false} onCheckedChange={(archived) => set({ archived })} />
            )}
          </div>
        </Tabs.Content>
        <Tabs.Content value="credentials" className="pt-5">
          <div className="grid gap-(--space-form) sm:grid-cols-2">
            <Field label="Sign in with" hint={shared ? 'A shared connection can use shared credentials. Without one everybody signs in with their own.' : 'Save credentials under Settings, Credentials.'} error={errors.credential_id}>
              {(p) => (
                <NativeSelect {...p} value={draft.credential_id ?? ''} onChange={(e) => set({ credential_id: e.target.value })}>
                  <option value="">Ask at every connection</option>
                  {own.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.username ? ` (${c.domain ? `${c.domain}\\` : ''}${c.username})` : ''}
                    </option>
                  ))}
                  {draft.credential_id && !chosen && <option value={draft.credential_id}>A credential you may not see</option>}
                </NativeSelect>
              )}
            </Field>
            {!draft.credential_id && (
              <>
                <Field label="User name to offer" error={errors.username}>
                  {(p) => <Input {...p} autoCapitalize="none" autoComplete="off" spellCheck={false} value={draft.username ?? ''} onChange={(e) => set({ username: e.target.value })} />}
                </Field>
                <Field label="Domain" error={errors.domain}>
                  {(p) => <Input {...p} autoComplete="off" spellCheck={false} value={draft.domain ?? ''} onChange={(e) => set({ domain: e.target.value })} />}
                </Field>
              </>
            )}
          </div>
        </Tabs.Content>
        {optionGroups
          .filter((g) => tabs.some(([id]) => id === g.id))
          .map((g) => (
            <Tabs.Content key={g.id} value={g.id} className="pt-5">
              <OptionFields headings={g.id === 'advanced'} groups={groupsOf(g.id === 'advanced' ? ['advanced', 'toolbar'] : [g.id])} value={draft.options ?? {}} onChange={(options) => set({ options })} inherited={inherited.data} errors={optionErrors} />
            </Tabs.Content>
          ))}
      </Tabs>
      {/* Above the tab bar of phones, and clear of the home indicator. */}
      <div ref={bar} className="sticky bottom-[calc(var(--tabbar-height,0px)+env(safe-area-inset-bottom))] z-10 flex flex-col gap-3 border-t border-subtle bg-canvas py-3 md:bottom-0 md:pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {choosing && (
          // Next to Save, which is where somebody is who is about to press it.
          <Notice tone="warning" icon role="alert" id={noticeId}>
            <p>The connection was changed while you were editing. Nothing you typed is saved yet. You can keep your changes on top of the new version and then save, or drop them.</p>
            {both && <p>Changed both here and in the new version: {both}. Keeping your changes replaces the new version there.</p>}
            <p>Choose one of them to save again.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  take(newer, merge(base.input, draft, newer.input))
                  focus(submit)
                }}
              >
                Keep my changes
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  take(newer)
                  save.reset()
                  focus(form)
                }}
              >
                Use the new version
              </Button>
            </div>
          </Notice>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button ref={submit} type="submit" variant="primary" loading={save.isPending} disabled={choosing} aria-describedby={choosing ? noticeId : undefined}>
            {connection ? 'Save' : 'Create'}
          </Button>
        </div>
      </div>
    </form>
  )
}

function tabOf(field: string): string | undefined {
  const name = field.replace(/^options\./, '').replace(/[.[].*$/, '')
  if (general.includes(name)) return 'general'
  if (signIn.includes(name)) return 'credentials'
  const g = optionGroups.find((x) => x.fields.some((f) => f.name === name))?.id
  return g === 'toolbar' ? 'advanced' : g
}
