import { useMemo, useState, type ReactNode } from 'react'
import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import type { BotGroupSummary } from '@shared/client/types/group'
import { Button, Checkbox, Dialog, Field, Input } from '@shared/ui'
import { Check, Folder } from '@shared/ui/icons'
import {
  folderContainingKey,
  folderNameError,
  groupRoomKey,
  type BotFolder,
  type BotFolderLayout,
} from './bot-folders'
import type { BotEntry } from './use-bot-directory'
import { useT } from './i18n'
import {
  FOLDER_BUILTIN_CHOICES,
  FOLDER_EMOJI_CHOICES,
  FolderIconGlyph,
} from './BotFolderRow'

export type BotFolderDialogState =
  | { kind: 'create' }
  | { kind: 'rename'; folderId: string }
  | { kind: 'icon'; folderId: string }
  | { kind: 'members'; folderId: string }
  | { kind: 'delete'; folderId: string }
  | { kind: 'move'; key: string }

export interface FolderDialogItem {
  key: string
  kind: 'bot' | 'group'
  name: string
  detail: string
  entry?: BotEntry
  group?: BotGroupSummary
}

export function folderDialogItems(
  entries: readonly BotEntry[],
  groups: readonly BotGroupSummary[],
): FolderDialogItem[] {
  const items: FolderDialogItem[] = []
  for (const entry of entries) {
    const detail = [entry.bot.role, entry.host.name].filter((part) => part !== '').join(' · ')
    items.push({
      key: entry.key,
      kind: 'bot',
      name: entry.bot.name,
      detail,
      entry,
    })
  }
  for (const group of groups) {
    const memberNames = group.members.map((member) => member.name).join(', ')
    items.push({
      key: groupRoomKey(group),
      kind: 'group',
      name: group.name,
      detail: memberNames !== '' ? memberNames : group.hostName,
      group,
    })
  }
  return items
}

function availableItems(
  items: readonly FolderDialogItem[],
  layout: BotFolderLayout,
  folderId?: string,
): FolderDialogItem[] {
  return items.filter((item) => {
    const owner = folderContainingKey(layout, item.key)
    return owner === undefined || owner.id === folderId
  })
}

function ItemChecklist({
  items,
  selected,
  onToggle,
  disabled = false,
}: {
  items: readonly FolderDialogItem[]
  selected: readonly string[]
  onToggle: (key: string) => void
  disabled?: boolean
}) {
  const t = useT()
  if (items.length === 0) {
    return (
      <p className="rounded-md border border-line bg-canvas px-2.5 py-3 text-[11px] text-muted">
        {t('No bots or group chats')}
      </p>
    )
  }
  return (
    <div className="max-h-[34dvh] space-y-0.5 overflow-y-auto rounded-md border border-line bg-canvas p-1.5">
      {items.map((item) => (
        <Checkbox
          key={item.key}
          checked={selected.includes(item.key)}
          disabled={disabled}
          data-item-key={item.key}
          onChange={() => onToggle(item.key)}
          className="rounded-md border border-transparent px-2 py-1.5 transition-colors hover:bg-panel-raised"
        >
          <span className="flex items-center gap-2">
            {item.kind === 'bot' && item.entry !== undefined ? (
              <BotAvatar
                sprite={item.entry.bot.avatarSprite}
                accent={item.entry.bot.avatarAccent}
                shape={item.entry.bot.avatarShape}
                color={item.entry.bot.avatarColor}
                name={item.entry.bot.name}
                role={item.entry.bot.role}
                seed={item.entry.bot.id}
                variant="compact"
                className="h-5 w-5 shrink-0"
              />
            ) : item.group !== undefined ? (
              <BotGroupFaces members={item.group.members} className="group-faces-sm" />
            ) : null}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-ink">{item.name}</span>
              {item.detail !== '' ? (
                <span className="block truncate text-[10.5px] text-muted">{item.detail}</span>
              ) : null}
            </span>
          </span>
        </Checkbox>
      ))}
    </div>
  )
}

function FolderIconPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: string | undefined
  onChange: (next: string | undefined) => void
  disabled?: boolean
}) {
  const t = useT()
  const options: { value: string | undefined; label: string; node: ReactNode }[] = [
    { value: undefined, label: t('Default'), node: <Folder className="h-4 w-4" aria-hidden="true" /> },
    ...FOLDER_EMOJI_CHOICES.map((emoji) => ({
      value: emoji as string,
      label: emoji,
      node: <span className="text-[15px] leading-none" aria-hidden="true">{emoji}</span>,
    })),
    ...FOLDER_BUILTIN_CHOICES.map((choice) => {
      const Icon = choice.icon
      return {
        value: choice.value,
        label: t(choice.label),
        node: <Icon className="h-4 w-4" aria-hidden="true" />,
      }
    }),
  ]
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Folder icon')}>
      {options.map((option) => {
        const key = option.value ?? 'default'
        const selected = value === option.value
        return (
          <button
            key={key}
            type="button"
            aria-label={`${t('Icon')}: ${option.label}`}
            aria-pressed={selected}
            data-folder-icon-option={key}
            disabled={disabled}
            className={`grid h-8 w-8 place-items-center rounded-md border text-ink transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-55 ${
              selected ? 'border-accent bg-panel-raised' : 'border-line bg-canvas hover:bg-panel-raised'
            }`}
            onClick={() => onChange(option.value)}
          >
            {option.node}
          </button>
        )
      })}
    </div>
  )
}

function folderFor(layout: BotFolderLayout, folderId: string): BotFolder | undefined {
  return layout.folders.find((folder) => folder.id === folderId)
}

interface SharedProps {
  layout: BotFolderLayout
  items: readonly FolderDialogItem[]
  onClose: () => void
}

function CreateFolderDialog({
  layout, items, onClose, onCreate,
}: SharedProps & {
  onCreate: (input: { name: string; icon?: string; keys: string[] }) => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [icon, setIcon] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const available = useMemo(() => availableItems(items, layout), [items, layout])

  function toggle(key: string): void {
    setSelected((current) => (
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    ))
  }

  function submit(): void {
    const nameError = folderNameError(layout, name)
    if (nameError === 'empty') {
      setError(t('Enter a folder name.'))
      return
    }
    if (nameError === 'duplicate') {
      setError(t('A folder named “{name}” already exists.', { name: name.trim() }))
      return
    }
    const keys = available
      .filter((item) => selected.includes(item.key))
      .map((item) => item.key)
    onCreate({ name: name.trim(), icon, keys })
  }

  return (
    <Dialog
      open
      title={t('New folder')}
      description={t('Folders can hold bots and group chats. Layout stays on this computer.')}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('Create folder')}</Button>
        </>
      )}
    >
      <div className="space-y-3">
        <Field label={t('Folder name')} required error={error ?? undefined}>
          <Input
            value={name}
            aria-label={t('Folder name')}
            maxLength={80}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submit()
              }
            }}
          />
        </Field>
        <Field label={t('Icon')}>
          <FolderIconPicker value={icon} onChange={setIcon} />
        </Field>
        <Field label={t('Members')}>
          <ItemChecklist items={available} selected={selected} onToggle={toggle} />
        </Field>
      </div>
    </Dialog>
  )
}

function RenameFolderDialog({
  folder, layout, onClose, onRename,
}: SharedProps & {
  folder: BotFolder
  onRename: (folderId: string, name: string) => void
}) {
  const t = useT()
  const [name, setName] = useState(folder.name)
  const [error, setError] = useState<string | null>(null)

  function submit(): void {
    const nameError = folderNameError(layout, name, folder.id)
    if (nameError === 'empty') {
      setError(t('Enter a folder name.'))
      return
    }
    if (nameError === 'duplicate') {
      setError(t('A folder named “{name}” already exists.', { name: name.trim() }))
      return
    }
    onRename(folder.id, name.trim())
  }

  return (
    <Dialog
      open
      title={t('Rename folder')}
      description={folder.name}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('Rename')}</Button>
        </>
      )}
    >
      <Field label={t('Folder name')} required error={error ?? undefined}>
        <Input
          value={name}
          aria-label={t('Folder name')}
          maxLength={80}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            }
          }}
        />
      </Field>
    </Dialog>
  )
}

function ChangeIconDialog({
  folder, onClose, onSetIcon,
}: SharedProps & {
  folder: BotFolder
  onSetIcon: (folderId: string, icon: string | undefined) => void
}) {
  const t = useT()
  const [icon, setIcon] = useState<string | undefined>(folder.icon)

  return (
    <Dialog
      open
      title={t('Change icon')}
      description={folder.name}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" onClick={() => onSetIcon(folder.id, icon)}>{t('Save')}</Button>
        </>
      )}
    >
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-line bg-canvas">
          <FolderIconGlyph icon={icon} className="h-5 w-5" />
        </span>
        <FolderIconPicker value={icon} onChange={setIcon} />
      </div>
    </Dialog>
  )
}

function MembersFolderDialog({
  folder, layout, items, onClose, onSetMembers,
}: SharedProps & {
  folder: BotFolder
  onSetMembers: (folderId: string, keys: string[]) => void
}) {
  const t = useT()
  const [selected, setSelected] = useState<string[]>(() => [...folder.keys])
  const available = useMemo(() => availableItems(items, layout, folder.id), [folder.id, items, layout])
  const itemKeys = useMemo(() => new Set(items.map((item) => item.key)), [items])

  function toggle(key: string): void {
    setSelected((current) => (
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]
    ))
  }

  function apply(): void {
    const kept = folder.keys.filter((key) => !itemKeys.has(key) || selected.includes(key))
    const added = selected.filter((key) => !folder.keys.includes(key))
    onSetMembers(folder.id, [...kept, ...added])
  }

  return (
    <Dialog
      open
      title={t('Add bots or group chats')}
      description={folder.name}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" onClick={apply}>{t('Save')}</Button>
        </>
      )}
    >
      <ItemChecklist items={available} selected={selected} onToggle={toggle} />
    </Dialog>
  )
}

function DeleteFolderDialog({
  folder, onClose, onDelete,
}: SharedProps & {
  folder: BotFolder
  onDelete: (folderId: string) => void
}) {
  const t = useT()
  return (
    <Dialog
      open
      title={t('Delete folder?')}
      description={folder.name}
      onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button tone="danger" onClick={() => onDelete(folder.id)}>{t('Delete folder')}</Button>
        </>
      )}
    >
      <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
        {t("Only the folder is removed. Its bots and group chats stay and return to the root at this folder's position.")}
      </div>
    </Dialog>
  )
}

export interface BotFolderDialogProps {
  state: BotFolderDialogState | null
  layout: BotFolderLayout
  items: readonly FolderDialogItem[]
  onClose: () => void
  onCreate: (input: { name: string; icon?: string; keys: string[] }) => void
  onRename: (folderId: string, name: string) => void
  onSetIcon: (folderId: string, icon: string | undefined) => void
  onSetMembers: (folderId: string, keys: string[]) => void
  onDelete: (folderId: string) => void
  onMoveKey: (key: string, folderId: string | null) => void
}

export function BotFolderDialog({
  state,
  layout,
  items,
  onClose,
  onCreate,
  onRename,
  onSetIcon,
  onSetMembers,
  onDelete,
  onMoveKey,
}: BotFolderDialogProps) {
  if (state === null) return null
  switch (state.kind) {
    case 'create':
      return <CreateFolderDialog layout={layout} items={items} onClose={onClose} onCreate={onCreate} />
    case 'rename': {
      const folder = folderFor(layout, state.folderId)
      if (folder === undefined) return null
      return (
        <RenameFolderDialog
          key={folder.id}
          folder={folder}
          layout={layout}
          items={items}
          onClose={onClose}
          onRename={onRename}
        />
      )
    }
    case 'icon': {
      const folder = folderFor(layout, state.folderId)
      if (folder === undefined) return null
      return (
        <ChangeIconDialog
          key={folder.id}
          folder={folder}
          layout={layout}
          items={items}
          onClose={onClose}
          onSetIcon={onSetIcon}
        />
      )
    }
    case 'members': {
      const folder = folderFor(layout, state.folderId)
      if (folder === undefined) return null
      return (
        <MembersFolderDialog
          key={folder.id}
          folder={folder}
          layout={layout}
          items={items}
          onClose={onClose}
          onSetMembers={onSetMembers}
        />
      )
    }
    case 'delete': {
      const folder = folderFor(layout, state.folderId)
      if (folder === undefined) return null
      return (
        <DeleteFolderDialog
          key={folder.id}
          folder={folder}
          layout={layout}
          items={items}
          onClose={onClose}
          onDelete={onDelete}
        />
      )
    }
    case 'move': {
      const item = items.find((entry) => entry.key === state.key)
      const currentFolder = folderContainingKey(layout, state.key)
      return (
        <MoveToFolderDialog
          key={state.key}
          targetKey={state.key}
          keyName={item?.name ?? state.key}
          currentFolderId={currentFolder?.id ?? null}
          layout={layout}
          onClose={onClose}
          onMoveKey={onMoveKey}
        />
      )
    }
  }
}

function MoveToFolderDialog({
  targetKey,
  keyName,
  currentFolderId,
  layout,
  onClose,
  onMoveKey,
}: {
  targetKey: string
  keyName: string
  currentFolderId: string | null
  layout: BotFolderLayout
  onClose: () => void
  onMoveKey: (key: string, folderId: string | null) => void
}) {
  const t = useT()
  return (
    <Dialog
      open
      title={t('Move to folder')}
      description={keyName}
      onClose={onClose}
      size="sm"
      footer={<Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>}
    >
      <div role="radiogroup" aria-label={t('Move to folder')} className="space-y-1">
        <button
          type="button"
          role="radio"
          aria-checked={currentFolderId === null}
          data-move-target="none"
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] text-ink transition-colors hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => onMoveKey(targetKey, null)}
        >
          <span className="grid h-4 w-4 shrink-0 place-items-center text-accent" aria-hidden="true">
            {currentFolderId === null ? <Check className="h-3.5 w-3.5" /> : null}
          </span>
          <span className="truncate">{t('No folder')}</span>
        </button>
        {layout.folders.map((folder) => (
          <button
            key={folder.id}
            type="button"
            role="radio"
            aria-checked={currentFolderId === folder.id}
            data-move-target={folder.id}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] text-ink transition-colors hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={() => onMoveKey(targetKey, folder.id)}
          >
            <span className="grid h-4 w-4 shrink-0 place-items-center text-accent" aria-hidden="true">
              {currentFolderId === folder.id ? <Check className="h-3.5 w-3.5" /> : null}
            </span>
            <FolderIconGlyph icon={folder.icon} className="h-3.5 w-3.5" />
            <span className="truncate">{folder.name}</span>
          </button>
        ))}
      </div>
    </Dialog>
  )
}
