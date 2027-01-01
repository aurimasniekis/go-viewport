import * as React from 'react'
import { cn, IconButton } from '@aurimasniekis/ts-x-ui'
import { NavLink, useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { sessionsQuery } from '@/library/queries'
import { appConnection, sessionIn, sessionPath } from './address'
import { forget, show, useOpened } from './open'
import { SessionSurface } from './surface'

/**
 * SessionHost keeps the desktops of this window. It is outside the pages, so
 * that a session goes on while somebody looks something up in the library.
 */
export function SessionHost() {
  const { usePathname, navigate } = useNavigation()
  const active = sessionIn(usePathname())
  const opened = useOpened()
  React.useEffect(() => {
    if (active) show(active)
  }, [active])
  const { data } = useQuery({ ...sessionsQuery(), enabled: opened.length > 0 })
  if (!opened.length) return null
  // The app of a connection offers only its own sessions.
  const app = appConnection()
  const others = (data ?? []).filter((s) => s.id !== active && (!app || s.connection_id === app))
  const tabs = opened.length > 1
  const name = (id: string) => {
    const s = data?.find((x) => x.id === id)
    return s ? s.name || s.host : 'Session'
  }
  return (
    <div className={cn('fixed inset-0 z-40 flex flex-col bg-[#0a0a0a]', !active && 'invisible')} aria-hidden={!active} inert={!active}>
      {tabs && (
        <nav aria-label="Sessions of this window" className="no-scrollbar hidden shrink-0 gap-1 overflow-x-auto border-b border-[#fff]/15 px-2 pt-1 md:flex">
          {opened.map((id) => (
            <div key={id} className={cn('flex max-w-56 items-center rounded-t-md border border-b-0 pl-3', id === active ? 'border-[#fff]/15 bg-[#fff]/15 text-[#fff]' : 'border-transparent text-[#fff]/75')}>
              <NavLink to={sessionPath(id)} aria-current={id === active ? 'page' : undefined} className="truncate py-1.5 text-[13px] text-inherit hover:text-[#fff]">
                {name(id)}
              </NavLink>
              <IconButton
                size="icon-sm"
                className="text-inherit hover:bg-[#fff]/15 hover:text-[#fff]"
                label={`Close ${name(id)}. The session goes on for a moment.`}
                icon={<X />}
                onClick={() => {
                  forget(id)
                  if (id === active) navigate(sessionPath(opened.find((x) => x !== id)!))
                }}
              />
            </div>
          ))}
        </nav>
      )}
      <div className="relative min-h-0 flex-1">
        {opened.map((id) => (
          <SessionSurface key={id} id={id} active={id === active} others={others} />
        ))}
      </div>
    </div>
  )
}
