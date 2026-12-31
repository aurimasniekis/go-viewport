import { QueryBoundary } from '@aurimasniekis/ts-x-ui/api'
import { Page } from '@aurimasniekis/ts-x-ui/layouts'
import { asText, searchParams } from '@aurimasniekis/ts-x-ui/router'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ConnectionEditor, emptyConnection, inputOf } from '@/library/connection-editor'
import { connectionQuery, foldersQuery, type ConnectionInput } from '@/library/queries'

export const Route = createFileRoute('/_app/connections/new')({ validateSearch: searchParams({ folder: asText, from: asText }), component: NewConnection })

function NewConnection() {
  const { folder, from } = Route.useSearch()
  const navigate = Route.useNavigate()
  const original = useQuery({ ...connectionQuery(from ?? ''), enabled: !!from })
  const folders = useQuery(foldersQuery)
  const home = () => void navigate({ to: '/' })
  const editor = (initial: ConnectionInput = { ...emptyConnection, folder_id: folder ?? '' }, shared = folder ? folders.data?.find((f) => f.id === folder)?.shared : undefined) => <ConnectionEditor initial={initial} shared={shared} onCancel={home} onSaved={home} />
  return (
    <Page>
      <Page.Header title={from ? 'Duplicate a connection' : 'New connection'} breadcrumbs={[{ label: 'Library', to: '/' }, { label: from ? 'Duplicate' : 'New' }]} back={{ to: '/', label: 'Library' }} />
      {from ? (
        <QueryBoundary query={original} title="The connection could not be loaded">
          {({ data }) => editor({ ...inputOf(data), name: `${data.name} (copy)` }, data.shared)}
        </QueryBoundary>
      ) : (
        !folders.isPending && editor()
      )}
    </Page>
  )
}
