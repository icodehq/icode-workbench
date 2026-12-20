'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const {
  MAX_COPIED_FILE_BYTES,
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
  writeClipboardFiles,
} = require('./clipboard-files.cjs');

function fakeClipboard(formats) {
  return {
    readBuffer(format) {
      return formats[format] ?? Buffer.alloc(0);
    },
  };
}

function utf16Path(filePath) {
  return Buffer.from(`${filePath}\0`, 'utf16le');
}

function singleShellItem() {
  const value = Buffer.alloc(12);
  value.writeUInt32LE(1, 0);
  return value;
}

function multipleShellItems() {
  const value = Buffer.alloc(12);
  value.writeUInt32LE(2, 0);
  return value;
}

test('reads a single Explorer-copied Windows file from FileNameW', () => {
  const filePath = 'C:\\Users\\olive\\Documents\\报表.xlsx';
  const clipboard = fakeClipboard({
    FileNameW: utf16Path(filePath),
    'Shell IDList Array': singleShellItem(),
  });
  assert.deepEqual(readClipboardCopiedPaths(clipboard, 'win32'), [filePath]);
  assert.equal(
    readWindowsCopiedFilePath(clipboard),
    filePath,
  );
  assert.equal(fileNameFromPath(filePath), '报表.xlsx');
  assert.equal(
    mimeForFileName('报表.xlsx'),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
});

test('rejects multi-item Explorer copies and unsafe Windows paths', () => {
  const filePath = 'C:\\temp\\a.txt';
  assert.deepEqual(
    readClipboardCopiedPaths(fakeClipboard({
      FileNameW: utf16Path(filePath),
      'Shell IDList Array': multipleShellItems(),
    }), 'win32'),
    [],
  );
  assert.equal(decodeWindowsFileNameW(utf16Path('relative\\a.txt')), null);
  assert.equal(decodeWindowsFileNameW(utf16Path('\\\\?\\pipe\\evil')), null);
  assert.equal(decodeWindowsFileNameW(Buffer.from('C:\\a.txt', 'utf16le')), null);
  assert.equal(decodeWindowsFileNameW(Buffer.alloc(0)), null);
  assert.equal(
    decodeWindowsFileNameW(utf16Path('\\\\?\\UNC\\server\\share\\a.txt')),
    '\\\\?\\UNC\\server\\share\\a.txt',
  );
});

test('reads macOS Finder filenames plist and file URLs', () => {
  const plist = fakeClipboard({
    NSFilenamesPboardType: Buffer.from(
      '<plist><array><string>/Users/olive/a &amp; b.txt</string></array></plist>',
    ),
  });
  assert.deepEqual(readClipboardCopiedPaths(plist, 'darwin'), ['/Users/olive/a & b.txt']);

  const url = fakeClipboard({ 'public.file-url': Buffer.from('file:///Users/olive/a%20b.png') });
  assert.deepEqual(readClipboardCopiedPaths(url, 'darwin'), ['/Users/olive/a b.png']);

  const reference = fakeClipboard({
    'public.file-url': Buffer.from('file:///.file/id=123456.789'),
  });
  assert.deepEqual(readClipboardCopiedPaths(reference, 'darwin'), []);
});

test('reads Linux text/uri-list and rejects non-file URLs', () => {
  const clipboard = fakeClipboard({
    'text/uri-list': Buffer.from(
      '# comment\r\nfile:///tmp/notes.txt\r\nfile:///tmp/a%20b.png\r\n',
    ),
  });
  assert.deepEqual(
    readClipboardCopiedPaths(clipboard, 'linux'),
    ['/tmp/notes.txt', '/tmp/a b.png'],
  );
  assert.deepEqual(
    readClipboardCopiedPaths(fakeClipboard({
      'text/uri-list': Buffer.from('https://example.com/file.txt\r\nfile:///tmp/a.txt\r\n'),
    }), 'linux'),
    [],
  );
});

function windowsHDrop(paths) {
  const list = Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le');
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0);
  header.writeInt32LE(1, 16);
  return Buffer.concat([header, list]);
}

test('reads multi-file Explorer copies from CF_HDROP and Preferred DropEffect', () => {
  const paths = ['C:\\temp\\a.txt', 'C:\\temp\\b\\c.png'];
  const effect = Buffer.alloc(4);
  effect.writeUInt32LE(2, 0);
  assert.deepEqual(
    readClipboardFileList(fakeClipboard({ 'CF_HDROP': windowsHDrop(paths) }), 'win32'),
    { operation: 'copy', paths },
  );
  assert.deepEqual(
    readClipboardFileList(fakeClipboard({
      'CF_HDROP': windowsHDrop(paths),
      'Preferred DropEffect': effect,
    }), 'win32'),
    { operation: 'cut', paths },
  );
  assert.deepEqual(decodeWindowsHDrop(windowsHDrop(['relative\\a.txt'])), []);
  assert.deepEqual(decodeWindowsHDrop(Buffer.alloc(4)), []);
});

test('parses PowerShell file-drop-list output and detects Explorer file copies', () => {
  assert.deepEqual(
    parsePowerShellFileDropList('"C:\\\\temp\\\\a.txt"'),
    ['C:\\temp\\a.txt'],
  );
  assert.deepEqual(
    parsePowerShellFileDropList('["C:\\\\temp\\\\a.txt","\\\\\\\\server\\\\share\\\\b.txt"]'),
    ['C:\\temp\\a.txt', '\\\\server\\share\\b.txt'],
  );
  assert.deepEqual(parsePowerShellFileDropList('not json'), []);
  assert.equal(hasWindowsFileListCue(fakeClipboard({ FileNameW: utf16Path('C:\\a.txt') })), true);
  assert.equal(hasWindowsFileListCue(fakeClipboard({})), false);
});

test('reads GNOME copied-files verb and multiple file URLs', () => {
  const clipboard = fakeClipboard({
    'x-special/gnome-copied-files': Buffer.from(
      'cut\nfile:///tmp/a.txt\nfile:///tmp/b%20c.txt',
    ),
  });
  assert.deepEqual(readClipboardFileList(clipboard, 'linux'), {
    operation: 'cut',
    paths: ['/tmp/a.txt', '/tmp/b c.txt'],
  });
});

test('collects clipboard import metadata without exposing file bytes', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icode-clipboard-import-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const docs = path.join(dir, 'docs');
  const missing = path.join(dir, 'missing');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(docs, 'b.txt'), 'hey');

  const collected = await collectClipboardImportEntries([docs, missing]);
  assert.equal(collected.entries.length, 3);
  const root = collected.entries[0];
  assert.equal(root.kind, 'directory');
  assert.equal(root.name, 'docs');
  assert.equal(root.parentId, null);
  const files = collected.entries.slice(1);
  assert.deepEqual(files.map((entry) => entry.name), ['a.txt', 'b.txt']);
  assert.ok(files.every((entry) => entry.parentId === root.id));
  assert.ok(files.every((entry) => entry.kind === 'file'));
  assert.ok(files.every((entry) => collected.files.has(entry.id)));
  assert.equal(collected.files.get(files[0].id).path, path.join(docs, 'a.txt'));
  assert.equal(collected.problems.length, 1);
  assert.match(collected.problems[0], /missing: could not be read/);

  await assert.rejects(
    () => collectClipboardImportEntries(['relative/path']),
    /not an absolute path/,
  );
});

test('signatures distinguish paths and operations', () => {
  const first = fileListSignature('copy', ['/tmp/a.txt', '/tmp/b.txt']);
  assert.equal(first, fileListSignature('copy', ['/tmp/a.txt', '/tmp/b.txt']));
  assert.notEqual(first, fileListSignature('cut', ['/tmp/a.txt', '/tmp/b.txt']));
  assert.notEqual(first, fileListSignature('copy', ['/tmp/a.txt']));
  assert.equal(fileListSignature('copy', []), null);
});

test('writes platform-native file clipboard formats', async () => {
  const calls = [];
  const mac = [];
  assert.deepEqual(
    await writeClipboardFiles(['/Users/olive/a b.txt'], {
      platform: 'darwin',
      writeBuffer: (format, buffer) => mac.push([format, buffer.toString('utf8')]),
    }),
    { ok: true },
  );
  assert.equal(mac[0][0], 'public.file-url');
  assert.equal(mac[0][1], 'file:///Users/olive/a%20b.txt');

  const multiMac = [];
  await writeClipboardFiles(['/tmp/a.txt', '/tmp/b.txt'], {
    platform: 'darwin',
    writeBuffer: (format, buffer) => multiMac.push([format, buffer.toString('utf8')]),
  });
  assert.equal(multiMac[0][0], 'NSFilenamesPboardType');
  assert.match(multiMac[0][1], /<string>\/tmp\/a\.txt<\/string>/);
  assert.match(encodeMacFilenamesPlist(['/tmp/a&b.txt']), /a&amp;b\.txt/);

  const windowsPaths = ['C:\\temp\\a.txt', 'C:\\temp\\b.txt'];
  const windows = await writeClipboardFiles(windowsPaths, {
    platform: 'win32',
    powershellPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    env: {},
    runProcess: async (spec) => {
      calls.push(spec);
      return { code: 0, timedOut: false };
    },
  });
  assert.deepEqual(windows, { ok: true });
  assert.equal(calls[0].program, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(JSON.parse(calls[0].env.ICODE_CLIPBOARD_FILES), windowsPaths);
  assert.match(calls[0].args.join(' '), /Set-Clipboard -LiteralPath/);

  const linuxCalls = [];
  const kde = await writeClipboardFiles(['/tmp/a.txt', '/tmp/b.txt'], {
    platform: 'linux',
    desktop: 'KDE',
    runProcess: async (spec) => {
      linuxCalls.push(spec);
      return { code: 0, timedOut: false };
    },
  });
  assert.deepEqual(kde, { ok: true });
  assert.equal(linuxCalls[0].program, 'wl-copy');
  assert.deepEqual(linuxCalls[0].args, ['--type', 'text/uri-list']);
  assert.equal(linuxCalls[0].input, 'file:///tmp/a.txt\r\nfile:///tmp/b.txt\r\n');

  const gnomeCalls = [];
  const gnome = await writeClipboardFiles(['/tmp/a.txt'], {
    platform: 'linux',
    desktop: 'GNOME',
    runProcess: async (spec) => {
      gnomeCalls.push(spec);
      return { code: gnomeCalls.length === 1 ? 1 : 0, timedOut: false };
    },
  });
  assert.deepEqual(gnome, { ok: true });
  assert.equal(gnomeCalls[0].program, 'wl-copy');
  assert.equal(gnomeCalls[1].program, 'xclip');
  assert.deepEqual(gnomeCalls[0].args, ['--type', 'x-special/gnome-copied-files']);
  assert.equal(gnomeCalls[0].input, 'copy\nfile:///tmp/a.txt');

  assert.deepEqual(
    await writeClipboardFiles([], { platform: 'linux' }),
    { ok: false, reason: 'empty' },
  );
});

test('reads copied file bytes with MIME, size and inline failures', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icode-clipboard-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const notesPath = path.join(dir, 'notes.txt');
  const imagePath = path.join(dir, 'shot.png');
  const missingPath = path.join(dir, 'missing.txt');
  const largePath = path.join(dir, 'large.bin');
  fs.writeFileSync(notesPath, 'hello');
  fs.writeFileSync(imagePath, Buffer.from([1, 2, 3]));
  const largeHandle = fs.openSync(largePath, 'w');
  fs.ftruncateSync(largeHandle, MAX_COPIED_FILE_BYTES + 1);
  fs.closeSync(largeHandle);

  const clipboard = fakeClipboard({
    'text/uri-list': Buffer.from([
      pathToFileURL(notesPath).href,
      pathToFileURL(imagePath).href,
      pathToFileURL(missingPath).href,
      pathToFileURL(largePath).href,
    ].join('\r\n')),
  });
  const files = await readClipboardCopiedFiles(clipboard, 'linux');
  assert.equal(files.length, 4);

  assert.equal(files[0].name, 'notes.txt');
  assert.equal(files[0].mime, 'text/plain');
  assert.equal(files[0].size, 5);
  assert.equal(Buffer.from(files[0].dataBase64, 'base64').toString(), 'hello');

  assert.equal(files[1].name, 'shot.png');
  assert.equal(files[1].mime, 'image/png');
  assert.deepEqual([...Buffer.from(files[1].dataBase64, 'base64')], [1, 2, 3]);

  assert.equal(files[2].name, 'missing.txt');
  assert.equal(files[2].error, 'unreadable');
  assert.equal(files[2].dataBase64, undefined);

  assert.equal(files[3].name, 'large.bin');
  assert.equal(files[3].error, 'too-large');
  assert.equal(files[3].size, MAX_COPIED_FILE_BYTES + 1);
});
