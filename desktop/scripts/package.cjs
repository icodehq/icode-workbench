'use strict'

/**
 * Build the desktop renderer, the Go runtime for the selected platform (plus
 * the WSL guest binaries for Windows), and run electron-builder. Signing is
 * driven by the standard electron-builder environment; installers emit the
 * latest*.yml channel files used by the release workflow.
 */

const { spawnSync } = require('node:child_process')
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
run('go', ['build', '-p', '2', ...versionLDFlags, '-o', path.join(runtime, `icode-api${extension}`), './cmd/icode-api'], server, {
  ...process.env,
  GOOS: goos,
  GOARCH: goarch,
})
run('go', ['build', '-p', '2', ...versionLDFlags, '-o', path.join(runtime, `icodelet${extension}`), './cmd/icodelet'], server, {
  ...process.env,
  GOOS: goos,
  GOARCH: goarch,
})
run('go', ['build', '-p', '2', ...versionLDFlags, '-o', path.join(runtime, `icodectl${extension}`), './cmd/icodectl'], server, {
  ...process.env,
  GOOS: goos,
  GOARCH: goarch,
})

if (goos === 'windows') {
  const wslRuntime = path.join(runtime, 'wsl')
  fs.mkdirSync(wslRuntime, { recursive: true })
  fs.copyFileSync(path.join(bridge, 'dist', 'icode-bridge.mjs'), path.join(wslRuntime, 'icode-bridge.mjs'))
  for (const guestArch of ['amd64', 'arm64']) {
    run(
      'go',
      ['build', '-p', '2', ...versionLDFlags, '-o', path.join(wslRuntime, `icodelet-linux-${guestArch}`), './cmd/icodelet'],
      server,
      { ...process.env, GOOS: 'linux', GOARCH: guestArch },
    )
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
