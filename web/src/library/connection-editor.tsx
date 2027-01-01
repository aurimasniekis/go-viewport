import * as React from 'react'
import { Button, Field, Input, NativeSelect, Notice, SwitchRow, Tabs, Textarea, Badge } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { TagsInput } from '@aurimasniekis/ts-x-ui/inputs'
import { UnsavedChangesGuard } from '@aurimasniekis/ts-x-ui/navigation'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api'
import { AccessField } from './access-field'
import { AddressesField } from './addresses-field'
import { OptionFields } from './option-fields'
import { groupsOf, optionGroups } from './options'
import { credentialsQuery, foldersQuery, folderTree, inheritedQuery, profilesQuery, type Connection, type ConnectionInput } from './queries'

const tabs: [id: string, label: string][] = [
  ['general', 'General'], ['credentials', 'Credentials'], ['display', 'Display'], ['quality', 'Quality'], ['input', 'Keyboard & mouse'], ['touch', 'Touch'], ['clipboard', 'Clipboard'], ['files', 'Files'], ['audio', 'Audio'], ['security', 'Security'], ['advanced', 'Advanced'],
] // prettier-ignore
const general = ['name', 'description', 'host', 'fallback_hosts', 'port', 'folder_id', 'profile_id', 'tags', 'access', 'archived']
const signIn = ['credential_id', 'username', 'domain']

export const emptyConnection: ConnectionInput = { name: '', host: '', port: 3389, tags: [], access: [], options: {} }

export const inputOf = ({ name, description, host, fallback_hosts, port, folder_id, profile_id, credential_id, username, domain, tags, access, options, archived }: Connection): ConnectionInput => ({ name, description, host, fallback_hosts: fallback_hosts ?? [], port, folder_id, profile_id, credential_id, username, domain, tags: tags ?? [], access: access ?? [], options, archived })

/** Creates a connection, or changes the given version of one. Every tab belongs to one form. */
export function ConnectionEditor({ connection, etag, initial = emptyConnection, shared: startShared, onSaved, onCancel }: { connection?: Connection; etag?: string; initial?: ConnectionInput; shared?: boolean; onSaved: (c: Connection) => void; onCancel: () => void }) {
  const mayShare = useCan('connections:write')
  const mayOwn = useCan('connections:personal')
  const [draft, setDraft] = React.useState<ConnectionInput>(() => (connection ? inputOf(connection) : initial))
  const [first] = React.useState(() => JSON.stringify(draft))
  const [shared, setShared] = React.useState(connection?.shared ?? (mayShare && (startShared ?? !mayOwn)))
  const [tab, setTab] = React.useState('general')
  const [done, setDone] = React.useState<Connection>()
  const set = (patch: Partial<ConnectionInput>) => setDraft((d) => ({ ...d, ...patch }))
  const folders = useQuery(foldersQuery)
  const profiles = useQuery(profilesQuery)
  const credentials = useQuery(credentialsQuery)
  const inherited = useQuery(inheritedQuery(draft.profile_id, draft.folder_id))
  // A row that was left empty is not an address.
  const body = () => ({ ...draft, fallback_hosts: (draft.fallback_hosts ?? []).filter((h) => h.trim()) })
  const save = useAppMutation({
    mutationFn: () => (connection ? api.put('/connections/{id}', { path: { id: connection.id }, body: body(), ifMatch: etag }) : api.post('/connections', { query: { shared }, body: body() })),
    success: (c: Connection) => `${c.name} was saved.`,
    invalidate: [['connections']],
    silentErrors: true,
    onSuccess: setDone,
    onError: (e) => {
      // Lead to the tab with the first problem, or nobody finds it.
      const names = e instanceof ApiError ? Object.keys(e.fieldErrors()) : []
      const at = names.map(tabOf).find(Boolean)
      if (at) setTab(at)
    },
  })
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {}
  const optionErrors = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k.replace(/^options\./, ''), v]))
  // A list can have more than one problem; errors has only the first.
  const listErrors = (name: string) => (save.error instanceof ApiError ? save.error.fields.filter((f) => f.field.replace(/^body\./, '').startsWith(name)).map((f) => f.message) : [])
  const dirty = !done && JSON.stringify(draft) !== first
  const saved = React.useEffectEvent(onSaved)
  // Leaving the page has to wait until nothing guards it any more.
  React.useEffect(() => {
    if (done) saved(done)
  }, [done])
  const bad = new Set(Object.keys(errors).map(tabOf))
  const own = (credentials.data ?? []).filter((c) => c.shared || !shared)
  const chosen = own.find((c) => c.id === draft.credential_id)

  return (
    <form
      className="flex flex-col gap-(--space-section)"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <UnsavedChangesGuard when={dirty} />
      {save.isError && (
        <Notice tone="danger" icon>
          {save.error instanceof ApiError && save.error.status === 412 ? 'Somebody else changed the connection in the meantime. Reload the page to see their version.' : errorMessage(save.error)}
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
      <div className="sticky bottom-0 flex justify-end gap-2 border-t border-subtle bg-app py-3">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          {connection ? 'Save' : 'Create'}
        </Button>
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
