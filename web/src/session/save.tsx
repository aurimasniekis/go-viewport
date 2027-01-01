import * as React from 'react'
import { Button, Dialog, formatBytes, Progress, Text } from '@aurimasniekis/ts-x-ui'

/** The file is held in memory, and a phone closes a page that takes too much. */
export const SAVE_LIMIT = 100 << 20

const inSafari = 'Open ViewPort in Safari, sign in and save the file there.'
const refused = `This device does not let the app share this file. ${inSafari}`

type Step = { at: 'loading'; done: number; total?: number } | { at: 'ready'; file: File; note?: string } | { at: 'end'; text: string; again?: boolean }

export interface SaveDialogProps {
  url: string
  name: string
  /** Where it is known before loading. */
  size?: number
  limit?: number
  /** The button that opened the dialog, which gets the focus back. */
  from?: HTMLElement | null
  onClose: () => void
}

/**
 * In an app on the Home Screen of an iPhone, a download ends on a screen with no
 * way back (WebKit bugs 290847 and 236943). There, where inIosApp says so, this
 * loads the file inside the page and hands it to the share sheet, and no address
 * of an attachment is opened. It shares on a second tap: the first one is used up
 * by the time the file is here.
 */
export function SaveDialog({ url, name, size, limit = SAVE_LIMIT, from, onClose }: SaveDialogProps) {
  const tooLarge = `${size === undefined ? 'This file is' : `This file has ${formatBytes(size)}, which is`} more than the ${formatBytes(limit)} the app can save. ${inSafari}`
  // What can be said without loading anything.
  const start = (): Step => {
    // The file is asked for with the sign-in of this person, so only of ViewPort.
    if (new URL(url, location.href).origin !== location.origin) return { at: 'end', text: 'The file did not arrive. Its address is not one of ViewPort.' }
    if (!navigator.share || !navigator.canShare) return { at: 'end', text: refused }
    if (size !== undefined && size > limit) return { at: 'end', text: tooLarge }
    return { at: 'loading', done: 0, total: size }
  }
  const [step, setStep] = React.useState(start)
  const [attempt, setAttempt] = React.useState(0)
  const request = React.useRef<AbortController>(undefined)
  const loads = step.at === 'loading'
  const sharing = React.useRef(false)

  React.useEffect(() => {
    if (!loads) return
    const abort = new AbortController()
    request.current = abort
    // Nothing of an attempt that was given up may show.
    const show = (next: Step) => abort.signal.aborted || setStep(next)
    load(url, abort.signal, limit, size, (done, total) => show({ at: 'loading', done, total })).then(
      (parts) => {
        if (!parts) {
          show({ at: 'end', text: tooLarge })
          abort.abort()
          return
        }
        const file = new File(parts, name, { type: 'application/octet-stream' })
        show(navigator.canShare({ files: [file] }) ? { at: 'ready', file } : { at: 'end', text: refused })
      },
      (e: unknown) => show({ at: 'end', text: `The file did not arrive. ${e instanceof Refusal ? e.message : 'Check the connection and try again.'}`, again: true }),
    )
    // Closing the dialog, or leaving the session, stops it and lets the memory go.
    return () => abort.abort()
    // One request for each attempt: what is shown of it must not start another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  const cancel = () => {
    request.current?.abort()
    setStep({ at: 'end', text: 'Canceled. Nothing was saved.', again: true })
  }
  const again = () => {
    setStep(start())
    setAttempt((n) => n + 1)
  }
  // Called from the tap itself, without anything awaited before, or the browser refuses.
  const share = (file: File) => {
    // A tap while the sheet opens would be refused, and read as a failure.
    if (sharing.current) return
    sharing.current = true
    void navigator
      .share({ files: [file] })
      .then(
        () => setStep({ at: 'end', text: 'Handed to the share sheet.' }),
        (e: unknown) => setStep({ at: 'ready', file, note: (e as Error).name === 'AbortError' ? 'Nothing was shared. Tap Share to choose again.' : 'The share sheet did not open. Tap Share to try again.' }),
      )
      .finally(() => (sharing.current = false))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Only its own buttons close it: a tap beside it must not throw the file away. Escape must not reach the panel behind it. */}
      <Dialog.Content
        title="Save a file"
        description={<span className="wrap-anywhere">{name}</span>}
        size="sm"
        dismissible={false}
        onKeyDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          from?.focus()
        }}
      >
        <div className="flex flex-col gap-3">
          {step.at === 'loading' && (
            <>
              <Progress label={`Loading ${name}`} value={step.total === undefined ? undefined : step.done} max={Math.max(step.total ?? 0, 1)} />
              <Text size="meta" tone="muted">
                {step.total === undefined ? `${formatBytes(step.done)} loaded` : `${formatBytes(step.done)} of ${formatBytes(step.total)}`}
              </Text>
            </>
          )}
          <div role="status" className="flex flex-col gap-2">
            {step.at === 'ready' && <Text>{step.note ?? 'The file is here. Tap Share, then choose where it goes, such as “Save to Files”.'}</Text>}
            {step.at === 'end' && <Text>{step.text}</Text>}
          </div>
          <Dialog.Footer className="mt-2">
            <Button onClick={loads ? cancel : onClose}>{loads ? 'Cancel' : 'Close'}</Button>
            {step.at === 'end' && step.again && (
              <Button variant="primary" onClick={again}>
                Try again
              </Button>
            )}
            {step.at === 'ready' && (
              <Button variant="primary" onClick={() => share(step.file)}>
                Share
              </Button>
            )}
          </Dialog.Footer>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}

/** Why the server's answer is not the file. */
class Refusal extends Error {}

/** The parts of the file, or nothing when it is larger than the limit. */
async function load(url: string, signal: AbortSignal, limit: number, size: number | undefined, progress: (done: number, total?: number) => void) {
  const res = await fetch(url, { signal })
  if (!res.ok) {
    const problem = (await res.json().catch(() => undefined)) as { detail?: string } | undefined
    throw new Refusal(problem?.detail ? `The server says: ${problem.detail}.` : `The server answered ${res.status}.`)
  }
  // Such as a sign-in page that a proxy answers with 200.
  if (!/^attachment\b/i.test(res.headers.get('Content-Disposition') ?? '')) throw new Refusal('Something else answered, such as a sign-in page. Sign in again, then try again.')
  // A proxy that compresses gives the length of what it sends, not of the file.
  const encoding = res.headers.get('Content-Encoding')
  const length = encoding && encoding !== 'identity' ? null : res.headers.get('Content-Length')
  const total = size ?? (length === null ? undefined : Number(length))
  if (total !== undefined && total > limit) return undefined
  const reader = res.body!.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let done = 0
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    done += next.value.byteLength
    if (done > limit) return undefined
    parts.push(next.value)
    progress(done, total)
  }
  // A part must not be taken for the whole.
  if (total !== undefined && done !== total) throw new Error('incomplete')
  return parts
}
