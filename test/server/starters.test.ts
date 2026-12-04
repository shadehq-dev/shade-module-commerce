import { fileURLToPath } from 'node:url'
import { loadModules } from '@shadestack/module-sdk/testing'
import { checkComponent } from '@shadestack/module-website/sdk/testing'
import { beforeAll, describe, expect, it } from 'vitest'
import payments from '@shadestack/module-payments'
import plugin from '../../module.ts'
import { SHARED_STATES, STARTERS } from '../../server/starters.ts'

// Each starter is a component the website editor takes as it is, with the starters it requires (review rendering 3):
// checked here, not first when an admin adds it.
describe('the starter components', () => {
  // Its data sources and visitor routes, which the starters read and call.
  beforeAll(async () => {
    // No database: the registry is all the check reads.
    await loadModules([plugin, payments], { db: undefined as never, migrate: false, moduleDirs: { [plugin.name]: fileURLToPath(new URL('../..', import.meta.url)), payments: fileURLToPath(new URL('../../../payments', import.meta.url)) } })
  })

  for (const starter of STARTERS) {
    it(`${starter.name} is a component the editor takes`, () => {
      expect(checkComponent(starter as never, { uses: STARTERS as never })).toEqual([])
    })
  }

  it('the cart shares what a lookup block fills in for the session only, and forgets it when the order is placed', () => {
    const cart = STARTERS.find(starter => starter.name === 'commerce-cart')!
    const island = (cart.component.tree.nodes as { state: Record<string, { kept?: unknown }> }[])[0]!
    expect(SHARED_STATES.map(state => [state, island.state[state]?.kept])).toEqual(SHARED_STATES.map(state => [state, 'session']))
    // The lasting kinds stay the cart's and the order's ids only.
    expect(Object.entries(island.state).filter(([, declared]) => declared.kept === true).map(([name]) => name)).toEqual(['cart', 'order'])
    const cleared = JSON.stringify(cart.component.tree).match(/"action":"setState","state":"(?:addr|biz)\w+","value":\{"type":"literal","value":""\}/g) ?? []
    expect(cleared).toHaveLength(SHARED_STATES.length)
  })
})
