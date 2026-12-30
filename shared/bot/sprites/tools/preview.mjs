import { chromium } from '/home/olive/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const which = process.argv[2] ?? 'full'
const out = process.argv[3] ?? `/tmp/sprites-${which}.png`
const files = readdirSync(resolve(root, 'svg')).filter((f) => f.endsWith(`-${which}.svg`)).sort()
const svgs = files.map((f) => ({ name: f.replace(`-${which}.svg`, ''), svg: readFileSync(resolve(root, 'svg', f), 'utf8') }))
const big = which === 'full' ? 96 : 64
const mid = which === 'full' ? 48 : 28
const small = which === 'full' ? 28 : 18
const cell = (s) => `<div class="cell"><div class="row"><img width="${big}" height="${big}" src="data:image/svg+xml;utf8,${encodeURIComponent(s.svg)}"><div class="col"><img width="${mid}" height="${mid}" src="data:image/svg+xml;utf8,${encodeURIComponent(s.svg)}"><img width="${small}" height="${small}" src="data:image/svg+xml;utf8,${encodeURIComponent(s.svg)}"></div></div><span class="name">${s.name}</span></div>`
const html = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#fafafa;color:#18181b}
.grid{display:grid;grid-template-columns:repeat(6,1fr);gap:14px 10px;padding:18px}
.grid.dark{background:#0a0a0a;color:#ededed}
.cell{display:flex;flex-direction:column;gap:6px;align-items:center;border:1px solid rgba(128,128,128,.25);border-radius:8px;padding:8px 6px}
.row{display:flex;align-items:center;gap:6px}.col{display:flex;flex-direction:column;align-items:center;gap:4px}
img{display:block}.name{font:10px ui-monospace,monospace;letter-spacing:.05em;text-transform:uppercase;opacity:.65}
</style></head><body>
<div class="grid">${svgs.map(cell).join('')}</div>
<div class="grid dark">${svgs.map(cell).join('')}</div>
</body></html>`
const browser = await chromium.launch({ executablePath: '/home/olive/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome' })
const page = await browser.newPage({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 2 })
await page.setContent(html)
await page.screenshot({ path: out, fullPage: true })
await browser.close()
console.log('wrote', out)
