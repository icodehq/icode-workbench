import { readdirSync, readFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const sourceRoot = join(process.cwd(), 'src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path))
    } else if (['.ts', '.tsx'].includes(extname(entry.name))) {
      out.push(path)
    }
  }
  return out
}

function importsOf(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '')
}

describe('web architecture', () => {
  it('does not import Electron or renderer-only code', () => {
    for (const file of sourceFiles(sourceRoot)) {
      for (const specifier of importsOf(file)) {
        expect(specifier, file).not.toBe('electron')
        expect(specifier, file).not.toMatch(/^@renderer\//)
        expect(specifier, file).not.toMatch(/^@shared\//)
      }
    }
  })

  it('keeps lower layers below pages and app', () => {
    const lowerLayers = ['api/', 'components/', 'state/', 'types/']
    for (const file of sourceFiles(sourceRoot)) {
      const name = relative(sourceRoot, file).replaceAll('\\', '/')
      if (!lowerLayers.some((layer) => name.startsWith(layer)) || name.includes('.test.')) continue
      for (const specifier of importsOf(file)) {
        expect(specifier, file).not.toMatch(/(^|\/)pages\//)
        expect(specifier, file).not.toMatch(/(^|\/)app\//)
      }
    }
  })
})
