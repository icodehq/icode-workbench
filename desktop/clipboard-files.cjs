'use strict';

/**
 * Native clipboard copied-file discovery for the desktop shell.
 *
 * Explorer/Finder file copies do not reliably appear in a Chromium paste
 * event's clipboardData.files; they live in native formats (CF_HDROP /
 * FileNameW + Shell IDList Array on Windows, a filenames plist on macOS,
 * text/uri-list on Linux). This module reads those formats and returns
 * bounded file bytes for the renderer's composer. Keep it free of Electron
 * so its parsers can be tested with plain Node.
 */

const fs = require('node:fs');
const { fileURLToPath } = require('node:url');

const FILE_LIST_MAX_BYTES = 256 * 1024;
const FILE_NAME_W_MAX_BYTES = 64 * 1024;
const MAX_COPIED_FILE_BYTES = 8 * 1024 * 1024;
const MAX_COPIED_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_COPIED_FILES = 16;

const XML_ENTITIES = Object.freeze({
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
});

const MIME_BY_EXTENSION = new Map(Object.entries({
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}));

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.alloc(0);
}

function readClipboardBuffer(clipboard, format) {
  try {
    if (!clipboard || typeof clipboard.readBuffer !== 'function') return Buffer.alloc(0);
    return asBuffer(clipboard.readBuffer(format));
  } catch {
    return Buffer.alloc(0);
  }
}

function readBoundedText(clipboard, format) {
  const buffer = readClipboardBuffer(clipboard, format);
  return buffer.byteLength <= FILE_LIST_MAX_BYTES ? buffer.toString('utf8') : '';
}

function decodeXmlText(value) {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|apos|gt|lt|quot));/g,
    (_entity, decimal, hex, name) => {
      if (decimal !== undefined) {
        try {
          return String.fromCodePoint(Number(decimal));
        } catch {
          return _entity;
        }
      }
      if (hex !== undefined) {
        try {
          return String.fromCodePoint(Number.parseInt(hex, 16));
        } catch {
          return _entity;
        }
      }
      return XML_ENTITIES[name] ?? _entity;
    },
  );
}

function isOrdinaryUncShare(share) {
  return typeof share === 'string' && share.toLowerCase() !== 'pipe';
}

function isFullyQualifiedWindowsPath(filePath) {
  if (/^[A-Za-z]:[\\/]/.test(filePath)) return true;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(filePath)) return true;
  const extendedUnc = /^\\\\\?\\UNC\\[^\\/]+\\([^\\/]+)(?:\\|$)/i.exec(filePath);
  if (extendedUnc) return isOrdinaryUncShare(extendedUnc[1]);
  const unc = /^[/\\]{2}(?![?.][/\\])[^/\\]+[/\\]([^/\\]+)(?:[/\\]|$)/.exec(filePath);
  return isOrdinaryUncShare(unc?.[1]);
}

function decodeWindowsFileNameW(value) {
  const buffer = asBuffer(value);
  if (
    buffer.byteLength < 2
    || buffer.byteLength > FILE_NAME_W_MAX_BYTES
    || buffer.byteLength % 2 !== 0
    || buffer.readUInt16LE(buffer.byteLength - 2) !== 0
  ) {
    return null;
  }
  let end = buffer.byteLength - 2;
  while (end >= 2 && buffer.readUInt16LE(end - 2) === 0) end -= 2;
  const filePath = buffer.subarray(0, end).toString('utf16le');
  if (!filePath || filePath.includes('\0') || !isFullyQualifiedWindowsPath(filePath)) {
    return null;
  }
  return filePath;
}

function hasAtMostOneShellItem(value) {
  const buffer = asBuffer(value);
  if (buffer.byteLength === 0) return true;
  // Explorer FileNameW lists only the first path; require a single-item CIDA.
  return buffer.byteLength >= 12 && buffer.readUInt32LE(0) === 1;
}

function readWindowsCopiedFilePath(clipboard) {
  const fileNameW = readClipboardBuffer(clipboard, 'FileNameW');
  if (fileNameW.byteLength === 0) return null;
  const shellIdListArray = readClipboardBuffer(clipboard, 'Shell IDList Array');
  if (!hasAtMostOneShellItem(shellIdListArray)) return null;
  return decodeWindowsFileNameW(fileNameW);
}

/** macOS/Linux file URLs; any other entry means this is not a file copy. */
function filePathsFromUrls(urls) {
  const paths = [];
  for (const url of urls) {
    // Finder can hand out file-reference URLs (/.file/id=...), which name no file.
    if (!url.startsWith('file://') || url.startsWith('file:///.file/id=')) return [];
    try {
      paths.push(fileURLToPath(url, { windows: false }));
    } catch {
      return [];
    }
  }
  return paths;
}

function readMacCopiedFilePaths(clipboard) {
  // Finder's legacy filenames plist lists every copied file; public.file-url holds only the first.
  const plist = readBoundedText(clipboard, 'NSFilenamesPboardType');
  const listed = Array.from(plist.matchAll(/<string>([^<]*)<\/string>/g), (match) =>
    decodeXmlText(match[1]));
  const valid = listed.filter((filePath) => filePath.length > 0 && !filePath.includes('\0'));
  if (valid.length > 0) return valid;
  const url = readBoundedText(clipboard, 'public.file-url').trim();
  return url ? filePathsFromUrls([url]) : [];
}

function readLinuxCopiedFilePaths(clipboard) {
  const urls = readBoundedText(clipboard, 'text/uri-list')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  return filePathsFromUrls(urls);
}

/** Paths behind a native file-manager copy; empty for text, images, or multi-item Explorer copies. */
function readClipboardCopiedPaths(clipboard, platform = process.platform) {
  try {
    if (platform === 'darwin') return readMacCopiedFilePaths(clipboard);
    if (platform === 'win32') {
      const filePath = readWindowsCopiedFilePath(clipboard);
      return filePath ? [filePath] : [];
    }
    return readLinuxCopiedFilePaths(clipboard);
  } catch {
    return [];
  }
}

function fileNameFromPath(filePath) {
  const trimmed = filePath.replace(/[\\/]+$/u, '');
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

function mimeForFileName(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'application/octet-stream';
  return MIME_BY_EXTENSION.get(name.slice(dot).toLowerCase()) ?? 'application/octet-stream';
}

async function readBoundedClipboardFile(filePath, remainingBytes) {
  let handle = null;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const stats = await handle.stat();
    if (!stats.isFile() || !Number.isSafeInteger(stats.size) || stats.size < 0) {
      return { error: 'unreadable', size: 0 };
    }
    if (stats.size > MAX_COPIED_FILE_BYTES || stats.size > remainingBytes) {
      return { error: 'too-large', size: stats.size };
    }
    const data = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < data.length) {
      const result = await handle.read(data, offset, data.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset !== data.length) {
      return { error: 'unreadable', size: stats.size };
    }
    return { data, size: data.length };
  } catch {
    return { error: 'unreadable', size: 0 };
  } finally {
    if (handle !== null) await handle.close().catch(() => {});
  }
}

/**
 * Read copied files from the native clipboard for the composer.
 * Returns `{ name, mime, size, dataBase64 }` entries and per-file failures as
 * `{ name, mime, size, error: 'too-large' | 'unreadable' }`.
 */
async function readClipboardCopiedFiles(clipboard, platform = process.platform) {
  const paths = readClipboardCopiedPaths(clipboard, platform);
  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const filePath of paths) {
    if (files.length >= MAX_COPIED_FILES) break;
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    const name = fileNameFromPath(filePath);
    if (!name) continue;
    const mime = mimeForFileName(name);
    const remainingBytes = MAX_COPIED_TOTAL_BYTES - totalBytes;
    const result = await readBoundedClipboardFile(filePath, remainingBytes);
    if ('data' in result) {
      totalBytes += result.data.length;
      files.push({
        name,
        mime,
        size: result.data.length,
        dataBase64: result.data.toString('base64'),
      });
    } else {
      files.push({ name, mime, size: result.size, error: result.error });
    }
  }
  return files;
}

module.exports = {
  MAX_COPIED_FILE_BYTES,
  MAX_COPIED_FILES,
  MAX_COPIED_TOTAL_BYTES,
  decodeWindowsFileNameW,
  fileNameFromPath,
  mimeForFileName,
  readClipboardCopiedFiles,
  readClipboardCopiedPaths,
  readWindowsCopiedFilePath,
};
