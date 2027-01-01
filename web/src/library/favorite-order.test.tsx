import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type * as React from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { api, queryClient } from '@/api'
import { useFavoriteOrder } from './favorite-order'
import type { Connection } from './queries'

const list = ['a', 'b', 'c'].map((id) => ({ id, name: id }) as Connection)
const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>

// Every request waits until the test answers it.
const sent: { ids: string[]; answer: (e?: Error) => void }[] = []
const reload = vi.spyOn(queryClient, 'invalidateQueries')

beforeEach(() => {
  sent.length = 0
  reload.mockClear()
  vi.spyOn(api, 'put').mockImplementation(((_: string, o: { body: { connection_ids: string[] } }) =>
    new Promise<void>((ok, fail) => sent.push({ ids: o.body.connection_ids, answer: (e) => (e ? fail(e) : ok()) }))) as unknown as typeof api.put)
})

const names = (l: Connection[]) => l.map((c) => c.id).join()

it('lets two quick moves build on each other and sends them in turn', async () => {
  const { result } = renderHook(() => useFavoriteOrder(list), { wrapper })
  // Both before the screen is drawn again.
  act(() => {
    result.current.move('c', -1)
    result.current.move('c', -1)
  })
  expect(names(result.current.ordered)).toBe('c,a,b')
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]!.ids).toEqual(['a', 'c', 'b'])

  await act(async () => sent[0]!.answer())
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1]!.ids).toEqual(['c', 'a', 'b'])
  // The first answer must not put the screen back.
  expect(names(result.current.ordered)).toBe('c,a,b')
  expect(reload).not.toHaveBeenCalled()

  await act(async () => sent[1]!.answer())
  await waitFor(() => expect(reload).toHaveBeenCalled())
})

it('loads again after an error and shows what the server has', async () => {
  const { result } = renderHook(() => useFavoriteOrder(list), { wrapper })
  act(() => result.current.move('a', 1))
  await waitFor(() => expect(sent).toHaveLength(1))

  await act(async () => sent[0]!.answer(new Error('no')))
  await waitFor(() => expect(names(result.current.ordered)).toBe('a,b,c'))
  expect(reload).toHaveBeenCalledWith({ queryKey: ['connections', 'favorites'] })
})
