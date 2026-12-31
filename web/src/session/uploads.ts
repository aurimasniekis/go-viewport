import { api, client } from '@/api'

/** Sends files in pieces, in order. The server puts them on the remote clipboard when all are there. */
export async function upload(session: string, files: File[], signal?: AbortSignal): Promise<void> {
  const { upload: id, chunk_size: size } = await api.post('/sessions/{id}/uploads', { path: { id: session }, body: { files: files.map((f) => ({ name: f.name, size: f.size })) }, signal })
  try {
    for (const [index, file] of files.entries()) {
      for (let at = 0; at < file.size; at += size) await piece(`/sessions/${encodeURIComponent(session)}/uploads/${id}/${index}?offset=${at}`, file.slice(at, at + size), signal)
    }
  } catch (e) {
    await api.delete('/sessions/{id}/uploads/{upload}', { path: { id: session, upload: id } }).catch(() => undefined)
    throw e
  }
}

async function piece(path: string, data: Blob, signal?: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    try {
      await client.upload(path, data, { method: 'PUT', signal, headers: { 'Content-Type': 'application/octet-stream' } })
      return
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0
      // The server takes a piece it already has as done, so sending it again is safe.
      if (signal?.aborted || attempt === 5 || (status >= 400 && status < 500 && status !== 429)) throw e
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
    }
  }
}

export const downloadURL = (session: string, list: number, index: number) => `/api/v1/sessions/${encodeURIComponent(session)}/files/${list}/${index}`
