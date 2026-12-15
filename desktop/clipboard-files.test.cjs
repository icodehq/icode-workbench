'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const {
  MAX_COPIED_FILE_BYTES,
  decodeWindowsFileNameW,
  fileNameFromPath,
  mimeForFileName,
  readClipboardCopiedFiles,
  readClipboardCopiedPaths,
  readWindowsCopiedFilePath,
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
