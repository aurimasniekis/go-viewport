import * as React from 'react'
import { Button, Field, IconButton, Input, NumberInput, Text } from '@aurimasniekis/ts-x-ui'
import { announce } from '@aurimasniekis/ts-x-ui/notifications'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'

/** How many addresses the server takes besides the first. */
const most = 5

// The server writes an address like this, and names it in its messages.
const plain = (h: string) => h.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** Puts each message of the server at the address it is about. What fits none is left over. */
function place(hosts: string[], messages: string[], names: (message: string, host: string) => boolean) {
  const at: (string | undefined)[] = []
  const rest: string[] = []
  for (const m of messages) {
    // Of two equal addresses it is the later one that is there twice.
    const i = hosts.findLastIndex((h, i) => i > 0 && names(m, plain(h)))
    if (i < 0) rest.push(m)
    else at[i] ??= m
  }
  return { at, rest }
}

export interface AddressesProps {
  host: string
  others: string[]
  port: number | undefined
  onChange: (patch: { host?: string; fallback_hosts?: string[]; port?: number }) => void
  errors: { host?: string; port?: string; others: string[]; credential?: string }
}

/** The machine, its port and further addresses of the same machine, in the order in which they are tried. */
export function AddressesField({ host, others, port, onChange, errors }: AddressesProps) {
  const root = React.useRef<HTMLDivElement>(null)
  const all = [host, ...others]
  const listed = place(all, errors.others, (m, h) => m.startsWith(`"${h}" `) || m.startsWith(`${h} is `))
  const refused = place(all, errors.credential ? [errors.credential] : [], (m, h) => m.includes(` for ${h};`))
  // Focus goes where the address went, so the keyboard can move it on.
  const focus = (...selectors: string[]) =>
    requestAnimationFrame(() => {
      for (const s of selectors) {
        const el = root.current?.querySelector<HTMLElement>(s)
        if (el && !el.matches(':disabled')) return el.focus()
      }
    })
  const set = (next: string[]) => onChange({ host: next[0], fallback_hosts: next.slice(1) })
  const move = (from: number, by: -1 | 1) => {
    const to = from + by
    const next = [...all]
    ;[next[from], next[to]] = [next[to]!, next[from]!]
    set(next)
    const way = by < 0 ? 'up' : 'down'
    focus(...(to === 0 ? ['[data-address="0"]'] : [`[data-move="${way}-${to}"]`, `[data-move="${by < 0 ? 'down' : 'up'}-${to}"]`]))
    announce(`${all[from] || 'The empty address'} is now address ${to + 1}.`)
  }
  const remove = (i: number) => {
    set(all.filter((_, j) => j !== i))
    focus(`[data-address="${Math.min(i, all.length - 2)}"]`)
  }
  const input = (i: number) => ({ 'data-address': i, className: 'font-mono', autoCapitalize: 'none', autoComplete: 'off', spellCheck: false })
  return (
    <div ref={root} className="flex flex-col gap-3">
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <Field label="Machine" required error={errors.host}>
          {(p) => <Input {...p} {...input(0)} placeholder="pc.example.com" value={host} onChange={(e) => onChange({ host: e.target.value })} />}
        </Field>
        <Field label="Port" error={errors.port}>
          {(p) => <NumberInput {...p} integer min={1} max={65535} value={port} onValueChange={(v) => onChange({ port: v })} />}
        </Field>
      </div>
      {others.map((h, n) => {
        const i = n + 1
        const name = `address ${i + 1}`
        return (
          // The rows have no identity of their own: two may hold the same text.
          <Field key={i} label={`Address ${i + 1}`} error={listed.at[i] ?? refused.at[i]}>
            {(p) => (
              <div className="flex items-center gap-1">
                <Input {...p} {...input(i)} className="min-w-0 flex-1 font-mono" value={h} onChange={(e) => set(all.map((x, j) => (j === i ? e.target.value : x)))} />
                <IconButton data-move={`up-${i}`} label={`Move ${name} up`} icon={<ArrowUp />} onClick={() => move(i, -1)} />
                <IconButton data-move={`down-${i}`} label={`Move ${name} down`} icon={<ArrowDown />} disabled={i === all.length - 1} onClick={() => move(i, 1)} />
                <IconButton label={`Remove ${name}`} icon={<X />} onClick={() => remove(i)} />
              </div>
            )}
          </Field>
        )
      })}
      {listed.rest.map((m) => (
        <Text key={m} size="meta" tone="danger" role="alert">
          {m}
        </Text>
      ))}
      <Button
        size="sm"
        className="self-start"
        disabled={others.length >= most}
        onClick={() => {
          set([...all, ''])
          focus(`[data-address="${all.length}"]`)
        }}
      >
        <Plus aria-hidden="true" /> Add an address
      </Button>
      {others.length > 0 && (
        <Text size="meta" tone="muted">
          If the machine cannot be reached, the next address is tried, on the same port. At most {most} besides the first.
        </Text>
      )}
    </div>
  )
}
