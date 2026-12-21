import { accountsWithRole, composeModuleEmail, languageGroups, messages, readSiteSettings, sendEmail, siteUrl, type Messages, type ModuleJob, type ServiceContext } from '@shadestack/module-sdk/server'
import { formatVatRate } from '../shared/format.ts'
import { formatMoney, formattingLocale } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money.ts'
import { isEuCountry } from '../shared/countries.ts'
import type { Order } from '../shared/schema.ts'
import { trackingOf } from '../shared/tracking.ts'
import { invoiceAttachment, issuedInvoiceOf, type IssuedInvoice } from './invoices.ts'
import { ORDER_EMAIL_JOB, type OrderEmail } from './order-emails.ts'
import { getPayment } from './payments.ts'
import { orderForEmail } from './service.ts'
import { pageLocale, shopSettings } from './settings.ts'

/*
 * The emails of an order, in the customer's language and in the shop's: paid, refunded and shipped (decision 0017).
 * Each is a job queued with the order's change (`server/order-emails.ts`) and sent here by the worker.
 */

/** The discounts (SH1), shipping, total and the VAT in it per rate (decision 0017), for the order emails. */
function totalsText(order: Order, words: Messages, locale: string): string[] {
  const discountCents = order.lines.reduce((sum, line) => sum + line.discountCents, 0)
  const names = order.discounts.filter(discount => discount.goodsCents).map(discount => discount.name).join(', ')
  return [
    ...(discountCents ? [words.t('notify.totals.discount', { names, amount: formatMoney(eur(-discountCents), locale) })] : []),
    words.t('notify.totals.shipping', { amount: order.shippingCents ? formatMoney(eur(order.shippingCents), locale) : words.t('cart.free') }),
    words.t('notify.totals.total', { amount: formatMoney(eur(order.totalCents), locale) }),
    ...order.vat.map(line => words.t('notify.totals.vat', { rate: formatVatRate(line.rate, locale), amount: formatMoney(eur(line.vatCents), locale) })),
    // Decision 0017: a business abroad pays without VAT; the bookkeeping needs the number and the reason.
    ...(order.reverseCharge ? [words.t('notify.totals.reverseCharge', { company: order.company ?? '', vatNumber: order.vatNumber ?? '' })] : []),
    // An export outside the EU is at 0% (article 146 VAT Directive).
    ...(!isEuCountry(order.vatCountry) ? [words.t('notify.totals.export')] : []),
    ...(!order.reverseCharge && order.company ? [order.vatNumber ? words.t('notify.totals.companyVat', { company: order.company, vatNumber: order.vatNumber }) : order.company] : [])
  ]
}

/** The customer's confirmation of a paid order (an email an admin may edit), with its invoice when there is one. Throws when it cannot be sent (the job tries again). */
export async function notifyPaid(ctx: ServiceContext, order: Order, orderLocale: string | null, invoice: IssuedInvoice | null): Promise<void> {
  const [site, settings, words] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), messages(ctx, orderLocale)])
  const locale = formattingLocale(orderLocale ?? site.languages.default)
  const lines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), locale)}`)
  const totals = totalsText(order, words, locale)
  // The wording is the admin's to edit (the Messages screen, `commerce.order-confirmation`); the numbers are filled in as text.
  const { subject, text } = await composeModuleEmail(ctx, 'order-confirmation', orderLocale ?? site.languages.default, {
    name: order.name,
    siteName: site.siteName,
    orderNumber: order.number,
    lines: lines.join('\n'),
    totals: totals.join('\n'),
    invoice: invoice ? words.t('notify.invoiceNote', { number: invoice.row.number }) : ''
  })
  await sendEmail(ctx, {
    to: [order.email],
    subject,
    text,
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
    ...(invoice ? { attachments: [invoiceAttachment(invoice, words)] } : {})
  })
}

/**
 * The shop's notification of a paid order, in each recipient's own language (decision 0017). `paidAfterCancel`: it
 * asks to ship or refund an order that was cancelled before it was paid. Throws when it cannot be sent.
 */
export async function notifyPaidShop(ctx: ServiceContext, order: Order, paidAfterCancel: boolean): Promise<void> {
  const settings = await shopSettings(ctx)
  for (const { language, to } of await languageGroups(ctx.db, settings.notify)) {
    const [words, shopLocale] = await Promise.all([messages(ctx, language), pageLocale(ctx, language)])
    const shopLines = order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), shopLocale)}`)
    const shopTotals = totalsText(order, words, shopLocale)
    const who = { name: order.name, email: order.email, number: order.number }
    await sendEmail(ctx, {
      to,
      subject: words.t('notify.shop.subject', { number: order.number, total: formatMoney(eur(order.totalCents), shopLocale) }),
      text: [
        words.t(order.oversold ? 'notify.shop.paidOversold' : 'notify.shop.paid', who),
        ...(paidAfterCancel ? ['', words.t('notify.shop.afterCancel')] : []),
        '', ...shopLines, '', ...shopTotals, '', words.t('notify.shop.where')].join('\n'),
      replyTo: order.email
    })
  }
}

/** The customer's email with the credit invoice of a refund. Throws when it cannot be sent: the refund itself went through. */
export async function notifyRefunded(ctx: ServiceContext, order: Order, orderLocale: string | null, credit: IssuedInvoice): Promise<void> {
  const [site, settings, words] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), messages(ctx, orderLocale)])
  const amount = formatMoney(eur(-credit.row.totalCents), formattingLocale(orderLocale ?? site.languages.default))
  await sendEmail(ctx, {
    to: [order.email],
    subject: words.t('notify.refund.subject', { number: order.number, siteName: site.siteName }),
    text: [
      words.t('notify.greeting', { name: order.name }), '',
      words.t('notify.refund.body', { amount, number: order.number }), '',
      words.t('notify.refund.attached', { number: credit.row.number })
    ].join('\n'),
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
    attachments: [invoiceAttachment(credit, words)]
  })
}

/**
 * The customer's "on its way" email when the business marks the order shipped (decision 12), with the carrier, tracking
 * number and a known carrier's tracking page (SH3). Plain text, so nothing in it is markup. Throws when it cannot be sent.
 */
export async function notifyShipped(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  const [site, settings, words] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), messages(ctx, orderLocale)])
  const tracking = trackingOf(order)
  const locale = formattingLocale(orderLocale ?? site.languages.default)
  await sendEmail(ctx, {
    to: [order.email],
    subject: words.t('notify.shipped.subject', { number: order.number }),
    text: [
      words.t('notify.greeting', { name: order.name }),
      '',
      words.t('notify.shipped.body', { number: order.number }),
      '',
      order.shippingAddress.line1,
      ...(order.shippingAddress.line2 ? [order.shippingAddress.line2] : []),
      `${order.shippingAddress.postalCode} ${order.shippingAddress.city}`,
      '',
      ...(tracking
        ? [
            words.t('notify.shipped.carrier', { carrier: tracking.carrier, number: tracking.number }),
            ...(tracking.url ? [words.t('notify.shipped.track', { url: tracking.url })] : []),
            ''
          ]
        : []),
      ...order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), locale)}`),
      '',
      words.t('notify.regards', { siteName: site.siteName })
    ].join('\n'),
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
  })
}

/**
 * An order for an organisation waits for approval (M4d): its approvers are told, in the order's language, each but the
 * buyer (never their own order). When the buyer is its only approver, or it has none, the shop is told instead: the team
 * approves it on the Orders screen. Throws when it cannot be sent.
 */
export async function notifyAwaitingApproval(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
  const approvers = order.organisationId ? (await accountsWithRole(ctx, 'approver', order.organisationId)).items.filter(one => one.email !== order.email) : []
  const total = (locale: string) => formatMoney(eur(order.totalCents), locale)
  const values = { number: order.number, organisation: order.organisationName ?? '', buyer: order.name, siteName: site.siteName }
  if (approvers.length) {
    const words = await messages(ctx, orderLocale)
    const locale = formattingLocale(orderLocale ?? site.languages.default)
    await sendEmail(ctx, {
      to: approvers.map(one => one.email),
      subject: words.t('notify.approval.waitingSubject', { ...values, total: total(locale) }),
      text: [
        words.t('notify.approval.waiting', { ...values, total: total(locale) }), '',
        ...order.lines.map(line => `${line.quantity} × ${line.title}  ${formatMoney(eur(line.totalCents), locale)}`), '',
        words.t('notify.approval.where', { url: await siteUrl(ctx, '', orderLocale ?? undefined) })
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
    })
    return
  }
  for (const { language, to } of await languageGroups(ctx.db, settings.notify)) {
    const [words, locale] = await Promise.all([messages(ctx, language), pageLocale(ctx, language)])
    await sendEmail(ctx, {
      to,
      subject: words.t('notify.approval.waitingSubject', { ...values, total: total(locale) }),
      text: [words.t('notify.approval.waiting', { ...values, total: total(locale) }), '', words.t('notify.approval.team')].join('\n'),
      replyTo: order.email
    })
  }
}

/** The buyer's email that their order was approved, with the link to pay it. Throws when it cannot be sent. */
export async function notifyApproved(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  const [site, settings, words] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), messages(ctx, orderLocale)])
  const payment = order.paymentId ? await getPayment(ctx, order.paymentId) : null
  // Paid meanwhile (by the approver), or its payment ended: the order page says how it stands.
  const link = payment?.checkoutUrl && payment.status === 'open' ? payment.checkoutUrl : `${await siteUrl(ctx, settings.confirmationPath, orderLocale ?? undefined)}?order=${order.id}`
  await sendEmail(ctx, {
    to: [order.email],
    subject: words.t('notify.approval.approvedSubject', { number: order.number, siteName: site.siteName }),
    text: [words.t('notify.greeting', { name: order.name }), '', words.t('notify.approval.approved', { number: order.number, organisation: order.organisationName ?? '' }), '', link, '', words.t('notify.regards', { siteName: site.siteName })].join('\n'),
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
  })
}

/** The buyer's email that their order was rejected, and why. Throws when it cannot be sent. */
export async function notifyRejected(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  const [site, settings, words] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), messages(ctx, orderLocale)])
  await sendEmail(ctx, {
    to: [order.email],
    subject: words.t('notify.approval.rejectedSubject', { number: order.number, siteName: site.siteName }),
    text: [words.t('notify.greeting', { name: order.name }), '', words.t('notify.approval.rejected', { number: order.number, organisation: order.organisationName ?? '' }), '', order.rejectionReason ?? '', '', words.t('notify.regards', { siteName: site.siteName })].join('\n'),
    ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
  })
}

/** Writes and sends one queued order email, as the module's own actor; a throw tries it again later. */
export async function sendOrderEmail(ctx: ServiceContext, email: OrderEmail): Promise<void> {
  const found = await orderForEmail(ctx, email.orderId)
  // Gone meanwhile (erased with its person): nothing to send.
  if (!found) return
  const { order, locale } = found
  if (email.kind === 'paid') await notifyPaid(ctx, order, locale, email.invoiceId ? await issuedInvoiceOf(ctx, email.invoiceId) : null)
  else if (email.kind === 'paid-shop') await notifyPaidShop(ctx, order, email.paidAfterCancel)
  else if (email.kind === 'refunded') await notifyRefunded(ctx, order, locale, await issuedInvoiceOf(ctx, email.creditId))
  else if (email.kind === 'awaiting-approval') await notifyAwaitingApproval(ctx, order, locale)
  else if (email.kind === 'approved') await notifyApproved(ctx, order, locale)
  else if (email.kind === 'rejected') await notifyRejected(ctx, order, locale)
  else await notifyShipped(ctx, order, locale)
}

/** The order emails' job (manifest `jobs`): tried again with backoff; past its tries it is in the error log and on the module's health card. */
export const orderEmailJob: ModuleJob<OrderEmail> = {
  name: ORDER_EMAIL_JOB,
  run: (ctx, email) => sendOrderEmail(ctx, email),
  giveUp: async (ctx, email, error) => {
    ctx.log.error('an order email could not be sent', { kind: email.kind, order: email.orderId, error: error instanceof Error ? error.name : 'unknown' })
  }
}
