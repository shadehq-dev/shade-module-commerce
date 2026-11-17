import { defineCollection, type CollectionAction } from '@shadestack/plugin-sdk/shared'

/*
 * The catalogue is editable, versioned content: collections (tables generated like any collection).
 * Stock is NOT here: it changes with every order and must never be reset by publishing or restoring an old
 * product version. It lives in the plugin's `commerce_stock` table, keyed by SKU.
 */

export const categories = defineCollection({
  slug: 'commerce-categories',
  labels: { singular: 'Category', plural: 'Categories' },
  titleField: 'title',
  slugField: 'slug',
  fields: [
    { kind: 'text', name: 'title', label: 'Title', required: true },
    { kind: 'slug', name: 'slug', label: 'Slug', required: true, unique: true, from: 'title' },
    { kind: 'textarea', name: 'description', label: 'Description' },
    { kind: 'image', name: 'image', label: 'Image' }
  ],
  admin: { group: 'Shop', icon: 'i-lucide-folder', listColumns: ['title', 'slug', 'status'] },
  publicApi: {}
})

export const products = defineCollection({
  slug: 'commerce-products',
  labels: { singular: 'Product', plural: 'Products' },
  titleField: 'title',
  slugField: 'slug',
  fields: [
    { kind: 'text', name: 'title', label: 'Title', required: true, index: true },
    { kind: 'slug', name: 'slug', label: 'Slug', required: true, unique: true, from: 'title' },
    { kind: 'richtext', name: 'description', label: 'Description' },
    { kind: 'relation', name: 'category', label: 'Category', to: 'commerce-categories' },
    // Prices include VAT; the category says at which rate (decision 0018): the rate per category and country is the
    // shop's VAT rates (`server/eu-vat.ts`, `server/vat-rates.ts`), so a rate change never needs the products edited.
    {
      kind: 'select',
      name: 'vatCategory',
      label: 'VAT category',
      help: "Prices include VAT. Reduced: food, books and other reduced-rate goods. The rates per country are in the shop's VAT rates settings.",
      required: true,
      translatable: false,
      defaultValue: 'standard',
      options: [{ label: 'Standard rate', value: 'standard' }, { label: 'Reduced rate', value: 'reduced' }, { label: 'Zero rate', value: 'zero' }]
    },
    {
      kind: 'repeater',
      name: 'images',
      label: 'Images',
      max: 12,
      fields: [{ kind: 'image', name: 'image', label: 'Image', required: true }]
    },
    {
      kind: 'repeater',
      name: 'variants',
      label: 'Variants',
      min: 1,
      max: 50,
      itemLabel: 'label',
      addLabel: 'Add variant',
      fields: [
        { kind: 'text', name: 'sku', label: 'SKU', required: true, translatable: false, help: 'Unique across all products (checked when publishing); stock is tracked per SKU.' },
        { kind: 'text', name: 'label', label: 'Label', help: 'e.g. "Large / Blue". Empty for single-variant products.' },
        { kind: 'money', name: 'priceCents', label: 'Price', required: true, min: 0 },
        { kind: 'money', name: 'compareAtCents', label: 'Compare-at price', min: 0 },
        { kind: 'toggle', name: 'trackStock', label: 'Track stock' },
        { kind: 'number', name: 'weightGrams', label: 'Weight (grams)', min: 0, max: 1_000_000, help: 'With the packaging, for shipping by weight. Empty: weighs nothing.' }
      ]
    },
    {
      kind: 'group',
      name: 'seo',
      label: 'SEO',
      fields: [
        { kind: 'text', name: 'title', label: 'SEO title', maxLength: 120 },
        { kind: 'textarea', name: 'description', label: 'Meta description', maxLength: 320 }
      ]
    }
  ],
  admin: { group: 'Shop', icon: 'i-lucide-package', listColumns: ['title', 'category', 'status', 'updatedAt'] },
  publicApi: {},
  // Every product gets its own page, built from the page marked as the products' template (decision 0013).
  itemPages: true,
  // Product copy is a good AI task; prices are reviewed by a human before publishing anyway.
  ai: { read: true, write: true },
  access: {
    editor: ['read', 'create', 'update', 'publish', 'delete'],
    ai: ['read', 'create', 'update']
  }
})

declare module '@shadestack/plugin-sdk/shared' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface ActionRegistry extends Record<CollectionAction<'commerce-categories' | 'commerce-products'>, true> {}
}
