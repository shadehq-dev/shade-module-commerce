import { callAccountRoute, type AccountCallOptions } from '@shadestack/client/account'
import type { CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartCodeInput, CartView, CartViewQuery, MyOrders, MyOrdersQuery, OrderStatus, OrderStatusQuery, Product, ProductQuery } from './types.ts'

/*
 * One typed function per visitor route of the shop (`/api/v1/account/commerce/*`), each a thin wrapper around the
 * kit's `callAccountRoute`: the visitor's cookies, `ShadeApiError` for an answer that isn't 2xx. They run in the
 * browser and on a server (the product and an empty cart are public; a server passes `baseUrl: SHADE_API_URL`).
 */

/** What every route function passes on to `callAccountRoute`. */
export type RouteOptions = Pick<AccountCallOptions, 'baseUrl' | 'fetch' | 'headers' | 'signal'>

const PLUGIN = 'commerce'

/** A cart with its lines and totals: `GET /cart/view`. */
export const viewCart = (query: CartViewQuery, options: RouteOptions = {}): Promise<CartView> =>
  callAccountRoute<CartView>(PLUGIN, '/cart/view', { ...options, query: { ...query } })

/** Adds to a cart, a new one when it has none yet: `POST /cart/add`. */
export const addToCart = (input: CartChangeInput, options: RouteOptions = {}): Promise<CartChangeAnswer> =>
  callAccountRoute<CartChangeAnswer>(PLUGIN, '/cart/add', { ...options, method: 'POST', body: input })

/** Sets how many of a SKU a cart holds, 0 removing it: `POST /cart/set`. */
export const setCartQuantity = (input: CartChangeInput, options: RouteOptions = {}): Promise<CartChangeAnswer> =>
  callAccountRoute<CartChangeAnswer>(PLUGIN, '/cart/set', { ...options, method: 'POST', body: input })

/** Puts a discount code in a cart, or takes it out with `''`: `POST /cart/code`. */
export const setCartCode = (input: CartCodeInput, options: RouteOptions = {}): Promise<CartCodeAnswer> =>
  callAccountRoute<CartCodeAnswer>(PLUGIN, '/cart/code', { ...options, method: 'POST', body: input })

/**
 * Places the cart's order and gives the address to pay at: `POST /cart/checkout`. `idempotencyKey` is one attempt's:
 * the same key on every retry of it, so a retry gets the same order (`createCart`'s `checkout` keeps it for you).
 */
export const checkoutCart = (input: CartCheckoutInput, options: RouteOptions & { idempotencyKey: string }): Promise<CartCheckoutAnswer> =>
  callAccountRoute<CartCheckoutAnswer>(PLUGIN, '/cart/checkout', { ...options, method: 'POST', body: input })

/** A published product's variants with their prices and whether they can be bought now: `GET /product`. */
export const getProduct = (query: ProductQuery, options: RouteOptions = {}): Promise<Product> =>
  callAccountRoute<Product>(PLUGIN, '/product', { ...options, query: { ...query } })

/**
 * An order's number, status and tracking: `GET /order-status`. Public, for whoever holds the order's id; SHADE also
 * tells its changes as server-sent events at the same address (`createOrderStatus` follows them for you).
 */
export const getOrderStatus = (query: OrderStatusQuery, options: RouteOptions = {}): Promise<OrderStatus> =>
  callAccountRoute<OrderStatus>(PLUGIN, '/order-status', { ...options, query: { ...query } })

/** The signed-in visitor's own orders, newest first: `GET /my/orders`. 401 for a visitor who isn't signed in. */
export const getMyOrders = (query: MyOrdersQuery = {}, options: RouteOptions = {}): Promise<MyOrders> =>
  callAccountRoute<MyOrders>(PLUGIN, '/my/orders', { ...options, query: { ...query } })

/** A visitor route's address, as `callAccountRoute` makes it: where its server-sent events are listened to. */
export function routeAddress(path: string, query: Readonly<Record<string, string>>, options: Pick<RouteOptions, 'baseUrl'> = {}): string {
  const search = new URLSearchParams(query)
  return `${(options.baseUrl ?? '').replace(/\/+$/, '')}/api/v1/account/${PLUGIN}${path}${search.size ? `?${search}` : ''}`
}
