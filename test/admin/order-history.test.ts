import { describe, expect, it } from 'vitest'
import { orderHistory } from '../../admin/order-history.ts'

const placed = '2026-11-12T13:03:00.000Z'
const paid = '2026-11-12T13:04:12.000Z'
const invoice = { id: 'a', number: '2026-0041', kind: 'invoice' as const, totalCents: 1995, createdAt: paid }
const credit = { id: 'b', number: '2026-0042', kind: 'credit' as const, totalCents: -500, createdAt: '2026-11-14T09:00:00.000Z' }

describe('an order’s history on the orders screen', () => {
  it('starts with the order placed, and says nothing more while it waits for payment', () => {
    expect(orderHistory({ status: 'pending', createdAt: placed, paidAt: null, invoices: [] })).toEqual([{ key: 'placed', kind: 'placed', at: placed }])
  })

  it('tells payment, invoice and refund in time order, the invoice made with its payment after it', () => {
    const history = orderHistory({ status: 'refunded', createdAt: placed, paidAt: paid, invoices: [credit, invoice] })
    expect(history.map(event => event.kind)).toEqual(['placed', 'paid', 'invoice', 'credit'])
    expect(history[3]).toMatchObject({ number: '2026-0042', totalCents: -500 })
  })

  it('ends with how it ended, without a time, when the order keeps none', () => {
    expect(orderHistory({ status: 'fulfilled', createdAt: placed, paidAt: paid, invoices: [invoice] }).at(-1)).toEqual({ key: 'fulfilled', kind: 'fulfilled' })
    expect(orderHistory({ status: 'expired', createdAt: placed, paidAt: null, invoices: [] }).map(event => event.kind)).toEqual(['placed', 'expired'])
  })
})
