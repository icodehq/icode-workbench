'use strict';

// Pinned guest preload for the isolated HTML preview webview. It exposes only
// the tiny message pipe that the injected preview bridge uses for Design Mode;
// the page gets no Node, no Electron, and no app bridge.
const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Set();

ipcRenderer.on('icode-preview-host-message', (_event, message) => {
  for (const listener of [...listeners]) {
    try {
      listener(message);
    } catch {
      // One bad listener must not break the host message pipe.
    }
  }
});

contextBridge.exposeInMainWorld(
  '__icodePreviewTransport',
  Object.freeze({
    send: (message) => {
      ipcRenderer.sendToHost('icode-preview-guest-message', message);
    },
    subscribe: (callback) => {
      if (typeof callback === 'function') listeners.add(callback);
    },
  }),
);
