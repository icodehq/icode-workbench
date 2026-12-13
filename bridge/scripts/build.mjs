import { build } from 'esbuild'
import { mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

await rm(resolve('dist'), { recursive: true, force: true })
await mkdir(resolve('dist'), { recursive: true })
await build({
  entryPoints: [resolve('src/main.ts')],
  outfile: resolve('dist/icode-bridge.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  minify: false,
  banner: {
    js: [
      '// icode-bridge: host-internal agent protocol adapter',
      "import { createRequire as __icodeCreateRequire } from 'node:module'",
      'const require = __icodeCreateRequire(import.meta.url)',
    ].join('\n'),
  },
})
console.log('built dist/icode-bridge.mjs')
