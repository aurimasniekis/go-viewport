import * as React from 'react'
import { Dialog, Field, Input, NativeSelect } from '@aurimasniekis/ts-x-ui'
import { errorMessage } from '@aurimasniekis/ts-x-ui/api'
import { useQuery } from '@tanstack/react-query'
import { SignInForm } from '@/session/sign-in-form'
import { useStartSession } from '@/session/start'
import { credentialsQuery, inheritedQuery, myOptionsQuery, profilesQuery } from './queries'

/** splitAddress takes host, host:port, [v6]:port or an rdp address apart. */
export function splitAddress(text: string): { host: string; port?: number } {
  const t = text.trim().replace(/^rdp:\/\//i, '').replace(/\/$/, '')
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(t) ?? /^([^:]+):(\d+)$/.exec(t)
  return m ? { host: m[1]!, port: m[2] ? Number(m[2]) : undefined } : { host: t }
}

/** Connects to an address without saving it. */
export function QuickConnect({ onClose, host = '' }: { onClose: () => void; host?: string }) {
  const [address, setAddress] = React.useState(host)
  const [profile, setProfile] = React.useState('')
  const profiles = useQuery(profilesQuery)
  const credentials = useQuery(credentialsQuery)
  const start = useStartSession()
  // What the session will have, so that it starts in the size it keeps.
  const inherited = useQuery(inheritedQuery(profile))
  const mine = useQuery(myOptionsQuery)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content title="Quick connect" description="The address is not saved in the library." size="sm">
        <SignInForm credentials={(credentials.data ?? []).filter((c) => !c.shared)} busy={start.isPending} error={start.isError ? errorMessage(start.error) : undefined} onSubmit={(v) => start.mutate({ ...splitAddress(address), profile_id: profile, hidpi: mine.data?.hidpi ?? inherited.data?.options.hidpi, phone_room: mine.data?.phone_room ?? inherited.data?.options.phone_room, ...v })}>
          <Field label="Machine" hint="A name or an address, with a port when it is not 3389.">
            {(p) => <Input {...p} required className="font-mono" autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="pc.example.com" value={address} onChange={(e) => setAddress(e.target.value)} />}
          </Field>
          {!!profiles.data?.length && (
            <Field label="Profile">
              {(p) => (
                <NativeSelect {...p} value={profile} onChange={(e) => setProfile(e.target.value)}>
                  <option value="">None</option>
                  {profiles.data.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
        </SignInForm>
      </Dialog.Content>
    </Dialog>
  )
}
