#!/usr/bin/env node
// Generates shared/bot/sprites/generated.tsx from svg/*.svg and (with --png)
// exports transparent PNGs (full 512x512, compact 128x128) using each sprite's
// default accent. The SVG files are the source of truth.
//
//   node shared/bot/sprites/tools/generate.mjs [--png]
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(root, '../../../..')

export const SPRITE_IDS = [
  'chevron', 'plus', 'query', 'at', 'glob', 'tilde',
  'hash', 'slash', 'cursor', 'brace', 'bang', 'percent',
]
export const DEFAULT_ACCENT = {
  chevron: ['cobalt', '#3D63B8'],
  plus: ['cobalt', '#3D63B8'],
  query: ['teal', '#1F7F77'],
  at: ['teal', '#1F7F77'],
  glob: ['plum', '#7A4E93'],
  tilde: ['plum', '#7A4E93'],
  hash: ['terracotta', '#B65A3C'],
  slash: ['rosewood', '#A84A5E'],
  cursor: ['rosewood', '#A84A5E'],
  brace: ['slate', '#4A5568'],
  bang: ['terracotta', '#B65A3C'],
  percent: ['slate', '#4A5568'],
}

const pascal = (id) => id.charAt(0).toUpperCase() + id.slice(1)

const ATTR_MAP = {
  class: 'className',
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-miterlimit': 'strokeMiterlimit',
  'fill-rule': 'fillRule',
  'clip-rule': 'clipRule',
}

function convertAttrs(raw) {
  const attrs = []
  const re = /([a-zA-Z_:][\w:.-]*)="([^"]*)"/g
  let m
  while ((m = re.exec(raw)) !== null) {
    const name = ATTR_MAP[m[1]] ?? m[1]
    let value = m[2]
    if (name === 'pathLength') {
      attrs.push(`pathLength={${Number(value)}}`)
    } else if (name === 'className') {
      attrs.push(`className="${value}"`)
    } else {
      attrs.push(`${name}="${value}"`)
    }
  }
  return attrs.join(' ')
}

function svgToJsx(svg, indent = '    ') {
  const body = svg
    .replace(/<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  const lines = []
  const tagRe = /<(\/?)([a-zA-Z][\w]*)((?:\s+[^>]*?)?)(\/?)>/g
  let depth = 0
  let lastIndex = 0
  let match
  while ((match = tagRe.exec(body)) !== null) {
    const text = body.slice(lastIndex, match.index).trim()
    if (text !== '') throw new Error(`Unexpected text in SVG: ${text.slice(0, 40)}`)
    lastIndex = tagRe.lastIndex
    const [, closing, tag, rawAttrs, selfClose] = match
    if (closing === '/') {
      depth -= 1
      lines.push(`${indent}${'  '.repeat(depth)}</${tag}>`)
      continue
    }
    const attrs = convertAttrs(rawAttrs)
    const attrText = attrs === '' ? '' : ` ${attrs}`
    if (selfClose === '/') {
      lines.push(`${indent}${'  '.repeat(depth)}<${tag}${attrText} />`)
    } else {
      lines.push(`${indent}${'  '.repeat(depth)}<${tag}${attrText}>`)
      depth += 1
    }
  }
  const tail = body.slice(lastIndex).trim()
  if (tail !== '') throw new Error(`Unexpected trailing SVG text: ${tail.slice(0, 40)}`)
  return lines.join('\n')
}

const full = {}
const compact = {}
for (const id of SPRITE_IDS) {
  full[id] = readFileSync(resolve(root, 'svg', `${id}-full.svg`), 'utf8')
  compact[id] = readFileSync(resolve(root, 'svg', `${id}-compact.svg`), 'utf8')
}
const extra = readdirSync(resolve(root, 'svg'))
  .filter((f) => f.endsWith('.svg'))
  .map((f) => f.replace(/-full\.svg$|-compact\.svg$/, ''))
  .filter((id, i, all) => all.indexOf(id) === i)
  .filter((id) => !SPRITE_IDS.includes(id))
if (extra.length > 0) throw new Error(`SVG ids missing from generator: ${extra.join(', ')}`)

const components = []
const emitComponent = (id, variant, svg) => {
  const name = `${pascal(id)}${variant}`
  const jsx = svgToJsx(svg)
  components.push(`export function ${name}({ className }: SpriteArtProps): ReactElement {
  return (
    <svg className={className} viewBox="0 0 ${variant === 'Full' ? 128 : 64} ${variant === 'Full' ? 128 : 64}" aria-hidden="true" focusable="false">
${jsx}
    </svg>
  )
}`)
  return name
}
const fullNames = {}
const compactNames = {}
for (const id of SPRITE_IDS) fullNames[id] = emitComponent(id, 'Full', full[id])
for (const id of SPRITE_IDS) compactNames[id] = emitComponent(id, 'Compact', compact[id])

const output = `// GENERATED FILE — do not edit by hand.
// Source: shared/bot/sprites/svg/*.svg. Run: node shared/bot/sprites/tools/generate.mjs
import type { ReactElement } from 'react'
import type { SpriteId } from '../identity'

export interface SpriteArtProps {
  className?: string
}

export type SpriteArtComponent = (props: SpriteArtProps) => ReactElement

${components.join('\n\n')}

export const SPRITE_FULL: Record<SpriteId, SpriteArtComponent> = {
${SPRITE_IDS.map((id) => `  ${id}: ${fullNames[id]},`).join('\n')}
}

export const SPRITE_COMPACT: Record<SpriteId, SpriteArtComponent> = {
${SPRITE_IDS.map((id) => `  ${id}: ${compactNames[id]},`).join('\n')}
}
`
writeFileSync(resolve(root, 'generated.tsx'), output)
console.log(`generated.tsx: ${SPRITE_IDS.length} sprites × full/compact`)

if (process.argv.includes('--png')) {
  const candidates = [
    resolve(repo, 'desktop/renderer/node_modules/@playwright/test/index.mjs'),
    resolve(repo, 'desktop/renderer/node_modules/playwright/index.mjs'),
    '/home/olive/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs',
  ]
  const pwPath = candidates.find((p) => existsSync(p))
  if (!pwPath) throw new Error('playwright not found; install desktop/renderer deps first')
  const { chromium } = await import(pathToFileURL(pwPath).href)
  const cached = '/home/olive/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome'
  const browser = await chromium.launch(existsSync(cached) ? { executablePath: cached } : {})
  const outDir = resolve(root, 'png')
  mkdirSync(outDir, { recursive: true })
  const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 })
  for (const variant of ['full', 'compact']) {
    const size = variant === 'full' ? 512 : 128
    for (const id of SPRITE_IDS) {
      const hex = DEFAULT_ACCENT[id][1]
      const svg = (variant === 'full' ? full[id] : compact[id])
        .replaceAll(`var(--sprite-accent, ${hex})`, hex)
        .replace('<svg ', `<svg style="display:block;width:${size}px;height:${size}px" `)
      await page.setContent(`<!doctype html><body style="margin:0;background:transparent">${svg}</body>`)
      await page.screenshot({ path: resolve(outDir, `${id}-${variant}.png`), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } })
    }
  }
  await browser.close()
  console.log(`png: ${SPRITE_IDS.length * 2} files (full 512x512, compact 128x128)`)
}
