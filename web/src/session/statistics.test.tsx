import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import type { DesktopClient, State } from '@/desktop/client'
import { StatisticsOverlay } from './statistics'

afterEach(cleanup)

const sound = { state: 'agreed', channel: 'rdpsnd', offered: ['PCM'], codec: 'PCM', rate: 44100, channels: 2, blocks: 12 }
const client = { measured: { drawn: 0, received: 0, drawMs: 0, remote: { sound } }, screen: { width: 0, height: 0, placement: { scale: 1 } }, sound: { state: 'playing' } } as unknown as DesktopClient
const withSound = (audio: string) => ({ session: { options: { options: { audio } } } }) as unknown as State

test('does not say playing once the session may no longer play here', () => {
  const view = render(<StatisticsOverlay client={client} state={withSound('local')} muted={false} />)
  expect(screen.getByText('Playing: PCM 44.1 kHz stereo, 12 blocks')).toBeTruthy()
  view.rerender(<StatisticsOverlay client={client} state={withSound('off')} muted={false} />)
  expect(screen.queryByText(/Playing/)).toBeNull()
  expect(screen.getByText('Not played in the browser')).toBeTruthy()
})
