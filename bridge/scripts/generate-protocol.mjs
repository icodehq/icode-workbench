import { compileFromFile } from 'json-schema-to-typescript'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const source = resolve('protocol/v1/bridge.schema.json')
const target = resolve('src/protocol/generated.ts')
const generated = `${await compileFromFile(source, {
  bannerComment: '/* Generated from bridge/protocol/v1/bridge.schema.json. Do not edit. */',
  style: { singleQuote: true, semi: false },
})}\n`

if (process.argv.includes('--check')) {
  const current = await readFile(target, 'utf8').catch(() => '')
  if (current !== generated) {
    console.error('protocol types are stale; run pnpm protocol:generate')
    process.exit(1)
  }
  console.log('protocol types are current')
} else {
  await writeFile(target, generated)
  console.log('generated src/protocol/generated.ts')
}
