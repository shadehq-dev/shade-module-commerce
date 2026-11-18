import { fileURLToPath } from 'node:url'
import { loadPlugins } from '@shadestack/plugin-sdk/testing'
import { checkComponent } from '@shadestack/plugin-website/sdk/testing'
import { beforeAll, describe, expect, it } from 'vitest'
import payments from '@shadestack/plugin-payments'
import plugin from '../../plugin.ts'
import { STARTERS } from '../../server/starters.ts'

// Each starter is a component the website editor takes as it is, with the starters it requires (review rendering 3):
// checked here, not first when an admin adds it.
describe('the starter components', () => {
  // Its data sources and visitor routes, which the starters read and call.
  beforeAll(async () => {
    // No database: the registry is all the check reads.
    await loadPlugins([plugin, payments], { db: undefined as never, migrate: false, pluginDirs: { [plugin.name]: fileURLToPath(new URL('../..', import.meta.url)), payments: fileURLToPath(new URL('../../../payments', import.meta.url)) } })
  })

  for (const starter of STARTERS) {
    it(`${starter.name} is a component the editor takes`, () => {
      expect(checkComponent(starter as never, { uses: STARTERS as never })).toEqual([])
    })
  }
})
