import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * Copies the licenses of bundled Office renderer packages into
 * `dist/vendor/office/<package>/` so a packaged app ships every notice it is
 * required to redistribute. The renderers are dynamically imported and their
 * chunks already include transitive dependencies (JSZip, ECharts, zrender,
 * mtx-decompressor); their licenses are copied too.
 */

const URL_PREFIX = 'vendor/office/'

const LICENSE_NAME = /^(license|licence|copying|notice|copyright|third[-_ ]?party)/i

const PACKAGES = [
  { name: 'docx-preview', providers: [] },
  { name: 'fflate', providers: [] },
  { name: 'xlsx', providers: [] },
  { name: '@aiden0z/pptx-renderer', providers: [] },
  { name: 'jszip', providers: ['@aiden0z/pptx-renderer'] },
  { name: 'echarts', providers: ['@aiden0z/pptx-renderer'] },
  { name: 'zrender', providers: ['echarts'] },
  { name: 'mtx-decompressor', providers: ['@aiden0z/pptx-renderer'] },
  { name: 'tslib', providers: ['echarts'] },
]

/** @type {Map<string, string[]>} */
const PROVIDERS = new Map(PACKAGES.map((entry) => [entry.name, entry.providers]))

/**
 * @param {string} from directory to resolve the package from
 * @param {string} name package name
 * @returns {string | null}
 */
function packageRootFrom(from, name) {
  const require = createRequire(path.join(from, 'package.json'))
  try {
    return path.dirname(require.resolve(`${name}/package.json`))
  } catch {
    // Packages with an "exports" map can hide package.json; resolve the entry.
  }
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

/**
 * @param {string} root app root
 * @param {string} name package name
 * @param {string[]} trail providers already being resolved
 * @returns {string | null}
 */
function resolvePackageRoot(root, name, trail = []) {
  const direct = packageRootFrom(root, name)
  if (direct !== null) return direct
  for (const provider of PROVIDERS.get(name) ?? []) {
    if (trail.includes(provider)) continue
    const providerRoot = resolvePackageRoot(root, provider, [...trail, name])
    if (providerRoot === null) continue
    const resolved = packageRootFrom(providerRoot, name)
    if (resolved !== null) return resolved
  }
  return null
}

/**
 * @param {string} directory
 * @returns {string[]}
 */
function licenseFiles(directory) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && LICENSE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

/**
 * @param {string} source package directory
 * @param {string} target output directory
 * @returns {number} copied file count
 */
function copyLicenses(source, target) {
  mkdirSync(target, { recursive: true })
  let copied = 0
  for (const name of licenseFiles(source)) {
    copyFileSync(path.join(source, name), path.join(target, name))
    copied += 1
  }
  const licenses = path.join(source, 'licenses')
  try {
    if (statSync(licenses).isDirectory()) {
      mkdirSync(path.join(target, 'licenses'), { recursive: true })
      for (const name of readdirSync(licenses)) {
        const file = path.join(licenses, name)
        try {
          if (statSync(file).isFile()) copyFileSync(file, path.join(target, 'licenses', name))
        } catch {
          // Skip unreadable nested license entries.
        }
      }
    }
  } catch {
    // No licenses/ directory.
  }
  return copied
}

/** @returns {import('./office-assets.d.mts').OfficeAssetsPlugin} */
export function createOfficeAssetsPlugin() {
  /** @type {string} */
  let appRoot = ''

  return {
    name: 'icode-office-assets',

    /** @param {{ root: string }} config */
    configResolved(config) {
      appRoot = config.root
    },

    /** @param {{ dir?: string }} options */
    writeBundle(options) {
      const outDir = options.dir
      if (outDir === undefined) {
        throw new Error('office assets: build.dir is required')
      }
      const root = appRoot === '' ? process.cwd() : appRoot
      for (const entry of PACKAGES) {
        const resolved = resolvePackageRoot(root, entry.name)
        if (resolved === null) {
          throw new Error(`office assets: cannot resolve ${entry.name} from ${root}`)
        }
        if (!existsSync(resolved)) {
          throw new Error(`office assets: missing ${entry.name} in ${root}`)
        }
        const copied = copyLicenses(
          resolved,
          path.join(outDir, URL_PREFIX, ...entry.name.split('/')),
        )
        if (copied === 0) {
          throw new Error(`office assets: ${entry.name} has no license file in ${resolved}`)
        }
      }
    },
  }
}
