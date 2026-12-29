import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botFileMediaPath, botImagePreviewPath, createBotFileSource, listBotFiles, readBotFile } from './bot-files'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const listing = {
  path: 'notes',
  entries: [
    { name: 'report.md', path: 'notes/report.md', kind: 'file', size: 12 },
    { name: 'archive', path: 'notes/archive', kind: 'directory' },
  ],
  truncated: false,
}

const content = {
  path: 'notes/report.md',
  data: '# Report\n',
  size: 9,
  etag: 'etag-1',
  binary: false,
  tooLarge: false,
  missingTrailingNewline: false,
}

describe('bot file api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists a directory inside the Bot workspace with its options', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, listing))
    const result = await listBotFiles('host/one', 'bot/two', 'notes', {
      hideDotfiles: true,
      sort: 'name',
      direction: 'asc',
      offset: 100,
      limit: 50,
    })
    expect(result.entries).toHaveLength(2)
    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toContain('/v1/hosts/host%2Fone/bots/bot%2Ftwo/files?')
    expect(url).toContain('path=notes')
    expect(url).toContain('hideDotfiles=true')
    expect(url).toContain('sort=name')
    expect(url).toContain('direction=asc')
    expect(url).toContain('offset=100')
    expect(url).toContain('limit=50')
  })

  it('lists the workspace root without a path query', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...listing, path: '', entries: [] }))
    await listBotFiles('hst_1', 'bot_nova', '')
    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toMatch(/\/v1\/hosts\/hst_1\/bots\/bot_nova\/files$/)
  })

  it('reads a file inside the Bot workspace', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, content))
    const result = await readBotFile('hst_1', 'bot_nova', 'notes/report.md')
    expect(result.data).toBe('# Report\n')
    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toContain('/v1/hosts/hst_1/bots/bot_nova/file?path=notes%2Freport.md')
  })

  it('builds a preview URL for raster images', () => {
    const url = botImagePreviewPath('hst_1', 'bot_nova', 'notes/plot.png', 'etag-1')
    expect(url).toContain('/v1/hosts/hst_1/bots/bot_nova/file/preview?')
    expect(url).toContain('path=notes%2Fplot.png')
    expect(url).toContain('v=etag-1')
  })

  it('builds a ranged media URL and exposes it on the file source', () => {
    const url = botFileMediaPath('hst/1', 'bot/two', 'clips/demo clip.mp4', 'v 1')
    expect(url).toContain('/v1/hosts/hst%2F1/bots/bot%2Ftwo/file/media?')
    expect(url).toContain('path=clips%2Fdemo+clip.mp4')
    expect(url).toContain('v=v+1')
    const source = createBotFileSource('hst_1', 'bot_nova')
    expect(source.mediaPath?.('clips/demo.mp4', 'etag')).toContain('/v1/hosts/hst_1/bots/bot_nova/file/media?')
  })
})
