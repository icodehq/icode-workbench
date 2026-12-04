import { afterEach, describe, expect, it } from 'vitest'
import { apiPath, appBasePath } from './base'

describe('api base path', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/')
  })

  it('keeps API paths unchanged at the site root', () => {
    window.history.replaceState({}, '', '/')
    expect(appBasePath()).toBe('')
    expect(apiPath('/v1/hosts')).toBe('/v1/hosts')
  })

  it('prefixes API and WebSocket paths below a context path', () => {
    window.history.replaceState({}, '', '/icode/')
    expect(appBasePath()).toBe('/icode')
    expect(apiPath('/v1/ws-tickets')).toBe('/icode/v1/ws-tickets')
    expect(apiPath('/assets/app.js')).toBe('/assets/app.js')
  })
})
