import { useCallback, useEffect, useRef, useState } from 'react'

import type { ChatAttachment } from '@shared/client/types/chat'

import type { ChatAttachmentUpload } from './ChatAttachmentStrip'
import {
  CHAT_IMAGE_TOO_LARGE_MESSAGE,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES,
  TOO_MANY_CHAT_IMAGES_MESSAGE,
  UNSUPPORTED_CHAT_IMAGE_MESSAGE,
  isChatImageMime,
} from './image-attachments'

export interface UseComposerAttachmentsOptions {
  attachments: ChatAttachment[]
  /** False when the surface cannot accept files right now. */
  canAttach: boolean
  /** Room composers only accept images and reject other files inline. */
  imagesOnly: boolean
  /** Session: whether the harness inlines images as attachments. */
  canInlineImages?: boolean
  upload: (file: File) => Promise<ChatAttachment>
  remove: (attachmentId: string) => Promise<void>
  /** Called after an upload resolves (rooms keep their attachment list locally). */
  onUploaded?: (attachment: ChatAttachment) => void
  /** Session: stage a non-image file and return text to insert (e.g. `@path `). */
  stageFile?: (file: File) => Promise<string>
  insertText?: (text: string) => void
}

/**
 * Shared attachment intake for every chat composer: clipboard/file allowlist,
 * upload tiles, object-URL previews, inline errors and cleanup.
 */
export function useComposerAttachments({
  attachments,
  canAttach,
  imagesOnly,
  canInlineImages,
  upload,
  remove,
  onUploaded,
  stageFile,
  insertText,
}: UseComposerAttachmentsOptions) {
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(0)
  const [attachmentUploads, setAttachmentUploads] = useState<ChatAttachmentUpload[]>([])
  const [attachmentPreviews, setAttachmentPreviews] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  )
  const attachmentPreviewsRef = useRef(attachmentPreviews)
  const previewObjectUrls = useRef(new Set<string>())
  const uploadSequence = useRef(0)
  const uploadsRef = useRef<ChatAttachmentUpload[]>([])
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments

  const updateUploads = useCallback((next: ChatAttachmentUpload[]) => {
    uploadsRef.current = next
    setAttachmentUploads(next)
  }, [])

  const rememberAttachmentPreview = useCallback((attachmentId: string, url: string) => {
    const next = new Map(attachmentPreviewsRef.current)
    next.set(attachmentId, url)
    attachmentPreviewsRef.current = next
    setAttachmentPreviews(next)
  }, [])

  // Drop previews for attachments that left the list (sent, deleted elsewhere),
  // and revoke every object URL still alive when the composer unmounts.
  useEffect(() => {
    const ids = new Set(attachments.map((attachment) => attachment.attachmentId))
    const current = attachmentPreviewsRef.current
    let next: Map<string, string> | null = null
    for (const [attachmentId, url] of current) {
      if (ids.has(attachmentId)) continue
      if (next === null) next = new Map(current)
      next.delete(attachmentId)
      if (previewObjectUrls.current.delete(url)) URL.revokeObjectURL(url)
    }
    if (next !== null) {
      attachmentPreviewsRef.current = next
      setAttachmentPreviews(next)
    }
  }, [attachments])

  useEffect(() => {
    const urls = previewObjectUrls.current
    return () => {
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])

  const attachFiles = useCallback(async (files: File[]) => {
    if (!canAttach || files.length === 0) return
    setAttachmentError(null)
    let inlineImages: File[] = []
    let stagedFiles: File[] = []
    if (imagesOnly) {
      const supported: File[] = []
      let unsupported = false
      let tooLarge = false
      for (const file of files) {
        if (!isChatImageMime(file.type)) {
          unsupported = true
          continue
        }
        if (file.size > MAX_CHAT_IMAGE_BYTES) {
          tooLarge = true
          continue
        }
        supported.push(file)
      }
      if (supported.length === 0) {
        if (unsupported) setAttachmentError(UNSUPPORTED_CHAT_IMAGE_MESSAGE)
        else if (tooLarge) setAttachmentError(CHAT_IMAGE_TOO_LARGE_MESSAGE)
        return
      }
      const total = attachmentsRef.current.length + uploadsRef.current.length
      if (total + supported.length > MAX_CHAT_IMAGES) {
        setAttachmentError(TOO_MANY_CHAT_IMAGES_MESSAGE)
        return
      }
      if (unsupported) setAttachmentError(UNSUPPORTED_CHAT_IMAGE_MESSAGE)
      else if (tooLarge) setAttachmentError(CHAT_IMAGE_TOO_LARGE_MESSAGE)
      inlineImages = supported
    } else {
      const imageSlots = Math.max(0, MAX_CHAT_IMAGES - attachmentsRef.current.length)
      inlineImages = canInlineImages === true
        ? files.filter((file) => isChatImageMime(file.type)).slice(0, imageSlots)
        : []
      stagedFiles = files.filter((file) => !inlineImages.includes(file))
    }
    for (const file of inlineImages) {
      const uploadId = `upload-${++uploadSequence.current}`
      // Mint the preview before the upload so the tile shows the picked image
      // immediately; the host copy takes over after a reload.
      const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
      if (url !== null) previewObjectUrls.current.add(url)
      updateUploads([...uploadsRef.current, { id: uploadId, name: file.name || 'Image', url }])
      setUploading((count) => count + 1)
      try {
        const attachment = await upload(file)
        onUploaded?.(attachment)
        if (url !== null) rememberAttachmentPreview(attachment.attachmentId, url)
      } catch (cause) {
        if (url !== null && previewObjectUrls.current.delete(url)) URL.revokeObjectURL(url)
        setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be attached.')
      } finally {
        updateUploads(uploadsRef.current.filter((entry) => entry.id !== uploadId))
        setUploading((count) => Math.max(0, count - 1))
      }
    }
    if (stagedFiles.length > 0 && stageFile !== undefined) {
      const insertions: string[] = []
      for (const file of stagedFiles) {
        try {
          const insertion = await stageFile(file)
          if (insertion !== '') insertions.push(insertion)
        } catch (cause) {
          setAttachmentError(cause instanceof Error ? cause.message : 'The file could not be attached.')
        }
      }
      if (insertions.length > 0) insertText?.(insertions.join(''))
    }
  }, [canAttach, canInlineImages, imagesOnly, insertText, onUploaded, rememberAttachmentPreview, stageFile, updateUploads, upload])

  const removeAttachment = useCallback(async (attachmentId: string) => {
    setAttachmentError(null)
    try {
      await remove(attachmentId)
    } catch (cause) {
      setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be removed.')
    }
  }, [remove])

  const reset = useCallback(() => {
    setAttachmentError(null)
    setUploading(0)
  }, [])

  const clearError = useCallback(() => {
    setAttachmentError(null)
  }, [])

  return {
    attachmentError,
    uploading,
    attachmentUploads,
    attachmentPreviews,
    attachFiles,
    removeAttachment,
    setAttachmentError,
    clearError,
    reset,
  }
}
