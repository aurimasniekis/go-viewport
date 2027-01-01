import * as React from 'react'
import { Button, Field, Input, NativeSelect, Notice, PasswordInput, SwitchRow } from '@aurimasniekis/ts-x-ui'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import type { Credential } from '@/library/queries'

export interface SignIn {
  username: string
  domain: string
  password?: string
  credential_id?: string
  remember?: boolean
}

/** Asks for the account on the remote machine. What is typed goes to the server and is not kept in the page. `mayRemember` offers to save it there. */
export function SignInForm({ username = '', domain = '', credentials = [], error, busy, submitLabel = 'Connect', mayRemember, rememberAtFirst = false, onSubmit, children }: { username?: string; domain?: string; credentials?: Credential[]; error?: string; busy?: boolean; submitLabel?: string; mayRemember?: boolean; rememberAtFirst?: boolean; onSubmit: (s: SignIn) => void; children?: React.ReactNode }) {
  const [user, setUser] = React.useState(domain ? `${domain}\\${username}` : username)
  const [password, setPassword] = React.useState('')
  const [credential, setCredential] = React.useState('')
  const [remember, setRemember] = React.useState(rememberAtFirst)
  const offer = useCan('credentials:personal') && mayRemember
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const at = user.indexOf('\\')
    onSubmit(credential ? { username: '', domain: '', credential_id: credential } : { username: at < 0 ? user.trim() : user.slice(at + 1).trim(), domain: at < 0 ? '' : user.slice(0, at).trim(), password, remember: offer && remember })
    setPassword('')
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-(--space-form)" autoComplete="off">
      {error && <Notice tone="danger">{error}</Notice>}
      {children}
      {credentials.length > 0 && (
        <Field label="Sign in with">
          {(p) => (
            <NativeSelect {...p} value={credential} onChange={(e) => setCredential(e.target.value)}>
              <option value="">A user name and password</option>
              {credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      )}
      {!credential && (
        <>
          <Field label="User name" hint="With a domain: DOMAIN\name or name@domain.">
            {(p) => <Input {...p} autoFocus={!user} autoCapitalize="none" autoComplete="off" spellCheck={false} value={user} onChange={(e) => setUser(e.target.value)} />}
          </Field>
          <Field label="Password">
            {(p) => <PasswordInput {...p} autoFocus={!!user} autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          {offer && <SwitchRow label="Remember the password" description="Saved encrypted on the server, only for you and this connection." checked={remember} onCheckedChange={setRemember} />}
        </>
      )}
      <Button type="submit" variant="primary" block loading={busy}>
        {submitLabel}
      </Button>
    </form>
  )
}
