import * as React from 'react'
import { useConfirm, announce } from '@aurimasniekis/ts-x-ui/notifications'
import { useKeyboardInset, useMediaQuery } from '@aurimasniekis/ts-x-ui/hooks'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { usePreferences } from '@aurimasniekis/ts-x-ui/preferences'
import { Button, cn, formatBytes, Progress, Text } from '@aurimasniekis/ts-x-ui'
import { errorMessage } from '@aurimasniekis/ts-x-ui/api'
import { Volume2 } from 'lucide-react'
import { api, queryClient } from '@/api'
import { DesktopClient, type State } from '@/desktop/client'
import { homePath, setClosedByHand } from './address'
import { ConnectionOverlay } from './overlay'
import { forget } from './open'
import { SessionSidePanel, type PanelTab } from './panel'
import { preferences } from './preferences'
import { StatisticsOverlay } from './statistics'
import { FloatingToolbar } from './toolbar'
import { upload } from './uploads'
import { VirtualKeyBar } from './virtual-keys'
import type { Session } from '@/library/queries'

const nothing: State = { link: 'connecting', attempt: 0, transfers: [], remoteTextWaits: false, locks: 0, sticky: new Map(), soundBlocked: false, focused: false, keyboard: false, picture: false }

/** One session on the screen: the desktop, and the interface around it. */
export function SessionSurface({ id, active, others }: { id: string; active: boolean; others: Session[] }) {
  const { navigate } = useNavigation()
  const box = React.useRef<HTMLDivElement>(null)
  const canvas = React.useRef<HTMLCanvasElement>(null)
  const cursor = React.useRef<HTMLCanvasElement>(null)
  const field = React.useRef<HTMLTextAreaElement>(null)
  const [client, setClient] = React.useState<DesktopClient>()
  const state = React.useSyncExternalStore(
    React.useCallback((l: () => void) => client?.subscribe(l) ?? (() => {}), [client]),
    () => client?.snapshot() ?? nothing,
  )
  const [panel, setPanel] = React.useState<PanelTab>()
  const [statistics, setStatistics] = React.useState<boolean>()
  const [held, setHeld] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const touch = useMediaQuery('(any-pointer: coarse)')
  const onlyTouch = useMediaQuery('(pointer: coarse)')
  const prefs = usePreferences(preferences)
  const { inset } = useKeyboardInset()
  const confirm = useConfirm()
  const options = state.session?.options?.options
  const maySend = options?.files === 'bidirectional' || options?.files === 'upload_only'

  const send = (files: File[]) => {
    if (!files.length) return
    if (!maySend) {
      announce('Files may not be sent to this machine.', 'error')
      return
    }
    setPanel('files')
    upload(id, files).then(
      () => announce(files.length === 1 ? `${files[0]!.name} is on the clipboard of the machine. Paste it there.` : `${files.length} files are on the clipboard of the machine. Paste them there.`, 'success'),
      (e: unknown) => announce(errorMessage(e), 'error'),
    )
  }
  const latest = React.useRef({ send, setHeld })
  // Without a list: the client outlives the render that made these.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- it only stores them
  React.useEffect(() => {
    latest.current = { send, setHeld }
  })

  React.useEffect(() => {
    const c = new DesktopClient(box.current!, canvas.current!, cursor.current!, field.current!, {
      ticket: async (signal) => (await api.post('/sessions/{id}/attach', { path: { id }, signal })).ticket,
      onFiles: (f) => latest.current.send(f),
      onToolbar: () => latest.current.setHeld(true),
      onMissing: (char) => announce(`This machine has no key for “${char}”. Put the text on its clipboard instead.`, 'error'),
      onLeave: () => latest.current.setHeld(true),
    })
    setClient(c)
    return () => c.close()
  }, [id])

  React.useEffect(() => client?.configure({ gestures: prefs.gestures, volume: prefs.volume, muted: prefs.muted, touchControls: onlyTouch }), [client, prefs, onlyTouch])
  React.useEffect(() => {
    client?.setShown(active)
    if (active) client?.focus()
  }, [client, active, state.picture])
  React.useEffect(() => {
    if (!held) return
    const t = setTimeout(() => setHeld(false), 5000)
    return () => clearTimeout(t)
  }, [held])
  const version = state.session?.state
  React.useEffect(() => void queryClient.invalidateQueries({ queryKey: ['sessions'] }), [version])

  // The screen keyboard covers a part of the window. The desktop keeps its
  // size and moves up; to make it smaller would rearrange the windows there.
  const open = inset > 80
  React.useEffect(() => {
    if (!client) return
    if (open) client.holdSize = true
    else if (client.holdSize) client.releaseSize()
    client.screen.layout()
    client.screen.follow()
  }, [client, open, inset])

  const close = () => {
    forget(id)
    if (!active) return
    setClosedByHand(true)
    navigate(homePath())
  }
  const disconnect = async () => {
    const running = state.transfers.some((t) => t.state === 'running')
    if (running && !(await confirm({ title: 'Disconnect now?', description: 'Files are still on their way. They would be canceled.', confirmLabel: 'Disconnect', tone: 'danger' }))) return
    await api.delete('/sessions/{id}', { path: { id } }).catch(() => undefined)
    close()
  }
  const showStatistics = statistics ?? options?.show_statistics ?? false
  const moving = state.transfers.filter((t) => t.state === 'running')
  const keys = (state.keyboard || state.sticky.size > 0) && touch && !options?.view_only
  const name = state.session?.name || state.session?.host || 'Session'

  React.useEffect(() => {
    if (active) document.title = `${name} · ViewPort`
  }, [active, name])

  return (
    <section
      aria-label={name}
      aria-hidden={!active}
      inert={!active}
      className={cn('absolute inset-0 overflow-hidden overscroll-none bg-[#0a0a0a]', !active && 'invisible')}
      onDragEnter={(e) => e.dataTransfer.types.includes('Files') && setDragging(true)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        send([...e.dataTransfer.files])
      }}
    >
      <div ref={box} data-session={id} style={{ bottom: open ? inset + 53 : 0 }} className="absolute inset-0 touch-none overflow-hidden select-none [-webkit-touch-callout:none]">
        <canvas ref={canvas} width={0} height={0} aria-label={`Desktop of ${name}`} role="img" className="absolute top-0 left-0 origin-top-left" />
        <canvas ref={cursor} aria-hidden="true" className="pointer-events-none absolute top-0 left-0 z-10" />
        {/* It has the focus while somebody works on the desktop; screen keyboards write into it. */}
        <textarea ref={field} aria-label={`Keyboard of ${name}. Control, Alt and Escape together lead back to the toolbar.`} autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} className="pointer-events-none absolute top-0 left-0 h-px w-px resize-none opacity-0" />
      </div>
      {client && active && (
        <>
          {showStatistics && <StatisticsOverlay client={client} state={state} muted={prefs.muted} />}
          {state.notice && state.link === 'open' && (
            <Pill>
              <Text>{state.notice.kind === 'idle' ? `Nobody uses the session. It ends in ${minutes(state.notice.seconds)}.` : `The session reaches its time limit in ${minutes(state.notice.seconds)}. Save your work.`}</Text>
            </Pill>
          )}
          {state.soundBlocked && !prefs.muted && state.picture && (
            <Pill>
              <Button size="sm" onClick={() => client.sound.resume()}>
                <Volume2 /> Turn the sound on
              </Button>
            </Pill>
          )}
          {moving.length > 0 && panel !== 'files' && (
            <button type="button" className="absolute right-3 bottom-3 z-20 w-56 rounded-md border border-subtle bg-dialog/95 p-2 text-left text-[13px] shadow-float" onClick={() => setPanel('files')}>
              <span className="block truncate">{moving.length === 1 ? moving[0]!.name : `${moving.length} files`}</span>
              <Progress label="Files on their way" value={sum(moving, 'done')} max={Math.max(sum(moving, 'size'), 1)} />
              <span className="text-meta text-muted">{`${formatBytes(sum(moving, 'done'))} of ${formatBytes(sum(moving, 'size'))}`}</span>
            </button>
          )}
          {dragging && (
            <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#000]/60 text-[#fff]" onDragLeave={() => setDragging(false)}>
              {maySend ? 'Drop the files to send them to the machine' : 'Files may not be sent to this machine'}
            </div>
          )}
          <ConnectionOverlay client={client} state={state} onClose={close} />
          {state.session && state.link !== 'closed' && state.session.state !== 'failed' && (
            <FloatingToolbar client={client} state={state} others={others} panel={panel} onPanel={setPanel} statistics={showStatistics} onStatistics={() => setStatistics(!showStatistics)} onDisconnect={() => void disconnect()} held={held} touch={touch} />
          )}
          {keys && <VirtualKeyBar client={client} state={state} bottom={open ? inset : 0} />}
          {panel && state.session && <SessionSidePanel tab={panel} onTab={setPanel} client={client} state={state} onFiles={send} />}
        </>
      )}
    </section>
  )
}

const Pill = ({ children }: { children: React.ReactNode }) => (
  <div role="status" className="absolute bottom-6 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-subtle bg-dialog/95 px-3 py-2 shadow-float">
    {children}
  </div>
)
const sum = (l: State['transfers'], k: 'done' | 'size') => l.reduce((n, t) => n + Math.max(t[k], 0), 0)
const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} minutes` : 'a minute')
