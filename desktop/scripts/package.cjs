'use strict'

/**
 * Build the desktop renderer, the Go runtime for the selected platform (plus
 * the WSL guest binaries for Windows), and run electron-builder. Signing is
 * driven by the standard electron-builder environment; installers emit the
 * latest*.yml channel files used by the release workflow.
 */

const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const desktop = path.resolve(__dirname, '..')
const root = path.resolve(desktop, '..')
const productVersion = require('../package.json').version
const versionLDFlags = ['-ldflags', `-X main.version=${productVersion}`]
const server = path.join(root, 'server')
const renderer = path.join(desktop, 'renderer')
const bridge = path.join(root, 'bridge')

function flag(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    console.error(`[package] ${name} requires a value`)
    process.exit(2)
  }
  return value
}

const hostPlatform = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
const hostArch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'ia32' : 'x64'
const platform = flag('--platform', hostPlatform)
const arch = flag('--arch', hostArch)
const installer = process.argv.includes('--installer')
const archive = process.argv.includes('--archive')

if (!['linux', 'win', 'mac'].includes(platform)) {
  console.error(`[package] unknown platform ${platform}; use linux, win or mac`)
  process.exit(2)
}
if (!['x64', 'arm64', 'ia32'].includes(arch)) {
  console.error(`[package] unknown arch ${arch}; use x64, arm64 or ia32`)
  process.exit(2)
}

const goos = platform === 'win' ? 'windows' : platform === 'mac' ? 'darwin' : 'linux'
const goarch = arch === 'arm64' ? 'arm64' : arch === 'ia32' ? '386' : 'amd64'
const extension = goos === 'windows' ? '.exe' : ''
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const hostTarget = platform === hostPlatform && arch === hostArch
const runtimeRelative = hostTarget ? path.join('runtime', 'bin') : path.join('runtime', `${goos}-${goarch}`, 'bin')
const runtime = path.join(desktop, runtimeRelative)

function quoteShellArg(value) {
  return /[\s"]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function run(command, args, cwd, env = process.env) {
  console.log(`[package] ${command} ${args.join(' ')}`)
  // Node cannot start a .cmd/.bat shim directly on Windows (spawn EINVAL);
  // pnpm is installed as pnpm.cmd there, so route it through cmd.exe.
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
  const result = spawnSync(command, shell ? args.map(quoteShellArg) : args, {
    cwd,
    env,
    stdio: 'inherit',
    shell,
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

fs.rmSync(runtime, { recursive: true, force: true })
fs.mkdirSync(runtime, { recursive: true })

run(pnpm, ['--ignore-workspace', 'build'], renderer)
run(pnpm, ['install', '--frozen-lockfile'], bridge)
run(pnpm, ['--ignore-workspace', 'build'], bridge)
fs.copyFileSync(path.join(bridge, 'dist', 'icode-bridge.mjs'), path.join(runtime, 'icode-bridge.mjs'))

// Independent Node runtime for the bridge and runtime helpers. Release builds
// must supply a Node binary for cross-target packaging; host builds reuse the
// Node running this script.
function resolveNodeBinary() {
  const key = `ICODE_NODE_BINARY_${goos.toUpperCase()}_${goarch.toUpperCase()}`
  const candidates = [process.env[key], process.env.ICODE_NODE_BINARY].filter(Boolean)
  if (hostTarget) candidates.push(process.execPath)
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  throw new Error(
    `[package] Node runtime for ${goos}/${goarch} is missing; set ${key} or ICODE_NODE_BINARY to a Node 24 executable`,
  )
}
const nodeBinary = resolveNodeBinary()
const nodeName = goos === 'windows' ? 'node.exe' : 'node'
fs.copyFileSync(nodeBinary, path.join(runtime, nodeName))
fs.chmodSync(path.join(runtime, nodeName), 0o755)

const goBuilds = [
  ['icode-api', 'api'],
  ['icodelet', 'host'],
  ['icode-sessiond', 'sessiond'],
  ['icode-runtime', 'runtime'],
  ['icodectl', 'cli'],
]
for (const [binary] of goBuilds) {
  run('go', ['build', '-p', '2', ...versionLDFlags, '-o', path.join(runtime, `${binary}${extension}`), `./cmd/${binary}`], server, {
    ...process.env,
    GOOS: goos,
    GOARCH: goarch,
  })
}

// Native signing runs before manifest hashing so the manifest verifies the
// exact signed bytes that will execute from the user runtime root.
function signMacRuntime() {
  if (goos !== 'darwin') return
  const identity = process.env.ICODE_MAC_SIGN_IDENTITY || process.env.CSC_NAME || ''
  if (!identity) {
    if (process.env.ICODE_RELEASE === '1') {
      throw new Error('[package] signing the runtime requires ICODE_MAC_SIGN_IDENTITY or CSC_NAME')
    }
    console.warn('[package] macOS runtime has no Developer ID; ad-hoc signing dev runtime (identifier dev.icode.runtime)')
  }
  const entitlements = path.join(root, 'resources', 'build', 'entitlements.mac.plist')
  for (const binary of ['icode-sessiond', 'icode-runtime', 'icode-api', 'icodelet', 'icodectl']) {
    const target = path.join(runtime, binary)
    const args = [
      '--force', '--sign', identity || '-',
      '--identifier', 'dev.icode.runtime',
      '--entitlements', entitlements,
    ]
    if (identity) args.push('--options', 'runtime', '--timestamp')
    args.push(target)
    run('codesign', args, desktop, process.env)
  }
}
function signWindowsRuntime() {
  if (goos !== 'windows') return
  const signtool = process.env.ICODE_WIN_SIGNTOOL || 'signtool.exe'
  const cert = process.env.ICODE_WIN_SIGN_CERT || ''
  const password = process.env.ICODE_WIN_SIGN_PASSWORD || ''
  if (!cert) {
    if (process.env.ICODE_RELEASE === '1') {
      throw new Error('[package] Authenticode signing requires ICODE_WIN_SIGN_CERT')
    }
    console.warn('[package] WARNING: Windows runtime Authenticode signing skipped (dev build); set ICODE_WIN_SIGN_CERT')
    return
  }
  for (const binary of ['icode-sessiond', 'icode-runtime', 'icode-api', 'icodelet', 'icodectl']) {
    const target = path.join(runtime, `${binary}.exe`)
    const args = ['sign', '/fd', 'SHA256', '/tr', process.env.ICODE_WIN_TIMESTAMP_URL || 'http://timestamp.digicert.com']
    if (/\.(pfx|p12)$/i.test(cert)) {
      args.push('/f', cert)
      if (password) args.push('/p', password)
    } else {
      args.push('/sha1', cert)
    }
    args.push(target)
    run(signtool, args, desktop, process.env)
  }
}
signMacRuntime()
signWindowsRuntime()

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function writeRuntimeManifest() {
  const components = {}
  const names = {
    'icode-api': `icode-api${extension}`,
    icodelet: `icodelet${extension}`,
    'icode-sessiond': `icode-sessiond${extension}`,
    'icode-runtime': `icode-runtime${extension}`,
    icodectl: `icodectl${extension}`,
    node: nodeName,
    'icode-bridge.mjs': 'icode-bridge.mjs',
  }
  for (const [component, file] of Object.entries(names)) {
    components[component] = { path: file, sha256: sha256File(path.join(runtime, file)) }
  }
  const manifest = {
    version: productVersion,
    apiVersion: productVersion,
    hostVersion: productVersion,
    daemonVersion: productVersion,
    apiProtocol: { min: 2, max: 3 },
    hostProtocol: { min: 2, max: 3 },
    daemonProtocol: { min: 1, max: 1 },
    components,
    createdAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(runtime, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
}
writeRuntimeManifest()

if (goos === 'windows') {
  const wslRuntime = path.join(runtime, 'wsl')
  fs.mkdirSync(wslRuntime, { recursive: true })
  fs.copyFileSync(path.join(bridge, 'dist', 'icode-bridge.mjs'), path.join(wslRuntime, 'icode-bridge.mjs'))
  for (const guestArch of ['amd64', 'arm64']) {
    for (const binary of ['icodelet', 'icode-sessiond']) {
      run(
        'go',
        ['build', '-p', '2', ...versionLDFlags, '-o', path.join(wslRuntime, `${binary}-linux-${guestArch}`), `./cmd/${binary}`],
        server,
        { ...process.env, GOOS: 'linux', GOARCH: guestArch },
      )
    }
  }
}

const builder = require.resolve('electron-builder/cli.js')
const target = installer
  ? platform === 'win'
    ? ['--win', 'nsis']
    : platform === 'linux'
      ? ['--linux', 'AppImage', 'deb', 'rpm']
      : ['--mac', 'dmg', 'zip']
  : archive
    ? platform === 'win' ? ['--win', 'zip'] : platform === 'linux' ? ['--linux', 'tar.gz'] : ['--mac', 'zip']
    : ['--' + platform, 'dir']
run(
  process.execPath,
  [builder, '--config', 'electron-builder.cjs', ...target, `--${arch}`, '--publish', 'never'],
  desktop,
  { ...process.env, ICODE_DESKTOP_RUNTIME_DIR: runtimeRelative },
)
console.log(`[package] built ${platform}/${arch} in ${path.join(desktop, 'release')}`)
