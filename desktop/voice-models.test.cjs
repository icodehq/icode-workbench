'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const {
  DEFAULT_VOICE_MODEL_BASE_URL,
  VOICE_MODEL_BASE_URL_ENV,
  VOICE_MODEL_MANIFEST,
  VOICE_MODEL_MARKER,
  VOICE_MODEL_ROUTE_PREFIX,
  buildVoiceModelResponse,
  contentTypeForModelFile,
  createVoiceModelManager,
  fileDownloadUrl,
  mediaPermissionCheckAllowed,
  mediaPermissionRequestAllowed,
  parseByteRange,
  resolveVoiceModelAsset,
  resolveVoiceModelBaseUrl,
  validateVoiceModelManifest,
} = require('./voice-models.cjs')

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'icode-voice-models-'))
}

function fixtureFile(relativePath, data, overrides = {}) {
  return {
    path: relativePath,
    size: data.length,
    sha256: sha256(data),
    url: `https://example.test/onnx-community/test-model/resolve/rev/${relativePath}`,
    ...overrides,
  }
}

function fixtureManifest(files, overrides = {}) {
  return {
    modelId: 'test-model',
    version: '1',
    label: 'Test model',
    dtypes: { wasm: 'q8', webgpu: 'fp16' },
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    ...overrides,
  }
}

function urlPath(url) {
  return new URL(url).pathname
}

function plainFetch(map, calls = []) {
  return async (url, init) => {
    calls.push({ url, init })
    const body = map.get(urlPath(url))
    if (body instanceof Response) return body
    if (body === undefined) return new Response('missing', { status: 404 })
    if (body instanceof Error) throw body
    return new Response(body, { status: 200 })
  }
}

function waitFor(manager, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const check = () => {
      const state = manager.snapshot()
      if (predicate(state)) {
        unsubscribe()
        resolve(state)
        return
      }
      if (Date.now() - started > timeoutMs) {
        unsubscribe()
        reject(new Error('timed out waiting for state'))
      }
    }
    const unsubscribe = manager.subscribe(check)
    check()
    const timer = setInterval(check, 5)
    setTimeout(() => clearInterval(timer), timeoutMs + 100)
  })
}

test('fixed manifest is valid, https-only and includes the required Whisper files', () => {
  const manifest = validateVoiceModelManifest(VOICE_MODEL_MANIFEST)
  assert.equal(manifest.modelId, 'whisper-base')
  const paths = manifest.files.map((file) => file.path)
  for (const required of [
    'config.json',
    'generation_config.json',
    'preprocessor_config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'onnx/encoder_model_quantized.onnx',
    'onnx/decoder_model_merged_quantized.onnx',
    'onnx/encoder_model_fp16.onnx',
    'onnx/decoder_model_merged_fp16.onnx',
  ]) {
    assert.ok(paths.includes(required), `missing ${required}`)
  }
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(manifest.totalBytes, manifest.files.reduce((sum, file) => sum + file.size, 0))
  assert.equal(manifest.dtypes.wasm, 'q8')
  assert.equal(manifest.dtypes.webgpu, 'fp16')
  for (const file of manifest.files) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/u)
    assert.ok(file.url.startsWith('https://huggingface.co/'))
    assert.ok(file.url.includes(VOICE_MODEL_MANIFEST.revision))
  }
})

test('manifest validation rejects unsafe paths, bad hashes, sizes and urls', () => {
  const good = fixtureFile('config.json', Buffer.from('{}'))
  assert.doesNotThrow(() => validateVoiceModelManifest(fixtureManifest([good])))
  assert.throws(() => validateVoiceModelManifest(fixtureManifest([])), /no files/u)
  for (const badPath of ['../config.json', '/config.json', 'a\\b.json', 'a//b.json', 'a/./b.json']) {
    assert.throws(
      () => validateVoiceModelManifest(fixtureManifest([fixtureFile(badPath, Buffer.from('x'))])),
      /unsafe/u,
      badPath,
    )
  }
  assert.throws(
    () => validateVoiceModelManifest(fixtureManifest([good, fixtureFile('config.json', Buffer.from('{}'))])),
    /duplicates/u,
  )
  assert.throws(
    () => validateVoiceModelManifest(fixtureManifest([{ ...good, size: 0 }])),
    /size/u,
  )
  assert.throws(
    () => validateVoiceModelManifest(fixtureManifest([{ ...good, sha256: 'abc' }])),
    /sha256/u,
  )
  assert.throws(
    () => validateVoiceModelManifest(fixtureManifest([{ ...good, url: 'http://example.test/x' }])),
    /https/u,
  )
  assert.throws(() => validateVoiceModelManifest(fixtureManifest([good], { modelId: '../bad' })), /modelId/u)
  assert.throws(() => validateVoiceModelManifest(fixtureManifest([good], { version: '' })), /version/u)
})

test('base URL override keeps the repo/revision path and rejects invalid protocols', () => {
  assert.equal(resolveVoiceModelBaseUrl({}), DEFAULT_VOICE_MODEL_BASE_URL)
  assert.equal(resolveVoiceModelBaseUrl({ [VOICE_MODEL_BASE_URL_ENV]: 'ftp://mirror' }), DEFAULT_VOICE_MODEL_BASE_URL)
  assert.equal(resolveVoiceModelBaseUrl({ [VOICE_MODEL_BASE_URL_ENV]: 'not a url' }), DEFAULT_VOICE_MODEL_BASE_URL)
  assert.equal(
    resolveVoiceModelBaseUrl({ [VOICE_MODEL_BASE_URL_ENV]: 'https://mirror.example/hf/' }),
    'https://mirror.example/hf',
  )
  const file = VOICE_MODEL_MANIFEST.files[0]
  assert.equal(fileDownloadUrl(file), file.url)
  assert.equal(
    fileDownloadUrl(file, 'https://mirror.example/hf'),
    `https://mirror.example/hf/onnx-community/whisper-base/resolve/${VOICE_MODEL_MANIFEST.revision}/${file.path}`,
  )
})

test('manager downloads, verifies, reports progress and writes the completion marker', async () => {
  const root = tempRoot()
  try {
    const first = Buffer.alloc(8, 1)
    const second = Buffer.alloc(8, 2)
    const data = Buffer.concat([first, second])
    const manifest = fixtureManifest([fixtureFile('config.json', data)])
    const states = []
    let releaseSecond = null
    let fetchCount = 0
    const fetchImpl = async (url, init) => {
      fetchCount += 1
      assert.equal(url, manifest.files[0].url)
      assert.ok(init.signal instanceof AbortSignal)
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(first))
          releaseSecond = () => {
            controller.enqueue(new Uint8Array(second))
            controller.close()
          }
        },
      })
      return new Response(stream, { status: 200 })
    }
    const manager = createVoiceModelManager({
      rootDir: root,
      manifest,
      fetchImpl,
      env: {},
      onState: (state) => states.push(state),
    })
    assert.equal((await manager.status()).phase, 'not-downloaded')
    const promise = manager.download()
    assert.equal(manager.download(), promise, 'a concurrent download shares the active task')
    const downloading = await waitFor(manager, (state) => state.phase === 'downloading' && state.downloadedBytes > 0)
    assert.ok(downloading.percent > 0 && downloading.percent < 100)
    assert.equal(fetchCount, 1)
    releaseSecond()
    const finished = await promise
    assert.equal(finished.phase, 'ready')
    assert.equal(finished.bytes, manifest.totalBytes)
    assert.equal(manager.snapshot().phase, 'ready')
    assert.equal(fs.readFileSync(path.join(root, 'test-model', 'config.json')).length, data.length)
    const marker = JSON.parse(fs.readFileSync(path.join(root, 'test-model', VOICE_MODEL_MARKER), 'utf8'))
    assert.equal(marker.version, '1')
    assert.equal(marker.modelId, 'test-model')
    assert.equal(marker.files['config.json'].sha256, manifest.files[0].sha256)
    assert.ok(states.some((state) => state.phase === 'downloading'))
    assert.ok(states.some((state) => state.phase === 'ready'))
    const leftovers = fs.readdirSync(root).filter((name) => name.startsWith('.'))
    assert.deepEqual(leftovers, [])
    assert.equal(fs.readdirSync(root).includes('test-model'), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('manager uses the configured mirror base URL for every file', async () => {
  const root = tempRoot()
  try {
    const body = Buffer.from('{"ok":true}')
    const manifest = fixtureManifest([fixtureFile('config.json', body)])
    const calls = []
    const manager = createVoiceModelManager({
      rootDir: root,
      manifest,
      env: { [VOICE_MODEL_BASE_URL_ENV]: 'https://mirror.example/hf' },
      fetchImpl: plainFetch(
        new Map([['/hf/onnx-community/test-model/resolve/rev/config.json', body]]),
        calls,
      ),
    })
    const result = await manager.download()
    assert.equal(result.phase, 'ready')
    assert.equal(
      calls[0].url,
      `https://mirror.example/hf/onnx-community/test-model/resolve/rev/config.json`,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('hash/size failures clean partial files and can be retried', async () => {
  const root = tempRoot()
  try {
    const body = Buffer.from('{"ok":true}')
    const file = fixtureFile('config.json', body)
    const manifest = fixtureManifest([file])
    const failing = createVoiceModelManager({
      rootDir: root,
      manifest,
      env: {},
      fetchImpl: plainFetch(new Map([[urlPath(file.url), Buffer.from('{"xx":true}')]])),
    })
    const failed = await failing.download()
    assert.equal(failed.phase, 'error')
    assert.match(failed.error, /SHA-256 mismatch/u)
    assert.equal(fs.existsSync(path.join(root, 'test-model')), false)
    assert.deepEqual(fs.readdirSync(root), [])

    const sizeManifest = fixtureManifest([file])
    const wrongLength = new Response(body, {
      status: 200,
      headers: { 'content-length': String(body.length + 5) },
    })
    const sizeFailing = createVoiceModelManager({
      rootDir: root,
      manifest: sizeManifest,
      env: {},
      fetchImpl: async () => wrongLength,
    })
    const sizeError = await sizeFailing.download()
    assert.equal(sizeError.phase, 'error')
    assert.match(sizeError.error, /Unexpected size/u)
    assert.deepEqual(fs.readdirSync(root), [])

    let attempts = 0
    const retry = createVoiceModelManager({
      rootDir: root,
      manifest,
      env: {},
      fetchImpl: async () => {
        attempts += 1
        if (attempts === 1) return new Response('nope', { status: 503 })
        return new Response(body, { status: 200 })
      },
    })
    const first = await retry.download()
    assert.equal(first.phase, 'error')
    assert.match(first.error, /HTTP 503/u)
    assert.deepEqual(fs.readdirSync(root), [])
    const second = await retry.download()
    assert.equal(second.phase, 'ready')
    assert.equal(attempts, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('cancelDownload aborts, cleans the temp directory and returns to not-downloaded', async () => {
  const root = tempRoot()
  try {
    const data = Buffer.alloc(16, 7)
    const file = fixtureFile('config.json', data)
    const manifest = fixtureManifest([file])
    const fetchImpl = async (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(data.subarray(0, 4)))
          init.signal.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            controller.error(error)
          })
        },
      })
      return new Response(stream, { status: 200 })
    }
    const manager = createVoiceModelManager({ rootDir: root, manifest, env: {}, fetchImpl })
    const promise = manager.download()
    await waitFor(manager, (state) => state.phase === 'downloading' && state.downloadedBytes === 4)
    const afterCancel = await manager.cancelDownload()
    assert.equal(afterCancel.phase, 'not-downloaded')
    const settled = await promise
    assert.equal(settled.phase, 'not-downloaded')
    assert.deepEqual(fs.readdirSync(root), [])
    assert.equal(fs.existsSync(path.join(root, 'test-model')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('remove deletes the installed model and update-required is detected by version', async () => {
  const root = tempRoot()
  try {
    const body = Buffer.from('{"ok":true}')
    const file = fixtureFile('config.json', body)
    const manifest = fixtureManifest([file])
    const manager = createVoiceModelManager({
      rootDir: root,
      manifest,
      env: {},
      fetchImpl: plainFetch(new Map([[urlPath(file.url), body]])),
    })
    assert.equal((await manager.download()).phase, 'ready')
    // The marker is trusted: same-size content is not rehashed on every status.
    fs.writeFileSync(path.join(root, 'test-model', 'config.json'), Buffer.from('{"no":true}'))
    assert.equal((await manager.status()).phase, 'ready')

    const upgraded = createVoiceModelManager({
      rootDir: root,
      manifest: fixtureManifest([file], { version: '2' }),
      env: {},
      fetchImpl: plainFetch(new Map([[urlPath(file.url), body]])),
    })
    assert.equal((await upgraded.status()).phase, 'update-required')
    assert.equal((await upgraded.download()).phase, 'ready')
    const marker = JSON.parse(fs.readFileSync(path.join(root, 'test-model', VOICE_MODEL_MARKER), 'utf8'))
    assert.equal(marker.version, '2')

    const removed = await upgraded.remove()
    assert.equal(removed.phase, 'not-downloaded')
    assert.equal(fs.existsSync(path.join(root, 'test-model')), false)

    fs.mkdirSync(path.join(root, 'test-model'), { recursive: true })
    assert.equal((await upgraded.status()).phase, 'not-downloaded')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('model route resolves only allowlisted files with correct MIME types and rejects traversal', () => {
  const root = tempRoot()
  try {
    const files = [
      fixtureFile('config.json', Buffer.from('{"a":1}')),
      fixtureFile('onnx/encoder_model_quantized.onnx', Buffer.from([1, 2, 3, 4])),
      fixtureFile('extra/weights.wasm', Buffer.from([0, 1, 2])),
      fixtureFile('notes.txt', Buffer.from('hello')),
    ]
    const manifest = fixtureManifest(files)
    const modelDir = path.join(root, manifest.modelId)
    for (const file of files) {
      const target = path.join(modelDir, ...file.path.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, Buffer.from(file.path === 'config.json' ? '{"a":1}' : file.path.endsWith('wasm') ? [0, 1, 2] : file.path.endsWith('txt') ? 'hello' : [1, 2, 3, 4]))
    }
    const json = resolveVoiceModelAsset(root, `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/config.json`, manifest)
    assert.equal(json.status, 200)
    assert.equal(json.contentType, 'application/json; charset=utf-8')
    const onnx = resolveVoiceModelAsset(root, `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/onnx/encoder_model_quantized.onnx`, manifest)
    assert.equal(onnx.status, 200)
    assert.equal(onnx.contentType, 'application/octet-stream')
    const wasm = resolveVoiceModelAsset(root, `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/extra/weights.wasm`, manifest)
    assert.equal(wasm.contentType, 'application/wasm')
    const txt = resolveVoiceModelAsset(root, `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/notes.txt`, manifest)
    assert.equal(txt.contentType, 'text/plain; charset=utf-8')
    assert.equal(contentTypeForModelFile('a.unknown'), 'application/octet-stream')

    const rejected = [
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/../config.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/%2e%2e/config.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/onnx%2f..%2fconfig.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/..%5cconfig.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/other.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}other-model/config.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/missing.json`,
      `/not-voice/${manifest.modelId}/config.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}//config.json`,
      `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/%E0%A4%A`,
    ]
    for (const pathname of rejected) {
      const asset = resolveVoiceModelAsset(root, pathname, manifest)
      assert.ok(asset.status === 400 || asset.status === 404, `${pathname} -> ${asset.status}`)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('parseByteRange handles open, closed, suffix and invalid ranges', () => {
  assert.deepEqual(parseByteRange(undefined, 100), { ok: true, range: null })
  assert.deepEqual(parseByteRange('bytes=0-9', 100), { ok: true, range: { start: 0, end: 9 } })
  assert.deepEqual(parseByteRange('bytes=50-', 100), { ok: true, range: { start: 50, end: 99 } })
  assert.deepEqual(parseByteRange('bytes=-10', 100), { ok: true, range: { start: 90, end: 99 } })
  assert.deepEqual(parseByteRange('bytes=90-200', 100), { ok: true, range: { start: 90, end: 99 } })
  assert.deepEqual(parseByteRange('bytes=-500', 100), { ok: true, range: { start: 0, end: 99 } })
  for (const bad of ['bytes=100-', 'bytes=9-2', 'bytes=abc', 'items=0-1', 'bytes=-0', 'bytes=-', 'bytes=0-1,2-3']) {
    assert.equal(parseByteRange(bad, 100).ok, false, bad)
  }
  assert.equal(parseByteRange('bytes=0-', 0).ok, false)
})

test('same-origin protocol response supports HEAD, Range, streaming and error statuses', async () => {
  const root = tempRoot()
  try {
    const body = Buffer.from('abcdefghij')
    const file = fixtureFile('config.json', body)
    const manifest = fixtureManifest([file])
    const modelDir = path.join(root, manifest.modelId)
    fs.mkdirSync(modelDir, { recursive: true })
    fs.writeFileSync(path.join(modelDir, 'config.json'), body)
    const pathname = `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/config.json`

    const full = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'GET' }),
      pathname,
      modelsRoot: root,
      manifest,
    })
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(full.headers.get('content-length'), String(body.length))
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.equal(full.headers.get('cache-control'), 'no-store')
    assert.equal(await full.text(), 'abcdefghij')

    const head = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'HEAD' }),
      pathname,
      modelsRoot: root,
      manifest,
    })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(body.length))
    assert.equal(await head.text(), '')

    const ranged = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'GET', headers: { range: 'bytes=2-5' } }),
      pathname,
      modelsRoot: root,
      manifest,
    })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.headers.get('content-range'), 'bytes 2-5/10')
    assert.equal(ranged.headers.get('content-length'), '4')
    assert.equal(await ranged.text(), 'cdef')

    const badRange = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'GET', headers: { range: 'bytes=50-60' } }),
      pathname,
      modelsRoot: root,
      manifest,
    })
    assert.equal(badRange.status, 416)
    assert.equal(badRange.headers.get('content-range'), 'bytes */10')

    const post = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'POST' }),
      pathname,
      modelsRoot: root,
      manifest,
    })
    assert.equal(post.status, 405)

    const missing = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'GET' }),
      pathname: `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/other.json`,
      modelsRoot: root,
      manifest,
    })
    assert.equal(missing.status, 404)

    const traversal = await buildVoiceModelResponse({
      request: new Request(`https://icode.test${pathname}`, { method: 'GET' }),
      pathname: `${VOICE_MODEL_ROUTE_PREFIX}${manifest.modelId}/../config.json`,
      modelsRoot: root,
      manifest,
    })
    assert.equal(traversal.status, 400)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('packaging ships the voice module but never the model binaries', () => {
  const builder = require('./electron-builder.cjs')
  assert.ok(builder.files.includes('voice-models.cjs'))
  assert.ok(!builder.files.some((entry) => /whisper-base|\.onnx|voice-models\//.test(entry)))
  assert.match(builder.mac.extendInfo.NSMicrophoneUsageDescription, /microphone/u)
})

test('media permission helpers allow only audio-only microphone requests', () => {
  assert.equal(mediaPermissionRequestAllowed('media', { mediaTypes: ['audio'] }), true)
  assert.equal(mediaPermissionRequestAllowed('media', { mediaTypes: ['video'] }), false)
  assert.equal(mediaPermissionRequestAllowed('media', { mediaTypes: ['audio', 'video'] }), false)
  assert.equal(mediaPermissionRequestAllowed('media', { mediaTypes: [] }), false)
  assert.equal(mediaPermissionRequestAllowed('media', {}), false)
  assert.equal(mediaPermissionRequestAllowed('notifications', {}), true)
  assert.equal(mediaPermissionRequestAllowed('clipboard-read', {}), true)
  assert.equal(mediaPermissionRequestAllowed('display-capture', { mediaTypes: ['video'] }), true)

  assert.equal(mediaPermissionCheckAllowed('media', { mediaType: 'audio' }), true)
  assert.equal(mediaPermissionCheckAllowed('media', { mediaType: 'video' }), false)
  assert.equal(mediaPermissionCheckAllowed('media', { mediaType: 'unknown' }), false)
  assert.equal(mediaPermissionCheckAllowed('media', {}), false)
  assert.equal(mediaPermissionCheckAllowed('notifications', {}), true)
})
