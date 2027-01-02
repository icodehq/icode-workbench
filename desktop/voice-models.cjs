'use strict'

/**
 * Local voice model manifest, downloader and same-origin file service.
 *
 * The renderer never supplies URLs or paths: every download source and file
 * name comes from this fixed manifest. Models live under
 * `<userData>/voice-models/<modelId>/` and are only ever served from the
 * app's own `icode://app` origin (or the Vite dev middleware).
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')

const VOICE_MODEL_ID = 'whisper-base'
const VOICE_MODEL_VERSION = '1'
const VOICE_MODEL_LABEL = 'Whisper Base'
const VOICE_MODEL_REPO = 'onnx-community/whisper-base'
const VOICE_MODEL_REVISION = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c'
const DEFAULT_VOICE_MODEL_BASE_URL = 'https://huggingface.co'
const VOICE_MODEL_BASE_URL_ENV = 'ICODE_VOICE_MODEL_BASE_URL'
const VOICE_MODEL_ROUTE_PREFIX = '/voice-models/'
const VOICE_MODEL_MARKER = '.complete.json'

function manifestFile(relativePath, size, sha256) {
  return {
    path: relativePath,
    size,
    sha256,
    url: `${DEFAULT_VOICE_MODEL_BASE_URL}/${VOICE_MODEL_REPO}/resolve/${VOICE_MODEL_REVISION}/${relativePath}`,
  }
}

/**
 * Whisper Base multilingual from onnx-community, pinned to one revision.
 * Quantized q8 ONNX runs the single-thread WASM fallback; fp16 ONNX lets the
 * WebGPU backend run without unsupported quantized matmul operators.
 */
const VOICE_MODEL_FILES = Object.freeze([
  manifestFile('config.json', 2243, 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b'),
  manifestFile('generation_config.json', 3832, '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0'),
  manifestFile('preprocessor_config.json', 339, 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'),
  manifestFile('tokenizer.json', 2480466, '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'),
  manifestFile('tokenizer_config.json', 282682, '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573'),
  manifestFile('onnx/encoder_model_quantized.onnx', 23201314, '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46'),
  manifestFile('onnx/decoder_model_merged_quantized.onnx', 53693315, 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b'),
  manifestFile('onnx/encoder_model_fp16.onnx', 41332612, 'ffba51b20185377c1b89362b1128148d0132de936a32b200af973da2a11a5369'),
  manifestFile('onnx/decoder_model_merged_fp16.onnx', 104727818, '2078fb08b753e3a74120e6a52446eef1b98f6152d1da43658731367a93fd71a4'),
])

const VOICE_MODEL_MANIFEST = Object.freeze({
  modelId: VOICE_MODEL_ID,
  version: VOICE_MODEL_VERSION,
  label: VOICE_MODEL_LABEL,
  repo: VOICE_MODEL_REPO,
  revision: VOICE_MODEL_REVISION,
  dtypes: Object.freeze({ wasm: 'q8', webgpu: 'fp16' }),
  files: VOICE_MODEL_FILES,
  totalBytes: VOICE_MODEL_FILES.reduce((sum, file) => sum + file.size, 0),
})

const MODEL_MIME_TYPES = Object.freeze({
  '.onnx': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
})

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex')
}

/** Validates the fixed manifest; throws on malformed entries. */
function validateVoiceModelManifest(manifest = VOICE_MODEL_MANIFEST) {
  if (!manifest || typeof manifest !== 'object') throw new Error('voice manifest is missing')
  if (typeof manifest.modelId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(manifest.modelId)) {
    throw new Error('voice manifest modelId is invalid')
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('voice manifest version is invalid')
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('voice manifest has no files')
  }
  const seen = new Set()
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || file.path === '') {
      throw new Error('voice manifest file path is invalid')
    }
    if (file.path.startsWith('/') || file.path.includes('\\') || file.path.includes('\0')) {
      throw new Error(`voice manifest file path is unsafe: ${file.path}`)
    }
    const segments = file.path.split('/')
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new Error(`voice manifest file path is unsafe: ${file.path}`)
    }
    if (seen.has(file.path)) throw new Error(`voice manifest duplicates ${file.path}`)
    seen.add(file.path)
    if (!Number.isSafeInteger(file.size) || file.size <= 0) {
      throw new Error(`voice manifest size is invalid for ${file.path}`)
    }
    if (typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/iu.test(file.sha256)) {
      throw new Error(`voice manifest sha256 is invalid for ${file.path}`)
    }
    if (typeof file.url !== 'string' || !/^https:\/\//iu.test(file.url)) {
      throw new Error(`voice manifest url must be https for ${file.path}`)
    }
  }
  return manifest
}

validateVoiceModelManifest(VOICE_MODEL_MANIFEST)

/** Optional mirror base URL; keeps each file's repo/revision path. */
function resolveVoiceModelBaseUrl(env = process.env) {
  const raw = typeof env[VOICE_MODEL_BASE_URL_ENV] === 'string'
    ? env[VOICE_MODEL_BASE_URL_ENV].trim()
    : ''
  if (raw === '') return DEFAULT_VOICE_MODEL_BASE_URL
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return DEFAULT_VOICE_MODEL_BASE_URL
    return raw.replace(/\/+$/u, '')
  } catch {
    return DEFAULT_VOICE_MODEL_BASE_URL
  }
}

function fileDownloadUrl(file, baseUrl = DEFAULT_VOICE_MODEL_BASE_URL) {
  if (baseUrl === DEFAULT_VOICE_MODEL_BASE_URL) return file.url
  const source = new URL(file.url)
  const base = new URL(baseUrl)
  const prefix = base.pathname.replace(/\/+$/u, '')
  return `${base.origin}${prefix}${source.pathname}`
}

function contentTypeForModelFile(filePath) {
  return MODEL_MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/** Parse a model request pathname against the fixed manifest allowlist. */
function resolveVoiceModelAsset(modelsRoot, pathname, manifest = VOICE_MODEL_MANIFEST) {
  if (typeof modelsRoot !== 'string' || modelsRoot === '') return { status: 404 }
  if (typeof pathname !== 'string' || !pathname.startsWith(VOICE_MODEL_ROUTE_PREFIX)) {
    return { status: 404 }
  }
  const raw = pathname.slice(VOICE_MODEL_ROUTE_PREFIX.length)
  if (raw === '' || raw.includes('\\') || raw.includes('\0') || raw.includes('//')) {
    return { status: 400 }
  }
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return { status: 400 }
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return { status: 400 }
  const segments = decoded.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { status: 400 }
  }
  if (segments.length < 2) return { status: 404 }
  const modelId = segments[0]
  if (modelId !== manifest.modelId) return { status: 404 }
  const relativePath = segments.slice(1).join('/')
  const entry = manifest.files.find((file) => file.path === relativePath)
  if (entry === undefined) return { status: 404 }
  const modelDir = path.resolve(modelsRoot, manifest.modelId)
  const filePath = path.resolve(modelDir, ...segments.slice(1))
  if (filePath !== modelDir && !filePath.startsWith(`${modelDir}${path.sep}`)) {
    return { status: 400 }
  }
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return { status: 404 }
  }
  if (!stat.isFile()) return { status: 404 }
  return {
    status: 200,
    filePath,
    relativePath,
    size: stat.size,
    contentType: contentTypeForModelFile(filePath),
  }
}

/** Parse a single-range HTTP Range header. */
function parseByteRange(header, size) {
  if (header === undefined || header === null || header === '') {
    return { ok: true, range: null }
  }
  if (typeof header !== 'string') return { ok: false }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (!match) return { ok: false }
  const [, rawStart = '', rawEnd = ''] = match
  if (rawStart === '' && rawEnd === '') return { ok: false }
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size <= 0) return { ok: false }
    const start = Math.max(0, size - suffix)
    return { ok: true, range: { start, end: size - 1 } }
  }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { ok: false }
  let end = rawEnd === '' ? size - 1 : Number(rawEnd)
  if (!Number.isSafeInteger(end) || end < start) return { ok: false }
  if (end >= size) end = size - 1
  return { ok: true, range: { start, end } }
}

function plainTextResponse(status, message, extraHeaders = {}) {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  })
}

/** Build the same-origin Response for `icode://app/voice-models/...`. */
async function buildVoiceModelResponse({
  request,
  pathname,
  modelsRoot,
  manifest = VOICE_MODEL_MANIFEST,
}) {
  const method = String(request?.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    return plainTextResponse(405, 'Method not allowed', { allow: 'GET, HEAD' })
  }
  const asset = resolveVoiceModelAsset(modelsRoot, pathname, manifest)
  if (asset.status !== 200) {
    return plainTextResponse(asset.status, asset.status === 404 ? 'Not found' : 'Bad request')
  }
  const headers = new Headers({
    'content-type': asset.contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  })
  const rangeHeader = request?.headers?.get?.('range') ?? request?.headers?.range
  const parsed = parseByteRange(rangeHeader, asset.size)
  if (!parsed.ok) {
    headers.set('content-range', `bytes */${asset.size}`)
    return new Response(null, { status: 416, headers })
  }
  if (parsed.range === null) {
    headers.set('content-length', String(asset.size))
    if (method === 'HEAD') return new Response(null, { status: 200, headers })
    try {
      const stream = fs.createReadStream(asset.filePath)
      return new Response(Readable.toWeb(stream), { status: 200, headers })
    } catch {
      return plainTextResponse(404, 'Not found')
    }
  }
  const { start, end } = parsed.range
  headers.set('content-range', `bytes ${start}-${end}/${asset.size}`)
  headers.set('content-length', String(end - start + 1))
  if (method === 'HEAD') return new Response(null, { status: 206, headers })
  try {
    const stream = fs.createReadStream(asset.filePath, { start, end })
    return new Response(Readable.toWeb(stream), { status: 206, headers })
  } catch {
    return plainTextResponse(404, 'Not found')
  }
}

/**
 * Media permission rules for the main window session:
 * - non-media permissions keep Electron's default allow behavior;
 * - `media` is allowed only when the request is audio-only (microphone).
 */
function mediaPermissionDecision(permission, details) {
  if (permission !== 'media') return null
  const mediaTypes = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : null
  if (mediaTypes !== null) {
    return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio')
  }
  const mediaType = details && typeof details.mediaType === 'string' ? details.mediaType : ''
  return mediaType === 'audio'
}

function mediaPermissionRequestAllowed(permission, details) {
  const decision = mediaPermissionDecision(permission, details)
  return decision === null ? true : decision
}

function mediaPermissionCheckAllowed(permission, details) {
  const decision = mediaPermissionDecision(permission, details)
  if (decision === null) return true
  if (details && details.mediaType === 'video') return false
  return decision
}

function readCompletionMarker(modelDir) {
  try {
    const raw = fs.readFileSync(path.join(modelDir, VOICE_MODEL_MARKER), 'utf8')
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && typeof value.version === 'string' && typeof value.modelId === 'string') {
      return value
    }
  } catch {
    // Missing or malformed marker: treat as not installed.
  }
  return null
}

function modelFilesPresent(modelDir, manifest) {
  for (const file of manifest.files) {
    try {
      const stat = fs.statSync(path.join(modelDir, ...file.path.split('/')))
      if (!stat.isFile() || stat.size !== file.size) return false
    } catch {
      return false
    }
  }
  return true
}

function errorMessage(error) {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function createVoiceModelManager(options = {}) {
  if (typeof options.rootDir !== 'string' || options.rootDir === '') {
    throw new Error('voice model manager requires rootDir')
  }
  const manifest = { ...validateVoiceModelManifest(options.manifest ?? VOICE_MODEL_MANIFEST) }
  if (!Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes <= 0) {
    manifest.totalBytes = manifest.files.reduce((sum, file) => sum + file.size, 0)
  }
  const rootDir = options.rootDir
  const modelDir = path.join(rootDir, manifest.modelId)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const env = options.env ?? process.env
  const baseUrl = resolveVoiceModelBaseUrl(env)
  const listeners = new Set()
  let activeJob = null
  let lastError = null

  // Remove staging/backup directories left behind by an interrupted download.
  // Runs only when the user starts a download (single-instance app is ready).
  const cleanupStaleDirs = () => {
    try {
      for (const entry of fs.readdirSync(rootDir)) {
        if (entry.startsWith(`.${manifest.modelId}.partial-`) || entry.startsWith(`.${manifest.modelId}.old-`)) {
          fs.rmSync(path.join(rootDir, entry), { recursive: true, force: true })
        }
      }
    } catch {
      // The root does not exist yet.
    }
  }

  const inspect = () => {
    const base = {
      modelId: manifest.modelId,
      version: manifest.version,
      label: manifest.label ?? manifest.modelId,
      totalBytes: manifest.totalBytes,
      dtypes: manifest.dtypes ?? { wasm: 'q8' },
    }
    if (activeJob !== null) {
      const downloadedBytes = Math.max(0, Math.min(manifest.totalBytes, activeJob.downloadedBytes))
      const percent = manifest.totalBytes > 0
        ? Math.min(100, Math.floor((downloadedBytes / manifest.totalBytes) * 100))
        : 0
      return { ...base, phase: 'downloading', downloadedBytes, percent }
    }
    if (lastError !== null) {
      return { ...base, phase: 'error', error: lastError }
    }
    const marker = readCompletionMarker(modelDir)
    if (marker !== null) {
      if (marker.version !== manifest.version || marker.modelId !== manifest.modelId) {
        return { ...base, phase: 'update-required' }
      }
      if (modelFilesPresent(modelDir, manifest)) {
        return { ...base, phase: 'ready', bytes: manifest.totalBytes }
      }
      return { ...base, phase: 'not-downloaded' }
    }
    return { ...base, phase: 'not-downloaded' }
  }

  const emit = () => {
    if (listeners.size === 0 && typeof options.onState !== 'function') return
    const state = inspect()
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch {
        // Listener failures must not break downloads.
      }
    }
    if (typeof options.onState === 'function') {
      try {
        options.onState(state)
      } catch {
        // Best effort.
      }
    }
  }

  const subscribe = (listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  const maybeEmitProgress = (job) => {
    const now = Date.now()
    const percent = manifest.totalBytes > 0
      ? Math.floor((Math.min(manifest.totalBytes, job.downloadedBytes) / manifest.totalBytes) * 100)
      : 0
    if (percent !== job.lastPercent || now - job.lastEmitAt >= 200) {
      job.lastPercent = percent
      job.lastEmitAt = now
      emit()
    }
  }

  const cleanupTemp = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best effort cleanup.
    }
  }

  const downloadFile = async (job, file) => {
    const url = fileDownloadUrl(file, baseUrl)
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: job.controller.signal,
      headers: { 'user-agent': 'iCode-voice-model/1' },
    })
    if (!response || !response.ok) {
      throw new Error(`HTTP ${response ? response.status : 'error'} for ${file.path}`)
    }
    const declared = response.headers?.get?.('content-length')
    if (declared !== null && declared !== undefined && declared !== '' && Number(declared) !== file.size) {
      throw new Error(`Unexpected size for ${file.path}: expected ${file.size}, got ${declared}`)
    }
    const target = path.join(job.tempDir, ...file.path.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const handle = await fs.promises.open(target, 'w')
    const hash = crypto.createHash('sha256')
    let received = 0
    try {
      const writeChunk = async (chunk) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (buffer.length === 0) return
        hash.update(buffer)
        received += buffer.length
        if (received > file.size) {
          throw new Error(`Download exceeded expected size for ${file.path}`)
        }
        let offset = 0
        while (offset < buffer.length) {
          const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
          if (bytesWritten <= 0) throw new Error(`Could not write ${file.path}`)
          offset += bytesWritten
        }
        job.downloadedBytes = job.completedBytes + received
        job.currentFile = file.path
        maybeEmitProgress(job)
      }
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (job.cancelRequested) {
            try { await reader.cancel() } catch { /* already closed */ }
            throw new Error('cancelled')
          }
          await writeChunk(value)
        }
      } else {
        await writeChunk(Buffer.from(await response.arrayBuffer()))
      }
    } finally {
      try { await handle.close() } catch { /* already closed */ }
    }
    if (job.cancelRequested) throw new Error('cancelled')
    if (received !== file.size) {
      throw new Error(`Size mismatch for ${file.path}: expected ${file.size}, got ${received}`)
    }
    const digest = hash.digest('hex')
    if (digest !== file.sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${file.path}`)
    }
    job.completedBytes += file.size
    job.downloadedBytes = job.completedBytes
    emit()
  }

  const runDownload = async (job) => {
    try {
      cleanupTemp(job.tempDir)
      fs.mkdirSync(job.tempDir, { recursive: true })
      for (const file of manifest.files) {
        if (job.cancelRequested) throw new Error('cancelled')
        await downloadFile(job, file)
      }
      if (job.cancelRequested) throw new Error('cancelled')
      const marker = {
        modelId: manifest.modelId,
        version: manifest.version,
        verifiedAt: new Date().toISOString(),
        files: Object.fromEntries(manifest.files.map((file) => [file.path, { size: file.size, sha256: file.sha256 }])),
      }
      fs.writeFileSync(path.join(job.tempDir, VOICE_MODEL_MARKER), JSON.stringify(marker, null, 2), 'utf8')
      const backupDir = path.join(rootDir, `.${manifest.modelId}.old-${job.id}`)
      cleanupTemp(backupDir)
      let movedOld = false
      if (fs.existsSync(modelDir)) {
        try {
          fs.renameSync(modelDir, backupDir)
          movedOld = true
        } catch {
          fs.rmSync(modelDir, { recursive: true, force: true })
        }
      }
      try {
        fs.renameSync(job.tempDir, modelDir)
      } catch (error) {
        if (movedOld && !fs.existsSync(modelDir)) {
          try { fs.renameSync(backupDir, modelDir) } catch { /* best effort restore */ }
        }
        throw error
      }
      cleanupTemp(backupDir)
      lastError = null
      if (activeJob === job) activeJob = null
      emit()
      return inspect()
    } catch (error) {
      cleanupTemp(job.tempDir)
      if (activeJob === job) activeJob = null
      if (job.cancelRequested || errorMessage(error) === 'cancelled') {
        lastError = null
      } else {
        lastError = errorMessage(error)
      }
      emit()
      return inspect()
    }
  }

  const download = () => {
    if (activeJob !== null) return activeJob.promise
    const current = inspect()
    if (current.phase === 'ready') return Promise.resolve(current)
    cleanupStaleDirs()
    lastError = null
    const controller = new AbortController()
    const job = {
      id: `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      controller,
      cancelRequested: false,
      tempDir: path.join(rootDir, `.${manifest.modelId}.partial-${crypto.randomBytes(4).toString('hex')}`),
      downloadedBytes: 0,
      completedBytes: 0,
      currentFile: '',
      lastPercent: -1,
      lastEmitAt: 0,
      promise: null,
    }
    activeJob = job
    emit()
    job.promise = runDownload(job)
    return job.promise
  }

  const cancelDownload = async () => {
    const job = activeJob
    if (job === null) return inspect()
    job.cancelRequested = true
    try {
      job.controller.abort()
    } catch {
      // Best effort.
    }
    try {
      await job.promise
    } catch {
      // Resolve with the final status below.
    }
    return inspect()
  }

  const remove = async () => {
    const job = activeJob
    if (job !== null) {
      job.cancelRequested = true
      try {
        job.controller.abort()
      } catch {
        // Best effort.
      }
      try {
        await job.promise
      } catch {
        // Best effort.
      }
    }
    lastError = null
    cleanupTemp(modelDir)
    try {
      for (const entry of fs.readdirSync(rootDir)) {
        if (entry.startsWith(`.${manifest.modelId}.partial-`) || entry.startsWith(`.${manifest.modelId}.old-`)) {
          cleanupTemp(path.join(rootDir, entry))
        }
      }
    } catch {
      // Missing root directory is fine.
    }
    emit()
    return inspect()
  }

  const dispose = () => {
    const job = activeJob
    if (job === null) return
    job.cancelRequested = true
    try {
      job.controller.abort()
    } catch {
      // Best effort.
    }
  }

  return {
    manifest,
    baseUrl,
    rootDir,
    modelDir,
    status: () => Promise.resolve(inspect()),
    snapshot: inspect,
    subscribe,
    download,
    cancelDownload,
    remove,
    dispose,
  }
}

module.exports = {
  VOICE_MODEL_ID,
  VOICE_MODEL_VERSION,
  VOICE_MODEL_LABEL,
  VOICE_MODEL_REPO,
  VOICE_MODEL_REVISION,
  VOICE_MODEL_MANIFEST,
  VOICE_MODEL_ROUTE_PREFIX,
  VOICE_MODEL_BASE_URL_ENV,
  DEFAULT_VOICE_MODEL_BASE_URL,
  VOICE_MODEL_MARKER,
  validateVoiceModelManifest,
  resolveVoiceModelBaseUrl,
  fileDownloadUrl,
  contentTypeForModelFile,
  resolveVoiceModelAsset,
  parseByteRange,
  buildVoiceModelResponse,
  mediaPermissionDecision,
  mediaPermissionRequestAllowed,
  mediaPermissionCheckAllowed,
  createVoiceModelManager,
  sha256Hex,
}
