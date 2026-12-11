import { cpSync, createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * Serves and copies pdf.js runtime assets (CMaps, standard fonts, WASM
 * decoders, ICC profiles, and the worker) under `/vendor/pdfjs/`.
 *
 * The viewer resolves these URLs against `document.baseURI`, so they work in
 * dev, under a web context path, and inside the desktop `icode://app` scheme.
 */

const ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
const ASSET_FILES = ['LICENSE', 'build/pdf.worker.min.mjs']
const URL_PREFIX = 'vendor/pdfjs/'

const CONTENT_TYPES = {
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.icc': 'application/vnd.iccprofile',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
}

/** @param {string} name */
function contentTypeFor(name) {
  return CONTENT_TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream'
}

/** @param {string | undefined} value */
function isAssetDir(value) {
  return value !== undefined && ASSET_DIRS.includes(value)
}

/** @param {string} value */
function isAssetFile(value) {
  return ASSET_FILES.includes(value)
}

/** @returns {import('vite').Plugin} */
export function createPdfjsAssetsPlugin() {
  /** @type {string} */
  let packageRoot = ''
  /** @type {string} */
  let basePrefix = ''

  /**
   * @param {string} root
   * @returns {string}
   */
  const resolvePackageRoot = (root) => {
    if (packageRoot === '') {
      const require = createRequire(path.join(root, 'package.json'))
      packageRoot = path.dirname(require.resolve('pdfjs-dist/package.json'))
    }
    return packageRoot
  }

  /**
   * @param {string} root
   * @param {string} relative
   * @returns {string | null}
   */
  const resolveAsset = (root, relative) => {
    if (relative === '' || relative.includes('\0') || relative.includes('\\')) return null
    const segments = relative.split('/')
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return null
    }
    const allowed = isAssetFile(relative) || (segments.length >= 2 && isAssetDir(segments[0]))
    if (!allowed) return null
    return path.join(resolvePackageRoot(root), ...segments)
  }

  return {
    name: 'icode-pdfjs-assets',

    /** @param {import('vite').ResolvedConfig} config */
    configResolved(config) {
      basePrefix = config.base.startsWith('/') ? config.base.replace(/\/$/, '') : ''
      resolvePackageRoot(config.root)
    },

    /** @param {import('vite').ViteDevServer} server */
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next()
          return
        }
        const rawURL = req.url ?? ''
        const query = rawURL.indexOf('?')
        const pathname = query >= 0 ? rawURL.slice(0, query) : rawURL
        const prefix = `${basePrefix}/${URL_PREFIX}`
        if (!pathname.startsWith(prefix)) {
          next()
          return
        }
        let relative
        try {
          relative = decodeURIComponent(pathname.slice(prefix.length))
        } catch {
          res.statusCode = 400
          res.end('Bad request')
          return
        }
        const filePath = resolveAsset(server.config.root, relative)
        if (filePath === null) {
          res.statusCode = 404
          res.end('Not found')
          return
        }
        let size
        try {
          const stat = statSync(filePath)
          if (!stat.isFile()) {
            res.statusCode = 404
            res.end('Not found')
            return
          }
          size = stat.size
        } catch {
          res.statusCode = 404
          res.end('Not found')
          return
        }
        res.setHeader('Content-Type', contentTypeFor(relative))
        res.setHeader('Content-Length', String(size))
        res.setHeader('Cache-Control', 'no-cache')
        if (req.method === 'HEAD') {
          res.statusCode = 200
          res.end()
          return
        }
        createReadStream(filePath)
          .on('error', () => {
            res.statusCode = 500
            res.end()
          })
          .pipe(res)
      })
    },

    /** @param {{ dir?: string }} options */
    writeBundle(options) {
      const outDir = options.dir
      if (outDir === undefined) {
        throw new Error('pdfjs assets: build.dir is required')
      }
      const root = resolvePackageRoot(process.cwd())
      const targetRoot = path.join(outDir, URL_PREFIX)
      for (const assetDir of ASSET_DIRS) {
        const source = path.join(root, assetDir)
        if (!existsSync(source)) {
          throw new Error(`pdfjs assets: missing ${assetDir} in ${root}`)
        }
        cpSync(source, path.join(targetRoot, assetDir), { recursive: true })
      }
      for (const assetFile of ASSET_FILES) {
        const source = path.join(root, assetFile)
        if (!existsSync(source)) {
          throw new Error(`pdfjs assets: missing ${assetFile} in ${root}`)
        }
        const target = path.join(targetRoot, assetFile)
        mkdirSync(path.dirname(target), { recursive: true })
        cpSync(source, target)
      }
    },
  }
}
