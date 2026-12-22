import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type PluginOption } from 'vite'

// shared/ has no node_modules of its own; keep this list in sync with
// vite.config.ts for the packages shared code imports.
const sharedPackages = [
  'react-markdown',
  'remark-gfm',
  'remark-frontmatter',
  'remark-math',
  'rehype-raw',
  'rehype-sanitize',
  'rehype-slug',
  'rehype-highlight',
  'rehype-katex',
  'mermaid',
  'dompurify',
  'pdfjs-dist',
  'docx-preview',
  'fflate',
  'xlsx',
  '@aiden0z/pptx-renderer',
  'radix-ui',
  'lucide-react',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
]
const sharedAliases = Object.fromEntries(
  sharedPackages.map((name) => [
    name,
    fileURLToPath(new URL(`node_modules/${name}`, import.meta.url)),
  ]),
)

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Tailwind v4 emits cascade layers, which Chromium 91 WebViews drop whole. */
function stripCascadeLayers(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const ch = css[i] ?? ''
    if (ch === '\\') {
      out += css.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < css.length) {
        if (css[j] === '\\') { j += 2; continue }
        if (css[j] === ch) { j += 1; break }
        j += 1
      }
      out += css.slice(i, j)
      i = j
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const j = end === -1 ? css.length : end + 2
      out += css.slice(i, j)
      i = j
      continue
    }
    if (css.startsWith('@layer', i) && /[\s{;,]/.test(css[i + 6] ?? '')) {
      let j = i + 6
      while (j < css.length && css[j] !== '{' && css[j] !== ';') j += 1
      if (css[j] === ';') {
        i = j + 1
        continue
      }
      if (css[j] === '{') {
        let depth = 1
        let k = j + 1
        while (k < css.length && depth > 0) {
          const c = css[k] ?? ''
          if (c === '\\') { k += 2; continue }
          if (c === '"' || c === "'") {
            let q = k + 1
            while (q < css.length) {
              if (css[q] === '\\') { q += 2; continue }
              if (css[q] === c) { q += 1; break }
              q += 1
            }
            k = q
            continue
          }
          if (c === '/' && css[k + 1] === '*') {
            const end = css.indexOf('*/', k + 2)
            k = end === -1 ? css.length : end + 2
            continue
          }
          if (c === '{') depth += 1
          else if (c === '}') depth -= 1
          k += 1
        }
        out += stripCascadeLayers(css.slice(j + 1, k - 1))
        i = k
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}

const OLD_WEBVIEW_POLYFILLS = `<script>(function(){function d(t,k,v){try{Object.defineProperty(t,k,{value:v,configurable:true,writable:true})}catch(e){}}function c(v,s){if(v===null||typeof v!=='object')return v;if(s.has(v))return s.get(v);var o;if(v instanceof Date){o=new Date(v.getTime())}else if(v instanceof RegExp){o=new RegExp(v.source,v.flags)}else if(v instanceof ArrayBuffer){o=v.slice(0)}else if(ArrayBuffer.isView(v)){o=v instanceof DataView?new DataView(v.buffer.slice(0),v.byteOffset,v.byteLength):new v.constructor(v.buffer.slice(0),v.byteOffset,v.length)}else if(v instanceof Map){o=new Map();s.set(v,o);v.forEach(function(x,y){o.set(c(y,s),c(x,s))});return o}else if(v instanceof Set){o=new Set();s.set(v,o);v.forEach(function(x){o.add(c(x,s))});return o}else if(Array.isArray(v)){o=new Array(v.length);s.set(v,o);for(var i=0;i<v.length;i++)if(i in v)o[i]=c(v[i],s);return o}else{o={};s.set(v,o);Object.keys(v).forEach(function(k){o[k]=c(v[k],s)});return o}s.set(v,o);return o}if(typeof structuredClone!=='function')d(globalThis,'structuredClone',function(v){return c(v,new Map())});if(!Object.hasOwn)d(Object,'hasOwn',function(o,k){return Object.prototype.hasOwnProperty.call(o,k)});if(!Array.prototype.at)d(Array.prototype,'at',function(n){var l=this.length;n=Math.trunc(Number(n))||0;if(n<0)n+=l;return n<0||n>=l?undefined:this[n]});if(!String.prototype.at)d(String.prototype,'at',function(n){var s=String(this);n=Math.trunc(Number(n))||0;if(n<0)n+=s.length;return n<0||n>=s.length?undefined:s.charAt(n)});if(!Array.prototype.findLast)d(Array.prototype,'findLast',function(fn,thisArg){for(var i=this.length-1;i>=0;i--)if(fn.call(thisArg,this[i],i,this))return this[i];return undefined});if(!Array.prototype.findLastIndex)d(Array.prototype,'findLastIndex',function(fn,thisArg){for(var i=this.length-1;i>=0;i--)if(fn.call(thisArg,this[i],i,this))return i;return -1});function cp(v,fn){var a=Array.prototype.slice.call(v);a.sort(fn);return a}d(Array.prototype,'toSorted',function(fn){if(fn!==undefined&&typeof fn!=='function')throw new TypeError('comparator must be a function');return cp(this,fn)});d(Array.prototype,'toReversed',function(){return Array.prototype.slice.call(this).reverse()});d(Array.prototype,'toSpliced',function(){var a=Array.prototype.slice.call(this);a.splice.apply(a,arguments);return a});if(!Promise.withResolvers)d(Promise,'withResolvers',function(){var r,j;var p=new Promise(function(a,b){r=a;j=b});return{promise:p,resolve:r,reject:j}});if(typeof URL.canParse!=='function')d(URL,'canParse',function(u,b){try{new URL(u,b);return true}catch(e){return false}})})();</script>`

/**
 * Inline every emitted script/style into the HTML document. The host serves
 * the shell as one self-contained string; the WebView loads it from memory
 * with no network origin of its own.
 */
function inlineSingleFile(): PluginOption {
  return {
    name: 'icode-inline-mobile-shell',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = Object.values(bundle).find(
        (item) => item.type === 'asset' && item.fileName.endsWith('.html'),
      )
      if (htmlAsset === undefined || htmlAsset.type !== 'asset') return
      let html = String(htmlAsset.source)
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'chunk' && item.isEntry) {
          const code = item.code.replace(/<\/script/gi, '<\\/script')
          const scriptTag = new RegExp(`<script[^>]*src="[^"]*${escapeRegExp(fileName)}"[^>]*></script>`)
          if (scriptTag.test(html)) {
            html = html.replace(scriptTag, () => `<script type="module">${code}</script>`)
          } else {
            html = html.replace('</body>', () => `<script type="module">${code}</script></body>`)
          }
          delete bundle[fileName]
          continue
        }
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const css = stripCascadeLayers(String(item.source)).replace(/<\/style/gi, '<\\/style')
          const linkTag = new RegExp(`<link[^>]*href="[^"]*${escapeRegExp(fileName)}"[^>]*>`)
          if (linkTag.test(html)) {
            html = html.replace(linkTag, () => `<style>${css}</style>`)
          } else {
            html = html.replace('</head>', () => `<style>${css}</style></head>`)
          }
          delete bundle[fileName]
          continue
        }
        if (item.type === 'asset' && fileName !== htmlAsset.fileName) {
          // Any remaining asset (for example a font) is inlined as a data URL
          // so the shell remains a single file with zero external requests.
          const source = typeof item.source === 'string'
            ? item.source
            : Buffer.from(item.source).toString('base64')
          html = html.replaceAll(fileName, `data:application/octet-stream;base64,${source}`)
          delete bundle[fileName]
        }
      }
      html = html.replace('<script type="module">', () => `${OLD_WEBVIEW_POLYFILLS}<script type="module">`)
      htmlAsset.source = html
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), inlineSingleFile()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: [
      { find: '@shared', replacement: fileURLToPath(new URL('../../shared', import.meta.url)) },
      { find: '@xterm/xterm', replacement: fileURLToPath(new URL('node_modules/@xterm/xterm', import.meta.url)) },
      { find: '@xterm/addon-fit', replacement: fileURLToPath(new URL('node_modules/@xterm/addon-fit', import.meta.url)) },
      ...Object.entries(sharedAliases).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  build: {
    // The shell also runs inside older Android System WebViews (Android 12
    // AOSP ships Chromium 91): emit ES2019, unwrap Tailwind's cascade layers,
    // and inject small runtime polyfills in the inline plugin below.
    target: 'es2019',
    cssTarget: 'chrome91',
    outDir: 'dist-mobile-shell',
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: fileURLToPath(new URL('./mobile-shell.html', import.meta.url)),
      output: { inlineDynamicImports: true },
    },
  },
})
