import * as React from 'react'
import { Badge, Button, cn, EmptyState, Field, formatBytes, Heading, IconButton, KVList, NativeSelect, Notice, Progress, Segmented, type SegmentedOption, Slider, Switch, Text, Textarea } from '@aurimasniekis/ts-x-ui'
import { errorMessage } from '@aurimasniekis/ts-x-ui/api'
import { useCopy } from '@aurimasniekis/ts-x-ui/hooks'
import { FileDropzone } from '@aurimasniekis/ts-x-ui/inputs'
import { announce } from '@aurimasniekis/ts-x-ui/notifications'
import { usePreferences } from '@aurimasniekis/ts-x-ui/preferences'
import { ArrowDown, ArrowUp, Download, File, Folder, X } from 'lucide-react'
import { api, type Schemas } from '@/api'
import type { DesktopClient, State, Transfer } from '@/desktop/client'
import type { GestureAction, Gestures } from '@/desktop/touch'
import { inIosApp } from '@/install/browser'
import { OptionFields } from '@/library/option-fields'
import { groupsOf, ofSession, optionGroups, type Options } from '@/library/options'
import { preferences, tools } from './preferences'
import { SaveDialog } from './save'
import { toolNames } from './toolbar'
import { downloadURL } from './uploads'

export type PanelTab = 'clipboard' | 'files' | 'options' | 'device'

const tabs: SegmentedOption<PanelTab>[] = [
  { value: 'clipboard', label: 'Clipboard' },
  { value: 'files', label: 'Files' },
  { value: 'options', label: 'Options' },
  { value: 'device', label: 'Device' },
]

export interface PanelProps {
  tab: PanelTab
  onTab: (t: PanelTab | undefined) => void
  client: DesktopClient
  state: State
  onFiles: (files: File[]) => void
}

/** The panel beside the desktop. It covers a part of it instead of making it smaller, and the desktop can still be used. */
export function SessionSidePanel({ tab, onTab, client, state, onFiles }: PanelProps) {
  const o = state.session?.options?.options
  const shown = tabs.filter((t) => !(t.value === 'clipboard' && o?.clipboard === 'disabled') && !(t.value === 'files' && o?.files === 'disabled'))
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes it, as in a dialog
    <aside
      aria-label="Session panel"
      className="absolute z-40 flex flex-col border-subtle bg-dialog text-primary shadow-float max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[70dvh] max-md:rounded-t-xl max-md:border-t max-md:pb-[env(safe-area-inset-bottom)] md:inset-y-0 md:right-0 md:w-[min(24rem,100vw)] md:border-l"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          onTab(undefined)
          client.focus()
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-subtle p-2">
        <Segmented label="Part of the panel" size="sm" value={tab} onValueChange={onTab} options={shown} className="no-scrollbar min-w-0 flex-1 overflow-x-auto" />
        <IconButton label="Close the panel" icon={<X />} onClick={() => onTab(undefined)} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === 'clipboard' && <ClipboardPart client={client} state={state} />}
        {tab === 'files' && <FilesPart state={state} onFiles={onFiles} />}
        {tab === 'options' && <OptionsPart client={client} state={state} />}
        {tab === 'device' && <DevicePart client={client} />}
      </div>
    </aside>
  )
}

function ClipboardPart({ client, state }: { client: DesktopClient; state: State }) {
  const [text, setText] = React.useState('')
  const [speed, setSpeed] = React.useState(40)
  const { copy, copied } = useCopy()
  const may = client.mayText()
  const max = state.session?.max_text ?? 0
  const size = new Blob([text]).size
  const typeLimit = 10_000
  return (
    <div className="flex flex-col gap-6">
      {may.receive && (
        <section aria-label="From the machine" className="flex flex-col gap-2">
          <Heading level={3}>From the machine</Heading>
          {state.remoteText === undefined ? (
            <Text tone="muted">Text copied there appears here.</Text>
          ) : (
            <>
              <Textarea readOnly aria-label="Text from the machine" rows={5} maxRows={10} value={state.remoteText.slice(0, 100_000)} />
              {state.remoteTextWaits && <Text tone="muted">The browser did not let ViewPort copy it. Use the button.</Text>}
              <Button onClick={() => void copy(state.remoteText ?? '').then((ok) => ok || announce('The browser refused to copy. Select the text and copy it.', 'error'))}>{copied ? 'Copied' : 'Copy to this device'}</Button>
            </>
          )}
        </section>
      )}
      <section aria-label="To the machine" className="flex flex-col gap-2">
        <Heading level={3}>To the machine</Heading>
        <Textarea aria-label="Text for the machine" placeholder="Type or paste text here" rows={5} maxRows={12} value={text} onChange={(e) => setText(e.target.value)} />
        {may.send && size > max && <Text tone="danger">{`This is ${formatBytes(size)}. At most ${formatBytes(max)} go to the clipboard at once.`}</Text>}
        <div className="flex flex-wrap gap-2">
          {may.send && (
            <Button variant="primary" disabled={!text || size > max} onClick={() => client.sendClipboard(text) && announce('The text is on the clipboard of the machine. Paste it there.', 'success')}>
              Put on its clipboard
            </Button>
          )}
          {!client.viewOnly && (
            <Button disabled={!text || !!state.typing || text.length > typeLimit} onClick={() => void client.typeText(text, speed)}>
              Type it as keys
            </Button>
          )}
          <Button variant="ghost" disabled={!text} onClick={() => setText('')}>
            Clear
          </Button>
        </div>
        {!client.viewOnly && (
          <>
            <Text size="meta" tone="muted">
              Typing works where pasting does not, such as at a sign-in screen. Click the place first. At most {typeLimit.toLocaleString()} characters.
            </Text>
            <Text size="meta" tone="secondary">{`${speed} characters a second`}</Text>
            <Slider label="Characters per second" value={speed} min={5} max={200} step={5} onValueChange={setSpeed} format={(v: number) => `${v}/s`} />
          </>
        )}
        {state.typing && (
          <div className="flex items-center gap-2">
            <Progress label="Typing" value={state.typing.done} max={state.typing.total} className="flex-1" />
            <Button size="sm" onClick={() => client.stopTyping()}>
              Stop
            </Button>
          </div>
        )}
      </section>
      <Text size="meta" tone="muted">
        ViewPort keeps none of this text.
      </Text>
    </div>
  )
}

const states: Record<Transfer['state'], [string, 'neutral' | 'info' | 'success' | 'danger']> = {
  running: ['On its way', 'info'],
  ready: ['Ready to paste', 'info'],
  completed: ['Done', 'success'],
  failed: ['Failed', 'danger'],
  canceled: ['Canceled', 'neutral'],
}

function FilesPart({ state, onFiles }: { state: State; onFiles: (files: File[]) => void }) {
  const s = state.session
  const files = s?.options?.options.files
  const send = files === 'bidirectional' || files === 'upload_only'
  const receive = files === 'bidirectional' || files === 'download_only'
  const cancel = (t: Transfer) =>
    void (t.direction === 'upload' ? api.delete('/sessions/{id}/uploads/{upload}', { path: { id: t.session_id, upload: t.upload ?? 0 } }) : api.delete('/sessions/{id}/downloads/{transfer}', { path: { id: t.session_id, transfer: t.id } })).catch((e: unknown) => announce(errorMessage(e), 'error'))
  const remote = state.remoteFiles
  // Kept here and not with the entry: the list changes when the machine copies something else.
  const [saving, setSaving] = React.useState<{ url: string; name: string; size?: number; from: HTMLElement }>()
  return (
    <div className="flex flex-col gap-6">
      {send && (
        <section aria-label="To the machine" className="flex flex-col gap-2">
          <Heading level={3}>To the machine</Heading>
          <FileDropzone multiple onFiles={onFiles} />
          <Text size="meta" tone="muted">
            The files are put on the clipboard of the machine. Open the folder there and paste them. {s?.max_file ? `A file may have ${formatBytes(s.max_file)}.` : ''}
          </Text>
        </section>
      )}
      {receive && (
        <section aria-label="From the machine" className="flex flex-col gap-2">
          <Heading level={3}>From the machine</Heading>
          {!remote?.files.length ? (
            <Text tone="muted">Copy files on the machine. They appear here for you to save.</Text>
          ) : (
            <ul className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
              {remote.files.map((f) => (
                <li key={f.index} className="flex items-center gap-2 px-3 py-2">
                  {f.folder ? <Folder className="size-4 shrink-0 text-muted" aria-hidden="true" /> : <File className="size-4 shrink-0 text-muted" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate" title={f.path ? `${f.path}\\${f.name}` : f.name}>
                    {f.path ? `${f.path.replaceAll('\\', ' / ')} / ` : ''}
                    {f.name}
                  </span>
                  {f.size !== null && !f.folder && <span className="text-meta text-muted">{formatBytes(f.size)}</span>}
                  {!f.folder &&
                    s &&
                    (inIosApp() ? (
                      <IconButton size="icon-sm" label={`Save ${f.name}`} icon={<Download />} onClick={(e) => setSaving({ url: downloadURL(s.id, remote.id, f.index), name: f.name, size: f.size ?? undefined, from: e.currentTarget })} />
                    ) : (
                      <Button asChild size="icon-sm" variant="ghost">
                        <a href={downloadURL(s.id, remote.id, f.index)} download={f.name} aria-label={`Save ${f.name}`}>
                          <Download />
                        </a>
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section aria-label="Transfers" className="flex flex-col gap-2">
        <Heading level={3}>Transfers</Heading>
        {!state.transfers.length && <EmptyState title="Nothing yet" />}
        <ul className="flex flex-col gap-3">
          {[...state.transfers].reverse().map((t) => (
            <li key={t.id} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                {t.direction === 'upload' ? <ArrowUp className="size-4 shrink-0 text-muted" aria-label="To the machine" /> : <ArrowDown className="size-4 shrink-0 text-muted" aria-label="From the machine" />}
                <span className="min-w-0 flex-1 truncate" title={t.name}>
                  {t.name}
                </span>
                <Badge tone={states[t.state][1]}>{states[t.state][0]}</Badge>
                {(t.state === 'running' || t.state === 'ready') && <IconButton size="icon-sm" label={`Cancel ${t.name}`} icon={<X />} onClick={() => cancel(t)} />}
              </div>
              {t.state === 'running' && <Progress label={t.name} value={t.done} max={Math.max(t.size, 1)} />}
            </li>
          ))}
        </ul>
      </section>
      {saving && <SaveDialog {...saving} onClose={() => setSaving(undefined)} />}
    </div>
  )
}

const results: Record<Schemas['SessionsChange']['result'], string> = { applied: '', reconnect: 'Changes when the session connects again.', restricted: 'The connection, the policy or your permissions do not allow this.' }

function OptionsPart({ client, state }: { client: DesktopClient; state: State }) {
  const s = state.session
  const [changes, setChanges] = React.useState<Schemas['SessionsChange'][]>([])
  const [error, setError] = React.useState<string>()
  const eff = s?.options
  if (!s || !eff) return null
  // Only what was chosen for this session is "set here"; the rest shows where it comes from.
  const own = Object.fromEntries(Object.entries(eff.options).filter(([k]) => eff.origins[k]?.source === 'session')) as Options
  const change = async (next: Options) => {
    const patch: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(next)) if (v !== own[k as keyof Options]) patch[k] = v
    if (!Object.keys(patch).length) return // "inherited" again: the value is that already
    setError(undefined)
    try {
      const r = await api.patch('/sessions/{id}/options', { path: { id: s.id }, body: patch as Options })
      const vain = (c: Schemas['SessionsChange']) => c.result === 'reconnect' && client.sameDesktop(c.name, eff.options, { ...eff.options, ...patch })
      setChanges((old) => [...old.filter((c) => !(r.changes ?? []).some((n) => n.name === c.name)), ...(r.changes ?? []).filter((c) => !vain(c))])
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  const later = changes.filter((c) => c.result !== 'applied')
  const label = (name: string) => optionGroups.flatMap((g) => g.fields).find((f) => f.name === name)?.label ?? name
  const size = client.windowSize()
  const mismatch = s.state === 'connected' && !s.resizable && eff.options.display_mode === 'dynamic' && (Math.abs((s.width ?? 0) - size.width) > 2 || Math.abs((s.height ?? 0) - size.height) > 2)
  const reconnect = () => {
    setChanges([])
    void api.post('/sessions/{id}/reconnect', { path: { id: s.id }, body: { width: size.width, height: size.height } }).catch((e: unknown) => setError(errorMessage(e)))
  }
  return (
    <div className="flex flex-col gap-5">
      {error && <Notice tone="danger">{error}</Notice>}
      {mismatch && (
        <Notice tone="info" actions={<Button size="sm" onClick={reconnect}>Reconnect</Button>}>
          The machine cannot change the size of a running session. Reconnect to use {size.width} × {size.height}.
        </Notice>
      )}
      {later.map((c) => (
        <Notice key={c.name} tone={c.result === 'restricted' ? 'warning' : 'info'} actions={c.result === 'reconnect' && <Button size="sm" onClick={reconnect}>Reconnect now</Button>}>
          {label(c.name)}: {results[c.result]}
        </Notice>
      ))}
      <OptionFields headings groups={groupsOf(['display', 'quality', 'input', 'touch', 'clipboard', 'files', 'audio', 'toolbar', 'advanced'], ofSession)} value={own} inherited={eff} onChange={(v) => void change(v)} />
      <Button onClick={() => client.screen.resetZoom()}>Reset the zoom</Button>
      <KVList
        items={[
          { label: s.hosts ? 'Address in use' : 'Machine', value: `${s.host}:${s.port}`, mono: true },
          ...(s.hosts ? [{ label: 'All addresses', value: s.hosts.join(', '), mono: true }] : []),
          { label: 'Account', value: s.remote_user || '–' },
          { label: 'Desktop', value: s.width ? `${s.width} × ${s.height}` : '–' },
          { label: 'Session', value: s.id, mono: true },
        ]}
      />
    </div>
  )
}

const actions: [GestureAction, string][] = [
  ['drag', 'Hold and drag'],
  ['right_click', 'Right click'],
  ['middle_click', 'Middle click'],
  ['keyboard', 'Show the keyboard'],
  ['toolbar', 'Show the toolbar'],
  ['none', 'Nothing'],
]

/** What belongs to this device: gestures, volume and the toolbar. */
export function DevicePart({ client }: { client?: DesktopClient }) {
  const p = usePreferences(preferences)
  const gesture = (patch: Partial<Gestures>) => preferences.set({ gestures: { ...p.gestures, ...patch } })
  const move = (i: number, by: number) => {
    const next = [...p.toolbar]
    const [t] = next.splice(i, 1)
    next.splice(i + by, 0, t!)
    preferences.set({ toolbar: next })
  }
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Sound" className="flex flex-col gap-2">
        <Heading level={3}>Sound</Heading>
        <Text size="meta" tone="secondary">{`Volume: ${Math.round(p.volume * 100)} %`}</Text>
        <Slider label="Volume" value={Math.round(p.volume * 100)} min={0} max={100} onValueChange={(v: number) => (preferences.set({ volume: v / 100, muted: false }), client?.sound.resume())} format={(v: number) => `${v} %`} />
      </section>
      <section aria-label="Gestures" className="flex flex-col gap-3">
        <Heading level={3}>Gestures</Heading>
        {(
          [
            ['longPress', 'Long press', actions],
            ['twoFingerTap', 'Tap with two fingers', actions.slice(1)],
            ['threeFingerTap', 'Tap with three fingers', actions.slice(1)],
          ] as const
        ).map(([name, label, list]) => (
          <Field key={name} label={label}>
            {(f) => (
              <NativeSelect {...f} value={p.gestures[name]} onChange={(e) => gesture({ [name]: e.target.value as GestureAction })}>
                {list.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        ))}
        <Field label="Drag with two fingers">
          {(f) => (
            <NativeSelect {...f} value={p.gestures.twoFingerDrag} onChange={(e) => gesture({ twoFingerDrag: e.target.value as 'scroll' | 'pan' })}>
              <option value="scroll">Scroll the machine</option>
              <option value="pan">Move the picture</option>
            </NativeSelect>
          )}
        </Field>
        <Text size="meta" tone="muted">
          Two fingers apart or together always change the zoom.
        </Text>
      </section>
      <section aria-label="Toolbar" className="flex flex-col gap-2">
        <Heading level={3}>Buttons of the toolbar</Heading>
        <ul className="flex flex-col">
          {[...p.toolbar, ...tools.filter((t) => !p.toolbar.includes(t))].map((t) => {
            const i = p.toolbar.indexOf(t)
            const fixed = t === 'settings' || t === 'disconnect'
            return (
              <li key={t} className="flex min-h-9 items-center gap-2">
                <Switch aria-label={toolNames[t]} checked={i >= 0 || fixed} disabled={fixed} onCheckedChange={(on) => preferences.set({ toolbar: on ? [...p.toolbar, t] : p.toolbar.filter((x) => x !== t) })} />
                <span className={cn('flex-1', i < 0 && 'text-muted')}>{toolNames[t]}</span>
                <IconButton size="icon-sm" label={`Move ${toolNames[t]} forward`} icon={<ArrowUp />} disabled={i <= 0} onClick={() => move(i, -1)} />
                <IconButton size="icon-sm" label={`Move ${toolNames[t]} back`} icon={<ArrowDown />} disabled={i < 0 || i === p.toolbar.length - 1} onClick={() => move(i, 1)} />
              </li>
            )
          })}
        </ul>
        <Button variant="ghost" onClick={() => preferences.reset()}>
          Put everything on this page back
        </Button>
      </section>
    </div>
  )
}
