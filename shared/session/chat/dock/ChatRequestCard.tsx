import { useEffect, useState, type ReactNode } from 'react'

import type { ChatRequest } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { requestOptions, requestPayload } from './request-payload'

export function ChatRequestCard({
  request,
  translate,
  onPermission,
  onQuestion,
  label,
  meta,
  note,
  alwaysLabel,
  hideAlways,
}: {
  request: ChatRequest
  translate: SessionTranslate
  onPermission: (decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (answers: string[]) => Promise<void>
  label?: ReactNode
  meta?: ReactNode
  note?: ReactNode
  alwaysLabel?: string
  hideAlways?: boolean
}) {
  const payload = requestPayload(request)
  const options = requestOptions(payload)
  const [selected, setSelected] = useState<number | null>(options.length > 0 ? 0 : null)
  const [answers, setAnswers] = useState<string[]>([])
  const [other, setOther] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSelected(payload.multiple ? null : options.length > 0 ? 0 : null)
    setAnswers([])
    setOther('')
    setError(null)
  }, [request.requestId])

  const submitQuestion = async () => {
    const chosen = payload.multiple ? [...answers] : []
    const option = selected !== null ? options[selected] : undefined
    if (!payload.multiple && option !== undefined) chosen.push(option.label)
    if (other.trim() !== '') chosen.push(other.trim())
    if (chosen.length === 0) return
    setSubmitting(true)
    setError(null)
    try {
      await onQuestion(chosen)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The answer could not be sent.')
    } finally {
      setSubmitting(false)
    }
  }

  const answerPermission = async (decision: 'allow' | 'always' | 'deny') => {
    setSubmitting(true)
    setError(null)
    try {
      await onPermission(decision)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The decision could not be sent.')
    } finally {
      setSubmitting(false)
    }
  }

  if (request.kind === 'question') {
    return (
      <div className="chat-card">
        <div className="chat-card-label">{label ?? translate('Question')}</div>
        {meta}
        <strong>{payload.question ?? payload.title ?? translate('The agent needs an answer.')}</strong>
        {payload.description ? <p>{payload.description}</p> : null}
        {options.map((option, index) => (
          <label key={option.label} className={`chat-option ${selected === index ? 'selected' : ''}`}>
            <input
              type={payload.multiple ? 'checkbox' : 'radio'}
              name={request.requestId}
              checked={payload.multiple ? answers.includes(option.label) : selected === index}
              onChange={() => {
                if (payload.multiple) {
                  setAnswers((current) => current.includes(option.label)
                    ? current.filter((entry) => entry !== option.label)
                    : [...current, option.label])
                } else {
                  setSelected(index)
                }
              }}
            />
            <span>
              <span>{option.label}</span>
              {option.description ? <small>{option.description}</small> : null}
            </span>
          </label>
        ))}
        <div className="chat-other">
          <input value={other} placeholder={translate('Other answer…')} onChange={(event) => setOther(event.target.value)} />
        </div>
        {error ? <div className="chat-card-error">{error}</div> : null}
        {note}
        <div className="chat-card-actions">
          <Button size="sm" loading={submitting} onClick={() => void submitQuestion()}>{translate('Submit')}</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="chat-card">
      <div className="chat-card-label">{label ?? translate('Permission')}</div>
      {meta}
      <strong>{payload.title ?? translate('Allow this action?')}</strong>
      {payload.description ? <p>{payload.description}</p> : null}
      {payload.command ? <pre className="chat-command">{payload.command}</pre> : null}
      {payload.path ? <div className="chat-command">{payload.path}</div> : null}
      {error ? <div className="chat-card-error">{error}</div> : null}
      {note}
      <div className="chat-card-actions">
        <Button size="sm" variant="primary" loading={submitting} onClick={() => void answerPermission('allow')}>{translate('Allow once')}</Button>
        {hideAlways === true ? null : (
          <Button size="sm" loading={submitting} onClick={() => void answerPermission('always')}>{alwaysLabel ?? translate('Always allow')}</Button>
        )}
        <Button size="sm" variant="ghost" loading={submitting} onClick={() => void answerPermission('deny')}>{translate('Deny')}</Button>
      </div>
    </div>
  )
}
