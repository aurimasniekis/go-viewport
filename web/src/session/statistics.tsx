import * as React from 'react'
import { formatBytes } from '@aurimasniekis/ts-x-ui'
import type { DesktopClient, State } from '@/desktop/client'
import { soundLine } from '@/desktop/sound'

/** Numbers of the session. The labels say which are measured and which are put together from others. */
export function StatisticsOverlay({ client, state, muted }: { client: DesktopClient; state: State; muted: boolean }) {
  const [, tick] = React.useReducer((n: number) => n + 1, 0)
  const last = React.useRef({ drawn: client.measured.drawn, received: client.measured.received, at: performance.now(), fps: 0, rate: 0 })
  React.useEffect(() => {
    const t = setInterval(() => {
      const now = performance.now()
      const { drawn, received } = client.measured
      const seconds = (now - last.current.at) / 1000
      last.current = { drawn, received, at: now, fps: (drawn - last.current.drawn) / seconds, rate: (received - last.current.received) / seconds }
      tick()
    }, 1000)
    return () => clearInterval(t)
  }, [client])
  const { remote: r, rtt, drawMs } = client.measured
  const s = state.session
  // A policy can take sound away during a session. The server drops it then,
  // while the machine still sends.
  const dropped = s?.options && s.options.options.audio !== 'local'
  const ms = (v: number | undefined) => (v === undefined ? '–' : `${v.toFixed(v < 10 ? 1 : 0)} ms`)
  const total = rtt === undefined ? undefined : rtt + (r.rdp_rtt_ms ?? 0) + (r.encode_ms ?? 0) + drawMs
  const rows: [string, string][] = [
    ['Desktop', client.screen.width ? `${client.screen.width} × ${client.screen.height}` : '–'],
    ['Scale', `${Math.round(client.screen.placement.scale * (window.devicePixelRatio || 1) * 100)} %`],
    ['Frames shown', `${last.current.fps.toFixed(0)}/s`],
    ['Received', `${formatBytes(last.current.rate)}/s`],
    ['Bandwidth (estimated)', r.bytes_per_second === undefined ? '–' : `${formatBytes(r.bytes_per_second)}/s`],
    ['Browser to ViewPort', ms(rtt)],
    ['ViewPort to machine', ms(r.rdp_rtt_ms)],
    ['Encoded by', r.passing ? 'The machine (H.264)' : 'ViewPort'],
    ['Encoding', ms(r.encode_ms)],
    ['Drawing', ms(drawMs)],
    ['Delay (estimated)', ms(total)],
    ['Saving bandwidth', r.saving ? 'Yes' : 'No'],
    ['Sound', soundLine(dropped ? null : r.sound, client.sound.state, muted)],
    ['Reconnects', String(s?.reconnects ?? 0)],
  ]
  return (
    <dl aria-label="Statistics" className="pointer-events-none absolute bottom-3 left-3 z-20 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 rounded-md bg-[#000]/75 px-3 py-2 font-mono text-[11px] leading-4 text-[#fff]">
      {rows.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-[#fff]/70">{k}</dt>
          <dd className="tabular text-right">{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}
