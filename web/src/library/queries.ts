import type { QueryOf } from '@aurimasniekis/ts-x-ui/api'
import { queryOptions } from '@tanstack/react-query'
import { api, type Schemas } from '@/api'
import type { paths } from '@/api.gen'
import type { AppManifest } from '@/install/tags'

export type Connection = Schemas['LibraryConnection']
export type ConnectionInput = Schemas['LibraryConnectionInput']
export type Folder = Schemas['LibraryFolder']
export type Profile = Schemas['LibraryProfile']
export type Credential = Schemas['LibraryCredential']
export type Certificate = Schemas['LibraryCertificate']
export type Session = Schemas['SessionsView']

// Keys start with the collection: src/live.ts names it to refresh them all.
export const connectionsQuery = (query: QueryOf<paths, '/connections'>) => queryOptions({ queryKey: ['connections', 'list', query], queryFn: async ({ signal }) => (await api.get('/connections', { query, signal })).items ?? [], placeholderData: (old) => old })
export const favoritesQuery = queryOptions({ queryKey: ['connections', 'favorites'], queryFn: async ({ signal }) => (await api.get('/favorites', { signal })).items ?? [] })
export const connectionQuery = (id: string) => queryOptions({ queryKey: ['connections', 'one', id], queryFn: ({ signal }) => api.getVersioned('/connections/{id}', { path: { id }, signal }) })
export const manifestQuery = (id: string) => queryOptions({ queryKey: ['connections', 'manifest', id], queryFn: async ({ signal }) => (await api.get('/connections/{id}/manifest', { path: { id }, signal })) as unknown as AppManifest })
export const effectiveQuery = (id: string) => queryOptions({ queryKey: ['connections', 'effective', id], queryFn: ({ signal }) => api.get('/connections/{id}/effective', { path: { id }, signal }) })
export const statusQuery = (id: string) => queryOptions({ queryKey: ['sessions', 'status', id], queryFn: ({ signal }) => api.get('/connections/{id}/status', { path: { id }, signal }) })
export const inheritedQuery = (profile_id = '', folder_id = '') => queryOptions({ queryKey: ['connections', 'inherited', profile_id, folder_id], queryFn: ({ signal }) => api.get('/options/inherited', { query: { profile_id, folder_id }, signal }), placeholderData: (old) => old })
export const foldersQuery = queryOptions({ queryKey: ['folders'], queryFn: async ({ signal }) => (await api.get('/folders', { signal })).items ?? [] })
export const profilesQuery = queryOptions({ queryKey: ['profiles'], queryFn: async ({ signal }) => (await api.get('/profiles', { signal })).items ?? [] })
export const credentialsQuery = queryOptions({ queryKey: ['credentials'], queryFn: async ({ signal }) => (await api.get('/credentials', { signal })).items ?? [] })
export const certificatesQuery = queryOptions({ queryKey: ['certificates'], queryFn: async ({ signal }) => (await api.get('/certificates', { signal })).items ?? [] })
export const myOptionsQuery = queryOptions({ queryKey: ['my-options'], queryFn: ({ signal }) => api.get('/me/options', { signal }) })
export const sessionsQuery = (all = false) => queryOptions({ queryKey: ['sessions', 'list', all], queryFn: async ({ signal }) => (await api.get('/sessions', { query: { all }, signal })).items ?? [], refetchInterval: 15_000 })
export const historyQuery = (query: QueryOf<paths, '/history'>) => queryOptions({ queryKey: ['sessions', 'history', query], queryFn: ({ signal }) => api.get('/history', { query, signal }), placeholderData: (old) => old })

/** Folders with their depth, each below its parent. */
export function folderTree(folders: readonly Folder[]): { folder: Folder; depth: number; path: string }[] {
  const known = new Set(folders.map((f) => f.id))
  const below = (parent: string, depth: number, path: string): ReturnType<typeof folderTree> =>
    folders
      .filter((f) => (known.has(f.parent_id ?? '') ? f.parent_id : '') === parent)
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((folder) => [{ folder, depth, path: path + folder.name }, ...below(folder.id, depth + 1, `${path}${folder.name} / `)])
  return below('', 0, '')
}
export const address = (c: { host: string; port: number }) => (c.port === 3389 ? c.host : `${c.host.includes(':') ? `[${c.host}]` : c.host}:${c.port}`)
/** The machine of a connection in a list: its first address, and how many more there are. */
export const machine = (c: Connection) => (c.fallback_hosts?.length ? `${address(c)} +${c.fallback_hosts.length}` : address(c))
