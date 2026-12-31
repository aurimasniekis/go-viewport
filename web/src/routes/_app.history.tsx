import { Duration, EmptyState, formatBytes, RelativeTime, SwitchRow } from '@aurimasniekis/ts-x-ui'
import { ListLayout, Page } from '@aurimasniekis/ts-x-ui/layouts'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { asBoolean, asOneOf, asText, searchParams } from '@aurimasniekis/ts-x-ui/router'
import { DataTable, type Column } from '@aurimasniekis/ts-x-ui/tables'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { History as HistoryIcon, Monitor } from 'lucide-react'
import { address, historyQuery, type Session } from '@/library/queries'
import { endText } from '@/session/problems'
import { SessionState } from '@/session/session-state'

const ends = ['disconnected', 'failed', 'expired'] as const

export const Route = createFileRoute('/_app/history')({ validateSearch: searchParams({ connection: asText, state: asOneOf(ends), all: asBoolean, cursor: asText }), component: HistoryPage })

function HistoryPage() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const mayAll = useCan('sessions:read-all')
  const q = useQuery(historyQuery({ connection_id: search.connection, state: search.state, all: search.all, cursor: search.cursor, limit: 25 }))
  const ask = (patch: Partial<typeof search>) => void navigate({ search: (old) => ({ ...old, cursor: undefined, ...patch }), replace: true })
  const columns: Column<Session>[] = [
    { id: 'name', header: 'Machine', rowHeader: true, cell: (s) => <span className="flex flex-col"><span>{s.name || s.host}</span><span className="font-mono text-meta text-muted">{address(s)}</span></span> }, // prettier-ignore
    ...(search.all ? [{ id: 'username', header: 'Person', cell: (s: Session) => s.username }] : []),
    { id: 'state', header: 'Ended', cell: (s) => <SessionState session={s} /> },
    { id: 'created_at', header: 'Started', cell: (s) => <RelativeTime value={s.created_at} /> },
    { id: 'duration', header: 'Took', from: 'md', align: 'right', cell: (s) => (s.connected_at ? <Duration start={s.connected_at} end={s.ended_at ?? null} /> : '–') },
    { id: 'bytes_sent', header: 'Sent', from: 'lg', align: 'right', cell: (s) => formatBytes(s.bytes_sent) },
  ]
  return (
    <ListLayout header={<Page.Header title="History" description="Sessions, the newest first. What was on the screen is never kept." />}>
      <DataTable
        label="Sessions"
        mode="server"
        columns={columns}
        rows={q.data?.items ?? undefined}
        rowId={(s) => s.id}
        rowLabel={(s) => s.name || s.host}
        busy={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        filters={{ state: search.state }}
        onFiltersChange={(f) => ask({ state: f.state as (typeof ends)[number] | undefined, connection: undefined })}
        cursor={{ hasPrevious: !!search.cursor, hasNext: !!q.data?.next_cursor, onPrevious: () => window.history.back(), onNext: () => void navigate({ search: (old) => ({ ...old, cursor: q.data?.next_cursor }) }) }}
        renderExpanded={(s) => (
          <p className="text-[13px] text-secondary">
            {endText(s)} {s.reconnects ? `It was reconnected ${s.reconnects === 1 ? 'once' : `${s.reconnects} times`}.` : ''} Shown from {s.client_ip}.
          </p>
        )}
        rowActions={(s) => [!!s.connection_id && { label: 'Connect again', icon: <Monitor />, onSelect: () => void navigate({ to: '/connect/$id', params: { id: s.connection_id } }) }]}
        toolbar={
          <>
            <DataTable.Filter column="state" label="Ended" options={[{ value: 'disconnected', label: 'Disconnected' }, { value: 'failed', label: 'Failed' }, { value: 'expired', label: 'Expired' }]} />
            {mayAll && (
              <SwitchRow label="Everybody" checked={!!search.all} onCheckedChange={(on) => ask({ all: on || undefined })} />
            )}
          </>
        }
        empty={<EmptyState icon={HistoryIcon} title="No sessions yet" description="Every session you open is listed here." />}
      />
    </ListLayout>
  )
}
