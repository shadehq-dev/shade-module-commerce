import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import commerce from './plugin'

describe('commerce manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(commerce)).not.toThrow()
  })

  it('has its texts in English and Dutch: admin texts, labels of its blocks and collections, error messages', () => {
    expect(checkPluginTexts(commerce, fileURLToPath(new URL('.', import.meta.url)))).toEqual([])
  })
})
