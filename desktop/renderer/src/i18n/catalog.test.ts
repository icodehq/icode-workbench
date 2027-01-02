import { describe, expect, it } from 'vitest'
import { zhCN } from './catalog'

/**
 * Sidebar statuses and section chrome must never fall back to English in the
 * Chinese UI. The English source strings are keys; zh-CN carries each one.
 */
const SIDEBAR_STATUS_KEYS = [
  'Idle',
  'Stopped',
  'Finished',
  'Finished with errors',
  'Working',
  'Needs you',
  'Offline',
  'Online',
  'Running',
  'Starting',
  'Failed',
  'Unavailable',
  'Resumable',
  'Host restarted',
  'Monitoring background tasks',
  'Needs your input',
  'Stopped (exit {code})',
  'Primary',
  'Primary checkout',
  '1 running',
  '{count} running',
  '{count} sessions',
  '1 needs you',
  '{count} need you',
  '{count} needs you',
  '{count} working',
  '1 member',
  '{count} members',
  'Bots',
  'Projects',
  'New bot',
  'New group chat',
  'New folder',
  'New bot, group chat or folder',
  'Add project',
  'No bots yet',
  'No bots or group chats',
  'Loading bots',
  'Loading hosts',
  'Group chat',
  'Actions for {label}',
] as const

describe('sidebar status catalog', () => {
  it('translates every sidebar status and chrome string to zh-CN', () => {
    const missing = SIDEBAR_STATUS_KEYS.filter((key) => {
      const value = zhCN[key]
      return typeof value !== 'string' || value.trim() === '' || value === key
    })
    expect(missing).toEqual([])
  })

  it('keeps Chinese status wording free of the English status words', () => {
    for (const key of SIDEBAR_STATUS_KEYS) {
      const value = zhCN[key] ?? ''
      expect(value, key).not.toMatch(/\b(Idle|Stopped|Finished|Working|Running|PRIMARY|Primary)\b/u)
    }
    expect(zhCN['Idle']).toBe('空闲')
    expect(zhCN['Stopped']).toBe('已停止')
    expect(zhCN['Finished']).toBe('已完成')
    expect(zhCN['Working']).toBe('工作中')
    expect(zhCN['Needs you']).toBe('需要你')
    expect(zhCN['Primary']).toBe('主检出')
  })
})


describe('Bots sidebar layout catalog', () => {
  it('translates the synced-layout copy and sync error messages to zh-CN', () => {
    const keys = [
      'Folders can hold bots and group chats. Layout is synced with iCode.',
      'The sidebar layout changed elsewhere. Your latest change could not be saved.',
      'The sidebar layout change was rejected.',
      'The sidebar layout could not be updated.',
    ]
    for (const key of keys) {
      const value = zhCN[key]
      expect(typeof value, key).toBe('string')
      expect(value?.trim(), key).not.toBe('')
      expect(value, key).not.toBe(key)
    }
    expect(zhCN['Folders can hold bots and group chats. Layout is synced with iCode.'])
      .toBe('文件夹可以存放 Bot 和群聊。布局会与 iCode 同步。')
  })
})
