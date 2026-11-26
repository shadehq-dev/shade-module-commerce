import { keptStorage, listenKept, readKept, type KeptChange, type KeptStorage } from '@shadestack/client/kept'
import { listenForChanges } from '@shadestack/client/live'
import { createStore, type Store, type StoreState } from '@shadestack/client/store'
import { inBrowser, isKeptId } from './browser.ts'
import { shopError, type ShopError } from './errors.ts'
import { getMyOrders, getOrderStatus, routeAddress, type RouteOptions } from './routes.ts'
import type { MyOrder, OrderStatus } from './types.ts'

/*
 * A visitor's orders, framework-free, as the shop's Order status and My orders starter components show them:
 * - `createOrderStatus` is the order page's: the order the browser keeps under `shade.kept.order` (the cart's checkout
 *   keeps it there, the starter Cart too), or one it is given. While it is open (awaiting the shop's approval, or its
 *   payment being processed) it is followed: asked again as soon as SHADE says it changed (the route's server-sent
 *   events) and every 30 seconds in case the page missed that (or the browser has no `EventSource`), for two minutes at
 *   most.
 * - `createMyOrders` is the account page's: a signed-in visitor's own orders.
 * Both are made per use, never a module's, and touch the browser's storage, events and timers only in a browser.
 */

/** The kept state's name: `shade.kept.order` in local storage. A contract with the starter components. */
export const ORDER_KEPT_NAME = 'order'

/** The statuses an order is followed in: it has yet to settle (paid, failed, expired and the rest). */
const OPEN_STATUSES: ReadonlySet<string> = new Set(['awaiting-approval', 'pending'])

/** How often an open order is asked again when no change was heard: the Order status starter's `repeat.every`. */
const FOLLOW_EVERY_MS = 30_000
/** How long after `load` an open order is followed: the islands' longest repeat (`@shadestack/tree`'s `MAX_REPEAT_MS`). */
const FOLLOW_FOR_MS = 120_000

export interface OrderStatusData {
  /** The order's id: the one given, else the one the browser keeps; `''` while there is none. */
  id: string
  /** The order as last asked; null before `load`, and while there is no order. */
  order: OrderStatus | null
}

export type OrderStatusState = StoreState<OrderStatusData, ShopError>

export interface OrderStatusOptions extends RouteOptions {
  /**
   * The order to show (from the payment page's return address: `?order=`). Without one, the order the browser keeps,
   * followed when another island or tab keeps another.
   */
  order?: string
  /** Where the kept order is read: the browser's local storage by default; null reads none. */
  storage?: KeptStorage | null
}

export interface OrderStatusStore {
  store: Store<OrderStatusState>
  /** Reads the kept order (once) and asks its status; follows it while it is open (`awaiting-approval` or `pending`). Null when there is no order. */
  load: () => Promise<OrderStatus | null>
  /** Stops following the order and hearing other islands and tabs. */
  stop: () => void
}

export function createOrderStatus(options: OrderStatusOptions = {}): OrderStatusStore {
  const { order: given, storage: givenStorage, ...route } = options
  const { store, update } = createStore<OrderStatusState>({ status: 'idle', data: { id: given ?? '', order: null }, error: null })
  const data = () => store.getSnapshot().data
  const patch = (change: Partial<OrderStatusData>) => update(state => ({ ...state, data: { ...state.data, ...change } }))
  const failed = (error: unknown) => update(state => ({ ...state, status: 'error', error: shopError(error) }))
  const storage = () => (givenStorage !== undefined ? givenStorage : inBrowser() ? keptStorage() : null)

  let started = false
  let loaded = false
  let stopKept = () => {}
  /** Which answer is the latest asked for: an older one that comes later is dropped. */
  let asks = 0
  /** When `load` started following. */
  let since = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** The route's server-sent events, at the address listened to. */
  let listening: { address: string, stop: () => void } | null = null

  const unfollow = () => {
    clearTimeout(timer)
    timer = undefined
    listening?.stop()
    listening = null
  }

  /** After each answer: again in a while and at once on a change, while the order is open. */
  const follow = () => {
    clearTimeout(timer)
    const { id, order } = data()
    if (!inBrowser() || !order || !OPEN_STATUSES.has(order.status) || Date.now() - since + FOLLOW_EVERY_MS > FOLLOW_FOR_MS) return unfollow()
    timer = setTimeout(again, FOLLOW_EVERY_MS)
    const address = routeAddress('/order-status', { order: id }, route)
    if (listening?.address === address) return
    listening?.stop()
    listening = { address, stop: listenForChanges(address, again) }
  }

  const ask = async (): Promise<OrderStatus | null> => {
    const turn = ++asks
    const { id } = data()
    const order = id ? await getOrderStatus({ order: id }, route) : null
    if (turn === asks) {
      patch({ order })
      follow()
    }
    return order
  }

  /** Asked again while following: how it went is in the state; a failure ends the following, as the starter's does. */
  const again = () => {
    clearTimeout(timer)
    ask().then(
      () => update(state => (state.status === 'error' ? { ...state, status: 'idle', error: null } : state)),
      (error: unknown) => {
        unfollow()
        failed(error)
      }
    )
  }

  const load = async (): Promise<OrderStatus | null> => {
    start()
    loaded = true
    since = Date.now()
    update(state => ({ ...state, status: 'loading', error: null }))
    try {
      const order = await ask()
      update(state => ({ ...state, status: 'idle' }))
      return order
    } catch (error) {
      unfollow()
      failed(error)
      throw error
    }
  }

  const heard = (change: KeptChange) => {
    if (change.name !== ORDER_KEPT_NAME || !isKeptId(change.value) || change.value === data().id) return
    unfollow()
    asks++
    patch({ id: change.value, order: null })
    // Asked again only when it was asked; how that went is in the state.
    if (loaded) load().catch(() => {})
  }

  const start = () => {
    if (started) return
    started = true
    if (given !== undefined) return
    const kept = readKept(storage(), ORDER_KEPT_NAME)
    if (kept && isKeptId(kept.value)) patch({ id: kept.value })
    if (inBrowser()) stopKept = listenKept(heard, { tabs: true })
  }

  return {
    store,
    load,
    stop: () => {
      unfollow()
      stopKept()
      stopKept = () => {}
    }
  }
}

export interface MyOrdersData {
  /** The orders as last loaded; null before `load`. */
  orders: MyOrder[] | null
}

export type MyOrdersState = StoreState<MyOrdersData, ShopError>

export interface MyOrdersOptions extends RouteOptions {
  /** The page's language, for the totals. */
  locale?: string
}

export interface MyOrdersStore {
  store: Store<MyOrdersState>
  /** Loads the signed-in visitor's orders; rejects with a 401 (`error.status`) for a visitor who isn't signed in. */
  load: () => Promise<MyOrder[]>
}

export function createMyOrders(options: MyOrdersOptions = {}): MyOrdersStore {
  const { locale, ...route } = options
  const { store, update } = createStore<MyOrdersState>({ status: 'idle', data: { orders: null }, error: null })
  let asks = 0
  return {
    store,
    load: async () => {
      const turn = ++asks
      update(state => ({ ...state, status: 'loading', error: null }))
      try {
        const { orders } = await getMyOrders(locale ? { locale } : {}, route)
        if (turn === asks) update(() => ({ status: 'idle', data: { orders }, error: null }))
        return orders
      } catch (error) {
        if (turn === asks) update(state => ({ ...state, status: 'error', error: shopError(error) }))
        throw error
      }
    }
  }
}
