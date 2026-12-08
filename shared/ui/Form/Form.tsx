import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react'

export interface FormRule {
  required?: boolean
  message?: string
  min?: number
  max?: number
  pattern?: RegExp
  validator?: (value: unknown, values: Record<string, unknown>) => string | void | Promise<string | void>
}

interface FieldConfig {
  rules: FormRule[]
  label?: ReactNode
}

export class FormStore {
  private values: Record<string, unknown>
  private initialValues: Record<string, unknown>
  private errors: Record<string, string> = {}
  private fields = new Map<string, FieldConfig>()
  private listeners = new Set<() => void>()
  private version = 0

  constructor(initialValues: Record<string, unknown> = {}) {
    this.values = { ...initialValues }
    this.initialValues = { ...initialValues }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = () => this.version

  private emit() {
    this.version += 1
    for (const listener of this.listeners) listener()
  }

  getValue(name: string): unknown {
    return this.values[name]
  }

  getFieldsValue(): Record<string, unknown> {
    return { ...this.values }
  }

  getError(name: string): string | undefined {
    return this.errors[name]
  }

  setValue(name: string, value: unknown) {
    if (Object.is(this.values[name], value)) return
    this.values = { ...this.values, [name]: value }
    if (this.errors[name] !== undefined) {
      const next = { ...this.errors }
      delete next[name]
      this.errors = next
    }
    this.emit()
  }

  setFieldsValue(values: Record<string, unknown>) {
    this.values = { ...this.values, ...values }
    this.emit()
  }

  registerField(name: string, config: FieldConfig): () => void {
    this.fields.set(name, config)
    return () => {
      this.fields.delete(name)
    }
  }

  async validateFields(): Promise<{ values: Record<string, unknown>; errors: Record<string, string> }> {
    const errors: Record<string, string> = {}
    for (const [name, field] of this.fields) {
      const error = await validateRules(this.values[name], field.rules, this.values)
      if (error) errors[name] = error
    }
    this.errors = errors
    this.emit()
    return { values: this.getFieldsValue(), errors }
  }

  resetFields() {
    this.values = { ...this.initialValues }
    this.errors = {}
    this.emit()
  }
}

export interface FormInstance<Values extends object = Record<string, unknown>> {
  /** @internal */
  store: FormStore
  getFieldsValue: () => Values
  setFieldsValue: (values: Partial<Values>) => void
  validateFields: () => Promise<{ values: Values; errors: Record<string, string> }>
  resetFields: () => void
}

export function useForm<Values extends object = Record<string, unknown>>(): [FormInstance<Values>] {
  const [form] = useState<FormInstance<Values>>(() => {
    const store = new FormStore()
    return {
      store,
      getFieldsValue: () => store.getFieldsValue() as Values,
      setFieldsValue: (values) => store.setFieldsValue(values as Record<string, unknown>),
      validateFields: async () => {
        const result = await store.validateFields()
        return { values: result.values as Values, errors: result.errors }
      },
      resetFields: () => store.resetFields(),
    }
  })
  return [form]
}

interface FormContextValue {
  store: FormStore
  layout: 'vertical' | 'horizontal'
  requiredMark: boolean
  disabled: boolean
}

const FormContext = createContext<FormContextValue | null>(null)

export interface FormProps<Values extends object = Record<string, unknown>> {
  form?: FormInstance<Values>
  initialValues?: Partial<Values>
  layout?: 'vertical' | 'horizontal'
  requiredMark?: boolean
  disabled?: boolean
  onFinish?: (values: Values) => void | Promise<void>
  onFinishFailed?: (info: { values: Values; errors: Record<string, string> }) => void
  className?: string
  children?: ReactNode
}

function FormRoot<Values extends object = Record<string, unknown>>({
  form,
  initialValues,
  layout = 'vertical',
  requiredMark = true,
  disabled = false,
  onFinish,
  onFinishFailed,
  className = '',
  children,
}: FormProps<Values>) {
  const [internal] = useState(() => new FormStore(initialValues as Record<string, unknown> | undefined))
  const store = form?.store ?? internal

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await store.validateFields()
    if (Object.keys(result.errors).length > 0) {
      onFinishFailed?.({ values: result.values as Values, errors: result.errors })
      return
    }
    await onFinish?.(result.values as Values)
  }

  return (
    <FormContext.Provider value={{ store, layout, requiredMark, disabled }}>
      <form className={`flex flex-col gap-4 ${className}`} noValidate onSubmit={handleSubmit}>
        {children}
      </form>
    </FormContext.Provider>
  )
}

export interface FormItemProps {
  name?: string
  label?: ReactNode
  rules?: FormRule[]
  required?: boolean
  help?: ReactNode
  validateStatus?: 'success' | 'warning' | 'error' | 'validating'
  extra?: ReactNode
  className?: string
  children: ReactNode
}

export function FormItem({
  name,
  label,
  rules = [],
  required,
  help,
  validateStatus,
  extra,
  className = '',
  children,
}: FormItemProps) {
  const context = useContext(FormContext)
  if (!context) throw new Error('Form.Item must be used inside Form')
  const { store, layout, requiredMark, disabled } = context
  const id = useId()
  const effectiveRules = required ? [{ required: true }, ...rules] : rules
  const isRequired = required ?? effectiveRules.some((rule) => rule.required)
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  useEffect(() => {
    if (!name) return
    return store.registerField(name, { rules: effectiveRules, label })
  }, [store, name, effectiveRules, label])

  const error = name ? store.getError(name) : undefined
  const showError = validateStatus === 'error' ? help : error
  const displayedHelp = showError ?? help
  const child = name ? (Children.only(children) as ReactElement<{ id?: string; disabled?: boolean }>) : null
  const control = child
    ? cloneElement(child as ReactElement<Record<string, unknown>>, {
        id: child.props.id ?? id,
        name,
        value: store.getValue(name as string) ?? '',
        onChange: (eventOrValue: unknown) => store.setValue(name as string, getValueFromEvent(eventOrValue)),
        status: showError ? 'error' : undefined,
        'aria-describedby': [displayedHelp ? `${id}-help` : undefined, extra ? `${id}-extra` : undefined]
          .filter(Boolean)
          .join(' ') || undefined,
        'aria-invalid': showError ? true : undefined,
        'aria-required': isRequired || undefined,
        disabled: disabled || child.props.disabled || undefined,
      })
    : children
  const inputId = child?.props.id ?? id

  const labelNode = label ? (
    <label
      className={layout === 'horizontal' ? 'w-32 shrink-0 pt-2 text-[11px] font-medium text-muted' : 'text-[11px] font-medium text-muted'}
      htmlFor={inputId}
    >
      {label}
      {requiredMark && isRequired ? <span className="ml-0.5 text-danger" aria-hidden="true">*</span> : null}
    </label>
  ) : null

  return (
    <div className={`${layout === 'horizontal' ? 'flex items-start gap-3' : 'flex flex-col gap-1.5'} ${className}`}>
      {labelNode}
      <div className="min-w-0 flex-1 space-y-1.5">
        {isValidElement(control) ? control : <div>{control}</div>}
        {displayedHelp ? (
          <div id={`${id}-help`} className={`text-[9.5px] leading-relaxed ${showError ? 'text-danger' : 'text-muted'}`}>
            {displayedHelp}
          </div>
        ) : null}
        {extra ? <div id={`${id}-extra`} className="text-[9.5px] leading-relaxed text-muted">{extra}</div> : null}
      </div>
    </div>
  )
}

function getValueFromEvent(event: unknown): unknown {
  if (event && typeof event === 'object' && 'target' in event) {
    const target = (event as { target?: { value?: unknown } }).target
    if (target && typeof target === 'object' && 'value' in target) return target.value
  }
  return event
}

async function validateRules(
  value: unknown,
  rules: FormRule[],
  values: Record<string, unknown>,
): Promise<string | undefined> {
  for (const rule of rules) {
    const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
    if (rule.required && empty) return rule.message ?? 'This field is required.'
    if (empty) continue
    const text = String(value)
    if (rule.min !== undefined && text.length < rule.min) {
      return rule.message ?? `Must be at least ${rule.min} characters.`
    }
    if (rule.max !== undefined && text.length > rule.max) {
      return rule.message ?? `Must be at most ${rule.max} characters.`
    }
    if (rule.pattern) {
      rule.pattern.lastIndex = 0
      if (!rule.pattern.test(text)) return rule.message ?? 'Invalid format.'
    }
    if (rule.validator) {
      const error = await rule.validator(value, values)
      if (error) return error
    }
  }
  return undefined
}

export const Form = Object.assign(FormRoot, { Item: FormItem, useForm })
