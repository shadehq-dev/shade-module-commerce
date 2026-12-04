# @shadestack/commerce-client

The shop's state and actions for any frontend, without the website module: typed functions for the commerce module's
visitor routes, and a visitor's cart, order page and own orders as stores. It works the same in Astro, Next, Nuxt, SvelteKit or a page with no
framework, since it has no framework of its own.

| This package | Fits the commerce module | Fits the frontend kit (`@shadestack/client`) |
|---|---|---|
| 0.2.0 | 0.2.0 | `^0.1.0` |

It is released with the commerce module, at the module's version. Its only dependency is the kit's client, as a peer:

```
pnpm add @shadestack/commerce-client @shadestack/client
```

The routes are SHADE's account API (`/api/v1/account/commerce/*`). A frontend reaches it on its own domain, where its
proxy sends `/api/v1/account/*` to SHADE, so the visitor's cookies stay first-party; `baseUrl` is for an API on another
address (a server calling SHADE directly with `SHADE_API_URL`).

## Route functions

One per visitor route, each a thin wrapper around the kit's `callAccountRoute`. They take the route's input and the
options `baseUrl`, `fetch`, `headers` and `signal`, and reject with `ShadeApiError` (`status`, `code`, `key`, `issues`)
for an answer that isn't 2xx.

| Function | Route |
|---|---|
| `getProduct({ slug, locale })` | `GET /product`: a product's variants, prices and whether they can be bought now |
| `viewCart({ cart, locale, country, vatNumber })` | `GET /cart/view`: a cart's lines and totals in the page's language |
| `addToCart({ cart, sku, quantity })` | `POST /cart/add`: a new cart when `cart` is `''` |
| `setCartQuantity({ cart, sku, quantity })` | `POST /cart/set`: 0 removes the line |
| `setCartCode({ cart, code, locale })` | `POST /cart/code`: `''` takes the code out |
| `checkoutCart(form, { idempotencyKey })` | `POST /cart/checkout`: the order and the address to pay at |
| `getOrderStatus({ order })` | `GET /order-status`: an order's number, status and tracking, for whoever holds its id |
| `getMyOrders({ locale })` | `GET /my/orders`: the signed-in visitor's own orders, newest first; 401 for anyone else |

A product page rendered on the server reads its product with `getProduct` and `baseUrl: SHADE_API_URL`. The cart
itself renders in the browser, where its id is.

## The cart

```ts
import { createCart } from '@shadestack/commerce-client'

const cart = createCart({ locale: 'nl' })
await cart.load()
await cart.add('MOK', 2)
const { pay } = await cart.checkout({ fullName, email, line1, houseNumber, postalCode, city, country: 'NL' })
location.assign(pay)
```

`createCart(options)` makes a cart per use, never a module's, so on a server one visitor's cart can't reach another's
page. Its options are the route functions' plus `locale` (two letters, for the words, the amounts and the payment page),
`country` and `vatNumber` (what the totals are worked out for) and `storage` (local storage by default; `null` keeps
the id in memory only). It gives `store` and its actions:

- `load()` shows the cart. Without one it shows an empty cart, which still holds the shop's countries and terms for
  the form.
- `add(sku, quantity = 1)`, `set(sku, quantity)` and `remove(sku)` change it and show it again; adding to no cart
  starts one.
- `setCode(code)` tries a discount code and answers `{ applied, message }`; `setDelivery({ country, vatNumber })`
  works the totals out again.
- `checkout(form)` places the order and answers `{ order, number, pay }`; send the browser to `pay`. Then the cart is
  empty, and the order's id is kept for the order page (`shade.kept.order`).
- `stop()` stops hearing the page's other islands and tabs.

The store's state is `{ status, data, error }`: `status` is `idle`, `loading`, `saving` or `error`; `data` is
`{ id, view, delivery }`, with `view` the cart as last shown (`null` before `load` and after checkout); `error` is
`{ status, code, key, message, issues }`, with `issues` the first problem per field (`{ email: '…' }`), to show beside
it, and `status` null when no answer came. Actions also reject with the error. The words are yours: pick them by `key`
(`commerce.errors.tooManyUnpaid`, `api.errors.maintenance`) or by `code` (`RATE_LIMITED`, `UNAVAILABLE`). The state is
replaced on every change, never changed in place.

### Checking out once

Checkout needs an idempotency key, and the cart keeps one per attempt. A retry after no answer, a 5xx, a 429, or a 409
saying the attempt is still running sends the same key, so it gets the order the first try may have placed instead of
a second one. A success, any other refusal (the same key would get the same refusal again) or a changed form starts a
new attempt. The key is kept in memory only: a reload starts a new attempt, and the shop's limit of three unpaid orders
per address bounds that.

### In a framework

The store follows one contract: `subscribe(listener)` tells the listener the state at once and after each change, and
returns the function that stops it; `getSnapshot()` gives the state. Svelte reads it as a store as it is:

```svelte
<script>
  import { createCart } from '@shadestack/commerce-client'
  const cart = createCart()
  const state = cart.store
  cart.load()
</script>
<p>{$state.data.view?.count ?? 0} items</p>
```

React:

```tsx
const [cart] = useState(() => createCart())
const state = useSyncExternalStore(cart.store.subscribe, cart.store.getSnapshot, cart.store.getServerSnapshot)
useEffect(() => {
  cart.load()
  return cart.stop
}, [cart])
```

Vue:

```ts
const cart = createCart()
const state = shallowRef(cart.store.getSnapshot())
onMounted(() => cart.load())
onScopeDispose(cart.store.subscribe(next => { state.value = next }))
onScopeDispose(cart.stop)
```

On a server a cart stays `idle` and touches no storage or page events, even when an action runs.

## The order page

```ts
import { createOrderStatus } from '@shadestack/commerce-client'

const order = createOrderStatus()
order.store.subscribe(({ data }) => render(data.order?.status))
await order.load()
```

`createOrderStatus(options)` shows the order the browser keeps under `shade.kept.order`, where `checkout` (and the
shop's Cart starter) keeps it, or the one given as `order` (the payment page sends the customer back with `?order=`
in the address). Its options are the route functions' plus `order` and `storage`. It gives `store` and:

- `load()` asks the order's status and answers it, or `null` when there is no order (no call is made then).
- `stop()` stops following the order and hearing the page's other islands and tabs.

Its state's `data` is `{ id, order }`, with `order` the route's answer `{ number, status, tracking }`: `status` is
`awaiting-approval`, `pending`, `paid`, `failed`, `expired`, `fulfilled`, `cancelled` or `refunded`, and `tracking`
is `{ carrier, number, url }` once the order is sent with a tracking number (`url` a known carrier's https page, else
null). `error` is as the cart's; an unknown order is a 404.

A payment provider often confirms a few seconds after the customer is back, and a shop that approves orders first
may approve one while the customer waits. So while the order is open (`awaiting-approval` or `pending`) it is
followed: it listens to the route's server-sent events (the kit's `listenForChanges`, with the visitor's cookies) and
asks again as soon as SHADE says the order changed, and every 30 seconds in case the page missed that or the browser
has no `EventSource`. An approved order goes on to `pending` and is followed on through its payment. It stops once
the order has settled, after a failed call (held in the state), or two minutes after `load`; `load()` again follows
it anew. When
another island or tab keeps another order, it shows that one (if it was loaded). On a server it asks only an order
it is given, once, and follows nothing.

## My orders

```ts
import { createMyOrders } from '@shadestack/commerce-client'

const mine = createMyOrders({ locale: 'en' })
await mine.load().catch(() => {})
const { data, error } = mine.store.getSnapshot()
if (error?.status === 401) showSignIn()
```

`createMyOrders(options)` lists a signed-in visitor's own orders: those placed with their account's address, newest
first (the newest 50). Its options are the route functions' plus `locale`, for the totals. `load()` answers the
orders; its state's `data` is `{ orders }`, each order `{ id, number, placed, status, total }` (`placed` an ISO date and
time, `total` written in the page's language), `null` before `load`. A visitor who isn't signed in gets a 401,
held in `error.status`: ask them to sign in.

## The kept ids: `shade.kept.cart` and `shade.kept.order`

The cart lives on SHADE; the browser keeps only its id. This is a contract between this package and the shop's
starter components (Add to cart and Cart, through the islands' runtime), so a site that mixes them with pages of its
own has one cart:

- The id is kept in local storage under `shade.kept.cart`, as JSON: a string, `""` when there is no cart.
- A change is told to the page with the `shade:kept` event on `window`, its `detail` being
  `{ name: 'cart', type: 'text', value: '<id>', from: '<who changed it>' }`. The cart hears the starters' changes the
  same way, and other tabs' through the `storage` event, and shows the cart again when it was shown.
- After checkout the id is `""` again.
- The placed order's id is kept the same way under `shade.kept.order` and told with
  `{ name: 'order', type: 'text', value: '<id>', from }`, as the Cart starter keeps it for Order status. The order
  page reads it from there, and hears a new one from the page's islands and from other tabs.

Renaming a key or the event breaks carts and order pages, so both sides test it: the kit (`@shadestack/client/kept`,
shared with the islands' runtime) and this package (`test/cart.test.ts`, `test/orders.test.ts`).

**No consent needed.** The ids are strictly necessary for what the visitor asked for: they exist only once they add
something to a cart or place an order, hold no personal data and are not sent anywhere but the shop. SHADE's consent categories are for
what modules load from elsewhere (an embedded map, a tracking pixel; decision 0017 point 6), and the commerce module
declares none: the ids are kept whatever the visitor chose in the banner, *Only necessary* included, as the starter
components keep them.

## Working on it

In the SHADE workspace, from this folder:

```
pnpm test       # its own tests: the stores against a fake fetch, storage and EventSource
pnpm typecheck
```

The module's own checks hold this package to the routes: `test/contract/client-types.test.ts` (in the module's
`pnpm typecheck`) checks that these types are the JSON forms of the schemas each route declares, and
`test/contract/client-routes.test.ts` (its Postgres tests) runs the route functions and the stores against the real
routes. `pnpm release:client plugins/commerce` at the workspace's root builds, packs and checks it (a dry run); the
module's release workflow publishes it with npm provenance.

## Licence

Apache-2.0, like SHADE: see the repository's `LICENSE` and `NOTICE`.
