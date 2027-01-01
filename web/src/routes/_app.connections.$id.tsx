import { Badge, Button, Card, KVList, RelativeTime, Text } from '@aurimasniekis/ts-x-ui'
import { QueryBoundary } from '@aurimasniekis/ts-x-ui/api'
import { DetailLayout, Page } from '@aurimasniekis/ts-x-ui/layouts'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useConnectionActions } from '@/library/actions'
import { ConnectionMenu } from '@/library/connection-card'
import { ConnectionEditor } from '@/library/connection-editor'
import { describe, optionGroups, sourceText } from '@/library/options'
import { connectionQuery, effectiveQuery, foldersQuery, folderTree, historyQuery, machine, type Connection } from '@/library/queries'
import { SessionState } from '@/session/session-state'

export const Route = createFileRoute('/_app/connections/$id')({ component: ConnectionPage })

function ConnectionPage() {
  const { id } = Route.useParams()
  const q = useQuery(connectionQuery(id))
  return (
    <QueryBoundary query={q} title="The connection could not be loaded">
      {({ data, etag }) => <Detail key={data.id} connection={data} etag={etag} />}
    </QueryBoundary>
  )
}

function Detail({ connection: c, etag }: { connection: Connection; etag: string }) {
  const navigate = Route.useNavigate()
  const act = useConnectionActions()
  const folders = useQuery(foldersQuery)
  const history = useQuery(historyQuery({ connection_id: c.id, limit: 5 }))
  return (
    <DetailLayout
      header={
        <Page.Header
          title={c.name}
          description={machine(c)}
          breadcrumbs={[{ label: 'Library', to: '/' }, { label: c.name }]}
          back={{ to: '/', label: 'Library' }}
          actions={
            <>
              <Button variant="primary" onClick={() => act.connect(c)}>
                Connect
              </Button>
              <ConnectionMenu connection={c} folders={folderTree(folders.data ?? [])} />
            </>
          }
        />
      }
      aside={
        <>
          <Card title="Facts">
            <KVList
              items={[
                ...(c.fallback_hosts?.length ? [{ label: 'Addresses, in order', value: [c.host, ...c.fallback_hosts].join(', '), mono: true }] : []),
                { label: 'Belongs to', value: c.shared ? 'Everybody with access' : 'You' },
                { label: 'Last used by you', value: c.last_connected_at ? <RelativeTime value={c.last_connected_at} /> : 'Never' },
                { label: 'Changed', value: <RelativeTime value={c.updated_at} /> },
                { label: 'Identifier', value: c.id, mono: true },
              ]}
            />
          </Card>
          <Card title="Last sessions">
            {!history.data?.items?.length ? (
              <Text tone="muted">None yet.</Text>
            ) : (
              <ul className="flex flex-col gap-2">
                {history.data.items.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2">
                    <RelativeTime value={s.created_at} />
                    <SessionState session={s} />
                  </li>
                ))}
              </ul>
            )}
            <Button asChild variant="link" className="mt-3">
              <NavLink to={`/history?connection=${c.id}`}>All sessions of it</NavLink>
            </Button>
          </Card>
          <Effective id={c.id} />
        </>
      }
    >
      {c.editable ? (
        <ConnectionEditor connection={c} etag={etag} onCancel={() => void navigate({ to: '/' })} onSaved={() => undefined} />
      ) : (
        <Card title="Description">
          <Text tone={c.description ? 'secondary' : 'muted'} className="whitespace-pre-wrap">
            {c.description || 'None.'}
          </Text>
        </Card>
      )}
    </DetailLayout>
  )
}

/** What a session would have, and why. */
function Effective({ id }: { id: string }) {
  const q = useQuery(effectiveQuery(id))
  if (!q.data) return null
  const { options, origins } = q.data
  const rows = optionGroups.flatMap((g) => g.fields).filter((f) => origins[f.name]?.source !== 'default' && (!f.when || f.when(options)))
  return (
    <Card title="In your session">
      {rows.length ? (
        <KVList
          items={rows.map((f) => ({
            label: f.label,
            value: (
              <span className="flex flex-wrap items-center gap-1.5">
                {describe(f, options[f.name])} <Badge tone={origins[f.name]?.source === 'policy' ? 'warning' : 'neutral'}>{sourceText(origins[f.name])}</Badge>
              </span>
            ),
          }))}
        />
      ) : (
        <Text tone="muted">Every option has its default.</Text>
      )}
    </Card>
  )
}
