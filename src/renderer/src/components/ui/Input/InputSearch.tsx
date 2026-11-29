import { useRef } from 'react'
import type { ReactNode } from 'react'
import { Loader2, Search } from 'lucide-react'
import { useT } from '../../../i18n/use-i18n'
import { Button } from '../Button'
import { InputBase, type InputProps } from './InputBase'

export type SearchProps = InputProps & {
  /** Adds a labelled search button; `true` uses the shared label. */
  enterButton?: boolean | ReactNode
  loading?: boolean
  onSearch?: (value: string) => void
}

/** Ant's `Input.Search`: the text field plus an icon or button trigger. */
export function InputSearch({
  enterButton,
  loading = false,
  onSearch,
  onPressEnter,
  suffix,
  ...props
}: SearchProps): React.JSX.Element {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const withButton = enterButton !== undefined && enterButton !== false

  const trigger = (): void => {
    if (loading) return
    onSearch?.(inputRef.current?.value ?? '')
  }

  return (
    <InputBase
      {...props}
      ref={inputRef}
      onPressEnter={(event) => {
        if (!loading) onSearch?.(event.currentTarget.value)
        onPressEnter?.(event)
      }}
      suffix={
        <>
          {suffix}
          {withButton ? null : (
            <button
              type="button"
              aria-label={t('common.search')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={trigger}
              className="flex h-5 w-5 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
            </button>
          )}
        </>
      }
      addonAfter={
        withButton ? (
          <Button size="sm" busy={loading} onClick={trigger}>
            {enterButton === true ? t('common.search') : enterButton}
          </Button>
        ) : undefined
      }
    />
  )
}
