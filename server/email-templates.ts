import type { PluginEmailTemplate } from '@shadestack/plugin-sdk/server'

/*
 * The emails of this plugin an admin may edit (SHADE decision 0010 point 32, the manifest part `emailTemplates`): on the
 * Messages screen, in the Plugins group, under `commerce.<key>`. The wording is plain text; the order's lines, totals
 * (with the VAT in them) and invoice note are filled in as text by `server/notify.ts`.
 */

/** The customer's confirmation of a paid order, with its invoice attached when there is one. */
export const ORDER_CONFIRMATION: PluginEmailTemplate = {
  title: { en: 'Order confirmation', nl: 'Orderbevestiging' },
  description: { en: 'Sent to the customer when their order is paid, with the invoice attached.', nl: 'Naar de klant als de bestelling betaald is, met de factuur als bijlage.' },
  placeholders: [
    { name: 'name', sample: 'Ann de Vries' },
    { name: 'siteName', sample: 'Voorbeeld' },
    { name: 'orderNumber', sample: '2026-0042' },
    { name: 'lines', required: true, sample: '2 × Linen cushion  € 49,00\n1 × Candle  € 12,50' },
    { name: 'totals', sample: { en: 'Shipping: free\nTotal: € 61,50\nincluding VAT 21%: € 10,67', nl: 'Verzending: gratis\nTotaal: € 61,50\nwaarvan btw 21%: € 10,67' } },
    { name: 'invoice', sample: { en: 'Your invoice 2026-0042 is attached.', nl: 'Je factuur 2026-0042 zit in de bijlage.' } }
  ],
  defaults: {
    en: {
      subject: 'Your order {orderNumber} at {siteName}',
      body: 'Dear {name},\n\nThank you for your order. We received your payment.\n\n{lines}\n\n{totals}\n\n{invoice}'
    },
    nl: {
      subject: 'Je bestelling {orderNumber} bij {siteName}',
      body: 'Beste {name},\n\nBedankt voor je bestelling. We hebben je betaling ontvangen.\n\n{lines}\n\n{totals}\n\n{invoice}'
    }
  }
}

export const EMAIL_TEMPLATES = { 'order-confirmation': ORDER_CONFIRMATION }
