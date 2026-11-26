import type { FieldDescriptor, InferSettings } from '@shadestack/plugin-sdk/shared'
import { DEFAULT_SHIPPING_COUNTRIES, SHIPPING_COUNTRY_CHOICES } from './countries.ts'

/**
 * The shop's settings (the Plugins page's form), in one constant: the manifest shows them, and the server reads them
 * typed (`ShopSettingValues`), each with its default, through SHADE's `getPluginSettings`. Amounts are money fields
 * (shown in euros, kept in cents, so the names keep `Cents`); the form shows them in three sections.
 */
export const SETTINGS_FIELDS = [
  { kind: 'money', name: 'shippingCents', section: 'commerce.settings.sections.shipping', label: 'commerce.settings.shippingCents', help: 'commerce.settings.shippingCentsHelp', min: 0, max: 100_000, defaultValue: 0 },
  {
    // The countries the shop ships to (K3), each with a shipping amount of its own or the one above. VAT knows all EU
    // countries whichever are here; a country outside the EU is an export at 0% (decision 0017).
    kind: 'repeater',
    name: 'shippingCountries',
    section: 'commerce.settings.sections.shipping',
    label: 'commerce.settings.shippingCountries',
    help: 'commerce.settings.shippingCountriesHelp',
    min: 1,
    max: SHIPPING_COUNTRY_CHOICES.length,
    itemLabel: 'country',
    addLabel: 'commerce.settings.addShippingCountry',
    fields: [
      { kind: 'select', name: 'country', label: 'commerce.settings.country', required: true, options: SHIPPING_COUNTRY_CHOICES.map(code => ({ label: `commerce.countries.${code}`, value: code })) },
      { kind: 'money', name: 'cents', label: 'commerce.settings.countryCents', min: 0, max: 100_000 }
    ],
    defaultValue: DEFAULT_SHIPPING_COUNTRIES.map(country => ({ country }))
  },
  {
    // Decision 0017: a surcharge on top of the shipping above, from a parcel weight.
    kind: 'repeater',
    name: 'shippingWeights',
    section: 'commerce.settings.sections.shipping',
    label: 'commerce.settings.shippingWeights',
    help: 'commerce.settings.shippingWeightsHelp',
    max: 10,
    itemLabel: 'fromGrams',
    addLabel: 'commerce.settings.addShippingWeight',
    fields: [
      { kind: 'number', name: 'fromGrams', label: 'commerce.settings.fromGrams', required: true, min: 1, max: 1_000_000 },
      { kind: 'money', name: 'cents', label: 'commerce.settings.weightCents', required: true, min: 0, max: 100_000 }
    ]
  },
  { kind: 'money', name: 'freeShippingFromCents', section: 'commerce.settings.sections.shipping', label: 'commerce.settings.freeShippingFromCents', help: 'commerce.settings.freeShippingFromCentsHelp', min: 0, max: 10_000_000, defaultValue: 0 },
  { kind: 'number', name: 'reservationMinutes', section: 'commerce.settings.sections.orders', label: 'commerce.settings.reservationMinutes', help: 'commerce.settings.reservationMinutesHelp', min: 5, max: 1440, defaultValue: 10 },
  // How long an order for an organisation waits for its approver, its stock held, before it lapses (SHADE decision 0009, M4d).
  { kind: 'number', name: 'approvalHours', section: 'commerce.settings.sections.orders', label: 'commerce.settings.approvalHours', help: 'commerce.settings.approvalHoursHelp', min: 1, max: 720, defaultValue: 72 },
  { kind: 'text', name: 'confirmationPath', section: 'commerce.settings.sections.orders', label: 'commerce.settings.confirmationPath', help: 'commerce.settings.confirmationPathHelp', maxLength: 200 },
  { kind: 'emails', name: 'notify', section: 'commerce.settings.sections.orders', label: 'commerce.settings.notify', help: 'commerce.settings.notifyHelp', max: 20 },
  { kind: 'toggle', name: 'oss', section: 'commerce.settings.sections.orders', label: 'commerce.settings.oss', help: 'commerce.settings.ossHelp', defaultValue: false },
  { kind: 'toggle', name: 'businessCustomers', section: 'commerce.settings.sections.orders', label: 'commerce.settings.businessCustomers', help: 'commerce.settings.businessCustomersHelp', defaultValue: false },
  { kind: 'toggle', name: 'requireTerms', section: 'commerce.settings.sections.orders', label: 'commerce.settings.requireTerms', help: 'commerce.settings.requireTermsHelp', defaultValue: false },
  {
    // The text the Cart block shows by its terms box, per site language; checkout keeps only one of these (security review S9).
    kind: 'repeater',
    name: 'termsTexts',
    section: 'commerce.settings.sections.orders',
    label: 'commerce.settings.termsTexts',
    help: 'commerce.settings.termsTextsHelp',
    showIf: { field: 'requireTerms', equals: true },
    max: 20,
    itemLabel: 'language',
    addLabel: 'commerce.settings.addTermsText',
    fields: [
      { kind: 'text', name: 'language', label: 'commerce.settings.termsLanguage', required: true, maxLength: 10 },
      { kind: 'text', name: 'text', label: 'commerce.settings.termsText', required: true, maxLength: 300 }
    ],
    // No default: until the shop sets its own, the plugin's `cart.terms` text goes in each of the site's languages.
    defaultValue: []
  },
  // Who sells, on the invoices (a Dutch invoice names the seller's address, KvK and VAT numbers): the name and address
  // are the business's main location in Settings, Locations (SHADE decision 0002 point 21.3); the numbers are these.
  { kind: 'text', name: 'kvkNumber', section: 'commerce.settings.sections.invoices', label: 'commerce.settings.kvkNumber', help: 'commerce.settings.kvkNumberHelp', maxLength: 20 },
  { kind: 'text', name: 'sellerVatNumber', section: 'commerce.settings.sections.invoices', label: 'commerce.settings.sellerVatNumber', help: 'commerce.settings.sellerVatNumberHelp', maxLength: 20 }
] as const satisfies readonly FieldDescriptor[]

/** The settings' values as SHADE gives them: every field, a stored value that fits or else its default. */
export type ShopSettingValues = InferSettings<typeof SETTINGS_FIELDS>
