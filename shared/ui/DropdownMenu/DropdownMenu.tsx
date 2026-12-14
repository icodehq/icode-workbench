import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef, type ReactNode } from 'react'

import { cn } from '../cn'
import { Check } from '../icons'

export const DropdownMenu = DropdownMenuPrimitive.Root
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger
export const DropdownMenuGroup = DropdownMenuPrimitive.Group
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

function ItemBody(props: {
  icon?: ReactNode
  label?: ReactNode
  description?: ReactNode
  shortcut?: ReactNode
  children?: ReactNode
}) {
  if (props.label === undefined) return <>{props.children}</>
  return (
    <>
      {props.icon ? <span className="mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center text-muted">{props.icon}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{props.label}</span>
        {props.description !== undefined ? (
          <span className="block text-label leading-snug text-muted">{props.description}</span>
        ) : null}
      </span>
      {props.shortcut !== undefined ? <span className="ml-auto pl-4 text-label text-muted">{props.shortcut}</span> : null}
    </>
  )
}

export interface DropdownMenuItemProps extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> {
  label?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  shortcut?: ReactNode
  danger?: boolean
}

export const DropdownMenuItem = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Item>,
  DropdownMenuItemProps
>(function DropdownMenuItem({ className, label, description, icon, shortcut, danger, children, ...props }, ref) {
  return (
    <DropdownMenuPrimitive.Item
      ref={ref}
      className={cn(
        'relative flex cursor-default select-none items-start gap-2 rounded-md px-2 py-1.5 text-body outline-none',
        'data-[highlighted]:bg-panel-raised data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        danger && 'text-danger data-[highlighted]:bg-danger/10',
        className,
      )}
      {...props}
    >
      <ItemBody icon={icon} label={label} description={description} shortcut={shortcut}>
        {children}
      </ItemBody>
    </DropdownMenuPrimitive.Item>
  )
})

export interface DropdownMenuRadioItemProps
  extends ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem> {
  label?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  danger?: boolean
}

export const DropdownMenuRadioItem = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  DropdownMenuRadioItemProps
>(function DropdownMenuRadioItem(
  { className, label, description, icon, danger, children, ...props },
  ref,
) {
  return (
    <DropdownMenuPrimitive.RadioItem
      ref={ref}
      className={cn(
        'relative flex cursor-default select-none items-start gap-2 rounded-md px-2 py-1.5 text-body outline-none',
        'data-[highlighted]:bg-panel-raised data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        danger && 'text-danger data-[highlighted]:bg-danger/10',
        className,
      )}
      {...props}
    >
      <ItemBody icon={icon} label={label} description={description}>
        {children}
      </ItemBody>
      <DropdownMenuPrimitive.ItemIndicator className="ml-auto pl-2 pt-0.5">
        <Check className="size-3.5" aria-hidden="true" />
      </DropdownMenuPrimitive.ItemIndicator>
    </DropdownMenuPrimitive.RadioItem>
  )
})

export const DropdownMenuLabel = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Label>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>
>(function DropdownMenuLabel({ className, ...props }, ref) {
  return (
    <DropdownMenuPrimitive.Label
      ref={ref}
      className={cn('px-2 py-1 text-label font-medium text-muted', className)}
      {...props}
    />
  )
})

export const DropdownMenuSeparator = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Separator>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(function DropdownMenuSeparator({ className, ...props }, ref) {
  return (
    <DropdownMenuPrimitive.Separator
      ref={ref}
      className={cn('-mx-1 my-1 h-px bg-line', className)}
      {...props}
    />
  )
})

export const DropdownMenuContent = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Content>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(function DropdownMenuContent({ className, sideOffset = 6, collisionPadding = 8, ...props }, ref) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'z-50 min-w-48 overflow-hidden rounded-lg border border-line bg-panel p-1 text-ink shadow-panel outline-none',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
})
