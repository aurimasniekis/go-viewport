import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopClient, State } from '@/desktop/client'
import { SessionSidePanel } from './panel'
import { SaveDialog } from './save'

const url = '/api/v1/sessions/ses_1/files/7/0'
const fetched = vi.fn<(url: string, init: { signal: AbortSignal }) => Promise<Response>>()
const share = vi.fn<(data: { files: File[] }) => Promise<void>>()
const canShare = vi.fn<(data: { files: File[] }) => boolean>()

const device = (properties: object) => {
  for (const [name, value] of Object.entries(properties)) Object.defineProperty(navigator, name, { value, configurable: true })
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetched)
  fetched.mockReset()
  share.mockReset().mockResolvedValue(undefined)
  canShare.mockReset().mockReturnValue(true)
  device({ share, canShare })
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of ['standalone', 'share', 'canShare']) delete (navigator as unknown as Record<string, unknown>)[name]
})

/** A response whose pieces the test hands out. */
function stream(headers: Record<string, string> = {}) {
  let body!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (body = c) }), { headers })
  fetched.mockImplementation(async (_, { signal }) => {
    signal.addEventListener('abort', () => body.error(new DOMException('aborted', 'AbortError')))
    return response
  })
  return {
    send: (text: string) => act(async () => body.enqueue(new TextEncoder().encode(text))),
    end: () => act(async () => body.close()),
    cut: () => act(async () => body.error(new TypeError('network'))),
  }
}

const panel = (size: number | null) => {
  const state = {
    session: { id: 'ses_1', options: { options: { files: 'bidirectional' } } },
    remoteFiles: { id: 7, files: [{ index: 0, name: 'report.txt', size, folder: false }] },
    transfers: [],
  } as unknown as State
  return render(<SessionSidePanel tab="files" onTab={() => {}} client={{} as DesktopClient} state={state} onFiles={() => {}} />)
}

const dialog = (props: { size?: number; limit?: number } = {}) => render(<SaveDialog url={url} name="report.txt" onClose={() => {}} {...props} />)
const click = (name: string) => userEvent.click(screen.getByRole('button', { name }))

describe('saving a file of the machine', () => {
  it.each([undefined, false])('is a plain download outside an app (standalone: %s)', (standalone) => {
    device({ standalone })
    panel(6)
    const link = screen.getByRole('link', { name: 'Save report.txt' })
    expect(link).toHaveAttribute('href', url)
    expect(link).toHaveAttribute('download', 'report.txt')
    expect(screen.queryByRole('button', { name: 'Save report.txt' })).toBeNull()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('loads the file in the page in an app, and shares it on a second tap', async () => {
    device({ standalone: true })
    const file = stream()
    panel(6)
    expect(screen.queryByRole('link', { name: 'Save report.txt' })).toBeNull()
    expect(document.querySelector('a[href^="/api/"]')).toBeNull()
    await click('Save report.txt')
    await file.send('abc')
    expect(screen.getByRole('progressbar', { name: 'Loading report.txt' })).toHaveAttribute('aria-valuenow', '3')
    await file.send('def')
    await file.end()
    await screen.findByRole('button', { name: 'Share' })
    expect(share).not.toHaveBeenCalled()
    await click('Share')
    const shared = share.mock.calls[0]![0].files[0]!
    expect([shared.name, shared.size]).toEqual(['report.txt', 6])
    await screen.findByText('Handed to the share sheet.')
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
    expect(document.querySelector('a[href^="/api/"]')).toBeNull()
  })

  it('keeps the file when the share sheet is closed or does not open', async () => {
    const file = stream()
    dialog()
    await file.send('abc')
    await file.end()
    share.mockRejectedValueOnce(new DOMException('no', 'AbortError')).mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    await click('Share')
    await screen.findByText('Nothing was shared. Tap Share to choose again.')
    await click('Share')
    await screen.findByText('The share sheet did not open. Tap Share to try again.')
    await click('Share')
    await screen.findByText('Handed to the share sheet.')
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('says when the device refuses to share the file', async () => {
    canShare.mockReturnValue(false)
    const file = stream()
    dialog()
    await file.send('abc')
    await file.end()
    await screen.findByText(/does not let the app share this file. Open ViewPort in Safari/)
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
  })

  it('loads nothing where files cannot be shared', () => {
    device({ share: undefined })
    dialog()
    expect(screen.getByText(/does not let the app share this file/)).toBeInTheDocument()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('loads nothing of a file that is known to be too large', () => {
    device({ standalone: true })
    dialog({ size: 200 << 20 })
    expect(screen.getByText(/more than the .* the app can save. Open ViewPort in Safari/)).toBeInTheDocument()
    expect(fetched).not.toHaveBeenCalled()
  })

  it('stops a file of unknown size at the limit', async () => {
    const file = stream()
    dialog({ limit: 4 })
    await file.send('abc')
    await file.send('def')
    await screen.findByText(/This file is more than the .* the app can save/)
    expect(fetched.mock.calls[0]![1].signal.aborted).toBe(true)
  })

  it('can be canceled and tried again', async () => {
    const file = stream()
    dialog()
    await file.send('abc')
    await click('Cancel')
    expect(fetched.mock.calls[0]![1].signal.aborted).toBe(true)
    await screen.findByText('Canceled. Nothing was saved.')
    const second = stream()
    await click('Try again')
    await second.send('abc')
    await second.end()
    await screen.findByRole('button', { name: 'Share' })
  })

  it('stops loading when it is taken away', async () => {
    stream()
    const view = dialog()
    await waitFor(() => expect(fetched).toHaveBeenCalled())
    view.unmount()
    expect(fetched.mock.calls[0]![1].signal.aborted).toBe(true)
  })

  it('says what the server refused', async () => {
    fetched.mockResolvedValue(Response.json({ detail: 'the remote machine did not answer; copy it there again' }, { status: 503 }))
    dialog()
    await screen.findByText('The file did not arrive. The server says: the remote machine did not answer; copy it there again.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it.each([
    ['breaks off', async (file: ReturnType<typeof stream>) => file.cut()],
    ['ends early', async (file: ReturnType<typeof stream>) => file.end()],
  ])('does not take a part for the whole when the loading %s', async (_, stop) => {
    const file = stream({ 'Content-Length': '6' })
    dialog()
    await file.send('abc')
    await stop(file)
    await screen.findByText('The file did not arrive. Check the connection and try again.')
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
  })
})
