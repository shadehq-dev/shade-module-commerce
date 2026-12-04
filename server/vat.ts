import { totalVat as totalVatIn, vatBreakdown as vatBreakdownIn, type VatLine } from '@shadestack/module-sdk/shared'
import { SHOP_CURRENCY } from '../shared/money.ts'

/*
 * VAT for a Dutch shop (decision 0017): SHADE's tax part (decision 0002 point 21.6) in the shop's currency. Prices are
 * entered including VAT with a VAT category per product (`eu-vat.ts`); the VAT per rate is worked out from them, and
 * shipping follows the goods (the Dutch tax office's rule for mixed orders). Only server code uses it.
 */

export type { VatLine }

/** The VAT in an order per rate: `lines` with their totals including VAT, shipping at `standardRate` without goods. */
export const vatBreakdown = (lines: readonly { totalCents: number, vatRate: number }[], shippingCents: number, standardRate: number): VatLine[] =>
  vatBreakdownIn(lines, shippingCents, standardRate, SHOP_CURRENCY)

/** All VAT in the breakdown. */
export const totalVat = (lines: readonly VatLine[]): number => totalVatIn(lines, SHOP_CURRENCY)
