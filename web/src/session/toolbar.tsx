import * as React from 'react'
import { cn, DropdownMenu, IconButton } from '@aurimasniekis/ts-x-ui'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { usePreferences } from '@aurimasniekis/ts-x-ui/preferences'
import { Activity, Clipboard, FolderUp, GripHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Monitor, Pin, PinOff, Power, SlidersHorizontal, SquareKanban, Volume2, VolumeX } from 'lucide-react'
import { shortcuts } from '@/desktop/keys'
import type { DesktopClient, State } from '@/desktop/client'
import type { Session } from '@/library/queries'
import { appConnection, sessionPath } from './address'
import type { PanelTab } from './panel'
import { preferences, type Tool } from './preferences'

export interface ToolbarProps {
  client: DesktopClient
  state: State
  others: Session[]
  panel: PanelTab | undefined
  onPanel: (tab: PanelTab | undefined) => void
  statistics: boolean
  onStatistics: () => void
  onDisconnect: () => void
  /** Shown whatever happens, such as while somebody asked for it. */
  held: boolean
  touch: boolean
}

export const toolNames: Record<Tool, string> = {
  library: 'Library',
  sessions: 'Sessions',
  keys: 'Send keys',
  keyboard: 'Screen keyboard',
  clipboard: 'Clipboard',
  files: 'Files',
  sound: 'Sound',
  fullscreen: 'Full screen',
  statistics: 'Statistics',
  settings: 'Options',
  disconnect: 'Disconnect',
}

/** The toolbar over the desktop. It hides at its edge, can be dragged along it, and comes back when the pointer is near. */
export function FloatingToolbar(p: ToolbarProps) {
  const { client, state } = p
  const prefs = usePreferences(preferences)
  const { navigate } = useNavigation()
  const options = state.session?.options?.options
  const side = options?.toolbar_placement ?? 'top'
  const upright = side === 'left' || side === 'right'
  const autoHide = (options?.toolbar_auto_hide ?? true) && !prefs.pinned
  const [near, setNear] = React.useState(true)
  const [menu, setMenu] = React.useState(false)
  const [full, setFull] = React.useState(!!document.fullscreenElement)
  const root = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef<{ from: number; at: number; moved: boolean } | undefined>(undefined)
  const visible = !autoHide || near || menu || p.held || !!p.panel

  React.useEffect(() => {
    if (!near || !autoHide) return
    const t = setTimeout(() => setNear(false), 3000)
    return () => clearTimeout(t)
  }, [near, autoHide])
  React.useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])

  const buttons: Record<Tool, React.ReactNode> = {
    library: <IconButton key="library" label="Library" icon={<LayoutGrid />} onClick={() => (appConnection() ? window.open('/', '_blank', 'noopener') : navigate('/'))} />,
    sessions: p.others.length > 0 && (
      <DropdownMenu key="sessions" onOpenChange={setMenu}>
        <DropdownMenu.Trigger asChild>
          <IconButton label="Other sessions" icon={<SquareKanban />} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content>
          {p.others.map((s) => (
            <DropdownMenu.Item key={s.id} onSelect={() => navigate(sessionPath(s.id))}>
              <Monitor /> {s.name || s.host}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
    ),
    keys: !client.viewOnly && (
      <DropdownMenu key="keys" onOpenChange={setMenu}>
        <DropdownMenu.Trigger asChild>
          <IconButton label="Send keys" icon={<SendKeys />} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content onCloseAutoFocus={(e) => (e.preventDefault(), client.focus())}>
          {shortcuts.map((s) => (
            <DropdownMenu.Item key={s.label} onSelect={() => client.chord(s.keys)}>
              {s.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu>
    ),
    keyboard: p.touch && !client.viewOnly && <IconButton key="keyboard" label={state.keyboard ? 'Hide the keyboard' : 'Show the keyboard'} icon={<Keyboard />} aria-pressed={state.keyboard} onClick={() => client.showKeyboard(!state.keyboard)} />,
    clipboard: options?.clipboard !== 'disabled' && <IconButton key="clipboard" label="Clipboard" icon={<Clipboard />} aria-pressed={p.panel === 'clipboard'} onClick={() => p.onPanel(p.panel === 'clipboard' ? undefined : 'clipboard')} />,
    files: options?.files !== 'disabled' && <IconButton key="files" label="Files" icon={<FolderUp />} aria-pressed={p.panel === 'files'} onClick={() => p.onPanel(p.panel === 'files' ? undefined : 'files')} />,
    sound: options?.audio === 'local' && <IconButton key="sound" label={prefs.muted ? 'Sound on' : 'Mute'} icon={prefs.muted ? <VolumeX /> : <Volume2 />} aria-pressed={prefs.muted} onClick={() => preferences.set({ muted: !prefs.muted })} />,
    fullscreen: document.fullscreenEnabled && <IconButton key="fullscreen" label={full ? 'Leave full screen' : 'Full screen'} icon={full ? <Minimize /> : <Maximize />} onClick={() => void toggleFullscreen(client)} />,
    statistics: <IconButton key="statistics" label="Statistics" icon={<Activity />} aria-pressed={p.statistics} onClick={p.onStatistics} />,
    settings: <IconButton key="settings" label="Options of this session" icon={<SlidersHorizontal />} aria-pressed={p.panel === 'options'} onClick={() => p.onPanel(p.panel === 'options' ? undefined : 'options')} />,
    disconnect: <IconButton key="disconnect" label="Disconnect" icon={<Power className="text-danger-fg" />} onClick={p.onDisconnect} />,
  }

  const edge = { top: 'top-0', bottom: 'bottom-0', left: 'left-0', right: 'right-0' }[side]
  const away = { top: '-translate-y-[calc(100%-6px)]', bottom: 'translate-y-[calc(100%-6px)]', left: '-translate-x-[calc(100%-6px)]', right: 'translate-x-[calc(100%-6px)]' }[side]
  // From one end to the other, without leaving the screen.
  const place: React.CSSProperties = upright ? { top: `calc(${prefs.at * 100}% )`, translate: `0 ${-prefs.at * 100}%` } : { left: `calc(${prefs.at * 100}% )`, translate: `${-prefs.at * 100}% 0` }

  return (
    <div
      ref={root}
      role="toolbar"
      aria-label="Session"
      aria-orientation={upright ? 'vertical' : 'horizontal'}
      style={place}
      className={cn('absolute z-30 flex max-h-full max-w-full p-[max(6px,env(safe-area-inset-top))] pb-1.5 transition-transform duration-200 motion-reduce:transition-none', edge, !visible && away)}
      onPointerEnter={() => setNear(true)}
      onPointerDown={() => setNear(true)}
      onFocus={() => setNear(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && !drag.current && autoHide && setTimeout(() => setNear(root.current?.matches(':hover') ?? false), 600)}
    >
      <div className={cn('no-scrollbar flex items-center gap-0.5 overflow-auto rounded-lg border border-subtle bg-dialog/95 p-1 shadow-float [&_[aria-pressed=true]]:bg-surface-hover [&_[aria-pressed=true]]:text-accent-fg', upright && 'flex-col')}>
        <span
          className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center text-muted active:cursor-grabbing"
          title="Drag to move the toolbar"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { from: upright ? e.clientY : e.clientX, at: prefs.at, moved: false }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            const box = root.current
            if (!d || !box?.parentElement) return
            const free = upright ? box.parentElement.clientHeight - box.offsetHeight : box.parentElement.clientWidth - box.offsetWidth
            if (free > 0) preferences.set({ at: Math.min(1, Math.max(0, d.at + ((upright ? e.clientY : e.clientX) - d.from) / free)) })
          }}
          onPointerUp={() => (drag.current = undefined)}
          onPointerCancel={() => (drag.current = undefined)}
        >
          <GripHorizontal className={cn('size-4', upright && 'rotate-90')} aria-hidden="true" />
        </span>
        {prefs.toolbar.map((t) => buttons[t])}
        {/* These two are always there: without them nobody finds the way back. */}
        {!prefs.toolbar.includes('settings') && buttons.settings}
        {!prefs.toolbar.includes('disconnect') && buttons.disconnect}
        {(options?.toolbar_auto_hide ?? true) && <IconButton label={prefs.pinned ? 'Hide the toolbar when it is not used' : 'Keep the toolbar in view'} icon={prefs.pinned ? <PinOff /> : <Pin />} onClick={() => preferences.set({ pinned: !prefs.pinned })} />}
      </div>
    </div>
  )
}

const SendKeys = () => <span className="rounded-[3px] border border-current px-1 text-[10px] leading-4 font-semibold">⌃⌥</span>

async function toggleFullscreen(client: DesktopClient) {
  const lock = (navigator as { keyboard?: { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void } }).keyboard
  if (document.fullscreenElement) {
    lock?.unlock?.()
    await document.exitFullscreen()
  } else {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    // Only Chromium, and only here: then Alt+Tab, the Windows key and Ctrl+W reach the remote machine too.
    // Escape is left out, so that one press still leaves the full screen.
    await lock?.lock?.(['AltLeft', 'AltRight', 'Tab', 'MetaLeft', 'MetaRight', 'KeyW', 'KeyT', 'KeyN', 'KeyR', 'KeyQ', 'F4', 'F11']).catch(() => undefined)
  }
  client.focus()
}
