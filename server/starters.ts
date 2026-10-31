import type { TreeNode } from '@shadestack/plugin-sdk/shared'

/*
 * The shop's starter components for the website editor (SHADE decisions 0009 and 0013; Dimitri, 29 October 2026): the
 * old shop blocks rebuilt from elements. The website plugin lists them on its Components screen; an admin adds one to
 * the library, where it is an ordinary component. They are data, checked by the website plugin as any component when
 * added; their texts are in English and Dutch (`{ en, nl }`) and they style themselves with the theme's variables.
 *
 * - Product grid: the products data source as cards (image, title, price), each linking to its product's own page.
 * - Add to cart: on a product's page (its `product` setting bound to the product's slug), its variants and prices
 *   (`GET /product`), a choice when there is one, a quantity, and `POST /cart/add`. The cart is on the server; the
 *   browser keeps only its id, a kept state `cart` every island of the site with one shares.
 * - Cart: what is in the cart at today's prices with shipping and VAT for the delivery country (`GET /cart/view`), the
 *   quantities to change, the delivery details and `POST /cart/checkout` (idempotent), then the payment page; the
 *   order's id is kept for the order page.
 * - Order status: the kept order's status (`GET /order-status`), checked again every few seconds while the payment is
 *   being processed.
 */

type Words = { en: string, nl: string }
type Expression = Record<string, unknown>
type Value = { kind: 'literal', value: unknown } | { kind: 'binding', expression: Expression }

// ─── formulas, as the tree stores them ─────────────────────────────────────────────────────────────────────────────

const path = (root: string, ...keys: string[]): Expression => ({ type: 'path', root, keys })
const lit = (value: string | number | boolean | null): Expression => ({ type: 'literal', value })
const call = (name: string, ...args: Expression[]): Expression => ({ type: 'call', name, args })
const op = (operator: string, left: Expression, right: Expression): Expression => ({ type: 'binary', operator, left, right })
const not = (operand: Expression): Expression => ({ type: 'unary', operator: '!', operand })
const is = (state: string, status: string) => op('==', path('state', state), lit(status))
/** A value that may be nothing, as on/off: nothing is off. */
const flag = (expression: Expression) => op('??', expression, lit(false))

const literal = (value: unknown): Value => ({ kind: 'literal', value })
const bound = (expression: Expression): Value => ({ kind: 'binding', expression })

// ─── nodes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const el = (id: string, tag: string, children: TreeNode[] = [], attributes?: Record<string, Value>, events?: unknown[]): TreeNode =>
  ({ id, type: 'element', tag, ...(attributes ? { attributes } : {}), ...(events ? { events } : {}), children }) as TreeNode
const words = (id: string, value: Words): TreeNode => ({ id, type: 'text', value: literal(value) }) as TreeNode
const show = (id: string, expression: Expression): TreeNode => ({ id, type: 'text', value: bound(expression) }) as TreeNode
const when = (id: string, condition: Expression, then: TreeNode[]): TreeNode => ({ id, type: 'if', condition: bound(condition), then }) as TreeNode
const each = (id: string, source: Expression, item: string, key: Expression, children: TreeNode[], empty?: TreeNode[]): TreeNode =>
  ({ id, type: 'each', source: bound(source), item, key, children, ...(empty ? { empty } : {}) }) as unknown as TreeNode
const on = (event: string, ...actions: unknown[]) => ({ on: event, actions })
const route = (method: 'GET' | 'POST', path: string, extra: Record<string, unknown> = {}) => ({ action: 'callRoute', plugin: 'commerce', route: path, method, ...extra })
const set = (state: string, value: Expression) => ({ action: 'setState', state, value })

/** A labelled field: its words, then its control. */
const field = (id: string, label: Words, control: TreeNode): TreeNode => el(id, 'label', [el(`${id}-words`, 'span', [words(`${id}-text`, label)]), control])
/** A text input of the form, named for the route. */
const input = (id: string, name: string, extra: Record<string, unknown> = {}): TreeNode =>
  el(id, 'input', [], Object.fromEntries(Object.entries({ name, ...extra }).map(([key, value]) => [key, literal(value)])))

/** What an output shows for each of a call's outcomes, kept in the text state `state`. */
const outcomes = (id: string, state: string, texts: Record<string, Words | Expression | TreeNode[]>): TreeNode =>
  el(id, 'output', Object.entries(texts).map(([status, text]) => when(`${id}-${status}`, is(state, status),
    Array.isArray(text) ? text : 'en' in text ? [words(`${id}-${status}-text`, text as Words)] : [show(`${id}-${status}-text`, text as Expression)])))

/** A headline and an intro, each shown when filled in. */
const intro = (prefix: string): TreeNode => el(`${prefix}-head`, 'div', [
  when(`${prefix}-headline-if`, not(call('isEmpty', path('props', 'headline'))), [el(`${prefix}-headline`, 'h2', [show(`${prefix}-headline-text`, path('props', 'headline'))])]),
  when(`${prefix}-intro-if`, not(call('isEmpty', path('props', 'intro'))), [el(`${prefix}-intro`, 'p', [show(`${prefix}-intro-text`, path('props', 'intro'))])])
])
const introProps = {
  headline: { type: 'text', label: { en: 'Headline', nl: 'Kop' } },
  intro: { type: 'text', label: { en: 'Intro', nl: 'Inleiding' } }
}

// ─── styles, from the theme's variables ─────────────────────────────────────────────────────────────────────────────

type Declarations = Record<string, unknown>
const v = (name: string) => ({ kind: 'var', name })
const kw = (value: string) => ({ kind: 'keyword', value })
const px = (value: number) => ({ kind: 'length', value, unit: 'px' })
const rem = (value: number) => ({ kind: 'length', value, unit: 'rem' })
const pct = (value: number) => ({ kind: 'length', value, unit: '%' })
const num = (value: number) => ({ kind: 'number', value })
const style = (declarations: Declarations) => ({ rules: [{ declarations }] })
const stack = (gap: string): Declarations => ({ 'display': kw('grid'), 'row-gap': v(gap), 'column-gap': v(gap) })
const sides = (prefix: 'padding' | 'margin', block: unknown, inline: unknown = block): Declarations =>
  ({ [`${prefix}-top`]: block, [`${prefix}-bottom`]: block, [`${prefix}-left`]: inline, [`${prefix}-right`]: inline })
const radius = (value: unknown): Declarations =>
  ({ 'border-top-left-radius': value, 'border-top-right-radius': value, 'border-bottom-right-radius': value, 'border-bottom-left-radius': value })
const border = (): Declarations => Object.fromEntries(['top', 'right', 'bottom', 'left'].flatMap(side => [
  [`border-${side}-width`, px(1)], [`border-${side}-style`, kw('solid')], [`border-${side}-color`, v('color-border')]
]))
const control = (): Declarations => ({ ...sides('padding', v('space-2'), v('space-3')), ...border(), ...radius(v('radius')), 'font-size': v('text-base') })
const button = (primary: boolean): Declarations => ({
  ...sides('padding', v('space-2'), v('space-4')),
  ...radius(v('radius')),
  'font-weight': num(600),
  ...(primary ? { 'background-color': v('color-primary'), 'color': v('color-primary-contrast') } : border())
})
const headStyles = (prefix: string) => ({
  [`${prefix}-head`]: style({ ...stack('space-3'), 'max-width': rem(48) }),
  [`${prefix}-headline`]: style({ 'font-family': v('font-heading'), 'font-size': v('text-3xl'), 'line-height': num(1.15), 'text-wrap': kw('balance') }),
  [`${prefix}-intro`]: style({ 'color': v('color-muted'), 'font-size': v('text-lg') })
})
const fieldStyles = (...ids: string[]) => Object.fromEntries(ids.flatMap(id => [[id, style(stack('space-1'))], [`${id}-control`, style(control())]]))
const hidden = style({ display: kw('none') })

// ─── Product grid ───────────────────────────────────────────────────────────────────────────────────────────────────

const grid = {
  name: 'commerce-product-grid',
  label: { en: 'Product grid', nl: 'Productenraster' },
  description: { en: 'The shop\'s products as cards with their image, title and price, each linking to its own page.', nl: 'De producten van de winkel als kaarten met afbeelding, titel en prijs, elk met een link naar de eigen pagina.' },
  component: {
    tree: {
      version: 2,
      nodes: [el('grid-root', 'section', [
        intro('grid'),
        el('grid-list', 'ul', [
          each('grid-each', path('props', 'products'), 'product', path('product', 'id'), [
            el('grid-item', 'li', [
              when('grid-image-if', not(call('isEmpty', path('product', 'image'))), [el('grid-image', 'img', [], { src: bound(path('product', 'image')), alt: literal({ en: '', nl: '' }) })]),
              el('grid-title', 'h3', [
                // A link to its page when it has one, else the title alone.
                { ...when('grid-link-if', not(call('isEmpty', path('product', 'path'))), [el('grid-link', 'a', [show('grid-link-text', path('product', 'title'))], { href: bound(path('product', 'path')) })]), else: [show('grid-plain-text', path('product', 'title'))] } as TreeNode
              ]),
              el('grid-price', 'p', [
                when('grid-was-if', not(call('isEmpty', path('product', 'compareAt'))), [el('grid-was', 's', [show('grid-was-text', path('product', 'compareAt'))]), words('grid-was-gap', { en: ' ', nl: ' ' })]),
                show('grid-price-text', path('product', 'price'))
              ])
            ])
          ], [el('grid-empty', 'li', [show('grid-empty-text', path('props', 'empty'))])])
        ])
      ])]
    },
    props: {
      ...introProps,
      products: { type: 'source', source: 'commerce.products', label: { en: 'Which products, and how many', nl: 'Welke producten, en hoeveel' } },
      empty: { type: 'text', label: { en: 'Text when there are no products', nl: 'Tekst als er geen producten zijn' } }
    },
    variants: {
      cards: { label: { en: 'Cards', nl: 'Kaarten' } },
      plain: { label: { en: 'Plain', nl: 'Eenvoudig' }, classes: ['commerce-product-grid-plain'] }
    },
    defaultVariant: 'cards',
    defaults: {
      headline: { en: 'Shop', nl: 'Winkel' },
      intro: { en: '', nl: '' },
      products: { source: 'commerce.products' },
      empty: { en: 'There are no products yet.', nl: 'Er zijn nog geen producten.' }
    }
  },
  local: {
    ...headStyles('grid'),
    'grid-root': style(stack('space-6')),
    'grid-list': style({ ...stack('space-6'), ...sides('padding', px(0)), 'list-style-type': kw('none'), 'grid-template-columns': { kind: 'tracks', repeat: 'auto-fill', tracks: [{ kind: 'minmax', min: rem(14), max: { kind: 'length', value: 1, unit: 'fr' } }] } }),
    'grid-item': style({ ...stack('space-2'), ...sides('padding', v('space-4')), ...border(), ...radius(v('radius')), 'background-color': v('color-surface') }),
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
  label: { en: 'Add to cart', nl: 'In winkelwagen' },
  description: {
    en: 'On a product\'s page: its variants and prices, a quantity and a button that puts it in the cart. Bind its product to the product\'s slug.',
    nl: 'Op de pagina van een product: de varianten en prijzen, een aantal en een knop die het in de winkelwagen doet. Koppel het product aan de slug van het product.'
  },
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
          when('add-missing', is('loading', 'refused'), [el('add-missing-text', 'p', [words('add-missing-words', { en: 'This product is not for sale.', nl: 'Dit product is niet te koop.' })])]),
          when('add-ready', is('loading', 'done'), [
            el('add-form', 'form', [
              when('add-choose', flag(path('state', 'product', 'choose')), [
                field('add-variant', { en: 'Choose', nl: 'Kies' }, el('add-variant-control', 'select', [
                  each('add-variants', path('state', 'product', 'variants'), 'variant', path('variant', 'sku'), [
                    el('add-variant-option', 'option', [
                      show('add-variant-option-text', op('+', op('+', path('variant', 'label'), lit(' — ')), path('variant', 'price'))),
                      when('add-variant-gone', not(path('variant', 'available')), [words('add-variant-gone-text', { en: ' (sold out)', nl: ' (uitverkocht)' })])
                    ], { value: bound(path('variant', 'sku')) })
                  ])
                ], { name: literal('sku'), required: literal(true) }))
              ]),
              when('add-single', not(flag(path('state', 'product', 'choose'))), [
                el('add-sku', 'input', [], { type: literal('hidden'), name: literal('sku'), value: bound(op('??', path('state', 'product', 'sku'), lit(''))) }),
                el('add-price', 'p', [show('add-price-text', op('??', path('state', 'product', 'price'), lit('')))])
              ]),
              field('add-quantity', { en: 'Quantity', nl: 'Aantal' }, input('add-quantity-control', 'quantity', { type: 'number', min: '1', max: '99', value: '1', required: true })),
              el('add-submit', 'button', [show('add-submit-text', path('props', 'buttonLabel'))], { type: literal('submit') }),
              outcomes('add-status', 'adding', {
                sending: { en: 'Adding…', nl: 'Bezig met toevoegen…' },
                done: [show('add-status-done-text', path('props', 'addedText')), words('add-status-done-gap', { en: ' ', nl: ' ' }), el('add-status-cart', 'a', [words('add-status-cart-text', { en: 'To the cart', nl: 'Naar de winkelwagen' })], { href: bound(path('props', 'cartPage')) })],
                refused: { en: 'This could not be added. Is it sold out?', nl: 'Dit kon niet worden toegevoegd. Is het uitverkocht?' },
                busy: { en: 'Too many at once. Please try again in a minute.', nl: 'Te veel tegelijk. Probeer het over een minuut opnieuw.' },
                failed: { en: 'Adding did not work. Please try again later.', nl: 'Toevoegen is niet gelukt. Probeer het later opnieuw.' }
              })
            ], undefined, [
              on('submit', route('POST', '/cart/add', { form: true, body: { cart: path('state', 'cart') }, result: 'added', status: 'adding' }), set('cart', op('??', path('state', 'added', 'id'), path('state', 'cart'))))
            ])
          ])
        ], undefined, [on('load', route('GET', '/product', { query: { slug: path('props', 'product'), locale: path('page', 'language') }, result: 'product', status: 'loading' }))])]
      }]
    },
    props: {
      product: { type: 'text', translatable: false, label: { en: 'Product (its slug)', nl: 'Product (de slug)' } },
      buttonLabel: { type: 'text', label: { en: 'Button label', nl: 'Tekst op de knop' } },
      addedText: { type: 'text', label: { en: 'Text after adding', nl: 'Tekst na toevoegen' } },
      cartPage: { type: 'link', label: { en: 'Cart page', nl: 'Winkelwagenpagina' } }
    },
    defaults: {
      product: '',
      buttonLabel: { en: 'Add to cart', nl: 'In winkelwagen' },
      addedText: { en: 'Added.', nl: 'Toegevoegd.' },
      cartPage: { kind: 'url', url: '/winkelwagen' }
    }
  },
  local: {
    'add-root': style({ ...stack('space-4'), 'max-width': rem(28) }),
    'add-form': style(stack('space-3')),
    ...fieldStyles('add-variant', 'add-quantity'),
    'add-price': style({ 'font-size': v('text-xl'), 'font-weight': num(600) }),
    'add-submit': style({ ...button(true), 'justify-self': kw('start') }),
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
const filled = op('>', op('??', path('state', 'view', 'count'), lit(0)), lit(0))
const cell = (id: string, tag: 'td' | 'th', children: TreeNode[], attributes?: Record<string, Value>) => el(id, tag, children, attributes)

const cart = {
  name: 'commerce-cart',
  label: { en: 'Cart and checkout', nl: 'Winkelwagen en afrekenen' },
  description: {
    en: 'What is in the visitor\'s cart at today\'s prices, with shipping and VAT, the delivery details and on to payment.',
    nl: 'Wat er in de winkelwagen van de bezoeker zit tegen de prijzen van vandaag, met verzending en btw, de bezorggegevens en door naar betalen.'
  },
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
          cart: { type: 'text', kept: true, initial: literal('') },
          order: { type: 'text', kept: true, initial: literal('') },
          country: { type: 'text', initial: literal('NL') },
          vat: { type: 'text', initial: literal('') },
          business: { type: 'boolean', initial: literal(false) },
          loading: { type: 'text', initial: literal('') },
          changing: { type: 'text', initial: literal('') },
          paying: { type: 'text', initial: literal('') }
        },
        children: [el('cart-root', 'div', [
          intro('cart'),
          when('cart-offline', op('||', is('loading', 'failed'), is('loading', 'busy')), [el('cart-offline-text', 'p', [words('cart-offline-words', { en: 'The cart could not be loaded. Please try again later.', nl: 'De winkelwagen kon niet worden geladen. Probeer het later opnieuw.' })])]),
          when('cart-empty', op('&&', is('loading', 'done'), not(filled)), [el('cart-empty-text', 'p', [show('cart-empty-words', path('props', 'empty'))])]),
          when('cart-filled', filled, [
            el('cart-table', 'table', [
              el('cart-caption', 'caption', [words('cart-caption-text', { en: 'Your cart', nl: 'Je winkelwagen' })]),
              el('cart-thead', 'thead', [el('cart-head-row', 'tr', [
                cell('cart-head-product', 'th', [words('cart-head-product-text', { en: 'Product', nl: 'Product' })], { scope: literal('col') }),
                cell('cart-head-quantity', 'th', [words('cart-head-quantity-text', { en: 'Quantity', nl: 'Aantal' })], { scope: literal('col') }),
                cell('cart-head-amount', 'th', [words('cart-head-amount-text', { en: 'Amount', nl: 'Bedrag' })], { scope: literal('col') }),
                cell('cart-head-remove', 'th', [words('cart-head-remove-text', { en: 'Remove', nl: 'Weghalen' })], { scope: literal('col') })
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
                      'aria-label': literal({ en: 'Quantity', nl: 'Aantal' })
                    }, [on('change', route('POST', '/cart/set', { body: { cart: path('state', 'cart'), sku: path('line', 'sku'), quantity: path('event', 'value') }, status: 'changing' }), viewCart)])]),
                    cell('cart-line-amount', 'td', [show('cart-line-amount-text', path('line', 'amount'))]),
                    cell('cart-line-remove', 'td', [el('cart-line-remove-button', 'button', [words('cart-line-remove-text', { en: '×', nl: '×' })], {
                      'type': literal('button'),
                      'aria-label': literal({ en: 'Remove', nl: 'Weghalen' })
                    }, [on('click', route('POST', '/cart/set', { body: { cart: path('state', 'cart'), sku: path('line', 'sku'), quantity: lit(0) }, status: 'changing' }), viewCart)])])
                  ])
                ])
              ]),
              el('cart-foot', 'tfoot', [
                el('cart-subtotal', 'tr', [cell('cart-subtotal-label', 'th', [words('cart-subtotal-text', { en: 'Subtotal', nl: 'Subtotaal' })], { scope: literal('row'), colspan: literal(2) }), cell('cart-subtotal-amount', 'td', [show('cart-subtotal-value', op('??', path('state', 'view', 'subtotal'), lit('')))], { colspan: literal(2) })]),
                el('cart-shipping', 'tr', [cell('cart-shipping-label', 'th', [words('cart-shipping-text', { en: 'Shipping', nl: 'Verzending' })], { scope: literal('row'), colspan: literal(2) }), cell('cart-shipping-amount', 'td', [show('cart-shipping-value', op('??', path('state', 'view', 'shipping'), lit('')))], { colspan: literal(2) })]),
                el('cart-total', 'tr', [cell('cart-total-label', 'th', [words('cart-total-text', { en: 'Total', nl: 'Totaal' })], { scope: literal('row'), colspan: literal(2) }), cell('cart-total-amount', 'td', [show('cart-total-value', op('??', path('state', 'view', 'total'), lit('')))], { colspan: literal(2) })]),
                each('cart-vat', path('state', 'view', 'vat'), 'vat', path('vat', 'rate'), [
                  el('cart-vat-row', 'tr', [cell('cart-vat-label', 'th', [words('cart-vat-text', { en: 'Of which VAT ', nl: 'Waarvan btw ' }), show('cart-vat-rate', path('vat', 'rate'))], { scope: literal('row'), colspan: literal(2) }), cell('cart-vat-amount', 'td', [show('cart-vat-value', path('vat', 'amount'))], { colspan: literal(2) })])
                ]),
                when('cart-reverse', flag(path('state', 'view', 'reverseCharge')), [
                  el('cart-reverse-row', 'tr', [cell('cart-reverse-label', 'th', [words('cart-reverse-text', { en: 'VAT reverse-charged', nl: 'Btw verlegd' })], { scope: literal('row'), colspan: literal(4) })])
                ])
              ])
            ]),
            outcomes('cart-change-status', 'changing', {
              refused: { en: 'That could not be changed. Is it sold out?', nl: 'Dat kon niet worden aangepast. Is het uitverkocht?' },
              failed: { en: 'That did not work. Please try again later.', nl: 'Dat is niet gelukt. Probeer het later opnieuw.' }
            }),
            el('cart-form', 'form', [
              el('cart-details', 'h3', [words('cart-details-text', { en: 'Delivery details', nl: 'Bezorggegevens' })]),
              field('cart-name', { en: 'Name', nl: 'Naam' }, input('cart-name-control', 'fullName', { required: true, maxlength: 120, autocomplete: 'name' })),
              field('cart-email', { en: 'Email', nl: 'E-mail' }, input('cart-email-control', 'email', { type: 'email', required: true, maxlength: 254, autocomplete: 'email' })),
              field('cart-line1', { en: 'Street and number', nl: 'Straat en huisnummer' }, input('cart-line1-control', 'line1', { required: true, maxlength: 200, autocomplete: 'address-line1' })),
              field('cart-line2', { en: 'Address line 2', nl: 'Adresregel 2' }, input('cart-line2-control', 'line2', { maxlength: 200, autocomplete: 'address-line2' })),
              field('cart-postal', { en: 'Postal code', nl: 'Postcode' }, input('cart-postal-control', 'postalCode', { required: true, maxlength: 20, autocomplete: 'postal-code' })),
              field('cart-city', { en: 'City', nl: 'Plaats' }, input('cart-city-control', 'city', { required: true, maxlength: 100, autocomplete: 'address-level2' })),
              field('cart-country', { en: 'Country', nl: 'Land' }, el('cart-country-control', 'select', [
                each('cart-countries', path('state', 'view', 'countries'), 'country', path('country', 'code'), [
                  el('cart-country-option', 'option', [show('cart-country-option-text', path('country', 'name'))], { value: bound(path('country', 'code')) })
                ])
              ], { name: literal('country'), autocomplete: literal('country') }, [on('change', set('country', path('event', 'value')), viewCart)])),
              when('cart-business-if', flag(path('state', 'view', 'businessCustomers')), [
                el('cart-business', 'label', [
                  el('cart-business-control', 'input', [], { type: literal('checkbox'), name: literal('isBusiness') }, [on('change', { action: 'toggleState', state: 'business' })]),
                  el('cart-business-words', 'span', [words('cart-business-text', { en: 'I order for a business', nl: 'Ik bestel voor een bedrijf' })])
                ]),
                when('cart-business-fields', path('state', 'business'), [
                  field('cart-company', { en: 'Company', nl: 'Bedrijfsnaam' }, input('cart-company-control', 'company', { maxlength: 200, autocomplete: 'organization' })),
                  field('cart-vat-number', { en: 'VAT number', nl: 'Btw-nummer' }, el('cart-vat-number-control', 'input', [], { name: literal('vatNumber'), maxlength: literal(20) }, [on('change', set('vat', path('event', 'value')), viewCart)]))
                ])
              ]),
              el('cart-honeypot', 'div', [field('cart-website', { en: 'Website', nl: 'Website' }, input('cart-website-control', 'website', { tabindex: -1, autocomplete: 'off' }))]),
              when('cart-terms-if', flag(path('state', 'view', 'requireTerms')), [
                el('cart-terms', 'label', [
                  el('cart-terms-control', 'input', [], { type: literal('checkbox'), name: literal('consent'), required: literal(true) }),
                  el('cart-terms-words', 'span', [show('cart-terms-text', path('props', 'terms'))])
                ])
              ]),
              el('cart-pay', 'button', [show('cart-pay-text', path('props', 'checkoutLabel'))], { type: literal('submit') }),
              outcomes('cart-pay-status', 'paying', {
                sending: { en: 'Placing your order…', nl: 'Bezig met je bestelling…' },
                done: { en: 'On to payment…', nl: 'Door naar betalen…' },
                refused: { en: 'Your order could not be placed. Check your details; is something sold out?', nl: 'Je bestelling kon niet worden geplaatst. Controleer je gegevens; is er iets uitverkocht?' },
                busy: { en: 'Too many at once. Please try again in a minute.', nl: 'Te veel tegelijk. Probeer het over een minuut opnieuw.' },
                failed: { en: 'Ordering did not work. Please try again later.', nl: 'Bestellen is niet gelukt. Probeer het later opnieuw.' }
              })
            ], undefined, [on('submit',
              route('POST', '/cart/checkout', { form: true, body: { cart: path('state', 'cart'), locale: path('page', 'language') }, idempotent: true, result: 'placed', status: 'paying' }),
              // The order for the order page; the cart is gone once its order is placed.
              set('order', op('??', path('state', 'placed', 'order'), lit(''))),
              set('cart', lit('')),
              { action: 'navigate', to: bound(op('??', path('state', 'placed', 'pay'), lit('/'))) }
            )])
          ])
        ], undefined, [on('load', viewCart)])]
      }]
    },
    props: {
      ...introProps,
      empty: { type: 'text', label: { en: 'Text for an empty cart', nl: 'Tekst voor een lege winkelwagen' } },
      checkoutLabel: { type: 'text', label: { en: 'Button label', nl: 'Tekst op de knop' } },
      terms: { type: 'text', label: { en: 'Terms checkbox, when the shop asks for it', nl: 'Vinkje voor de voorwaarden, als de winkel erom vraagt' } }
    },
    defaults: {
      headline: { en: 'Your cart', nl: 'Je winkelwagen' },
      intro: { en: '', nl: '' },
      empty: { en: 'Your cart is empty.', nl: 'Je winkelwagen is leeg.' },
      checkoutLabel: { en: 'Check out', nl: 'Afrekenen' },
      terms: { en: 'I agree to the terms and conditions.', nl: 'Ik ga akkoord met de algemene voorwaarden.' }
    }
  },
  local: {
    ...headStyles('cart'),
    'cart-root': style({ ...stack('space-6'), 'max-width': rem(48) }),
    'cart-table': style({ width: pct(100) }),
    'cart-caption': style({ 'text-align': kw('left'), 'font-weight': num(600) }),
    'cart-line-quantity-control': style({ ...control(), 'width': rem(5) }),
    'cart-line-remove-button': style(button(false)),
    'cart-form': style(stack('space-3')),
    ...fieldStyles('cart-name', 'cart-email', 'cart-line1', 'cart-line2', 'cart-postal', 'cart-city', 'cart-country', 'cart-company', 'cart-vat-number'),
    'cart-business': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'cart-terms': style({ 'display': kw('flex'), 'align-items': kw('start'), 'column-gap': v('space-2') }),
    'cart-honeypot': hidden,
    'cart-pay': style({ ...button(true), 'justify-self': kw('start') }),
    'cart-pay-status': style({ 'font-weight': num(600) })
  },
  classes: []
}

// ─── Order status ───────────────────────────────────────────────────────────────────────────────────────────────────

const orderStatus = {
  name: 'commerce-order-status',
  label: { en: 'Order status', nl: 'Status van de bestelling' },
  description: {
    en: 'Where customers come back after paying: whether their order is paid, shown as soon as the payment comes in.',
    nl: 'Waar klanten terugkomen na het betalen: of hun bestelling betaald is, te zien zodra de betaling binnenkomt.'
  },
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
          intro('order'),
          el('order-state', 'output', [
            when('order-none', op('||', is('loading', 'refused'), op('&&', is('loading', 'done'), call('isEmpty', path('state', 'order')))), [words('order-none-text', { en: 'We could not find your order in this browser. Its confirmation is in your email.', nl: 'We vinden je bestelling niet in deze browser. De bevestiging staat in je e-mail.' })]),
            when('order-paid', op('||', op('==', path('state', 'status', 'status'), lit('paid')), op('==', path('state', 'status', 'status'), lit('fulfilled'))), [
              show('order-paid-text', path('props', 'paid')),
              words('order-number-label', { en: ' Order number: ', nl: ' Bestelnummer: ' }),
              show('order-number', op('??', path('state', 'status', 'number'), lit('')))
            ]),
            when('order-pending', op('==', path('state', 'status', 'status'), lit('pending')), [show('order-pending-text', path('props', 'pending'))]),
            when('order-failed', op('||', op('==', path('state', 'status', 'status'), lit('failed')), op('||', op('==', path('state', 'status', 'status'), lit('expired')), op('==', path('state', 'status', 'status'), lit('cancelled')))), [show('order-failed-text', path('props', 'failed'))])
          ])
        ], undefined, [on('load', route('GET', '/order-status', {
          query: { order: path('state', 'order') },
          result: 'status',
          status: 'loading',
          // Payment providers often confirm a few seconds after the customer is back: ask again as soon as the shop says
          // the order changed (live, decision 0010 point 24), and every 30 seconds in case the page missed it.
          repeat: { every: 30, while: op('==', path('state', 'status', 'status'), lit('pending')), live: true }
        }))])]
      }]
    },
    props: {
      ...introProps,
      paid: { type: 'text', label: { en: 'When paid', nl: 'Als het betaald is' } },
      pending: { type: 'text', label: { en: 'While the payment is processed', nl: 'Zolang de betaling bezig is' } },
      failed: { type: 'text', label: { en: 'When the payment did not go through', nl: 'Als de betaling niet gelukt is' } }
    },
    defaults: {
      headline: { en: 'Your order', nl: 'Je bestelling' },
      intro: { en: '', nl: '' },
      paid: { en: 'Thank you, your order is paid.', nl: 'Bedankt, je bestelling is betaald.' },
      pending: { en: 'Your payment is being processed…', nl: 'Je betaling wordt verwerkt…' },
      failed: { en: 'The payment did not go through. Your cart is no longer kept; please order again.', nl: 'De betaling is niet gelukt. Je winkelwagen wordt niet meer bewaard; bestel opnieuw.' }
    }
  },
  local: {
    ...headStyles('order'),
    'order-root': style({ ...stack('space-4'), 'max-width': rem(40) }),
    'order-state': style({ 'font-size': v('text-lg') })
  },
  classes: []
}

/** What this plugin gives the website editor (`contributes.website.starters`). */
export const STARTERS = [grid, addToCart, cart, orderStatus]
