import type { RefObject } from 'react'

export interface ComposerFileInputProps {
  inputRef: RefObject<HTMLInputElement | null>
  onFiles: (files: File[]) => void
}

/** The composer's hidden native file picker; the only raw input in this folder. */
export function ComposerFileInput({ inputRef, onFiles }: ComposerFileInputProps) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        onFiles(files)
      }}
    />
  )
}
