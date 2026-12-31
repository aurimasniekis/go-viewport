import * as React from 'react'
import { cn } from '@aurimasniekis/ts-x-ui'
import type { DesktopClient, State } from '@/desktop/client'
import type { Modifier } from '@/desktop/keys'

const modifiers: [Modifier, string, string][] = [
  ['ControlLeft', 'Ctrl', 'Control'],
  ['AltLeft', 'Alt', 'Alt'],
  ['ShiftLeft', 'Shift', 'Shift'],
  ['MetaLeft', 'Win', 'Windows'],
]
const keys: [code: string, label: string, name: string][] = [
  ['Escape', 'Esc', 'Escape'], ['Tab', 'Tab', 'Tab'], ['ArrowLeft', '←', 'Left'], ['ArrowUp', '↑', 'Up'], ['ArrowDown', '↓', 'Down'], ['ArrowRight', '→', 'Right'],
  ['Delete', 'Del', 'Delete'], ['Home', 'Home', 'Home'], ['End', 'End', 'End'], ['PageUp', 'PgUp', 'Page up'], ['PageDown', 'PgDn', 'Page down'], ['Insert', 'Ins', 'Insert'], ['ContextMenu', '☰', 'Context menu'],
] // prettier-ignore

/** Keys that a screen keyboard lacks. A modifier counts for the next key; pressed twice it stays. */
export function VirtualKeyBar({ client, state, bottom }: { client: DesktopClient; state: State; bottom: number }) {
  const [functions, setFunctions] = React.useState(false)
  // Pressing a button must not take the focus: the screen keyboard would close.
  const keep = (e: React.PointerEvent) => e.preventDefault()
  const style = 'h-10 min-w-11 shrink-0 rounded-md border border-subtle bg-elevated px-2 text-[13px] text-primary select-none active:bg-surface-hover'
  return (
    <div role="toolbar" aria-label="Keys" style={{ bottom }} className="absolute inset-x-0 z-30 border-t border-subtle bg-dialog/95 pb-[env(safe-area-inset-bottom)]" onPointerDown={keep}>
      <div className="no-scrollbar flex gap-1 overflow-x-auto p-1.5">
        {modifiers.map(([code, label, name]) => {
          const how = state.sticky.get(code)
          return (
            <button key={code} type="button" aria-pressed={!!how} aria-label={how === 'locked' ? `${name}, held` : name} className={cn(style, how && 'border-accent bg-accent-soft text-accent-fg', how === 'locked' && 'underline')} onPointerDown={keep} onClick={() => client.keyboard.toggle(code)}>
              {label}
            </button>
          )
        })}
        <button type="button" aria-pressed={functions} aria-label="Function keys" className={cn(style, functions && 'text-accent-fg')} onPointerDown={keep} onClick={() => setFunctions(!functions)}>
          Fn
        </button>
        {(functions ? Array.from({ length: 12 }, (_, i): [string, string, string] => [`F${i + 1}`, `F${i + 1}`, `F${i + 1}`]) : keys).map(([code, label, name]) => (
          <button key={code} type="button" aria-label={name} className={style} onPointerDown={keep} onClick={() => client.keyboard.chord([code])}>
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}
