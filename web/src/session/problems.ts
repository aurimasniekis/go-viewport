import type { Session, State } from '@/desktop/client'

/** What each kind of problem means and what to do next. The server's message is shown below it. */
const problems: Record<string, [title: string, advice: string]> = {
  certificate: ['The certificate is not trusted', 'Compare the fingerprint with the one of the machine before you trust it.'],
  certificate_changed: ['The certificate of the machine changed', 'This happens when the machine was set up again or its certificate renewed, but also when somebody is in between. Compare the fingerprint first.'],
  authentication: ['The machine refused the sign-in', 'Check the user name, the domain and the password.'],
  account: ['The account may not sign in', 'It may be locked, expired or not allowed to use remote desktop. Ask who manages the machine.'],
  negotiation: ['The machine and ViewPort found no common security', 'The connection may require network level authentication that the machine does not offer. See the Security tab of the connection.'],
  refused: ['The machine refused the connection', 'Check that remote desktop is on, and the port.'],
  unreachable: ['The machine cannot be reached', 'Check that it is on, and that the ViewPort server can reach its network.'],
  timeout: ['The machine did not answer in time', 'It may be off or behind a firewall. Try again.'],
  dns: ['The name of the machine was not found', 'Check the address of the connection.'],
  destination: ['This address is not allowed', 'An administrator decides which machines may be reached.'],
  tls: ['No secure connection was possible', 'The machine may offer only outdated encryption.'],
  protocol: ['The machine sent something unexpected', 'Try again. If it happens every time, report it with the message below.'],
  closed: ['The machine closed the connection', 'Try again.'],
  transport: ['The line to the machine broke', 'Try again.'],
  redirected: ['The machine sent the connection elsewhere', 'Connect to the machine it names directly.'],
  replaced: ['Somebody else signed in', 'Another connection took over the session on the machine.'],
  remote_idle: ['The machine ended the idle session', 'Connect again to go on.'],
  remote_limit: ['The time limit of the machine was reached', 'Connect again to go on.'],
  configuration: ['The options of the connection do not fit', 'Change them and try again.'],
  server: ['ViewPort could not start the connection', 'Try again. An administrator finds more in the log of the server.'],
  denied: ['You may not open this connection', 'Ask an administrator for access.'],
  revoked: ['You may no longer open this connection', 'Ask an administrator for access.'],
  worker: ['The connection stopped unexpectedly', 'Try again. An administrator finds more in the log of the server.'],
}

const noAddress: [string, string] = ['No address of the machine could be used', 'Check that the machine is on and connected to a network ViewPort reaches. Then try again, or check the addresses of the connection.']

/** `none` says that none of several addresses could be used. */
export const problemText = (cls: string | undefined, none = false): [string, string] => (none && ['refused', 'unreachable', 'timeout', 'dns'].includes(cls ?? '') ? noAddress : (problems[cls ?? ''] ?? ['The connection failed', 'Try again.']))

const reasons: Record<string, string> = {
  user: 'You disconnected. Programs on the machine keep running.',
  signed_out: 'You signed out of the machine.',
  remote: 'The machine ended the session.',
  terminated: 'An administrator ended the session.',
  detached: 'No browser showed the session for a while.',
  idle: 'The session was not used for a while.',
  max_duration: 'The session reached its longest duration.',
  revoked: 'You may no longer use this connection.',
  server_restart: 'The ViewPort server was restarted. Connect again to go on.',
}

export function endText(s: Pick<Session, 'end_reason' | 'end_message'> | undefined): string {
  return reasons[s?.end_reason ?? ''] ?? (s?.end_message || problemText(s?.end_reason)[1])
}

function connecting({ host, hosts, connected_at }: Session): string {
  const at = hosts?.indexOf(host) ?? -1
  if (at < 0) return `Connecting to ${host}…`
  const of = `(${at + 1} of ${hosts!.length})`
  // Before the first picture, a later address means that the ones before it did not work.
  return at > 0 && !connected_at ? `Trying the next address: ${host} ${of}…` : `Connecting to ${host} ${of}…`
}

export function progressText(state: State): string {
  if (state.link === 'connecting') return 'Opening the session…'
  switch (state.session?.state) {
    case 'created':
    case 'authorizing':
      return 'Checking the connection…'
    case 'connecting':
      return connecting(state.session)
    case 'connected':
      return 'Waiting for the picture…'
    default:
      return 'Please wait…'
  }
}
