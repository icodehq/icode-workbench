import {
  type ComponentType,
  useEffect,
  useRef,
  useState,
} from 'react'

import {
  FileRangeAbortError,
  FileRangeError,
  FileSourceChangedError,
} from '../client/file-range'
import { officeFamilyForKind, isOfficeZipKind } from '../client/office-kinds'
import { loadOfficeSurface } from './lazy'
import { sniffOfficeContainer } from './container'
import type {
  OfficeErrorKind,
  OfficePreviewProps,
  OfficeSurfaceProps,
} from './types'
import { DOCX_ZIP_LIMITS, OfficeZipError, XLSX_ZIP_LIMITS, inspectOfficeZip } from './zip-guard'
import './office.css'

type Phase = 'loading' | 'ready' | 'error'

class OfficeContentError extends Error {
  constructor(readonly kind: OfficeErrorKind) {
    super(kind)
    this.name = 'OfficeContentError'
  }
}

function classifyError(error: unknown): OfficeErrorKind {
  if (error instanceof FileSourceChangedError || error instanceof OfficeContentError) {
    return error instanceof OfficeContentError ? error.kind : 'changed'
  }
  if (error instanceof OfficeZipError) {
    if (error.reason === 'encrypted') return 'password'
    if (error.reason === 'too-large') return 'too-complex'
    return 'invalid'
  }
  if (error instanceof FileRangeError) return 'range'
  const name = error instanceof Error ? error.name : ''
  if (name === 'PasswordException') return 'password'
  if (name === 'InvalidPDFException' || name === 'MissingPDFException') return 'invalid'
  return 'failed'
}

function errorMessage(kind: OfficeErrorKind, labels: OfficePreviewProps['labels']): string {
  switch (kind) {
    case 'password':
      return labels.passwordProtected
    case 'invalid':
      return labels.invalidFile
    case 'range':
      return labels.rangeFailed
    case 'changed':
      return labels.changedOnDisk
    case 'too-complex':
      return labels.tooComplex
    default:
      return labels.loadFailed
  }
}

export function OfficePreview({
  kind,
  size,
  etag,
  fileName,
  labels,
  readBytes,
  onSourceChanged,
  onDownload,
  onOpenExternal,
}: OfficePreviewProps) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [errorKind, setErrorKind] = useState<OfficeErrorKind | null>(null)
  const [progress, setProgress] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [surface, setSurface] = useState<ComponentType<OfficeSurfaceProps> | null>(null)
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const sourceChangedRef = useRef(false)
  const readBytesRef = useRef(readBytes)
  readBytesRef.current = readBytes
  const onSourceChangedRef = useRef(onSourceChanged)
  onSourceChangedRef.current = onSourceChanged

  useEffect(() => {
    const controller = new AbortController()
    let cancelled = false
    sourceChangedRef.current = false
    setPhase('loading')
    setErrorKind(null)
    setProgress(0)
    setSurface(null)
    setBytes(null)

    const fail = (error: unknown): void => {
      if (cancelled || controller.signal.aborted) return
      if (error instanceof FileRangeAbortError) return
      const nextKind = classifyError(error)
      if (nextKind === 'changed' && !sourceChangedRef.current) {
        sourceChangedRef.current = true
        onSourceChangedRef.current?.()
      }
      setErrorKind(nextKind)
      setPhase('error')
    }

    const run = async (): Promise<void> => {
      try {
        const data = await readBytesRef.current(controller.signal, (read, total) => {
          if (!cancelled && total > 0) setProgress(Math.min(1, read / total))
        })
        if (cancelled) return
        setProgress(1)

        const info = sniffOfficeContainer(data, kind)
        if (!info.valid) {
          throw new OfficeContentError(info.passwordProtected ? 'password' : 'invalid')
        }
        const family = officeFamilyForKind(kind)
        if (family === 'docx') {
          await inspectOfficeZip(data, DOCX_ZIP_LIMITS, {
            verifyInflated: true,
            cancelled: () => cancelled || controller.signal.aborted,
          })
        } else if (family === 'xlsx' && isOfficeZipKind(kind)) {
          await inspectOfficeZip(data, XLSX_ZIP_LIMITS, {
            verifyInflated: false,
            cancelled: () => cancelled || controller.signal.aborted,
          })
        }
        if (cancelled) return

        const module = await loadOfficeSurface(family)
        if (cancelled) return
        setBytes(data)
        setSurface(() => module.OfficeSurface)
        setPhase('ready')
      } catch (error) {
        fail(error)
      }
    }
    void run()

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [attempt, etag, kind, size])

  const retry = (): void => {
    setAttempt((current) => current + 1)
  }

  if (phase === 'ready' && surface !== null && bytes !== null) {
    const Surface = surface
    return (
      <Surface
        key={`${etag}:${size}`}
        bytes={bytes}
        fileName={fileName}
        labels={labels}
      />
    )
  }

  const message = errorKind === null ? labels.loading : errorMessage(errorKind, labels)
  return (
    <div className="office-preview">
      <div className="office-stage">
        <div
          className={`office-overlay${errorKind === null ? '' : ' office-overlay-error'}`}
          role={errorKind === null ? 'status' : 'alert'}
          aria-busy={errorKind === null}
        >
          {errorKind === null ? <span className="office-spinner" aria-hidden="true" /> : null}
          <span className={errorKind === null ? '' : 'office-error-title'}>{message}</span>
          {errorKind === null && progress > 0 ? (
            <div className="office-progress" aria-hidden="true">
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          ) : null}
          {errorKind !== null ? (
            <>
              <span className="office-error-file">{fileName}</span>
              <span className="office-error-actions">
                <button type="button" className="office-badge-button" onClick={retry}>
                  {labels.retry}
                </button>
                {onOpenExternal !== undefined ? (
                  <button type="button" className="office-badge-button" onClick={onOpenExternal}>
                    {labels.openExternally}
                  </button>
                ) : null}
                {onDownload !== undefined ? (
                  <button type="button" className="office-badge-button" onClick={onDownload}>
                    {labels.download}
                  </button>
                ) : null}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
