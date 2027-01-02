/**
 * Runtime asset URLs for local voice. Everything resolves under the app's own
 * origin so the renderer CSP (`connect-src 'self'`) and model worker never
 * reach the network.
 */

export interface VoiceAssetUrls {
  /** Directory that contains `<modelId>/<file>` model paths. */
  modelBase: string
  /** ONNX Runtime WASM loader/factory and binary served from the app. */
  ort: { mjs: string; wasm: string }
}

function appBase(locationHref: string | undefined): URL {
  const base = new URL(locationHref ?? 'http://localhost/')
  if (!base.pathname.endsWith('/')) {
    base.pathname = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1)
  }
  base.search = ''
  base.hash = ''
  return base
}

export function voiceAssetUrls(locationHref?: string): VoiceAssetUrls {
  const base = appBase(locationHref ?? (typeof document !== 'undefined' ? document.baseURI : undefined))
  const modelURL = new URL('voice-models', base)
  if (modelURL.pathname.endsWith('/')) modelURL.pathname = modelURL.pathname.slice(0, -1)
  return {
    modelBase: modelURL.href.replace(/\/$/, ''),
    ort: {
      mjs: new URL('vendor/ort/ort-wasm-simd-threaded.asyncify.mjs', base).href,
      wasm: new URL('vendor/ort/ort-wasm-simd-threaded.asyncify.wasm', base).href,
    },
  }
}
