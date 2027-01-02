import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Serves ONNX Runtime's single-thread WASM runtime and the user's downloaded
 * voice model under the app origin.
 *
 * - Production: `desktop/main.cjs` serves `/voice-models/...` from the same
 *   manifest, and this plugin copies the ORT runtime to `dist/vendor/ort/`.
 * - Dev: the Vite middleware serves both `/vendor/ort/...` and
 *   `/voice-models/...` from the same profile directory the Electron main
 *   process writes to (`ICODE_PROFILE_DIR` / `ICODE_VOICE_MODELS_DIR`).
 */

const ORT_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
]
const ORT_URL_PREFIX = 'vendor/ort/'
const here = path.dirname(fileURLToPath(import.meta.url))
const desktopVoiceModels = path.resolve(here, '../../desktop/voice-models.cjs')

/** @returns {typeof import('../../desktop/voice-models.cjs')} */
function loadVoiceModels() {
  return createRequire(import.meta.url)(desktopVoiceModels)
}

function packageRootFrom(from, name) {
  const require = createRequire(path.join(from, 'package.json'))
  let entry
  try {
    entry = require.resolve(name)
  } catch {
    return null
  }
  let dir = path.dirname(entry)
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
      if (manifest.name === name) return dir
    } catch {
      // Keep walking up.
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function resolveOrtFile(root, filename) {
  const transformersRoot = packageRootFrom(root, '@huggingface/transformers')
  if (transformersRoot === null) return null
  try {
    const require = createRequire(path.join(transformersRoot, 'package.json'))
    return require.resolve(`onnxruntime-web/${filename}`)
  } catch {
    return null
  }
}

/** Path to ONNX Runtime's external-WASM browser entry (no inlined wasm URL). */
export function resolveOrtExternEntry(root) {
  const mjs = resolveOrtFile(root, 'ort-wasm-simd-threaded.asyncify.mjs')
  if (mjs === null) return null
  const entry = path.join(path.dirname(mjs), 'ort.webgpu.min.mjs')
  return existsSync(entry) ? entry : null
}

function defaultProfileDir() {
  if (process.env.ICODE_PROFILE_DIR) return path.resolve(process.env.ICODE_PROFILE_DIR)
  const argIndex = process.argv.findIndex((arg) => arg.startsWith('--user-data-dir'))
  if (argIndex >= 0) {
    const arg = process.argv[argIndex] ?? ''
    const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : process.argv[argIndex + 1]
    if (value) return path.resolve(value)
  }
  if (process.platform === 'win32') return path.join(process.env.APPDATA || os.homedir(), 'iCode')
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'iCode')
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'iCode')
}

export function voiceModelsRootFromEnv() {
  if (process.env.ICODE_VOICE_MODELS_DIR) return path.resolve(process.env.ICODE_VOICE_MODELS_DIR)
  return path.join(defaultProfileDir(), 'voice-models')
}

function contentType(file) {
  if (file.endsWith('.wasm')) return 'application/wasm'
  if (file.endsWith('.mjs') || file.endsWith('.js')) return 'text/javascript; charset=utf-8'
  return 'application/octet-stream'
}

/** @returns {import('./voice-assets.d.mts').VoiceAssetsPlugin} */
export function createVoiceAssetsPlugin() {
  /** @type {string} */
  let appRoot = ''
  const ortFiles = new Map()

  const resolveOrt = (root, filename) => {
    if (ortFiles.has(filename)) return ortFiles.get(filename)
    const resolved = resolveOrtFile(root, filename)
    ortFiles.set(filename, resolved)
    return resolved
  }

  const serveFile = (req, res, filePath, headers, range) => {
    let stat
    try {
      stat = statSync(filePath)
      if (!stat.isFile()) throw new Error('not a file')
    } catch {
      res.statusCode = 404
      res.end('Not found')
      return
    }
    res.setHeader('Content-Type', headers.contentType)
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Cache-Control', 'no-store')
    const rangeHeader = range ?? (typeof req.headers.range === 'string' ? req.headers.range : '')
    let start = 0
    let end = stat.size - 1
    let status = 200
    if (rangeHeader !== '') {
      const voice = loadVoiceModels()
      const parsed = voice.parseByteRange(rangeHeader, stat.size)
      if (!parsed.ok) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${stat.size}`)
        res.end()
        return
      }
      if (parsed.range !== null) {
        start = parsed.range.start
        end = parsed.range.end
        status = 206
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
      }
    }
    res.statusCode = status
    res.setHeader('Content-Length', String(end - start + 1))
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(filePath, { start, end })
      .on('error', () => {
        if (!res.headersSent) res.statusCode = 500
        res.end()
      })
      .pipe(res)
  }

  return {
    name: 'icode-voice-assets',

    configResolved(config) {
      appRoot = config.root
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const method = (req.method ?? 'GET').toUpperCase()
        if (method !== 'GET' && method !== 'HEAD') {
          next()
          return
        }
        const rawURL = req.url ?? ''
        const query = rawURL.indexOf('?')
        const pathname = query >= 0 ? rawURL.slice(0, query) : rawURL
        if (pathname.startsWith(`/${ORT_URL_PREFIX}`)) {
          const name = pathname.slice(ORT_URL_PREFIX.length + 1)
          if (!ORT_FILES.includes(name)) {
            res.statusCode = 404
            res.end('Not found')
            return
          }
          const file = resolveOrt(server.config.root, name)
          if (file === null || !existsSync(file)) {
            res.statusCode = 404
            res.end('Not found')
            return
          }
          serveFile(req, res, file, { contentType: contentType(name) })
          return
        }
        const voice = loadVoiceModels()
        if (!pathname.startsWith(voice.VOICE_MODEL_ROUTE_PREFIX)) {
          next()
          return
        }
        const manifest = voice.VOICE_MODEL_MANIFEST
        const asset = voice.resolveVoiceModelAsset(voiceModelsRootFromEnv(), pathname, manifest)
        if (asset.status !== 200) {
          res.statusCode = asset.status
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(asset.status === 404 ? 'Not found' : 'Bad request')
          return
        }
        serveFile(req, res, asset.filePath, { contentType: asset.contentType })
      })
    },

    writeBundle(options) {
      const outDir = options.dir
      if (outDir === undefined) throw new Error('voice assets: build.dir is required')
      const root = appRoot === '' ? process.cwd() : appRoot
      const targetRoot = path.join(outDir, ORT_URL_PREFIX)
      mkdirSync(targetRoot, { recursive: true })
      for (const filename of ORT_FILES) {
        const source = resolveOrt(root, filename)
        if (source === null || !existsSync(source)) {
          throw new Error(`voice assets: missing onnxruntime-web/${filename} in ${root}`)
        }
        copyFileSync(source, path.join(targetRoot, filename))
      }
    },
  }
}
