import type { KeptStorage } from '@shadestack/client/kept'
import { vi } from 'vitest'

/** A browser as far as the stores need one: `window` and the page's events. Undone by `vi.unstubAllGlobals()`. */
export function inBrowser() {
  const page = new EventTarget()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page))
  vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page))
  vi.stubGlobal('dispatchEvent', page.dispatchEvent.bind(page))
  return page
}

/** The browser's `EventSource` as far as `listenForChanges` uses it: each one made, to tell a change on or check closed. */
export function fakeEventSource() {
  const made: { url: string, withCredentials: boolean, closed: boolean, changed: () => void }[] = []
  class FakeEventSource extends EventTarget {
    constructor(url: string, init?: EventSourceInit) {
      super()
      const source = { url, withCredentials: init?.withCredentials ?? false, closed: false, changed: () => void this.dispatchEvent(new Event('changed')) }
      made.push(source)
      this.close = () => void (source.closed = true)
    }

    close: () => void
  }
  vi.stubGlobal('EventSource', FakeEventSource)
  return made
}

/** One call the fake fetch got: method, path with its query, headers and the JSON body. */
export interface Call {
  method: string
  url: URL
  headers: Record<string, string>
  body: unknown
  credentials: RequestCredentials | undefined
}

/** An answer: a status (200) and a JSON body, or a thrown error (no answer at all). */
export type Answer = { status?: number, body?: unknown } | Error

/**
 * A fetch that records each call and answers by `answer(call)`. Addresses are read against `https://site.test` when
 * they have no origin of their own (the frontend's own, `baseUrl: ''`).
 */
export function fakeFetch(answer: (call: Call) => Answer | Promise<Answer>) {
  const calls: Call[] = []
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const call: Call = {
      method: init.method ?? 'GET',
      url: new URL(String(input), 'https://site.test'),
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
      credentials: init.credentials
    }
    calls.push(call)
    const answered = await answer(call)
    if (answered instanceof Error) throw answered
    return new Response(answered.body === undefined ? '' : JSON.stringify(answered.body), { status: answered.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

/** A storage in memory, as local storage holds it (JSON text by key). */
export function memoryStorage(): { kept: Map<string, string>, storage: KeptStorage } {
  const kept = new Map<string, string>()
  return { kept, storage: { getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) } }
}

export const CART = '0b6f6a8e-6a4f-4c1e-9f41-3f0d2a5f7c11'
export const OTHER_CART = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'

/** A cart view as `GET /cart/view` answers it, with `count` items. */
export function cartView(id: string, count = 0) {
  return {
    id,
    count,
    lines: count ? [{ sku: 'MOK', title: 'Mok', quantity: count, amount: '€ 12,50' }] : [],
    discounts: [],
    code: '',
    codeMessage: '',
    subtotal: '€ 0,00',
    shipping: '€ 4,95',
    total: '€ 4,95',
    vat: [],
    reverseCharge: false,
    countries: [{ code: 'NL', name: 'Nederland' }],
    businessCustomers: true,
    requireTerms: false,
    termsText: ''
  }
}
