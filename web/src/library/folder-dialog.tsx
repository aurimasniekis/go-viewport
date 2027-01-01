import * as React from 'react'
import { Button, Dialog, Field, Input, NativeSelect, Notice, SwitchRow } from '@aurimasniekis/ts-x-ui'
import { ApiError, errorMessage, useAppMutation } from '@aurimasniekis/ts-x-ui/api'
import { useConfirm } from '@aurimasniekis/ts-x-ui/notifications'
import { useCan } from '@aurimasniekis/ts-x-ui/permissions'
import { useQuery } from '@tanstack/react-query'
import { api, type Schemas } from '@/api'
import { AccessField } from './access-field'
import { OptionFields } from './option-fields'
import { optionGroups } from './options'
import { foldersQuery, folderTree, inheritedQuery, type Folder } from './queries'

/** Creates a folder or changes one: its name, place, who sees it and the options of what is in it. */
export function FolderDialog({ folder, etag, onClose, onDeleted }: { folder?: Folder; etag?: string; onClose: () => void; onDeleted?: (f: Folder) => void }) {
  const mayShare = useCan('folders:manage')
  const [shared, setShared] = React.useState(folder?.shared ?? mayShare)
  const [draft, setDraft] = React.useState<Schemas['LibraryFolderInput']>({ name: folder?.name ?? '', parent_id: folder?.parent_id ?? '', access: folder?.access ?? [], options: folder?.options ?? {} })
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }))
  const folders = useQuery(foldersQuery)
  const inherited = useQuery(inheritedQuery('', draft.parent_id))
  const confirm = useConfirm()
  const save = useAppMutation({
    mutationFn: async () => {
      if (!folder) return api.post('/folders', { query: { shared }, body: draft })
      return api.put('/folders/{id}', { path: { id: folder.id }, body: draft, ifMatch: etag })
    },
    success: (f: Folder) => `The folder ${f.name} was saved.`,
    invalidate: [['folders'], ['connections']],
    silentErrors: true,
    onSuccess: onClose,
  })
  const remove = useAppMutation({ mutationFn: () => api.delete('/folders/{id}', { path: { id: folder!.id } }), success: `The folder was deleted.`, invalidate: [['folders'], ['connections']], onSuccess: () => (onDeleted?.(folder!), onClose()) })
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {}
  const places = folderTree((folders.data ?? []).filter((f) => f.shared === shared && f.id !== folder?.id))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content
        size="lg"
        title={folder ? `Folder ${folder.name}` : 'New folder'}
        footer={
          <>
            {folder && (
              <Button variant="danger" className="mr-auto" loading={remove.isPending} onClick={() => void confirm({ title: `Delete the folder ${folder.name}?`, description: 'It has to be empty.', tone: 'danger', confirmLabel: 'Delete' }).then((ok) => ok && remove.mutate())}>
                Delete
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="folder-form" variant="primary" loading={save.isPending}>
              {folder ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <form id="folder-form" className="flex flex-col gap-(--space-form)" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
          <Field label="Name" required error={errors.name}>
            {(p) => <Input {...p} maxLength={100} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}
          </Field>
          <Field label="In the folder" error={errors.parent_id}>
            {(p) => (
              <NativeSelect {...p} value={draft.parent_id} onChange={(e) => set({ parent_id: e.target.value })}>
                <option value="">At the top</option>
                {places.map((x) => (
                  <option key={x.folder.id} value={x.folder.id}>
                    {x.path}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {!folder && mayShare && (
            <SwitchRow label="Share it with others" checked={shared} onCheckedChange={(on) => (setShared(on), set({ parent_id: '', access: [] }))} />
          )}
          {shared && <AccessField value={draft.access ?? []} onChange={(access) => set({ access })} error={errors.access} empty="Empty: as the folder above; at the top everybody." />}
          <details>
            <summary className="cursor-pointer text-[13px] font-medium">Options of its connections</summary>
            <div className="pt-4">
              <OptionFields headings groups={optionGroups} value={draft.options ?? {}} onChange={(options) => set({ options })} inherited={inherited.data} />
            </div>
          </details>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
