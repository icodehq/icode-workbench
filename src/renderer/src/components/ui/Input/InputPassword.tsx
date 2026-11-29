import { useState } from 'react'
import type { ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { useT } from '../../../i18n/use-i18n'
import { InputBase, type InputProps } from './InputBase'

export type PasswordProps = Omit<InputProps, 'type'> & {
  /** `false` keeps the field masked; an object controls the toggle. */
  visibilityToggle?:
    | boolean
    | { visible?: boolean; onVisibleChange?: (visible: boolean) => void }
  iconRender?: (visible: boolean) => ReactNode
}

/** Ant's `Input.Password`: the text field plus a reveal toggle. */
export function InputPassword({
  visibilityToggle = true,
  iconRender,
  suffix,
  ...props
}: PasswordProps): React.JSX.Element {
  const t = useT()
  const config = typeof visibilityToggle === 'object' ? visibilityToggle : null
  const [innerVisible, setInnerVisible] = useState(false)
  const visible = config?.visible ?? innerVisible
  const showToggle = visibilityToggle !== false

  const toggle = (): void => {
    const next = !visible
    if (config?.visible === undefined) setInnerVisible(next)
    config?.onVisibleChange?.(next)
  }

  return (
    <InputBase
      {...props}
      type={visible ? 'text' : 'password'}
      suffix={
        <>
          {suffix}
          {showToggle ? (
            <button
              type="button"
              aria-label={t(visible ? 'input.hidePassword' : 'input.showPassword')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggle}
              className="flex h-5 w-5 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground"
            >
              {iconRender !== undefined ? (
                iconRender(visible)
              ) : visible ? (
                <EyeOff size={12} />
              ) : (
                <Eye size={12} />
              )}
            </button>
          ) : null}
        </>
      }
    />
  )
}
