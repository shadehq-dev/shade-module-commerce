import { describe, expect, it } from 'vitest'
import { assertTransition, canMove, ORDER_TRANSITIONS, sourcesOf } from '../../server/order-transitions.ts'

/* The one table of the moves an order's status may make (the service's functions all follow it). */
describe('order transitions', () => {
  it('allows the moves the shop makes', () => {
    const moves: [string, string][] = [
      ['awaiting-approval', 'pending'], ['awaiting-approval', 'cancelled'], ['awaiting-approval', 'expired'],
      ['pending', 'paid'], ['pending', 'failed'], ['pending', 'expired'], ['pending', 'cancelled'],
      ['expired', 'paid'], ['failed', 'paid'], ['cancelled', 'paid'],
      ['paid', 'fulfilled'], ['paid', 'refunded'], ['fulfilled', 'refunded']
    ]
    for (const [from, to] of moves) expect(canMove(from as never, to as never), `${from} → ${to}`).toBe(true)
    expect(Object.values(ORDER_TRANSITIONS).flat()).toHaveLength(moves.length)
  })

  it('refuses the rest, a shipped order going back to pending among them', () => {
    expect(() => assertTransition('fulfilled', 'pending')).toThrow('An order that is fulfilled cannot become pending')
    expect(() => assertTransition('refunded', 'paid')).toThrow()
    expect(() => assertTransition('paid', 'cancelled')).toThrow()
    expect(() => assertTransition('paid', 'paid')).toThrow()
    expect(() => assertTransition('pending', 'paid')).not.toThrow()
  })

  it('names the statuses an order may move to a status from', () => {
    expect(sourcesOf('paid').sort()).toEqual(['cancelled', 'expired', 'failed', 'pending'])
    expect(sourcesOf('failed')).toEqual(['pending'])
    expect(sourcesOf('pending')).toEqual(['awaiting-approval'])
  })
})
