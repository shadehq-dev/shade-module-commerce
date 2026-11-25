import type { TreeNode } from '@shadestack/plugin-website/sdk'
import { asFlag, binary, bound, call, each, el, introHead, kw, labelledField, lit, literal, not, num, on, outcomes, path, pct, px, radius, rem, routeCall, show, sides, stack, stateIs, style, t, themeBorder, themeButton, themeControl, themeIntroStyles, v, when, words } from '@shadestack/plugin-website/sdk'
import type { StarterExpression, StarterValue, StarterWords, StyleDeclarations } from '@shadestack/plugin-website/sdk'

/*
 * The shop's starter components for the website editor (SHADE decisions 0009 and 0013; Dimitri, 29 October 2026): the
 * old shop blocks rebuilt from elements. The website plugin lists them on its Components screen; an admin adds one to
 * the library, where it is an ordinary component. They are data, checked by the website plugin as any component when
 * added; their texts are keys of the plugin's `locales/` files (`t('starters.cart.label')`) and they style themselves with the theme's variables.
 *
 * - Product grid: the products data source as cards (image, title, price), each linking to its product's own page.
 * - Add to cart: on a product's page (its `product` setting bound to the product's slug), its variants and prices
 *   (`GET /product`), a choice when there is one, a quantity, and `POST /cart/add`. The cart is on the server; the
 *   browser keeps only its id, a kept state `cart` every island of the site with one shares.
 * - Cart: what is in the cart at today's prices with shipping and VAT for the delivery country (`GET /cart/view`), the
 *   quantities to change, the delivery details and `POST /cart/checkout` (idempotent), then the payment page; the
 *   order's id is kept for the order page.
 * - Order status: the kept order's status (`GET /order-status`), checked again every few seconds while the payment is
 *   being processed; once shipped with a tracking number, the carrier and the number, linked to a known carrier's page.
 * - My orders: for the account page, a signed-in visitor's own orders (`GET /my/orders`, those placed with their
 *   account's address), newest first, with their status and total. Anyone else is asked to sign in.
 */

// ─── formulas, as the tree stores them ─────────────────────────────────────────────────────────────────────────────

// ─── nodes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const route = routeCall('commerce')
const set = (state: string, value: StarterExpression) => ({ action: 'setState', state, value })

/** A text input of the form, named for the route. */
const input = (id: string, name: string, extra: Record<string, unknown> = {}): TreeNode =>
  el(id, 'input', [], Object.fromEntries(Object.entries({ name, ...extra }).map(([key, value]) => [key, literal(value)])))

/**
 * The states the shop's cart shares with the lookup blocks of other plugins (the Dutch services plugin's address and
 * company lookups): kept for the browser's session only, since a typed address is personal, and cleared when the order
 * is placed. A block fills them in; the cart's fields show them and change them as the visitor types.
 */
export const SHARED_STATES = ['addrStreet', 'addrNumber', 'addrPostcode', 'addrTown', 'bizName', 'bizKvk'] as const

/** A form field showing one of the shared states, and writing to it as the visitor types. */
const sharedInput = (id: string, name: string, state: typeof SHARED_STATES[number], extra: Record<string, unknown> = {}): TreeNode =>
  el(id, 'input', [], {
    ...Object.fromEntries(Object.entries({ name, ...extra }).map(([key, value]) => [key, literal(value)])),
    value: bound(path('state', state))
  }, [on('input', set(state, path('event', 'value')))])

const introProps = {
  headline: { type: 'text', label: t('starters.common.headline') },
  intro: { type: 'text', label: t('starters.common.intro') }
}

// ─── styles, from the theme's variables ─────────────────────────────────────────────────────────────────────────────

const fieldStyles = (...ids: string[]) => Object.fromEntries(ids.flatMap(id => [[id, style(stack('space-1'))], [`${id}-control`, style(themeControl())]]))
const hidden = style({ display: kw('none') })

// ─── Product grid ───────────────────────────────────────────────────────────────────────────────────────────────────

const grid = {
  name: 'commerce-product-grid',
  label: t('starters.grid.label'),
  description: t('starters.grid.description'),
  component: {
    tree: {
      version: 2,
      nodes: [el('grid-root', 'section', [
        introHead('grid'),
        el('grid-list', 'ul', [
          each('grid-each', path('props', 'products'), 'product', path('product', 'id'), [
            el('grid-item', 'li', [
              when('grid-image-if', not(call('isEmpty', path('product', 'image'))), [el('grid-image', 'img', [], { src: bound(path('product', 'image')), alt: literal(t('starters.grid.imageAlt')) })]),
              el('grid-title', 'h3', [
                // A link to its page when it has one, else the title alone.
                { ...when('grid-link-if', not(call('isEmpty', path('product', 'path'))), [el('grid-link', 'a', [show('grid-link-text', path('product', 'title'))], { href: bound(path('product', 'path')) })]), else: [show('grid-plain-text', path('product', 'title'))] } as TreeNode
              ]),
              el('grid-price', 'p', [
                // On a reduction: the lowest price of the 30 days before it, struck through (SH1).
                when('grid-was-if', not(call('isEmpty', path('product', 'was'))), [el('grid-was', 's', [show('grid-was-text', path('product', 'was'))]), words('grid-was-gap', t('starters.grid.gap'))]),
                show('grid-price-text', path('product', 'price'))
              ])
            ])
          ], [el('grid-empty', 'li', [show('grid-empty-text', path('props', 'empty'))])])
        ])
      ])]
    },
    props: {
      ...introProps,
      products: { type: 'source', source: 'commerce.products', label: t('starters.grid.propProducts') },
      empty: { type: 'text', label: t('starters.grid.propEmpty') }
    },
    variants: {
      cards: { label: t('starters.grid.variantCards') },
      plain: { label: t('starters.grid.variantPlain'), classes: ['commerce-product-grid-plain'] }
    },
    defaultVariant: 'cards',
    defaults: {
      headline: t('starters.grid.defaultHeadline'),
      intro: t('starters.grid.defaultIntro'),
      products: { source: 'commerce.products' },
      empty: t('starters.grid.defaultEmpty')
    }
  },
  local: {
    ...themeIntroStyles('grid'),
    'grid-root': style(stack('space-6')),
    'grid-list': style({ ...stack('space-6'), ...sides('padding', px(0)), 'list-style-type': kw('none'), 'grid-template-columns': { kind: 'tracks', repeat: 'auto-fill', tracks: [{ kind: 'minmax', min: rem(14), max: { kind: 'length', value: 1, unit: 'fr' } }] } }),
    'grid-item': style({ ...stack('space-2'), ...sides('padding', v('space-4')), ...themeBorder(), ...radius(v('radius')), 'background-color': v('color-surface') }),
    'grid-image': style({ 'width': pct(100), 'aspect-ratio': { kind: 'ratio', width: 4, height: 3 }, 'object-fit': kw('cover'), ...radius(v('radius')) }),
    'grid-title': style({ 'font-family': v('font-heading'), 'font-size': v('text-lg') }),
    'grid-link': style({ color: v('color-text') }),
    'grid-price': style({ 'font-weight': num(600) }),
    'grid-was': style({ 'color': v('color-muted'), 'font-weight': num(400) })
  },
  classes: [{ id: 'commerce-product-grid-plain', name: 'commerce-product-grid-plain', rules: [{ declarations: { 'border-top-width': px(0), 'border-right-width': px(0), 'border-bottom-width': px(0), 'border-left-width': px(0) } }] }]
}

// ─── Add to cart ────────────────────────────────────────────────────────────────────────────────────────────────────

const addToCart = {
  name: 'commerce-add-to-cart',
  label: t('starters.addToCart.label'),
  description: t('starters.addToCart.description'),
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'add-island',
        type: 'island',
        render: 'client',
        state: {
          product: { type: 'answer', route: { plugin: 'commerce', method: 'GET', route: '/product' }, initial: literal(null) },
          added: { type: 'answer', route: { plugin: 'commerce', method: 'POST', route: '/cart/add' }, initial: literal(null) },
          cart: { type: 'text', kept: true, initial: literal('') },
          loading: { type: 'text', initial: literal('') },
          adding: { type: 'text', initial: literal('') }
        },
        children: [el('add-root', 'div', [
          when('add-missing', stateIs('loading', 'refused'), [el('add-missing-text', 'p', [words('add-missing-words', t('starters.addToCart.notForSale'))])]),
          when('add-ready', stateIs('loading', 'done'), [
            el('add-form', 'form', [
              when('add-choose', asFlag(path('state', 'product', 'choose')), [
                labelledField('add-variant', t('starters.addToCart.choose'), el('add-variant-control', 'select', [
                  each('add-variants', path('state', 'product', 'variants'), 'variant', path('variant', 'sku'), [
                    el('add-variant-option', 'option', [
                      show('add-variant-option-text', binary('+', binary('+', path('variant', 'label'), lit(' — ')), path('variant', 'price'))),
                      when('add-variant-gone', not(path('variant', 'available')), [words('add-variant-gone-text', t('starters.addToCart.soldOut'))])
                    ], { value: bound(path('variant', 'sku')) })
                  ])
                ], { name: literal('sku'), required: literal(true) }))
              ]),
              when('add-single', not(asFlag(path('state', 'product', 'choose'))), [
                el('add-sku', 'input', [], { type: literal('hidden'), name: literal('sku'), value: bound(binary('??', path('state', 'product', 'sku'), lit(''))) }),
                el('add-price', 'p', [show('add-price-text', binary('??', path('state', 'product', 'price'), lit('')))]),
                // On a reduction: the lowest price of the 30 days before it, said in words (SH1).
                when('add-was-if', not(call('isEmpty', binary('??', path('state', 'product', 'was'), lit('')))), [
                  el('add-was', 'p', [words('add-was-label', t('starters.addToCart.was')), show('add-was-text', path('state', 'product', 'was'))])
                ])
              ]),
              labelledField('add-quantity', t('starters.addToCart.quantity'), input('add-quantity-control', 'quantity', { type: 'number', min: '1', max: '99', value: '1', required: true })),
              el('add-submit', 'button', [show('add-submit-text', path('props', 'buttonLabel'))], { type: literal('submit') }),
              outcomes('add-status', 'adding', {
                sending: t('starters.addToCart.sending'),
                done: [show('add-status-done-text', path('props', 'addedText')), words('add-status-done-gap', t('starters.addToCart.gap')), el('add-status-cart', 'a', [words('add-status-cart-text', t('starters.addToCart.toCart'))], { href: bound(path('props', 'cartPage')) })],
                refused: t('starters.addToCart.refused'),
                busy: t('starters.addToCart.busy'),
                failed: t('starters.addToCart.failed')
              })
            ], undefined, [
              on('submit', route('POST', '/cart/add', { form: true, body: { cart: path('state', 'cart') }, result: 'added', status: 'adding' }), set('cart', binary('??', path('state', 'added', 'id'), path('state', 'cart'))))
            ])
          ])
        ], undefined, [on('load', route('GET', '/product', { query: { slug: path('props', 'product'), locale: path('page', 'language') }, result: 'product', status: 'loading' }))])]
      }]
    },
    props: {
      product: { type: 'text', translatable: false, label: t('starters.addToCart.propProduct') },
      buttonLabel: { type: 'text', label: t('starters.addToCart.propButton') },
      addedText: { type: 'text', label: t('starters.addToCart.propAdded') },
      cartPage: { type: 'link', label: t('starters.addToCart.propCartPage') }
    },
    defaults: {
      product: '',
      buttonLabel: t('starters.addToCart.defaultButton'),
      addedText: t('starters.addToCart.defaultAdded'),
      cartPage: { kind: 'url', url: '/winkelwagen' }
    }
  },
  local: {
    'add-root': style({ ...stack('space-4'), 'max-width': rem(28) }),
    'add-form': style(stack('space-3')),
    ...fieldStyles('add-variant', 'add-quantity'),
    'add-price': style({ 'font-size': v('text-xl'), 'font-weight': num(600) }),
    'add-submit': style({ ...themeButton(true), 'justify-self': kw('start') }),
    'add-status': style({ 'font-weight': num(600) })
  },
  classes: []
}

// ─── Cart ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The cart again, at today's prices, for the delivery country and VAT number chosen. */
const viewCart = route('GET', '/cart/view', {
  query: { cart: path('state', 'cart'), locale: path('page', 'language'), country: path('state', 'country'), vatNumber: path('state', 'vat') },
  result: 'view',
  status: 'loading'
})
const filled = binary('>', binary('??', path('state', 'view', 'count'), lit(0)), lit(0))
const cell = (id: string, tag: 'td' | 'th', children: TreeNode[], attributes?: Record<string, StarterValue>) => el(id, tag, children, attributes)

const cart = {
  name: 'commerce-cart',
  label: t('starters.cart.label'),
  description: t('starters.cart.description'),
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'cart-island',
        type: 'island',
        render: 'client',
        state: {
          view: { type: 'answer', route: { plugin: 'commerce', method: 'GET', route: '/cart/view' }, initial: literal(null) },
          placed: { type: 'answer', route: { plugin: 'commerce', method: 'POST', route: '/cart/checkout' }, initial: literal(null) },
          coded: { type: 'answer', route: { plugin: 'commerce', method: 'POST', route: '/cart/code' }, initial: literal(null) },
          code: { type: 'text', initial: literal('') },
          coding: { type: 'text', initial: literal('') },
          cart: { type: 'text', kept: true, initial: literal('') },
          order: { type: 'text', kept: true, initial: literal('') },
          ...Object.fromEntries(SHARED_STATES.map(state => [state, { type: 'text', kept: 'session', initial: literal('') }])),
          country: { type: 'text', initial: literal('NL') },
          vat: { type: 'text', initial: literal('') },
          business: { type: 'boolean', initial: literal(false) },
          loading: { type: 'text', initial: literal('') },
          changing: { type: 'text', initial: literal('') },
          paying: { type: 'text', initial: literal('') }
        },
        children: [el('cart-root', 'div', [
          introHead('cart'),
          when('cart-offline', binary('||', stateIs('loading', 'failed'), stateIs('loading', 'busy')), [el('cart-offline-text', 'p', [words('cart-offline-words', t('starters.cart.offline'))])]),
          when('cart-empty', binary('&&', stateIs('loading', 'done'), not(filled)), [el('cart-empty-text', 'p', [show('cart-empty-words', path('props', 'empty'))])]),
          when('cart-filled', filled, [
            el('cart-table', 'table', [
              el('cart-caption', 'caption', [words('cart-caption-text', t('starters.cart.caption'))]),
              el('cart-thead', 'thead', [el('cart-head-row', 'tr', [
                cell('cart-head-product', 'th', [words('cart-head-product-text', t('starters.cart.headProduct'))], { scope: literal('col') }),
                cell('cart-head-quantity', 'th', [words('cart-head-quantity-text', t('starters.cart.headQuantity'))], { scope: literal('col') }),
                cell('cart-head-amount', 'th', [words('cart-head-amount-text', t('starters.cart.headAmount'))], { scope: literal('col') }),
                cell('cart-head-remove', 'th', [words('cart-head-remove-text', t('starters.cart.headRemove'))], { scope: literal('col') })
              ])]),
              el('cart-body', 'tbody', [
                each('cart-lines', path('state', 'view', 'lines'), 'line', path('line', 'sku'), [
                  el('cart-line', 'tr', [
                    cell('cart-line-title', 'td', [show('cart-line-title-text', path('line', 'title'))]),
                    cell('cart-line-quantity', 'td', [el('cart-line-quantity-control', 'input', [], {
                      'type': literal('number'),
                      'min': literal('0'),
                      'max': literal('99'),
                      'value': bound(call('formatNumber', path('line', 'quantity'), lit(0))),
                      'aria-label': literal(t('starters.cart.quantityAria'))
                    }, [on('change', route('POST', '/cart/set', { body: { cart: path('state', 'cart'), sku: path('line', 'sku'), quantity: path('event', 'value') }, status: 'changing' }), viewCart)])]),
                    cell('cart-line-amount', 'td', [show('cart-line-amount-text', path('line', 'amount'))]),
                    cell('cart-line-remove', 'td', [el('cart-line-remove-button', 'button', [words('cart-line-remove-text', t('starters.cart.removeSign'))], {
                      'type': literal('button'),
                      'aria-label': literal(t('starters.cart.removeAria'))
                    }, [on('click', route('POST', '/cart/set', { body: { cart: path('state', 'cart'), sku: path('line', 'sku'), quantity: lit(0) }, status: 'changing' }), viewCart)])])
                  ])
                ])
              ]),
              el('cart-foot', 'tfoot', [
                el('cart-subtotal', 'tr', [cell('cart-subtotal-label', 'th', [words('cart-subtotal-text', t('starters.cart.subtotal'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-subtotal-amount', 'td', [show('cart-subtotal-value', binary('??', path('state', 'view', 'subtotal'), lit('')))], { colspan: literal(2) })]),
                // The promotions that apply (SH1), each with what it takes off.
                each('cart-discounts', path('state', 'view', 'discounts'), 'discount', path('discount', 'name'), [
                  el('cart-discount-row', 'tr', [cell('cart-discount-label', 'th', [show('cart-discount-name', path('discount', 'name'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-discount-amount', 'td', [show('cart-discount-value', path('discount', 'amount'))], { colspan: literal(2) })])
                ]),
                el('cart-shipping', 'tr', [cell('cart-shipping-label', 'th', [words('cart-shipping-text', t('starters.cart.shipping'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-shipping-amount', 'td', [show('cart-shipping-value', binary('??', path('state', 'view', 'shipping'), lit('')))], { colspan: literal(2) })]),
                el('cart-total', 'tr', [cell('cart-total-label', 'th', [words('cart-total-text', t('starters.cart.total'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-total-amount', 'td', [show('cart-total-value', binary('??', path('state', 'view', 'total'), lit('')))], { colspan: literal(2) })]),
                each('cart-vat', path('state', 'view', 'vat'), 'vat', path('vat', 'rate'), [
                  el('cart-vat-row', 'tr', [cell('cart-vat-label', 'th', [words('cart-vat-text', t('starters.cart.vatOf')), show('cart-vat-rate', path('vat', 'rate'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-vat-amount', 'td', [show('cart-vat-value', path('vat', 'amount'))], { colspan: literal(2) })])
                ]),
                when('cart-reverse', asFlag(path('state', 'view', 'reverseCharge')), [
                  el('cart-reverse-row', 'tr', [cell('cart-reverse-label', 'th', [words('cart-reverse-text', t('starters.cart.reverseCharge'))], { scope: literal('row'), colspan: literal(4) })])
                ])
              ])
            ]),
            outcomes('cart-change-status', 'changing', {
              refused: t('starters.cart.changeRefused'),
              failed: t('starters.cart.changeFailed')
            }),
            // A discount code (SH1): its own small form, tried at `POST /cart/code`, then the cart again.
            el('cart-code-form', 'form', [
              labelledField('cart-code', t('starters.cart.code'), el('cart-code-control', 'input', [], { name: literal('code'), maxlength: literal(40), autocomplete: literal('off') }, [on('input', set('code', path('event', 'value')))])),
              el('cart-code-apply', 'button', [words('cart-code-apply-text', t('starters.cart.codeApply'))], { type: literal('submit') }),
              when('cart-code-answer-if', not(call('isEmpty', binary('??', path('state', 'coded', 'message'), lit('')))), [el('cart-code-answer', 'p', [show('cart-code-answer-text', path('state', 'coded', 'message'))], { role: literal('status') })]),
              when('cart-code-message-if', not(call('isEmpty', binary('??', path('state', 'view', 'codeMessage'), lit('')))), [el('cart-code-message', 'p', [show('cart-code-message-text', path('state', 'view', 'codeMessage'))], { role: literal('status') })]),
              outcomes('cart-code-status', 'coding', { failed: t('starters.cart.changeFailed') })
            ], undefined, [on('submit',
              route('POST', '/cart/code', { body: { cart: path('state', 'cart'), code: path('state', 'code'), locale: path('page', 'language') }, result: 'coded', status: 'coding' }),
              viewCart
            )]),
            el('cart-form', 'form', [
              el('cart-details', 'h3', [words('cart-details-text', t('starters.cart.details'))]),
              labelledField('cart-name', t('starters.cart.name'), input('cart-name-control', 'fullName', { required: true, maxlength: 120, autocomplete: 'name' })),
              labelledField('cart-email', t('starters.cart.email'), input('cart-email-control', 'email', { type: 'email', required: true, maxlength: 254, autocomplete: 'email' })),
              labelledField('cart-line1', t('starters.cart.line1'), sharedInput('cart-line1-control', 'line1', 'addrStreet', { required: true, maxlength: 200, autocomplete: 'address-line1' })),
              labelledField('cart-house-number', t('starters.cart.houseNumber'), sharedInput('cart-house-number-control', 'houseNumber', 'addrNumber', { required: true, maxlength: 10 })),
              labelledField('cart-line2', t('starters.cart.line2'), input('cart-line2-control', 'line2', { maxlength: 200, autocomplete: 'address-line2' })),
              labelledField('cart-postal', t('starters.cart.postal'), sharedInput('cart-postal-control', 'postalCode', 'addrPostcode', { required: true, maxlength: 20, autocomplete: 'postal-code' })),
              labelledField('cart-city', t('starters.cart.city'), sharedInput('cart-city-control', 'city', 'addrTown', { required: true, maxlength: 100, autocomplete: 'address-level2' })),
              labelledField('cart-country', t('starters.cart.country'), el('cart-country-control', 'select', [
                each('cart-countries', path('state', 'view', 'countries'), 'country', path('country', 'code'), [
                  el('cart-country-option', 'option', [show('cart-country-option-text', path('country', 'name'))], { value: bound(path('country', 'code')) })
                ])
              ], { name: literal('country'), autocomplete: literal('country') }, [on('change', set('country', path('event', 'value')), viewCart)])),
              when('cart-business-if', asFlag(path('state', 'view', 'businessCustomers')), [
                el('cart-business', 'label', [
                  el('cart-business-control', 'input', [], { type: literal('checkbox'), name: literal('isBusiness') }, [on('change', { action: 'toggleState', state: 'business' })]),
                  el('cart-business-words', 'span', [words('cart-business-text', t('starters.cart.business'))])
                ]),
                when('cart-business-fields', path('state', 'business'), [
                  labelledField('cart-company', t('starters.cart.company'), sharedInput('cart-company-control', 'company', 'bizName', { maxlength: 200, autocomplete: 'organization' })),
                  labelledField('cart-kvk-number', t('starters.cart.kvkNumber'), sharedInput('cart-kvk-number-control', 'kvkNumber', 'bizKvk', { maxlength: 8 })),
                  labelledField('cart-vat-number', t('starters.cart.vatNumber'), el('cart-vat-number-control', 'input', [], { name: literal('vatNumber'), maxlength: literal(20) }, [on('change', set('vat', path('event', 'value')), viewCart)]))
                ])
              ]),
              el('cart-honeypot', 'div', [labelledField('cart-website', t('starters.cart.website'), input('cart-website-control', 'website', { tabindex: -1, autocomplete: 'off' }))]),
              when('cart-terms-if', asFlag(path('state', 'view', 'requireTerms')), [
                el('cart-terms', 'label', [
                  el('cart-terms-control', 'input', [], { type: literal('checkbox'), name: literal('consent'), required: literal(true) }),
                  el('cart-terms-words', 'span', [show('cart-terms-text', path('state', 'view', 'termsText'))])
                ])
              ]),
              el('cart-pay', 'button', [show('cart-pay-text', path('props', 'checkoutLabel'))], { type: literal('submit') }),
              outcomes('cart-pay-status', 'paying', {
                sending: t('starters.cart.sending'),
                done: t('starters.cart.done'),
                // Also when three orders of this address or connection still wait for payment (security review S2).
                refused: t('starters.cart.refused'),
                busy: t('starters.cart.busy'),
                failed: t('starters.cart.failed')
              })
            ], undefined, [on('submit',
              route('POST', '/cart/checkout', { form: true, body: { cart: path('state', 'cart'), locale: path('page', 'language') }, idempotent: true, result: 'placed', status: 'paying' }),
              // The order for the order page; the cart is gone once its order is placed.
              set('order', binary('??', path('state', 'placed', 'order'), lit(''))),
              set('cart', lit('')),
              // What was typed or looked up is personal: gone with the order.
              ...SHARED_STATES.map(state => set(state, lit(''))),
              { action: 'navigate', to: bound(binary('??', path('state', 'placed', 'pay'), lit('/'))) }
            )])
          ])
        ], undefined, [on('load', viewCart)])]
      }]
    },
    props: {
      ...introProps,
      empty: { type: 'text', label: t('starters.cart.propEmpty') },
      checkoutLabel: { type: 'text', label: t('starters.cart.propCheckout') }
    },
    defaults: {
      headline: t('starters.cart.defaultHeadline'),
      intro: t('starters.cart.defaultIntro'),
      empty: t('starters.cart.defaultEmpty'),
      checkoutLabel: t('starters.cart.defaultCheckout')
    }
  },
  local: {
    ...themeIntroStyles('cart'),
    'cart-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'cart-table': style({ width: pct(100) }),
    'cart-caption': style({ 'text-align': kw('left'), 'font-weight': num(600) }),
    'cart-line-quantity-control': style({ ...themeControl(), 'width': rem(5) }),
    'cart-line-remove-button': style(themeButton(false)),
    'cart-form': style(stack('space-3')),
    'cart-code-form': style({ 'display': kw('flex'), 'flex-wrap': kw('wrap'), 'align-items': kw('end'), 'column-gap': v('space-2'), 'row-gap': v('space-2') }),
    'cart-code': style(stack('space-1')),
    'cart-code-control': style(themeControl()),
    'cart-code-apply': style(themeButton(false)),
    'cart-code-answer': style({ 'flex-basis': pct(100) }),
    'cart-code-message': style({ 'flex-basis': pct(100) }),
    ...fieldStyles('cart-name', 'cart-email', 'cart-line1', 'cart-house-number', 'cart-line2', 'cart-postal', 'cart-city', 'cart-country', 'cart-company', 'cart-kvk-number', 'cart-vat-number'),
    'cart-business': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'cart-terms': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'cart-honeypot': hidden,
    'cart-pay': style({ ...themeButton(true), 'justify-self': kw('start') }),
    'cart-pay-status': style({ 'font-weight': num(600) })
  },
  classes: []
}

// ─── Order status ───────────────────────────────────────────────────────────────────────────────────────────────────

const orderStatus = {
  name: 'commerce-order-status',
  label: t('starters.orderStatus.label'),
  description: t('starters.orderStatus.description'),
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'order-island',
        type: 'island',
        render: 'client',
        state: {
          status: { type: 'answer', route: { plugin: 'commerce', method: 'GET', route: '/order-status' }, initial: literal(null) },
          order: { type: 'text', kept: true, initial: literal('') },
          loading: { type: 'text', initial: literal('') }
        },
        children: [el('order-root', 'div', [
          introHead('order'),
          el('order-state', 'output', [
            when('order-none', binary('||', stateIs('loading', 'refused'), binary('&&', stateIs('loading', 'done'), call('isEmpty', path('state', 'order')))), [words('order-none-text', t('starters.orderStatus.none'))]),
            when('order-paid', binary('||', binary('==', path('state', 'status', 'status'), lit('paid')), binary('==', path('state', 'status', 'status'), lit('fulfilled'))), [
              show('order-paid-text', path('props', 'paid')),
              words('order-number-label', t('starters.orderStatus.numberLabel')),
              show('order-number', binary('??', path('state', 'status', 'number'), lit('')))
            ]),
            // Shipped with a tracking number (SH3): the carrier and number, the number linking to a known carrier's
            // tracking page (an https address the shop builds, never one typed in).
            when('order-tracking', not(call('isEmpty', path('state', 'status', 'tracking', 'number'))), [
              words('order-tracking-label', t('starters.orderStatus.sentWith')),
              show('order-tracking-carrier', binary('??', path('state', 'status', 'tracking', 'carrier'), lit(''))),
              words('order-tracking-number-label', t('starters.orderStatus.trackingNumber')),
              {
                ...when('order-tracking-link-if', not(call('isEmpty', path('state', 'status', 'tracking', 'url'))), [
                  el('order-tracking-link', 'a', [show('order-tracking-link-text', binary('??', path('state', 'status', 'tracking', 'number'), lit('')))], { href: bound(path('state', 'status', 'tracking', 'url')) })
                ]),
                else: [show('order-tracking-plain', binary('??', path('state', 'status', 'tracking', 'number'), lit('')))]
              } as TreeNode
            ]),
            when('order-pending', binary('==', path('state', 'status', 'status'), lit('pending')), [show('order-pending-text', path('props', 'pending'))]),
            when('order-failed', binary('||', binary('==', path('state', 'status', 'status'), lit('failed')), binary('||', binary('==', path('state', 'status', 'status'), lit('expired')), binary('==', path('state', 'status', 'status'), lit('cancelled')))), [show('order-failed-text', path('props', 'failed'))])
          ])
        ], undefined, [on('load', route('GET', '/order-status', {
          query: { order: path('state', 'order') },
          result: 'status',
          status: 'loading',
          // Payment providers often confirm a few seconds after the customer is back: ask again as soon as the shop says
          // the order changed (realtime updates, decision 0010 point 24), and every 30 seconds in case the page missed it.
          repeat: { every: 30, while: binary('==', path('state', 'status', 'status'), lit('pending')), realtime: true }
        }))])]
      }]
    },
    props: {
      ...introProps,
      paid: { type: 'text', label: t('starters.orderStatus.propPaid') },
      pending: { type: 'text', label: t('starters.orderStatus.propPending') },
      failed: { type: 'text', label: t('starters.orderStatus.propFailed') }
    },
    defaults: {
      headline: t('starters.orderStatus.defaultHeadline'),
      intro: t('starters.orderStatus.defaultIntro'),
      paid: t('starters.orderStatus.defaultPaid'),
      pending: t('starters.orderStatus.defaultPending'),
      failed: t('starters.orderStatus.defaultFailed')
    }
  },
  local: {
    ...themeIntroStyles('order'),
    'order-root': style({ ...stack('space-4'), 'max-width': rem(40) }),
    'order-state': style({ 'font-size': v('text-lg') })
  },
  classes: []
}

// ─── My orders ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What an order's status says to its customer. */
const MY_STATUS: [string, string[], StarterWords][] = [
  ['awaiting-approval', ['awaiting-approval'], t('starters.myOrders.status.awaitingApproval')],
  ['pending', ['pending'], t('starters.myOrders.status.pending')],
  ['paid', ['paid'], t('starters.myOrders.status.paid')],
  ['fulfilled', ['fulfilled'], t('starters.myOrders.status.fulfilled')],
  ['refunded', ['refunded'], t('starters.myOrders.status.refunded')],
  ['unpaid', ['failed', 'expired', 'cancelled'], t('starters.myOrders.status.unpaid')]
]
const statusIs = (statuses: string[]): StarterExpression => statuses
  .map(status => binary('==', path('order', 'status'), lit(status)))
  .reduce((either, next) => binary('||', either, next))

const myOrders = {
  name: 'commerce-my-orders',
  label: t('starters.myOrders.label'),
  description: t('starters.myOrders.description'),
  component: {
    tree: {
      version: 2,
      nodes: [{
        id: 'my-orders-island',
        type: 'island',
        render: 'client',
        state: {
          mine: { type: 'answer', route: { plugin: 'commerce', method: 'GET', route: '/my/orders' }, initial: literal(null) },
          how: { type: 'text', initial: literal('') }
        },
        children: [el('my-orders-root', 'div', [
          introHead('my-orders'),
          when('my-orders-loading', stateIs('how', 'sending'), [el('my-orders-loading-text', 'p', [words('my-orders-loading-words', t('starters.myOrders.loading'))])]),
          when('my-orders-signin', stateIs('how', 'refused'), [
            el('my-orders-signin-text', 'p', [
              words('my-orders-signin-words', t('starters.myOrders.signInPrompt')),
              el('my-orders-signin-link', 'a', [words('my-orders-signin-link-text', t('starters.myOrders.signInLink'))], { href: bound(path('props', 'signIn')) })
            ])
          ]),
          when('my-orders-offline', binary('||', stateIs('how', 'failed'), stateIs('how', 'busy')), [el('my-orders-offline-text', 'p', [words('my-orders-offline-words', t('starters.myOrders.offline'))])]),
          when('my-orders-done', stateIs('how', 'done'), [
            el('my-orders-list', 'ul', [
              each('my-orders-order', path('state', 'mine', 'orders'), 'order', path('order', 'id'), [
                el('my-orders-item', 'li', [
                  el('my-orders-item-head', 'p', [
                    el('my-orders-item-number', 'strong', [show('my-orders-item-number-text', path('order', 'number'))]),
                    show('my-orders-item-date', binary('+', lit(' · '), call('formatDate', path('order', 'placed'), lit('medium'))))
                  ]),
                  el('my-orders-item-state', 'p', [
                    ...MY_STATUS.map(([id, statuses, text]) => when(`my-orders-item-${id}`, statusIs(statuses), [words(`my-orders-item-${id}-text`, text)])),
                    show('my-orders-item-total', binary('+', lit(' · '), path('order', 'total')))
                  ])
                ])
              ], [el('my-orders-empty', 'li', [words('my-orders-empty-text', t('starters.myOrders.empty'))])])
            ])
          ])
        ], undefined, [on('load', route('GET', '/my/orders', { query: { locale: path('page', 'language') }, result: 'mine', status: 'how' }))])]
      }]
    },
    props: {
      ...introProps,
      signIn: { type: 'link', label: t('starters.myOrders.propSignIn') }
    },
    defaults: {
      headline: t('starters.myOrders.defaultHeadline'),
      intro: t('starters.myOrders.defaultIntro'),
      signIn: { kind: 'url', url: '/account' }
    }
  },
  local: {
    ...themeIntroStyles('my-orders'),
    'my-orders-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'my-orders-list': style({ ...stack('space-3'), ...sides('padding', px(0)), 'list-style-type': kw('none') }),
    'my-orders-item': style({ ...stack('space-1'), ...sides('padding', v('space-3')), ...themeBorder(), ...radius(v('radius')) }),
    'my-orders-item-state': style({ 'color': v('color-muted') }),
    'my-orders-signin-link': style({ 'color': v('color-primary'), 'font-weight': num(600) })
  },
  classes: []
}

/** What this plugin gives the website editor (`contributes.website.starters`). */
export const STARTERS = [grid, addToCart, cart, orderStatus, myOrders]
