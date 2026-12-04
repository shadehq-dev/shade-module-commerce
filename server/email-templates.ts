import type { ModuleEmailTemplate } from '@shadestack/module-sdk/server'

/*
 * The emails of this module an admin may edit (SHADE decision 0013 point 25, the manifest part `emailTemplates`): on the
 * Messages screen, in the Modules group, under `commerce.<key>`. The wording is plain text; the order's lines, totals
 * (with the VAT in them) and invoice note are filled in as text by `server/notify.ts`.
 */

/** The customer's confirmation of a paid order, with its invoice attached when there is one. */
export const ORDER_CONFIRMATION: ModuleEmailTemplate = {
  placeholders: [
    { name: 'name' },
    { name: 'siteName' },
    { name: 'orderNumber' },
    { name: 'lines', required: true },
    { name: 'totals' },
    { name: 'invoice' }
  ]
}

export const EMAIL_TEMPLATES = { 'order-confirmation': ORDER_CONFIRMATION }
