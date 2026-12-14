import { forwardRef, type ReactNode } from 'react'

import { Button, type ButtonProps, type ButtonSize, type ButtonTone, type ButtonVariant } from '../Button/Button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../Tooltip/Tooltip'

export interface IconButtonProps
  extends Omit<ButtonProps, 'children' | 'aria-label' | 'size' | 'icon' | 'iconPlacement'> {
  /** Accessible name and tooltip; required because the control has no text. */
  label: string
  icon: ReactNode
  size?: Extract<ButtonSize, 'icon' | 'icon-sm' | 'icon-xs' | 'round' | 'round-sm'>
  variant?: ButtonVariant
  tone?: ButtonTone
  /** Hide the tooltip when a surrounding surface already explains the control. */
  tooltip?: boolean
}

/** An icon-only action with a required label and a tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, size = 'icon-sm', variant = 'ghost', tone = 'neutral', tooltip = true, ...props },
  ref,
) {
  const button = (
    <Button
      ref={ref}
      aria-label={label}
      size={size}
      variant={variant}
      tone={tone}
      icon={icon}
      {...props}
    />
  )
  if (!tooltip) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
})
