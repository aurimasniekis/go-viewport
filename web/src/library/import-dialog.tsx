import * as React from 'react'
import { Badge, Button, Checkbox, Dialog, Notice, SwitchRow, Text } from '@aurimasniekis/ts-x-ui'
import { errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { FileDropzone } from '@aurimasniekis/ts-x-ui/inputs'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { api, type Schemas } from '@/api'
import { address } from './queries'

type Item = Schemas['LibraryImportItem']

async function base64(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Reads .rdp files and exports, shows what they would become, and saves only what is chosen. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const mayShare = useCan('connections:write')
  const mayOwn = useCan('connections:personal')
  const [items, setItems] = React.useState<Item[]>()
  const [chosen, setChosen] = React.useState<ReadonlySet<number>>(new Set())
  const [shared, setShared] = React.useState(!mayOwn)
  const preview = useAppMutation({
    mutationFn: async (files: File[]) => (await api.post('/import/preview', { body: { files: await Promise.all(files.map(async (f) => ({ name: f.name, content: await base64(f) }))) } })).items ?? [],
    silentErrors: true,
    onSuccess: (list: Item[]) => {
      setItems(list)
      setChosen(new Set(list.flatMap((x, i) => (x.error || x.duplicate ? [] : [i]))))
    },
  })
  const save = useAppMutation({
    mutationFn: () => api.post('/import', { body: { shared, connections: items!.filter((_, i) => chosen.has(i)).map((x) => x.connection) } }),
    success: () => `${chosen.size} ${chosen.size === 1 ? 'connection was' : 'connections were'} imported.`,
    invalidate: [['connections']],
    silentErrors: true,
    onSuccess: onClose,
  })
  const failed = preview.error ?? save.error
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content
        size="lg"
        title="Import connections"
        description="From .rdp files or an export of ViewPort. Passwords in them are not taken over."
        footer={
          items && (
            <>
              <Button variant="ghost" onClick={() => setItems(undefined)}>
                Other files
              </Button>
              <Button variant="primary" disabled={!chosen.size} loading={save.isPending} onClick={() => save.mutate()}>
                Import {chosen.size || ''}
              </Button>
            </>
          )
        }
      >
        <div className="flex flex-col gap-4">
          {failed && <Notice tone="danger">{errorMessage(failed)}</Notice>}
          {!items && <FileDropzone multiple accept=".rdp,.json,.yaml,.yml" onFiles={(f) => preview.mutate(f)} />}
          {items && mayShare && mayOwn && (
            <SwitchRow label="Share them with others" checked={shared} onCheckedChange={setShared} />
          )}
          {items && (
            <ul className="flex flex-col divide-y divide-subtle">
              {items.map((x, i) => (
                <li key={i} className="flex gap-3 py-3">
                  <Checkbox
                    aria-label={`Import ${x.connection.name || x.file}`}
                    disabled={!!x.error}
                    checked={chosen.has(i)}
                    onCheckedChange={(on) =>
                      setChosen((c) => {
                        const next = new Set(c)
                        if (on) next.add(i)
                        else next.delete(i)
                        return next
                      })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <Text className="font-medium">
                      {x.connection.name || x.file} {x.duplicate && <Badge tone="warning">Same machine as {x.duplicate}</Badge>}
                    </Text>
                    {x.error ? (
                      <Text tone="danger">{x.error}</Text>
                    ) : (
                      <Text size="meta" tone="muted" mono>
                        {address({ host: x.connection.host, port: x.connection.port ?? 3389 })}
                      </Text>
                    )}
                    {!!x.notes?.length && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-meta text-secondary">{x.notes.filter((n) => n.kind !== 'applied').length || 'No'} notes</summary>
                        <ul className="mt-1 flex flex-col gap-0.5 text-meta text-muted">
                          {x.notes
                            .filter((n) => n.kind !== 'applied')
                            .map((n, j) => (
                              <li key={j}>
                                <code>{n.key}</code>: {n.message || n.kind}
                              </li>
                            ))}
                        </ul>
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
