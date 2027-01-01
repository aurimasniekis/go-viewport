import * as React from 'react'
import { Button, Card, Center, ErrorState, Heading, Spinner, Text } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage } from '@aurimasniekis/ts-x-ui/api'
import { AuthGuard } from '@aurimasniekis/ts-x-ui/auth'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useAppTags } from '@/install/tags'
import { connectionQuery, credentialsQuery, effectiveQuery, machine, manifestQuery, statusQuery } from '@/library/queries'
import { appConnection, closedByHand, sessionPath, setClosedByHand } from '@/session/address'
import { SignInForm } from '@/session/sign-in-form'
import { useStartSession } from '@/session/start'

/** The address of a connection that can be shared or kept as a bookmark. It holds no secret. */
export const Route = createFileRoute('/connect/$id')({
  component: () => (
    <AuthGuard permission="connections:connect">
      <Connect />
    </AuthGuard>
  ),
})

function Connect() {
  const { id } = Route.useParams()
  const connection = useQuery(connectionQuery(id))
  const status = useQuery({ ...statusQuery(id), staleTime: 0 })
  const effective = useQuery(effectiveQuery(id))
  const credentials = useQuery(credentialsQuery)
  const start = useStartSession()
  const [again, setAgain] = React.useState(false)
  // A saved password may not go to every address, such as one added later.
  const [answer, setAnswer] = React.useState<'saved' | 'enter'>()
  const c = connection.data?.data
  useAppTags(id, useQuery({ ...manifestQuery(id), enabled: !!c }).data)
  const app = appConnection()
  const { navigate } = useNavigation()
  const [closed, setClosed] = React.useState(closedByHand)
  const resume = () => {
    setClosedByHand(false)
    setClosed(false)
  }
  const open = status.data?.open ?? []
  const saved = !!c?.credential_id || !!status.data?.saved_login
  const missing = status.data?.saved_login_missing ?? []
  const ask = saved && missing.length > 0 && !answer
  const direct = saved && !ask && answer !== 'enter'
  const hidpi = effective.data?.options.hidpi ?? true
  const { mutate } = start
  const begun = React.useRef(false)
  // An app comes here right after a session was closed, so it waits for news.
  const ready = !!c && !!status.data && !effective.isPending && (!app || status.isFetchedAfterMount)
  // An app goes straight back to its one running session and takes it over.
  const back = app && ready && !closed && !again && open.length === 1 ? open[0]!.id : undefined
  React.useEffect(() => {
    if (back) navigate(sessionPath(back), { replace: true })
  }, [back, navigate])
  React.useEffect(() => {
    // With a saved credential there is nothing to ask, unless a session is open.
    if (!ready || !direct || closed || begun.current || (open.length > 0 && !again)) return
    begun.current = true
    mutate({ connection_id: id, hidpi })
  }, [ready, direct, closed, open.length, again, mutate, id, hidpi])

  const library = app ? (
    // Outside the app's scope, so the browser shows it.
    <a href="/" target="_blank" rel="noopener">
      Open the library
    </a>
  ) : (
    <NavLink to="/">Back to the library</NavLink>
  )
  if (connection.error instanceof ApiError && connection.error.status === 404)
    return (
      <Center className="min-h-dvh p-4">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <Heading level={1} size="title">
            This connection is not there
          </Heading>
          <Text>It was deleted, or you may no longer use it. Ask an administrator.{app && ' If it is gone for good, remove this app from your device.'}</Text>
          <Button asChild variant="ghost">
            {library}
          </Button>
        </div>
      </Center>
    )
  if (connection.isError)
    return (
      <Center className="min-h-dvh">
        <ErrorState title="The connection could not be loaded" error={connection.error} onRetry={() => void connection.refetch()} />
      </Center>
    )
  if (!ready || !c)
    return (
      <Center className="min-h-dvh">
        <Spinner />
      </Center>
    )
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <Card.Content className="flex flex-col gap-5">
          <div>
            <Heading level={1} size="title">
              {c.name}
            </Heading>
            <Text tone="muted" mono>
              {machine(c)}
            </Text>
          </div>
          {open.length > 0 && !again ? (
            <div className="flex flex-col gap-2">
              <Text>You have an open session on this machine.</Text>
              <Button asChild variant="primary" block>
                <NavLink to={sessionPath(open[0]!.id)} onClick={resume}>
                  Go back to it
                </NavLink>
              </Button>
              <Button
                block
                onClick={() => {
                  resume()
                  setAgain(true)
                }}
              >
                Open another one
              </Button>
            </div>
          ) : ask ? (
            <div className="flex flex-col gap-2">
              <Text>Your saved password does not go to {missing.join(', ')}.</Text>
              <Button variant="primary" block onClick={() => setAnswer('enter')}>
                Enter the password again
              </Button>
              <Button
                block
                onClick={() => {
                  resume()
                  setAnswer('saved')
                }}
              >
                Connect without it there
              </Button>
            </div>
          ) : direct ? (
            closed ? (
              <Button variant="primary" block onClick={resume}>
                Connect
              </Button>
            ) : start.isError ? (
              <ErrorState title="The session could not be opened" error={start.error} onRetry={() => mutate({ connection_id: id, hidpi })} />
            ) : (
              <div role="status" className="flex items-center gap-3">
                <Spinner label="" /> Connecting…
              </div>
            )
          ) : (
            <SignInForm
              username={c.username}
              domain={c.domain}
              credentials={(credentials.data ?? []).filter((x) => !x.shared)}
              mayRemember
              rememberAtFirst={missing.length > 0}
              busy={start.isPending}
              error={start.isError ? errorMessage(start.error) : undefined}
              onSubmit={(v) => mutate({ connection_id: id, hidpi, ...v })}
            >
              {missing.length > 0 && <Text>Enter the password and remember it, so that it also goes to {missing.join(', ')}.</Text>}
            </SignInForm>
          )}
          <Button asChild variant="ghost" block>
            {library}
          </Button>
        </Card.Content>
      </Card>
    </main>
  )
}
