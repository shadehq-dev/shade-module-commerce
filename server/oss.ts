import { isEuCountry, type ServiceContext, type TaxSale } from '@shadestack/plugin-sdk/server'
import { and, asc, eq, gte, lt, ne } from 'drizzle-orm'
import { SHOP_CURRENCY } from '../shared/money.ts'
import { commerceInvoices, commerceOrders } from './commerce.sql.ts'
import { HOME_COUNTRY } from './eu-vat.ts'
import { shareOf } from './invoices.ts'

/*
 * The shop's part of the business's One-Stop-Shop report (SHADE's tax, decision 0002 point 21.6; the manifest part
 * `taxSales`): the invoices and credit invoices of the period whose order was charged another EU country's VAT, a
 * consumer's under the shop's *Charge the customer's country VAT* setting. A sale counts when its invoice is dated (when
 * it was paid), a refund when its credit invoice is; a reverse-charged sale or an export is not One-Stop-Shop.
 */
export async function ossSales(ctx: ServiceContext, period: { from: Date, to: Date }): Promise<TaxSale[]> {
  const rows = await ctx.db
    .select({ kind: commerceInvoices.kind, totalCents: commerceInvoices.totalCents, vat: commerceOrders.vat, orderTotal: commerceOrders.totalCents, country: commerceOrders.vatCountry })
    .from(commerceInvoices)
    .innerJoin(commerceOrders, eq(commerceOrders.id, commerceInvoices.orderId))
    .where(and(gte(commerceInvoices.createdAt, period.from), lt(commerceInvoices.createdAt, period.to), eq(commerceOrders.reverseCharge, false), ne(commerceOrders.vatCountry, HOME_COUNTRY)))
    .orderBy(asc(commerceInvoices.createdAt), asc(commerceInvoices.number))
  return rows
    .filter(row => isEuCountry(row.country))
    .flatMap((row) => {
      // A credit invoice is negative: its share of the order's VAT, taken off.
      const lines = row.kind === 'invoice' ? row.vat : shareOf(row.vat, -row.totalCents, row.orderTotal).map(line => ({ ...line, grossCents: -line.grossCents, vatCents: -line.vatCents }))
      return lines.map(line => ({ country: row.country, rate: line.rate, grossCents: line.grossCents, vatCents: line.vatCents, currency: SHOP_CURRENCY }))
    })
}
