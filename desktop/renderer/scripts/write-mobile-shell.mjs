import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const renderer = resolve(here, '..')
const source = resolve(renderer, 'dist-mobile-shell/mobile-shell.html')
const serverTarget = resolve(renderer, '../../server/internal/api/mobile-shell.html')
const previewTarget = resolve(renderer, '../../mobile/public/shell-demo.html')

const html = await readFile(source, 'utf8')
if (!html.includes('<script') || !html.includes('<style')) {
  throw new Error('mobile shell build is not a single inlined file')
}
if (/<script[^>]+src=|<link[^>]+href=/i.test(html)) {
  throw new Error('mobile shell build still references external scripts or styles')
}

await mkdir(dirname(serverTarget), { recursive: true })
await mkdir(dirname(previewTarget), { recursive: true })
await copyFile(source, serverTarget)
await copyFile(source, previewTarget)
console.log(`mobile shell: ${(html.length / 1024).toFixed(0)} KB -> server embed + mobile preview`)
