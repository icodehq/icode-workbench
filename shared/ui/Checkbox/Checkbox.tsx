import { useId, useState, type ChangeEvent, type ComponentProps, type ReactNode } from 'react'
import { cn } from '../cn'

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type' | 'size'> {
  children?: ReactNode
}

export function Checkbox({
  children,
  className = '',
  id,
  checked,
  defaultChecked = false,
  onChange,
  ...props
}: CheckboxProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const [internalChecked, setInternalChecked] = useState(defaultChecked)
  const isChecked = checked ?? internalChecked
  return (
    <label
      htmlFor={inputId}
      className={cn('group flex cursor-pointer items-start gap-2 text-[11.5px] leading-snug text-ink', className)}
    >
      <span className="relative mt-0.5 inline-flex h-4 w-4 shrink-0">
        <input
          {...props}
          id={inputId}
          type="checkbox"
          checked={isChecked}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            if (checked === undefined) setInternalChecked(event.target.checked)
            onChange?.(event)
          }}
          className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0 outline-none disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none flex h-4 w-4 items-center justify-center rounded-[4px] border border-line bg-canvas text-accent-ink transition-colors group-active:scale-95 peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:ring-1 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-panel peer-disabled:opacity-50 motion-reduce:transition-none motion-reduce:group-active:scale-100"
        >
          {isChecked ? (
            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m5 12 4.5 4.5L19 7" />
            </svg>
          ) : null}
        </span>
      </span>
      {children !== undefined ? <span className="min-w-0 flex-1">{children}</span> : null}
    </label>
  )
}
