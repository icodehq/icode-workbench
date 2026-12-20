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

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

const FILE_LIST_MAX_BYTES = 256 * 1024;
const FILE_NAME_W_MAX_BYTES = 64 * 1024;
const MAX_COPIED_FILE_BYTES = 8 * 1024 * 1024;
const MAX_COPIED_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_COPIED_FILES = 16;

const MAX_IMPORT_PATHS = 256;
const MAX_IMPORT_PATH_BYTES = 256 * 1024;
const MAX_IMPORT_FILES = 1000;
const MAX_IMPORT_BYTES = 8 * 1024 ** 3;
const MAX_IMPORT_FILE_BYTES = 4 * 1024 ** 3;
const MAX_IMPORT_NODES = 5000;
const MAX_IMPORT_DEPTH = 64;
const MAX_CLIPBOARD_CHUNK_BYTES = 4 * 1024 * 1024;
const WINDOWS_CLIPBOARD_FILES_ENV = 'ICODE_CLIPBOARD_FILES';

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

/** Decode CF_HDROP (DROPFILES + double-null-terminated UTF-16 path list). */
function decodeWindowsHDrop(value) {
  const buffer = asBuffer(value);
  if (buffer.byteLength < 20 || buffer.byteLength > FILE_LIST_MAX_BYTES) return [];
  const fileOffset = buffer.readUInt32LE(0);
  const wide = buffer.readInt32LE(16);
  if (fileOffset < 20 || fileOffset >= buffer.byteLength || wide === 0) return [];
  const data = buffer.subarray(fileOffset);
  const paths = [];
  let start = 0;
  let index = 0;
  let terminated = false;
  while (index + 1 < data.byteLength) {
    if (data.readUInt16LE(index) === 0) {
      if (index === start) {
        terminated = true;
        break;
      }
      const filePath = data.subarray(start, index).toString('utf16le');
      if (filePath) {
        if (!isFullyQualifiedWindowsPath(filePath)) return [];
        paths.push(filePath);
        if (paths.length > MAX_IMPORT_PATHS) return [];
      }
      start = index + 2;
    }
    index += 2;
  }
  return terminated ? paths : [];
}

function readWindowsDropEffect(clipboard) {
  const buffer = readClipboardBuffer(clipboard, 'Preferred DropEffect');
  if (buffer.byteLength < 4) return 'copy';
  const effect = buffer.readUInt32LE(0);
  return effect === 2 || ((effect & 2) !== 0 && (effect & 1) === 0) ? 'cut' : 'copy';
}

function readWindowsFileList(clipboard) {
  const hdrop = decodeWindowsHDrop(readClipboardBuffer(clipboard, 'CF_HDROP'));
  if (hdrop.length > 0) return hdrop;
  const single = readWindowsCopiedFilePath(clipboard);
  return single ? [single] : [];
}

function hasWindowsFileListCue(clipboard) {
  if (readClipboardBuffer(clipboard, 'FileNameW').byteLength > 0) return true;
  if (readClipboardBuffer(clipboard, 'Shell IDList Array').byteLength > 0) return true;
  if (readClipboardBuffer(clipboard, 'Preferred DropEffect').byteLength > 0) return true;
  if (typeof clipboard?.availableFormats === 'function') {
    try {
      const formats = clipboard.availableFormats();
      return Array.isArray(formats) && formats.some((format) =>
        format === 'CF_HDROP' || format === 'FileNameW' || format === 'Shell IDList Array');
    } catch {
      return false;
    }
  }
  return false;
}

function parsePowerShellFileDropList(output) {
  if (typeof output !== 'string') return [];
  const trimmed = output.replace(/^\uFEFF/u, '').trim();
  if (trimmed === '') return [];
  try {
    const parsed = JSON.parse(trimmed);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items
      .filter((item) => typeof item === 'string' && isFullyQualifiedWindowsPath(item))
      .slice(0, MAX_IMPORT_PATHS);
  } catch {
    return [];
  }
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

function readLinuxFileList(clipboard) {
  const gnome = readBoundedText(clipboard, 'x-special/gnome-copied-files');
  if (gnome !== '') {
    const lines = gnome.split(/\r\n|\r|\n/);
    const verb = (lines[0] ?? '').trim().toLowerCase();
    if (verb === 'copy' || verb === 'cut') {
      const paths = filePathsFromUrls(
        lines.slice(1).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')),
      );
      if (paths.length > 0) return { operation: verb, paths };
    }
  }
  return { operation: 'copy', paths: readLinuxCopiedFilePaths(clipboard) };
}

/**
 * File list behind a native file-manager copy. Empty for text, images, or
 * unsupported clipboard contents.
 */
function readClipboardFileList(clipboard, platform = process.platform) {
  try {
    if (platform === 'darwin') {
      return { operation: 'copy', paths: readMacCopiedFilePaths(clipboard) };
    }
    if (platform === 'win32') {
      const paths = readWindowsFileList(clipboard);
      return {
        operation: paths.length > 0 ? readWindowsDropEffect(clipboard) : 'copy',
        paths,
      };
    }
    return readLinuxFileList(clipboard);
  } catch {
    return { operation: 'copy', paths: [] };
  }
}

/** Paths behind a native file-manager copy; empty for text or images. */
function readClipboardCopiedPaths(clipboard, platform = process.platform) {
  return readClipboardFileList(clipboard, platform).paths;
}

function fileListSignature(operation, paths) {
  if (!Array.isArray(paths) || paths.length === 0) return null;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([operation === 'cut' ? 'cut' : 'copy', paths]), 'utf8')
    .digest('hex');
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

function importLimitError(message) {
  const error = new Error(message);
  error.code = 'IMPORT_LIMIT';
  return error;
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) {
    const value = bytes / 1024 ** 3;
    return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`;
  }
  return `${bytes.toLocaleString()} bytes`;
}

function validateImportRootPaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw importLimitError('Nothing to import.');
  }
  if (paths.length > MAX_IMPORT_PATHS) {
    throw importLimitError('Too many items to import. Try copying a smaller selection.');
  }
  let totalBytes = 0;
  for (const sourcePath of paths) {
    if (typeof sourcePath !== 'string' || sourcePath === '' || !path.isAbsolute(sourcePath)) {
      throw importLimitError('A copied path is not an absolute path.');
    }
    totalBytes += Buffer.byteLength(sourcePath, 'utf8');
    if (totalBytes > MAX_IMPORT_PATH_BYTES) {
      throw importLimitError('The copied file paths are too long.');
    }
  }
}

/**
 * Build a bounded metadata tree for copied local paths. File bytes stay in
 * main; the snapshot only carries ids, names, kinds and sizes.
 */
async function collectClipboardImportEntries(paths) {
  validateImportRootPaths(paths);
  const entries = [];
  const files = new Map();
  const problems = [];
  let nodeCount = 0;
  let fileCount = 0;
  let totalBytes = 0;
  let sequence = 0;
  const nextId = () => {
    sequence += 1;
    return `entry-${sequence}`;
  };

  const visit = async (sourcePath, parentId, name, depth) => {
    nodeCount += 1;
    if (nodeCount > MAX_IMPORT_NODES) {
      throw importLimitError('Too many items to import. Try copying a smaller selection.');
    }
    let stats;
    try {
      stats = await fs.promises.lstat(sourcePath);
    } catch {
      problems.push(`${name}: could not be read.`);
      return;
    }
    if (stats.isSymbolicLink()) {
      problems.push(`${name}: symbolic links are not supported.`);
      return;
    }
    if (stats.isDirectory()) {
      if (depth > MAX_IMPORT_DEPTH) {
        throw importLimitError(`${name}: folder nesting is too deep.`);
      }
      const id = nextId();
      entries.push({ id, parentId, name, kind: 'directory', size: 0 });
      let children;
      try {
        children = await fs.promises.readdir(sourcePath);
      } catch {
        problems.push(`${name}: could not read folder.`);
        return;
      }
      children.sort((left, right) => left.localeCompare(right));
      for (const child of children) {
        await visit(path.join(sourcePath, child), id, child, depth + 1);
      }
      return;
    }
    if (!stats.isFile()) {
      problems.push(`${name}: unsupported item.`);
      return;
    }
    if (!Number.isSafeInteger(stats.size) || stats.size < 0 || stats.size > MAX_IMPORT_FILE_BYTES) {
      throw importLimitError(`${name} is larger than ${formatBytes(MAX_IMPORT_FILE_BYTES)}.`);
    }
    fileCount += 1;
    if (fileCount > MAX_IMPORT_FILES) {
      throw importLimitError(
        `Too many files to import. The limit is ${MAX_IMPORT_FILES.toLocaleString()} files.`,
      );
    }
    totalBytes += stats.size;
    if (totalBytes > MAX_IMPORT_BYTES) {
      throw importLimitError(`The selection is larger than ${formatBytes(MAX_IMPORT_BYTES)}.`);
    }
    const id = nextId();
    entries.push({ id, parentId, name, kind: 'file', size: stats.size });
    files.set(id, { path: sourcePath, size: stats.size });
  };

  for (const sourcePath of paths) {
    const resolved = path.resolve(sourcePath);
    const name = path.basename(resolved) || resolved;
    await visit(resolved, null, name, 0);
  }
  return { entries, files, problems };
}

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function encodeMacFilenamesPlist(paths) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><array>',
    ...paths.map((filePath) => `<string>${escapeXml(filePath)}</string>`),
    '</array></plist>',
  ].join('');
}

async function runClipboardHelper(runProcess, spec) {
  if (typeof runProcess !== 'function') return false;
  try {
    const result = await runProcess(spec);
    return result !== null && result !== undefined && result.code === 0 && result.timedOut !== true;
  } catch {
    return false;
  }
}

/** Publish local file references so Explorer/Finder can paste them. */
async function writeClipboardFiles(paths, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (!Array.isArray(paths) || paths.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (paths.length > MAX_IMPORT_PATHS) {
    return { ok: false, reason: 'too-many-paths' };
  }
  try {
    if (platform === 'darwin') {
      if (typeof deps.writeBuffer !== 'function') {
        return { ok: false, reason: 'clipboard-write-failed' };
      }
      if (paths.length === 1) {
        deps.writeBuffer(
          'public.file-url',
          Buffer.from(pathToFileURL(paths[0]).href, 'utf8'),
        );
      } else {
        deps.writeBuffer(
          'NSFilenamesPboardType',
          Buffer.from(encodeMacFilenamesPlist(paths), 'utf8'),
        );
      }
      return { ok: true };
    }
    if (platform === 'win32') {
      const env = {
        ...(deps.env ?? process.env),
        [WINDOWS_CLIPBOARD_FILES_ENV]: JSON.stringify(paths),
      };
      const ok = await runClipboardHelper(deps.runProcess, {
        program: deps.powershellPath || 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference = "Stop"; $paths = @($env:${WINDOWS_CLIPBOARD_FILES_ENV} | ConvertFrom-Json); Set-Clipboard -LiteralPath $paths`,
        ],
        env,
        timeoutMs: deps.timeoutMs ?? 15000,
      });
      return ok ? { ok: true } : { ok: false, reason: 'clipboard-command-failed' };
    }
    const urls = paths.map((filePath) => pathToFileURL(filePath).href);
    const kde = /kde/i.test(deps.desktop ?? '');
    const mime = kde ? 'text/uri-list' : 'x-special/gnome-copied-files';
    const payload = kde ? `${urls.join('\r\n')}\r\n` : `copy\n${urls.join('\n')}`;
    for (const [program, args] of [
      ['wl-copy', ['--type', mime]],
      ['xclip', ['-selection', 'clipboard', '-t', mime]],
    ]) {
      if (await runClipboardHelper(deps.runProcess, {
        program,
        args,
        input: payload,
        timeoutMs: deps.timeoutMs ?? 15000,
      })) {
        return { ok: true };
      }
    }
    return { ok: false, reason: 'unsupported-platform' };
  } catch {
    return { ok: false, reason: 'clipboard-write-failed' };
  }
}

module.exports = {
  MAX_CLIPBOARD_CHUNK_BYTES,
  MAX_COPIED_FILE_BYTES,
  MAX_COPIED_FILES,
  MAX_COPIED_TOTAL_BYTES,
  MAX_IMPORT_FILES,
  MAX_IMPORT_PATHS,
  collectClipboardImportEntries,
  decodeWindowsFileNameW,
  decodeWindowsHDrop,
  encodeMacFilenamesPlist,
  fileNameFromPath,
  fileListSignature,
  hasWindowsFileListCue,
  mimeForFileName,
  parsePowerShellFileDropList,
  readClipboardCopiedFiles,
  readClipboardCopiedPaths,
  readClipboardFileList,
  readWindowsCopiedFilePath,
  readWindowsDropEffect,
  writeClipboardFiles,
};
