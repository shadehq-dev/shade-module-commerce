import { actAsPlugin, itemPathsOf, listPublicEntries, messages, type DataSource } from '@shadestack/plugin-sdk/server'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money.ts'
import { categoryIdOf, pricesNow } from './promotions.ts'
import { pageLocale } from './settings.ts'

/*
 * The products as a data source (decision 0008): what the product grid shows. A product's price lives in its
 * variants, so this source hands pages a ready price (the lowest, "from" when variants differ) and the first
 * image, next to the title and description. The price is today's, with the automatic price reductions running (SH1),
 * and `was` is the lowest price of the 30 days before that reduction, as the EU's rule on announcing one asks.
 */

type Product = {
  title?: string
  slug?: string
  description?: unknown
  category?: unknown
  images?: { image?: { mediaId: string } | null }[]
  variants?: { sku?: string, label?: string | null, priceCents?: number }[]
}

export const productsSource: DataSource = {
  name: 'commerce.products',
  label: 'Products',
  description: 'Published products of the shop, with their price and first image.',
  parameters: [
    {
      kind: 'select',
      name: 'sort',
      label: 'data.parameters.sort',
      required: true,
      defaultValue: 'newest',
      options: [
        { label: 'data.sort.newest', value: 'newest' },
        { label: 'commerce.sort.priceUp', value: 'price' },
        { label: 'commerce.sort.priceDown', value: '-price' },
        { label: 'commerce.sort.title', value: 'title' }
      ]
    },
    { kind: 'relation', name: 'category', label: 'commerce.source.category', to: 'commerce-categories', help: 'data.filter.relationHelp' },
    { kind: 'number', name: 'limit', label: 'data.parameters.limit', required: true, min: 1, max: 100, defaultValue: 12 }
  ],
  item: [
    { kind: 'text', name: 'title', label: 'Title' },
    { kind: 'image', name: 'image', label: 'Image' },
    { kind: 'text', name: 'price', label: 'Price' },
    { kind: 'text', name: 'was', label: 'Was (the lowest price of the 30 days before a reduction)' },
    { kind: 'text', name: 'sku', label: 'SKU (single-variant products)' },
    { kind: 'richtext', name: 'description', label: 'Description' }
  ],
  resolve: async (ctx, parameters, { locale }) => {
    // Products are public content: read them as the plugin itself, with the grants it declares (`uses`, decision
    // 0011), whoever renders the site.
    const system = actAsPlugin(ctx)
    const sort = String(parameters.sort ?? 'newest')
    const limit = Number(parameters.limit ?? 12)
    const byPrice = sort === 'price' || sort === '-price'
    // Sorted by price, every product is read first (the price is the lowest of its variants, not a column); else
    // the first page holds them.
    const entries: Awaited<ReturnType<typeof listPublicEntries>>['items'] = []
    for (let page = 1; ; page++) {
      const result = await listPublicEntries(system, 'commerce-products', {
        sort: sort === 'title' ? 'title' : '-publishedAt',
        perPage: 100,
        page,
        ...(typeof parameters.category === 'string' && parameters.category ? { where: { category: { eq: parameters.category } } } : {}),
        ...(locale ? { locale } : {})
      })
      entries.push(...result.items)
      if (!byPrice || entries.length >= result.total || !result.items.length) break
    }
    const pathOf = await itemPathsOf(ctx.db, 'commerce-products', locale)
    // Prices in the page's language, and its word "from" (the plugin's `products.from`); euros (decision 0017).
    const [language, words] = await Promise.all([pageLocale(ctx, locale), messages(ctx, locale)])
    const now = await pricesNow(ctx.db, entries.flatMap((entry) => {
      const data = entry.data as Product
      return (data.variants ?? []).flatMap(variant => (typeof variant.sku === 'string' && typeof variant.priceCents === 'number' ? [{ sku: variant.sku, categoryId: categoryIdOf(data.category), priceCents: variant.priceCents }] : []))
    }))
    const items = entries.map((entry) => {
      const data = entry.data as Product
      const priced = (data.variants ?? []).flatMap(variant => (typeof variant.sku === 'string' && now.has(variant.sku) ? [now.get(variant.sku)!] : []))
      const prices = priced.map(price => price.priceCents)
      const lowest = prices.length ? Math.min(...prices) : null
      // The was price of the cheapest variant, when it is on a reduction.
      const cheapest = priced.find(price => price.priceCents === lowest)
      const was = cheapest?.wasCents ? formatMoney(eur(cheapest.wasCents), language) : ''
      const manyPrices = new Set(prices).size > 1
      const single = data.variants?.length === 1 ? data.variants[0]!.sku ?? '' : ''
      return {
        lowest,
        item: {
          id: entry.id,
          data: {
            title: data.title ?? '',
            image: data.images?.find(image => image.image)?.image ?? null,
            price: lowest === null ? '' : manyPrices ? words.t('products.from', { price: formatMoney(eur(lowest), language) }) : formatMoney(eur(lowest), language),
            was,
            sku: single,
            description: data.description ?? null
          },
          media: entry.media,
          links: entry.links,
          ...(pathOf && data.slug ? { path: pathOf(data.slug) } : {})
        }
      }
    })
    if (byPrice) items.sort((a, b) => ((a.lowest ?? Infinity) - (b.lowest ?? Infinity)) * (sort === 'price' ? 1 : -1))
    return items.slice(0, limit).map(entry => entry.item)
  }
}
