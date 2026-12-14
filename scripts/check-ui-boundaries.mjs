#!/usr/bin/env node
/**
 * Keeps the UI layers honest:
 * - shared/ui primitives never import app/session/client code;
 * - app code never imports Radix directly (use our wrappers);
 * - the composer never hand-rolls controls or styles again.
 *
 * The two composer exceptions are deliberate patterns, not escape hatches:
 * ComposerPicker renders listbox <button role="option"> rows, and
 * ComposerFileInput owns the native file input.
 */
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const errors = []

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const files = []
  for (const entry of entries) {
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      files.push(...await walk(target))
    } else if (/\.(ts|tsx)$/u.test(entry.name)) {
      files.push(target)
    }
  }
  return files
}

const relative = (file) => path.relative(root, file).replaceAll(path.sep, '/')

// 1. Primitives stay free of business knowledge.
const businessImports = ['@shared/client', '@shared/session', '@shared/chat', '@shared/files', '@shared/workbench']
for (const file of await walk(path.join(root, 'shared/ui'))) {
  const text = await readFile(file, 'utf8')
  for (const specifier of businessImports) {
    if (text.includes(`from '${specifier}`) || text.includes(`from "${specifier}`)) {
      errors.push(`${relative(file)}: primitive imports ${specifier}`)
    }
  }
}

// 2. Only shared/ui may talk to Radix.
const radixImport = /from ['"]radix-ui(?:\/[^'"]*)?['"]/u
for (const dir of ['shared/session', 'shared/files', 'shared/markdown', 'shared/office', 'shared/pdf', 'shared/terminal', 'shared/media', 'shared/workbench', 'desktop/renderer/src', 'web/src']) {
  for (const file of await walk(path.join(root, dir))) {
    const text = await readFile(file, 'utf8')
    if (radixImport.test(text) && !relative(file).startsWith('shared/ui/')) {
      errors.push(`${relative(file)}: imports radix-ui directly`)
    }
  }
}

// 3. Shared workbench fields use Input/Textarea; the code-editor fallback is
// a content surface and is the one deliberate exception.
const fieldControl = /<(input|select|textarea)(?:\s|>)/u
for (const file of await walk(path.join(root, 'shared/workbench'))) {
  const name = relative(file)
  if (name === 'shared/workbench/files/CodeViewer.tsx') continue
  const text = await readFile(file, 'utf8')
  if (fieldControl.test(text)) errors.push(`${name}: raw form field in shared/workbench`)
}

// 4. The composer uses the primitives, not raw controls or CSS islands.
const composerExceptions = new Set([
  'shared/session/chat/composer/ComposerPicker.tsx',
  'shared/session/chat/composer/ComposerFileInput.tsx',
])
const rawControl = /<(button|input|select|textarea)(?:\s|>)/u
for (const file of await walk(path.join(root, 'shared/session/chat/composer'))) {
  const name = relative(file)
  if (composerExceptions.has(name)) continue
  const text = await readFile(file, 'utf8')
  if (rawControl.test(text)) errors.push(`${name}: raw form control in the composer`)
  if (/import ['"][^'"]+\.css['"]/u.test(text)) errors.push(`${name}: component CSS import in the composer`)
}

if (errors.length > 0) {
  console.error('UI boundary check failed:\n')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log('UI boundaries OK')
