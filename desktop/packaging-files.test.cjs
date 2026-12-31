'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const desktopDir = __dirname;
const builder = require('./electron-builder.cjs');

const ENTRY_FILES = ['main.cjs', 'preload.cjs', 'preview-preload.cjs'];

function normalizeEntry(entry) {
  return entry.replaceAll('\\', '/').replace(/^\.\//, '');
}

function listedFiles() {
  return new Set(
    builder.files
      .filter((entry) => typeof entry === 'string' && !entry.startsWith('!'))
      .map(normalizeEntry),
  );
}

function localCjsReferences(source) {
  const references = new Set();
  const patterns = [
    /require\(\s*['"]\.\/([^'"]+\.cjs)['"]\s*\)/g,
    /path\.(?:join|resolve)\(\s*__dirname\s*,\s*['"]([^'"]+\.cjs)['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      references.add(normalizeEntry(match[1]));
    }
  }
  return references;
}

test('local module scanner finds relative requires and __dirname script paths', () => {
  const references = localCjsReferences(`
    const a = require('./a.cjs');
    const b = require("./b.cjs");
    const preload = path.join(__dirname, 'preload.cjs');
    const nested = path.resolve(__dirname, 'nested/c.cjs');
    const pkg = require('./package.json');
    const dep = require('electron');
  `);
  assert.deepEqual([...references].sort(), ['a.cjs', 'b.cjs', 'nested/c.cjs', 'preload.cjs']);
});

test('every local .cjs referenced by the desktop entry points is in electron-builder files', () => {
  const files = listedFiles();
  let totalReferences = 0;
  for (const entry of ENTRY_FILES) {
    const source = fs.readFileSync(path.join(desktopDir, entry), 'utf8');
    const references = localCjsReferences(source);
    totalReferences += references.size;
    for (const reference of references) {
      assert.ok(
        files.has(reference),
        `${entry} references ./${reference}, which is missing from electron-builder.cjs files`,
      );
      assert.ok(
        fs.existsSync(path.join(desktopDir, ...reference.split('/'))),
        `${entry} references ./${reference}, which does not exist on disk`,
      );
    }
  }
  assert.ok(totalReferences > 0, 'expected local .cjs references in the desktop entry points');
});

test('every local .cjs entry in electron-builder files exists on disk', () => {
  const cjsEntries = builder.files.filter(
    (entry) => typeof entry === 'string' && entry.endsWith('.cjs') && !entry.includes('*'),
  );
  assert.ok(cjsEntries.length > 0, 'expected local .cjs entries in electron-builder files');
  for (const entry of cjsEntries) {
    const normalized = normalizeEntry(entry);
    assert.ok(
      fs.existsSync(path.join(desktopDir, ...normalized.split('/'))),
      `electron-builder files lists ${entry}, which does not exist on disk`,
    );
  }
});
