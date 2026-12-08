'use strict';

const { contextBridge } = require('electron');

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
  }),
);
