import { useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'
import { Check, Circle } from 'lucide-react-native'
import type { ChatRequest } from '@shared/client/types/chat'
import { requestOptions, requestPayload } from '@shared/session/chat/dock/request-payload'
import { Button, Notice, PressableScale, StatusDot, TextField } from '../components/ui'
import { errorHaptic, successHaptic } from '../haptics'
import { withAlpha } from '../fleet/display'
import { useTheme } from '../theme/ThemeProvider'
import { spacing } from '../theme/tokens'
import { errorMessage } from '../transport/errors'

export function RequestCard({
  request,
  position,
  total,
  onPermission,
  onQuestion,
}: {
  request: ChatRequest
  position: number
  total: number
  onPermission: (decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (answers: string[]) => Promise<void>
}) {
  const theme = useTheme()
  const payload = requestPayload(request)
  const options = requestOptions(payload)
  const multiple = payload.multiple === true
  const [selected, setSelected] = useState<number | null>(options.length > 0 ? 0 : null)
  const [answers, setAnswers] = useState<string[]>([])
  const [other, setOther] = useState('')
  const [showOther, setShowOther] = useState(false)
  const [submitting, setSubmitting] = useState<'allow' | 'always' | 'deny' | 'question' | null>(null)
  const [busyOption, setBusyOption] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSelected(multiple ? null : options.length > 0 ? 0 : null)
    setAnswers([])
    setOther('')
    setShowOther(false)
    setError(null)
    // Reset when the host moves to another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.requestId])

  async function answerPermission(decision: 'allow' | 'always' | 'deny'): Promise<void> {
    if (submitting !== null) return
    setSubmitting(decision)
    setError(null)
    try {
      await onPermission(decision)
      successHaptic()
    } catch (cause) {
      errorHaptic()
      setError(errorMessage(cause, 'The decision could not be sent.'))
    } finally {
      setSubmitting(null)
    }
  }

  async function submitAnswer(chosen: string[], optionIndex: number | null = null): Promise<void> {
    if (submitting !== null || busyOption !== null) return
    if (optionIndex !== null) setBusyOption(optionIndex)
    else setSubmitting('question')
    setError(null)
    try {
      await onQuestion(chosen)
      successHaptic()
    } catch (cause) {
      errorHaptic()
      setError(errorMessage(cause, 'The answer could not be sent.'))
    } finally {
      setBusyOption(null)
      setSubmitting(null)
    }
  }

  function submitQuestion(): void {
    const chosen = multiple ? [...answers] : []
    if (!multiple && selected !== null) {
      const option = options[selected]
      if (option !== undefined) chosen.push(option.label)
    }
    if (other.trim() !== '') chosen.push(other.trim())
    if (chosen.length === 0) {
      setError('Choose an answer or type one.')
      return
    }
    void submitAnswer(chosen)
  }

  const inlineChoice = request.kind === 'question' && options.length > 0 && !multiple

  return (
    <View
      style={[
        styles.card,
        { borderColor: withAlpha(theme.orange, 0.42), backgroundColor: theme.panel },
      ]}
    >
      <View style={styles.headerRow}>
        <StatusDot color={theme.orange} size={6} />
        <Text style={[styles.label, { color: theme.orange }]}>Needs your input</Text>
        {total > 1 ? (
          <Text style={[styles.counter, { color: theme.faint }]}>{position} of {total}</Text>
        ) : null}
      </View>

      {request.kind === 'question' ? (
        <>
          <Text style={[styles.title, { color: theme.text }]}>
            {String(payload.question ?? payload.title ?? 'The agent needs an answer.')}
          </Text>
          {options.length > 0 ? (
            <View style={styles.options}>
              {options.map((option, index) => {
                const active = multiple ? answers.includes(option.label) : selected === index
                const optionBusy = busyOption === index
                const disabled = submitting !== null || busyOption !== null
                return (
                  <PressableScale
                    key={`${option.label}:${String(index)}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    disabled={disabled}
                    scaleTo={0.99}
                    onPress={() => {
                      if (inlineChoice) {
                        void submitAnswer([option.label], index)
                        return
                      }
                      if (multiple) {
                        setAnswers((current) => (
                          current.includes(option.label)
                            ? current.filter((entry) => entry !== option.label)
                            : [...current, option.label]
                        ))
                      } else {
                        setSelected(index)
                      }
                    }}
                    style={[
                      styles.option,
                      {
                        borderColor: active || option.description !== undefined ? theme.borderStrong : theme.border,
                        backgroundColor: active ? theme.raised : theme.panel,
                        opacity: disabled && !optionBusy ? 0.55 : 1,
                      },
                    ]}
                  >
                    {active
                      ? <Check size={15} color={theme.text} />
                      : <Circle size={15} color={theme.faint} />}
                    <View style={styles.optionText}>
                      <View style={styles.optionLabelRow}>
                        <Text style={[styles.optionLabel, { color: theme.text }]}>{option.label}</Text>
                        {option.recommended === true ? (
                          <Text style={[styles.optionHint, { color: theme.faint }]}>recommended</Text>
                        ) : null}
                      </View>
                      {option.description !== undefined && option.description !== '' ? (
                        <Text style={[styles.optionDescription, { color: theme.muted }]}>{option.description}</Text>
                      ) : null}
                    </View>
                    {optionBusy ? <ActivityIndicator size="small" color={theme.muted} /> : null}
                  </PressableScale>
                )
              })}
            </View>
          ) : null}

          {!inlineChoice ? (
            <>
              {options.length === 0 || showOther ? (
                <TextField
                  value={other}
                  onChangeText={setOther}
                  placeholder="Other answer…"
                  style={{ marginTop: spacing.sm }}
                />
              ) : (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel="Other answer"
                  scaleTo={0.98}
                  onPress={() => setShowOther(true)}
                  style={styles.otherLink}
                >
                  <Text style={[styles.otherLinkText, { color: theme.muted }]}>Other answer…</Text>
                </PressableScale>
              )}
              {error !== null ? (
                <View style={{ marginTop: spacing.sm }}><Notice message={error} /></View>
              ) : null}
              <View style={styles.actions}>
                <Button
                  title="Submit"
                  compact
                  hitSlop={4}
                  loading={submitting === 'question'}
                  disabled={submitting !== null || busyOption !== null}
                  onPress={submitQuestion}
                />
              </View>
            </>
          ) : (
            <>
              {error !== null ? (
                <View style={{ marginTop: spacing.sm }}><Notice message={error} /></View>
              ) : null}
              {!showOther ? (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel="Other answer"
                  scaleTo={0.98}
                  onPress={() => setShowOther(true)}
                  style={styles.otherLink}
                >
                  <Text style={[styles.otherLinkText, { color: theme.muted }]}>Other answer…</Text>
                </PressableScale>
              ) : (
                <View style={styles.otherBox}>
                  <TextField
                    value={other}
                    onChangeText={setOther}
                    placeholder="Other answer…"
                  />
                  <Button
                    title="Submit"
                    compact
                    hitSlop={4}
                    loading={submitting === 'question'}
                    disabled={submitting !== null || busyOption !== null || other.trim() === ''}
                    onPress={() => void submitAnswer([other.trim()])}
                  />
                </View>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <Text style={[styles.title, { color: theme.text }]}>
            {String(payload.title ?? 'Allow this action?')}
          </Text>
          {payload.command !== undefined && payload.command !== '' ? (
            <Text
              selectable
              style={[styles.code, { color: theme.termText, backgroundColor: theme.termBg, borderColor: theme.termLine }]}
            >
              {String(payload.command)}
            </Text>
          ) : null}
          {payload.path !== undefined && payload.path !== '' ? (
            <Text style={[styles.path, { color: theme.muted }]}>{String(payload.path)}</Text>
          ) : null}
          {error !== null ? (
            <View style={{ marginTop: spacing.sm }}><Notice message={error} /></View>
          ) : null}
          <View style={styles.actions}>
            <Button
              title="Deny"
              variant="ghost"
              compact
              hitSlop={4}
              loading={submitting === 'deny'}
              disabled={submitting !== null}
              onPress={() => void answerPermission('deny')}
            />
            <Button
              title="Always allow"
              variant="secondary"
              compact
              hitSlop={4}
              loading={submitting === 'always'}
              disabled={submitting !== null}
              onPress={() => void answerPermission('always')}
            />
            <Button
              title="Allow once"
              compact
              hitSlop={4}
              loading={submitting === 'allow'}
              disabled={submitting !== null}
              onPress={() => void answerPermission('allow')}
            />
          </View>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  counter: {
    marginLeft: 'auto',
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  title: {
    marginTop: 7,
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.1,
    lineHeight: 20,
  },
  options: {
    marginTop: 9,
    gap: 6,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 40,
  },
  optionText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  optionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  optionLabel: {
    fontSize: 13.5,
    fontWeight: '500',
    lineHeight: 18,
  },
  optionHint: {
    fontSize: 10.5,
    fontWeight: '500',
  },
  optionDescription: {
    fontSize: 12,
    lineHeight: 16,
  },
  otherLink: {
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingVertical: 4,
  },
  otherLinkText: {
    fontSize: 12.5,
    textDecorationLine: 'underline',
  },
  otherBox: {
    marginTop: 8,
    gap: 8,
    alignItems: 'flex-start',
  },
  code: {
    marginTop: 7,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: 'monospace',
  },
  path: {
    marginTop: 7,
    fontSize: 12.5,
    fontFamily: 'monospace',
  },
  actions: {
    marginTop: 10,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8,
  },
})
