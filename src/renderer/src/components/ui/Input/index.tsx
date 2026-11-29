import { InputBase } from './InputBase'
import { InputPassword } from './InputPassword'
import { InputSearch } from './InputSearch'

type InputComponent = typeof InputBase & {
  Password: typeof InputPassword
  Search: typeof InputSearch
  displayName?: string
}

/**
 * Ant-shaped entry point: `Input` is the text field, with `Input.Password` and
 * `Input.Search` on the same export. The standalone `Textarea` stays its own
 * component for now.
 */
export const Input = Object.assign(InputBase, {
  Password: InputPassword,
  Search: InputSearch
}) as InputComponent

Input.displayName = 'Input'

export type {
  InputCount,
  InputProps,
  InputStatus,
  InputVariant,
  ShowCountFormatter
} from './InputBase'
export type { PasswordProps } from './InputPassword'
export type { SearchProps } from './InputSearch'
