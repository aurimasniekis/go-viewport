import * as React from 'react'
import { Button, Card, Code, KVList, Spinner, Text } from '@aurimasniekis/ts-x-ui'
import { errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, MonitorOff, ShieldAlert } from 'lucide-react'
import { api } from '@/api'
import type { DesktopClient, State } from '@/desktop/client'
import { statusQuery } from '@/library/queries'
import { appConnection, homePath, setClosedByHand } from './address'
import { endText, problemText, progressText } from './problems'
import { SignInForm } from './sign-in-form'

/** What covers the desktop while there is none, or none that is current. */
export function ConnectionOverlay({ client, state, onClose }: { client: DesktopClient | undefined; state: State; onClose: () => void }) {
  const s = state.session
  if (state.link === 'closed')
    switch (state.closed) {
      case 'replaced':
        return (
          <Panel icon={MonitorOff} title="The session is open in another window" text="Only one window can show it at a time.">
            <Button variant="primary" onClick={() => client?.attach()}>
              Show it here
            </Button>
            <Button onClick={onClose}>Close</Button>
          </Panel>
        )
      case 'signed_out':
        return (
          <Panel icon={MonitorOff} title="You were signed out" text="Sign in again to go back to the session. It goes on for a moment.">
            <Button variant="primary" onClick={() => location.reload()}>
              Sign in
            </Button>
          </Panel>
        )
      default:
        return (
          <Panel icon={MonitorOff} title="The session has ended" text={state.closed === 'gone' && !s ? 'It is not there any more.' : endText(s)}>
            {s?.connection_id && (
              <Button asChild variant="primary">
                <NavLink
                  to={appConnection() ? homePath() : `/connect/${s.connection_id}`}
                  onClick={() => {
                    onClose()
                    setClosedByHand(false)
                  }}
                >
                  Connect again
                </NavLink>
              </Button>
            )}
            <Button onClick={onClose}>{leave()}</Button>
          </Panel>
        )
    }
  if (state.link === 'waiting') return <Banner text={state.attempt > 2 ? 'No connection to ViewPort. Trying again…' : 'Reconnecting to ViewPort…'} action={state.attempt > 2 ? { label: 'Try now', run: () => client?.attach() } : undefined} dim />
  if (s?.state === 'reconnecting') return <Banner text={`The line to ${s.name || s.host} broke. Reconnecting${s.attempt ? ` (${s.attempt})` : ''}…${s.hosts ? ` Trying ${s.host}.` : ''}`} action={{ label: 'Disconnect', run: () => void api.delete('/sessions/{id}', { path: { id: s.id } }) }} dim />
  if (s?.state === 'failed') return <Problem key={s.version} state={state} onClose={onClose} />
  if (!state.picture)
    return (
      <Cover>
        <div role="status" className="flex flex-col items-center gap-3 text-[#fff]">
          <Spinner size={28} className="text-[#fff]" label="" />
          <span>{progressText(state)}</span>
          <Button size="sm" onClick={() => (s ? void api.delete('/sessions/{id}', { path: { id: s.id } }).then(onClose) : onClose())}>
            Cancel
          </Button>
        </div>
      </Cover>
    )
  return null
}

// An app closes to its own page; the library is not part of it.
const leave = () => (appConnection() ? 'Close' : 'Back to the library')

const Cover = ({ children, clear }: { children: React.ReactNode; clear?: boolean }) => <div className={`absolute inset-0 z-20 flex items-center justify-center overflow-y-auto p-4 ${clear ? 'bg-[#000]/50' : 'bg-[#0a0a0a]'}`}>{children}</div>

function Panel({ icon: Icon, title, text, children }: { icon: React.ElementType; title: string; text: string; children: React.ReactNode }) {
  return (
    <Cover clear>
      <Card className="w-full max-w-md" role="alertdialog" aria-label={title}>
        <Card.Content className="flex flex-col items-center gap-3 text-center">
          <Icon className="size-8 text-muted" aria-hidden="true" />
          <Text className="font-semibold">{title}</Text>
          <Text tone="secondary">{text}</Text>
          <div className="flex flex-wrap justify-center gap-2">{children}</div>
        </Card.Content>
      </Card>
    </Cover>
  )
}

function Banner({ text, action, dim }: { text: string; action?: { label: string; run: () => void }; dim?: boolean }) {
  return (
    <div className={`absolute inset-0 z-20 flex items-start justify-center p-4 ${dim ? 'bg-[#000]/40' : ''}`}>
      <div role="status" className="mt-16 flex items-center gap-3 rounded-lg border border-subtle bg-dialog px-4 py-3 shadow-float">
        <Spinner size={16} label="" />
        <Text>{text}</Text>
        {action && (
          <Button size="sm" onClick={action.run}>
            {action.label}
          </Button>
        )}
      </div>
    </div>
  )
}

function Problem({ state, onClose }: { state: State; onClose: () => void }) {
  const s = state.session!
  const p = s.problem
  const [title, advice] = problemText(p?.class, !!s.hosts && p?.message.startsWith('None of the '))
  const status = useQuery({ ...statusQuery(s.connection_id), enabled: !!s.connection_id && !!p?.retry, staleTime: 0 })
  const missing = status.data?.saved_login_missing ?? []
  const [entering, setEntering] = React.useState(false)
  const mayTrust = useCan('certificates:trust')
  const retry = useAppMutation({ mutationFn: (body: { username: string; domain: string; password?: string; remember?: boolean }) => api.post('/sessions/{id}/retry', { path: { id: s.id }, body }), silentErrors: true })
  const again = () => retry.mutate({ username: '', domain: '' })
  const cert = p?.certificate
  const trust = useAppMutation({
    mutationFn: () => api.post('/certificates/{id}/trust', { path: { id: cert!.id }, body: { replace: p?.class === 'certificate_changed' } }),
    silentErrors: true,
    invalidate: [['certificates']],
    onSuccess: again,
  })
  const failed = retry.error ?? trust.error
  const signIn = p?.class === 'authentication' || p?.class === 'account'
  return (
    <Cover>
      <Card className="w-full max-w-lg" role="alertdialog" aria-label={title}>
        <Card.Content className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            {cert ? <ShieldAlert className="size-6 shrink-0 text-warning-fg" aria-hidden="true" /> : <CircleAlert className="size-6 shrink-0 text-danger-fg" aria-hidden="true" />}
            <div className="min-w-0">
              <Text className="font-semibold">{title}</Text>
              <Text tone="secondary">{advice}</Text>
            </div>
          </div>
          {p?.message && (
            <Text size="meta" tone="muted" className="break-words">
              {p.message}
            </Text>
          )}
          {cert && (
            <KVList
              items={[
                { label: 'Machine', value: `${cert.host}:${cert.port}`, mono: true },
                { label: 'Issued to', value: cert.subject || '–' },
                { label: 'Issued by', value: cert.issuer || '–' },
                { label: 'Valid until', value: cert.not_after ? new Date(cert.not_after).toLocaleDateString() : '–' },
                { label: 'SHA-256', value: <Code className="break-all">{cert.sha256.toUpperCase().match(/../g)?.join(':')}</Code> },
              ]}
            />
          )}
          {failed && (
            <Text tone="danger" role="alert">
              {errorMessage(failed)}
            </Text>
          )}
          {cert && s.hosts && <Text tone="secondary">Each address of this connection has a certificate of its own, and asks once.</Text>}
          {missing.length > 0 && p?.retry && <Text tone="secondary">Your saved password does not go to {missing.join(', ')}.</Text>}
          {p?.retry && (signIn || entering) ? (
            <SignInForm username={s.remote_user} submitLabel="Sign in" mayRemember={!!s.connection_id} rememberAtFirst={missing.length > 0} busy={retry.isPending} onSubmit={(v) => retry.mutate(v)} />
          ) : (
            <div className="flex flex-wrap justify-end gap-2">
              {cert && mayTrust && (
                <Button variant={p?.class === 'certificate_changed' ? 'danger' : 'primary'} loading={trust.isPending || retry.isPending} onClick={() => trust.mutate()}>
                  {p?.class === 'certificate_changed' ? 'Trust the new one and connect' : 'Trust and connect'}
                </Button>
              )}
              {cert && !mayTrust && <Text tone="secondary">Ask an administrator to trust it under Settings, Certificates. Then try again.</Text>}
              {p?.retry && missing.length > 0 && <Button onClick={() => setEntering(true)}>Enter the password again</Button>}
              {p?.retry && !(cert && mayTrust) && (
                <Button variant="primary" loading={retry.isPending} onClick={again}>
                  Try again
                </Button>
              )}
            </div>
          )}
          <Button variant="ghost" onClick={() => void api.delete('/sessions/{id}', { path: { id: s.id } }).catch(() => undefined).then(onClose)}>
            {leave()}
          </Button>
        </Card.Content>
      </Card>
    </Cover>
  )
}
