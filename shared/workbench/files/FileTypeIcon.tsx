import {
  File,
  FileArchive,
  FileChartColumn,
  FileCode,
  FileCog,
  FileImage,
  FileJson,
  FileKey,
  FileLock,
  FileMusic,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Folder,
  FolderOpen,
  type LucideIcon,
} from '@shared/ui/icons'

export type FileIconCategory =
  | 'code'
  | 'json'
  | 'config'
  | 'text'
  | 'sheet'
  | 'slides'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'key'
  | 'lock'
  | 'font'
  | 'file'

const CATEGORY_BY_EXTENSION: Record<string, FileIconCategory> = {
  // Code and markup
  ts: 'code', tsx: 'code', mts: 'code', cts: 'code',
  js: 'code', jsx: 'code', mjs: 'code', cjs: 'code',
  py: 'code', pyw: 'code', go: 'code', rs: 'code', java: 'code',
  kt: 'code', kts: 'code', c: 'code', h: 'code', cc: 'code', cpp: 'code',
  cxx: 'code', hpp: 'code', cs: 'code', rb: 'code', swift: 'code',
  php: 'code', lua: 'code', r: 'code', pl: 'code', scala: 'code',
  clj: 'code', cljs: 'code', dart: 'code', sh: 'code', bash: 'code',
  zsh: 'code', ps1: 'code', bat: 'code', cmd: 'code', sql: 'code',
  html: 'code', htm: 'code', css: 'code', scss: 'code', less: 'code',
  vue: 'code', svelte: 'code', astro: 'code', graphql: 'code', gql: 'code',
  // Data and configuration
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  yaml: 'config', yml: 'config', toml: 'config', ini: 'config',
  cfg: 'config', conf: 'config', env: 'config', properties: 'config',
  xml: 'config', hcl: 'config', tf: 'config', tfvars: 'config',
  // Documents
  md: 'text', markdown: 'text', mdx: 'text', mdown: 'text', mkd: 'text',
  mkdn: 'text', mdwn: 'text', txt: 'text', log: 'text', rst: 'text',
  adoc: 'text', rtf: 'text', pdf: 'text', doc: 'text', docx: 'text',
  // Spreadsheets and slides
  csv: 'sheet', tsv: 'sheet', xls: 'sheet', xlsx: 'sheet', xlsm: 'sheet',
  xlsb: 'sheet', ods: 'sheet',
  ppt: 'slides', pptx: 'slides', pptm: 'slides', ppsx: 'slides',
  ppsm: 'slides', potx: 'slides', potm: 'slides',
  // Media
  svg: 'image', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image',
  webp: 'image', avif: 'image', bmp: 'image', ico: 'image', tif: 'image',
  tiff: 'image', heic: 'image', psd: 'image',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio',
  oga: 'audio', flac: 'audio', opus: 'audio',
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', avi: 'video',
  mkv: 'video', mpeg: 'video', mpg: 'video',
  // Archives, keys, locks, fonts
  zip: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive',
  bz2: 'archive', xz: 'archive', '7z': 'archive', rar: 'archive',
  jar: 'archive', war: 'archive',
  pem: 'key', key: 'key', crt: 'key', cer: 'key', p12: 'key',
  pfx: 'key', asc: 'key', gpg: 'key', pub: 'key',
  lock: 'lock',
  woff: 'font', woff2: 'font', ttf: 'font', otf: 'font', eot: 'font',
  ttc: 'font',
}

/** Coarse icon family for one file path. */
export function fileIconCategory(path: string): FileIconCategory {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const lower = base.toLowerCase()
  if (lower === 'dockerfile' || lower === '.gitignore' || lower === '.gitattributes' ||
    lower === '.env' || lower.startsWith('.env.')) {
    return 'config'
  }
  const dot = lower.lastIndexOf('.')
  if (dot <= 0 || dot === lower.length - 1) return 'file'
  return CATEGORY_BY_EXTENSION[lower.slice(dot + 1)] ?? 'file'
}

const ICON_BY_CATEGORY: Record<FileIconCategory, LucideIcon> = {
  code: FileCode,
  json: FileJson,
  config: FileCog,
  text: FileText,
  sheet: FileSpreadsheet,
  slides: FileChartColumn,
  image: FileImage,
  audio: FileMusic,
  video: FileVideo,
  archive: FileArchive,
  key: FileKey,
  lock: FileLock,
  font: FileType,
  file: File,
}

export interface FileTypeIconProps {
  path: string
  kind: 'file' | 'directory'
  open?: boolean
  className?: string
}

/** One compact row icon: folder state for directories, type family for files. */
export function FileTypeIcon({
  path,
  kind,
  open = false,
  className = 'h-3.5 w-3.5 shrink-0',
}: FileTypeIconProps) {
  if (kind === 'directory') {
    const FolderIcon = open ? FolderOpen : Folder
    return (
      <FolderIcon
        className={`${className} ic-file-icon ic-file-icon-folder ${open ? 'is-open' : ''}`}
        aria-hidden="true"
      />
    )
  }
  const category = fileIconCategory(path)
  const Icon = ICON_BY_CATEGORY[category]
  return (
    <Icon
      className={`${className} ic-file-icon ic-file-icon-${category}`}
      aria-hidden="true"
    />
  )
}
