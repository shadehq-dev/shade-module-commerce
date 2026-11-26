import { ShadeApiError } from '@shadestack/client'
import { describe, expect, it } from 'vitest'
import { addToCart, checkoutCart, getMyOrders, getOrderStatus, getProduct, routeAddress, setCartCode, setCartQuantity, viewCart } from '../src/routes.ts'
import { CART, cartView, fakeFetch } from './testing/fixtures.ts'

describe('the route functions', () => {
  it('call the shop\'s visitor routes with the visitor\'s cookies, the query of what is set', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: cartView(CART) }))
    expect(await viewCart({ cart: CART, locale: 'nl', country: 'BE', vatNumber: undefined }, { fetch })).toEqual(cartView(CART))
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.url.pathname).toBe('/api/v1/account/commerce/cart/view')
    expect([...calls[0]!.url.searchParams]).toEqual([['cart', CART], ['locale', 'nl'], ['country', 'BE']])
    expect(calls[0]!.credentials).toBe('include')
  })

  it('post the changes as JSON', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: { id: CART, count: 1 } }))
    await addToCart({ cart: '', sku: 'MOK', quantity: 2 }, { fetch })
    await setCartQuantity({ cart: CART, sku: 'MOK', quantity: 0 }, { fetch })
    expect(calls.map(call => [call.method, call.url.pathname, call.body])).toEqual([
      ['POST', '/api/v1/account/commerce/cart/add', { cart: '', sku: 'MOK', quantity: 2 }],
      ['POST', '/api/v1/account/commerce/cart/set', { cart: CART, sku: 'MOK', quantity: 0 }]
    ])
  })

  it('send checkout\'s idempotency key, and pass the base address and headers on (a server)', async () => {
    const { fetch, calls } = fakeFetch(call => ({ body: call.url.pathname.endsWith('/checkout') ? { order: 'o', number: '2026-000001', pay: 'https://pay.test/1' } : { applied: true, message: '' } }))
    await checkoutCart({ cart: CART, fullName: 'Sam', email: 'sam@voorbeeld.test', line1: 'Dorpsstraat 1', postalCode: '1234 AB', city: 'Utrecht', country: 'NL' }, { fetch, idempotencyKey: 'attempt-1' })
    await setCartCode({ cart: CART, code: 'WELKOM' }, { fetch, baseUrl: 'https://api.voorbeeld.test/', headers: { cookie: 'shade_account.session=1' } })
    expect(calls[0]!.headers['idempotency-key']).toBe('attempt-1')
    expect(calls[1]!.url.href).toBe('https://api.voorbeeld.test/api/v1/account/commerce/cart/code')
    expect(calls[1]!.headers.cookie).toBe('shade_account.session=1')
  })

  it('read a product by its slug, and reject with ShadeApiError when SHADE refuses', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Product not found' } } }))
    const refused = getProduct({ slug: 'mok', locale: 'nl' }, { fetch })
    await expect(refused).rejects.toBeInstanceOf(ShadeApiError)
    await expect(refused).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(calls[0]!.url.pathname + calls[0]!.url.search).toBe('/api/v1/account/commerce/product?slug=mok&locale=nl')
  })

  it('read an order\'s status by its id, and a signed-in visitor\'s own orders', async () => {
    const { fetch, calls } = fakeFetch(call => ({ body: call.url.pathname.endsWith('/order-status') ? { number: '2026-000001', status: 'paid', tracking: null } : { orders: [] } }))
    expect(await getOrderStatus({ order: CART }, { fetch })).toEqual({ number: '2026-000001', status: 'paid', tracking: null })
    expect(await getMyOrders({}, { fetch })).toEqual({ orders: [] })
    await getMyOrders({ locale: 'en' }, { fetch })
    expect(calls.map(call => call.url.pathname + call.url.search)).toEqual([
      `/api/v1/account/commerce/order-status?order=${CART}`,
      '/api/v1/account/commerce/my/orders',
      '/api/v1/account/commerce/my/orders?locale=en'
    ])
  })

  it('give a route\'s address as callAccountRoute makes it, for its server-sent events', () => {
    expect(routeAddress('/order-status', { order: CART })).toBe(`/api/v1/account/commerce/order-status?order=${CART}`)
    expect(routeAddress('/order-status', { order: 'a b' }, { baseUrl: 'https://api.voorbeeld.test/' })).toBe('https://api.voorbeeld.test/api/v1/account/commerce/order-status?order=a+b')
  })
})
