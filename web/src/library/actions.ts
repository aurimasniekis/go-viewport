import { useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { announce, useConfirm } from '@aurimasniekis/ts-x-ui/notifications'
import { useNavigation } from '@aurimasniekis/ts-x-ui/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { inputOf } from './connection-editor'
import { connectionQuery, type Connection } from './queries'

/** What the page of one connection does while it is deleted. */
export interface Removal {
  started: () => void
  failed: () => void
  gone: () => Promise<void>
}

/** What can be done with a connection, wherever it is shown. */
export function useConnectionActions() {
  const confirm = useConfirm()
  const { navigate } = useNavigation()
  const qc = useQueryClient()
  const invalidate = [['connections']]
  const favorite = useAppMutation({
    mutationFn: (c: Connection) => (c.favorite ? api.delete('/connections/{id}/favorite', { path: { id: c.id } }) : api.put('/connections/{id}/favorite', { path: { id: c.id } })),
    invalidate,
  })
  const remove = useAppMutation({ mutationFn: (c: Connection) => api.delete('/connections/{id}', { path: { id: c.id } }), success: (_: unknown, c: Connection) => `${c.name} was deleted.`, invalidate })
  const save = useAppMutation({
    mutationFn: async ({ connection, patch }: { connection: Connection; patch: Partial<Connection>; said: string }) => {
      const { data, etag } = await api.getVersioned('/connections/{id}', { path: { id: connection.id } })
      const saved = await api.putVersioned('/connections/{id}', { path: { id: connection.id }, body: { ...inputOf(data), ...patch }, ifMatch: etag })
      // An editor of this connection must not go on from the version before.
      const { queryKey } = connectionQuery(connection.id)
      await qc.cancelQueries({ queryKey })
      qc.setQueryData(queryKey, saved)
      return saved.data
    },
    success: (_, { said }) => said,
    invalidate,
  })
  return {
    favorite: (c: Connection) => favorite.mutate(c),
    connect: (c: Connection) => navigate(`/connect/${c.id}`),
    install: (c: Connection) => navigate(`/connect/${c.id}/install`),
    openInTab: (c: Connection) => void window.open(`/connect/${c.id}`, '_blank', 'noopener'),
    copyLink: (c: Connection) =>
      void navigator.clipboard.writeText(`${location.origin}/connect/${c.id}`).then(
        () => announce('The link was copied. It asks for the sign-in to ViewPort and holds no password.', 'success'),
        () => announce('The browser refused to copy.', 'error'),
      ),
    archive: (c: Connection) => save.mutate({ connection: c, patch: { archived: !c.archived }, said: c.archived ? `${c.name} is back in the library.` : `${c.name} was archived.` }),
    move: (c: Connection, folder_id: string) => save.mutate({ connection: c, patch: { folder_id }, said: `${c.name} was moved.` }),
    remove: async (c: Connection, page?: Removal): Promise<boolean> => {
      if (!(await confirm({ title: `Delete ${c.name}?`, description: c.shared ? 'It is deleted for everybody. Open sessions end.' : 'Open sessions of it end.', tone: 'danger', confirmLabel: 'Delete' }))) return false
      page?.started()
      try {
        await remove.mutateAsync(c)
      } catch {
        // The mutation has said why.
        page?.failed()
        return false
      }
      await page?.gone()
      return true
    },
  }
}
