import * as z from 'zod'
import { defineBlock } from '@shadestack/plugin-sdk/shared'

const text = (max: number) => z.string().trim().max(max)

/**
 * The shop's products as cards (decision 0005: the first plugin data block, with "what to show"). Each card gets
 * an "Add to cart" button when the product has one variant, otherwise a link to its page.
 */
export const productGridBlock = defineBlock({
  type: 'commerce.product-grid',
  label: 'Product grid',
  icon: 'i-lucide-shopping-bag',
  category: 'content',
  description: 'Products of the shop as cards, with the fields you choose and a button to buy.',
  props: z.strictObject({
    /** Always the shop's products (decision 20): the Cards block shows other sources. */
    source: z.literal('commerce.products'),
    parameters: z.record(z.string(), z.unknown()),
    show: z.array(z.strictObject({ id: z.string().max(40).optional(), field: z.string().regex(/^[a-zA-Z]\w*$/).max(64), label: text(80) })).max(12),
    columns: z.enum(['2', '3', '4']),
    buttonLabel: text(40),
    viewLabel: text(40),
    empty: text(200)
  }),
  fields: [
    { kind: 'select', name: 'columns', label: 'Items per row', required: true, options: [{ label: '2', value: '2' }, { label: '3', value: '3' }, { label: '4', value: '4' }] },
    { kind: 'text', name: 'buttonLabel', label: 'Button label', maxLength: 40 },
    { kind: 'text', name: 'viewLabel', label: 'Link label (products with choices)', maxLength: 40 },
    { kind: 'text', name: 'empty', label: 'Text when there are no products', maxLength: 200 }
  ],
  variants: [{ value: 'cards', label: 'Cards' }],
  defaultVariant: 'cards',
  defaultProps: {
    source: 'commerce.products',
    parameters: { sort: 'newest', limit: 12, category: null },
    show: [{ field: 'image', label: '' }, { field: 'title', label: '' }, { field: 'price', label: '' }],
    columns: '3',
    buttonLabel: 'Add to cart',
    viewLabel: 'View',
    empty: ''
  },
  showsFields: true,
  dataSource: 'commerce.products'
})

/** One variant as the product template binds it (`{ bind: 'variants' }`). */
const Variant = z.looseObject({ sku: z.string().optional(), label: z.string().nullable().optional(), priceCents: z.number().optional() })

/**
 * Buying a product, on its page (the products' item template): a choice of variant when there are several, the
 * price, a stock signal, and the button. Bind its variants to the product's `variants`.
 */
export const addToCartBlock = defineBlock({
  type: 'commerce.add-to-cart',
  label: 'Add to cart',
  icon: 'i-lucide-shopping-cart',
  category: 'form',
  description: 'Price, choice of variant and the button, for a product page.',
  props: z.strictObject({
    variants: z.array(Variant).max(50),
    buttonLabel: text(40),
    addedText: text(120)
  }),
  fields: [
    { kind: 'text', name: 'buttonLabel', label: 'Button label', maxLength: 40 },
    { kind: 'text', name: 'addedText', label: 'Text after adding', maxLength: 120 }
  ],
  variants: [{ value: 'default', label: 'Default' }],
  defaultVariant: 'default',
  defaultProps: { variants: [], buttonLabel: 'Add to cart', addedText: 'Added to your cart.' }
})

/** The cart and checkout: what is in it at today's prices, the delivery details, and on to Mollie. */
export const cartBlock = defineBlock({
  type: 'commerce.cart',
  label: 'Cart and checkout',
  icon: 'i-lucide-shopping-basket',
  category: 'form',
  description: 'The visitor\'s cart, delivery details and the button to pay.',
  props: z.strictObject({
    headline: text(120),
    emptyText: text(200),
    checkoutLabel: text(40),
    /** Label of the terms checkbox; empty = no checkbox. */
    termsLabel: text(300)
  }),
  fields: [
    { kind: 'text', name: 'headline', label: 'Headline', maxLength: 120 },
    { kind: 'text', name: 'emptyText', label: 'Text for an empty cart', maxLength: 200 },
    { kind: 'text', name: 'checkoutLabel', label: 'Button label', maxLength: 40 },
    { kind: 'text', name: 'termsLabel', label: 'Terms checkbox label', help: 'Leave empty for no checkbox.', maxLength: 300 }
  ],
  variants: [{ value: 'default', label: 'Default' }],
  defaultVariant: 'default',
  defaultProps: { headline: 'Your cart', emptyText: 'Your cart is empty.', checkoutLabel: 'Pay', termsLabel: '' }
})

/** Where Mollie sends customers back (the shop's order page): the order's status, and a thank-you once paid. */
export const orderStatusBlock = defineBlock({
  type: 'commerce.order-status',
  label: 'Order status',
  icon: 'i-lucide-receipt',
  category: 'content',
  description: 'For the order page customers return to after paying.',
  props: z.strictObject({
    paidText: text(300),
    pendingText: text(300),
    failedText: text(300)
  }),
  fields: [
    { kind: 'textarea', name: 'paidText', label: 'When paid', rows: 2, maxLength: 300 },
    { kind: 'textarea', name: 'pendingText', label: 'While the payment is processed', rows: 2, maxLength: 300 },
    { kind: 'textarea', name: 'failedText', label: 'When the payment did not go through', rows: 2, maxLength: 300 }
  ],
  variants: [{ value: 'default', label: 'Default' }],
  defaultVariant: 'default',
  defaultProps: {
    paidText: 'Thank you! Your order is paid; a confirmation is on its way by email.',
    pendingText: 'We are waiting for your payment to come through…',
    failedText: 'The payment did not go through. Your cart is still there, so you can try again.'
  }
})

export const commerceBlocks = [productGridBlock, addToCartBlock, cartBlock, orderStatusBlock]
