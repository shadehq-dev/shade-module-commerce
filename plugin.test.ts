import { validatePlugin } from '@shadecms/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import commerce from './plugin'

describe('commerce manifest', () => {
  it('passes the loader checks ', () => {
    expect(() => validatePlugin(commerce)).not.toThrow()
  })
})
