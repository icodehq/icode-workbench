'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The profile is shared with the legacy app, whose preferences.json holds the
// chosen locale. Seed the new renderer's per-origin preference once, before the
// page's i18n module reads it. A failure here is harmless: the renderer falls
// back to the system language.
try {
  if (window.localStorage.getItem('icode.desktop.locale') === null) {
    const locale = ipcRenderer.sendSync('app:legacy-locale');
    if (typeof locale === 'string' && locale.length > 0) {
      window.localStorage.setItem('icode.desktop.locale', locale);
    }
  }
} catch {
  // localStorage can be unavailable during early startup; skip the seed.
}

let previewConfig = { enabled: false, partition: '' };
try {
  const value = ipcRenderer.sendSync('html-preview:config');
  if (value && typeof value === 'object') {
    previewConfig = {
      enabled: value.enabled === true,
      partition: typeof value.partition === 'string' ? value.partition : '',
    };
  }
} catch {
  // Older shells do not expose webviews; the renderer keeps using iframes.
}

function cleanIpcError(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

async function invokeIpc(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(cleanIpcError(error));
  }
}

const windowControls = Object.freeze({
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  close: () => ipcRenderer.send('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onMaximizedChange: (callback) => {
    const listener = (_event, value) => callback(Boolean(value));
    ipcRenderer.on('window:maximized', listener);
    return () => ipcRenderer.removeListener('window:maximized', listener);
  },
});

/** Native capabilities the renderer may use. Keep this surface tiny. */
contextBridge.exposeInMainWorld(
  'icodeShell',
  Object.freeze({
    platform: process.platform,
    openExternalUrl: (url) => ipcRenderer.invoke('shell:open-external-url', url),
    versions: Object.freeze({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }),
    window: windowControls,
    appVersion: () => ipcRenderer.invoke('app:version'),
    voice: Object.freeze({
      status: () => invokeIpc('voice:status'),
      download: () => invokeIpc('voice:download'),
      cancelDownload: () => invokeIpc('voice:cancel-download'),
      remove: () => invokeIpc('voice:remove'),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('voice:state', listener);
        return () => ipcRenderer.removeListener('voice:state', listener);
      },
    }),
    updates: Object.freeze({
      state: () => ipcRenderer.invoke('updates:state'),
      check: () => ipcRenderer.invoke('updates:check'),
      download: () => ipcRenderer.invoke('updates:download'),
      install: () => ipcRenderer.invoke('updates:install'),
      setAutoCheck: (enabled) => ipcRenderer.invoke('updates:set-auto-check', Boolean(enabled)),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('updates:state', listener);
        return () => ipcRenderer.removeListener('updates:state', listener);
      },
    }),
    runtime: Object.freeze({
      info: () => ipcRenderer.invoke('runtime:info'),
      status: () => ipcRenderer.invoke('runtime:status'),
      loginStart: (enabled) => ipcRenderer.invoke('runtime:login-start', Boolean(enabled)),
      handoverHost: () => ipcRenderer.invoke('runtime:handover-host'),
      stopAll: () => ipcRenderer.invoke('runtime:stop-all'),
      stopAndQuit: () => ipcRenderer.invoke('runtime:stop-and-quit'),
    }),
    wsl: Object.freeze({
      snapshot: () => invokeIpc('wsl:snapshot'),
      refresh: () => invokeIpc('wsl:refresh'),
      add: (distro) => invokeIpc('wsl:add', distro),
      remove: (distro) => invokeIpc('wsl:remove', distro),
      retry: (distro) => invokeIpc('wsl:retry', distro),
      removeByHostId: (hostId) => invokeIpc('wsl:remove-by-host-id', hostId),
      onChanged: (callback) => {
        const listener = (_event, snapshot) => callback(snapshot);
        ipcRenderer.on('wsl:changed', listener);
        return () => ipcRenderer.removeListener('wsl:changed', listener);
      },
    }),
    dialog: Object.freeze({
      pickDirectory: (options) => ipcRenderer.invoke('dialog:pick-directory', options),
    }),
    clipboard: Object.freeze({
      readText: () => ipcRenderer.invoke('clipboard:read-text'),
      writeText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
      readCopiedFiles: () => ipcRenderer.invoke('clipboard:read-copied-files'),
      readFileListSignature: () => ipcRenderer.invoke('clipboard:read-file-list-signature'),
      readFileImportSnapshot: () => ipcRenderer.invoke('clipboard:read-file-import-snapshot'),
      readFileImportChunk: (request) => ipcRenderer.invoke('clipboard:read-file-import-chunk', request),
      releaseFileImport: (sessionId) => ipcRenderer.invoke('clipboard:release-file-import', sessionId),
      writeFiles: (request) => ipcRenderer.invoke('clipboard:write-files', request),
    }),
    files: Object.freeze({
      openExternal: (request) => ipcRenderer.invoke('files:open-external', request),
      saveCopy: (request) => ipcRenderer.invoke('files:save-copy', request),
      openPath: (absolutePath) => ipcRenderer.invoke('files:open-path', absolutePath),
      revealInOs: (absolutePath) => ipcRenderer.invoke('files:reveal-in-os', absolutePath),
    }),
    preview: Object.freeze({
      enabled: previewConfig.enabled === true,
      partition: typeof previewConfig.partition === 'string' ? previewConfig.partition : '',
      bind: (originKey, grantUrl) => ipcRenderer.invoke('html-preview:bind-origin', originKey, grantUrl),
      unbind: (originKey, bindingId) =>
        ipcRenderer.send('html-preview:unbind-origin', originKey, bindingId),
    }),
  }),
);
