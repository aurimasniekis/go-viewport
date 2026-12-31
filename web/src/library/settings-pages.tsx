import * as React from 'react'
import { Badge, Button, Dialog, EmptyState, Field, Input, NativeSelect, Notice, RelativeTime, SwitchRow, Text, Textarea } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { SecretInput, keepSecret, type SecretValue } from '@aurimasniekis/ts-x-ui/inputs'
import { useConfirm } from '@aurimasniekis/ts-x-ui/notifications'
import { useCan, usePermissions } from '@aurimasniekis/ts-x-ui/permissions'
import { SettingsPage } from '@aurimasniekis/ts-x-ui/settings'
import { DataTable, type Column } from '@aurimasniekis/ts-x-ui/tables'
import { useQuery } from '@tanstack/react-query'
import { IdCard, KeyRound, Pencil, Plus, ShieldCheck, ShieldOff, SlidersHorizontal, Trash2 } from 'lucide-react'
import { api, queryClient, type Schemas } from '@/api'
import { OptionFields } from './option-fields'
import { optionGroups } from './options'
import { certificatesQuery, credentialsQuery, inheritedQuery, profilesQuery, type Certificate, type Credential, type Profile } from './queries'

const fieldErrors = (e: unknown) => (e instanceof ApiError ? e.fieldErrors() : {})

function FormDialog({ title, description, size, error, busy, onClose, onSubmit, children }: { title: string; description?: string; size?: 'md' | 'lg'; error: unknown; busy: boolean; onClose: () => void; onSubmit: () => void; children: React.ReactNode }) {
  const id = React.useId()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content
        size={size}
        title={title}
        description={description}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={id} variant="primary" loading={busy}>
              Save
            </Button>
          </>
        }
      >
        <form id={id} className="flex flex-col gap-(--space-form)" autoComplete="off" onSubmit={(e) => (e.preventDefault(), onSubmit())}>
          {!!error && <Notice tone="danger">{errorMessage(error)}</Notice>}
          {children}
        </form>
      </Dialog.Content>
    </Dialog>
  )
}

// ---- Profiles ------------------------------------------------------------------

export function ProfilesPage() {
  const may = useCan('profiles:manage')
  const q = useQuery(profilesQuery)
  const confirm = useConfirm()
  const [dialog, setDialog] = React.useState<{ profile?: Profile; etag?: string }>()
  const remove = useAppMutation({ mutationFn: (p: Profile) => api.delete('/profiles/{id}', { path: { id: p.id } }), success: (_: unknown, p: Profile) => `${p.name} was deleted.`, invalidate: [['profiles']] })
  const edit = async (p: Profile) => {
    const { data, etag } = await queryClient.fetchQuery({ queryKey: ['profiles', p.id], queryFn: () => api.getVersioned('/profiles/{id}', { path: { id: p.id } }), staleTime: 0 })
    setDialog({ profile: data, etag })
  }
  const columns: Column<Profile>[] = [
    { id: 'name', header: 'Name', rowHeader: true, cell: (p) => <span className="flex flex-col"><span>{p.name}</span><span className="text-meta text-muted">{p.description}</span></span> }, // prettier-ignore
    { id: 'options', header: 'Options set', align: 'right', cell: (p) => Object.keys(p.options ?? {}).length, value: (p) => Object.keys(p.options ?? {}).length },
    { id: 'connections', header: 'Connections', align: 'right', cell: (p) => p.connections },
  ]
  const create = may && (
    <Button variant="primary" onClick={() => setDialog({})}>
      <Plus aria-hidden="true" /> New profile
    </Button>
  )
  return (
    <SettingsPage title="Connection profiles" description="Options that several connections share. A connection can still set its own." actions={create}>
      <DataTable
        label="Profiles"
        columns={columns}
        rows={q.data}
        rowId={(p) => p.id}
        rowLabel={(p) => p.name}
        error={q.error}
        onRetry={() => void q.refetch()}
        onRowClick={(p) => may && void edit(p)}
        rowActions={(p) => [
          may && { label: 'Edit', icon: <Pencil />, onSelect: () => void edit(p) },
          may && { label: 'Delete', icon: <Trash2 />, destructive: true, separated: true, onSelect: () => void confirm({ title: `Delete ${p.name}?`, description: 'No connection may use it.', tone: 'danger', confirmLabel: 'Delete' }).then((ok) => ok && remove.mutate(p)) },
        ]}
        empty={<EmptyState icon={SlidersHorizontal} title="No profiles yet" description="A profile saves setting the same options on every connection." action={create} />}
      />
      {dialog && <ProfileDialog {...dialog} onClose={() => setDialog(undefined)} />}
    </SettingsPage>
  )
}

function ProfileDialog({ profile, etag, onClose }: { profile?: Profile; etag?: string; onClose: () => void }) {
  const [draft, setDraft] = React.useState<Schemas['LibraryProfileInput']>({ name: profile?.name ?? '', description: profile?.description ?? '', options: profile?.options ?? {} })
  const inherited = useQuery(inheritedQuery())
  const save = useAppMutation({
    mutationFn: () => (profile ? api.put('/profiles/{id}', { path: { id: profile.id }, body: draft, ifMatch: etag }) : api.post('/profiles', { body: draft })),
    success: (p: Profile) => `${p.name} was saved.`,
    invalidate: [['profiles'], ['connections']],
    silentErrors: true,
    onSuccess: onClose,
  })
  const errors = fieldErrors(save.error)
  return (
    <FormDialog size="lg" title={profile ? `Profile ${profile.name}` : 'New profile'} error={save.error} busy={save.isPending} onClose={onClose} onSubmit={() => save.mutate()}>
      <Field label="Name" required error={errors.name}>
        {(p) => <Input {...p} maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
      </Field>
      <Field label="Description" error={errors.description}>
        {(p) => <Textarea {...p} maxLength={2000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}
      </Field>
      <OptionFields headings groups={optionGroups} value={draft.options ?? {}} onChange={(options) => setDraft({ ...draft, options })} inherited={inherited.data} />
    </FormDialog>
  )
}

// ---- Credentials ---------------------------------------------------------------

export function CredentialsPage() {
  const { meets } = usePermissions()
  const mayManage = useCan('credentials:manage')
  const mayOwn = useCan('credentials:personal')
  const q = useQuery(credentialsQuery)
  const confirm = useConfirm()
  const [dialog, setDialog] = React.useState<{ credential?: Credential; etag?: string }>()
  const may = (c: Credential) => (c.shared ? mayManage : true)
  const remove = useAppMutation({ mutationFn: (c: Credential) => api.delete('/credentials/{id}', { path: { id: c.id } }), success: (_: unknown, c: Credential) => `${c.name} was deleted.`, invalidate: [['credentials']] })
  const edit = async (c: Credential) => {
    const { data, etag } = await queryClient.fetchQuery({ queryKey: ['credentials', c.id], queryFn: () => api.getVersioned('/credentials/{id}', { path: { id: c.id } }), staleTime: 0 })
    setDialog({ credential: data, etag })
  }
  const columns: Column<Credential>[] = [
    { id: 'name', header: 'Name', rowHeader: true, cell: (c) => <span className="flex flex-col"><span>{c.name}</span><span className="font-mono text-meta text-muted">{c.domain ? `${c.domain}\\` : ''}{c.username}</span></span> }, // prettier-ignore
    { id: 'shared', header: 'Belongs to', cell: (c) => <Badge tone={c.shared ? 'info' : 'neutral'}>{c.shared ? 'Shared' : 'You'}</Badge> },
    { id: 'kind', header: 'Password', from: 'md', cell: (c) => (c.kind === 'external' ? 'From a file on the server' : c.has_password ? 'Stored, encrypted' : 'Asked for') },
    { id: 'connections', header: 'Connections', from: 'sm', align: 'right', cell: (c) => c.connections },
    { id: 'last_used_at', header: 'Last used', from: 'lg', align: 'right', cell: (c) => (c.last_used_at ? <RelativeTime value={c.last_used_at} /> : 'Never') },
  ]
  const create = meets({ anyPermission: ['credentials:manage', 'credentials:personal'] }) && (
    <Button variant="primary" onClick={() => setDialog({})}>
      <Plus aria-hidden="true" /> New credential
    </Button>
  )
  return (
    <SettingsPage title="Credentials" description="Accounts on the machines. A stored password is never shown again, also not to you." actions={create}>
      <DataTable
        label="Credentials"
        columns={columns}
        rows={q.data}
        rowId={(c) => c.id}
        rowLabel={(c) => c.name}
        error={q.error}
        onRetry={() => void q.refetch()}
        onRowClick={(c) => may(c) && void edit(c)}
        rowActions={(c) => [
          may(c) && { label: 'Edit', icon: <Pencil />, onSelect: () => void edit(c) },
          may(c) && { label: 'Delete', icon: <Trash2 />, destructive: true, separated: true, onSelect: () => void confirm({ title: `Delete ${c.name}?`, description: 'No connection may use it.', tone: 'danger', confirmLabel: 'Delete' }).then((ok) => ok && remove.mutate(c)) },
        ]}
        empty={<EmptyState icon={KeyRound} title="No credentials" description="Without one ViewPort asks for the password at every connection." action={create} />}
      />
      {dialog && <CredentialDialog {...dialog} mayShare={mayManage} mayOwn={mayOwn} onClose={() => setDialog(undefined)} />}
    </SettingsPage>
  )
}

function CredentialDialog({ credential, etag, mayShare, mayOwn, onClose }: { credential?: Credential; etag?: string; mayShare: boolean; mayOwn: boolean; onClose: () => void }) {
  const [shared, setShared] = React.useState(credential?.shared ?? !mayOwn)
  const [draft, setDraft] = React.useState<Schemas['LibraryCredentialInput']>({ name: credential?.name ?? '', kind: credential?.kind ?? 'password', username: credential?.username ?? '', domain: credential?.domain ?? '', reference: credential?.reference ?? '', hosts: credential?.hosts ?? [] })
  const [hosts, setHosts] = React.useState((credential?.hosts ?? []).join('\n'))
  const [secret, setSecret] = React.useState<SecretValue>(keepSecret)
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }))
  const save = useAppMutation({
    mutationFn: () => {
      const body = { ...draft, hosts: hosts.split(/[\s,]+/).filter(Boolean), ...(secret.action === 'replace' && secret.value ? { password: secret.value } : {}) }
      return credential ? api.put('/credentials/{id}', { path: { id: credential.id }, body, ifMatch: etag }) : api.post('/credentials', { query: { shared }, body })
    },
    success: (c: Credential) => `${c.name} was saved.`,
    invalidate: [['credentials']],
    silentErrors: true,
    onSuccess: onClose,
  })
  const errors = fieldErrors(save.error)
  return (
    <FormDialog title={credential ? `Credential ${credential.name}` : 'New credential'} error={save.error} busy={save.isPending} onClose={onClose} onSubmit={() => save.mutate()}>
      {!credential && mayShare && mayOwn && (
        <SwitchRow label="For shared connections, not only for you" checked={shared} onCheckedChange={(on) => (setShared(on), !on && set({ kind: 'password' }))} />
      )}
      <Field label="Name" required error={errors.name}>
        {(p) => <Input {...p} maxLength={100} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <div className="grid gap-(--space-form) sm:grid-cols-2">
        <Field label="User name" error={errors.username}>
          {(p) => <Input {...p} autoCapitalize="none" autoComplete="off" spellCheck={false} value={draft.username} onChange={(e) => set({ username: e.target.value })} />}
        </Field>
        <Field label="Domain" error={errors.domain}>
          {(p) => <Input {...p} autoComplete="off" spellCheck={false} value={draft.domain} onChange={(e) => set({ domain: e.target.value })} />}
        </Field>
      </div>
      {shared && (
        <Field label="Password comes from" error={errors.kind}>
          {(p) => (
            <NativeSelect {...p} value={draft.kind} onChange={(e) => set({ kind: e.target.value as 'password' | 'external' })}>
              <option value="password">ViewPort, encrypted</option>
              <option value="external">A file on the server</option>
            </NativeSelect>
          )}
        </Field>
      )}
      {draft.kind === 'external' ? (
        <Field label="Name of the file" hint="In the secrets directory of the server (rdp.secrets_dir)." error={errors.reference}>
          {(p) => <Input {...p} className="font-mono" value={draft.reference} onChange={(e) => set({ reference: e.target.value })} />}
        </Field>
      ) : (
        <Field label="Password" error={errors.password}>
          {(p) => <SecretInput {...p} stored={credential?.has_password ?? false} value={secret} onValueChange={setSecret} />}
        </Field>
      )}
      <Field label="Only for these machines" hint={shared ? 'One per line: names, *.example.com or networks. Without any, only who manages credentials can use it in a connection.' : 'One per line: names, *.example.com or networks. Empty: every machine you connect to.'} error={errors.hosts}>
        {(p) => <Textarea {...p} mono minRows={2} spellCheck={false} value={hosts} onChange={(e) => setHosts(e.target.value)} />}
      </Field>
    </FormDialog>
  )
}

// ---- Certificates --------------------------------------------------------------

const print = (sha: string) => sha.toUpperCase().match(/../g)?.join(':') ?? sha

export function CertificatesPage() {
  const may = useCan('certificates:trust')
  const q = useQuery(certificatesQuery)
  const confirm = useConfirm()
  const [adding, setAdding] = React.useState(false)
  const invalidate = [['certificates']]
  const trust = useAppMutation({ mutationFn: (c: Certificate) => api.post('/certificates/{id}/trust', { path: { id: c.id }, body: {} }), success: 'The certificate is trusted.', invalidate })
  const remove = useAppMutation({ mutationFn: (c: Certificate) => api.delete('/certificates/{id}', { path: { id: c.id } }), success: 'The certificate was removed.', invalidate })
  const columns: Column<Certificate>[] = [
    { id: 'host', header: 'Machine', rowHeader: true, cell: (c) => <span className="font-mono">{`${c.host}:${c.port}`}</span> },
    { id: 'trusted', header: 'State', cell: (c) => <Badge tone={c.trusted ? 'success' : 'warning'}>{c.trusted ? 'Trusted' : 'Seen, not trusted'}</Badge> },
    { id: 'subject', header: 'Issued to', from: 'lg', cell: (c) => c.subject || '–' },
    { id: 'not_after', header: 'Valid until', from: 'md', cell: (c) => (c.not_after ? new Date(c.not_after).toLocaleDateString() : '–') },
  ]
  return (
    <SettingsPage
      title="Certificates"
      description="Machines usually make their own certificate, which nobody vouches for. ViewPort sends a password only to a machine whose certificate an authority signed or somebody trusted here."
      actions={
        may && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" /> Add a fingerprint
          </Button>
        )
      }
    >
      <DataTable
        label="Certificates"
        columns={columns}
        rows={q.data}
        rowId={(c) => c.id}
        rowLabel={(c) => c.host}
        error={q.error}
        onRetry={() => void q.refetch()}
        renderExpanded={(c) => (
          <div className="flex flex-col gap-1">
            <Text size="meta" mono className="break-all">
              SHA-256 {print(c.sha256)}
            </Text>
            <Text size="meta" tone="muted">
              {c.issuer && `Issued by ${c.issuer}. `}
              {c.trusted ? <>Trusted <RelativeTime value={c.trusted_at} />{c.trusted_by && ` by ${c.trusted_by}`}.</> : <>Seen <RelativeTime value={c.seen_at} />.</>}
            </Text>
          </div>
        )}
        rowActions={(c) => [
          may && !c.trusted && { label: 'Trust', icon: <ShieldCheck />, onSelect: () => void confirm({ title: `Trust the certificate of ${c.host}?`, description: `Compare it with the machine first. SHA-256 ${print(c.sha256)}`, confirmLabel: 'Trust' }).then((ok) => ok && trust.mutate(c)) },
          may && { label: c.trusted ? 'Trust no longer' : 'Forget', icon: <ShieldOff />, destructive: true, onSelect: () => void confirm({ title: c.trusted ? `Trust ${c.host} no longer?` : `Forget the certificate of ${c.host}?`, description: 'Sessions that are open go on. The next one asks again.', tone: 'danger', confirmLabel: 'Remove' }).then((ok) => ok && remove.mutate(c)) },
        ]}
        empty={<EmptyState icon={IdCard} title="No certificates yet" description="A machine whose certificate is not trusted appears here after the first try to connect." />}
      />
      {adding && <CertificateDialog onClose={() => setAdding(false)} />}
    </SettingsPage>
  )
}

function CertificateDialog({ onClose }: { onClose: () => void }) {
  const [draft, setDraft] = React.useState({ host: '', port: 3389, sha256: '' })
  const save = useAppMutation({ mutationFn: () => api.post('/certificates', { body: draft }), success: 'The certificate is trusted.', invalidate: [['certificates']], silentErrors: true, onSuccess: onClose })
  const errors = fieldErrors(save.error)
  return (
    <FormDialog title="Trust a fingerprint" description="On Windows: Get-ChildItem 'Cert:\LocalMachine\Remote Desktop' | % { $_.GetCertHashString('SHA256') }" error={save.error} busy={save.isPending} onClose={onClose} onSubmit={() => save.mutate()}>
      <Field label="Machine" required error={errors.host} hint="As the connection names it.">
        {(p) => <Input {...p} className="font-mono" spellCheck={false} value={draft.host} onChange={(e) => setDraft({ ...draft, host: e.target.value })} />}
      </Field>
      <Field label="Port" error={errors.port}>
        {(p) => <Input {...p} inputMode="numeric" value={draft.port} onChange={(e) => setDraft({ ...draft, port: Number(e.target.value.replace(/\D/g, '')) })} />}
      </Field>
      <Field label="SHA-256 fingerprint" required error={errors.sha256}>
        {(p) => <Textarea {...p} mono minRows={2} spellCheck={false} value={draft.sha256} onChange={(e) => setDraft({ ...draft, sha256: e.target.value })} />}
      </Field>
    </FormDialog>
  )
}
