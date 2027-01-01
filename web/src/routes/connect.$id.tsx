import * as React from 'react'
import { Button, Card, Center, ErrorState, formatDateTime, Heading, Spinner, Text } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage } from '@aurimasniekis/ts-x-ui/api'
import { AuthGuard } from '@aurimasniekis/ts-x-ui/auth'
import { NavLink } from '@aurimasniekis/ts-x-ui/navigation'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useAppTags } from '@/install/tags'
import { connectionQuery, credentialsQuery, effectiveQuery, machine, manifestQuery, statusQuery } from '@/library/queries'
import { appConnection, closedByHand, sessionPath, setClosedByHand } from '@/session/address'
import { SessionState } from '@/session/session-state'
import { SignInForm } from '@/session/sign-in-form'
import { useStartSession } from '@/session/start'

/** The address of a connection that can be shared or kept as a bookmark. It holds no secret. */
export const Route = createFileRoute('/connect/$id')({
  component: () => (
    <AuthGuard permission="connections:connect">
      <Page />
    </AuthGuard>
  ),
})

// What was decided for one connection does not carry over to another.
function Page() {
  const { id } = Route.useParams()
  return <Connect key={id} id={id} />
}

function Connect({ id }: { id: string }) {
  const connection = useQuery(connectionQuery(id))
  const status = useQuery({ ...statusQuery(id), staleTime: 0 })
  const effective = useQuery(effectiveQuery(id))
  const credentials = useQuery(credentialsQuery)
  const [again, setAgain] = React.useState(false)
  // A saved password may not go to every address, such as one added later.
  const [answer, setAnswer] = React.useState<'saved' | 'enter'>()
  const c = connection.data?.data
  // A connection that was deleted meanwhile still has its old data here.
  const gone = connection.error instanceof ApiError && connection.error.status === 404
  const manifest = useQuery({ ...manifestQuery(id), enabled: !!c && !gone }).data
  useAppTags(id, gone ? undefined : manifest)
  const app = appConnection()
  const { navigate } = useNavigation()
  const [closed, setClosed] = React.useState(closedByHand)
  const open = status.data?.open ?? []
  const saved = !!c?.credential_id || !!status.data?.saved_login
  const missing = status.data?.saved_login_missing ?? []
  const ask = saved && missing.length > 0 && !answer
  const direct = saved && !ask && answer !== 'enter'
  const hidpi = effective.data?.options.hidpi
  const phone_room = effective.data?.options.phone_room
  const begun = React.useRef(false)
  // What the page does by itself is decided once, with the first fresh news
  // about the sessions. A later change, such as a session that somebody starts
  // or ends on another device, only changes what is shown.
  const [decided, setDecided] = React.useState<{ back?: string; connect: boolean }>()
  if (!decided && c && status.data && status.isFetchedAfterMount && !status.isError && !effective.isPending) {
    setDecided({
      // An app goes straight back to its one running session and takes it over.
      back: app && !closed && open.length === 1 ? open[0]!.id : undefined,
      // With a saved credential there is nothing to ask, unless a session is open.
      connect: direct && open.length === 0,
    })
  }
  // This page can outlive a start that was given up: it stays until the code of
  // the next one is there. Back again, it must not say that it still connects.
  const start = useStartSession(() => {
    begun.current = false
    setDecided((d) => d && { ...d, connect: false })
  })
  const { mutate } = start
  const back = decided?.back
  React.useEffect(() => {
    if (back) navigate(sessionPath(back), { replace: true })
  }, [back, navigate])
  const connect = !!decided?.connect
  React.useEffect(() => {
    if (!connect || !direct || closed || begun.current || (open.length > 0 && !again)) return
    begun.current = true
    mutate({ connection_id: id, hidpi, phone_room })
  }, [connect, direct, closed, open.length, again, mutate, id, hidpi, phone_room])
  const resume = () => {
    setClosedByHand(false)
    setClosed(false)
  }
  /** Somebody asked to be connected. */
  const tapped = () => {
    resume()
    setDecided((d) => d && { ...d, connect: true })
  }

  const library = app ? (
    // Outside the app's scope, so the browser shows it.
    <a href="/" target="_blank" rel="noopener">
      Open the library
    </a>
  ) : (
    <NavLink to="/">Back to the library</NavLink>
  )
  if (gone)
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
  // A connection that is being looked up again may turn out to be gone.
  if (!decided && c && !connection.isFetching && status.isError && status.isFetchedAfterMount)
    return (
      <Center className="min-h-dvh">
        <ErrorState title="The sessions could not be loaded" error={status.error} onRetry={() => void status.refetch()} />
      </Center>
    )
  if (!decided || !c)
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
              {open.length === 1 ? (
                <>
                  <Text>You have an open session on this machine.</Text>
                  <Button asChild variant="primary" block>
                    <NavLink to={sessionPath(open[0]!.id)} onClick={resume}>
                      Go back to it
                    </NavLink>
                  </Button>
                </>
              ) : (
                <>
                  <Text>You have {open.length} open sessions on this machine. Choose one to go back to it.</Text>
                  {/* The newest first, as the server sends them. */}
                  <ul aria-label="Open sessions" className="flex flex-col gap-2">
                    {open.map((s) => (
                      <li key={s.id}>
                        <Button asChild block className="h-auto flex-col gap-1 py-2 whitespace-normal pointer-coarse:h-auto">
                          <NavLink to={sessionPath(s.id)} onClick={resume}>
                            <span>Opened {formatDateTime(s.created_at)}</span>
                            <span className="flex max-w-full flex-wrap items-center justify-center gap-2">
                              {s.remote_user && <span className="min-w-0 text-meta break-all text-muted">as {s.remote_user}</span>}
                              <SessionState session={s} />
                            </span>
                          </NavLink>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <Button
                block
                onClick={() => {
                  tapped()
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
                  tapped()
                  setAnswer('saved')
                }}
              >
                Connect without it there
              </Button>
            </div>
          ) : direct ? (
            closed || !connect ? (
              <Button variant="primary" block onClick={tapped}>
                Connect
              </Button>
            ) : start.isError ? (
              <ErrorState title="The session could not be opened" error={start.error} onRetry={() => mutate({ connection_id: id, hidpi, phone_room })} />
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
              onSubmit={(v) => mutate({ connection_id: id, hidpi, phone_room, ...v })}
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
