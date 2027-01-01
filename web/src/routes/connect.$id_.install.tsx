import * as React from 'react'
import { Button, Card, Center, ErrorState, Heading, Spinner } from '@aurimasniekis/ts-x-ui'
import { ApiError } from '@aurimasniekis/ts-x-ui/api'
import { AuthGuard } from '@aurimasniekis/ts-x-ui/auth'
import { NavLink, useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { InstallApp } from '@/install/install-app'
import { manifestPath, useAppTags } from '@/install/tags'
import { manifestQuery } from '@/library/queries'
import { appConnection, startedAt } from '@/session/address'

/**
 * Installs the app of a connection. Unlike /connect/<id> it starts no session,
 * so somebody can stay and use the browser's Share menu.
 */
export const Route = createFileRoute('/connect/$id_/install')({
  component: () => (
    <AuthGuard permission="connections:connect">
      <Page />
    </AuthGuard>
  ),
})

function Page() {
  const { id } = Route.useParams()
  return <Install key={id} id={id} />
}

function Install({ id }: { id: string }) {
  const manifest = useQuery(manifestQuery(id))
  const gone = manifest.error instanceof ApiError && manifest.error.status === 404
  const data = gone ? undefined : manifest.data
  useAppTags(id, data)
  // An iPhone may save this address instead of the app's start. Opened from that
  // icon, the app goes on to the connection.
  const own = startedAt(`/connect/${id}/install`)
  const { navigate } = useNavigation()
  React.useEffect(() => {
    if (own) navigate(`/connect/${id}`, { replace: true })
  }, [own, id, navigate])

  const library = appConnection() ? (
    // Outside the app's scope, so the browser shows it.
    <a href="/" target="_blank" rel="noopener">
      Open the library
    </a>
  ) : (
    <NavLink to="/">Back to the library</NavLink>
  )
  if (own || (!data && !manifest.isError))
    return (
      <Center className="min-h-dvh">
        <Spinner />
      </Center>
    )
  if (!data && !gone)
    return (
      <Center className="min-h-dvh">
        <ErrorState title="The app could not be loaded" error={manifest.error} onRetry={() => void manifest.refetch()} />
      </Center>
    )
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <Card.Content className="flex flex-col gap-5">
          <Heading level={1} size="title">
            {data ? 'Install as an app' : 'This connection is not there'}
          </Heading>
          {data ? <InstallApp name={data.short_name} icon={data.icons.find((i) => i.sizes === '180x180')?.src} manifest={manifestPath(id)} /> : <p>It was deleted, or you may no longer use it. Ask an administrator.</p>}
          <Button asChild variant="ghost" block>
            {library}
          </Button>
        </Card.Content>
      </Card>
    </main>
  )
}
