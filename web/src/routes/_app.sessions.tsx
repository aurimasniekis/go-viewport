import * as React from 'react'
import { Duration, EmptyState, Segmented } from '@aurimasniekis/ts-x-ui'
import { useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { useAuth } from '@aurimasniekis/ts-x-ui/auth'
import { ListLayout, Page } from '@aurimasniekis/ts-x-ui/layouts'
import { useConfirm } from '@aurimasniekis/ts-x-ui/notifications'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { DataTable, type Column } from '@aurimasniekis/ts-x-ui/tables'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { MonitorPlay, Power, SquareArrowOutUpRight } from 'lucide-react'
import { api } from '@/api'
import { address, sessionsQuery, type Session } from '@/library/queries'
import { SessionState } from '@/session/session-state'

export const Route = createFileRoute('/_app/sessions')({ component: Sessions })

function Sessions() {
  const navigate = Route.useNavigate()
  const { me } = useAuth()
  const mayAll = useCan('sessions:read-all')
  const mayEnd = useCan('sessions:terminate')
  const [all, setAll] = React.useState(false)
  const q = useQuery(sessionsQuery(all))
  const confirm = useConfirm()
  const mine = (s: Session) => s.user_id === me?.user?.id
  const end = useAppMutation({ mutationFn: (s: Session) => api.delete('/sessions/{id}', { path: { id: s.id } }), success: 'The session was ended.', invalidate: [['sessions']] })
  const columns: Column<Session>[] = [
    { id: 'name', header: 'Machine', rowHeader: true, cell: (s) => <span className="flex flex-col"><span>{s.name || s.host}</span><span className="font-mono text-meta text-muted">{address(s)}</span></span>, value: (s) => `${s.name} ${s.host}` }, // prettier-ignore
    ...(all ? [{ id: 'username', header: 'Person', cell: (s: Session) => s.username }] : []),
    { id: 'state', header: 'State', cell: (s) => <SessionState session={s} /> },
    { id: 'client_ip', header: 'From', from: 'md', cell: (s) => <span className="font-mono text-meta">{s.client_ip}</span> },
    { id: 'created_at', header: 'Open for', from: 'sm', align: 'right', cell: (s) => <Duration start={s.created_at} /> },
  ]
  return (
    <ListLayout header={<Page.Header title="Sessions" description="Remote desktops that are open now." actions={mayAll && <Segmented label="Whose sessions" value={all ? 'all' : 'mine'} onValueChange={(v) => setAll(v === 'all')} options={[{ value: 'mine', label: 'Mine' }, { value: 'all', label: 'Everybody' }]} />} />}>
      <DataTable
        label="Open sessions"
        columns={columns}
        rows={q.data}
        rowId={(s) => s.id}
        rowLabel={(s) => s.name || s.host}
        error={q.error}
        onRetry={() => void q.refetch()}
        onRowClick={(s) => mine(s) && void navigate({ to: '/session/$id', params: { id: s.id } })}
        rowActions={(s) => [
          mine(s) && { label: 'Show', icon: <SquareArrowOutUpRight />, onSelect: () => void navigate({ to: '/session/$id', params: { id: s.id } }) },
          (mine(s) || mayEnd) && {
            label: 'Disconnect',
            icon: <Power />,
            destructive: true,
            onSelect: () => void confirm({ title: `Disconnect ${s.name || s.host}?`, description: 'Programs on the machine keep running.', confirmLabel: 'Disconnect', tone: 'danger' }).then((ok) => ok && end.mutate(s)),
          },
        ]}
        empty={<EmptyState icon={MonitorPlay} title="No open sessions" description="Connect to a machine from the library." />}
      />
    </ListLayout>
  )
}
