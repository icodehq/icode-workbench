import type { ChatPermissionMode } from '@shared/client/types/session'
import type { SessionTranslate } from '@shared/session/session-status'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@shared/ui'

import {
  PERMISSION_MODE_DESCRIPTIONS,
  PERMISSION_MODE_ICONS,
  PERMISSION_MODE_LABELS,
  permissionModeLabel,
} from './permission-modes'

export interface ChatPermissionPickerProps {
  mode: ChatPermissionMode
  modes: string[]
  saving: boolean
  disabled: boolean
  translate: SessionTranslate
  onSelect: (mode: ChatPermissionMode) => void
}

/** The composer's icon-only permission menu, named by its tooltip. */
export function ChatPermissionPicker({
  mode,
  modes,
  saving,
  disabled,
  translate,
  onSelect,
}: ChatPermissionPickerProps) {
  const label = permissionModeLabel(mode, translate)
  const description = translate(PERMISSION_MODE_DESCRIPTIONS[mode] ?? '')
  const Icon = PERMISSION_MODE_ICONS[mode] ?? PERMISSION_MODE_ICONS.ask
  if (Icon === undefined) return null
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={disabled || saving}>
            <Button
              variant="ghost"
              size="sm"
              loading={saving}
              aria-label={`${translate('Permission mode')}: ${label}`}
              icon={<Icon className={cn('size-4', mode === 'full-access' && 'text-warning')} />}
              className="h-7 px-1.5"
            >
              {label}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{description === '' ? label : description}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" className="w-72">
        <DropdownMenuLabel>{translate('Permission mode')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => onSelect(value as ChatPermissionMode)}
        >
          {modes.map((value) => {
            const ModeIcon = PERMISSION_MODE_ICONS[value]
            return (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                disabled={saving}
                label={translate(PERMISSION_MODE_LABELS[value] ?? value)}
                description={translate(PERMISSION_MODE_DESCRIPTIONS[value] ?? '')}
                icon={ModeIcon ? <ModeIcon className="size-3.5" /> : undefined}
                className={value === 'full-access' ? 'text-warning' : undefined}
              />
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
