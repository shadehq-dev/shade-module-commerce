import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (language: string) => JSON.parse(readFileSync(join(root, 'locales', `${language}.json`), 'utf8')) as Record<string, unknown>

/** The dotted keys of a nested texts file. */
function keysOf(value: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(value).flatMap(([key, item]) => (item && typeof item === 'object' ? keysOf(item as Record<string, unknown>, `${prefix}${key}.`) : [`${prefix}${key}`]))
}

/** The `.ts` files of a folder, below it too. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => (statSync(join(dir, name)).isDirectory() ? sources(join(dir, name)) : name.endsWith('.ts') ? [join(dir, name)] : []))
}

describe('the plugin\'s locale files', () => {
  it('have the same keys in English and Dutch', () => {
    expect(keysOf(read('nl')).sort()).toEqual(keysOf(read('en')).sort())
  })

  it('hold every key the server code and the starters ask for', () => {
    const keys = new Set(keysOf(read('en')))
    const used = [...sources(join(root, 'server')), ...sources(join(root, 'shared'))].flatMap(file =>
      [...readFileSync(file, 'utf8').matchAll(/\b(?:t|words\.t|messages\.t)\(\s*'([a-zA-Z][a-zA-Z0-9.]*)'/g)].map(match => match[1]!))
    expect(used.length).toBeGreaterThan(100)
    expect(used.filter(key => !keys.has(key))).toEqual([])
  })

  it('leave no text unused', () => {
    const code = [...sources(join(root, 'server')), ...sources(join(root, 'shared'))].map(file => readFileSync(file, 'utf8')).join('\n')
    expect(keysOf(read('en')).filter(key => !key.startsWith('emails.') && !code.includes(`'${key}'`))).toEqual([])
  })
})
