import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { HtmlPreviewFrameHandle } from '@shared/html/HtmlPreviewFrame'
import { formatPreviewAnnotationsAsMarkdown } from './format'
import {
  PREVIEW_ANNOTATION_BUDGET,
  type PreviewAnnotation,
  type PreviewBridgeMessage,
  type PreviewGrabPayload,
  type PreviewGrabRect,
} from './types'
import {
  normalizeAnnotationComment,
  normalizeAnnotationIntent,
  normalizePreviewGrabPayload,
  normalizePreviewRect,
} from './validate'

type BridgeCommand =
  | { type: 'ping' }
  | { type: 'pick'; active: boolean }
  | {
      type: 'sync'
      annotations: Array<{ id: string; selector: string; index: number }>
    }
  | { type: 'highlight'; selector: string }
  | { type: 'clear-selection' }

export interface PendingPreviewAnnotation {
  payload: PreviewGrabPayload
  rect: PreviewGrabRect
}

function createAnnotationId(): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return `preview-annotation-${suffix}`
}

export function usePreviewAnnotations({
  frameRef,
  active,
  hostId,
  worktreeId,
  filePath,
}: {
  frameRef: RefObject<HtmlPreviewFrameHandle | null>
  active: boolean
  hostId: string
  worktreeId: string
  filePath: string
}) {
  const [bridgeReady, setBridgeReady] = useState(false)
  const [pickMode, setPickMode] = useState(false)
  const [pending, setPending] = useState<PendingPreviewAnnotation | null>(null)
  const [pendingComment, setPendingComment] = useState('')
  const [pendingIntent, setPendingIntent] = useState<'change' | 'question'>('change')
  const [annotations, setAnnotations] = useState<PreviewAnnotation[]>([])
  const [trayOpen, setTrayOpen] = useState(false)
  const [includeDetails, setIncludeDetails] = useState(false)
  const [copied, setCopied] = useState(false)
  const annotationsRef = useRef(annotations)
  const pickModeRef = useRef(pickMode)
  const pendingRef = useRef(pending)
  const readyUrlRef = useRef<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    annotationsRef.current = annotations
    pickModeRef.current = pickMode
    pendingRef.current = pending
  }, [annotations, pending, pickMode])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  const postBridge = useCallback((command: BridgeCommand): void => {
    frameRef.current?.postBridgeCommand(command)
  }, [frameRef])

  const handleBridgeMessage = useCallback((raw: unknown): void => {
      const data = raw as PreviewBridgeMessage | null
      if (
        typeof data !== 'object' ||
        data === null ||
        data.source !== 'icode-preview-bridge' ||
        typeof data.type !== 'string'
      ) {
        return
      }
      if (data.type === 'ready') {
        const url = typeof data.url === 'string' ? data.url : ''
        if (readyUrlRef.current !== null && readyUrlRef.current !== url) {
          setAnnotations([])
          setTrayOpen(false)
          setPending(null)
          setPendingComment('')
          setPendingIntent('change')
          postBridge({ type: 'clear-selection' })
        }
        readyUrlRef.current = url
        setBridgeReady(true)
        postBridge({
          type: 'sync',
          annotations: annotationsRef.current.map((annotation, index) => ({
            id: annotation.id,
            selector: annotation.payload.target.selector,
            index: index + 1,
          })),
        })
        if (pickModeRef.current) postBridge({ type: 'pick', active: true })
        return
      }
      if (data.type === 'picked') {
        const payload = normalizePreviewGrabPayload(data.payload)
        if (payload === null) return
        setPending({ payload, rect: payload.target.rectViewport })
        setPendingComment('')
        setPendingIntent('change')
        setPickMode(false)
        return
      }
      if (data.type === 'pick-cancelled') {
        setPickMode(false)
        return
      }
      if (data.type === 'selected-rect') {
        const rect = normalizePreviewRect(data.rect)
        if (rect === null) return
        setPending((current) => (current === null ? null : { ...current, rect }))
      }
  }, [postBridge])

  useEffect(() => {
    if (!bridgeReady) return
    postBridge({
      type: 'sync',
      annotations: annotations.map((annotation, index) => ({
        id: annotation.id,
        selector: annotation.payload.target.selector,
        index: index + 1,
      })),
    })
  }, [annotations, bridgeReady, postBridge])

  useEffect(() => {
    if (!bridgeReady) return
    postBridge({ type: 'pick', active: pickMode })
  }, [bridgeReady, pickMode, postBridge])

  useEffect(() => {
    setAnnotations([])
    setTrayOpen(false)
    setIncludeDetails(false)
    setPending(null)
    setPendingComment('')
    setPendingIntent('change')
    setPickMode(false)
    setBridgeReady(false)
    setCopied(false)
    readyUrlRef.current = null
  }, [filePath, hostId, worktreeId])

  useEffect(() => {
    if (active) return
    setPickMode(false)
    setPending(null)
    setPendingComment('')
    setPendingIntent('change')
  }, [active])

  const notifyFrameLoad = useCallback(() => {
    setBridgeReady(false)
    setPickMode(false)
    setPending(null)
    setPendingComment('')
    setPendingIntent('change')
    postBridge({ type: 'ping' })
  }, [postBridge])

  const cancelPending = useCallback(() => {
    setPending(null)
    setPendingComment('')
    setPendingIntent('change')
    setPickMode(false)
    postBridge({ type: 'clear-selection' })
  }, [postBridge])

  const togglePickMode = useCallback(() => {
    if (!bridgeReady) return
    if (pendingRef.current !== null) cancelPending()
    setPickMode((current) => !current)
  }, [bridgeReady, cancelPending])

  const addPendingAnnotation = useCallback((): boolean => {
    const currentPending = pendingRef.current
    const comment = normalizeAnnotationComment(pendingComment)
    if (
      currentPending === null ||
      comment === '' ||
      annotationsRef.current.length >= PREVIEW_ANNOTATION_BUDGET.annotationsMax
    ) {
      return false
    }
    const annotation: PreviewAnnotation = {
      id: createAnnotationId(),
      intent: normalizeAnnotationIntent(pendingIntent),
      comment,
      createdAt: new Date().toISOString(),
      payload: currentPending.payload,
    }
    setAnnotations((current) => [...current, annotation])
    setTrayOpen(true)
    setPending(null)
    setPendingComment('')
    setPendingIntent('change')
    setPickMode(false)
    postBridge({ type: 'clear-selection' })
    return true
  }, [pendingComment, pendingIntent, postBridge])

  const removeAnnotation = useCallback((id: string) => {
    setAnnotations((current) => current.filter((annotation) => annotation.id !== id))
  }, [])

  const clearAnnotations = useCallback(() => {
    setAnnotations([])
    setTrayOpen(false)
  }, [])

  const updateAnnotation = useCallback((
    id: string,
    comment: string,
    intent: 'change' | 'question',
  ): boolean => {
    const normalized = normalizeAnnotationComment(comment)
    if (normalized === '') return false
    setAnnotations((current) => current.map((annotation) => (
      annotation.id === id
        ? { ...annotation, comment: normalized, intent: normalizeAnnotationIntent(intent) }
        : annotation
    )))
    return true
  }, [])

  const highlightAnnotation = useCallback((annotation: PreviewAnnotation) => {
    postBridge({ type: 'highlight', selector: annotation.payload.target.selector })
  }, [postBridge])

  const markdown = useMemo(
    () => formatPreviewAnnotationsAsMarkdown(filePath, annotations, {
      includeDiagnostics: includeDetails,
    }),
    [annotations, filePath, includeDetails],
  )

  const copyAnnotations = useCallback(async (): Promise<boolean> => {
    if (markdown === '') return false
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500)
      return true
    } catch {
      return false
    }
  }, [markdown])

  return {
    bridgeReady,
    pickMode,
    togglePickMode,
    pending,
    pendingComment,
    setPendingComment,
    pendingIntent,
    setPendingIntent,
    addPendingAnnotation,
    cancelPending,
    annotations,
    removeAnnotation,
    clearAnnotations,
    updateAnnotation,
    highlightAnnotation,
    trayOpen,
    setTrayOpen,
    includeDetails,
    setIncludeDetails,
    markdown,
    copied,
    copyAnnotations,
    notifyFrameLoad,
    handleBridgeMessage,
    canAnnotate: annotations.length < PREVIEW_ANNOTATION_BUDGET.annotationsMax,
  }
}
