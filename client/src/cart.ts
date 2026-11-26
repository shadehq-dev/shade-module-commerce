import { ShadeApiError } from '@shadestack/client'
import { announceKept, keptStorage, listenKept, readKept, writeKept, type KeptChange, type KeptStorage } from '@shadestack/client/kept'
import { createStore, type Store, type StoreState } from '@shadestack/client/store'
import { inBrowser, isKeptId, randomId } from './browser.ts'
import { shopError, type ShopError } from './errors.ts'
import { ORDER_KEPT_NAME } from './orders.ts'
import { addToCart, checkoutCart, setCartCode, setCartQuantity, viewCart, type RouteOptions } from './routes.ts'
import type { CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartView, ShippingCountry } from './types.ts'

/*
 * A visitor's cart, framework-free: its state and the actions that change it, made per use (`createCart()`), never
 * a module's, so on a server one visitor's cart can't reach another's page. The cart lives on SHADE; the browser
 * keeps only its id, in local storage under `shade.kept.cart`, the key the shop's starter components keep it under,
 * so a site that mixes them and pages of its own has one cart. A change of the id is told to the page's islands
 * (`shade:kept`) and heard back from them and from other tabs. The browser's storage and events are touched only in
 * a browser, and only once an action runs.
 */

/** The kept state's name: `shade.kept.cart` in local storage. A contract with the starter components. */
export const CART_KEPT_NAME = 'cart'

/** Where the cart's totals are worked out for: the delivery country and a business's VAT number. */
export interface CartDelivery {
  country?: ShippingCountry
  vatNumber?: string
}

export interface CartData {
  /** The cart's id as the browser keeps it; `''` while there is none. */
  id: string
  /** The cart as last shown; null before `load`, and after checkout. */
  view: CartView | null
  delivery: CartDelivery
}

export type CartState = StoreState<CartData, ShopError>

export interface CartOptions extends RouteOptions, CartDelivery {
  /** The page's language, for the cart's words and amounts and the payment page (two letters at checkout: `nl`). */
  locale?: string
  /** Where the id is kept: the browser's local storage by default; null keeps it in memory only. */
  storage?: KeptStorage | null
}

/** The checkout form's fields: everything checkout takes but the cart and the language, which the cart adds. */
export type CheckoutForm = Omit<CartCheckoutInput, 'cart' | 'locale'>

export interface Cart {
  store: Store<CartState>
  /** Reads the kept id (once) and shows the cart: an empty one, with the shop's countries and terms, when there is none. */
  load: () => Promise<CartView>
  /** Adds `quantity` (1) of a SKU, starting a cart when there is none, and shows it. */
  add: (sku: string, quantity?: number) => Promise<CartView>
  /** Sets how many of a SKU the cart holds (0 removes it), and shows it. */
  set: (sku: string, quantity: number) => Promise<CartView>
  remove: (sku: string) => Promise<CartView>
  /** Puts a discount code in (`''` takes it out), shows the cart, and answers whether it applies and why not. */
  setCode: (code: string) => Promise<CartCodeAnswer>
  /** Works the totals out for another delivery country or VAT number, and shows the cart. */
  setDelivery: (delivery: CartDelivery) => Promise<CartView>
  /**
   * Places the order and answers where to pay (`pay`, to send the browser to). One attempt keeps its idempotency key
   * through its retries (no answer, 5xx, 429), so a retry never places a second order; a success, a refusal or a
   * changed form ends the attempt. After a success the browser's cart is empty and it keeps the order's id
   * (`shade.kept.order`) for the order page.
   */
  checkout: (form: CheckoutForm) => Promise<CartCheckoutAnswer>
  /** Stops hearing other islands and tabs. */
  stop: () => void
}

/**
 * Whether SHADE refused the attempt itself (4xx): it keeps that answer for the key, so a retry with it would get the
 * same refusal. Not 429 (too many tries, it ran nothing) nor the 409 of an attempt still running (its order may come).
 */
const refused = (error: unknown) => error instanceof ShadeApiError && error.status >= 400 && error.status < 500 && error.status !== 429 && error.key !== 'api.errors.idempotencyKeyRunning'

export function createCart(options: CartOptions = {}): Cart {
  const { locale, storage: givenStorage, country, vatNumber, ...route } = options
  const from = `commerce-cart:${randomId()}`
  const delivery: CartDelivery = { ...(country ? { country } : {}), ...(vatNumber ? { vatNumber } : {}) }
  const { store, update } = createStore<CartState>({ status: 'idle', data: { id: '', view: null, delivery }, error: null })
  const data = () => store.getSnapshot().data
  const patch = (change: Partial<CartData>) => update(state => ({ ...state, data: { ...state.data, ...change } }))
  const storage = () => (givenStorage !== undefined ? givenStorage : inBrowser() ? keptStorage() : null)

  let started = false
  let stopListening = () => {}
  /** Actions on their way: the state is idle again once none is. */
  let running = 0
  /** Which view is the latest asked for: an older answer that comes later is dropped. */
  let views = 0
  /**
   * The checkout attempt: its idempotency key and what it sends, until it succeeds or is refused. SHADE refuses a key
   * sent again with another body, so a changed form is a new attempt.
   */
  let attempt: { key: string, sent: string } | null = null

  const heard = (change: KeptChange) => {
    if (change.name !== CART_KEPT_NAME || change.from === from || !isKeptId(change.value) || change.value === data().id) return
    patch({ id: change.value })
    // Shown again only when it was shown; how that went is in the state.
    if (data().view) show().catch(() => {})
  }

  const start = () => {
    if (started) return
    started = true
    const kept = readKept(storage(), CART_KEPT_NAME)
    if (kept && isKeptId(kept.value)) patch({ id: kept.value })
    if (inBrowser()) stopListening = listenKept(heard, { tabs: true })
  }

  const keepId = (id: string) => {
    if (id === data().id) return
    patch({ id })
    writeKept(storage(), CART_KEPT_NAME, id)
    announceKept({ name: CART_KEPT_NAME, type: 'text', value: id, from })
  }

  const run = async <T>(status: 'loading' | 'saving', work: () => Promise<T>): Promise<T> => {
    start()
    running++
    update(state => ({ ...state, status, error: null }))
    try {
      const result = await work()
      running--
      if (!running) update(state => (state.status === 'error' ? state : { ...state, status: 'idle' }))
      return result
    } catch (error) {
      running--
      update(state => ({ ...state, status: 'error', error: shopError(error) }))
      throw error
    }
  }

  const show = async (): Promise<CartView> => {
    const turn = ++views
    const { id, delivery: where } = data()
    const view = await viewCart({ cart: id, ...where, ...(locale ? { locale } : {}) }, route)
    if (turn === views) patch({ view })
    return view
  }

  const change = (path: 'add' | 'set', sku: string, quantity: number) => run('saving', async () => {
    const answer = await (path === 'add' ? addToCart : setCartQuantity)({ cart: data().id, sku, quantity }, route)
    keepId(answer.id)
    return show()
  })

  return {
    store,
    load: () => run('loading', show),
    add: (sku, quantity = 1) => change('add', sku, quantity),
    set: (sku, quantity) => change('set', sku, quantity),
    remove: sku => change('set', sku, 0),
    setCode: code => run('saving', async () => {
      const answer = await setCartCode({ cart: data().id, code, ...(locale ? { locale } : {}) }, route)
      await show()
      return answer
    }),
    setDelivery: next => run('loading', () => {
      patch({ delivery: { ...(next.country ? { country: next.country } : {}), ...(next.vatNumber ? { vatNumber: next.vatNumber } : {}) } })
      return show()
    }),
    checkout: form => run('saving', async () => {
      const input = { ...form, cart: data().id, ...(locale ? { locale } : {}) }
      const sent = JSON.stringify(input)
      if (attempt?.sent !== sent) attempt = { key: randomId(), sent }
      try {
        const answer = await checkoutCart(input, { ...route, idempotencyKey: attempt.key })
        attempt = null
        // The order for the order page, as the Cart starter keeps it; the cart is gone once its order is placed.
        writeKept(storage(), ORDER_KEPT_NAME, answer.order)
        announceKept({ name: ORDER_KEPT_NAME, type: 'text', value: answer.order, from })
        keepId('')
        views++
        patch({ view: null })
        return answer
      } catch (error) {
        if (refused(error)) attempt = null
        throw error
      }
    }),
    stop: () => {
      stopListening()
      stopListening = () => {}
    }
  }
}
