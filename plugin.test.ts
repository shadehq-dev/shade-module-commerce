import { validatePlugin } from '../../platform/plugins'
import { describe, expect, it } from 'vitest'
import commerce from './plugin'

describe('commerce manifest', () => {
  it('passes the loader checks ', () => {
    expect(() => validatePlugin(commerce)).not.toThrow()
  })
})
