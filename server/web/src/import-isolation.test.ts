import { readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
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

describe('web isolation', () => {
  it('does not import Electron or renderer-only code', () => {
    for (const file of sourceFiles(sourceRoot)) {
      const text = readFileSync(file, 'utf8')
      const imports = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '')
      for (const specifier of imports) {
        expect(specifier, file).not.toBe('electron')
        expect(specifier, file).not.toMatch(/^@renderer\//)
        expect(specifier, file).not.toMatch(/^@shared\//)
      }
    }
  })
})
