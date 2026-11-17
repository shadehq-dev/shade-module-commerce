import { composePluginEmail, readSiteSettings, sendEmail, sendEmailInLanguages, type PluginJob, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { formatVatRate } from '../shared/format.ts'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money.ts'
import { isEuCountry } from '../shared/countries.ts'
import type { Order } from '../shared/schema.ts'
import { trackingOf } from '../shared/tracking.ts'
import { invoiceAttachment, issuedInvoiceOf, type IssuedInvoice } from './invoices.ts'
import { ORDER_EMAIL_JOB, type OrderEmail } from './order-emails.ts'
import { orderForEmail } from './service.ts'
import { shopSettings } from './settings.ts'

/*
 * The emails of an order, in the customer's language and in the shop's: paid, refunded and shipped (decision 0018).
 * Each is a job queued with the order's change (`server/order-emails.ts`) and sent here by the worker.
 */

/** Shipping, total and the VAT in it per rate (decision 0018), for the order emails. */
function totalsText(order: Order, dutch: boolean, locale: string): string[] {
  return [
    `${dutch ? 'Verzending' : 'Shipping'}: ${order.shippingCents ? formatMoney(eur(order.shippingCents), locale) : (dutch ? 'gratis' : 'free')}`,
    `${dutch ? 'Totaal' : 'Total'}: ${formatMoney(eur(order.totalCents), locale)}`,
    ...order.vat.map(line => `${dutch ? 'waarvan btw' : 'including VAT'} ${formatVatRate(line.rate, locale)}: ${formatMoney(eur(line.vatCents), locale)}`),
    // Decision 0018: a business abroad pays without VAT; the bookkeeping needs the number and the reason.
    ...(order.reverseCharge
      ? [dutch
          ? `Btw verlegd (artikel 196 Btw-richtlijn): ${order.company ?? ''}, btw-nummer ${order.vatNumber ?? ''}`
          : `VAT reverse-charged (Article 196 VAT Directive): ${order.company ?? ''}, VAT number ${order.vatNumber ?? ''}`]
      : []),
    // An export outside the EU is at 0% (article 146 VAT Directive).
    ...(!isEuCountry(order.vatCountry) ? [dutch ? 'Export buiten de EU: 0% btw (artikel 146 Btw-richtlijn)' : 'Export outside the EU: 0% VAT (Article 146 VAT Directive)'] : []),
    ...(!order.reverseCharge && order.company ? [`${order.company}${order.vatNumber ? `, ${dutch ? 'btw-nummer' : 'VAT number'} ${order.vatNumber}` : ''}`] : [])
  ]
}

/** The customer's confirmation of a paid order (an email an admin may edit), with its invoice when there is one. Throws when it cannot be sent (the job tries again). */
export async function notifyPaid(ctx: ServiceContext, order: Order, orderLocale: string | null, invoice: IssuedInvoice | null): Promise<void> {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
  const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
  const locale = dutch ? 'nl-NL' : 'en-GB'
  const lines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), locale)}`)
  const totals = totalsText(order, dutch, locale)
  // The wording is the admin's to edit (the Messages screen, `commerce.order-confirmation`); the numbers are filled in as text.
  const { subject, text } = await composePluginEmail(ctx, 'order-confirmation', dutch ? 'nl' : 'en', {
    name: order.name,
    siteName: site.siteName,
    orderNumber: order.number,
    lines: lines.join('\n'),
    totals: totals.join('\n'),
    invoice: invoice ? (dutch ? `Je factuur ${invoice.row.number} zit in de bijlage.` : `Your invoice ${invoice.row.number} is attached.`) : ''
  })
  await sendEmail(ctx, {
    to: [order.email],
    subject,
    text,
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
    ...(invoice ? { attachments: [invoiceAttachment(invoice, dutch)] } : {})
  })
}

/**
 * The shop's notification of a paid order, in each recipient's own language (decision 0018). `paidAfterCancel`: it
 * asks to ship or refund an order that was cancelled before it was paid. Throws when it cannot be sent.
 */
export async function notifyPaidShop(ctx: ServiceContext, order: Order, paidAfterCancel: boolean): Promise<void> {
  const settings = await shopSettings(ctx)
  await sendEmailInLanguages(ctx, settings.notify, (language) => {
    const nl = language === 'nl'
    const shopLocale = nl ? 'nl-NL' : 'en-GB'
    const shopLines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), shopLocale)}`)
    const shopTotals = totalsText(order, nl, shopLocale)
    return {
      subject: `${nl ? 'Nieuwe bestelling' : 'New order'} ${order.number}: ${formatMoney(eur(order.totalCents), shopLocale)}`,
      text: [
        nl
          ? `${order.name} <${order.email}> heeft bestelling ${order.number} betaald${order.oversold ? ' — OVERVERKOCHT: controleer de voorraad voor je verzendt' : ''}.`
          : `${order.name} <${order.email}> paid order ${order.number}${order.oversold ? ' — OVERSOLD: check the stock before shipping' : ''}.`,
        ...(paidAfterCancel
          ? ['', nl
              ? 'BETAALD NA ANNULERING: de klant betaalde op de pagina van Mollie nadat de bestelling was geannuleerd. Verzend hem, of betaal terug onder Bestellingen.'
              : 'PAID AFTER IT WAS CANCELLED: the customer paid on Mollie\'s page after the order was cancelled. Ship it, or refund it under Orders.']
          : []),
        '', ...shopLines, '', ...shopTotals, '', nl ? 'Je vindt hem onder Bestellingen in je SHADE-beheer.' : 'It is under Orders in your SHADE admin.'].join('\n'),
      replyTo: order.email
    }
  })
}

/** The customer's email with the credit invoice of a refund. Throws when it cannot be sent: the refund itself went through. */
export async function notifyRefunded(ctx: ServiceContext, order: Order, orderLocale: string | null, credit: IssuedInvoice): Promise<void> {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
  const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
  const amount = formatMoney(eur(-credit.row.totalCents), dutch ? 'nl-NL' : 'en-GB')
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
}

/**
 * The customer's "on its way" email when the business marks the order shipped (decision 12), with the carrier, tracking
 * number and a known carrier's tracking page (SH3). Plain text, so nothing in it is markup. Throws when it cannot be sent.
 */
export async function notifyShipped(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
  const tracking = trackingOf(order)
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
      ...(tracking
        ? [
            dutch ? `Verzonden met ${tracking.carrier}, trackingnummer ${tracking.number}.` : `Sent with ${tracking.carrier}, tracking number ${tracking.number}.`,
            ...(tracking.url ? [dutch ? `Volg je pakket: ${tracking.url}` : `Track your parcel: ${tracking.url}`] : []),
            ''
          ]
        : []),
      ...order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), locale)}`),
      '',
      dutch ? `Groet, ${site.siteName}` : `Kind regards, ${site.siteName}`
    ].join('\n'),
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
  })
}

/** Writes and sends one queued order email, as the plugin's own actor; a throw tries it again later. */
export async function sendOrderEmail(ctx: ServiceContext, email: OrderEmail): Promise<void> {
  const found = await orderForEmail(ctx, email.orderId)
  // Gone meanwhile (erased with its person): nothing to send.
  if (!found) return
  const { order, locale } = found
  if (email.kind === 'paid') await notifyPaid(ctx, order, locale, email.invoiceId ? await issuedInvoiceOf(ctx, email.invoiceId) : null)
  else if (email.kind === 'paid-shop') await notifyPaidShop(ctx, order, email.paidAfterCancel)
  else if (email.kind === 'refunded') await notifyRefunded(ctx, order, locale, await issuedInvoiceOf(ctx, email.creditId))
  else await notifyShipped(ctx, order, locale)
}

/** The order emails' job (manifest `jobs`): tried again with backoff; past its tries it is in the error log and on the plugin's health card. */
export const orderEmailJob: PluginJob<OrderEmail> = {
  name: ORDER_EMAIL_JOB,
  run: (ctx, email) => sendOrderEmail(ctx, email),
  giveUp: async (ctx, email, error) => {
    ctx.log.error('an order email could not be sent', { kind: email.kind, order: email.orderId, error: error instanceof Error ? error.name : 'unknown' })
  }
}
