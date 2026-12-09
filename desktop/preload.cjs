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

/** Native capabilities the web workbench may use. Keep this surface tiny. */
contextBridge.exposeInMainWorld(
  'icodeShell',
  Object.freeze({
    platform: process.platform,
    versions: Object.freeze({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }),
    window: windowControls,
    appVersion: () => ipcRenderer.invoke('app:version'),
    runtime: Object.freeze({
      info: () => ipcRenderer.invoke('runtime:info'),
    }),
    dialog: Object.freeze({
      pickDirectory: (options) => ipcRenderer.invoke('dialog:pick-directory', options),
    }),
    clipboard: Object.freeze({
      readText: () => ipcRenderer.invoke('clipboard:read-text'),
      writeText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
    }),
  }),
);
