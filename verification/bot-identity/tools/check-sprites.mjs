#!/usr/bin/env node
// Static asset + usage audit for the Prompt Sprite identity verification.
// Reads shared/bot/sprites and writes raw/sprites-check.{json,log} and
// raw/usage-audit.txt. Read-only; no product code is modified.
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOOLS = dirname(fileURLToPath(import.meta.url))
const EVIDENCE = resolve(TOOLS, '..')
const ROOT = resolve(EVIDENCE, '../..')
const RAW = join(EVIDENCE, 'raw')
const SPRITES = join(ROOT, 'shared/bot/sprites')
const IDS = ['chevron', 'plus', 'query', 'at', 'glob', 'tilde', 'hash', 'slash', 'cursor', 'brace', 'bang', 'percent']

function pngInfo(path) {
  const buf = readFileSync(path)
  if (buf.length < 33 || buf.toString('ascii', 1, 4) !== 'PNG') return null
  return {
    bytes: buf.length,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
    hasTransparencyChunk: buf.includes(Buffer.from('tRNS')) || buf[25] === 6,
  }
}

const problems = []
const svgChecks = []
for (const id of IDS) {
  for (const variant of ['full', 'compact']) {
    const path = join(SPRITES, 'svg', `${id}-${variant}.svg`)
    if (!existsSync(path)) { problems.push(`missing ${path}`); continue }
    const text = readFileSync(path, 'utf8')
    const viewBox = /viewBox="([^"]+)"/.exec(text)?.[1] ?? null
    const expectedViewBox = variant === 'full' ? '0 0 128 128' : '0 0 64 64'
    const eyes = (text.match(/class="bot-sprite-eye"/g) ?? []).length
    const entry = {
      file: `shared/bot/sprites/svg/${id}-${variant}.svg`,
      viewBox,
      eyes,
      hasAccentVar: text.includes('var(--sprite-accent'),
      hasText: /<text[\s>]/i.test(text),
      hasImage: /<image[\s>]/i.test(text),
      hasScript: /<script[\s>]/i.test(text),
      hasForeignObject: /<foreignObject/i.test(text),
      externalHref: /(?:href|src)="(?!#)/i.test(text),
      bytes: Buffer.byteLength(text),
    }
    svgChecks.push(entry)
    if (viewBox !== expectedViewBox) problems.push(`${entry.file} viewBox ${viewBox} != ${expectedViewBox}`)
    if (eyes !== 2) problems.push(`${entry.file} eyes ${eyes} != 2`)
    if (!entry.hasAccentVar) problems.push(`${entry.file} missing accent var`)
    if (entry.hasText || entry.hasImage || entry.hasScript || entry.hasForeignObject || entry.externalHref) problems.push(`${entry.file} contains forbidden element/link`)
  }
}

const pngChecks = []
for (const id of IDS) {
  for (const variant of ['full', 'compact']) {
    const path = join(SPRITES, 'png', `${id}-${variant}.png`)
    if (!existsSync(path)) { problems.push(`missing ${path}`); continue }
    const info = pngInfo(path)
    const expected = variant === 'full' ? 512 : 128
    pngChecks.push({ file: `shared/bot/sprites/png/${id}-${variant}.png`, ...info })
    if (!info) problems.push(`${path} is not a PNG`)
    else {
      if (info.width !== expected || info.height !== expected) problems.push(`${path} is ${info.width}x${info.height}, expected ${expected}`)
      if (!info.hasTransparencyChunk) problems.push(`${path} is not transparent RGBA`)
    }
  }
}

const svgFiles = readdirSync(join(SPRITES, 'svg')).filter((name) => name.endsWith('.svg'))
const pngFiles = readdirSync(join(SPRITES, 'png')).filter((name) => name.endsWith('.png'))
const generated = readFileSync(join(SPRITES, 'generated.tsx'), 'utf8')
const readme = readFileSync(join(SPRITES, 'README.md'), 'utf8')
const idsCoveredByReadme = IDS.every((id) => readme.toLowerCase().includes(id))
const generatedFull = (generated.match(/export function [A-Z][A-Za-z]+Full\(/g) ?? []).length
const generatedCompact = (generated.match(/export function [A-Z][A-Za-z]+Compact\(/g) ?? []).length

// Usage audit: every BotAvatar call site and any leftover old-editor or
// status-to-avatar coupling references.
function grep(pattern, paths) {
  try {
    return execSync(`grep -rn ${JSON.stringify(pattern)} ${paths} 2>/dev/null || true`, { cwd: ROOT, maxBuffer: 8 << 20 }).toString()
  } catch {
    return ''
  }
}

const productPaths = 'shared desktop/renderer/src mobile/src'
const oldEditorRefs = grep('BotAvatarEditor', productPaths) + grep('BOT_AVATAR_SHAPES', productPaths) + grep('BOT_AVATAR_COLORS', productPaths)
const legacyStateRefs = grep('avatarState', productPaths)
  + grep('memberAvatarState', productPaths)
  + grep('turnAvatarState', productPaths)
  + grep('is-stopped', productPaths)
  + grep('state="needs"', 'desktop/renderer/src shared')
const legacyShapeTypes = grep('BotAvatarShape', productPaths)
const summary = {
  spriteCount: IDS.length,
  svgCount: svgFiles.length,
  pngCount: pngFiles.length,
  svgFull: svgChecks.filter((s) => s.file.endsWith('-full.svg')).length,
  svgCompact: svgChecks.filter((s) => s.file.endsWith('-compact.svg')).length,
  generatedFull,
  generatedCompact,
  readmeListsAllIds: idsCoveredByReadme,
  oldEditorRefs: oldEditorRefs === '' ? 0 : oldEditorRefs.split('\n').filter(Boolean).length,
  legacyStateRefs: legacyStateRefs === '' ? 0 : legacyStateRefs.split('\n').filter(Boolean).length,
  legacyShapeTypeRefs: legacyShapeTypes === '' ? 0 : legacyShapeTypes.split('\n').filter(Boolean).length,
  problems,
}
if (summary.oldEditorRefs > 0) problems.push(`old avatar editor references remain (${summary.oldEditorRefs})`)
if (summary.legacyStateRefs > 0) problems.push(`legacy avatar state references remain (${summary.legacyStateRefs})`)
const logLines = [
  'Prompt Sprite asset check',
  `ids (${IDS.length}): ${IDS.join(', ')}`,
  `svg files: ${svgFiles.length} (${summary.svgFull} full, ${summary.svgCompact} compact)`,
  `png files: ${pngFiles.length} (full 512x512, compact 128x128, RGBA transparent)`,
  `generated.tsx: ${generatedFull} full + ${generatedCompact} compact components`,
  `README lists all ids: ${idsCoveredByReadme}`,
  `old avatar editor references: ${summary.oldEditorRefs}`,
  `legacy avatar state/coupling references: ${summary.legacyStateRefs}`,
  `legacy shape/color type references (compat only): ${summary.legacyShapeTypeRefs}`,
  `problems: ${problems.length}`,
  ...problems.map((p) => ` - ${p}`),
]
writeFileSync(join(RAW, 'sprites-check.json'), JSON.stringify({ summary, svgChecks, pngChecks, problems }, null, 2))
writeFileSync(join(RAW, 'sprites-check.txt'), `${logLines.join('\n')}\n`)

const audit = [
  '# BotAvatar / sprite usage audit (generated by verification/bot-identity/tools/check-sprites.mjs)',
  '',
  '## BotAvatar imports/call sites (shared, desktop, mobile)',
  grep('BotAvatar', productPaths),
  '## BotAvatarEditor / old Shape x Color editor references (expect none in product source)',
  oldEditorRefs,
  '## Old status-to-avatar coupling references (avatarState, is-stopped, memberAvatarState, turnAvatarState; expect none)',
  legacyStateRefs,
  '## Legacy shape/color types kept for compatibility',
  legacyShapeTypes,
].join('\n')
writeFileSync(join(RAW, 'usage-audit.txt'), `${audit}\n`)
console.log(logLines.join('\n'))
console.log('usage audit written to raw/usage-audit.txt')
if (problems.length > 0) process.exit(1)
