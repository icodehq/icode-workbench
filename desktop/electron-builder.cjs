'use strict'

const path = require('node:path')

const desktop = __dirname
const root = path.resolve(desktop, '..')
const updateFeed = process.env.ICODE_UPDATE_FEED || ''

/**
 * Packaging for the thin desktop shell. The Go runtime ships as extra
 * resources so `icodelet`/`icode-api` are real executables outside the asar.
 * Renderer output is read from the asar through Electron's patched fs.
 */
module.exports = {
  // The legacy app's identity. Keeping the same appId, product name and
  // executable turns this build into an update of the installed iCode rather
  // than a side-by-side app.
  appId: 'dev.icode.app',
  productName: 'iCode',
  electronVersion: '43.7.8',
  npmRebuild: false,
  asar: true,
  // Match the installed app's update channel. A release build must embed this
  // feed so electron-updater finds the same GitHub releases as 0.46 did.
  publish: updateFeed
    ? [{ provider: 'generic', url: updateFeed }]
    : [{ provider: 'github', owner: 'icodehq', repo: 'icode-workbench', releaseType: 'release' }],
  directories: {
    output: path.join(desktop, 'release'),
    buildResources: path.join(root, 'resources', 'build'),
  },
  files: [
    'main.cjs',
    'preload.cjs',
    'preview-preload.cjs',
    'preview-origin.cjs',
    'clipboard-files.cjs',
    'wsl-manager.cjs',
    'package.json',
    'renderer/dist/**/*',
    '!runtime/**/*',
    '!renderer/src/**/*',
    '!renderer/node_modules/**/*',
    '!renderer/index.html',
    '!renderer/package.json',
    '!renderer/pnpm-lock.yaml',
    '!renderer/tsconfig.json',
    '!renderer/vite.config.ts',
  ],
  extraResources: [
    {
      from: process.env.ICODE_DESKTOP_RUNTIME_DIR || 'runtime/bin',
      to: 'runtime/bin',
    },
    {
      from: path.join(root, 'LICENSE'),
      to: 'LICENSE',
    },
    {
      from: path.join(root, 'NOTICE'),
      to: 'NOTICE',
    },
  ],
  linux: {
    target: ['AppImage', 'deb', 'rpm'],
    executableName: 'icode',
    category: 'Development',
    syncDesktopName: true,
    icon: path.join(root, 'resources', 'build', 'icons'),
    maintainer: 'iCode contributors <icode-maintainers@users.noreply.github.com>',
    synopsis: 'Agent development environment',
    description: 'iCode is an agent development environment for local coding agent TUIs.',
    artifactName: '${productName}-${version}-linux-${arch}.${ext}',
  },
  win: {
    target: ['nsis'],
    executableName: 'icode',
    icon: path.join(root, 'resources', 'build', 'icon.ico'),
  },
  nsis: {
    // Match the installed app's per-user, assisted installer so the update
    // replaces iCode in place and keeps shortcuts. The shared include removes
    // directories orphaned by a canceled or relocated earlier install.
    include: 'installer.nsh',
    perMachine: false,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'iCode',
    runAfterFinish: true,
    artifactName: '${productName}-${version}-setup-${arch}.${ext}',
  },
  mac: {
    target: ['dmg', 'zip'],
    category: 'public.app-category.developer-tools',
    icon: path.join(root, 'resources', 'build', 'icon.icns'),
    hardenedRuntime: true,
    entitlements: path.join(root, 'resources', 'build', 'entitlements.mac.plist'),
    entitlementsInherit: path.join(root, 'resources', 'build', 'entitlements.mac.inherit.plist'),
    gatekeeperAssess: false,
    minimumSystemVersion: '12.0',
    notarize: true,
    binaries: [
      'Contents/Resources/runtime/bin/icode-api',
      'Contents/Resources/runtime/bin/icodelet',
      'Contents/Resources/runtime/bin/icodectl',
    ],
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
  },
}
