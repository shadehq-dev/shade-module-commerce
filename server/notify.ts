import { eq } from 'drizzle-orm'
import { readSiteSettings, sendEmail, sendEmailInLanguages, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { formatMoney, formatVatRate } from '../shared/format.ts'
import type { Order } from '../shared/schema.ts'
import { commerceOrders } from './commerce.sql.ts'
import { invoiceAttachment, type IssuedInvoice } from './invoices.ts'
import { shopSettings } from './settings.ts'

/* The emails of an order, in the customer's language and in the shop's: paid, refunded and shipped (decision 0018). */

/** Shipping, total and the VAT in it per rate (decision 0018), for the order emails. */
function totalsText(order: Order, dutch: boolean, locale: string): string[] {
  return [
    `${dutch ? 'Verzending' : 'Shipping'}: ${order.shippingCents ? formatMoney(order.shippingCents, locale) : (dutch ? 'gratis' : 'free')}`,
    `${dutch ? 'Totaal' : 'Total'}: ${formatMoney(order.totalCents, locale)}`,
    ...order.vat.map(line => `${dutch ? 'waarvan btw' : 'including VAT'} ${formatVatRate(line.rate, locale)}: ${formatMoney(line.vatCents, locale)}`),
    // Decision 0018: a business abroad pays without VAT; the bookkeeping needs the number and the reason.
    ...(order.reverseCharge
      ? [dutch
          ? `Btw verlegd (artikel 196 Btw-richtlijn): ${order.company ?? ''}, btw-nummer ${order.vatNumber ?? ''}`
          : `VAT reverse-charged (Article 196 VAT Directive): ${order.company ?? ''}, VAT number ${order.vatNumber ?? ''}`]
      : order.company ? [`${order.company}${order.vatNumber ? `, ${dutch ? 'btw-nummer' : 'VAT number'} ${order.vatNumber}` : ''}`] : [])
  ]
}

/**
 * The customer's confirmation and the shop's notification. Failures are logged; the order stays paid.
 * `paidAfterCancel`: the shop's email asks to ship or refund an order that was cancelled before it was paid.
 */
export async function notifyPaid(ctx: ServiceContext, order: Order, options: { paidAfterCancel?: boolean, invoice?: IssuedInvoice | null } = {}): Promise<void> {
  try {
    const [site, settings, [row]] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), ctx.db.select({ locale: commerceOrders.locale }).from(commerceOrders).where(eq(commerceOrders.id, order.id))])
    const dutch = (row?.locale ?? site.languages.default).startsWith('nl')
    const locale = dutch ? 'nl-NL' : 'en-GB'
    const lines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(line.totalCents, locale)}`)
    const totals = totalsText(order, dutch, locale)
    await sendEmail(ctx, {
      to: [order.email],
      subject: dutch ? `Je bestelling ${order.number} bij ${site.siteName}` : `Your order ${order.number} at ${site.siteName}`,
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`, '',
        dutch ? 'Bedankt voor je bestelling. We hebben je betaling ontvangen.' : 'Thank you for your order. We received your payment.', '',
        ...lines, '', ...totals,
        ...(options.invoice ? ['', dutch ? `Je factuur ${options.invoice.row.number} zit in de bijlage.` : `Your invoice ${options.invoice.row.number} is attached.`] : [])
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
      ...(options.invoice ? { attachments: [invoiceAttachment(options.invoice, dutch)] } : {})
    })
    // The shop's notification, in each recipient's own language (decision 0018).
    await sendEmailInLanguages(ctx, settings.notify, (language) => {
      const nl = language === 'nl'
      const shopLocale = nl ? 'nl-NL' : 'en-GB'
      const shopLines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(line.totalCents, shopLocale)}`)
      const shopTotals = totalsText(order, nl, shopLocale)
      return {
        subject: `${nl ? 'Nieuwe bestelling' : 'New order'} ${order.number}: ${formatMoney(order.totalCents, shopLocale)}`,
        text: [
          nl
            ? `${order.name} <${order.email}> heeft bestelling ${order.number} betaald${order.oversold ? ' — OVERVERKOCHT: controleer de voorraad voor je verzendt' : ''}.`
            : `${order.name} <${order.email}> paid order ${order.number}${order.oversold ? ' — OVERSOLD: check the stock before shipping' : ''}.`,
          ...(options.paidAfterCancel
            ? ['', nl
                ? 'BETAALD NA ANNULERING: de klant betaalde op de pagina van Mollie nadat de bestelling was geannuleerd. Verzend hem, of betaal terug onder Bestellingen.'
                : 'PAID AFTER IT WAS CANCELLED: the customer paid on Mollie\'s page after the order was cancelled. Ship it, or refund it under Orders.']
            : []),
          '', ...shopLines, '', ...shopTotals, '', nl ? 'Je vindt hem onder Bestellingen in je SHADE-beheer.' : 'It is under Orders in your SHADE admin.'].join('\n'),
        replyTo: order.email
      }
    })
  } catch (error) {
    console.error(`[commerce] the emails for order ${order.number} could not be sent`, error)
  }
}

/** The customer's email with the credit invoice of a refund. Failures are logged: the refund itself went through. */
export async function notifyRefunded(ctx: ServiceContext, order: Order, orderLocale: string | null, credit: IssuedInvoice): Promise<void> {
  try {
    const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
    const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
    const amount = formatMoney(-credit.row.totalCents, dutch ? 'nl-NL' : 'en-GB')
    await sendEmail(ctx, {
      to: [order.email],
      subject: dutch ? `Terugbetaling van bestelling ${order.number} bij ${site.siteName}` : `Refund of order ${order.number} at ${site.siteName}`,
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`, '',
        dutch ? `We betalen ${amount} terug van bestelling ${order.number}, op de rekening waarmee je betaalde.` : `We are refunding ${amount} of order ${order.number}, to the account you paid with.`, '',
        dutch ? `De creditfactuur ${credit.row.number} zit in de bijlage.` : `The credit invoice ${credit.row.number} is attached.`
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
      attachments: [invoiceAttachment(credit, dutch)]
    })
  } catch (error) {
    console.error(`[commerce] the refund email for order ${order.number} could not be sent`, error)
  }
}

/** The customer's "on its way" email when the business marks the order shipped (decision 12). Failures are logged. */
export async function notifyShipped(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  try {
    const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
    const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
    const locale = dutch ? 'nl-NL' : 'en-GB'
    await sendEmail(ctx, {
      to: [order.email],
      subject: dutch ? `Je bestelling ${order.number} is onderweg` : `Your order ${order.number} is on its way`,
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`,
        '',
        dutch ? `We hebben je bestelling ${order.number} verzonden naar:` : `We have shipped your order ${order.number} to:`,
        '',
        order.shippingAddress.line1,
        ...(order.shippingAddress.line2 ? [order.shippingAddress.line2] : []),
        `${order.shippingAddress.postalCode} ${order.shippingAddress.city}`,
        '',
        ...order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(line.totalCents, locale)}`),
        '',
        dutch ? `Groet, ${site.siteName}` : `Kind regards, ${site.siteName}`
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
    })
  } catch (error) {
    console.error(`[commerce] the shipping email for order ${order.number} could not be sent`, error)
  }
}
