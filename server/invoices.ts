import { assertCan, attachmentContent, fiscalRecordFile, issueFiscalRecord, mainLocation, messages, normalizeUuid, notFound, readSiteSettings, withDb, type DbOrTx, type EmailAttachment, type Messages, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { commerceInvoices, commerceOrderDiscounts, commerceOrderLines, commerceOrders } from './commerce.sql.ts'
import { PAGE_WIDTH, PdfDocument, type PdfColor } from './pdf.ts'
import { scaleMoney } from '@shadestack/plugin-sdk/shared'
import { totalVat, type VatLine } from './vat.ts'
import { isEuCountry } from '../shared/countries.ts'
import { formatVatRate } from '../shared/format.ts'
import { formatAddress, formatMoney, formattingLocale } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money.ts'

/*
 * The shop's invoices (Dimitri, 31 October 2026): when an order is paid it gets an invoice, and each refund a credit
 * invoice naming it, numbered in one unbroken series per year (`2026-0001`, SHADE's numbering, decision 0002 point
 * 7.7), so orders that are never paid leave no gaps. The PDF is made here (our own writer, `pdf.ts`) in the change's transaction, kept in the shop's private files
 * (SHADE decision 0013 point 17), attached to the customer's email, and downloaded by the team from the order. What an
 * invoice must say in the Netherlands: the seller's name, address, KvK and VAT number, the customer, its number and
 * date, what was sold with its VAT rate, the amounts without VAT and the VAT per rate, and "btw verlegd" with both VAT
 * numbers for a reverse-charge sale.
 */

type OrderRow = typeof commerceOrders.$inferSelect
type InvoiceRow = typeof commerceInvoices.$inferSelect

/**
 * The seller's numbers on its invoices, from the shop's settings. Its name and address are the business's main location
 * (SHADE's locations, decision 0002 point 21.3), read when the invoice is made; the site's name while there is none.
 */
export interface Seller {
  kvkNumber: string
  vatNumber: string
}

/** An invoice just made: its row, and its PDF for the email. */
export interface IssuedInvoice {
  row: InvoiceRow
  pdf: Uint8Array
}

/**
 * Issues the PDF as one of SHADE's fiscal records (decision 0002 point 21.9) in the change's transaction: the next number
 * of this year's series of invoices and credit invoices, the PDF made with it, kept until the law's end date. A rollback
 * leaves neither, and gives the number back.
 */
async function issueRecord(ctx: ServiceContext, tx: DbOrTx, order: OrderRow, kind: 'invoice' | 'credit', now: Date, render: (number: string) => Promise<Uint8Array>) {
  return issueFiscalRecord(withDb(ctx, tx), { series: 'invoices', kind, digits: 4, at: now, contactId: order.contactId, contentType: 'application/pdf', render: taken => render(taken.number) })
}

async function keep(tx: DbOrTx, values: typeof commerceInvoices.$inferInsert, pdf: Uint8Array): Promise<IssuedInvoice> {
  const [row] = await tx.insert(commerceInvoices).values(values).returning()
  return { row: row!, pdf }
}

/** The invoice of a paid order, in the payment's transaction. One per order: none when it has one already. */
export async function issueInvoice(ctx: ServiceContext, tx: DbOrTx, order: OrderRow, seller: Seller, now = new Date()): Promise<IssuedInvoice | null> {
  const [existing] = await tx.select({ id: commerceInvoices.id }).from(commerceInvoices).where(and(eq(commerceInvoices.orderId, order.id), eq(commerceInvoices.kind, 'invoice')))
  if (existing) return null
  const lines = await tx.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, order.id)).orderBy(asc(commerceOrderLines.position))
  const discounts = await tx.select({ name: commerceOrderDiscounts.name, code: commerceOrderDiscounts.code, goodsCents: commerceOrderDiscounts.goodsCents }).from(commerceOrderDiscounts).where(eq(commerceOrderDiscounts.orderId, order.id)).orderBy(asc(commerceOrderDiscounts.position))
  // On the transaction: the payment's may hold the only connection.
  const words = await messages(withDb(ctx, tx), order.locale)
  const locale = await localeOf(tx, order)
  const rows: TableRow[] = [
    // A line's rate is the rate charged (the delivery country's with One-Stop-Shop, 0 for a reverse-charge sale).
    ...lines.map(line => ({ title: line.title, quantity: line.quantity, unitCents: line.unitCents, rate: line.vatRate, totalCents: line.totalCents })),
    // The discounts (SH1), one row per rate, negative: the VAT above is on what is charged after them.
    ...discountRows(lines, discounts, words, locale),
    // Shipping follows the goods: their one rate, or split in proportion over theirs (shown per rate below).
    ...(order.shippingCents ? [{ title: words.t('invoice.shipping'), quantity: 1, unitCents: order.shippingCents, rate: order.reverseCharge ? 0 : order.vat.length === 1 ? order.vat[0]!.rate : null, totalCents: order.shippingCents }] : [])
  ]
  const record = await issueRecord(ctx, tx, order, 'invoice', now, number => renderInvoice(tx, { kind: 'invoice', number, date: now, order, seller, words, rows, vat: order.vat, totalCents: order.totalCents }))
  return keep(tx, { number: record.number, kind: 'invoice', orderId: order.id, credits: null, totalCents: order.totalCents, vatCents: order.vatCents, fiscalRecordId: record.id, createdAt: now }, record.body)
}

/**
 * A credit invoice for a refund of `amountCents`, in the refund's transaction: negative amounts, its VAT per rate in
 * the share of the order refunded, naming the order's invoice.
 */
export async function issueCredit(ctx: ServiceContext, tx: DbOrTx, order: OrderRow, amountCents: number, seller: Seller, now = new Date()): Promise<IssuedInvoice> {
  // Only a paid order is refunded, and it got its invoice when it was paid.
  const [original] = await tx.select({ number: commerceInvoices.number }).from(commerceInvoices).where(and(eq(commerceInvoices.orderId, order.id), eq(commerceInvoices.kind, 'invoice')))
  if (!original) throw new Error(`Order ${order.number} is refunded but has no invoice`)
  const words = await messages(withDb(ctx, tx), order.locale)
  const locale = await localeOf(tx, order)
  const vat = shareOf(order.vat, amountCents, order.totalCents).map(line => ({ rate: line.rate, grossCents: -line.grossCents, vatCents: -line.vatCents }))
  const vatCents = totalVat(vat)
  const title = words.t('invoice.refundTitle', { order: order.number })
  const rows: TableRow[] = vat.map(line => ({ title: vat.length > 1 ? `${title} (${formatRate(line.rate, words, locale)})` : title, quantity: 1, unitCents: line.grossCents, rate: order.reverseCharge ? 0 : line.rate, totalCents: line.grossCents }))
  const record = await issueRecord(ctx, tx, order, 'credit', now, number => renderInvoice(tx, { kind: 'credit', number, date: now, order, seller, words, rows, vat, totalCents: -amountCents, credits: original.number }))
  return keep(tx, { number: record.number, kind: 'credit', orderId: order.id, credits: original.number, totalCents: -amountCents, vatCents, fiscalRecordId: record.id, createdAt: now }, record.body)
}

/**
 * The discount rows of an invoice (SH1): what the lines' discounts take off, per VAT rate as charged, named after the
 * promotions that gave them (with a code's code).
 */
function discountRows(lines: readonly { discountCents: number, vatRate: number }[], discounts: readonly { name: string, code: string | null, goodsCents: number }[], words: Messages, locale: string): TableRow[] {
  const byRate = new Map<number, number>()
  for (const line of lines) if (line.discountCents) byRate.set(line.vatRate, (byRate.get(line.vatRate) ?? 0) + line.discountCents)
  if (!byRate.size) return []
  const names = discounts.filter(discount => discount.goodsCents).map(discount => (discount.code ? `${discount.name} (${discount.code})` : discount.name)).join(', ')
  const title = words.t('invoice.discount', { names })
  return [...byRate].map(([rate, cents]) => ({ title: byRate.size > 1 ? `${title}, ${formatRate(rate, words, locale)}` : title, quantity: 1, unitCents: -cents, rate, totalCents: -cents }))
}

/** `vat` scaled to `amountCents` of `totalCents`, each rate rounded, the last taking what rounding left. */
export function shareOf(vat: readonly VatLine[], amountCents: number, totalCents: number): VatLine[] {
  if (!vat.length || !totalCents) return [{ rate: 0, grossCents: amountCents, vatCents: 0 }]
  let grossLeft = amountCents
  let vatLeft = scaleMoney(eur(totalVat(vat)), amountCents, totalCents).amount
  return vat.map((line, i) => {
    const last = i === vat.length - 1
    const grossCents = last ? grossLeft : scaleMoney(eur(line.grossCents), amountCents, totalCents).amount
    const vatCents = last ? vatLeft : scaleMoney(eur(line.vatCents), amountCents, totalCents).amount
    grossLeft -= grossCents
    vatLeft -= vatCents
    return { rate: line.rate, grossCents, vatCents }
  })
}

/** The order's invoice as an email attachment (`factuur-2026-0001.pdf`). */
export function invoiceAttachment(issued: IssuedInvoice, words: Messages): EmailAttachment {
  const name = words.t(issued.row.kind === 'credit' ? 'invoice.creditFileName' : 'invoice.fileName')
  return { filename: `${name}-${issued.row.number}.pdf`, contentType: 'application/pdf', content: attachmentContent(issued.pdf) }
}

/** An invoice or credit invoice with its PDF, for an email sent later (a queued job). Throws when either is gone. */
export async function issuedInvoiceOf(ctx: ServiceContext, invoiceId: string): Promise<IssuedInvoice> {
  const [row] = await ctx.db.select().from(commerceInvoices).where(eq(commerceInvoices.id, invoiceId))
  if (!row) throw new Error('The invoice to attach is gone')
  const file = row.fiscalRecordId ? await fiscalRecordFile(ctx, row.fiscalRecordId) : null
  if (!file) throw new Error(`The file of invoice ${row.number} is gone`)
  return { row, pdf: file.body }
}

/** An order's invoice or credit invoice for the team (`commerce.orders.read`): its number and PDF. */
export async function invoiceFile(ctx: ServiceContext, orderId: string, invoiceId: string): Promise<{ number: string, kind: 'invoice' | 'credit', pdf: Uint8Array }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const [order, invoice] = [normalizeUuid(orderId), normalizeUuid(invoiceId)]
  const [row] = order && invoice ? await ctx.db.select().from(commerceInvoices).where(and(eq(commerceInvoices.id, invoice), eq(commerceInvoices.orderId, order))) : []
  if (!row) throw notFound('Invoice not found')
  const file = row.fiscalRecordId ? await fiscalRecordFile(ctx, row.fiscalRecordId) : null
  if (!file) throw notFound('The invoice\'s file is no longer kept')
  return { number: row.number, kind: row.kind, pdf: file.body }
}

/** An order's invoice as the order screen lists it. */
export interface InvoiceItem { id: string, number: string, kind: 'invoice' | 'credit', totalCents: number, createdAt: string }

/** The invoices of these orders, each order's oldest first, in one query: by order id (an order without any is absent). */
export async function invoicesOf(db: DbOrTx, orderIds: readonly string[]): Promise<Map<string, InvoiceItem[]>> {
  const byOrder = new Map<string, InvoiceItem[]>()
  if (!orderIds.length) return byOrder
  const rows = await db.select().from(commerceInvoices).where(inArray(commerceInvoices.orderId, [...orderIds])).orderBy(asc(commerceInvoices.createdAt), asc(commerceInvoices.number))
  for (const row of rows) {
    const items = byOrder.get(row.orderId) ?? []
    items.push({ id: row.id, number: row.number, kind: row.kind, totalCents: row.totalCents, createdAt: row.createdAt.toISOString() })
    byOrder.set(row.orderId, items)
  }
  return byOrder
}

/** The locale an order's invoice writes money, dates and addresses in: its language, else the site's default. */
async function localeOf(db: DbOrTx, order: OrderRow): Promise<string> {
  return formattingLocale(order.locale ?? (await readSiteSettings(db)).languages.default)
}

// ─── the PDF ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface TableRow {
  title: string
  quantity: number
  unitCents: number
  /** Null: split over the goods' rates (shipping on a mixed order). */
  rate: number | null
  totalCents: number
}

interface InvoiceContent {
  kind: 'invoice' | 'credit'
  number: string
  date: Date
  order: OrderRow
  seller: Seller
  words: Messages
  rows: TableRow[]
  vat: readonly VatLine[]
  totalCents: number
  credits?: string
}

const GREY: PdfColor = [0.4, 0.4, 0.4]
const RULE: PdfColor = [0.8, 0.8, 0.8]
const BAND: PdfColor = [0.94, 0.94, 0.94]
const LEFT = 50
const RIGHT = PAGE_WIDTH - 50
/** Where a page's text may go down to before the next page. */
const BOTTOM = 780

const formatRate = (rate: number | null, words: Messages, locale: string) => (rate === null ? words.t('invoice.split') : formatVatRate(rate, locale))

async function renderInvoice(db: DbOrTx, content: InvoiceContent): Promise<Uint8Array> {
  const { words, order, seller } = content
  const site = await readSiteSettings(db)
  const locale = formattingLocale(order.locale ?? site.languages.default)
  const rate = (value: number | null) => formatRate(value, words, locale)
  const formatted = (cents: number) => formatMoney(eur(cents), locale)
  const day = (date: Date) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: site.timeZone }).format(date)
  // The business's main location: its name, then its address (its country only when it is not the customer's).
  const location = await mainLocation({ db })
  const address = order.shippingAddress
  const sellerLines = location
    ? [location.name, ...formatAddress(location.address, { locale, country: location.address.country !== address.country })]
    : [site.siteName]
  const credit = content.kind === 'credit'
  const title = words.t(credit ? 'invoice.titleCredit' : 'invoice.titleInvoice')
  const doc = new PdfDocument({ title: `${title} ${content.number}`, author: sellerLines[0]!, createdAt: content.date })

  // The seller, top left; the invoice's own details, top right.
  let y = 60
  doc.text(LEFT, y, sellerLines[0]!, { font: 'bold', size: 12 })
  for (const line of sellerLines.slice(1)) doc.text(LEFT, y += 14, line, { size: 9, color: GREY })
  if (seller.kvkNumber) doc.text(LEFT, y += 14, words.t('invoice.chamberOfCommerce', { number: seller.kvkNumber }), { size: 9, color: GREY })
  if (seller.vatNumber) doc.text(LEFT, y += 14, words.t('invoice.vatNumber', { number: seller.vatNumber }), { size: 9, color: GREY })
  doc.text(RIGHT, 64, title, { font: 'bold', size: 20, align: 'right' })
  const facts: [string, string][] = [
    [words.t('invoice.invoiceNumber'), content.number],
    [words.t('invoice.invoiceDate'), day(content.date)],
    [words.t('invoice.orderNumber'), order.number],
    ...(credit && content.credits ? [[words.t('invoice.creditsInvoice'), content.credits] as [string, string]] : []),
    ...(!credit && order.paidAt ? [[words.t('invoice.paidOn'), day(order.paidAt)] as [string, string]] : [])
  ]
  let factY = 90
  for (const [label, value] of facts) {
    doc.text(RIGHT - 110, factY, label, { size: 9, color: GREY, align: 'right' })
    doc.text(RIGHT, factY, value, { size: 9, align: 'right' })
    factY += 14
  }

  // The customer.
  y = Math.max(y, factY) + 30
  doc.text(LEFT, y, words.t('invoice.to'), { size: 9, color: GREY })
  // The customer's address the way its country writes it.
  const customer = [order.company, order.name, ...formatAddress(address, { locale }), order.vatNumber ? words.t('invoice.vatNumber', { number: order.vatNumber }) : null]
  for (const line of customer) if (line) doc.text(LEFT, y += 14, line)

  // What was sold: description, quantity, price, VAT rate, amount (prices include VAT, as the shop shows them).
  const columns = { quantity: 330, price: 410, rate: 460, amount: RIGHT }
  const header = () => {
    doc.rect(LEFT - 6, y - 12, RIGHT - LEFT + 12, 18, BAND)
    doc.text(LEFT, y, words.t('invoice.description'), { font: 'bold', size: 9 })
    doc.text(columns.quantity, y, words.t('invoice.quantity'), { font: 'bold', size: 9, align: 'right' })
    doc.text(columns.price, y, words.t('invoice.price'), { font: 'bold', size: 9, align: 'right' })
    doc.text(columns.rate, y, words.t('invoice.vat'), { font: 'bold', size: 9, align: 'right' })
    doc.text(columns.amount, y, words.t('invoice.amount'), { font: 'bold', size: 9, align: 'right' })
    y += 20
  }
  y += 36
  header()
  for (const row of content.rows) {
    if (y > BOTTOM) {
      doc.addPage()
      y = 60
      header()
    }
    const after = doc.paragraph(LEFT, y, row.title, columns.quantity - LEFT - 40, { size: 9 })
    doc.text(columns.quantity, y, String(row.quantity), { size: 9, align: 'right' })
    doc.text(columns.price, y, formatted(row.unitCents), { size: 9, align: 'right' })
    doc.text(columns.rate, y, rate(row.rate), { size: 9, align: 'right' })
    doc.text(columns.amount, y, formatted(row.totalCents), { size: 9, align: 'right' })
    y = after + 4
    doc.line(LEFT - 6, y - 9, RIGHT + 6, y - 9, { color: RULE })
  }

  // The totals: without VAT and the VAT per rate, then the total.
  if (y > BOTTOM - 120) {
    doc.addPage()
    y = 60
  }
  y += 14
  const total = (label: string, cents: number, bold = false) => {
    doc.text(columns.rate, y, label, { size: 9, align: 'right', font: bold ? 'bold' : 'regular' })
    doc.text(columns.amount, y, formatted(cents), { size: 9, align: 'right', font: bold ? 'bold' : 'regular' })
    y += 14
  }
  const vatCents = totalVat(content.vat)
  total(words.t('invoice.totalExclVat'), content.totalCents - vatCents)
  if (!order.reverseCharge) {
    for (const line of content.vat) total(words.t('invoice.vatLine', { rate: rate(line.rate), amount: formatted(line.grossCents - line.vatCents) }), line.vatCents)
  }
  doc.line(columns.price - 40, y - 8, RIGHT + 6, y - 8)
  y += 4
  total(words.t('invoice.total'), content.totalCents, true)

  // A reverse-charge sale names it and both VAT numbers (the customer's is above).
  y += 20
  if (order.reverseCharge) {
    y = doc.paragraph(LEFT, y, words.t('invoice.reverseCharge', { vatNumber: order.vatNumber ?? '' }), RIGHT - LEFT, { size: 9 })
  }
  if (!isEuCountry(order.vatCountry)) {
    y = doc.paragraph(LEFT, y, words.t('invoice.export', { country: order.vatCountry }), RIGHT - LEFT, { size: 9 })
  }
  doc.paragraph(LEFT, y, words.t(credit ? 'invoice.refunded' : 'invoice.paid'), RIGHT - LEFT, { size: 9, color: GREY })
  return doc.toBytes()
}
