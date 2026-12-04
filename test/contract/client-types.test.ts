import { describe, expectTypeOf, it } from 'vitest'
import type * as z from 'zod'
import type * as client from '../../client/src/types.ts'
import type { CartAnswer, CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartCodeInput, CartViewQuery, MyOrdersAnswer, MyOrdersQuery, OrderStatusAnswer, ProductAnswer } from '../../shared/schema.ts'
import type { ShippingCountry } from '../../shared/countries.ts'

/*
 * The client package's types are the JSON forms of the schemas each route declares: what a frontend sends is
 * `z.input` of the route's input, what it gets back `z.output` of its answer. Checked by `pnpm typecheck` (these
 * are types only), so a route that changes its input or answer fails here, in the module's own pull request.
 */
describe('the client package\'s types', () => {
  it('are what the routes take', () => {
    expectTypeOf<client.ShippingCountry>().toEqualTypeOf<ShippingCountry>()
    expectTypeOf<client.CartViewQuery>().toEqualTypeOf<z.input<typeof CartViewQuery>>()
    expectTypeOf<client.CartCodeInput>().toEqualTypeOf<z.input<typeof CartCodeInput>>()
    expectTypeOf<client.CartCheckoutInput>().toEqualTypeOf<z.input<typeof CartCheckoutInput>>()
    expectTypeOf<client.MyOrdersQuery>().toEqualTypeOf<z.input<typeof MyOrdersQuery>>()
    // `GET /order-status` declares no query schema: it reads `order` itself (`server/routes.ts`).
    expectTypeOf<client.OrderStatusQuery>().toEqualTypeOf<{ order: string }>()
    // `quantity` is coerced (a form sends text), so its input is anything; the JSON a frontend sends is a number.
    expectTypeOf<Omit<client.CartChangeInput, 'quantity'>>().toEqualTypeOf<Omit<z.input<typeof CartChangeInput>, 'quantity'>>()
    expectTypeOf<NonNullable<client.CartChangeInput['quantity']>>().toEqualTypeOf<z.output<typeof CartChangeInput>['quantity']>()
  })

  it('are what the routes answer', () => {
    expectTypeOf<client.CartView>().toEqualTypeOf<z.output<typeof CartAnswer>>()
    expectTypeOf<client.CartChangeAnswer>().toEqualTypeOf<z.output<typeof CartChangeAnswer>>()
    expectTypeOf<client.CartCodeAnswer>().toEqualTypeOf<z.output<typeof CartCodeAnswer>>()
    expectTypeOf<client.CartCheckoutAnswer>().toEqualTypeOf<z.output<typeof CartCheckoutAnswer>>()
    expectTypeOf<client.Product>().toEqualTypeOf<z.output<typeof ProductAnswer>>()
    expectTypeOf<client.OrderStatus>().toEqualTypeOf<z.output<typeof OrderStatusAnswer>>()
    expectTypeOf<client.MyOrders>().toEqualTypeOf<z.output<typeof MyOrdersAnswer>>()
  })
})
