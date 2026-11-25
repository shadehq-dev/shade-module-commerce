import { eq } from 'drizzle-orm'
import { actAsPlugin, inTransaction, listPublicEntries, messages, normalizeUuid, notFound, parseInput, readSiteSettings, validation, vatRatesAt, type DbOrTx, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { CartChangeInput, CartCheckoutInput, CartCodeInput, CartViewQuery, type CheckoutResult } from '../shared/schema.ts'
import { chargeOrder, isReverseCharge, normalizeVatNumber } from './eu-vat.ts'
import { applyPromotions } from './pricing.ts'
import { categoryIdOf, codePromotion, pricesNow, runningAutomatic } from './promotions.ts'
import { shippingFor } from '../shared/shipping.ts'
import { formatVatRate } from '../shared/format.ts'
import { formatMoney, multiplyMoney, scaleMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money.ts'
import { commerceCarts } from './commerce.sql.ts'
import { checkout, codeAsTyped } from './service.ts'
import { pageLocale, shopSettings, termsTextsOf, textFor } from './settings.ts'
import { getStockLevels, publishedVariants } from './stock.ts'

/*
 * The cart on the server (the shop's starter components, Dimitri, 29 October 2026): the browser keeps only the cart's
 * id (an island's kept state), the cart holds SKUs and quantities, and prices, totals and VAT are worked out here when
 * it is shown and again at checkout, in the visitor's language. Stock is held at checkout, as before. **Public**: a
 * cart's id is an unguessable uuid and a cart holds nothing personal; the routes are rate limited.
 */

/** The most lines one cart holds, and of one SKU. */
export const MAX_CART_LINES = 50
const MAX_QUANTITY = 99

type Line = { sku: string, quantity: number }

/** The cart with this id, or null for an empty, unknown or removed one. `lock`: `for update`, until the transaction ends. */
async function readCart(db: DbOrTx, id: string, options: { lock?: boolean } = {}): Promise<{ id: string, lines: Line[], code: string | null } | null> {
  const key = id ? normalizeUuid(id) : null
  if (!key) return null
  const query = db.select({ id: commerceCarts.id, lines: commerceCarts.lines, code: commerceCarts.code }).from(commerceCarts).where(eq(commerceCarts.id, key))
  const [row] = await (options.lock ? query.for('update') : query)
  return row ?? null
}

const countOf = (lines: readonly Line[]) => lines.reduce((sum, line) => sum + line.quantity, 0)

/**
 * Adds to a cart (`add`) or sets a line's quantity (0 removes it), making a new cart when the visitor has none (or one
 * that is gone). Only SKUs for sale (VALIDATION otherwise); at most 99 of one, and 50 lines.
 */
export async function changeCart(ctx: ServiceContext, raw: unknown, add: boolean): Promise<{ id: string, count: number }> {
  const input = parseInput(CartChangeInput, raw)
  if (input.quantity > 0 && !(await publishedVariants(ctx.db, [input.sku])).has(input.sku)) {
    throw validation('Invalid input', [{ path: 'sku', message: `"${input.sku}" is not for sale` }])
  }
  // Read and written under the cart's lock: two adds at the same moment (a double tap, two islands) take turns, so
  // neither writes over the other's line.
  return inTransaction(ctx, async ({ db: tx }) => {
    const current = await readCart(tx, input.cart, { lock: true })
    const before = current?.lines.find(line => line.sku === input.sku)?.quantity ?? 0
    const quantity = Math.min(MAX_QUANTITY, add ? before + input.quantity : input.quantity)
    // A line keeps its place; a new one goes last, and one set to 0 goes.
    const lines = before
      ? current!.lines.flatMap(line => (line.sku !== input.sku ? [line] : quantity > 0 ? [{ sku: line.sku, quantity }] : []))
      : [...(current?.lines ?? []), ...(quantity > 0 ? [{ sku: input.sku, quantity }] : [])]
    if (lines.length > MAX_CART_LINES) throw validation('Invalid input', [{ path: 'sku', message: `A cart holds at most ${MAX_CART_LINES} products` }])
    if (current) {
      await tx.update(commerceCarts).set({ lines, updatedAt: new Date() }).where(eq(commerceCarts.id, current.id))
      return { id: current.id, count: countOf(lines) }
    }
    const [created] = await tx.insert(commerceCarts).values({ lines }).returning({ id: commerceCarts.id })
    return { id: created!.id, count: countOf(lines) }
  })
}

/**
 * A cart as a page shows it, in its language: each line (products no longer for sale left out) with its amount, and the
 * totals with shipping and the VAT in them for the delivery country and VAT number given, as checkout will charge
 * them (decision 0018); the countries the shop ships to, and whether it asks for business details and the terms, with
 * the shop's terms text in the page's language.
 */
export async function viewCart(ctx: ServiceContext, raw: unknown, now = new Date()) {
  const query = parseInput(CartViewQuery, raw)
  const [language, words] = await Promise.all([pageLocale(ctx, query.locale), messages(ctx, query.locale)])
  const settings = await shopSettings(ctx)
  const cart = await readCart(ctx.db, query.cart)
  const variants = await publishedVariants(ctx.db, (cart?.lines ?? []).map(line => line.sku))
  const lines = (cart?.lines ?? []).flatMap(line => (variants.has(line.sku) ? [{ ...line, variant: variants.get(line.sku)! }] : []))
  const vatNumber = query.vatNumber ? normalizeVatNumber(query.vatNumber) : undefined
  // A country the shop does not ship to (the page's first choice, NL, when the shop leaves it out) shows the cart for
  // the shop's first country, which the country list then shows chosen; checkout refuses it.
  const country = settings.shipsTo.includes(query.country) ? query.country : settings.shipsTo[0]!
  const reverseCharge = isReverseCharge(settings, country, vatNumber)
  // The promotions running now and the cart's code (SH1), as checkout will apply them; a code that stopped working
  // since it was entered is left out, and the cart says so.
  const weight = lines.reduce((sum, line) => sum + line.variant.weightGrams * line.quantity, 0)
  const [automatic, codeRule] = await Promise.all([runningAutomatic(ctx.db, now), cart?.code ? codePromotion(ctx, cart.code, now) : null])
  const discounted = applyPromotions(
    lines.map(line => ({ sku: line.sku, categoryId: line.variant.categoryId, grossCents: multiplyMoney(eur(line.variant.priceCents), line.quantity).amount })),
    automatic,
    codeRule && cart?.code ? { rule: codeRule, code: cart.code } : null,
    goods => (lines.length ? shippingFor(goods, settings, country, weight) : 0)
  )
  const charged = chargeOrder(
    lines.map((line, at) => ({ unitCents: line.variant.priceCents, quantity: line.quantity, vatCategory: line.variant.vatCategory, discountCents: discounted.lineDiscounts[at]! })),
    discounted.shippingCents - discounted.shippingDiscountCents,
    { country, oss: settings.oss, reverseCharge, rates: await vatRatesAt(ctx, now) }
  )
  const refusal = cart?.code && !codeRule ? 'gone' : discounted.codeRefusal
  const listGross = lines.reduce((sum, line) => sum + multiplyMoney(eur(line.variant.priceCents), line.quantity).amount, 0)
  const listCharged = charged.lines.reduce((sum, line) => sum + line.totalCents, 0)
  const asCharged = (cents: number) => (listGross && listCharged !== listGross ? scaleMoney(eur(cents), listCharged, listGross).amount : cents)
  const countries = new Intl.DisplayNames([language], { type: 'region' })
  const free = words.t('cart.free')
  return {
    id: cart?.id ?? '',
    count: countOf(lines),
    lines: lines.map((line, at) => ({ sku: line.sku, title: line.variant.title, quantity: line.quantity, amount: formatMoney(eur(charged.lines[at]!.totalCents), language) })),
    // What each promotion takes off, as the lines show prices: including VAT, or without it for a reverse-charge sale
    // or an export (in the goods' proportion; the order's lines carry the exact amounts).
    discounts: discounted.applied.map(entry => ({ name: entry.rule.name, amount: formatMoney(eur(-asCharged(entry.goodsCents + entry.shippingCents)), language) })),
    code: cart?.code ?? '',
    codeMessage: refusal ? words.t(CODE_MESSAGES[refusal]) : '',
    subtotal: formatMoney(eur(charged.lines.reduce((sum, line) => sum + line.totalCents, 0)), language),
    shipping: charged.shippingCents ? formatMoney(eur(charged.shippingCents), language) : free,
    total: formatMoney(eur(charged.totalCents), language),
    vat: charged.vat.map(line => ({ rate: formatVatRate(line.rate, language), amount: formatMoney(eur(line.vatCents), language) })),
    reverseCharge: charged.reverseCharge,
    countries: settings.shipsTo.map(code => ({ code, name: countries.of(code) ?? code })),
    businessCustomers: settings.businessCustomers,
    requireTerms: settings.requireTerms,
    termsText: textFor(await termsTextsOf(ctx, settings), query.locale, (await readSiteSettings(ctx.db)).languages.default)
  }
}

/** The words of the cart's code message, by why the code does not apply. */
const CODE_MESSAGES = {
  gone: 'cart.codeGone',
  minimum: 'cart.codeMinimum',
  scope: 'cart.codeScope',
  better: 'cart.codeBetter'
} as const

/**
 * Puts a discount code in a cart (SH1), or takes it out with an empty one. A code that does not work is not kept, and
 * the answer says so in the page's language, never why. Its own route, rate limited more tightly than the cart's view,
 * since this is where codes are tried.
 */
export async function setCartCode(ctx: ServiceContext, raw: unknown, now = new Date()): Promise<{ applied: boolean, message: string }> {
  const input = parseInput(CartCodeInput, raw)
  const words = await messages(ctx, input.locale)
  return inTransaction(ctx, async (inTx) => {
    const cart = await readCart(inTx.db, input.cart, { lock: true })
    if (!cart) throw validation('Invalid input', [{ path: 'cart', message: 'The cart is empty' }])
    const code = input.code ? codeAsTyped(input.code) : ''
    if (code && !(await codePromotion(inTx, code, now))) return { applied: false, message: words.t('cart.codeRefused') }
    await inTx.db.update(commerceCarts).set({ code: code || null, updatedAt: now }).where(eq(commerceCarts.id, cart.id))
    return { applied: Boolean(code), message: '' }
  })
}

/**
 * A published product by its slug, for its Add to cart: each variant with today's price (with the automatic price
 * reductions running, SH1), its lowest price of the 30 days before a reduction ('' when it is none), and whether it
 * can be bought now.
 */
export async function productForCart(ctx: ServiceContext, raw: { slug?: unknown, locale?: unknown }) {
  const slug = typeof raw.slug === 'string' ? raw.slug.slice(0, 200) : ''
  const locale = typeof raw.locale === 'string' ? raw.locale.slice(0, 10) : undefined
  const found = slug
    ? (await listPublicEntries(actAsPlugin(ctx), 'commerce-products', { where: { slug: { eq: slug } }, perPage: 1, ...(locale ? { locale } : {}) })).items[0]
    : undefined
  if (!found) throw notFound('Product not found')
  const data = found.data as { title?: string, category?: unknown, variants?: { sku?: string, label?: string | null, priceCents?: number }[] }
  const variants = (data.variants ?? []).filter((variant): variant is { sku: string, label?: string | null, priceCents: number } => typeof variant.sku === 'string' && typeof variant.priceCents === 'number')
  const levels = new Map((await getStockLevels(ctx, variants.map(variant => variant.sku))).map(level => [level.sku, level.availability]))
  const language = await pageLocale(ctx, locale)
  const prices = await pricesNow(ctx.db, variants.map(variant => ({ sku: variant.sku, categoryId: categoryIdOf(data.category), priceCents: variant.priceCents })))
  const priceOf = (variant: { sku: string, priceCents: number }) => formatMoney(eur(prices.get(variant.sku)?.priceCents ?? variant.priceCents), language)
  const wasOf = (variant: { sku: string }) => {
    const was = prices.get(variant.sku)?.wasCents
    return was ? formatMoney(eur(was), language) : ''
  }
  const first = variants[0]
  return {
    title: data.title ?? '',
    choose: variants.length > 1,
    sku: first?.sku ?? '',
    price: first ? priceOf(first) : '',
    was: first ? wasOf(first) : '',
    variants: variants.map(variant => ({
      sku: variant.sku,
      label: variant.label ?? '',
      price: priceOf(variant),
      was: wasOf(variant),
      available: levels.get(variant.sku) !== 'out_of_stock',
      low: levels.get(variant.sku) === 'low'
    }))
  }
}

/**
 * A cart's lines that are still for sale, as viewCart shows them: a product taken off sale since it was added is not
 * the customer's to remove. VALIDATION for an empty, unknown or removed cart.
 */
export async function cartToCheck(db: DbOrTx, id: string): Promise<{ cart: { id: string, code: string | null }, lines: Line[] }> {
  const cart = await readCart(db, id)
  const variants = await publishedVariants(db, (cart?.lines ?? []).map(line => line.sku))
  const lines = (cart?.lines ?? []).filter(line => variants.has(line.sku))
  if (!cart || !lines.length) throw validation('Invalid input', [{ path: 'cart', message: 'The cart is empty' }])
  return { cart, lines }
}

/** Removes a cart once its order is placed. */
export async function removeCart(db: DbOrTx, id: string): Promise<void> {
  await db.delete(commerceCarts).where(eq(commerceCarts.id, id))
}

/**
 * Checks out a cart with its form (`CartCheckoutInput`), as `checkout` does with lines: the same prices, VAT, stock
 * reservation and payment; the cart is removed once its order is placed. A filled-in honeypot or an empty cart is
 * refused (VALIDATION). Idempotent by the request's key.
 */
export async function checkoutCart(ctx: ServiceContext, raw: unknown, meta: { idempotencyKey: string, ip: string | null }): Promise<{ order: string, number: string, pay: string }> {
  const input = parseInput(CartCheckoutInput, raw)
  if (input.website) throw validation('Invalid input', [{ path: 'website', message: 'Leave this field empty' }])
  const { cart, lines } = await cartToCheck(ctx.db, input.cart)
  const result: CheckoutResult = await checkout(ctx, {
    lines,
    email: input.email,
    name: input.fullName,
    shippingAddress: { line1: input.houseNumber ? `${input.line1} ${input.houseNumber}` : input.line1, ...(input.line2 ? { line2: input.line2 } : {}), postalCode: input.postalCode, city: input.city, country: input.country },
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.consent ? { terms: input.consent } : {}),
    ...(cart.code ? { code: cart.code } : {}),
    ...(input.isBusiness && input.company && input.vatNumber ? { business: { company: input.company, vatNumber: input.vatNumber, ...(input.kvkNumber ? { kvkNumber: input.kvkNumber } : {}) } } : {})
  }, meta)
  await removeCart(ctx.db, cart.id)
  // Only an order for an organisation waits for approval; a cart's checkout always starts its payment.
  if (!result.checkoutUrl) throw new Error('A cart’s checkout started no payment')
  return { order: result.orderId, number: result.orderNumber, pay: result.checkoutUrl }
}
